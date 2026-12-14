// A fake phone for the tests: subscribes like PushManager.subscribe() and opens what
// the Worker sends it. Plus a VAPID key pair for the Worker.
import assert from 'node:assert/strict';
import { toB64u } from '../src/webpush.js';

const te = new TextEncoder();
const td = new TextDecoder();
const subtle = crypto.subtle;

// Its ECDH key pair and auth secret, as PushManager.subscribe() makes them.
export async function phone(endpoint = 'https://web.push.apple.com/QGuL8b-test-device-token') {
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
export async function decrypt(body, ph) {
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

// The Worker's VAPID key pair, as `npm run vapid` writes it.
export async function vapidJwk() {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await subtle.exportKey('jwk', pair.privateKey);
  return JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d });
}
