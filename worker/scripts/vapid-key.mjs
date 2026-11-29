// Prints a new Web Push key pair for the Worker, as the line to add to .secrets.local:
//   npm run vapid >> .secrets.local
// then store its value with: npx wrangler secret put VAPID_JWK
// A new key means every phone has to turn notifications on again.
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
console.log(`VAPID_JWK=${JSON.stringify({ kty, crv, x, y, d })}`);
