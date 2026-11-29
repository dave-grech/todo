import assert from 'node:assert/strict';
import worker, { morning } from '../src/index.js';
import { encrypt, cleanSubscription, vapidFrom, vapidHeader, vapidPublic, keyTag, pushPayload, toB64u, fromB64u } from '../src/webpush.js';

// workerd has crypto.subtle.timingSafeEqual; Node doesn't.
if (!crypto.subtle.timingSafeEqual) {
  crypto.subtle.timingSafeEqual = (a, b) => a.byteLength === b.byteLength && a.every((x, i) => x === b[i]);
}
const te = new TextEncoder();
const td = new TextDecoder();
const subtle = crypto.subtle;

// A phone: its ECDH key pair and auth secret, as PushManager.subscribe() makes them.
async function phone(endpoint = 'https://web.push.apple.com/QGuL8b-test-device-token') {
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const raw = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { pair, raw, auth, sub: { endpoint, keys: { p256dh: toB64u(raw), auth: toB64u(auth) } } };
}
async function hkdf(salt, ikm, info, n) {
  const k = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, n * 8));
}
const cat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
// The phone's side of RFC 8291: read the header, derive the keys, open the record.
async function decrypt(body, ph) {
  body = new Uint8Array(body);
  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const sealed = body.slice(21 + idlen);
  assert.equal(idlen, 65);
  assert.ok(sealed.length <= rs, 'one record');
  const asKey = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, ph.pair.privateKey, 256));
  const ikm = await hkdf(ph.auth, shared, cat(te.encode('WebPush: info\0'), ph.raw, asPublic), 32);
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, sealed));
  let end = plain.length - 1;
  while (end > 0 && plain[end] === 0) end--;
  assert.equal(plain[end], 2, 'last-record delimiter');
  return td.decode(plain.slice(0, end));
}

// The Worker's VAPID key pair.
const vapidPair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await subtle.exportKey('jwk', vapidPair.privateKey);
const VAPID_JWK = JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d });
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

// 4. The payload keeps ntfy's emoji in the title and marks quiet days.
{
  assert.deepEqual(pushPayload({ title: '2 due today · 1 overdue', message: 'a\nb', tags: ['large_orange_diamond'], priority: 3 }),
    { title: '🔶 2 due today · 1 overdue', body: 'a\nb', tag: 'summary', quiet: false });
  assert.equal(pushPayload({ title: 'Nothing due today', message: 'x', tags: ['yellow_circle'], priority: 2 }).quiet, true);
  assert.equal(pushPayload({ title: 'Morning summary paused', message: 'x', tags: ['pause_button'], priority: 3 }).title, '⏸️ Morning summary paused');
}

// 5. Routes and the morning run, against a fake KV and fake ntfy and push services.
const SYNC = 's'.repeat(32);
const VIEW = 'v'.repeat(32);
const ORIGIN = 'https://dave-grech.github.io';
const kv = new Map();
const baseEnv = {
  SYNC_KEY: SYNC, VIEW_KEY: VIEW, NTFY_TOPIC: 'topic', VAPID_JWK, VAPID_SUBJECT: SUBJECT, ALLOWED_ORIGINS: ORIGIN, SEND_HOUR: '8',
  TODO: { get: async k => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async k => { kv.delete(k); } }
};
let env = baseEnv;
// A subscription as the Worker stores it: tagged with the phone key and VAPID key in use.
const bound = async (sub, viewKey = VIEW, e = baseEnv) => ({ ...sub, v: await keyTag(viewKey), k: vapidPublic(e) });
const call = (method, path, key, body) => worker.fetch(new Request(`https://w.example${path}`, {
  method, body, headers: { authorization: `Bearer ${key}`, origin: ORIGIN, 'content-type': 'application/json' }
}), env);

const ntfySent = [];
const pushSent = [];
let pushStatus = 201;
let ntfyStatus = 200;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith('https://ntfy.sh')) {
    ntfySent.push(JSON.parse(init.body));
    return new Response(ntfyStatus === 200 ? '{}' : 'down', { status: ntfyStatus });
  }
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

// Morning, both channels: each gets the summary once; the push opens to the same text.
ntfySent.length = 0;
pushSent.length = 0;
assert.equal(await morning(env, Malta(2026, 11, 30, 7)), 'not time');
assert.equal(await morning(env, Malta(2026, 11, 30, 8)), 'sent');
assert.equal(ntfySent.length, 1);
assert.equal(pushSent.length, 1);
const p = JSON.parse(await decrypt(pushSent[0].body, ph));
assert.equal(p.title, `🔶 ${ntfySent[0].title}`);
assert.equal(p.body, ntfySent[0].message);
assert.equal(p.tag, 'summary');
assert.equal(p.quiet, false);
assert.equal(pushSent[0].headers.Urgency, 'high');
assert.equal(pushSent[0].headers.Topic, 'summary');
assert.equal(kv.get('sent'), '2026-11-30');
assert.equal(kv.get('sent:push'), '2026-11-30');
assert.equal(await morning(env, Malta(2026, 11, 30, 9)), 'already sent');
assert.equal(ntfySent.length + pushSent.length, 2);

// Push fails, ntfy works: the next run retries only the push.
kv.delete('sent'); kv.delete('sent:push');
Date.now = () => Malta(2026, 12, 1, 7).getTime();
await call('PUT', '/tasks', SYNC, JSON.stringify(tasks));
ntfySent.length = 0; pushSent.length = 0;
pushStatus = 500;
await assert.rejects(morning(env, Malta(2026, 12, 1, 8)), /push: push service answered 500/);
assert.equal(kv.get('sent'), '2026-12-01');
assert.notEqual(kv.get('sent:push'), '2026-12-01');
pushStatus = 201;
assert.equal(await morning(env, Malta(2026, 12, 1, 8)), 'sent');
assert.equal(ntfySent.length, 1, 'ntfy not sent twice');
assert.equal(pushSent.length, 2);
assert.equal(kv.get('sent:push'), '2026-12-01');

// A phone that's gone (app deleted): forgotten, and the day counts as done.
Date.now = () => Malta(2026, 12, 2, 7).getTime();
await call('PUT', '/tasks', SYNC, JSON.stringify(tasks));
pushStatus = 410;
assert.equal(await morning(env, Malta(2026, 12, 2, 8)), 'sent');
assert.equal(kv.get('push'), undefined);
assert.equal(kv.get('sent:push'), '2026-12-02');
// With no phone left, the push channel isn't used at all.
ntfySent.length = 0; pushSent.length = 0;
Date.now = () => Malta(2026, 12, 3, 7).getTime();
await call('PUT', '/tasks', SYNC, JSON.stringify(tasks));
pushStatus = 201;
assert.equal(await morning(env, Malta(2026, 12, 3, 8)), 'sent');
assert.equal(pushSent.length, 0);
assert.equal(ntfySent.length, 1);

// Push only (ntfy off): a quiet day is a silent notification (urgency stays high).
kv.set('push', JSON.stringify([await bound(ph.sub)]));
env = { ...baseEnv, NTFY_TOPIC: undefined };
Date.now = () => Malta(2026, 12, 4, 7).getTime();
await call('PUT', '/tasks', SYNC, JSON.stringify({ ...tasks, tasks: [{ t: 'Quarterly report', c: '', d: '2026-12-20', p: 2 }] }));
ntfySent.length = 0; pushSent.length = 0;
assert.equal(await morning(env, Malta(2026, 12, 4, 8)), 'sent');
assert.equal(ntfySent.length, 0);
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

// A new VIEW_KEY (or none) cuts the old phone off: its subscription is dropped unused.
for (const [label, e] of [['new view key', { ...baseEnv, VIEW_KEY: 'n'.repeat(32) }], ['no view key', { ...baseEnv, VIEW_KEY: undefined }]]) {
  env = e;
  kv.set('push', JSON.stringify([await bound(ph.sub)]));
  kv.delete('sent'); kv.delete('sent:push');
  Date.now = () => Malta(2026, 12, 13, 7).getTime();
  await call('PUT', '/tasks', SYNC, JSON.stringify(tasks));
  pushSent.length = 0;
  assert.equal(await morning(env, Malta(2026, 12, 13, 8)), 'sent', label);
  assert.equal(pushSent.length, 0, label);
  assert.equal(kv.get('push'), undefined, label);
}
// A new VAPID key: subscriptions made under the old one are dropped, not retried.
{
  const other = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const oj = await subtle.exportKey('jwk', other.privateKey);
  env = { ...baseEnv, VAPID_JWK: JSON.stringify({ kty: 'EC', crv: 'P-256', x: oj.x, y: oj.y, d: oj.d }) };
  kv.set('push', JSON.stringify([await bound(ph.sub)])); // tagged with the old VAPID key
  kv.delete('sent'); kv.delete('sent:push');
  pushSent.length = 0;
  assert.equal(await morning(env, Malta(2026, 12, 13, 8)), 'sent');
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
assert.equal(await morning(env, Malta(2026, 12, 13, 10)), 'sent');
assert.equal(pushSent.length, 0);
assert.equal(kv.get('push'), undefined, 'cleared');
kv.set('push', 'not json');
kv.delete('sent:push');
assert.equal(await morning(env, Malta(2026, 12, 13, 10)), 'sent');
assert.equal(kv.get('push'), undefined, 'unreadable cleared');

// POST /test reaches both channels and says how each went.
env = baseEnv;
kv.set('push', JSON.stringify([await bound(ph.sub)]));
Date.now = () => Malta(2026, 12, 14, 7).getTime();
await call('PUT', '/tasks', SYNC, JSON.stringify(tasks));
ntfySent.length = 0; pushSent.length = 0;
r = await call('POST', '/test', SYNC);
got = await r.json();
assert.equal(r.status, 200);
assert.deepEqual(got.channels, { ntfy: 'sent', push: 'sent' });
assert.equal(JSON.parse(await decrypt(pushSent[0].body, ph)).title.startsWith('🧪 '), true);
pushStatus = 500; ntfyStatus = 500;
r = await call('POST', '/test', SYNC);
assert.equal(r.status, 502);
pushStatus = 201; ntfyStatus = 200;
// The view key can't trigger sends.
assert.equal((await call('POST', '/test', VIEW)).status, 401);

Date.now = realNow;
console.log('push tests passed');
