import assert from 'node:assert/strict';
import worker from '../src/index.js';

// workerd has crypto.subtle.timingSafeEqual; Node doesn't.
if (!crypto.subtle.timingSafeEqual) {
  crypto.subtle.timingSafeEqual = (a, b) => a.byteLength === b.byteLength && a.every((x, i) => x === b[i]);
}

// GET /tasks: the phone's read-only view of the copy.
const SYNC = 's'.repeat(32);
const VIEW = 'v'.repeat(32);
const ORIGIN = 'https://dave-grech.github.io';
const kv = new Map();
const env = {
  SYNC_KEY: SYNC, VIEW_KEY: VIEW, NTFY_TOPIC: 'x', ALLOWED_ORIGINS: ORIGIN,
  TODO: { get: async k => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async k => { kv.delete(k); } }
};
const call = (method, path, key, body, e = env) => worker.fetch(new Request(`https://w.example${path}`, {
  method, body, headers: { authorization: `Bearer ${key}`, origin: ORIGIN, 'content-type': 'application/json' }
}), e);
let pushes = 0;
globalThis.fetch = async () => { pushes++; return { ok: true, status: 200 }; };

// Nothing synced yet.
let r = await call('GET', '/tasks', VIEW);
assert.equal(r.status, 404);
assert.deepEqual(await r.json(), { error: 'no tasks' });
assert.equal(r.headers.get('cache-control'), 'no-store');

// After a sync, the view key reads back the tasks, the waiting count and the sync time.
const body = { tz: 'Europe/Malta', lang: 'en-GB', waiting: 2, tasks: [
  { t: 'Creative meeting', c: 'Lizard', d: '2026-11-30', p: 2, m: '15:30' },
  { t: 'November invoice', c: '', d: '2026-11-28', p: 3 }
] };
assert.equal((await call('PUT', '/tasks', SYNC, JSON.stringify(body))).status, 200);
r = await call('GET', '/tasks', VIEW);
assert.equal(r.status, 200);
assert.equal(r.headers.get('cache-control'), 'no-store');
assert.equal(r.headers.get('access-control-allow-origin'), ORIGIN);
const got = await r.json();
assert.deepEqual(Object.keys(got).sort(), ['at', 'ok', 'ongoing', 'tasks', 'waiting']);
assert.equal(got.waiting, 2);
assert.ok(Number.isFinite(got.at) && got.at > 0);
assert.deepEqual(got.tasks, [
  { t: 'Creative meeting', c: 'Lizard', d: '2026-11-30', p: 2, m: '15:30' },
  { t: 'November invoice', c: '', d: '2026-11-28', p: 3 }
]);
assert.ok(!JSON.stringify(got).includes(SYNC) && !JSON.stringify(got).includes(VIEW));

// The sync key can't read the copy back, and the view key can't change or send anything.
assert.equal((await call('GET', '/tasks', SYNC)).status, 401);
assert.equal((await call('GET', '/tasks', 'nope')).status, 401);
const before = kv.get('tasks');
for (const [method, path, b] of [['PUT', '/tasks', JSON.stringify(body)], ['DELETE', '/tasks'], ['POST', '/test'], ['POST', '/test?dry=1'], ['GET', '/calendar']]) {
  assert.equal((await call(method, path, VIEW, b)).status, 401, `${method} ${path} with the view key`);
}
assert.equal(kv.get('tasks'), before);
assert.equal(pushes, 0);

// No view key set, a short one, or one equal to the sync key: the view stays shut.
for (const VIEW_KEY of [undefined, '', 'short', SYNC]) {
  const e = { ...env, VIEW_KEY };
  assert.equal((await call('GET', '/tasks', VIEW_KEY || VIEW, undefined, e)).status, 401, `VIEW_KEY=${VIEW_KEY}`);
}
// ...and the sync key keeps working for its own routes meanwhile.
assert.equal((await call('POST', '/test?dry=1', SYNC, undefined, { ...env, VIEW_KEY: SYNC })).status, 200);

// Trailing slash, preflight, and a method that isn't served.
assert.equal((await call('GET', '/tasks/', VIEW)).status, 200);
const pre = await worker.fetch(new Request('https://w.example/tasks', { method: 'OPTIONS', headers: { origin: ORIGIN } }), env);
assert.equal(pre.status, 204);
assert.match(pre.headers.get('access-control-allow-methods'), /\bGET\b/);
assert.match(pre.headers.get('access-control-allow-headers'), /\bauthorization\b/);
assert.equal((await call('POST', '/tasks', VIEW)).status, 404);

// Turn off on the Mac deletes the copy, and the phone sees that.
assert.equal((await call('DELETE', '/tasks', SYNC)).status, 204);
assert.equal((await call('GET', '/tasks', VIEW)).status, 404);

console.log('view tests passed');
