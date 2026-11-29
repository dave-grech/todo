// Web Push straight to the phone view's Home Screen app: RFC 8030 delivery, payload
// encrypted with aes128gcm (RFC 8291), the Worker identified by VAPID (RFC 8292).
// WebCrypto only, no libraries. The push service (Apple's, for an iPhone) only ever
// sees ciphertext.
//
// Secret VAPID_JWK: the Worker's P-256 key pair as a JWK (kty, crv, x, y, d).
// Var VAPID_SUBJECT: an https: or mailto: address the push service can contact.
// Subscriptions live in KV under 'push', newest first. Each one remembers the phone
// key (as a short hash) and the VAPID key it was made under; when either changes,
// it's dropped unused. So a new VIEW_KEY cuts a phone's notifications off too, and a
// new VAPID key doesn't leave dead subscriptions to retry every morning.

const te = new TextEncoder();
const RECORD_SIZE = 4096;
// A single aes128gcm record of 4096 bytes holds 4096 - 16 (tag) - 1 (delimiter)
// bytes of plaintext; the 86-byte header comes on top and push services accept 4096
// bytes of body, so leave room for it.
const MAX_PLAIN = 4096 - 86 - 16 - 1;
const MAX_SUBS = 5;
// Push services the Worker will post to. A subscription pointing anywhere else is
// refused, so a stored "endpoint" can't turn the Worker into a requester for
// arbitrary URLs.
const PUSH_HOSTS = [
  /^web\.push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/
];

export function toB64u(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64u(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('not base64url');
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}

/* ---------- Subscriptions ---------- */

// { endpoint, keys: { p256dh, auth } } as PushSubscription.toJSON() gives it, or null.
export function cleanSubscription(s) {
  if (!s || typeof s !== 'object' || typeof s.endpoint !== 'string' || s.endpoint.length > 1000) return null;
  let url;
  try { url = new URL(s.endpoint); } catch (e) { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !PUSH_HOSTS.some(h => h.test(url.hostname))) return null;
  const k = s.keys || {};
  try {
    const p256dh = fromB64u(k.p256dh);
    const auth = fromB64u(k.auth);
    if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) return null;
  } catch (e) { return null; }
  return { endpoint: url.href, keys: { p256dh: k.p256dh, auth: k.auth } };
}

// A real P-256 point, not just 65 bytes that start with 4.
export async function validKeys(sub) {
  try {
    await crypto.subtle.importKey('raw', fromB64u(sub.keys.p256dh), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    return true;
  } catch (e) { return false; }
}

// Short hash of a key, stored instead of the key itself.
export async function keyTag(secret) {
  if (!secret) return '';
  return toB64u(new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(secret))).slice(0, 12));
}

// Every stored subscription, with what it was made under ({ v: phone key tag, k: VAPID key }).
async function readSubs(env) {
  try {
    const list = JSON.parse((await env.TODO.get('push')) || '[]');
    return Array.isArray(list) ? list : [];
  } catch (e) { return [{}]; } // unreadable: one unusable entry, so it gets cleared
}
export async function loadSubs(env) {
  return (await readSubs(env)).map(s => {
    const c = cleanSubscription(s);
    return c && typeof s.v === 'string' && typeof s.k === 'string' ? { ...c, v: s.v, k: s.k } : null;
  }).filter(Boolean);
}
async function saveSubs(env, subs) {
  if (subs.length) await env.TODO.put('push', JSON.stringify(subs.slice(0, MAX_SUBS)));
  else await env.TODO.delete('push');
}
// bind: { v, k } for the keys in use now.
export async function addSub(env, sub, bind) {
  const subs = (await loadSubs(env)).filter(s => s.endpoint !== sub.endpoint);
  await saveSubs(env, [{ ...sub, v: bind.v, k: bind.k }, ...subs]);
}
export async function removeSub(env, endpoint) {
  const subs = await loadSubs(env);
  const left = subs.filter(s => s.endpoint !== endpoint);
  if (left.length !== subs.length) await saveSubs(env, left);
  return left.length !== subs.length;
}

/* ---------- VAPID ---------- */

function vapidJwk(env) {
  try {
    const j = JSON.parse(env.VAPID_JWK || '');
    if (j && j.kty === 'EC' && j.crv === 'P-256' && j.x && j.y && j.d) return j;
  } catch (e) { /* not set up */ }
  return null;
}
// The public key the page subscribes with (65-byte uncompressed point, base64url).
export function vapidPublic(env) {
  const j = vapidJwk(env);
  if (!j) return null;
  try {
    const pub = concat(new Uint8Array([4]), fromB64u(j.x), fromB64u(j.y));
    return pub.length === 65 ? toB64u(pub) : null;
  } catch (e) { return null; }
}
export async function vapidFrom(env) {
  const j = vapidJwk(env);
  const publicKey = vapidPublic(env);
  if (!j || !publicKey) return null;
  try {
    const privateKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: j.x, y: j.y, d: j.d, ext: true },
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const subject = typeof env.VAPID_SUBJECT === 'string' && /^(https:|mailto:)/.test(env.VAPID_SUBJECT) ? env.VAPID_SUBJECT : null;
    return subject ? { privateKey, publicKey, subject } : null;
  } catch (e) { return null; }
}

// Apple accepts a token valid for up to a day and asks for a new one at most hourly,
// so one is kept for 12 hours (per push service, per Worker instance) and replaced
// an hour before it runs out.
const tokens = new Map();
export async function vapidHeader(endpoint, vapid, now = Date.now()) {
  const aud = new URL(endpoint).origin;
  const cacheKey = `${aud} ${vapid.publicKey} ${vapid.subject}`;
  const kept = tokens.get(cacheKey);
  if (kept && kept.exp * 1000 - now > 3600_000) return `vapid t=${kept.t}, k=${vapid.publicKey}`;
  const enc = o => toB64u(te.encode(JSON.stringify(o)));
  const exp = Math.floor(now / 1000) + 12 * 3600;
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud, exp, sub: vapid.subject })}`;
  // WebCrypto signs ECDSA as r || s (64 bytes), which is exactly JWS ES256.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapid.privateKey, te.encode(unsigned)));
  const t = `${unsigned}.${toB64u(sig)}`;
  tokens.set(cacheKey, { t, exp });
  return `vapid t=${t}, k=${vapid.publicKey}`;
}

/* ---------- Encryption (RFC 8291) ---------- */

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

// One aes128gcm record for the subscription's keys. `salt` and `local` (an ECDH key
// pair) are fresh each time; tests can pass their own.
export async function encrypt(plain, sub, { salt = crypto.getRandomValues(new Uint8Array(16)), local = null } = {}) {
  const uaPublic = fromB64u(sub.keys.p256dh);
  const auth = fromB64u(sub.keys.auth);
  const pair = local || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, pair.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(te.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(plain, new Uint8Array([2]))));
  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, sealed);
}

/* ---------- Sending ---------- */

// { ok, status } on delivery; { ok: false, gone: true } when the subscription is
// dead (410 at Apple: app deleted, permission revoked; 404: an endpoint that no longer
// exists); throws when unreachable. Urgency is always high: Apple has turned down
// "normal" before, and a quiet day is quiet through the notification's own setting.
// A Topic lets a newer summary replace one still waiting for an offline phone.
export async function sendPush(sub, payload, vapid, { ttl = 6 * 3600, topic = null } = {}) {
  const plain = te.encode(JSON.stringify(payload));
  if (plain.length > MAX_PLAIN) throw new Error('push payload too large');
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      TTL: String(ttl),
      Urgency: 'high',
      ...(topic && /^[A-Za-z0-9_-]{1,32}$/.test(topic) ? { Topic: topic } : {}),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      Authorization: await vapidHeader(sub.endpoint, vapid)
    },
    body: await encrypt(plain, sub)
  });
  if (res.ok) return { ok: true, status: res.status };
  const text = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
  return { ok: false, status: res.status, gone: res.status === 404 || res.status === 410, error: `push service answered ${res.status}${text ? `: ${text}` : ''}` };
}

// Sends to every subscription made under the current keys (bind: { v, k }) and
// forgets the dead ones and the ones made under other keys.
// { configured: false } when push isn't set up or nothing is subscribed.
export async function pushAll(env, payload, opts, bind) {
  const vapid = await vapidFrom(env);
  if (!vapid) return { configured: false };
  const stored = (await readSubs(env)).length;
  const subs = (await loadSubs(env)).filter(s => bind && bind.v && s.v === bind.v && s.k === vapid.publicKey);
  if (subs.length < stored) await saveSubs(env, subs); // unusable entries go
  if (!subs.length) return { configured: false };
  const results = await Promise.all(subs.map(s => sendPush(s, payload, vapid, opts)
    .catch(e => ({ ok: false, error: `push service unreachable: ${e && e.message}` }))));
  if (results.some(r => r.gone)) {
    // Re-read, so a phone that subscribed meanwhile isn't dropped with the dead ones.
    const dead = new Set(subs.filter((s, i) => results[i].gone).map(s => s.endpoint));
    const now = await loadSubs(env);
    await saveSubs(env, now.filter(s => !dead.has(s.endpoint)));
  }
  return {
    configured: true,
    total: subs.length,
    sent: results.filter(r => r.ok).length,
    gone: results.filter(r => r.gone).length,
    errors: results.filter(r => !r.ok && !r.gone).map(r => r.error)
  };
}

// The morning summary (or the paused notice) as a push: the title keeps the emoji
// that ntfy shows from its tag.
const EMOJI = { large_orange_diamond: '🔶', yellow_circle: '🟡', pause_button: '⏸️', test_tube: '🧪' };
export function pushPayload(note) {
  const emoji = (note.tags || []).map(t => EMOJI[t]).filter(Boolean).join('');
  return { title: emoji ? `${emoji} ${note.title}` : note.title, body: note.message, tag: 'summary', quiet: note.priority <= 2 };
}
