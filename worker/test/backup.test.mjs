import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { backupTarget } from '../src/drive.js';
import { appsScript, webApp, withKey, TEMPLATE } from './apps-script-mock.mjs';

// workerd has crypto.subtle.timingSafeEqual; Node doesn't.
if (!crypto.subtle.timingSafeEqual) {
  crypto.subtle.timingSafeEqual = (a, b) => a.byteLength === b.byteLength && a.every((x, i) => x === b[i]);
}

// PUT /backup: the whole list, passed on to an Apps Script web app that files it in Drive.
const SYNC = 's'.repeat(32);
const KEY = 'b'.repeat(43);
const URL_OK = 'https://script.google.com/macros/s/AKfycbTEST/exec';
const kv = new Map();
const env = {
  SYNC_KEY: SYNC, VIEW_KEY: 'v'.repeat(32), ALLOWED_ORIGINS: 'https://dave-grech.github.io',
  BACKUP_URL: URL_OK, BACKUP_KEY: KEY,
  TODO: { get: async k => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async k => { kv.delete(k); } }
};
const day = (o = 0) => new Date(Date.now() + o * 86400000).toISOString().slice(0, 10);
const list = (n = 3) => ({
  app: 'todo', version: 1, exportedAt: new Date().toISOString(),
  tasks: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, client: 'Harbor', due: null, priority: 2, notes: `note ${i}`, waiting: false, done: i === 0, createdAt: new Date().toISOString() }))
});
const call = (body, { key = SYNC, browser, e = env, method = 'PUT', path = '/backup' } = {}) => worker.fetch(new Request(`https://w.example${path}`, {
  method, body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(browser ? { 'x-todo-browser': browser } : {}) }
}), e);

// Which addresses count as an Apps Script web app.
const target = (u, k = KEY) => backupTarget({ BACKUP_URL: u, BACKUP_KEY: k });
assert.equal(target(URL_OK), URL_OK);
assert.equal(target(` ${URL_OK}\n`), URL_OK);
assert.equal(target('https://script.google.com/a/macros/example.com/s/AKfycb-x_1/exec'), 'https://script.google.com/a/macros/example.com/s/AKfycb-x_1/exec');
for (const bad of ['http://script.google.com/macros/s/AKfycbTEST/exec', 'https://evil.example/macros/s/AKfycbTEST/exec',
  'https://script.google.com.evil.example/macros/s/AKfycbTEST/exec', `${URL_OK}?key=1`, `${URL_OK}#x`,
  'https://script.google.com/macros/s/AKfycbTEST/dev', 'https://script.google.com/macros/s/AKfycbTEST/exec/more', 'not a url', '', undefined]) {
  assert.equal(target(bad), '', String(bad));
}
assert.equal(target(URL_OK, 'short'), '');
assert.equal(backupTarget({ BACKUP_URL: URL_OK }), '');
assert.equal(target(URL_OK, 'has spaces in it but is long enough'), '');

// The script itself: an unfilled template turns everything away.
{
  const blank = appsScript(TEMPLATE);
  const out = JSON.parse(blank.doPost(JSON.stringify({ key: '__BACKUP_KEY__', day: day(), data: list() })).text);
  assert.deepEqual(out, { ok: false, error: 'key' });
  assert.equal(blank.files.length, 0);
  assert.match(blank.doGet().text, /To-do backup is running/);
}

const script = appsScript(withKey(KEY));
const state = { mode: 'ok' };
const calls = [];
globalThis.fetch = webApp(script, { state, calls });

// GET /backup only says whether a backup is set up; the page asks before sending anything.
let r = await call(undefined, { method: 'GET' });
assert.equal(r.status, 200);
assert.deepEqual(await r.json(), { ok: true, backup: true });
assert.equal(r.headers.get('cache-control'), 'no-store');
r = await call(undefined, { method: 'GET', e: { ...env, BACKUP_URL: undefined } });
assert.deepEqual(await r.json(), { ok: true, backup: false });
r = await call(undefined, { method: 'GET', e: { ...env, BACKUP_URL: 'https://evil.example/macros/s/AKfycbTEST/exec' } });
assert.deepEqual(await r.json(), { ok: true, backup: false });
assert.equal((await call(undefined, { method: 'GET', key: env.VIEW_KEY })).status, 401);
assert.equal(calls.length, 0);

// Not set up: 404, so the page stops. Nothing is sent anywhere.
r = await call({ day: day(), data: list() }, { e: { ...env, BACKUP_URL: undefined } });
assert.equal(r.status, 404);
assert.deepEqual(await r.json(), { error: 'no backup' });
assert.equal((await call({ day: day(), data: list() }, { e: { ...env, BACKUP_KEY: undefined } })).status, 404);
assert.equal(calls.length, 0);

// Only SYNC_KEY; the phone's key can't send a list.
assert.equal((await call({ day: day(), data: list() }, { key: 'x'.repeat(32) })).status, 401);
assert.equal((await call({ day: day(), data: list() }, { key: env.VIEW_KEY })).status, 401);
assert.equal((await call({ day: day(), data: list() }, { method: 'POST' })).status, 404);
assert.equal(calls.length, 0);

// The first backup makes the folder and the day's file: the Back up button's JSON.
const data = list(3);
r = await call({ day: day(), data }, { browser: 'browserAAAAAAAA' });
assert.equal(r.status, 200);
assert.deepEqual(await r.json(), { ok: true, name: `todo-backup-${day()}.json`, tasks: 3 });
assert.equal(script.folders.size, 1);
const folder = [...script.folders.values()][0];
assert.equal(folder.name, 'To-do backups');
assert.equal(script.live().length, 1);
assert.equal(script.live()[0].name, `todo-backup-${day()}.json`);
assert.equal(script.live()[0].content, JSON.stringify(data, null, 2));
assert.equal(script.live()[0].mime, 'application/json');
assert.deepEqual(JSON.parse(script.live()[0].content).tasks.map(t => t.notes), ['note 0', 'note 1', 'note 2'], 'notes and finished tasks too');
// The key goes in the body, never the address; the redirect is followed with GET.
assert.equal(calls[0].method, 'POST');
assert.equal(calls[0].redirect, 'manual');
assert.equal(calls[0].url, URL_OK);
assert.equal(JSON.parse(calls[0].body).key, KEY);
assert.equal(calls[1].method, 'GET');
assert.match(calls[1].url, /^https:\/\/script\.googleusercontent\.com\/macros\/echo\?/);
// Nothing of it is kept on the Worker.
assert.deepEqual([...kv.keys()], []);
assert.equal(script.lock.held, false);

// The same day again rewrites that file (Drive keeps the earlier version).
r = await call({ day: day(), data: list(5) });
assert.equal(r.status, 200);
assert.equal(script.live().length, 1);
assert.equal(JSON.parse(script.live()[0].content).tasks.length, 5);
assert.equal(script.live()[0].revisions, 2);

// Another browser that isn't the owner can't put its list in Drive.
kv.set('owner', 'browserAAAAAAAA');
const before = calls.length;
r = await call({ day: day(), data: list(1) }, { browser: 'browserBBBBBBBB' });
assert.equal(r.status, 409);
assert.deepEqual(await r.json(), { error: 'moved' });
assert.equal(calls.length, before);
assert.equal((await call({ day: day(), data: list(5) }, { browser: 'browserAAAAAAAA' })).status, 200);
assert.equal(kv.get('owner'), 'browserAAAAAAAA', 'a backup never claims the copy');

// Bad payloads are refused before anything is sent.
const n0 = calls.length;
for (const bad of [
  'not json', '{}', JSON.stringify({ day: day() }), JSON.stringify({ data: list() }),
  JSON.stringify({ day: '2026-13-01', data: list() }), JSON.stringify({ day: day(2), data: list() }), JSON.stringify({ day: day(-2), data: list() }),
  JSON.stringify({ day: day(), data: { ...list(), app: 'other' } }), JSON.stringify({ day: day(), data: { app: 'todo', tasks: {} } }),
  JSON.stringify({ day: day(), data: [] })
]) {
  assert.equal((await call(bad)).status, 400, bad.slice(0, 60));
}
assert.equal((await call({ day: day(), data: { app: 'todo', version: 1, tasks: [], pad: 'x'.repeat(5_000_001) } })).status, 413);
assert.equal(calls.length, n0);
// A day either side is fine (time zones).
assert.equal((await call({ day: day(-1), data: list() })).status, 200);
assert.equal((await call({ day: day(1), data: list() })).status, 200);
assert.equal(script.live().length, 3);

// Thirty days are kept; older ones go to the Drive bin. Other files are left alone.
const f = script.folders.get(script.props.get('folderId'));
script.files.push({ id: 'mine', name: 'my notes.txt', content: 'x', parent: f.id, trashed: false, revisions: 1 });
for (let i = 2; i <= 40; i++) {
  script.files.push({ id: `old${i}`, name: `todo-backup-${day(-i)}.json`, content: '{}', parent: f.id, trashed: false, revisions: 1 });
}
r = await call({ day: day(), data: list() });
assert.equal(r.status, 200);
const kept = script.live().filter(x => /^todo-backup-/.test(x.name)).map(x => x.name).sort().reverse();
assert.equal(kept.length, 30);
assert.equal(kept[0], `todo-backup-${day(1)}.json`);
assert.equal(kept[29], `todo-backup-${day(-28)}.json`);
assert.ok(script.files.find(x => x.name === `todo-backup-${day(-29)}.json`).trashed);
assert.ok(script.live().some(x => x.name === 'my notes.txt'));

// A day's file put in the Drive bin isn't written into: a new one is made, and binned
// files don't count towards the thirty.
const todays = () => script.files.filter(x => x.name === `todo-backup-${day()}.json`);
todays().forEach(x => { x.trashed = true; });
r = await call({ day: day(), data: list(4) });
assert.equal(r.status, 200);
assert.equal(todays().filter(x => !x.trashed).length, 1);
assert.equal(JSON.parse(todays().find(x => !x.trashed).content).tasks.length, 4);
assert.ok(todays().filter(x => x.trashed).every(x => JSON.parse(x.content).tasks.length !== 4), 'the binned copy is left as it was');
assert.equal(script.live().filter(x => /^todo-backup-/.test(x.name)).length, 30);

// A folder deleted in Drive is made again.
f.trashed = true;
r = await call({ day: day(), data: list(2) });
assert.equal(r.status, 200);
assert.equal(script.folders.size, 2);
assert.equal(script.live().length, 1);
f.trashed = false; f.deleted = true;
const fresh = script.folders.get(script.props.get('folderId'));
fresh.deleted = true;
assert.equal((await call({ day: day(), data: list(2) })).status, 200);
assert.equal(script.folders.size, 3);

// Failures come back as 502 with what went wrong, never the list.
const failing = async (mode, e = env) => { state.mode = mode; const res = await call({ day: day(), data: list() }, { e }); state.mode = 'ok'; return [res.status, await res.json()]; };
assert.deepEqual(await failing('ok', { ...env, BACKUP_KEY: 'c'.repeat(43) }), [502, { error: 'Apps Script: key' }]);
assert.deepEqual(await failing('throw'), [502, { error: 'Apps Script failed (check its executions)' }]);
assert.deepEqual(await failing('evil'), [502, { error: 'unexpected redirect from Apps Script' }]);
assert.deepEqual(await failing('down'), [502, { error: 'Apps Script unreachable' }]);
assert.deepEqual(await failing('ok', { ...env, BACKUP_URL: 'https://script.google.com/macros/s/AKfycbOTHER/exec' }), [502, { error: 'Apps Script answered 404' }]);
// The script is busy with another backup.
script.lock.held = true;
assert.deepEqual(await failing('ok'), [502, { error: 'Apps Script: busy' }]);
script.lock.held = false;

// Preflight allows the page's PUT.
const pre = await worker.fetch(new Request('https://w.example/backup', { method: 'OPTIONS', headers: { origin: env.ALLOWED_ORIGINS } }), env);
assert.equal(pre.status, 204);
assert.match(pre.headers.get('access-control-allow-methods'), /\bPUT\b/);

console.log('backup tests passed');
