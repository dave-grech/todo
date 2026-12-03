import assert from 'node:assert/strict';
import { parseWork, workEvents } from '../src/calendar.js';

// A calendar in the shape Google exports: CRLF lines, VTIMEZONE, folded long lines.
const ics = lines => lines.join('\r\n') + '\r\n';
const MALTA = [
  'BEGIN:VTIMEZONE', 'TZID:Europe/Malta', 'X-LIC-LOCATION:Europe/Malta',
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'TZNAME:CEST', 'DTSTART:19700329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'TZNAME:CET', 'DTSTART:19701025T030000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
  'END:VTIMEZONE'
];
const ev = (uid, props) => ['BEGIN:VEVENT', `UID:${uid}`, ...props, 'END:VEVENT'];
const cal = ics([
  'BEGIN:VCALENDAR', 'PRODID:-//Google Inc//Google Calendar 70.9054//EN', 'VERSION:2.0', 'X-WR-CALNAME:Work and life',
  ...MALTA,
  ...ev('timed@google.com', ['DTSTART;TZID=Europe/Malta:20261201T100000', 'DTEND;TZID=Europe/Malta:20261201T110000', 'SUMMARY:Advent podcast recording', 'DESCRIPTION:work MSSP', 'LOCATION:Studio 2']),
  ...ev('allday@google.com', ['DTSTART;VALUE=DATE:20261203', 'DTEND;VALUE=DATE:20261204', 'SUMMARY:Homepage review', 'DESCRIPTION:Work: Harbor Dental\\nBring the brief']),
  ...ev('personal@google.com', ['DTSTART;VALUE=DATE:20261202', 'SUMMARY:Dinner', 'DESCRIPTION:Homework for the kids\\nnetwork the printer']),
  ...ev('html@google.com', ['DTSTART:20261204T150000Z', 'SUMMARY:Call with Alex', 'DESCRIPTION:<b>work</b>&nbsp;Alex<br>Agenda: logo &amp; prints<br><a href="https://example.com">https://example.com</a>']),
  // Weekly on Tuesdays at 09:00: 1 Dec skipped, 8 Dec moved to Wednesday 9 Dec.
  ...ev('weekly@google.com', ['DTSTART;TZID=Europe/Malta:20261020T090000', 'RRULE:FREQ=WEEKLY;BYDAY=TU', 'EXDATE;TZID=Europe/Malta:20261201T090000', 'SUMMARY:Slate standup', 'DESCRIPTION:work Lizard']),
  ...ev('weekly@google.com', ['RECURRENCE-ID;TZID=Europe/Malta:20261208T090000', 'DTSTART;TZID=Europe/Malta:20261209T140000', 'SUMMARY:Slate standup (moved)', 'DESCRIPTION:work Lizard']),
  // Weekly on Wednesdays: 2 Dec cancelled, so the next one is 9 Dec.
  ...ev('weekly2@google.com', ['DTSTART;TZID=Europe/Malta:20261021T100000', 'RRULE:FREQ=WEEKLY;BYDAY=WE', 'SUMMARY:Design review', 'DESCRIPTION:work Fowler']),
  ...ev('weekly2@google.com', ['RECURRENCE-ID;TZID=Europe/Malta:20261202T100000', 'DTSTART;TZID=Europe/Malta:20261202T100000', 'STATUS:CANCELLED', 'SUMMARY:Design review', 'DESCRIPTION:work Fowler']),
  ...ev('far@google.com', ['DTSTART;VALUE=DATE:20270115', 'SUMMARY:Too far', 'DESCRIPTION:work']),
  ...ev('past@google.com', ['DTSTART;VALUE=DATE:20261127', 'SUMMARY:Yesterday', 'DESCRIPTION:work']),
  // Late on 30 Nov in UTC is already 1 Dec in Malta.
  ...ev('utc@google.com', ['DTSTART:20261130T233000Z', 'SUMMARY:Invoice run', 'DESCRIPTION:work']),
  // "work" split by a line fold, after a long first line, with a Meet block.
  ...ev('folded@google.com', ['DTSTART;VALUE=DATE:20261205', 'SUMMARY:Fowler kickoff',
    'DESCRIPTION:Notes from the brief that run long enough to need a fold\\nwo',
    ' rk Fowler\\n-::~:~::~:~:~:~::~:~::-\\nJoin with Google Meet: https://meet.google.com/abc\\n-::~:~::~:~:~:~::~:~::-\\nPark at the back']),
  // An edited occurrence whose series isn't in the file.
  ...ev('orphan@google.com', ['RECURRENCE-ID:20261210T080000Z', 'DTSTART:20261210T080000Z', 'SUMMARY:Orphan edit', 'DESCRIPTION:work Alex']),
  'END:VCALENDAR'
]);

const now = new Date(Date.UTC(2026, 10, 28, 8)); // Sat 28 Nov 2026, 09:00 in Malta
const got = parseWork(cal, 'Europe/Malta', now);
const by = id => got.find(e => e.id === id);

// Timed event: the client comes from the "work" line, the time is local.
assert.deepEqual(by('timed@google.com'), { id: 'timed@google.com', t: 'Advent podcast recording', c: 'MSSP', d: '2026-12-01', time: '10:00', notes: 'Studio 2' });
// All-day event: no time; "Work:" works too; the other lines become notes.
assert.deepEqual(by('allday@google.com'), { id: 'allday@google.com', t: 'Homepage review', c: 'Harbor Dental', d: '2026-12-03', time: null, notes: 'Bring the brief' });
// "work" only counts as the first word of a line.
assert.equal(by('personal@google.com'), undefined);
// HTML descriptions are read as text; UTC times are converted.
assert.deepEqual(by('html@google.com'), { id: 'html@google.com', t: 'Call with Alex', c: 'Alex', d: '2026-12-04', time: '16:00', notes: 'Agenda: logo & prints\nhttps://example.com' });
// Repeats: only the next occurrence, skipping EXDATE and cancelled ones, following moves.
const series = id => got.filter(e => e.id.startsWith(`${id}/`)).map(e => `${e.id} ${e.d} ${e.time} ${e.t}`);
assert.deepEqual(series('weekly@google.com'), ['weekly@google.com/2026-12-08 2026-12-09 14:00 Slate standup (moved)']);
assert.deepEqual(series('weekly2@google.com'), ['weekly2@google.com/2026-12-09 2026-12-09 10:00 Design review']);
// Window: today to 30 days ahead.
assert.equal(by('far@google.com'), undefined);
assert.equal(by('past@google.com'), undefined);
assert.equal(by('utc@google.com').d, '2026-12-01');
assert.equal(by('utc@google.com').time, '00:30');
assert.equal(by('utc@google.com').c, '');
// A fold inside "work" still matches; the Meet block is dropped.
assert.deepEqual(by('folded@google.com'), { id: 'folded@google.com', t: 'Fowler kickoff', c: 'Fowler', d: '2026-12-05', time: null, notes: 'Notes from the brief that run long enough to need a fold\n\nPark at the back' });
assert.equal(by('orphan@google.com/2026-12-10').c, 'Alex');
// Sorted by day, then time.
assert.deepEqual(got.map(e => e.d), [...got.map(e => e.d)].sort());

// A calendar with no work events is cheap and empty.
assert.deepEqual(parseWork(ics(['BEGIN:VCALENDAR', 'VERSION:2.0', ...ev('x', ['DTSTART;VALUE=DATE:20261201', 'SUMMARY:Gym']), 'END:VCALENDAR']), 'Europe/Malta', now), []);

// Daily events from years ago don't run away.
const daily = ics(['BEGIN:VCALENDAR', 'VERSION:2.0', ...ev('daily', ['DTSTART:20200101T070000Z', 'RRULE:FREQ=DAILY', 'SUMMARY:Inbox zero', 'DESCRIPTION:work']), 'END:VCALENDAR']);
const t0 = performance.now();
const d = parseWork(daily, 'Europe/Malta', now);
assert.deepEqual(d.map(e => `${e.id} ${e.d} ${e.time}`), ['daily/2026-11-28 2026-11-28 08:00']);
assert.ok(performance.now() - t0 < 2000);

// Review cases.
const one = (...events) => ics(['BEGIN:VCALENDAR', 'VERSION:2.0', ...MALTA, ...events.flat(), 'END:VCALENDAR']);
const ME = 'me@gmail.com';
// A Monday meeting moved from 16 Nov to Thu 3 Dec still comes in, ahead of the next regular one.
let r = parseWork(one(
  ev('mon', ['DTSTART;TZID=Europe/Malta:20261012T100000', 'RRULE:FREQ=WEEKLY;BYDAY=MO', 'SUMMARY:Acme sync', 'DESCRIPTION:work Acme']),
  ev('mon', ['RECURRENCE-ID;TZID=Europe/Malta:20261116T100000', 'DTSTART;TZID=Europe/Malta:20261129T120000', 'SUMMARY:Acme sync (moved)', 'DESCRIPTION:work Acme'])
), 'Europe/Malta', now);
assert.deepEqual(r.map(e => `${e.id} ${e.d}`), ['mon/2026-11-16 2026-11-29']);
// The last occurrence of a finished series, moved into the window.
r = parseWork(one(
  ev('end', ['DTSTART;TZID=Europe/Malta:20261102T100000', 'RRULE:FREQ=WEEKLY;UNTIL=20261123T090000Z', 'SUMMARY:Wrap-up', 'DESCRIPTION:work Acme']),
  ev('end', ['RECURRENCE-ID;TZID=Europe/Malta:20261123T100000', 'DTSTART;TZID=Europe/Malta:20261202T100000', 'SUMMARY:Wrap-up', 'DESCRIPTION:work Acme'])
), 'Europe/Malta', now);
assert.deepEqual(r.map(e => e.d), ['2026-12-02']);
// Invitations: declined or unanswered ones stay out; accepted and tentative come in.
const invite = (uid, said) => ev(uid, ['DTSTART:20261202T090000Z', `SUMMARY:${uid}`, 'DESCRIPTION:work Beta', 'ORGANIZER:mailto:someone@beta.com', `ATTENDEE;PARTSTAT=${said}:mailto:Me@Gmail.com`]);
r = parseWork(one(invite('declined', 'DECLINED'), invite('pending', 'NEEDS-ACTION'), invite('accepted', 'ACCEPTED'), invite('maybe', 'TENTATIVE')), 'Europe/Malta', now, ME);
assert.deepEqual(r.map(e => e.id).sort(), ['accepted', 'maybe']);
// "END:VEVENT" inside a description, and a broken event, don't sink the rest.
const quiet = console.error; console.error = () => {};
r = parseWork(one(
  ev('odd', ['DTSTART;VALUE=DATE:20261202', 'SUMMARY:Odd', 'DESCRIPTION:work Beta END:VEVENT and more']),
  ev('broken', ['DTSTART:20261201T0800', 'SUMMARY:Broken', 'DESCRIPTION:work Beta']),
  ev('fine', ['DTSTART;VALUE=DATE:20261203', 'SUMMARY:Fine', 'DESCRIPTION:work Beta'])
), 'Europe/Malta', now);
console.error = quiet;
assert.deepEqual(r.map(e => e.id), ['odd', 'fine']);
// HTML: block tags start lines, links keep their address; plain "<https://...>" stays.
r = parseWork(one(
  ev('h1', ['DTSTART;VALUE=DATE:20261202', 'SUMMARY:H1', 'DESCRIPTION:Agenda<div>work Acme</div><div>Bring laptop</div><a href="https://x.example/b">Brief</a>']),
  ev('h2', ['DTSTART;VALUE=DATE:20261202', 'SUMMARY:H2', 'DESCRIPTION:work Acme\\nJoin: <https://teams.example/abc>\\nJane <jane@acme.com>'])
), 'Europe/Malta', now);
assert.deepEqual(r.map(e => [e.c, e.notes]), [['Acme', 'Agenda\nBring laptop\nBrief (https://x.example/b)'], ['Acme', 'Join: <https://teams.example/abc>\nJane <jane@acme.com>']]);
// Only the word "work" counts.
r = parseWork(one(
  ev('w1', ['DTSTART;VALUE=DATE:20261202', 'SUMMARY:Party', "DESCRIPTION:Work's Christmas party"]),
  ev('w2', ['DTSTART;VALUE=DATE:20261202', 'SUMMARY:Talk', 'DESCRIPTION:Work/life talk']),
  ev('w3', ['DTSTART;VALUE=DATE:20261202', 'SUMMARY:Seminar', 'DESCRIPTION:Work-life balance']),
  ev('w4', ['DTSTART;VALUE=DATE:20261202', 'SUMMARY:Meeting', 'DESCRIPTION:Work - Harbor Dental'])
), 'Europe/Malta', now);
assert.deepEqual(r.map(e => `${e.id} ${e.c}`), ['w4 Harbor Dental']);

// workEvents: missing or broken link.
assert.deepEqual(await workEvents({}, 'Europe/Malta', now), { error: 'no calendar', status: 404 });
assert.deepEqual(await workEvents({ CALENDAR_ICS: 'http://insecure.example/x.ics' }, 'Europe/Malta', now), { error: 'no calendar', status: 404 });
const realFetch = globalThis.fetch;
let asked = '';
globalThis.fetch = async url => { asked = url; return { ok: false, status: 404, text: async () => '' }; };
assert.deepEqual(await workEvents({ CALENDAR_ICS: 'webcal://calendar.example/private.ics' }, 'Europe/Malta', now), { error: 'calendar answered 404', status: 502 });
assert.equal(asked, 'https://calendar.example/private.ics');
globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => '<html>sign in</html>' });
assert.deepEqual(await workEvents({ CALENDAR_ICS: 'https://calendar.example/x.ics' }, 'Europe/Malta', now), { error: 'not a calendar', status: 502 });
globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => cal });
assert.equal((await workEvents({ CALENDAR_ICS: 'https://calendar.example/x.ics' }, 'Europe/Malta', now)).events.length, got.length);
globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => one(invite('declined', 'DECLINED'), invite('accepted', 'ACCEPTED')) });
assert.deepEqual((await workEvents({ CALENDAR_ICS: 'https://calendar.google.com/calendar/ical/me%40gmail.com/private-abc/basic.ics' }, 'Europe/Malta', now)).events.map(e => e.id), ['accepted']);
globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => { throw new Error('connection reset'); } });
const origErr = console.error; console.error = () => {};
assert.deepEqual(await workEvents({ CALENDAR_ICS: 'https://calendar.example/x.ics' }, 'Europe/Malta', now), { error: 'calendar unreachable', status: 502 });
console.error = origErr;
globalThis.fetch = realFetch;

// The route: behind the sync key, tz from the page, GET allowed by CORS.
{
  const { default: worker } = await import('../src/index.js');
  if (!crypto.subtle.timingSafeEqual) crypto.subtle.timingSafeEqual = (a, b) => a.byteLength === b.byteLength && a.every((x, i) => x === b[i]);
  const env = { SYNC_KEY: 'k'.repeat(32), ALLOWED_ORIGINS: 'https://dave-grech.github.io', TODO: { get: async () => null } };
  const get = (path, key = env.SYNC_KEY) => worker.fetch(new Request(`https://w.example${path}`, { headers: { authorization: `Bearer ${key}`, origin: 'https://dave-grech.github.io' } }), env);
  assert.equal((await get('/calendar', 'x'.repeat(32))).status, 401);
  let r = await get('/calendar');
  assert.equal(r.status, 404);
  assert.deepEqual(await r.json(), { error: 'no calendar' });
  env.CALENDAR_ICS = 'https://calendar.example/x.ics';
  // The route reads today's date, so its event is a few days from now.
  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
  const routeCal = ics(['BEGIN:VCALENDAR', 'VERSION:2.0', ...MALTA,
    ...ev('timed@google.com', [`DTSTART;TZID=Europe/Malta:${soon}T100000`, `DTEND;TZID=Europe/Malta:${soon}T110000`, 'SUMMARY:Advent podcast recording', 'DESCRIPTION:work MSSP']),
    'END:VCALENDAR']);
  globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => routeCal });
  r = await get('/calendar?tz=America/New_York');
  const body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(body.days, 30);
  assert.equal(body.events.find(e => e.id === 'timed@google.com').time, '04:00'); // 10:00 Malta is 04:00 New York
  assert.ok(!JSON.stringify(body).includes('calendar.example'), 'the secret address never comes back');
  r = await get('/calendar?tz=Not/AZone');
  assert.equal((await r.json()).events.find(e => e.id === 'timed@google.com').time, '10:00'); // falls back to Malta
  globalThis.fetch = realFetch;
  const pre = await worker.fetch(new Request('https://w.example/calendar', { method: 'OPTIONS', headers: { origin: 'https://dave-grech.github.io' } }), env);
  assert.match(pre.headers.get('access-control-allow-methods'), /\bGET\b/);
}

console.log(`calendar tests passed (${got.length} events, daily ${(performance.now() - t0).toFixed(0)}ms)`);
