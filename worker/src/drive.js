// Daily backup to Google Drive.
//
// The page sends its whole list (notes and finished tasks too) to PUT /backup, and
// this passes it straight on to a Google Apps Script web app in the owner's own
// Google account (drive/Code.gs), which writes that day's file into a Drive folder.
// Nothing of it is stored here.
//
// Secrets: BACKUP_URL (the web app's address, https://script.google.com/macros/s/.../exec)
// and BACKUP_KEY (the key filled into the script by `npm run drive`).

// The web app's address, or '' when backups aren't set up. Only an Apps Script
// address counts, so a mistyped secret can't send the list anywhere else.
export function backupTarget(env) {
  if (typeof env.BACKUP_KEY !== 'string' || !/^[A-Za-z0-9_-]{16,200}$/.test(env.BACKUP_KEY)) return '';
  try {
    const u = new URL(String(env.BACKUP_URL || '').trim());
    const ok = u.protocol === 'https:' && u.hostname === 'script.google.com' && !u.search && !u.hash &&
      /^\/(macros|a\/macros\/[^/]+)\/s\/[A-Za-z0-9_-]+\/exec$/.test(u.pathname);
    return ok ? u.href : '';
  } catch (e) { return ''; }
}

// Apps Script answers a POST with a redirect to its result on googleusercontent.com,
// fetched with GET. Its errors come back as HTML pages, often with status 200, so
// only a JSON answer with ok: true counts.
export async function saveToDrive(url, key, day, data) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, day, data }), redirect: 'manual' });
    for (let hops = 0; res.status >= 300 && res.status < 400; hops++) {
      const next = new URL(res.headers.get('location') || '', url);
      if (hops >= 3 || next.protocol !== 'https:' || !/^script\.google(usercontent)?\.com$/.test(next.hostname)) {
        return { ok: false, error: 'unexpected redirect from Apps Script' };
      }
      res = await fetch(next.href, { redirect: 'manual' });
    }
  } catch (e) {
    return { ok: false, error: 'Apps Script unreachable' };
  }
  let out = null;
  try { out = JSON.parse(await res.text()); } catch (e) { out = null; }
  if (res.ok && out && out.ok === true) {
    return { ok: true, name: typeof out.name === 'string' ? out.name.slice(0, 100) : '', tasks: Number.isInteger(out.tasks) ? out.tasks : null };
  }
  if (out && typeof out.error === 'string') return { ok: false, error: `Apps Script: ${out.error.slice(0, 100)}` };
  return { ok: false, error: res.ok ? 'Apps Script failed (check its executions)' : `Apps Script answered ${res.status}` };
}
