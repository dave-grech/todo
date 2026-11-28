# To-do

A calm, single-page to-do list for client work. Each task has a client, a deadline, a priority, optional notes and a "waiting on client" state. The list files itself under Overdue, Today, Tomorrow, This week, Next week, Later and No deadline.

Everything lives in one file, `index.html`. No build step, no dependencies, no account.

## Where your tasks are stored

In your browser's local storage for this site only, and nothing about your tasks is in this repository. Use **Back up** in the footer to download a JSON copy, and **Restore** to load one (for example, to move to another browser). After moving, open the connect link in the new browser: it takes over the phone summary, and the old browser's footer says it moved.

The one exception is the optional morning summary below (and the calendar import, which reads your calendar through the same Worker). Once it's connected, a copy of your open tasks that have a deadline (title, client, deadline, priority) is kept on your own Cloudflare Worker, plus a count of tasks waiting on a client. Notes, finished tasks and tasks without a deadline stay in the browser. The morning notification itself passes through the public ntfy.sh server, which keeps it for about 12 hours; anyone who knows the channel name could read it, so treat that name like a password.

## Morning summary on your phone

Every morning at 08:00, wherever the computer is, your phone gets one notification. The title gives the counts ("3 due today · 2 overdue") after a 🔶 when anything is overdue, or a 🟡 when nothing is. Below it, one line per task with its client (meetings from your calendar start with their time, "• 15:30 Creative meeting · Lizard"): today's tasks first, then the overdue ones under "Overdue", each group in the list's own order (higher priority first), then how many tasks are waiting on a client. Long titles are shortened to fit one line, so the lock screen shows four tasks before you expand it. If nothing is due or overdue, it shows the next deadline and arrives silently. It arrives even when the computer is asleep. Tapping it opens the full list in the ntfy app.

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
npm run link -- https://todo-morning.<your-subdomain>.workers.dev
```

The last command prints the connect link.

Change the hour with `SEND_HOUR` in `worker/wrangler.toml` and deploy again; the footer picks up the new hour within a day. Send a test notification any time after connecting:

```bash
curl -X POST https://<worker address>/test -H "authorization: Bearer <SYNC_KEY>"
```

Add `?dry=1` to check without sending (it answers with the title only). To delete the Worker's copy by hand: `npx wrangler kv key delete tasks --binding TODO --remote`.

`npm test` in `worker/` checks the summary text and timing and the calendar reading; `npm run dev` runs the Worker locally on port 8787 (secrets for that come from `worker/.dev.vars`, where `DEBUG_TEXT=1` makes `/test` return the full text).

## Work events from Google Calendar

Events from your Google Calendar can come in as tasks by themselves. Write a line starting with **work** in an event's description, followed by the client if there is one: "Work Lizard" or "work: Harbor Dental" gives a task for that client; a plain "work" gives one with no client. "Homework", "work-life" or "need to work on it" don't count.

- The task gets the event's name, its day as the deadline and Normal priority, and a **Meeting** tag with the start time in its row ("Meeting 15:30", or just "Meeting" for an all-day event). Its notes say "From your calendar, 10:00" (or "all day"), then the event's location and the rest of its description.
- The list looks 30 days ahead. A repeating event comes in one occurrence at a time: the next one appears once the last one's day is over. Cancelled occurrences, and invitations you declined or haven't answered, are left out.
- Each event comes in once. Ticking or deleting its task never brings it back, and one you already typed in yourself (same name and day) isn't added again. If you move an event after it came in, the task keeps its old date.
- The list checks when the page opens and about once an hour after that, and says what it added (with Undo) the next time you look at it. The footer shows "Calendar import on", or "Calendar link not working" if Google stops accepting the link.
- It uses the same connection as the phone summary, so it needs the connect link, and Turn off stops it too. Imported tasks are ordinary tasks, so they're in the morning summary as well.

Setup: in Google Calendar on the web, open Settings, pick the calendar under "Settings for my calendars", and copy **Secret address in iCal format** from "Integrate calendar". Then, in `worker/`:

```bash
npx wrangler secret put CALENDAR_ICS
```

and paste the address. The Worker reads the calendar from there each time the list asks; nothing from it is stored on the Worker. The address gives read access to the whole calendar, so keep it out of chats and notes; **Reset** next to it in Google Calendar makes an old one useless (then store the new one the same way).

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
