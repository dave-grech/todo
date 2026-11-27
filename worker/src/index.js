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
// Secrets (wrangler secret put): SYNC_KEY, NTFY_TOPIC, optional NTFY_TOKEN.
// Vars (wrangler.toml): SEND_HOUR, ALLOWED_ORIGINS, optional APP_URL (tap target),
// NTFY_SERVER, DEBUG_TEXT ("1" lets POST /test return the summary text; local dev only).

const MAX_BODY = 200_000;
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
    if (!['PUT /tasks', 'DELETE /tasks', 'POST /test'].includes(route)) {
      return json({ error: 'not found' }, 404, headers);
    }
    if (!(await authorized(request, env))) return json({ error: 'unauthorized' }, 401, headers);

    const browser = request.headers.get('x-todo-browser') || '';
    const known = BROWSER_ID.test(browser);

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

    // POST /test sends today's summary now; ?dry=1 doesn't send. Only the title
    // (date and counts) comes back, so the key alone can't read the task list.
    const data = await stored(env);
    if (!data) return json({ error: 'no tasks yet' }, 404, headers);
    const note = summary(data, new Date());
    const send = searchParams.get('dry') !== '1';
    if (send) {
      try {
        await notify(env, { ...note, title: `Test · ${note.title}` });
      } catch (e) {
        return json({ ok: false, error: String(e && e.message) }, 502, headers);
      }
    }
    const body = { ok: true, sent: send, title: note.title, syncedAt: new Date(data.at).toISOString() };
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

export async function morning(env, now) {
  const data = await stored(env);
  if (!data) return 'no data';
  const { key, hour } = localParts(now, data.tz);
  const start = sendHour(env);
  if (hour < start || hour >= start + CATCH_UP_HOURS) return 'not time';
  if ((await env.TODO.get('sent')) === key) return 'already sent';
  if (now - data.at > STALE_DAYS * DAY_MS) {
    // One notice per stale copy, then silence until the list syncs again.
    if ((await env.TODO.get('paused')) === String(data.at)) return 'paused';
    await notify(env, pausedNote(data));
    await env.TODO.put('paused', String(data.at), { expirationTtl: (COPY_TTL_DAYS + 1) * DAY_S });
    await env.TODO.put('sent', key, { expirationTtl: 3 * DAY_S });
    return 'paused notice';
  }
  await notify(env, summary(data, now));
  await env.TODO.put('sent', key, { expirationTtl: 3 * DAY_S });
  return 'sent';
}

export function pausedNote(data) {
  const last = localParts(new Date(data.at), data.tz).key;
  return {
    title: 'Morning summary paused',
    message: `Your to-do list hasn't synced since ${dayLabel(last, data.lang)}. Open it on your computer. If its footer doesn't show the phone summary, open your connect link again.`
  };
}

/* ---------- Summary text ---------- */

export function summary(data, now) {
  const today = localParts(now, data.tz).key;
  const lang = data.lang;
  // Same order as the app's groups: higher priority first, then earlier deadline.
  const overdue = data.tasks.filter(x => x.d < today).sort((a, b) => b.p - a.p || cmp(a.d, b.d));
  const due = data.tasks.filter(x => x.d === today).sort((a, b) => b.p - a.p);
  const line = x => x.t + (x.c ? ` · ${x.c}` : '');

  const counts = [];
  if (due.length) counts.push(`${due.length} due today`);
  if (overdue.length) counts.push(`${overdue.length} overdue`);
  const title = `${dayLabel(today, lang)} · ${counts.length ? counts.join(', ') : 'Nothing due today'}`;

  // Today's tasks first: they're what the lock screen shows, and if a long list
  // has to be cut, the overdue tail goes before anything due today.
  const lines = [
    ...due.map(x => `• ${line(x)}${x.p === 3 ? ' · High' : ''}`),
    ...overdue.map(x => {
      const late = daysBetween(x.d, today);
      return `• ${line(x)} · ${late === 1 ? 'due yesterday' : `${late} days late`}`;
    })
  ];

  if (!lines.length) {
    const next = data.tasks.filter(x => x.d > today).sort((a, b) => cmp(a.d, b.d) || b.p - a.p)[0];
    lines.push(next
      ? `Next: ${line(next)}, ${daysBetween(today, next.d) === 1 ? 'tomorrow' : dayLabel(next.d, lang, next.d.slice(0, 4) !== today.slice(0, 4))}`
      : 'No deadlines coming up.');
  }

  const tail = data.waiting ? ['', `Waiting on client: ${data.waiting}`] : [];
  return { title, message: fit(lines, tail) };
}

// Keep the message under ntfy's text limit, ending with "+N more" if cut.
function fit(lines, tail) {
  const bytes = s => new TextEncoder().encode(s).length;
  const all = [...lines, ...tail].join('\n');
  if (bytes(all) <= MAX_MESSAGE_BYTES) return all;
  const kept = [];
  for (const l of lines) {
    const more = `+${lines.length - kept.length - 1} more`;
    if (bytes([...kept, l, more, ...tail].join('\n')) > MAX_MESSAGE_BYTES) break;
    kept.push(l);
  }
  return [...kept, `+${lines.length - kept.length} more`, ...tail].join('\n');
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
    tasks: body.tasks.slice(0, 2000)
      .filter(x => x && isKey(x.d))
      .map(x => ({ t: oneLine(x.t, 200), c: oneLine(x.c, 80), d: x.d, p: [1, 2, 3].includes(x.p) ? x.p : 2 }))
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
export async function notify(env, { title, message }, waits = [1000, 3000]) {
  if (!env.NTFY_TOPIC) throw new Error('NTFY_TOPIC is not set');
  const headers = { 'content-type': 'application/json' };
  if (env.NTFY_TOKEN) headers.authorization = `Bearer ${env.NTFY_TOKEN}`;
  const body = JSON.stringify({ topic: env.NTFY_TOPIC, title, message, click: env.APP_URL || undefined });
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

async function authorized(request, env) {
  const m = /^Bearer (.+)$/.exec(request.headers.get('authorization') || '');
  if (!m || !env.SYNC_KEY) return false;
  const a = new TextEncoder().encode(m[1]);
  const b = new TextEncoder().encode(env.SYNC_KEY);
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
}

function corsHeaders(request, env) {
  const origin = request.headers.get('origin');
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const headers = { vary: 'origin' };
  if (origin && allowed.includes(origin)) {
    Object.assign(headers, {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'PUT, POST, DELETE, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type, x-todo-browser, x-todo-claim',
      'access-control-max-age': '86400'
    });
  }
  return headers;
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'content-type': 'application/json' } });
}
