// Makes the phone link: the to-do list, read only, on your phone.
// Usage: npm run phone -- https://todo-morning.<your-subdomain>.workers.dev [--page <url>]
//   --page <url>  the to-do page to open (default https://dave-grech.github.io/todo/)
// Prints the link and nothing else, so `npm run phone --silent -- <address> | pbcopy`
// puts it on the clipboard (Universal Clipboard hands it to the iPhone).
// Reads VIEW_KEY from .secrets.local. VIEW_KEY reads the Worker's copy of your dated
// tasks and turns notifications on or off for a phone; it never changes the list.
import fs from 'node:fs';

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i === -1 ? null : args.splice(i, 2)[1] ?? ''; };
const page = flag('--page') || 'https://dave-grech.github.io/todo/';
const worker = (args[0] || '').replace(/\/+$/, '');
if (!/^https:\/\/[^/]+$/.test(worker) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(worker)) {
  console.error('Pass the Worker address, e.g. npm run phone -- https://todo-morning.example.workers.dev');
  process.exit(1);
}
if (!/^https:\/\//.test(page) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(page)) {
  console.error('--page must be an https address (or http://localhost)');
  process.exit(1);
}

const secrets = fs.readFileSync(new URL('../.secrets.local', import.meta.url), 'utf8');
const secret = name => ((secrets.match(new RegExp(`^${name}=(.+)$`, 'm')) || [])[1] || '').trim();
const key = secret('VIEW_KEY');
if (!/^[\x21-\x7e]{16,512}$/.test(key)) {
  console.error('VIEW_KEY in worker/.secrets.local must be 16 to 512 characters, with no spaces (the page checks this too)');
  process.exit(1);
}
if (key === secret('SYNC_KEY')) {
  console.error('VIEW_KEY must differ from SYNC_KEY, or the phone could change the list');
  process.exit(1);
}

const payload = Buffer.from(JSON.stringify({ u: worker, k: key })).toString('base64url');
const link = `${page.split('#')[0]}#view=${payload}`;

console.log(link);
