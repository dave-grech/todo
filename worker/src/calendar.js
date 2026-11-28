// Work events from a Google Calendar, for the to-do list's calendar import.
//
// CALENDAR_ICS (a secret) is the calendar's "Secret address in iCal format".
// GET /calendar reads it fresh each time and returns the events of the next
// CAL_DAYS days whose description has a line starting with "work". The rest of
// that line is the client ("work MSSP" gives MSSP). A repeating event only gives
// its next occurrence, so a weekly meeting is one task at a time, not four.
// Invitations the calendar's owner declined or hasn't answered are left out.
// The page adds each event once and remembers it, so nothing is stored here.
import ICAL from 'ical.js';

export const CAL_DAYS = 30;
const MAX_ICS_CHARS = 5_000_000;
const MAX_EVENTS = 200;
const MAX_STEPS = 5000; // recurrence steps per event, so a daily event from years ago can't run away
const DAY_MS = 86_400_000;

export async function workEvents(env, tz, now = new Date()) {
  const url = calendarUrl(env.CALENDAR_ICS);
  if (!url) return { error: 'no calendar', status: 404 };
  try {
    const res = await fetch(url, { headers: { accept: 'text/calendar' } });
    // Google answers 404 once the secret address has been reset.
    if (!res.ok) return { error: `calendar answered ${res.status}`, status: 502 };
    if (Number(res.headers && res.headers.get && res.headers.get('content-length')) > MAX_ICS_CHARS) return { error: 'calendar too large', status: 502 };
    const text = await res.text();
    if (text.length > MAX_ICS_CHARS) return { error: 'calendar too large', status: 502 };
    if (!text.includes('BEGIN:VCALENDAR')) return { error: 'not a calendar', status: 502 };
    return { events: parseWork(text, tz, now, ownerOf(url)) };
  } catch (e) {
    console.error(`calendar failed: ${e && e.message}`);
    return { error: 'calendar unreachable', status: 502 };
  }
}

function calendarUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const u = new URL(value.trim().replace(/^webcal:\/\//i, 'https://'));
    return u.protocol === 'https:' ? u.href : null;
  } catch (e) {
    return null;
  }
}

// Google's address names the calendar: .../calendar/ical/<you@gmail.com>/private-.../basic.ics
function ownerOf(url) {
  try {
    const parts = new URL(url).pathname.split('/');
    const id = decodeURIComponent(parts[parts.indexOf('ical') + 1] || '');
    return id.includes('@') ? id.toLowerCase() : '';
  } catch (e) {
    return '';
  }
}

export function parseWork(text, tz, now, owner = '') {
  const from = dayKey(now, tz);
  const until = addDays(from, CAL_DAYS);
  const { zones, groups } = pickBlocks(text, from);
  if (!groups.length) return [];
  for (const z of zones) {
    try {
      ICAL.TimezoneService.register(new ICAL.Component(ICAL.parse(z)));
    } catch (e) { /* an unreadable zone: its times read as floating */ }
  }
  const lo = ICAL.Time.fromJSDate(new Date(Date.parse(from) - 2 * DAY_MS), true);
  const hi = ICAL.Time.fromJSDate(new Date(Date.parse(until) + 2 * DAY_MS), true);

  const read = (uid, ev, start, rid) => {
    if (!start) return null;
    const status = String(ev.component.getFirstPropertyValue('status') || '').toUpperCase();
    if (status === 'CANCELLED') return null;
    if (owner && !answeredYes(ev.component, owner)) return null;
    const work = workLine(plainText(String(ev.description || '')));
    if (!work) return null;
    const d = dayOf(start, tz);
    if (d < from || d > until) return null;
    return {
      // An occurrence is known by its original date, which survives moves and time changes.
      id: rid ? `${uid}/${rid.year}-${pad(rid.month)}-${pad(rid.day)}` : uid,
      t: oneLine(String(ev.summary || ''), 200) || 'Calendar event',
      c: oneLine(work.client, 80),
      d,
      time: start.isDate ? null : timeOf(start, tz),
      notes: [oneLine(String(ev.location || ''), 200), work.rest].filter(Boolean).join('\n').slice(0, 2000)
    };
  };
  const earlier = (a, b) => cmp(a.d, b.d) < 0 || (a.d === b.d && cmp(a.time || '', b.time || '') < 0);

  const out = [];
  for (const blocks of groups) {
    // Each event (with its edited occurrences) is read on its own, so one broken
    // event can't stop the others.
    try {
      const cal = new ICAL.Component(ICAL.parse(['BEGIN:VCALENDAR', 'VERSION:2.0', ...blocks, 'END:VCALENDAR'].join('\r\n')));
      let master = null;
      const edits = [];
      for (const ve of cal.getAllSubcomponents('vevent')) {
        if (ve.hasProperty('recurrence-id')) edits.push(ve);
        else master = ve;
      }
      const uid = String((master || edits[0]).getFirstPropertyValue('uid') || '');
      const editEvents = edits.map(ve => new ICAL.Event(ve));
      if (!master) {
        // Edited occurrences whose series isn't in the file: take them as they are.
        for (const ev of editEvents) { const e = read(uid, ev, ev.startDate, ev.recurrenceId); if (e) out.push(e); }
        continue;
      }
      const ev = new ICAL.Event(master, { strictExceptions: true, exceptions: edits });
      if (!ev.isRecurring()) { const e = read(uid, ev, ev.startDate, null); if (e) out.push(e); continue; }
      let first = null;
      const consider = e => { if (e && (!first || earlier(e, first))) first = e; };
      // Regular occurrences: steps outside the window (with slack for time zones)
      // are skipped cheaply. Edited ones are checked where they moved to.
      const it = ev.iterator();
      for (let i = 0, next; i < MAX_STEPS && (next = it.next()); i++) {
        if (next.compare(hi) > 0) break;
        if (next.compare(lo) < 0) continue;
        const o = ev.getOccurrenceDetails(next);
        if (o.item !== ev) continue;
        consider(read(uid, ev, o.startDate, o.recurrenceId));
      }
      for (const e of editEvents) consider(read(uid, e, e.startDate, e.recurrenceId));
      if (first) out.push(first);
    } catch (e) {
      console.error(`skipped an unreadable event: ${e && e.message}`);
    }
  }
  return out.sort((a, b) => cmp(a.d, b.d) || cmp(a.time || '', b.time || '') || cmp(a.t, b.t)).slice(0, MAX_EVENTS);
}

// Skip invitations from others that the owner declined or hasn't answered.
function answeredYes(component, owner) {
  for (const a of component.getAllProperties('attendee')) {
    const who = String(a.getFirstValue() || '').replace(/^mailto:/i, '').toLowerCase();
    if (who !== owner) continue;
    const said = String(a.getParameter('partstat') || '').toUpperCase();
    if (said === 'DECLINED' || said === 'NEEDS-ACTION') return false;
  }
  return true;
}

// Only the events that mention "work" go to the full parser, which keeps a big
// calendar cheap: a plain text scan finds them, then every block with the same
// UID comes along (a moved occurrence of a repeating event is its own block).
// "work" may have a line fold (newline + space) between any two letters. Block
// edges are matched at line starts, since descriptions can contain "END:VEVENT".
const WORK = /w(?:\r?\n[ \t])?o(?:\r?\n[ \t])?r(?:\r?\n[ \t])?k/gi;
function pickBlocks(text, from) {
  const zones = [];
  for (let i = lineStart(text, 'BEGIN:VTIMEZONE', 0); i !== -1; i = lineStart(text, 'BEGIN:VTIMEZONE', i + 1)) {
    const end = blockEnd(text, 'END:VTIMEZONE', i);
    if (end === -1) break;
    zones.push(text.slice(i, end));
  }
  const spans = new Map(); // start -> end
  const uids = new Set();
  WORK.lastIndex = 0;
  for (let m; (m = WORK.exec(text));) {
    const start = lastLineStart(text, 'BEGIN:VEVENT', m.index);
    const end = start === -1 ? -1 : blockEnd(text, 'END:VEVENT', start);
    if (start === -1 || end === -1 || end <= m.index) continue; // not inside an event
    if (!spans.has(start)) {
      spans.set(start, end);
      const uid = /\nUID:([^\r\n]*)/.exec(text.slice(start, end));
      if (uid) uids.add(uid[1]);
    }
    WORK.lastIndex = end;
  }
  for (const uid of uids) {
    const needle = `\nUID:${uid}`;
    for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + 1)) {
      const after = text[i + needle.length];
      if (after !== '\r' && after !== '\n') continue; // a longer UID that starts the same
      const start = lastLineStart(text, 'BEGIN:VEVENT', i);
      const end = start === -1 ? -1 : blockEnd(text, 'END:VEVENT', start);
      if (start !== -1 && end > i && !spans.has(start)) spans.set(start, end);
    }
  }
  // Group by UID, dropping one-off events that are long over (most of a
  // calendar's history), so the parse stays small as the years go by.
  const old = addDays(from, -2).replace(/-/g, '');
  const groups = new Map();
  for (const [s, e] of [...spans].sort((a, b) => a[0] - b[0])) {
    const block = text.slice(s, e);
    const once = !/\n(RRULE|RDATE|RECURRENCE-ID)[;:]/.test(block);
    const start = /\nDTSTART[^:\r\n]*:(\d{8})/.exec(block);
    if (once && start && start[1] < old) continue;
    const uid = (/\nUID:([^\r\n]*)/.exec(block) || [])[1] || `#${s}`;
    if (!groups.has(uid)) groups.set(uid, []);
    groups.get(uid).push(block);
  }
  return { zones, groups: [...groups.values()] };
}
// Index of `word` at the start of a line, at or after `from`.
function lineStart(text, word, from) {
  for (let i = text.indexOf(word, from); i !== -1; i = text.indexOf(word, i + 1)) {
    if (i === 0 || text[i - 1] === '\n') return i;
  }
  return -1;
}
function lastLineStart(text, word, before) {
  for (let i = text.lastIndexOf(word, before); i !== -1; i = i ? text.lastIndexOf(word, i - 1) : -1) {
    if (i === 0 || text[i - 1] === '\n') return i;
  }
  return -1;
}
// End (exclusive) of the block whose closing line is `word`, or -1.
function blockEnd(text, word, from) {
  for (let i = text.indexOf(`\n${word}`, from); i !== -1; i = text.indexOf(`\n${word}`, i + 1)) {
    const after = text[i + 1 + word.length];
    if (after === undefined || after === '\r' || after === '\n') return i + 1 + word.length;
  }
  return -1;
}

// The description line that starts with the word "work", and everything else.
// "Work's", "work/life", "work-life" and "work.com" don't count.
function workLine(text) {
  const lines = text.split('\n');
  const i = lines.findIndex(l => /^\s*work(?![\p{L}\p{N}]|['’\/.\-]\p{L})/iu.test(l));
  if (i === -1) return null;
  const client = lines[i].replace(/^\s*work/i, '').replace(/^[\s:·\-–—]+/u, '').replace(/[\s.,;:\-–—]+$/u, '');
  const rest = lines.filter((_, j) => j !== i).join('\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  return { client, rest };
}

// Google Calendar stores formatted descriptions as HTML, and adds a block of
// join details for events with a Meet link. Plain text with "<https://...>" or
// "<name@mail>" in it stays as it is.
const TAG = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi;
function plainText(s) {
  let t = s.replace(/\r\n?/g, '\n');
  if (/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/i.test(t)) {
    t = t.replace(/<a\b[^>]*?href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
      const text = label.replace(TAG, '').trim();
      return !text || text === href ? href : `${text} (${href})`;
    })
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?(p|div|ul|ol|li|h[1-6]|tr|table)\b[^>]*>/gi, '\n')
      .replace(TAG, '')
      .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\d+);/g, (_, n) => char(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => char(parseInt(n, 16)))
      .replace(/&amp;/gi, '&')
      .replace(/\n[ \t]*(?=\n)/g, ''); // </div><div> is one line break, not a blank line
  }
  return t.replace(/-::~[:~]*::-[\s\S]*?-::~[:~]*::-/g, '').replace(/-::~[:~]*::-/g, '');
}
const char = n => (Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');

/* ---------- Dates ---------- */

const fmts = new Map();
function partsIn(date, tz) {
  if (!fmts.has(tz)) {
    fmts.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }));
  }
  return Object.fromEntries(fmts.get(tz).formatToParts(date).map(x => [x.type, x.value]));
}
const pad = n => String(n).padStart(2, '0');
function dayKey(date, tz) { const p = partsIn(date, tz); return `${p.year}-${p.month}-${p.day}`; }
function addDays(k, n) {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
// All-day dates and floating times (no time zone) mean the same wall date
// everywhere; anything else is converted to the list's time zone.
const floating = t => !t.zone || t.zone.tzid === 'floating';
function dayOf(t, tz) {
  if (t.isDate || floating(t)) return `${t.year}-${pad(t.month)}-${pad(t.day)}`;
  return dayKey(t.toJSDate(), tz);
}
function timeOf(t, tz) {
  if (floating(t)) return `${pad(t.hour)}:${pad(t.minute)}`;
  const p = partsIn(t.toJSDate(), tz);
  return `${p.hour}:${p.minute}`;
}

const oneLine = (s, max) => s.replace(/\s+/g, ' ').trim().slice(0, max);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
