import assert from 'node:assert/strict';
import worker, { summary, clean, localParts, morning, pausedNote } from '../src/index.js';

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
let s = summary(data, fri8);
assert.equal(s.title, 'Fri 27 Nov · 2 due today, 2 overdue');
// Today's tasks first (High first), then overdue by priority, then oldest.
assert.equal(s.message, [
  '• Review staging links · Harbor Dental · High',
  '• Swap hero photo · Bluefin Roofing',
  '• Send homepage revisions · Harbor Dental · 2 days late',
  '• Fix footer · due yesterday',
  '',
  'Waiting on client: 2'
].join('\n'));
// A deadline in another year says so.
s = summary(clean({ ...base, waiting: 0, tasks: [{ t: 'Renew domain', c: '', d: '2027-11-30', p: 2 }] }), fri8);
assert.equal(s.message, 'Next: Renew domain, Tue, 30 Nov 2027');

// Nothing due: shows the next deadline.
s = summary(clean({ ...base, waiting: 0, tasks: [base.tasks[4]] }), fri8);
assert.equal(s.title, 'Fri 27 Nov · Nothing due today');
assert.equal(s.message, 'Next: Plan Q1 posts · Bluefin Roofing, Wed 2 Dec');
s = summary(clean({ ...base, waiting: 0, tasks: [{ t: 'Call', c: 'A', d: '2026-11-28', p: 2 }] }), fri8);
assert.equal(s.message, 'Next: Call · A, tomorrow');
s = summary(clean({ ...base, waiting: 1, tasks: [] }), fri8);
assert.equal(s.message, 'No deadlines coming up.\n\nWaiting on client: 1');

// US locale and New York time: 08:00 there is 13:00 UTC, still Friday.
s = summary(clean({ ...base, tz: 'America/New_York', lang: 'en-US' }), new Date(Date.UTC(2026, 10, 27, 13)));
assert.equal(s.title, 'Fri, Nov 27 · 2 due today, 2 overdue');

// Day boundary follows the task list's time zone, not UTC: 23:30 UTC Thu is Fri 00:30 in Malta.
assert.deepEqual(localParts(new Date(Date.UTC(2026, 10, 26, 23, 30)), 'Europe/Malta'), { key: '2026-11-27', hour: 0 });
// Summer time: 06:00 UTC on 1 July is 08:00 in Malta.
assert.equal(localParts(new Date(Date.UTC(2026, 6, 1, 6)), 'Europe/Malta').hour, 8);

// Long lists are cut under the limit with a count of what's left.
const many = clean({ ...base, tasks: Array.from({ length: 200 }, (_, i) => ({ t: `Task number ${i} with a fairly long title here`, c: 'Client', d: '2026-11-27', p: 2 })) });
s = summary(many, fri8);
assert.ok(new TextEncoder().encode(s.message).length <= 3000);
assert.match(s.message, /\+\d+ more\n\nWaiting on client: 2$/);
const shown = s.message.split('\n').filter(l => l.startsWith('• ')).length;
assert.equal(Number(/\+(\d+) more/.exec(s.message)[1]) + shown, 200);
// A long overdue backlog never pushes today's tasks out.
const backlog = clean({ ...base, tasks: [
  ...Array.from({ length: 120 }, (_, i) => ({ t: `Old follow-up number ${i} that never got ticked off`, c: 'Client', d: '2026-10-01', p: 2 })),
  { t: 'Ship the launch', c: 'Harbor Dental', d: '2026-11-27', p: 3 }
] });
s = summary(backlog, fri8);
assert.ok(s.message.startsWith('• Ship the launch · Harbor Dental · High\n'));
assert.match(s.message, /\+\d+ more/);

// Validation drops junk and caps fields.
const c = clean({ tz: 'Mars/Base', lang: 'zz-!!', waiting: -3, tasks: [{ t: '  a  b ', d: '2026-11-27', p: 9 }, { t: 'no date' }, { t: '', d: '2026-11-27' }, null] });
assert.deepEqual(c, { v: 1, tz: 'Europe/Malta', lang: 'en-GB', waiting: 0, tasks: [{ t: 'a b', c: '', d: '2026-11-27', p: 2 }] });
assert.equal(clean({ tasks: 'nope' }), null);

// Scheduling: sends once inside the 08:00-10:59 window, never twice a day.
const kv = new Map([['tasks', JSON.stringify({ ...data, at: Date.UTC(2026, 10, 27, 6) })]]);
const sent = [];
const env = {
  SEND_HOUR: '8', NTFY_TOPIC: 'x',
  TODO: { get: async k => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async k => { kv.delete(k); } },
  SYNC_KEY: 'k'.repeat(32), ALLOWED_ORIGINS: 'https://dave-grech.github.io'
};
const call = (method, path, body) => worker.fetch(new Request(`https://w.example${path}`, {
  method, body, headers: { authorization: `Bearer ${env.SYNC_KEY}`, 'content-type': 'application/json' }
}), env);
globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200 }; };
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 27, 6))), 'not time');   // 07:00 Malta
assert.equal(await morning(env, fri8), 'sent');                                      // 08:00
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 27, 8))), 'already sent');
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 27, 10))), 'not time');  // 11:00
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 28, 9))), 'sent');       // Sat 10:00 catch-up
assert.equal(sent.length, 2);
assert.equal(sent[0].topic, 'x');
// A failed send isn't marked as sent, so the next hour retries.
globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => 'down' });
await assert.rejects(morning(env, new Date(Date.UTC(2026, 10, 29, 7))));
assert.equal(kv.get('sent'), '2026-11-28');
globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200 }; };

// Turn off then Undo after the morning send: no second summary that day.
sent.length = 0;
const realNow = Date.now;
Date.now = () => Date.UTC(2026, 10, 30, 7, 5);
kv.delete('sent');
assert.equal((await call('PUT', '/tasks', JSON.stringify(base))).status, 200);
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 30, 7))), 'sent');      // Mon 08:00
assert.equal((await call('DELETE', '/tasks')).status, 204);
assert.equal((await call('PUT', '/tasks', JSON.stringify(base))).status, 200);
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 30, 8))), 'already sent');
assert.equal(sent.length, 1);

// /test returns only the title unless DEBUG_TEXT is on.
let r = await (await call('POST', '/test?dry=1')).json();
assert.equal(r.message, undefined);
assert.match(r.title, /^\w{3} \d{1,2} \w{3} · /);
env.DEBUG_TEXT = '1';
r = await (await call('POST', '/test?dry=1')).json();
assert.match(r.message, /Waiting on client: 2$/);
delete env.DEBUG_TEXT;

// Half-hour time zones get the summary at 08:00 local, not 08:30 (cron runs every 15 minutes).
sent.length = 0;
kv.set('tasks', JSON.stringify({ ...clean({ ...base, tz: 'Asia/Kolkata' }), at: Date.UTC(2026, 10, 30, 0) }));
kv.delete('sent');
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 30, 2, 15))), 'not time'); // 07:45 IST
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 30, 2, 30))), 'sent');     // 08:00 IST

// A copy nobody has refreshed for over a week: one "paused" notice, then silence.
sent.length = 0;
const lastSync = Date.UTC(2026, 10, 20, 9);
kv.set('tasks', JSON.stringify({ ...data, at: lastSync }));
kv.delete('sent');
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 27, 7))), 'sent');          // 7 days: still fine
kv.delete('sent');
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 28, 7))), 'paused notice'); // 8 days
assert.equal(sent[1].title, 'Morning summary paused');
assert.equal(sent[1].message, "Your to-do list hasn't synced since Fri 20 Nov. Open it on your computer. If its footer doesn't show the phone summary, open your connect link again.");
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 29, 7))), 'paused');        // next day: nothing
assert.equal(sent.length, 2);
// A fresh sync resumes it.
Date.now = () => Date.UTC(2026, 10, 29, 20);
assert.equal((await call('PUT', '/tasks', JSON.stringify(base))).status, 200);
assert.equal(await morning(env, new Date(Date.UTC(2026, 10, 30, 7))), 'sent');
assert.equal(sent.length, 3);
Date.now = realNow;
// notify retries a brief ntfy failure, gives up on a permanent one, and /test reports it.
{
  const { notify } = await import('../src/index.js');
  const origErr = console.error; console.error = () => {};
  let calls = 0;
  globalThis.fetch = async () => (++calls < 3 ? { ok: false, status: 503, text: async () => 'busy' } : { ok: true, status: 200 });
  await notify(env, { title: 't', message: 'm' }, [1, 1]);
  assert.equal(calls, 3);
  calls = 0;
  globalThis.fetch = async () => { calls++; return { ok: false, status: 400, text: async () => 'bad topic' }; };
  await assert.rejects(notify(env, { title: 't', message: 'm' }, [1, 1]), /ntfy answered 400: bad topic/);
  assert.equal(calls, 1);
  calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('network down'); };
  await assert.rejects(notify(env, { title: 't', message: 'm' }, [1, 1]), /ntfy unreachable: network down/);
  assert.equal(calls, 3);
  globalThis.fetch = async () => ({ ok: false, status: 400, text: async () => 'nope' });
  const res = await call('POST', '/test');
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /ntfy answered 400/);
  console.error = origErr;
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200 }; };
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

console.log('summary tests passed');
