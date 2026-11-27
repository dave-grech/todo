// Prints the one-time connect link for the to-do page.
// Usage: npm run link -- https://todo-morning.<your-subdomain>.workers.dev
// Reads SYNC_KEY from .secrets.local. The link holds that key, so don't share it.
import fs from 'node:fs';

const worker = process.argv[2];
if (!worker || !/^https:\/\/[^/]+$/.test(worker.replace(/\/+$/, ''))) {
  console.error('Pass the Worker address, e.g. npm run link -- https://todo-morning.example.workers.dev');
  process.exit(1);
}
const file = new URL('../.secrets.local', import.meta.url);
const key = (fs.readFileSync(file, 'utf8').match(/^SYNC_KEY=(.+)$/m) || [])[1];
if (!key) {
  console.error('No SYNC_KEY in worker/.secrets.local');
  process.exit(1);
}
const payload = Buffer.from(JSON.stringify({ u: worker.replace(/\/+$/, ''), k: key.trim() })).toString('base64url');
console.log(`https://dave-grech.github.io/todo/#connect=${payload}`);
