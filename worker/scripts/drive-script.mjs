// Gets the Google Apps Script for daily Drive backups ready to paste.
// Usage: npm run drive [-- --put]
//   Makes BACKUP_KEY in .secrets.local if there isn't one yet, fills it into
//   drive/Code.gs and copies the result to the clipboard (or, without pbcopy,
//   writes it to drive/Code.local.gs, which git ignores).
//   --put  also stores BACKUP_KEY on the Worker (npx wrangler secret put BACKUP_KEY).
// The key never shows on screen: the script holds it, and so does the Worker.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const put = process.argv.includes('--put');
const secretsUrl = new URL('../.secrets.local', import.meta.url);
let secrets = fs.existsSync(secretsUrl) ? fs.readFileSync(secretsUrl, 'utf8') : '';
const secret = name => ((secrets.match(new RegExp(`^${name}=(.+)$`, 'm')) || [])[1] || '').trim();

let key = secret('BACKUP_KEY');
if (!key) {
  key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const line = `BACKUP_KEY=${key}\n`;
  fs.appendFileSync(secretsUrl, secrets && !secrets.endsWith('\n') ? `\n${line}` : line);
  secrets = fs.readFileSync(secretsUrl, 'utf8');
  console.log('Made BACKUP_KEY and saved it in worker/.secrets.local.');
}
if (!/^[A-Za-z0-9_-]{16,200}$/.test(key)) {
  console.error('BACKUP_KEY in worker/.secrets.local must be 16 to 200 letters, digits, - or _');
  process.exit(1);
}

const template = fs.readFileSync(new URL('../drive/Code.gs', import.meta.url), 'utf8');
if (!template.includes("'__BACKUP_KEY__'")) { console.error('drive/Code.gs has no __BACKUP_KEY__ to fill in'); process.exit(1); }
const code = template.replace("'__BACKUP_KEY__'", `'${key}'`);

const copied = process.platform === 'darwin' && spawnSync('pbcopy', { input: code }).status === 0;
if (copied) {
  console.log('The script is on your clipboard. Paste it into a new project at https://script.google.com');
} else {
  const out = new URL('../drive/Code.local.gs', import.meta.url);
  fs.writeFileSync(out, code);
  console.log('The script is in worker/drive/Code.local.gs. Paste it into a new project at https://script.google.com');
}

if (put) {
  const r = spawnSync('npx', ['wrangler', 'secret', 'put', 'BACKUP_KEY'], { input: key, stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.status !== 0) { console.error('Storing BACKUP_KEY on the Worker failed'); process.exit(1); }
}
