# To-do

A calm, single-page to-do list for client work. Each task has a client, a deadline, a priority, optional notes and a "waiting on client" state. The list files itself under Overdue, Today, Tomorrow, This week, Next week, Later and No deadline.

Everything lives in one file, `index.html`. No build step, no dependencies, no account.

## Where your tasks are stored

In your browser's local storage for this site only. Nothing is sent anywhere, and nothing about your tasks is in this repository. Use **Back up** in the footer to download a JSON copy, and **Restore** to load one (for example, to move to another browser).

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
