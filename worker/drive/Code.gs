// Daily backups of the to-do list, kept in a folder in your own Google Drive.
//
// The to-do Worker posts the whole list here (see "Daily backup to Google Drive" in
// the README). Each day gets one file, todo-backup-YYYY-MM-DD.json, rewritten as the
// list changes that day. It's the same file the list's Back up button downloads, so
// Restore reads it. Only the newest KEEP files stay; older ones go to the Drive bin,
// where Drive keeps them for 30 days.
//
// `npm run drive` in worker/ fills in KEY and copies the result to the clipboard.
// Deploy it as a web app that runs as you and that anyone can reach: the key is
// what keeps others out.

const KEY = '__BACKUP_KEY__';
const FOLDER_NAME = 'To-do backups';
const KEEP = 30;
const FILE = /^todo-backup-\d{4}-\d{2}-\d{2}\.json$/;

function doPost(e) {
  let body = null;
  try { body = JSON.parse(e.postData.contents); } catch (err) { body = null; }
  if (!body || typeof body.key !== 'string' || KEY.length < 16 || body.key !== KEY) return reply({ ok: false, error: 'key' });
  if (typeof body.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.day) || !body.data || !Array.isArray(body.data.tasks)) {
    return reply({ ok: false, error: 'bad payload' });
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return reply({ ok: false, error: 'busy' });
  try {
    const folder = backupFolder();
    const name = 'todo-backup-' + body.day + '.json';
    const content = JSON.stringify(body.data, null, 2);
    const same = live(folder.getFilesByName(name));
    if (same.length) {
      same[0].setContent(content);
      same.slice(1).forEach(f => f.setTrashed(true));
    } else {
      folder.createFile(name, content, 'application/json');
    }
    return reply({ ok: true, name: name, tasks: body.data.tasks.length, binned: tidy(folder) });
  } finally {
    lock.releaseLock();
  }
}

// Opening the web app's address in a browser shows that it's running.
function doGet() {
  return ContentService.createTextOutput('To-do backup is running. Backups go to the "' + FOLDER_NAME + '" folder in your Google Drive.');
}

// The folder is remembered by id, so it can be moved or renamed in Drive. If it's
// deleted, a new one is made.
function backupFolder() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('folderId');
  if (id) {
    try {
      const found = DriveApp.getFolderById(id);
      if (!found.isTrashed()) return found;
    } catch (err) { /* gone */ }
  }
  const folder = DriveApp.createFolder(FOLDER_NAME);
  props.setProperty('folderId', folder.getId());
  return folder;
}

// Keeps the newest KEEP daily files. Anything else in the folder is left alone.
function tidy(folder) {
  const files = live(folder.getFiles()).filter(f => FILE.test(f.getName()));
  files.sort((a, b) => (a.getName() < b.getName() ? 1 : a.getName() > b.getName() ? -1 : 0));
  const old = files.slice(KEEP);
  old.forEach(f => f.setTrashed(true));
  return old.length;
}

// DriveApp's lists include files in the bin, so leave those out.
function live(iterator) {
  const out = [];
  while (iterator.hasNext()) {
    const f = iterator.next();
    if (!f.isTrashed()) out.push(f);
  }
  return out;
}

function reply(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
