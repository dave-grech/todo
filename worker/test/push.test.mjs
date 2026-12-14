import assert from 'node:assert/strict';
import worker, { morning, summary } from '../src/index.js';
import { encrypt, cleanSubscription, vapidFrom, vapidHeader, vapidPublic, keyTag, pushPayload, toB64u, fromB64u } from '../src/webpush.js';
import { phone, decrypt, vapidJwk } from './phone.mjs';

// workerd has crypto.subtle.timingSafeEqual; Node doesn't.
if (!crypto.subtle.timingSafeEqual) {
  crypto.subtle.timingSafeEqual = (a, b) => a.byteLength === b.byteLength && a.every((x, i) => x === b[i]);
}
const te = new TextEncoder();
const td = new TextDecoder();
const subtle = crypto.subtle;

const VAPID_JWK = await vapidJwk();
const SUBJECT = 'https://dave-grech.github.io/todo/';

// 1. Encryption: what the Worker seals, the phone opens; fresh salt and key each time.
{
  const ph = await phone();
  const msg = JSON.stringify({ title: '🔶 2 due today · 1 overdue', body: '• November invoice · Lizard\nOverdue\n• Townhall meeting' });
  const a = await encrypt(te.encode(msg), ph.sub);
  const b = await encrypt(te.encode(msg), ph.sub);
  assert.equal(await decrypt(a, ph), msg);
  assert.equal(await decrypt(b, ph), msg);
  assert.notDeepEqual(a.slice(0, 16), b.slice(0, 16), 'fresh salt');
  assert.notDeepEqual(a.slice(21, 86), b.slice(21, 86), 'fresh ephemeral key');
  assert.equal(a.length, 86 + te.encode(msg).length + 1 + 16);
  // Another phone can't open it.
  await assert.rejects(decrypt(a, await phone()));
}

// 2. VAPID: an ES256 JWT for the push service's origin, signed by the Worker's key.
{
  const vapid = await vapidFrom({ VAPID_JWK, VAPID_SUBJECT: SUBJECT });
  assert.ok(vapid);
  const now = Date.UTC(2026, 10, 30, 7);
  const h = await vapidHeader('https://web.push.apple.com/abc', vapid, now);
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(h);
  assert.ok(m, h);
  assert.deepEqual(JSON.parse(td.decode(fromB64u(m[1]))), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(td.decode(fromB64u(m[2]))), { aud: 'https://web.push.apple.com', exp: now / 1000 + 12 * 3600, sub: SUBJECT });
  // Kept and reused for most of its life, then replaced; per push service.
  assert.equal(await vapidHeader('https://web.push.apple.com/other', vapid, now + 10 * 3600_000), h);
  assert.notEqual(await vapidHeader('https://web.push.apple.com/other', vapid, now + 11.5 * 3600_000), h);
  assert.match(await vapidHeader('https://fcm.googleapis.com/fcm/send/x', vapid, now), /^vapid t=/);
  assert.notEqual(await vapidHeader('https://fcm.googleapis.com/fcm/send/x', vapid, now), h);
  const pub = fromB64u(m[4]);
  assert.equal(pub.length, 65);
  const verifyKey = await subtle.importKey('raw', pub, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifyKey, fromB64u(m[3]), te.encode(`${m[1]}.${m[2]}`)));
  // Not set up, or set up without a usable subject: no VAPID.
  assert.equal(await vapidFrom({}), null);
  assert.equal(await vapidFrom({ VAPID_JWK: 'nope', VAPID_SUBJECT: SUBJECT }), null);
  assert.equal(await vapidFrom({ VAPID_JWK }), null);
  assert.equal(await vapidFrom({ VAPID_JWK, VAPID_SUBJECT: 'http://insecure.example' }), null);
}

// 3. Subscriptions: only real push services, well-formed keys.
{
  const ph = await phone();
  assert.deepEqual(cleanSubscription(ph.sub), ph.sub);
  const bad = endpoint => cleanSubscription({ ...ph.sub, endpoint });
  for (const e of ['http://web.push.apple.com/x', 'https://evil.example/x', 'https://web.push.apple.com.evil.example/x', 'https://user:pw@web.push.apple.com/x', 'https://web.push.apple.com:444/x', 'https://localhost/x', 'nonsense', 'https://web.push.apple.com/' + 'x'.repeat(1000)]) {
    assert.equal(bad(e), null, e);
  }
  assert.ok(cleanSubscription({ ...ph.sub, endpoint: 'https://fcm.googleapis.com/fcm/send/abc' }));
  assert.ok(cleanSubscription({ ...ph.sub, endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/abc' }));
  assert.equal(cleanSubscription({ ...ph.sub, keys: { p256dh: ph.sub.keys.p256dh, auth: 'short' } }), null);
  assert.equal(cleanSubscription({ ...ph.sub, keys: { p256dh: toB64u(new Uint8Array(65)), auth: ph.sub.keys.auth } }), null);
  assert.equal(cleanSubscription({ ...ph.sub, keys: { p256dh: 'not base64!', auth: ph.sub.keys.auth } }), null);
  assert.equal(cleanSubscription(null), null);
}

// 4. The payload puts the tag's emoji at the start of the title and marks quiet days.
{
  assert.deepEqual(pushPayload({ title: '2 due today · 1 overdue', message: 'a\nb', tags: ['large_orange_diamond'], priority: 3 }),
    { title: '🔶 2 due today · 1 overdue', body: 'a\nb', tag: 'summary', quiet: false });
  assert.equal(pushPayload({ title: 'Nothing due today', message: 'x', tags: ['yellow_circle'], priority: 2 }).quiet, true);
  assert.equal(pushPayload({ title: 'Morning summary paused', message: 'x', tags: ['pause_button'], priority: 3 }).title, '⏸️ Morning summary paused');
}

// 5. Routes and the morning run, against a fake KV and a fake push service.
const SYNC = 's'.repeat(32);
const VIEW = 'v'.repeat(32);
const ORIGIN = 'https://dave-grech.github.io';
const kv = new Map();
const baseEnv = {
  SYNC_KEY: SYNC, VIEW_KEY: VIEW, VAPID_JWK, VAPID_SUBJECT: SUBJECT, ALLOWED_ORIGINS: ORIGIN, SEND_HOUR: '8',
  TODO: { get: async k => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async k => { kv.delete(k); } }
};
let env = baseEnv;
// A subscription as the Worker stores it: tagged with the phone key and VAPID key in use.
const bound = async (sub, viewKey = VIEW, e = baseEnv) => ({ ...sub, v: await keyTag(viewKey), k: vapidPublic(e) });
const call = (method, path, key, body) => worker.fetch(new Request(`https://w.example${path}`, {
  method, body, headers: { authorization: `Bearer ${key}`, origin: ORIGIN, 'content-type': 'application/json' }
}), env);

const pushSent = [];
let pushStatus = 201;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (pushStatus === 'throw') throw new Error('connection reset');
  pushSent.push({ url: u, headers: init.headers, body: init.body });
  return new Response(pushStatus === 201 ? null : 'nope', { status: typeof pushStatus === 'number' ? pushStatus : 500 });
};

// The phone view learns the public key from GET /tasks (only once push is set up).
const Malta = (y, mo, d, h) => new Date(Date.UTC(y, mo - 1, d, h - 1)); // Malta is UTC+1 in winter
const realNow = Date.now;
Date.now = () => Malta(2026, 11, 30, 7).getTime();
const tasks = { tz: 'Europe/Malta', lang: 'en-GB', waiting: 1, tasks: [{ t: 'November invoice', c: 'Lizard', d: '2026-11-30', p: 3 }, { t: 'Townhall meeting', c: 'Lizard', d: '2026-11-27', p: 2, m: '17:00' }] };
assert.equal((await call('PUT', '/tasks', SYNC, JSON.stringify(tasks))).status, 200);
let r = await call('GET', '/tasks', VIEW);
let got = await r.json();
assert.equal(got.push, (await vapidFrom(env)).publicKey);
env = { ...baseEnv, VAPID_JWK: undefined };
assert.equal((await (await call('GET', '/tasks', VIEW)).json()).push, undefined);
env = baseEnv;

// PUT /push: view key only; a welcome push must get through before it's stored.
const ph = await phone();
assert.equal((await call('PUT', '/push', SYNC, JSON.stringify(ph.sub))).status, 401);
assert.equal((await call('PUT', '/push', VIEW, '{"endpoint":"https://evil.example/x","keys":{}}')).status, 400);
assert.equal((await call('PUT', '/push', VIEW, 'not json')).status, 400);
assert.equal((await call('PUT', '/push', VIEW, 'x'.repeat(5000))).status, 413);
{
  const offCurve = new Uint8Array(65); offCurve[0] = 4; offCurve.fill(7, 1);
  assert.equal((await call('PUT', '/push?welcome=0', VIEW, JSON.stringify({ ...ph.sub, keys: { ...ph.sub.keys, p256dh: toB64u(offCurve) } }))).status, 400);
}
env = { ...baseEnv, VAPID_JWK: undefined };
assert.equal((await call('PUT', '/push', VIEW, JSON.stringify(ph.sub))).status, 404);
env = baseEnv;

pushStatus = 403; // e.g. the push service rejects our VAPID token
r = await call('PUT', '/push', VIEW, JSON.stringify(ph.sub));
assert.equal(r.status, 502);
assert.match((await r.json()).error, /answered 403/);
assert.equal(kv.get('push'), undefined);

pushStatus = 201;
pushSent.length = 0;
r = await call('PUT', '/push', VIEW, JSON.stringify(ph.sub));
assert.equal(r.status, 200);
assert.deepEqual(await r.json(), { ok: true, welcome: true });
assert.equal(JSON.parse(kv.get('push')).length, 1);
assert.deepEqual(JSON.parse(kv.get('push'))[0], await bound(ph.sub));
assert.equal(pushSent.length, 1);
const w = pushSent[0];
assert.equal(w.url, ph.sub.endpoint);
assert.equal(w.headers['Content-Encoding'], 'aes128gcm');
assert.equal(w.headers['Content-Type'], 'application/octet-stream');
assert.equal(w.headers.TTL, String(6 * 3600));
assert.equal(w.headers.Urgency, 'high');
assert.equal(w.headers.Topic, undefined);
assert.match(w.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
assert.deepEqual(JSON.parse(await decrypt(w.body, ph)), { title: 'Notifications on', body: "Your day's tasks arrive here at 08:00 every morning.", tag: 'welcome' });

// A push service that's down for now: stored anyway, the morning run tries it.
const ph2 = await phone('https://web.push.apple.com/second-device');
pushStatus = 503;
r = await call('PUT', '/push', VIEW, JSON.stringify(ph2.sub));
assert.deepEqual(await r.json(), { ok: true, welcome: false });
pushStatus = 'throw';
r = await call('PUT', '/push', VIEW, JSON.stringify(ph2.sub));
assert.deepEqual(await r.json(), { ok: true, welcome: false });
assert.equal(JSON.parse(kv.get('push')).length, 2, 'same endpoint stored once');
assert.equal(JSON.parse(kv.get('push'))[0].endpoint, ph2.sub.endpoint, 'newest first');

// ?welcome=0 (the page re-sending what the Worker should have): stored, nothing sent.
pushSent.length = 0;
pushStatus = 201;
kv.set('push', JSON.stringify([await bound(ph.sub)]));
r = await call('PUT', '/push?welcome=0', VIEW, JSON.stringify(ph2.sub));
assert.deepEqual(await r.json(), { ok: true, welcome: false });
assert.equal(pushSent.length, 0);
assert.equal(JSON.parse(kv.get('push')).length, 2);
assert.equal((await call('PUT', '/push?welcome=0', VIEW, '{"endpoint":"https://evil.example/x","keys":{}}')).status, 400);

// DELETE /push forgets one.
assert.equal((await call('DELETE', '/push', VIEW, JSON.stringify({ endpoint: ph2.sub.endpoint }))).status, 204);
assert.equal(JSON.parse(kv.get('push')).length, 1);
assert.equal((await call('DELETE', '/push', VIEW, '{}')).status, 400);
assert.equal((await call('DELETE', '/push', SYNC, JSON.stringify({ endpoint: ph.sub.endpoint }))).status, 401);

// At most five phones; the oldest goes.
pushStatus = 201;
for (let i = 0; i < 6; i++) await call('PUT', '/push', VIEW, JSON.stringify((await phone(`https://web.push.apple.com/extra-${i}`)).sub));
const five = JSON.parse(kv.get('push'));
assert.equal(five.length, 5);
assert.ok(!five.some(s => s.endpoint === ph.sub.endpoint), 'oldest dropped');
// Back to the one phone for the morning tests.
kv.set('push', JSON.stringify([await bound(ph.sub)]));

// PUT /tasks tells the page whether a phone can get the summary.
const phoneFlag = async () => (await (await call('PUT', '/tasks', SYNC, JSON.stringify(tasks))).json()).phone;
assert.equal(await phoneFlag(), true);
env = { ...baseEnv, VIEW_KEY: 'n'.repeat(32) };
assert.equal(await phoneFlag(), false, 'made under the old phone key');
env = { ...baseEnv, VAPID_SUBJECT: undefined };
assert.equal(await phoneFlag(), false, 'push key unusable');
env = { ...baseEnv, VAPID_JWK: undefined };
assert.equal(await phoneFlag(), false, 'push not set up');
env = baseEnv;
{
  const keep = kv.get('push');
  kv.delete('push');
  assert.equal(await phoneFlag(), false, 'no phone');
  kv.set('push', keep);
}
assert.equal(JSON.parse(kv.get('push')).length, 1, 'asking changes nothing');

// Morning: the phone gets the summary once, the same text the summary makes.
pushSent.length = 0;
assert.equal(await morning(env, Malta(2026, 11, 30, 7)), 'not time');
assert.equal(await morning(env, Malta(2026, 11, 30, 8)), 'sent');
assert.equal(pushSent.length, 1);
const p = JSON.parse(await decrypt(pushSent[0].body, ph));
const expected = summary(JSON.parse(kv.get('tasks')), Malta(2026, 11, 30, 8));
assert.equal(p.title, `🔶 ${expected.title}`);
assert.equal(p.title, '🔶 1 due today · 1 overdue');
assert.equal(p.body, expected.message);
assert.equal(p.tag, 'summary');
assert.equal(p.quiet, false);
assert.equal(pushSent[0].headers.Urgency, 'high');
assert.equal(pushSent[0].headers.Topic, 'summary');
assert.equal(kv.get('sent:push'), '2026-11-30');
assert.equal(await morning(env, Malta(2026, 11, 30, 9)), 'already sent');
assert.equal(pushSent.length, 1);

// The push service fails: nothing is marked, and the next run sends it.
kv.delete('sent:push');
Date.now = () => Malta(2026, 12, 1, 7).getTime();
await call('PUT', '/tasks', SYNC, JSON.stringify(tasks));
pushSent.length = 0;
pushStatus = 500;
await assert.rejects(morning(env, Malta(2026, 12, 1, 8)), /push service answered 500/);
assert.notEqual(kv.get('sent:push'), '2026-12-01');
pushStatus = 'throw';
await assert.rejects(morning(env, Malta(2026, 12, 1, 8)), /push service unreachable: connection reset/);
assert.notEqual(kv.get('sent:push'), '2026-12-01');
pushStatus = 201;
assert.equal(await morning(env, Malta(2026, 12, 1, 8)), 'sent');
assert.equal(pushSent.length, 2);
assert.equal(kv.get('sent:push'), '2026-12-01');
assert.equal(await morning(env, Malta(2026, 12, 1, 9)), 'already sent');
assert.equal(pushSent.length, 2);

// A phone that's gone (app deleted): forgotten, and nothing is marked, so a phone
// that turns notifications on again later that morning still gets the summary.
Date.now = () => Malta(2026, 12, 2, 7).getTime();
await call('PUT', '/tasks', SYNC, JSON.stringify(tasks));
pushStatus = 410;
pushSent.length = 0;
assert.equal(await morning(env, Malta(2026, 12, 2, 8)), 'no phone');
assert.equal(kv.get('push'), undefined);
assert.notEqual(kv.get('sent:push'), '2026-12-02');
assert.equal(await morning(env, Malta(2026, 12, 2, 8)), 'no phone');
assert.equal(pushSent.length, 1, 'nothing stored: no request at all');
pushStatus = 201;
assert.equal((await call('PUT', '/push?welcome=0', VIEW, JSON.stringify(ph.sub))).status, 200);
assert.equal(await morning(env, Malta(2026, 12, 2, 9)), 'sent');
assert.equal(pushSent.length, 2);
assert.equal(kv.get('sent:push'), '2026-12-02');
// With no phone left, nothing is sent and nothing is marked.
kv.delete('push');
pushSent.length = 0;
Date.now = () => Malta(2026, 12, 3, 7).getTime();
await call('PUT', '/tasks', SYNC, JSON.stringify(tasks));
assert.equal(await morning(env, Malta(2026, 12, 3, 8)), 'no phone');
assert.equal(pushSent.length, 0);
assert.notEqual(kv.get('sent:push'), '2026-12-03');
// No VAPID key: the same, quietly.
env = { ...baseEnv, VAPID_JWK: undefined };
kv.set('push', JSON.stringify([await bound(ph.sub)]));
assert.equal(await morning(env, Malta(2026, 12, 3, 8)), 'no phone');
assert.equal(pushSent.length, 0);
// A key that can't sign (no subject): an error, so it's logged and retried, and the
// phone stays; /test names the setting.
env = { ...baseEnv, VAPID_SUBJECT: undefined };
await assert.rejects(morning(env, Malta(2026, 12, 3, 8)), /^Error: push not set up: check VAPID_JWK and VAPID_SUBJECT$/);
assert.equal(pushSent.length, 0);
assert.notEqual(kv.get('sent:push'), '2026-12-03');
assert.equal(JSON.parse(kv.get('push')).length, 1);
r = await call('POST', '/test', SYNC);
assert.equal(r.status, 502);
assert.equal((await r.json()).error, 'push not set up: check VAPID_JWK and VAPID_SUBJECT');
env = baseEnv;
// Put right later that morning: the day's summary still goes.
assert.equal(await morning(env, Malta(2026, 12, 3, 9)), 'sent');
assert.equal(pushSent.length, 1);

// A quiet day is a silent notification (urgency stays high).
kv.set('push', JSON.stringify([await bound(ph.sub)]));
Date.now = () => Malta(2026, 12, 4, 7).getTime();
await call('PUT', '/tasks', SYNC, JSON.stringify({ ...tasks, tasks: [{ t: 'Quarterly report', c: '', d: '2026-12-20', p: 2 }] }));
pushSent.length = 0;
assert.equal(await morning(env, Malta(2026, 12, 4, 8)), 'sent');
assert.equal(pushSent.length, 1);
assert.equal(pushSent[0].headers.Urgency, 'high');
assert.equal(JSON.parse(await decrypt(pushSent[0].body, ph)).quiet, true);

// The paused notice goes to the phone too.
Date.now = () => Malta(2026, 12, 4, 7).getTime();
kv.delete('sent:push');
pushSent.length = 0;
assert.equal(await morning(env, Malta(2026, 12, 12, 8)), 'paused notice');
assert.equal(JSON.parse(await decrypt(pushSent[0].body, ph)).title, '⏸️ Morning summary paused');
assert.equal(await morning(env, Malta(2026, 12, 13, 8)), 'paused');
// A stale copy whose only phone has gone: the notice isn't marked as given, so it
// reaches the phone once notifications are back on.
kv.delete('paused');
kv.delete('sent:push');
kv.set('push', JSON.stringify([await bound(ph.sub)]));
pushStatus = 410;
pushSent.length = 0;
assert.equal(await morning(env, Malta(2026, 12, 14, 8)), 'no phone');
assert.equal(kv.get('paused'), undefined);
pushStatus = 201;
assert.equal((await call('PUT', '/push?welcome=0', VIEW, JSON.stringify(ph.sub))).status, 200);
assert.equal(await morning(env, Malta(2026, 12, 15, 8)), 'paused notice');
assert.equal(JSON.parse(await decrypt(pushSent[pushSent.length - 1].body, ph)).title, '⏸️ Morning summary paused');
assert.equal(await morning(env, Malta(2026, 12, 16, 8)), 'paused');

// A new VIEW_KEY (or none) cuts the old phone off: its subscription is dropped unused.
for (const [label, e] of [['new view key', { ...baseEnv, VIEW_KEY: 'n'.repeat(32) }], ['no view key', { ...baseEnv, VIEW_KEY: undefined }]]) {
  env = e;
  kv.set('push', JSON.stringify([await bound(ph.sub)]));
  kv.delete('sent:push');
  Date.now = () => Malta(2026, 12, 13, 7).getTime();
  await call('PUT', '/tasks', SYNC, JSON.stringify(tasks));
  pushSent.length = 0;
  assert.equal(await morning(env, Malta(2026, 12, 13, 8)), 'no phone', label);
  assert.equal(pushSent.length, 0, label);
  assert.equal(kv.get('push'), undefined, label);
}
// A new VAPID key: subscriptions made under the old one are dropped, not retried.
{
  const other = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const oj = await subtle.exportKey('jwk', other.privateKey);
  env = { ...baseEnv, VAPID_JWK: JSON.stringify({ kty: 'EC', crv: 'P-256', x: oj.x, y: oj.y, d: oj.d }) };
  kv.set('push', JSON.stringify([await bound(ph.sub)])); // tagged with the old VAPID key
  kv.delete('sent:push');
  pushSent.length = 0;
  assert.equal(await morning(env, Malta(2026, 12, 13, 8)), 'no phone');
  assert.equal(pushSent.length, 0);
  assert.equal(kv.get('push'), undefined);
  // Re-subscribed under the new key, it's used again.
  pushStatus = 201;
  assert.equal((await call('PUT', '/push?welcome=0', VIEW, JSON.stringify(ph.sub))).status, 200);
  kv.delete('sent:push');
  assert.equal(await morning(env, Malta(2026, 12, 13, 9)), 'sent');
  assert.equal(pushSent.length, 1);
}
// Entries stored before tagging (or tampered with) are ignored.
env = baseEnv;
kv.set('push', JSON.stringify([ph.sub]));
kv.delete('sent:push');
pushSent.length = 0;
assert.equal(await morning(env, Malta(2026, 12, 13, 10)), 'no phone');
assert.equal(pushSent.length, 0);
assert.equal(kv.get('push'), undefined, 'cleared');
kv.set('push', 'not json');
kv.delete('sent:push');
assert.equal(await morning(env, Malta(2026, 12, 13, 10)), 'no phone');
assert.equal(kv.get('push'), undefined, 'unreadable cleared');

// POST /test reaches the phone now and says how it went.
env = baseEnv;
kv.set('push', JSON.stringify([await bound(ph.sub)]));
Date.now = () => Malta(2026, 12, 14, 7).getTime();
await call('PUT', '/tasks', SYNC, JSON.stringify(tasks));
pushSent.length = 0;
r = await call('POST', '/test', SYNC);
got = await r.json();
assert.equal(r.status, 200);
assert.equal(got.sent, true);
assert.match(got.title, /^(\d+ due today|Nothing due today)( · \d+ overdue)?$/); // /test uses the real clock
assert.equal(got.message, undefined);
assert.equal(JSON.parse(await decrypt(pushSent[0].body, ph)).title, `🧪 ${got.title}`);
pushStatus = 500;
r = await call('POST', '/test', SYNC);
assert.equal(r.status, 502);
assert.match((await r.json()).error, /push service answered 500/);
pushStatus = 201;
// ?dry=1 sends nothing.
pushSent.length = 0;
r = await call('POST', '/test?dry=1', SYNC);
assert.equal(r.status, 200);
assert.equal((await r.json()).sent, false);
assert.equal(pushSent.length, 0);
// No phone with notifications on: it says so.
kv.delete('push');
r = await call('POST', '/test', SYNC);
assert.equal(r.status, 502);
assert.equal((await r.json()).error, 'no phone has notifications on');
kv.set('push', JSON.stringify([await bound(ph.sub)]));
// The view key can't trigger sends.
assert.equal((await call('POST', '/test', VIEW)).status, 401);

Date.now = realNow;
console.log('push tests passed');
