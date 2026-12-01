// A stand-in for Google Apps Script, enough to run drive/Code.gs: DriveApp folders and
// files, script properties, the script lock and ContentService. webApp() answers
// fetches the way a deployed web app does: a POST runs doPost and redirects to the
// result on script.googleusercontent.com, which a GET then reads.
import vm from 'node:vm';
import fs from 'node:fs';

export const TEMPLATE = fs.readFileSync(new URL('../drive/Code.gs', import.meta.url), 'utf8');
export const withKey = key => TEMPLATE.replace("'__BACKUP_KEY__'", `'${key}'`);

export function appsScript(code) {
  const folders = new Map();
  const files = [];
  const props = new Map();
  let id = 1;
  const iter = arr => { let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; };
  const fileApi = f => ({
    getId: () => f.id,
    getName: () => f.name,
    isTrashed: () => f.trashed,
    setContent: c => { f.content = String(c); f.revisions++; return fileApi(f); },
    setTrashed: t => { f.trashed = !!t; return fileApi(f); }
  });
  // Like DriveApp, a folder's lists include files in the bin.
  const inFolder = fo => files.filter(f => f.parent === fo.id);
  const folderApi = fo => ({
    getId: () => fo.id,
    isTrashed: () => fo.trashed,
    getFiles: () => iter(inFolder(fo).map(fileApi)),
    getFilesByName: n => iter(inFolder(fo).filter(f => f.name === n).map(fileApi)),
    createFile: (name, content, mime) => {
      const f = { id: `f${id++}`, name, content: String(content), mime, trashed: false, parent: fo.id, revisions: 1 };
      files.push(f);
      return fileApi(f);
    }
  });
  const DriveApp = {
    getFolderById: fid => {
      const fo = folders.get(fid);
      if (!fo || fo.deleted) throw new Error('No item with the given ID could be found.');
      return folderApi(fo);
    },
    createFolder: name => { const fo = { id: `d${id++}`, name, trashed: false }; folders.set(fo.id, fo); return folderApi(fo); }
  };
  const PropertiesService = { getScriptProperties: () => ({ getProperty: k => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => { props.set(k, String(v)); } }) };
  const lock = { held: false };
  const LockService = { getScriptLock: () => ({ tryLock: () => (lock.held ? false : (lock.held = true)), releaseLock: () => { lock.held = false; } }) };
  const ContentService = {
    MimeType: { JSON: 'application/json' },
    createTextOutput: text => { const o = { text, mime: 'text/plain', setMimeType: m => { o.mime = m; return o; } }; return o; }
  };
  const ctx = vm.createContext({ DriveApp, PropertiesService, LockService, ContentService, JSON });
  vm.runInContext(code, ctx);
  return {
    doPost: contents => ctx.doPost({ postData: { contents, type: 'application/json', length: contents.length } }),
    doGet: () => ctx.doGet(),
    files, folders, props, lock,
    live: () => files.filter(f => !f.trashed && folders.get(f.parent) && !folders.get(f.parent).trashed)
  };
}

// fetch for https://script.google.com/macros/s/<id>/exec, backed by a script above.
// mode: 'ok' | 'throw' (doPost fails: Google answers with an HTML error page) |
// 'evil' (redirects somewhere else) | 'down' (network error).
export function webApp(script, { id = 'AKfycbTEST', state = { mode: 'ok' }, calls = [] } = {}) {
  const results = new Map();
  let n = 0;
  return async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = (init.method || 'GET').toUpperCase();
    calls.push({ url: url.href, method, redirect: init.redirect, body: init.body });
    if (state.mode === 'down') throw new TypeError('fetch failed');
    if (url.hostname === 'script.google.com' && url.pathname.endsWith(`/s/${id}/exec`) && method === 'POST') {
      if (state.mode === 'throw') {
        return new Response('<!DOCTYPE html><html><head><title>Error</title></head><body>TypeError: Cannot read properties of undefined (line 9, file "Code")</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
      }
      const out = script.doPost(String(init.body));
      const key = `k${n++}`;
      results.set(key, out);
      const host = state.mode === 'evil' ? 'evil.example' : 'script.googleusercontent.com';
      return new Response(null, { status: 302, headers: { location: `https://${host}/macros/echo?user_content_key=${key}&lib=x` } });
    }
    if (url.hostname === 'script.googleusercontent.com' && url.pathname === '/macros/echo' && method === 'GET') {
      const out = results.get(url.searchParams.get('user_content_key'));
      if (!out) return new Response('Not found', { status: 404 });
      return new Response(out.text, { status: 200, headers: { 'content-type': out.mime } });
    }
    return new Response('Page not found', { status: 404, headers: { 'content-type': 'text/html' } });
  };
}
