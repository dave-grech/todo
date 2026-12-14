import assert from 'node:assert/strict';
import worker, { summary, clean, localParts, morning, pausedNote } from '../src/index.js';
import { keyTag, vapidPublic, pushPayload } from '../src/webpush.js';
import { phone, decrypt, vapidJwk } from './phone.mjs';

// workerd has crypto.subtle.timingSafeEqual; Node doesn't.
if (!crypto.subtle.timingSafeEqual) {
  crypto.subtle.timingSafeEqual = (a, b) => a.byteLength === b.byteLength && a.every((x, i) => x === b[i]);
}

const base = {
  tz: 'Europe/Malta', lang: 'en-GB', waiting: 2,
  tasks: [
    { t: 'Swap hero photo', c: 'Bluefin Roofing', d: '2026-11-27', p: 2 },
    { t: 'Review staging links', c: 'Harbor Dental', d: '2026-11-27', p: 3 },
    { t: 'Send homepage revisions', c: 'Harbor Dental', d: '2026-11-25', p: 2 },
    { t: 'Fix footer', c: '', d: '2026-11-26', p: 1 },
    { t: 'Plan Q1 posts', c: 'Bluefin Roofing', d: '2026-12-02', p: 2 }
  ]
};
const data = clean(base);

// 08:00 in Malta on Fri 27 Nov 2026 is 07:00 UTC.
const fri8 = new Date(Date.UTC(2026, 10, 27, 7, 0));
const dot = ' · '; // the client follows a no-break-space dot
let s = summary(data, fri8);
assert.equal(s.title, '2 due today · 2 overdue');
assert.deepEqual(s.tags, ['large_orange_diamond']);
assert.equal(s.priority, 3);
// Today's tasks first (High first), then "Overdue" by priority, then oldest.
// Every line fits one phone line, so long titles are shortened.
assert.equal(s.message, [
  `• Review staging…${dot}Harbor Dental`,
  `• Swap hero photo${dot}Bluefin Roofing`,
  'Overdue',
  `• Send homepage…${dot}Harbor Dental`,
  '• Fix footer',
  '',
  '2 waiting on client'
].join('\n'));
// Only overdue: no header, the title already says nothing is due.
s = summary(clean({ ...base, waiting: 0, tasks: [base.tasks[3]] }), fri8);
assert.equal(s.title, 'Nothing due today · 1 overdue');
assert.equal(s.message, '• Fix footer');
// Due today and nothing late: yellow, not orange.
s = summary(clean({ ...base, waiting: 0, tasks: [base.tasks[0]] }), fri8);
assert.equal(s.title, '1 due today');
assert.deepEqual([s.tags, s.priority], [['yellow_circle'], 3]);

// Line shapes, one task at a time.
const line = (t, c = '') => summary(clean({ ...base, waiting: 0, tasks: [{ t, c, d: '2026-11-27', p: 2 }] }), fri8).message;
assert.equal(line('Invoice MSSP', 'MSSP'), '• Invoice MSSP');                                  // client already in the title
assert.equal(line('call harbor dental about photos', 'Harbor Dental'), '• call harbor dental about photos');
assert.equal(line('Alexander letter', 'Alex'), `• Alexander letter${dot}Alex`);                // only whole words count
assert.equal(line('Logo', 'Mediterranean Sailing School'), `• Logo${dot}Mediterranean S…`);   // long client: 15 + "…"
assert.equal(line('Email the photographer about the shoot and the invoice'), '• Email the photographer about…'); // no dangling "the"
assert.equal(line('Prepare launch checklist (with the developer and client)'), '• Prepare launch checklist…'); // no open bracket
assert.equal(line('ABC Website QA For NYC Office HVAC Team Rollout'), '• ABC Website QA For NYC Office…'); // capitals: 33
assert.equal(line('Supercalifragilisticexpialidocious-and-more-words-here'), '• Supercalifragilisticexpialidocious…');
assert.equal(line('🎄 Christmas card designs for every single client this year', 'Personal'), `• 🎄 Christmas card design…${dot}Personal`);
// The client stays when the cut removes its only mention.
assert.equal(line('Send the final revised homepage copy to Harbor Dental', 'Harbor Dental'), `• Send the final…${dot}Harbor Dental`);
// Capitals are counted in the line as printed, client included.
assert.equal(line('Update the homepage hero section with new photos', 'HVAC NYC LLC'), `• Update the home…${dot}HVAC NYC LLC`);
assert.equal(line('Send Monthly SEO Report', 'Harbor Dental'), `• Send Monthly SEO…${dot}Harbor Dental`);
// Whole words in any script: marks belong to the word, astral letters too.
assert.equal(line('Análisis de datos para el informe'.normalize('NFD'), 'Ana'), `• ${'Análisis de datos para el'.normalize('NFD')}…${dot}Ana`);
assert.equal(line('राम को फ़ोन करें', 'राम'), '• राम को फ़ोन करें');
assert.equal(line('रामू को फ़ोन करें', 'राम'), `• रामू को फ़ोन करें${dot}राम`);
assert.equal(line('\u{20000}Acme logo', 'Acme'), `• \u{20000}Acme logo${dot}Acme`);
assert.equal(line('Logo for A&A', 'A&A'), '• Logo for A&A');
for (const l of summary(data, fri8).message.split('\n')) assert.ok([...l].length <= 37, l);

// Nothing due or late: the next deadline, silently.
s = summary(clean({ ...base, waiting: 0, tasks: [base.tasks[4]] }), fri8);
assert.equal(s.title, 'Nothing due today');
assert.deepEqual([s.tags, s.priority], [['yellow_circle'], 2]);
assert.equal(s.message, `Next due Wed 2 Dec\n• Plan Q1 posts${dot}Bluefin Roofing`);
s = summary(clean({ ...base, waiting: 0, tasks: [1, 2, 3, 4, 5].map(i => ({ t: `Call ${i}`, c: i === 1 ? 'A' : '', d: '2026-11-28', p: i === 4 ? 3 : 2 })) }), fri8);
assert.equal(s.message, `Next due tomorrow\n• Call 4\n• Call 1${dot}A\n• Call 2\n+2 more`);
// A deadline in another year says so.
s = summary(clean({ ...base, waiting: 0, tasks: [{ t: 'Renew domain', c: '', d: '2027-11-30', p: 2 }] }), fri8);
assert.equal(s.message, 'Next due Tue, 30 Nov 2027\n• Renew domain');
s = summary(clean({ ...base, waiting: 1, tasks: [] }), fri8);
assert.equal(s.message, 'No deadlines coming up.\n\n1 waiting on client');
assert.equal(s.priority, 2);

// US locale and New York time: 08:00 there is 13:00 UTC, still Friday.
s = summary(clean({ ...base, tz: 'America/New_York', lang: 'en-US', tasks: [base.tasks[4]] }), new Date(Date.UTC(2026, 10, 27, 13)));
assert.match(s.message, /^Next due Wed, Dec 2\n/);

// Day boundary follows the task list's time zone, not UTC: 23:30 UTC Thu is Fri 00:30 in Malta.
assert.deepEqual(localParts(new Date(Date.UTC(2026, 10, 26, 23, 30)), 'Europe/Malta'), { key: '2026-11-27', hour: 0 });
// Summer time: 06:00 UTC on 1 July is 08:00 in Malta.
assert.equal(localParts(new Date(Date.UTC(2026, 6, 1, 6)), 'Europe/Malta').hour, 8);

// Long lists are cut under the limit with a count of what's left.
// Measured as the push carries it: inside JSON, where line breaks and quotes cost two bytes.
const bytes = t => new TextEncoder().encode(JSON.stringify(t)).length - 2;
const many = clean({ ...base, tasks: Array.from({ length: 200 }, (_, i) => ({ t: `Task number ${i} with a fairly long title here`, c: 'Client', d: '2026-11-27', p: 2 })) });
s = summary(many, fri8);
assert.ok(bytes(s.message) <= 3000);
assert.match(s.message, /\n\+\d+ more\n\n2 waiting on client$/);
const shown = s.message.split('\n').filter(l => l.startsWith('• ')).length;
assert.equal(Number(/\+(\d+) more/.exec(s.message)[1]) + shown, 200);
// A long overdue backlog never pushes today's tasks out.
const backlog = clean({ ...base, tasks: [
  ...Array.from({ length: 120 }, (_, i) => ({ t: `Old follow-up number ${i} that never got ticked off`, c: 'Client', d: '2026-10-01', p: 2 })),
  { t: 'Ship the launch', c: 'Harbor Dental', d: '2026-11-27', p: 3 }
] });
s = summary(backlog, fri8);
assert.ok(s.message.startsWith(`• Ship the launch${dot}Harbor Dental\nOverdue\n• Old follow-up`));
assert.ok(bytes(s.message) <= 3000);
assert.equal(Number(/\n\+(\d+) more\n/.exec(s.message)[1]) + s.message.split('\n').filter(l => l.startsWith('• ')).length, 121);
// Wide characters: the cap is in bytes, not characters.
s = summary(clean({ ...base, waiting: 0, tasks: Array.from({ length: 300 }, (_, i) => ({ t: `🎄🎁 ${i} ✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨`, c: '日本語のクライアント', d: '2026-11-26', p: 2 })) }), fri8);
assert.ok(bytes(s.message) <= 3000, bytes(s.message));
assert.match(s.message, /\n\+\d+ more$/);
// A body that fits isn't cut, even when the last line is tiny: sized so the bodies run
// up to exactly the limit (the last two only fit because nothing follows them).
{
  const tasks = Array.from({ length: 299 }, (_, i) => ({ t: `T${String(i).padStart(3, '0')}`, c: '', d: '2026-11-27', p: 2 }));
  tasks.push({ t: 'A', c: '', d: '2026-11-27', p: 1 });
  let checked = 0;
  for (let pad = 0; pad < 12; pad++) {
    tasks[0].t = 'T000' + 'x'.repeat(pad);
    const full = tasks.map(x => `• ${x.t}`).join('\n');
    if (bytes(full) > 3000) break;
    assert.equal(summary(clean({ ...base, waiting: 0, tasks }), fri8).message, full);
    checked = bytes(full);
  }
  assert.equal(checked, 3000);
}
// Characters JSON escapes (quotes, backslashes, control characters) count at their
// escaped size, so the push stays inside what one push can carry.
for (const fill of ['"', '\\', '\u0001']) {
  const tasks = Array.from({ length: 300 }, (_, i) => ({ t: `C${i} ${fill.repeat(30)}`, c: '', d: '2026-11-27', p: 2 }));
  s = summary(clean({ ...base, waiting: 0, tasks }), fri8);
  assert.ok(bytes(s.message) <= 3000, JSON.stringify(fill));
  assert.ok(new TextEncoder().encode(JSON.stringify(pushPayload(s))).length <= 4096 - 86 - 16 - 1, JSON.stringify(fill));
  const more = /\n\+(\d+) more$/.exec(s.message);
  assert.ok(more, JSON.stringify(fill));
  assert.equal(Number(more[1]) + s.message.split('\n').filter(l => l.startsWith('• ')).length, 300);
}
// 2000 tasks with 2000 different clients stay well inside the cron's CPU budget.
const big = clean({ ...base, tasks: Array.from({ length: 2000 }, (_, i) => ({ t: `Follow up on item ${i} with the client before Friday`, c: `Client ${i}`, d: '2026-11-20', p: 1 + (i % 3) })) });
let t0 = performance.now();
s = summary(big, fri8);
assert.ok(performance.now() - t0 < 10, `took ${performance.now() - t0}ms`);
assert.ok(bytes(s.message) <= 3000);
const short = clean({ ...base, tasks: Array.from({ length: 2000 }, (_, i) => ({ t: `t${i}`, c: `t${i}`, d: '2026-11-20', p: 2 })) });
t0 = performance.now();
s = summary(short, fri8);
assert.ok(performance.now() - t0 < 10, `took ${performance.now() - t0}ms`);

// Validation drops junk and caps fields.
const c = clean({ tz: 'Mars/Base', lang: 'zz-!!', waiting: -3, tasks: [{ t: '  a  b ', d: '2026-11-27', p: 9 }, { t: 'no date' }, { t: '', d: '2026-11-27' }, null] });
assert.deepEqual(c, { v: 1, tz: 'Europe/Malta', lang: 'en-GB', waiting: 0, ongoing: 0, tasks: [{ t: 'a b', c: '', d: '2026-11-27', p: 2 }] });
assert.equal(clean({ tasks: 'nope' }), null);

// Scheduling: sends once inside the 08:00-10:59 window, never twice a day. The
// summary goes to a phone that turned notifications on; `sent` holds what it opened.
const kv = new Map([['tasks', JSON.stringify({ ...data, at: Date.UTC(2026, 10, 27, 6) })]]);
const sent = [];
const env = {
  SEND_HOUR: '8', VIEW_KEY: 'v'.repeat(32), VAPID_JWK: await vapidJwk(), VAPID_SUBJECT: 'https://dave-grech.github.io/todo/',
  TODO: { get: async k => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async k => { kv.delete(k); } },
  SYNC_KEY: 'k'.repeat(32), ALLOWED_ORIGINS: 'https://dave-grech.github.io'
};
const ph = await phone();
kv.set('push', JSON.stringify([{ ...ph.sub, v: await keyTag(env.VIEW_KEY), k: vapidPublic(env) }]));
const call = (method, path, body) => worker.fetch(new Request(`https://w.example${path}`, {
  method, body, headers: { authorization: `Bearer ${env.SYNC_KEY}`, 'content-type': 'application/json' }
}), env);
const delivers = async (url, init) => { sent.push(JSON.parse(await decrypt(init.body, ph))); return new Response(null, { status: 201 }); };
globalThis.fetch = delivers;
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 27, 6))), 'not time');   // 07:00 Malta
assert.equal(await morning(env, fri8), 'sent');                                      // 08:00
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 27, 8))), 'already sent');
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 27, 10))), 'not time');  // 11:00
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 28, 9))), 'sent');       // Sat 10:00 catch-up
assert.equal(sent.length, 2);
assert.deepEqual([sent[0].title, sent[0].quiet], ['🔶 2 due today · 2 overdue', false]);
// A failed send isn't marked as sent, so the next run retries.
globalThis.fetch = async () => new Response('down', { status: 500 });
await assert.rejects(morning(env, new Date(Date.UTC(2026, 10, 29, 7))), /push service answered 500: down/);
assert.equal(kv.get('sent:push'), '2026-11-28');
globalThis.fetch = delivers;

// Turn off then Undo after the morning send: no second summary that day.
sent.length = 0;
const realNow = Date.now;
Date.now = () => Date.UTC(2026, 10, 30, 7, 5);
kv.delete('sent:push');
assert.equal((await call('PUT', '/tasks', JSON.stringify(base))).status, 200);
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 30, 7))), 'sent');      // Mon 08:00
assert.equal((await call('DELETE', '/tasks')).status, 204);
assert.equal((await call('PUT', '/tasks', JSON.stringify(base))).status, 200);
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 30, 8))), 'already sent');
assert.equal(sent.length, 1);

// /test returns only the title unless DEBUG_TEXT is on.
let r = await (await call('POST', '/test?dry=1')).json();
assert.equal(r.message, undefined);
assert.match(r.title, /^(\d+ due today|Nothing due today)( · \d+ overdue)?$/);
env.DEBUG_TEXT = '1';
r = await (await call('POST', '/test?dry=1')).json();
assert.match(r.message, /\n\n2 waiting on client$/);
// A real /test send looks like the morning one, with a test tube instead of the usual emoji.
sent.length = 0;
assert.equal((await call('POST', '/test')).status, 200);
assert.equal(sent[0].title, `🧪 ${r.title}`);
delete env.DEBUG_TEXT;

// Half-hour time zones get the summary at 08:00 local, not 08:30 (cron runs every 15 minutes).
sent.length = 0;
kv.set('tasks', JSON.stringify({ ...clean({ ...base, tz: 'Asia/Kolkata' }), at: Date.UTC(2026, 10, 30, 0) }));
kv.delete('sent:push');
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 30, 2, 15))), 'not time'); // 07:45 IST
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 30, 2, 30))), 'sent');     // 08:00 IST

// A copy nobody has refreshed for over a week: one "paused" notice, then silence.
sent.length = 0;
const lastSync = Date.UTC(2026, 10, 20, 9);
kv.set('tasks', JSON.stringify({ ...data, at: lastSync }));
kv.delete('sent:push');
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 27, 7))), 'sent');          // 7 days: still fine
kv.delete('sent:push');
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 28, 7))), 'paused notice'); // 8 days
assert.equal(sent[1].title, '⏸️ Morning summary paused');
assert.equal(sent[1].body, 'Your list last synced Fri 20 Nov.\nOpen the list on your computer.\nNo phone summary in its footer?\nOpen your connect link again.');
assert.equal(sent[1].quiet, false);
// Every paused line fits one phone line in any locale, with no double period.
for (const lang of ['en-US', 'en-GB', 'pt-BR', 'de-DE', 'fr-FR', 'lv-LV', 'fa-IR', 'ar']) {
  for (let day = 0; day < 365; day += 5) {
    const p = pausedNote({ ...clean({ ...base, lang, tasks: [] }), at: Date.UTC(2026, 0, 1 + day, 10) });
    for (const l of p.message.split('\n')) assert.ok([...l].length <= 37 && !l.endsWith('..'), `${lang}: ${l}`);
  }
}
assert.equal(pausedNote({ ...clean({ ...base, lang: 'de-DE', tasks: [] }), at: Date.UTC(2026, 0, 10, 10) }).message.split('\n')[0], 'Your list last synced Sa., 10. Jan.');
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 29, 7))), 'paused');        // next day: nothing
assert.equal(sent.length, 2);
// A fresh sync resumes it.
Date.now = () => Date.UTC(2026, 10, 29, 20);
assert.equal((await call('PUT', '/tasks', JSON.stringify(base))).status, 200);
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 30, 7))), 'sent');
assert.equal(sent.length, 3);
Date.now = realNow;
// /test says what went wrong when the phone can't be reached.
{
  globalThis.fetch = async () => new Response('bad', { status: 400 });
  const res = await call('POST', '/test');
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /push service answered 400: bad/);
  globalThis.fetch = delivers;
}

// Ownership: the browser that connected last owns the copy.
const callAs = (method, path, id, claim, body) => worker.fetch(new Request(`https://w.example${path}`, {
  method, body, headers: { authorization: `Bearer ${env.SYNC_KEY}`, 'content-type': 'application/json', 'x-todo-browser': id, ...(claim ? { 'x-todo-claim': '1' } : {}) }
}), env);
kv.delete('owner');
const A = 'browserAAAAAAAA', B = 'browserBBBBBBBB';
const listA = JSON.stringify({ ...base, tasks: [{ t: 'From A', c: '', d: '2026-11-30', p: 2 }] });
const listB = JSON.stringify({ ...base, tasks: [{ t: 'From B', c: '', d: '2026-11-30', p: 2 }] });
assert.equal((await callAs('PUT', '/tasks', A, true, listA)).status, 200);          // A connects
assert.equal((await callAs('PUT', '/tasks', A, false, listA)).status, 200);         // A syncs
assert.equal((await callAs('PUT', '/tasks', B, true, listB)).status, 200);          // B connects (moved)
assert.equal((await callAs('PUT', '/tasks', A, false, listA)).status, 409);         // A's check-in refused
assert.match(kv.get('tasks'), /From B/);
assert.equal((await callAs('DELETE', '/tasks', A, false)).status, 409);             // A can't delete B's copy
assert.match(kv.get('tasks'), /From B/);
assert.equal((await callAs('DELETE', '/tasks', B, false)).status, 204);             // B turns off
assert.equal(kv.get('tasks'), undefined);
assert.equal((await callAs('PUT', '/tasks', A, false, listA)).status, 409);         // A can't bring it back
assert.equal(kv.get('tasks'), undefined);
assert.equal((await callAs('PUT', '/tasks', B, true, listB)).status, 200);          // B's Undo
assert.equal((await callAs('PUT', '/tasks', A, true, listA)).status, 200);          // A reconnects with the link
assert.match(kv.get('tasks'), /From A/);
// CORS lets the page send the browser headers.
const pre = await worker.fetch(new Request('https://w.example/tasks', { method: 'OPTIONS', headers: { origin: 'https://dave-grech.github.io' } }), env);
assert.match(pre.headers.get('access-control-allow-headers'), /x-todo-browser, x-todo-claim/);

// Stored copies expire by themselves.
const puts = [];
env.TODO.put = async (k, v, o) => { puts.push([k, o]); kv.set(k, v); };
await call('PUT', '/tasks', JSON.stringify(base));
assert.equal(puts[0][1].expirationTtl, 30 * 86400);

// Meetings: today's start with their time and go in time order within a priority;
// overdue ones don't show a time. The time is never cut.
{
  const m = clean({ tz: 'Europe/Malta', lang: 'en-US', waiting: 0, tasks: [
    { t: 'Creative meeting', c: 'Lizard', d: '2026-11-27', p: 2, m: '15:30' },
    { t: 'Slate spoke pages', c: 'Lizard', d: '2026-11-27', p: 2 },
    { t: 'Punch list meeting', c: 'Lizard', d: '2026-11-27', p: 2, m: '09:00' },
    { t: 'November Invoice', c: 'Lizard', d: '2026-11-27', p: 3 },
    { t: 'Meeting claire naxxar bridging division', c: 'Bridging Division', d: '2026-11-27', p: 2, m: '09:30' },
    { t: 'Townhall meeting', c: 'Lizard', d: '2026-11-26', p: 2, m: '17:00' }
  ] });
  const r = summary(m, fri8);
  assert.deepEqual(r.message.split('\n'), [
    '• November Invoice\u00a0·\u00a0Lizard',
    '• 09:00 Punch list meeting\u00a0·\u00a0Lizard',
    '• 09:30 Meeting claire…\u00a0·\u00a0Bridging…',
    '• 15:30 Creative meeting\u00a0·\u00a0Lizard',
    '• Slate spoke pages\u00a0·\u00a0Lizard',
    'Overdue',
    '• Townhall meeting\u00a0·\u00a0Lizard'
  ]);
  assert.ok(r.message.split('\n').every(l => [...l].length <= 37));
  // Next due tomorrow shows the time too.
  const n = summary(clean({ tz: 'Europe/Malta', lang: 'en-US', waiting: 0, tasks: [{ t: 'Kickoff call', c: 'Fowler', d: '2026-11-28', p: 2, m: '10:00' }] }), fri8);
  assert.equal(n.message, 'Next due tomorrow\n• 10:00 Kickoff call\u00a0·\u00a0Fowler');
  // Only a valid HH:MM is kept.
  const v = clean({ tasks: [{ t: 'a', d: '2026-11-27', m: '25:00' }, { t: 'b', d: '2026-11-27', m: '9:30' }, { t: 'c', d: '2026-11-27', m: '09:30' }, { t: 'd', d: '2026-11-27', m: 930 }] });
  assert.deepEqual(v.tasks.map(x => x.m), [undefined, undefined, '09:30', undefined]);
}

// Ongoing tasks: counted on the last line until the day they end, then listed as due.
{
  const o = clean({ tz: 'Europe/Malta', lang: 'en-GB', waiting: 1, ongoing: 1, tasks: [
    { t: 'December retainer work', c: 'Lizard', d: '2026-12-31', p: 2, o: 1 },
    { t: 'Kickoff call', c: 'Fowler', d: '2026-11-28', p: 2 },
    { t: 'Bogus flag', c: '', d: '2026-11-30', p: 2, o: 'yes' }
  ] });
  assert.equal(o.ongoing, 1);
  assert.equal(o.tasks[0].o, 1);
  assert.equal(o.tasks[2].o, undefined, 'only o: 1 counts');
  // Friday 27 Nov: nothing due; next due is tomorrow's call, not the ongoing task.
  const r = summary(o, fri8);
  assert.deepEqual(r.message.split('\n'), ['Next due tomorrow', '• Kickoff call\u00a0·\u00a0Fowler', '', '1 waiting on client · 2 ongoing']);
  assert.equal(r.title, 'Nothing due today');
  // Only ongoing tasks ahead: no deadlines coming up, the count still shows.
  const only = summary(clean({ tz: 'Europe/Malta', lang: 'en-GB', waiting: 0, tasks: [{ t: 'December retainer work', c: 'Lizard', d: '2026-12-31', p: 2, o: 1 }] }), fri8);
  assert.equal(only.message, 'No deadlines coming up.\n\n1 ongoing');
  assert.equal(only.priority, 2);
  // On its last day it's due like any task, and no longer counted.
  const last = summary(clean({ tz: 'Europe/Malta', lang: 'en-GB', waiting: 0, tasks: [{ t: 'December retainer work', c: 'Lizard', d: '2026-11-27', p: 2, o: 1 }] }), fri8);
  assert.equal(last.title, '1 due today');
  assert.equal(last.message, '• December retainer work\u00a0·\u00a0Lizard');
}

// Backlog tasks: kept (b: 1) but left out until their day, then due like any task.
{
  const b = clean({ tz: 'Europe/Malta', lang: 'en-GB', waiting: 0, tasks: [
    { t: 'Rebrand ideas', c: 'Lizard', d: '2026-11-28', p: 3, b: 1 },
    { t: 'Kickoff call', c: 'Fowler', d: '2026-11-30', p: 2 },
    { t: 'Bogus flag', c: '', d: '2026-12-01', p: 2, b: 'yes' },
    { t: 'Ongoing in backlog', c: '', d: '2026-12-20', p: 2, o: 1, b: 1 }
  ] });
  assert.equal(b.tasks[0].b, 1);
  assert.equal(b.tasks[2].b, undefined, 'only b: 1 counts');
  // Friday 27 Nov: the backlog task tomorrow isn't the next deadline, nor counted as ongoing.
  const r = summary(b, fri8);
  assert.deepEqual(r.message.split('\n'), ['Next due Mon 30 Nov', '• Kickoff call\u00a0·\u00a0Fowler']);
  // Only backlog ahead: nothing coming up.
  const only = summary(clean({ tz: 'Europe/Malta', lang: 'en-GB', waiting: 0, tasks: [{ t: 'Rebrand ideas', c: 'Lizard', d: '2026-11-30', p: 2, b: 1 }] }), fri8);
  assert.equal(only.message, 'No deadlines coming up.');
  // On its day it's back: due like any task.
  const back = summary(clean({ tz: 'Europe/Malta', lang: 'en-GB', waiting: 0, tasks: [{ t: 'Rebrand ideas', c: 'Lizard', d: '2026-11-27', p: 2, b: 1 }] }), fri8);
  assert.equal(back.title, '1 due today');
  assert.equal(back.message, '• Rebrand ideas\u00a0·\u00a0Lizard');
}

console.log('summary tests passed');
