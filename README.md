# To-do

A calm, single-page to-do list for client work. Each task has a client, a deadline, a priority, optional notes, a "waiting on client" state and an "ongoing" one. The list files itself under Overdue, Today, Tomorrow, This week, Next week, Later, Ongoing and No deadline.

**Ongoing** (in an open task, next to Waiting on client) is for work that runs for a while, like something that goes on all December. Its deadline becomes the day it ends: until then it sits under Ongoing, marked "Until 31 Dec", is never overdue, and the header counts it ("2 ongoing"). On its last day it files under Today like any task, and under Overdue after that. An ongoing task with no deadline stays under Ongoing until you tick it. One that's also waiting on a client sits under Waiting on client instead.

**Backlog** (in an open task, after Ongoing) is for things you'll work on later but want written down. The task closes and folds away into the Backlog section below the list, above Done, which opens with a click and shows how many are in it. Backlog tasks don't count in the header, the tab's badge or the morning summary. Open one there and press Backlog again to bring it back (or give it today as its deadline). A backlog task with a deadline comes back to the list by itself on that day, marked "Back Thu" until then; one without stays until you bring it back. A task due today or overdue goes into the backlog without its deadline, since it would come straight back. Each move has Undo. (One that's also waiting on a client counts in the summary's "waiting on client" again from the first time the list is open on the day it comes back.)

Everything lives in one file, `index.html` (plus `sw.js`, a few lines that show notifications on the phone). No build step, no dependencies, no account.

**Updates arrive by themselves.** An open tab checks now and then whether a newer version has been pushed (a minute after opening, every half hour, and when you switch to or away from it). When there is one, it reloads at a moment nothing is lost: while you're in another tab, or after 10 minutes in view without typing or clicking (coming back to the tab counts, so it never reloads as you return). Never while a task is open, something is typed or picked in the add form, an Undo is showing, or the tab has changes it couldn't save; and never offline or while GitHub isn't answering, so the list can't turn into an error page. The client filter, scroll position and the add field's focus come back, and a note says it was updated. The phone view reloads straight away. The check compares the page's scripts and styles, so a change to the HTML alone (with no script or style change) waits for the next real update.

## Where your tasks are stored

In your browser's local storage for this site only, and nothing about your tasks is in this repository. Use **Back up** in the footer to download a JSON copy, and **Restore** to load one (for example, to move to another browser). With the daily Google Drive backup (below), a copy also goes to your own Google Drive every day by itself. After moving, open the connect link in the new browser: it takes over the phone summary, and the old browser's footer says it moved.

The one exception is the optional morning summary below (and the calendar import, which reads your calendar through the same Worker, and the phone view, which reads the Worker's copy back). Once it's connected, a copy of your open tasks that have a deadline (title, client, deadline, priority, whether it's ongoing or in the backlog, and a meeting's start time) is kept on your own Cloudflare Worker, plus a count of tasks waiting on a client and of ongoing tasks with no deadline. Notes, finished tasks and tasks without a deadline stay in the browser, unless you turn on the Google Drive backup (below): that passes the whole list through the Worker on its way to your Drive, without keeping it. The morning notification through ntfy passes through the public ntfy.sh server, which keeps it for about 12 hours; anyone who knows the channel name could read it, so treat that name like a password. The one sent straight to the phone's Home Screen app (see below) is encrypted for that phone; Apple's push service only carries it.

## Morning summary on your phone

Every morning at 08:00, wherever the computer is, your phone gets one notification. The title gives the counts ("3 due today · 2 overdue") after a 🔶 when anything is overdue, or a 🟡 when nothing is. Below it, one line per task with its client (meetings from your calendar start with their time, "• 15:30 Creative meeting · Lizard"): today's tasks first, then the overdue ones under "Overdue", each group in the list's own order (higher priority first), then how many tasks are waiting on a client or ongoing ("1 waiting on client · 2 ongoing"; an ongoing task is listed from its last day on, under Overdue after that, until you tick it). Long titles are shortened to fit one line, so the lock screen shows four tasks before you expand it. If nothing is due or overdue, it shows the next deadline and arrives silently. It arrives even when the computer is asleep. Tapping it opens the full list in the ntfy app.

How it works: the page sends the copy described above to a small Cloudflare Worker (`worker/`) a couple of seconds after each change, and once a day while it's open. A trigger on the Worker runs every 15 minutes, checks the time in the computer's time zone and, at 08:00, sends the summary through [ntfy](https://ntfy.sh) to a channel with a hard-to-guess name that the phone subscribes to. If a run fails it tries again every 15 minutes until 11:00 (three hours after the send hour), and it never sends twice in a day. If the page stops syncing for over a week (browser closed for good, site data cleared), the Worker sends one "Morning summary paused" notice and goes quiet until the list syncs again; if the footer no longer shows the phone summary, open the connect link again. Its copy deletes itself 30 days after the last sync.

- **Connect:** make the connect link (below), open it once in the browser where the list lives and press **Connect**. The link holds the Worker's address and key after the `#`, which browsers never send to the server. The footer then shows "Phone summary every morning at 08:00". The link stays in the browser's history, so delete it there afterwards and don't keep it in chats or notes.
- **Turn off:** **Turn off** in the footer deletes the Worker's copy and stops the notifications (Undo puts it back).
- **More than one browser:** the browser that opened the connect link last owns the summary. Others can't change or delete its copy; their footer says the summary moved, and Turn off there only removes it from that browser.
- **Phone:** install ntfy (iOS or Android) and subscribe to the channel name kept in `worker/.secrets.local`.

### Worker setup

Secrets live in `worker/.secrets.local` (`SYNC_KEY` and `NTFY_TOPIC`, any long random strings) and are never committed. With Node installed:

```bash
cd worker
npm install
npx wrangler login
npx wrangler kv namespace create TODO        # paste the id into wrangler.toml
npx wrangler deploy                          # prints the Worker address
npx wrangler secret put SYNC_KEY             # from .secrets.local
npx wrangler secret put NTFY_TOPIC           # from .secrets.local
npx wrangler secret put VIEW_KEY             # optional, for the phone view below
npx wrangler secret put VAPID_JWK            # optional, for notifications on the phone view
npm run link -- https://todo-morning.<your-subdomain>.workers.dev
```

The last command prints the connect link.

Change the hour with `SEND_HOUR` in `worker/wrangler.toml` and deploy again; the footer picks up the new hour within a day. Send a test notification any time after connecting:

```bash
curl -X POST https://<worker address>/test -H "authorization: Bearer <SYNC_KEY>"
```

Add `?dry=1` to check without sending (it answers with the title only). To delete the Worker's copy by hand: `npx wrangler kv key delete tasks --binding TODO --remote`.

`npm test` in `worker/` checks the summary text and timing, the calendar reading, the phone view, notifications and the Drive backup; `npm run dev` runs the Worker locally on port 8787 (secrets for that come from `worker/.dev.vars`, where `DEBUG_TEXT=1` makes `/test` return the full text).

## Work events from Google Calendar

Events from your Google Calendar can come in as tasks by themselves. Write a line starting with **work** in an event's description, followed by the client if there is one: "Work Lizard" or "work: Harbor Dental" gives a task for that client; a plain "work" gives one with no client. "Homework", "work-life" or "need to work on it" don't count.

- The task gets the event's name, its day as the deadline and Normal priority, and a **Meeting** tag with the start time in its row ("Meeting 15:30", or just "Meeting" for an all-day event). Its notes say "From your calendar, 10:00" (or "all day"), then the event's location and the rest of its description. Opening the task shows the start time beside the deadline; change it there (or in that first notes line), or empty it for all day.
- The list looks 30 days ahead. A repeating event comes in one occurrence at a time: the next one appears once the last one's day is over. Cancelled occurrences, and invitations you declined or haven't answered, are left out.
- Each event comes in once. Ticking or deleting its task never brings it back, and one you already typed in yourself (same name and day) isn't added again.
- The task remembers its event. Move the event to another time or day in your calendar and the task follows at the next check, and says so the next time you look at the list ("Your calendar moved “Standup” to Thu 3 Dec at 11:00"). A day or time you change on the task yourself stays until the calendar moves that day or time again. This also works for a repeating meeting moved with "All events" or "This and following events". A ticked task isn't moved, but catches up if you untick it, and so does one brought back by Restore or Undo. An event moved more than 30 days ahead is left until it comes back into view. Meetings that came in before this existed are matched up with their events at the first check; any whose day or time had changed since say "Updated … from your calendar".
- The list checks when the page opens and about once an hour after that, and says what it added (with Undo) the next time you look at it. The footer shows "Calendar import on", or "Calendar link not working" if Google stops accepting the link.
- It uses the same connection as the phone summary, so it needs the connect link, and Turn off stops it too. Imported tasks are ordinary tasks, so they're in the morning summary as well.

Setup: in Google Calendar on the web, open Settings, pick the calendar under "Settings for my calendars", and copy **Secret address in iCal format** from "Integrate calendar". Then, in `worker/`:

```bash
npx wrangler secret put CALENDAR_ICS
```

and paste the address. The Worker reads the calendar from there each time the list asks; nothing from it is stored on the Worker. The address gives read access to the whole calendar, so keep it out of chats and notes; **Reset** next to it in Google Calendar makes an old one useless (then store the new one the same way).

## Daily backup to Google Drive

Once a day the whole list, notes and finished tasks included, is saved to a folder called **To-do backups** in your own Google Drive, as `todo-backup-2026-12-01.json`: the same file **Back up** downloads, so **Restore** loads it. Changes later that day rewrite that day's file while the list is open, at most every couple of minutes. A change made in the last couple of minutes before you close the list goes into its next backup instead, which may be the next day's file. The newest 30 files are kept, and older ones go to the Drive bin. The footer then says "Backed up to Google Drive at 14:10" instead of when you last downloaded a backup, or "Google Drive backup not working" if it fails twice in a row.

- It happens while the list is open: when the page opens, at the first check of a new day, and after changes. A day the list isn't opened has no file, and nothing changed that day anyway.
- An empty list is never backed up, so a browser that lost its tasks can't overwrite the day's file with nothing.
- It uses the same connection as the phone summary, so it needs the connect link, and **Turn off** stops it too. Only the browser that owns the phone summary backs up; the phone view never does.
- Nothing of the list is sent until two things are true: the Worker says it has a backup set up (the page asks when it opens and every few hours, sending nothing else), and you've pressed **Back up to Google Drive daily** in the footer of that browser. Connecting to a different Worker asks again.
- How it gets there: the page sends the list to your Worker, which passes it straight on to a small Google Apps Script that runs in your Google account and writes the file. The Worker keeps nothing of it. The script only accepts the list with a key that it and the Worker share.
- To get your tasks back: download the day you want from the To-do backups folder in Google Drive and use **Restore** in the footer (Undo puts the list back as it was).

Setup, once. Use your personal Google account (not a work one):

1. In `worker/`, run `npx wrangler deploy` if the Worker was deployed before the Drive backup existed, then `npm run drive -- --put`. It makes `BACKUP_KEY` in `.secrets.local` (if there isn't one), stores it on the Worker, and copies the script (`drive/Code.gs` with the key filled in) to the clipboard.
2. Go to [script.google.com](https://script.google.com), make a **New project**, replace what's in the editor with the clipboard, and save it (name it "To-do backup").
3. **Deploy → New deployment**, type **Web app**, "Execute as" **Me**, "Who has access" **Anyone**, then **Deploy**. Google asks you to authorise it: choose your account, then **Advanced → Go to To-do backup (unsafe)** (it's "unverified" only because it's your own script), and **Allow**. It asks for access to your Drive so it can make the folder and write the files; it touches nothing else.
4. Copy the **Web app URL** (ending in `/exec`) and store it on the Worker:

```bash
npx wrangler secret put BACKUP_URL
```

5. Reload the list. **Back up to Google Drive daily** appears in the footer; press it, and the first backup goes straight away.

Opening the web app's address in a browser shows "To-do backup is running". If you change the script later, deploy it with **Manage deployments → Edit → New version** so the address stays the same. To stop the backups, delete the secret with `npx wrangler secret delete BACKUP_URL`: the page notices at the next backup and stops sending, and the files already in Drive stay. (Archiving the deployment alone would leave the footer saying "Google Drive backup not working".)

## Your list on your phone

Your phone can show the list too, read only. It's the same copy the morning summary uses: open tasks with a deadline, filed under Overdue, Today, Tomorrow and so on, with their client, priority and meeting times, plus how many tasks are waiting on a client; ongoing tasks with an end date sit under Ongoing, as on the Mac, and the header's "N ongoing" also counts the ones without one. Backlog tasks show up on the phone from the day they come back. Tasks without a deadline, tasks waiting on a client, and notes stay on your Mac, and so does every change: nothing can be added, ticked or edited on the phone.

- It's as fresh as your Mac's last sync, which happens a couple of seconds after each change while the list is open there. The bar at the top says when that was ("Read only · synced 07:15"). The phone checks when you open it, when you come back to it, every five minutes while it's open, and when you tap **Refresh** (which says "Up to date" when nothing has changed since that time). Offline, it keeps showing the last copy it got.
- It needs the phone summary to be on, since it reads that copy. After **Turn off** on the Mac the phone says "Nothing synced from your Mac" and drops what it had.
- A browser that has a list of its own (your Mac) ignores phone links, and the phone view ignores connect links, so the two can't get mixed up. If a phone link was opened in the wrong browser, **Remove from this browser** at the bottom of the page turns it back into a normal, empty list (and stops any notifications turned on there).

### Notifications on the phone

Opened from its Home Screen icon, the phone view can get the morning summary itself, as a notification from To-do: tap **Turn on** at the bottom of the list and allow notifications. A first one, "Notifications on", arrives straight away. From then on the Worker sends the same summary there each morning, as well as through ntfy, and tapping it opens the list. It's encrypted for that phone; Apple's push service only passes it on. Days with nothing due or overdue arrive without a sound. **Turn off** in the same place stops it (so does deleting the icon). On an iPhone this only works in the Home Screen app, not in a Safari tab.

Each channel is sent on its own: if one fails, the Worker retries only that one, every 15 minutes for three hours. To stop the ntfy one once the phone app has proved itself, delete its secret (`npx wrangler secret delete NTFY_TOPIC`); `POST /test` then reaches the phone app alone.

Setup: add `VIEW_KEY` to `worker/.secrets.local` (another long random string, different from `SYNC_KEY`), then in `worker/`:

```bash
npx wrangler deploy                          # if the Worker was deployed before notifications existed
npx wrangler secret put VIEW_KEY
npm run vapid >> .secrets.local              # once: the key the Worker signs notifications with
npx wrangler secret put VAPID_JWK            # paste the value after VAPID_JWK=
npm run phone -- https://todo-morning.<your-subdomain>.workers.dev --send
```

`VAPID_SUBJECT` in `wrangler.toml` is the address Apple's push service sees as the sender. Without `VAPID_JWK` the phone view simply doesn't offer notifications. A new `VAPID_JWK` means turning notifications on again on the phone.

The last command sends a notification to your phone through ntfy. Tap it to open the list in Safari, then tap Share and **Add to Home Screen**: the icon opens it like an app, named To-do. Without `--send` the command prints the link instead.

The link holds `VIEW_KEY`, which can read the copy and turn notifications on or off for a phone, but never change the list, and stays in the address bar so the Home Screen icon keeps it (an iPhone gives Home Screen apps their own storage, separate from Safari). The notification stays on ntfy.sh for about 12 hours. To cut a phone off, store a new `VIEW_KEY` the same way: the old link stops working, the Worker stops sending that phone notifications, and the phone wipes its copy the next time it opens online. Then send a new link, add it to the Home Screen again and delete the old icon.

## Clocks

The header shows the time in Malta and North Carolina. Hover a clock for the date there and how far ahead or behind you it is.

## Light and dark

It follows your Mac's appearance. The sun/moon button at the top right switches modes and remembers your choice; switch back to your Mac's own mode and it follows the Mac again.

## Shortcuts

- `N` or `/` add a task
- `Enter` save it
- `↑` `↓` move between tasks
- `Esc` close an open task
- `Cmd Z` undo a delete while the toast is showing

## Run locally

```bash
python3 -m http.server 4380
```

Then open http://localhost:4380.
