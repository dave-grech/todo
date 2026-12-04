// Morning summary for the to-do list.
//
// The pinned to-do tab sends a copy of its open, dated tasks here whenever they
// change, and at least once a day while it's open (PUT /tasks). A cron trigger
// every 15 minutes checks the time where the computer is; at SEND_HOUR it sends
// the day's list to the phone through ntfy.
//
// If the copy stops being refreshed (browser closed for good, site data cleared,
// key changed), the Worker sends one "paused" notice after STALE_DAYS and stops.
// KV drops the copy by itself COPY_TTL_DAYS after the last refresh.
//
// Each browser sends a random id (x-todo-browser). The browser that connected
// last (x-todo-claim: 1) owns the copy, so an old browser left open can't
// overwrite or delete it; it gets 409 and the page says the summary moved.
//
// GET /calendar returns the work events from a Google Calendar (see calendar.js),
// which the page adds as tasks.
//
// PUT /backup passes the whole list on to a Google Drive backup in the owner's own
// Google account (see drive.js); nothing of it is kept here. GET /backup only says
// whether one is set up, so the page never sends the list to a Worker without one.
//
// GET /tasks hands the copy back to the phone's read-only view. It takes its own
// key, VIEW_KEY; SYNC_KEY can't read the copy back. With the same key the phone
// view can turn on notifications (PUT /push, DELETE /push): the morning summary then
// also goes straight to its Home Screen app as a Web Push (see webpush.js), next to
// ntfy. Each channel is marked sent on its own, so a retry never repeats one that
// got through. Without NTFY_TOPIC, ntfy is off.
//
// Secrets (wrangler secret put): SYNC_KEY, optional NTFY_TOPIC, optional NTFY_TOKEN,
// optional CALENDAR_ICS (the calendar's secret iCal address), optional VIEW_KEY,
// optional VAPID_JWK (the Web Push key pair), optional BACKUP_URL and BACKUP_KEY
// (the Google Drive backup).
// Vars (wrangler.toml): SEND_HOUR, ALLOWED_ORIGINS, optional APP_URL (tap target),
// NTFY_SERVER, VAPID_SUBJECT, DEBUG_TEXT ("1" lets POST /test return the summary text;
// local dev only).

import { workEvents, CAL_DAYS } from './calendar.js';
import { backupTarget, saveToDrive } from './drive.js';
import { cleanSubscription, validKeys, keyTag, addSub, removeSub, vapidFrom, vapidPublic, sendPush, pushAll, pushPayload } from './webpush.js';

const MAX_BODY = 200_000;
const MAX_BACKUP = 5_000_000; // the whole list, notes included; more than a browser's storage holds
// ntfy accepts 4096 bytes, but on iPhones it travels inside an Apple push payload
// that is also capped at 4 KB, so leave room for ntfy's own fields.
const MAX_MESSAGE_BYTES = 3000;
const CATCH_UP_HOURS = 3; // retry window if a run fails or is skipped
const STALE_DAYS = 7;
const COPY_TTL_DAYS = 30;
const DAY_MS = 86_400_000;
const DAY_S = 86_400;
const BROWSER_ID = /^[A-Za-z0-9_-]{8,64}$/;
const FALLBACK_TZ = 'Europe/Malta';
const FALLBACK_LANG = 'en-GB';

export default {
  async fetch(request, env) {
    const headers = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });

    const { pathname, searchParams } = new URL(request.url);
    const route = `${request.method} ${pathname.replace(/\/+$/, '') || '/'}`;
    if (!['PUT /tasks', 'DELETE /tasks', 'PUT /backup', 'GET /backup', 'POST /test', 'GET /calendar', ...VIEW_ROUTES].includes(route)) {
      return json({ error: 'not found' }, 404, headers);
    }
    const viewing = VIEW_ROUTES.includes(route);
    if (!(await authorized(request, viewing ? viewKey(env) : env.SYNC_KEY))) return json({ error: 'unauthorized' }, 401, headers);

    if (route === 'GET /tasks') {
      const fresh = { ...headers, 'cache-control': 'no-store' };
      const data = await stored(env);
      if (!data) return json({ error: 'no tasks' }, 404, fresh);
      const key = vapidPublic(env); // lets the phone view offer notifications
      return json({ ok: true, at: data.at, waiting: data.waiting, ongoing: data.ongoing, tasks: data.tasks, ...(key ? { push: key } : {}) }, 200, fresh);
    }

    // PUT /push stores the phone's push subscription after a welcome notification
    // gets through to it (a push service that turns it down means it wouldn't work).
    // The page re-sends a known subscription now and then with ?welcome=0.
    if (route === 'PUT /push') {
      const text = await request.text();
      if (text.length > 4000) return json({ error: 'too large' }, 413, headers);
      let sub = null;
      try { sub = cleanSubscription(JSON.parse(text)); } catch (e) { sub = null; }
      if (!sub || !(await validKeys(sub))) return json({ error: 'bad subscription' }, 400, headers);
      const vapid = await vapidFrom(env);
      if (!vapid) return json({ error: 'push not set up' }, 404, headers);
      const bind = { v: await keyTag(viewKey(env)), k: vapid.publicKey };
      // ?welcome=0: the page re-sending a subscription the Worker should already have.
      if (searchParams.get('welcome') === '0') {
        await addSub(env, sub, bind);
        return json({ ok: true, welcome: false }, 200, headers);
      }
      let r;
      try {
        r = await sendPush(sub, welcomePayload(env), vapid);
      } catch (e) {
        r = { ok: false, transient: true }; // unreachable for now; the morning run tries again
      }
      if (!r.ok && !r.transient && r.status < 500 && r.status !== 429) return json({ error: r.error }, 502, headers);
      await addSub(env, sub, bind);
      return json({ ok: true, welcome: r.ok }, 200, headers);
    }

    if (route === 'DELETE /push') {
      const text = await request.text();
      let endpoint = '';
      try { endpoint = (JSON.parse(text) || {}).endpoint; } catch (e) { endpoint = ''; }
      if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 1000) return json({ error: 'bad subscription' }, 400, headers);
      await removeSub(env, endpoint);
      return new Response(null, { status: 204, headers });
    }

    const browser = request.headers.get('x-todo-browser') || '';
    const known = BROWSER_ID.test(browser);

    if (route === 'GET /calendar') {
      const tz = searchParams.get('tz');
      const r = await workEvents(env, typeof tz === 'string' && validTz(tz) ? tz : FALLBACK_TZ);
      return r.error ? json({ error: r.error }, r.status, headers) : json({ ok: true, days: CAL_DAYS, events: r.events }, 200, headers);
    }

    if (route === 'PUT /tasks') {
      const text = await request.text();
      if (text.length > MAX_BODY) return json({ error: 'too large' }, 413, headers);
      let data;
      try { data = clean(JSON.parse(text)); } catch (e) { data = null; }
      if (!data) return json({ error: 'bad payload' }, 400, headers);
      if (known) {
        const owner = await env.TODO.get('owner');
        if (request.headers.get('x-todo-claim') === '1' || !owner) {
          if (owner !== browser) await env.TODO.put('owner', browser);
        } else if (owner !== browser) {
          return json({ error: 'moved' }, 409, headers);
        }
      }
      await env.TODO.put('tasks', JSON.stringify({ ...data, at: Date.now() }), { expirationTtl: COPY_TTL_DAYS * DAY_S });
      return json({ ok: true, hour: sendHour(env) }, 200, headers);
    }

    if (route === 'GET /backup') {
      return json({ ok: true, backup: !!backupTarget(env) }, 200, { ...headers, 'cache-control': 'no-store' });
    }

    // The owner's list only, so an old browser left open can't put its list in Drive.
    // One file a day: the page sends its own date, which may be a day either side of
    // the Worker's UTC date (time zones); anything further off is refused rather than filed.
    if (route === 'PUT /backup') {
      if (known) {
        const owner = await env.TODO.get('owner');
        if (owner && owner !== browser) return json({ error: 'moved' }, 409, headers);
      }
      const target = backupTarget(env);
      if (!target) return json({ error: 'no backup' }, 404, headers);
      const text = await request.text();
      if (text.length > MAX_BACKUP) return json({ error: 'too large' }, 413, headers);
      let body = null;
      try { body = JSON.parse(text); } catch (e) { body = null; }
      const data = body && body.data;
      if (!body || !isKey(body.day) || Math.abs(utcOf(body.day) - utcOf(new Date().toISOString().slice(0, 10))) > DAY_MS ||
          !data || typeof data !== 'object' || data.app !== 'todo' || !Array.isArray(data.tasks) || data.tasks.length > 20000) {
        return json({ error: 'bad payload' }, 400, headers);
      }
      const r = await saveToDrive(target, env.BACKUP_KEY, body.day, data);
      if (!r.ok) console.error(`backup failed: ${r.error}`);
      return r.ok ? json({ ok: true, name: r.name, tasks: r.tasks }, 200, headers) : json({ error: r.error }, 502, headers);
    }

    if (route === 'DELETE /tasks') {
      if (known) {
        const owner = await env.TODO.get('owner');
        if (owner && owner !== browser) return json({ error: 'moved' }, 409, headers);
      }
      // 'sent' stays (it's only a date), so Turn off then Undo can't send twice in a day.
      // 'owner' stays too, so an old browser can't bring the copy back.
      await env.TODO.delete('tasks');
      return new Response(null, { status: 204, headers });
    }

    // POST /test sends today's summary now through every channel, with a test tube
    // instead of the usual emoji; ?dry=1 doesn't send. Only the title (the counts)
    // comes back, so the key alone can't read the task list.
    const data = await stored(env);
    if (!data) return json({ error: 'no tasks yet' }, 404, headers);
    const note = { ...summary(data, new Date()), tags: ['test_tube'] };
    const send = searchParams.get('dry') !== '1';
    let channels = {};
    if (send) {
      channels = await sendAll(env, note, ['ntfy', 'push']);
      const used = Object.values(channels).filter(c => c !== 'off');
      if (!used.length) return json({ ok: false, error: 'no channel set up' }, 502, headers);
      if (used.every(c => c !== 'sent')) return json({ ok: false, error: used.join('; '), channels }, 502, headers);
    }
    const body = { ok: true, sent: send, title: note.title, syncedAt: new Date(data.at).toISOString(), ...(send ? { channels } : {}) };
    if (env.DEBUG_TEXT === '1') body.message = note.message;
    return json(body, 200, headers);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(morning(env, new Date(event.scheduledTime)).catch(e => {
      console.error(`morning summary failed, will retry on the next run: ${e && e.message}`);
      throw e;
    }));
  }
};

// Each channel has its own "sent today" mark, so when one fails the next run
// retries only that one.
const SENT_KEY = { ntfy: 'sent', push: 'sent:push' };

export async function morning(env, now) {
  const data = await stored(env);
  if (!data) return 'no data';
  const { key, hour } = localParts(now, data.tz);
  const start = sendHour(env);
  if (hour < start || hour >= start + CATCH_UP_HOURS) return 'not time';
  const due = [];
  for (const c of await channelsOn(env)) if ((await env.TODO.get(SENT_KEY[c])) !== key) due.push(c);
  if (!due.length) return 'already sent';
  let note = null;
  let paused = false;
  if (now - data.at > STALE_DAYS * DAY_MS) {
    // One notice per stale copy, then silence until the list syncs again.
    if ((await env.TODO.get('paused')) === String(data.at)) return 'paused';
    note = pausedNote(data);
    paused = true;
  } else {
    note = summary(data, now);
  }
  const results = await sendAll(env, note, due);
  const failed = [];
  for (const c of due) {
    if (results[c] === 'sent' || results[c] === 'off') await env.TODO.put(SENT_KEY[c], key, { expirationTtl: 3 * DAY_S });
    else failed.push(`${c}: ${results[c]}`);
  }
  if (paused && failed.length < due.length) await env.TODO.put('paused', String(data.at), { expirationTtl: (COPY_TTL_DAYS + 1) * DAY_S });
  if (failed.length) throw new Error(failed.join('; '));
  return paused ? 'paused notice' : 'sent';
}

// The channels that can send: ntfy when it has a topic, push when it has a key and a
// subscribed phone.
async function channelsOn(env) {
  const on = [];
  if (env.NTFY_TOPIC) on.push('ntfy');
  if (vapidPublic(env) && (await env.TODO.get('push'))) on.push('push');
  return on;
}

// { ntfy: 'sent' | 'off' | error, push: ... } for the channels asked for.
async function sendAll(env, note, which) {
  const out = {};
  await Promise.all(which.map(async c => {
    if (c === 'ntfy') {
      if (!env.NTFY_TOPIC) { out.ntfy = 'off'; return; }
      try { await notify(env, note); out.ntfy = 'sent'; } catch (e) { out.ntfy = String(e && e.message); }
      return;
    }
    const r = await pushAll(env, pushPayload(note), { topic: 'summary' }, { v: await keyTag(viewKey(env)) });
    out.push = !r.configured ? 'off'
      : r.sent ? 'sent'
      : r.errors.length ? r.errors.join('; ')
      : 'off'; // every phone had unsubscribed (now forgotten)
  }));
  return out;
}

function welcomePayload(env) {
  const h = String(sendHour(env)).padStart(2, '0');
  return { title: 'Notifications on', body: `Your day's tasks arrive here at ${h}:00 every morning.`, tag: 'welcome' };
}

export function pausedNote(data) {
  const last = localParts(new Date(data.at), data.tz).key;
  // One line on the phone: a locale with a long date label falls back to en-GB,
  // and a label that already ends in a period ("Sa., 10. Jan.") gets no second one.
  let label = dayLabel(last, data.lang);
  if (len(`Your list last synced ${label}.`) > LINE) label = dayLabel(last, FALLBACK_LANG);
  return {
    title: 'Morning summary paused',
    tags: ['pause_button'],
    priority: 3,
    message: [
      `Your list last synced ${label}${label.endsWith('.') ? '' : '.'}`,
      'Open the list on your computer.',
      'No phone summary in its footer?',
      'Open your connect link again.'
    ].join('\n')
  };
}

/* ---------- Summary text ---------- */

// Laid out for the iPhone lock screen, which shows the bold title and about four
// body lines before folding. Every task gets exactly one line, so those four lines
// are four tasks. ntfy shows the tag as an emoji before the title: an orange
// diamond when anything is overdue, a yellow circle otherwise (the favicon's two
// states). Priority is never printed; it sets the order.
const LINE = 37;      // characters that fit on one body line at the default text size
const LINE_WIDE = 33; // for lines with 8+ capitals, which run wider
const CLIENT_MAX = 16;
const CLIENT_DOT = ' · '; // no-break spaces keep "· Client" together if a line wraps anyway
const SMALL_WORDS = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);

export function summary(data, now) {
  const today = localParts(now, data.tz).key;
  // A backlog task stays out until its day comes round; from then it's like any task.
  data = { ...data, tasks: data.tasks.filter(x => !x.b || x.d <= today) };
  // Same order as the app's groups: higher priority first, then earlier deadline,
  // then meetings by their time.
  const due = data.tasks.filter(x => x.d === today).sort((a, b) => b.p - a.p || byTime(a, b));
  const overdue = data.tasks.filter(x => x.d < today).sort((a, b) => b.p - a.p || cmp(a.d, b.d));
  const note = {
    title: (due.length ? `${due.length} due today` : 'Nothing due today') + (overdue.length ? ` · ${overdue.length} overdue` : ''),
    tags: [overdue.length ? 'large_orange_diamond' : 'yellow_circle'],
    priority: due.length || overdue.length ? 3 : 2 // a day with nothing to do arrives silently
  };
  // Ongoing tasks are counted, not listed, until the day they end (then they're due).
  const ongoing = data.ongoing + data.tasks.filter(x => x.o && x.d > today).length;
  const counts = [data.waiting && `${data.waiting} waiting on client`, ongoing && `${ongoing} ongoing`].filter(Boolean);
  const tail = counts.length ? ['', counts.join(' · ')] : [];

  if (due.length || overdue.length) {
    // Today's tasks first, no header. "Overdue" heads the late ones only when both
    // show; with nothing due the title already says so.
    // Meetings today start with their time; overdue ones don't (that time has gone).
    return { ...note, message: fit([{ items: due, timed: true }, { head: due.length ? 'Overdue' : '', items: overdue }], tail) };
  }

  const later = data.tasks.filter(x => x.d > today && !x.o);
  if (!later.length) return { ...note, message: ['No deadlines coming up.', ...tail].join('\n') };
  const next = later.reduce((min, x) => (x.d < min ? x.d : min), later[0].d);
  const when = daysBetween(today, next) === 1 ? 'tomorrow' : dayLabel(next, data.lang, next.slice(0, 4) !== today.slice(0, 4));
  const onNext = later.filter(x => x.d === next).sort((a, b) => b.p - a.p || byTime(a, b));
  const lines = [`Next due ${when}`, ...onNext.slice(0, 3).map(x => item(x, true))];
  if (onNext.length > 3) lines.push(`+${onNext.length - 3} more`);
  return { ...note, message: [...lines, ...tail].join('\n') };
}

// Keep the message under MAX_MESSAGE_BYTES. Lines go from the end (the overdue
// tail first) and "+N more" takes their place; a header goes with its first item.
const encoder = new TextEncoder();
const bytes = s => encoder.encode(s).length;
function fit(groups, tail) {
  const rows = groups.flatMap(g => g.items.map((x, i) => ({ head: i === 0 ? g.head : '', x, timed: g.timed })));
  const end = tail.length ? `\n${tail.join('\n')}` : '';
  const out = [];
  let size = bytes(end);
  const lines = i => (rows[i].head ? [rows[i].head, item(rows[i].x, rows[i].timed)] : [item(rows[i].x, rows[i].timed)]);
  for (let i = 0; i < rows.length; i++) {
    const add = lines(i);
    const addSize = bytes(add.join('\n')) + (out.length ? 1 : 0);
    const left = rows.length - i - 1;
    // This row must fit along with a "+N more" for whatever comes after it...
    if (size + addSize + (left ? bytes(`\n+${left} more`) : 0) > MAX_MESSAGE_BYTES) {
      // ...unless everything left fits as it is. This stops at the first row
      // over the limit, so it never lays out more than the limit can hold.
      const rest = [];
      let restSize = size;
      for (let j = i; j < rows.length && restSize <= MAX_MESSAGE_BYTES; j++) {
        const more = lines(j);
        restSize += bytes(more.join('\n')) + (out.length || rest.length ? 1 : 0);
        rest.push(...more);
      }
      if (restSize <= MAX_MESSAGE_BYTES) return [...out, ...rest].join('\n') + end;
      out.push(`+${rows.length - i} more`);
      break;
    }
    out.push(...add);
    size += addSize;
  }
  return out.join('\n') + end;
}

// "• Title · Client" on one line, "• 15:30 Title · Client" for a meeting when
// `timed`. The title is shortened to make room; the time and the client never
// are, so a line without a client means the task has none. The client is left
// out only when the line as shown already names it ("Invoice MSSP").
function item(x, timed) {
  const before = timed && x.m ? `${x.m} ` : '';
  const bare = line(x.t, '', before);
  if (!x.c || hasWord(bare, x.c)) return bare;
  // A long client gives way so the title keeps about 16 characters (on a meeting
  // line, where the time takes 6, that cuts the client to 10).
  const cap = Math.max(8, Math.min(CLIENT_MAX, LINE - 2 - len(before) - 3 - 16));
  const client = len(x.c) > cap ? [...x.c].slice(0, cap - 1).join('').trimEnd() + '…' : x.c;
  return line(x.t, CLIENT_DOT + client, before);
}
// Meetings with a time first, in time order; other tasks keep the app's order.
const byTime = (a, b) => (a.m && b.m ? cmp(a.m, b.m) : a.m ? -1 : b.m ? 1 : 0);

// Lay the line out at LINE; if what's printed has 8+ capitals, lay it out again narrower.
function line(title, after, before = '') {
  const at = width => `• ${before}${shorten(title, width - 2 - len(before) - len(after))}${after}`;
  const first = at(LINE);
  return (first.match(/\p{Lu}/gu) || []).length >= 8 ? at(LINE_WIDE) : first;
}

function shorten(title, room) {
  const chars = [...title];
  if (chars.length <= room) return title;
  let cut = chars.slice(0, room - 1);
  const plain = cut.join('').trimEnd();
  // End on a whole word when that loses only a few letters.
  if (chars[room - 1] !== ' ') {
    const space = cut.lastIndexOf(' ');
    if (space > 0 && cut.length - space <= 6) cut = cut.slice(0, space);
  }
  // Then tidy the end: no dangling punctuation, open bracket or little word.
  let s = cut.join('');
  for (let before; before !== s;) {
    before = s;
    s = s.replace(/[\s,.;:\/&+\-·(]+$/u, '');
    if ((s.match(/\(/g) || []).length > (s.match(/\)/g) || []).length) s = s.slice(0, s.lastIndexOf('('));
    const words = s.split(' ');
    if (words.length > 1 && SMALL_WORDS.has(words[words.length - 1].toLowerCase())) s = words.slice(0, -1).join(' ');
  }
  return (len(s) < 12 ? plain : s) + '…';
}

const len = s => [...s].length;
// Whole-word, case-insensitive search. One shared pattern: building a Unicode
// regex per client costs about half a millisecond each, too much for the cron's CPU budget.
const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
const isWordChar = c => c !== '' && WORD_CHAR.test(c);
function hasWord(text, word) {
  const t = text.toLowerCase(), w = word.toLowerCase();
  if (!w) return false;
  for (let i = t.indexOf(w); i !== -1; i = t.indexOf(w, i + 1)) {
    const before = i ? [...t.slice(Math.max(0, i - 2), i)].pop() : '';
    const cp = t.codePointAt(i + w.length);
    const after = cp === undefined ? '' : String.fromCodePoint(cp);
    if (!isWordChar(before) && !isWordChar(after)) return true;
  }
  return false;
}

/* ---------- Dates ---------- */

const keyFmt = new Map();
export function localParts(date, tz) {
  if (!keyFmt.has(tz)) {
    keyFmt.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
    }));
  }
  const p = Object.fromEntries(keyFmt.get(tz).formatToParts(date).map(x => [x.type, x.value]));
  return { key: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
}

const utcOf = k => { const [y, m, d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const daysBetween = (from, to) => Math.round((utcOf(to) - utcOf(from)) / 86400000);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function dayLabel(k, lang, withYear) {
  const opts = { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' };
  if (withYear) opts.year = 'numeric';
  return new Intl.DateTimeFormat(lang, opts).format(new Date(utcOf(k)));
}

/* ---------- Storage and validation ---------- */

async function stored(env) {
  const raw = await env.TODO.get('tasks');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const data = clean(parsed);
    if (data) data.at = Number.isFinite(parsed.at) ? parsed.at : 0;
    return data;
  } catch (e) { return null; }
}

const isKey = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(utcOf(s));
const oneLine = (s, max) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '');

function validTz(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
}
function validLang(lang) {
  try { return Intl.DateTimeFormat.supportedLocalesOf([lang]).length > 0; } catch (e) { return false; }
}

export function clean(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.tasks)) return null;
  return {
    v: 1,
    tz: typeof body.tz === 'string' && validTz(body.tz) ? body.tz : FALLBACK_TZ,
    lang: typeof body.lang === 'string' && validLang(body.lang) ? body.lang : FALLBACK_LANG,
    waiting: Number.isInteger(body.waiting) && body.waiting > 0 ? Math.min(body.waiting, 9999) : 0,
    ongoing: Number.isInteger(body.ongoing) && body.ongoing > 0 ? Math.min(body.ongoing, 9999) : 0, // ongoing tasks with no end date
    tasks: body.tasks.slice(0, 2000)
      .filter(x => x && isKey(x.d))
      .map(x => ({
        t: oneLine(x.t, 200), c: oneLine(x.c, 80), d: x.d, p: [1, 2, 3].includes(x.p) ? x.p : 2,
        ...(typeof x.m === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(x.m) ? { m: x.m } : {}), // a meeting's start time
        ...(x.o === 1 ? { o: 1 } : {}), // ongoing: its deadline is when it ends
        ...(x.b === 1 ? { b: 1 } : {}) // in the backlog until its deadline, when it comes back
      }))
      .filter(x => x.t)
  };
}

function sendHour(env) {
  const n = Number.parseInt(env.SEND_HOUR, 10);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : 8;
}

/* ---------- Requests ---------- */

// Tries up to three times over a few seconds; a brief ntfy hiccup shouldn't cost
// the morning summary (the cron also retries every 15 minutes for three hours).
export async function notify(env, { title, message, tags, priority }, waits = [1000, 3000]) {
  if (!env.NTFY_TOPIC) throw new Error('NTFY_TOPIC is not set');
  const headers = { 'content-type': 'application/json' };
  if (env.NTFY_TOKEN) headers.authorization = `Bearer ${env.NTFY_TOKEN}`;
  const body = JSON.stringify({ topic: env.NTFY_TOPIC, title, message, tags, priority, click: env.APP_URL || undefined });
  let problem = '';
  for (let attempt = 0; attempt <= waits.length; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, waits[attempt - 1]));
    try {
      const res = await fetch((env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/+$/, '') + '/', { method: 'POST', headers, body });
      if (res.ok) return;
      problem = `ntfy answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`;
      if (res.status >= 400 && res.status < 500 && res.status !== 429) break; // won't fix itself
    } catch (e) {
      problem = `ntfy unreachable: ${e && e.message}`;
    }
    console.error(`notify attempt ${attempt + 1} failed: ${problem}`);
  }
  throw new Error(problem);
}

async function authorized(request, secret) {
  const m = /^Bearer (.+)$/.exec(request.headers.get('authorization') || '');
  if (!m || !secret) return false;
  const a = new TextEncoder().encode(m[1]);
  const b = new TextEncoder().encode(secret);
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
}

// The phone's key reads the copy and turns notifications on or off for a phone; it
// can't change the list. One that's short, or the same as SYNC_KEY (which would let
// the phone change the list), counts as not set.
const VIEW_ROUTES = ['GET /tasks', 'PUT /push', 'DELETE /push'];
function viewKey(env) {
  const k = env.VIEW_KEY;
  return typeof k === 'string' && k.length >= 16 && k !== env.SYNC_KEY ? k : '';
}

function corsHeaders(request, env) {
  const origin = request.headers.get('origin');
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const headers = { vary: 'origin' };
  if (origin && allowed.includes(origin)) {
    Object.assign(headers, {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, PUT, POST, DELETE, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type, x-todo-browser, x-todo-claim',
      'access-control-max-age': '86400'
    });
  }
  return headers;
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'content-type': 'application/json' } });
}
