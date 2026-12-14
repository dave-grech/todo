# Design

## Overview

A quiet single column on soft warm-gray paper. One raised surface (the composer) at the top, a list that files itself by deadline below, and one raised card when a task is open. Native Mac type, one yellow accent, color only where something is late or high priority. Follows the Mac's light/dark setting until a mode is picked with the header toggle; toggling back to the Mac's own mode returns to following it.

## Colors

Restrained. Neutrals carry a faint warm tint (hue 90, chroma 0.003 to 0.014). One accent, golden yellow, used as a fill for the primary button, just-ticked boxes and selected chips, always with dark text on top. Yellow is never used for text: anything that reads (selected chip labels, links, the filter bar) uses deep amber `--accent-ink`, and focus rings use `--focus`. Coral is reserved for overdue dates and High priority. "Waiting on client" stays neutral.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--bg` | `oklch(0.972 0.006 90)` | `oklch(0.195 0.008 90)` | Page |
| `--surface` | `oklch(0.993 0.003 90)` | `oklch(0.245 0.01 90)` | Composer, open card |
| `--ink` | `oklch(0.25 0.014 90)` | `oklch(0.93 0.008 90)` | Primary text |
| `--ink-2` | `oklch(0.5 0.014 90)` | `oklch(0.72 0.012 90)` | Secondary text, placeholders (5.5:1) |
| `--line` | `oklch(0.905 0.008 90)` | `oklch(0.3 0.01 90)` | Hairlines, Done checkbox fill (checkmark in `--ink-2`, 4.5:1) |
| `--line-strong` | `oklch(0.63 0.012 90)` | `oklch(0.54 0.012 90)` | Checkbox ring (3.2:1) |
| `--accent` | `oklch(0.84 0.155 90)` | `oklch(0.86 0.15 93)` | Primary button, just-ticked box (#f2c53a) |
| `--on-accent` | `oklch(0.25 0.03 85)` | `oklch(0.22 0.03 85)` | Text and checkmark on yellow (9.8:1) |
| `--accent-strong` | `oklch(0.64 0.13 78)` | same as accent | Plus icon, checkbox hover and just-ticked ring |
| `--accent-ink` | `oklch(0.47 0.09 78)` | `oklch(0.9 0.09 93)` | Amber text on paper or soft yellow (6.0:1+); a pale gold in dark mode |
| `--accent-soft` | `oklch(0.95 0.06 95)` | `oklch(0.32 0.05 92)` | Selected chip, filter bar, new-task flash, Today's count |
| `--focus` | `oklch(0.6 0.12 76)` | `oklch(0.86 0.15 93)` | Focus rings (3.7:1) |
| `--late` | `oklch(0.52 0.165 32)` | `oklch(0.75 0.13 32)` | Overdue, High priority |

Favicon: `#f2c53a` tile with a dark mark and the due-today count; `#b43722` tile with a light mark when anything is overdue.

## Typography

System font stack (SF Pro on Mac). One family, weights 400 / 500 / 550 / 600.

| Role | Size | Weight |
| --- | --- | --- |
| Date heading | 1.75rem, -0.02em (1.5rem on phones) | 600 weekday, 500 date in secondary text |
| Empty-state heading | 1.25rem | 600 |
| Task title, composer | 1rem / 1.0625rem | 400 (550 when open) |
| Clock times | 1rem | 500 |
| Meta, chips, buttons, group heads | 0.875rem | 400 to 600 |
| Footer | 0.8125rem | 400 |

Dates and counts use tabular numerals.

## Elevation

Light: `--shadow-sm` on the composer at rest, `--shadow-md` when it is open and on the open task card. Dark: no resting drop shadow; surfaces step up in lightness and carry a faint 1px top highlight (`inset 0 1px 0`, 5 to 6% white), which is how a dark surface reads as raised.

## Components

- **Composer:** 16px radius surface. Title line with a plus icon and an `N` key hint; a second line (client, deadline chips, priority segmented control) slides open on focus.
- **Header:** the date heading in two tones, the weekday in ink and the date after it in secondary text. The clock times sit on the summary line's baseline; with no tasks the empty summary still keeps a blank line, so neither the clocks nor the date move. The summary's parts never break inside, so a narrow line wraps between them.
- **Group heads:** ink, 0.875rem/600, on a 1px `--line` hairline that runs from the checkbox column to the meta's right edge (rows themselves have no dividers). The count follows in secondary text; Overdue's head and count are coral; Today's count is a small `--accent-soft` tile with `--accent-ink` text, an echo of the yellow Today chip. 2rem between groups, 2.5rem before the first folded section (Backlog, or Done when there's no Backlog), 1rem between Backlog and Done.
- **Task row:** no card, no divider. 20px circular checkbox, title, right-aligned meta (client link, date, priority bars). Hover tints the row. Hovering the checkbox tints it faintly yellow; ticking it plays the yellow fill with a soft fading ring and draws the checkmark (keyframes, because the row is rebuilt already checked). Under Done the box settles to neutral (`--line` fill, secondary checkmark): yellow means just done.
- **Open task:** the row becomes a raised card in place, on the composer's edges, with the checkbox where it was: editable title, notes as plain text on the title's edge (a hairline on hover, the focus underline when editing, like the title; links inside become chips), the same controls as the composer (a meeting adds its start time after the deadline chips: a 32px field like the client field, clock icon, native time input, empty for all day), then Waiting on client / Ongoing / Delete / Close. Ongoing is a toggle like Waiting on client (same pressed style, a span icon, `aria-pressed`).
- **Backlog:** a folded section after the groups and above Done, built like Done: a "Backlog 6 ›" toggle, its label on the group heads' line and the chevron after the count (`aria-expanded`, open state remembered in prefs), its rows in priority order. A dated backlog row's meta reads "Back Thu" (weekday within the week, "Back tomorrow", else the date) in secondary text, never coral. The card's Backlog button (archive-box icon) sits after Ongoing with the same pressed style; pressing it closes the card, folds the task away, moves focus to the next row and shows "Moved “X” to the backlog" with Undo. Pressing it on a backlog task's card brings the task back into its group, focused and flashed. The phone view leaves the backlog out.
- **Ongoing group:** after Later and before No deadline, soonest end first. Its rows' meta reads "Until 31 Dec" (weekday within the week, "Until tomorrow"), neutral, never coral; the header adds "2 ongoing" after "waiting on client".
- **Meeting tag:** tasks from the calendar lead their meta with a soft tag, "Meeting" in secondary text and the start time in primary text (0.75rem/500, 6px radius, no border, a 6.5% ink fill that stays visible on a hovered row), or "Meeting" alone for all-day events. Neutral like the rest of the meta; hidden on done tasks.
- **Priority bars:** three rising bars, filled count = level, coral at High. Only High shows at rest; Low and Medium appear when the row is hovered or has keyboard focus (like the row's focus ring). Their slot is kept, so clients and dates line up with High rows. They stay hidden on touch phones and in the phone view, and a narrow row whose meta would hold only those hidden bars drops the meta line. Always paired with a text label for screen readers and a tooltip.
- **Chips:** 32px tall, 8px side padding, no border at rest, accent-soft when pressed.
- **Fields:** the client and time fields share the priority track's recessed look: `--sunken` fill, no border at rest, `--line-strong` border on hover, the `--focus` border and accent-soft ring on focus. The client field is 7.5rem wide (full width on phones; a long name ends in "…"), so a card's controls usually fit on one line; a meeting's time field, or a longer date label (a weekday date or one with a year), wraps priority to a second line.
- **Clocks:** Malta (Europe/Malta) and North Carolina (America/New_York) at the top right of the header: city in 0.8125rem secondary text above the time in 1rem/500 tabular numerals. A short weekday appears beside a time only when that place is on a different day from the computer. Hover shows the full date and the gap from local time. Updates on the minute and on tab focus. On phones the clocks drop below the date.
- **Theme toggle:** 36px icon button at the top right of the header, moon in light mode, sun in dark. Theme is set before first paint from `todo.prefs.v1` (no flash), and switches with a View Transitions crossfade.
- **Update note:** after the page reloads itself for a new version, a plain toast "To-do updated to the latest version" (no action) shows once the tab is in view and no other toast is up.
- **Toast:** dark pill at the bottom center with one action (Undo, Show all, Connect, Remove). Cmd+Z only ever triggers Undo, and never the Undo of a calendar import. A calendar import's toast waits until no other toast is showing and the tab is in view; so does the one saying the calendar moved a meeting ("Your calendar moved “Standup” to Thu 3 Dec at 11:00", "… to 11:00", "… made “Standup” all day", "Your calendar moved 2 meetings"; "Updated “Standup” to 11:00 from your calendar" when catching up a meeting imported before tasks kept their event), which has no action.
- **Footer:** two quiet lines at the left (storage and backup, with a "Back up to Google Drive daily" text button after Restore when the Worker has a Drive backup this browser hasn't turned on; once on, "Backed up to Google Drive at 14:10" (then "yesterday", "3 days ago") or "Google Drive backup not working" replaces the last-download note; phone summary status ("Phone summary every morning at 08:00", or "Phone summary on · Turn on notifications on your phone" while no phone has them on), plus "Calendar import on" or "Calendar link not working" when there's a calendar, with Turn off, shown only once connected), keyboard shortcuts at the right. Secondary text, underlined text buttons.
- **Phone view:** the same page on a phone opened from a phone link, read only. The composer, backup links and shortcuts are gone; where the composer sits, a sunken strip (`--sunken`, 12px radius) says "Read only · synced 07:15" in secondary text with a 40px-tall Refresh text button at the right ("Checking…" while it fetches, then "Up to date" for 2.5s when a tap finds nothing new), and turns coral and medium weight when the link is rejected or nothing is synced. Rows lose their checkbox and keep title, then meta below it (meeting tag, client as plain text, date, priority bars for High only); nothing opens or filters. One footer line says what stays on the Mac, with a Remove from this browser text button (hidden in the Home Screen app). Below it, in the Home Screen app, a notifications line: "Get the morning summary here as a notification." with a 40px sunken Turn on button, then "Notifications on: the morning summary arrives here." with a Turn off text button; when blocked, where to allow them in Settings. In a Safari tab it only says to open the page from the Home Screen. On the Home Screen it's named To-do; its icon is the favicon's check in yellow on a warm near-black tile (`#1d1b16`), so iOS's dark icons leave it alone (a yellow tile turned grey there and hid the check). The browser tab keeps the yellow favicon.
- **Phone summary:** one plain-text notification to the phone's Home Screen app, laid out for the iPhone lock screen (bold title, about four body lines of 37 characters). Title is the counts in the app's own words, after the favicon's two states as an emoji: 🔶 when anything is overdue, 🟡 otherwise. One line per task, "• Title · Client" with no-break spaces around the dot (today's meetings start with their time, "• 15:30 Title · Client", and go in time order within a priority; on those lines a long client is cut to 10 characters so the title keeps room); titles are shortened with "…" to fit one line; the client is never dropped (one over 16 characters is cut to 15 and "…"), and is left out when the title already names it. Today's tasks first with no header, then "Overdue" (only when both show). Priority, dates and lateness are never printed. Days with nothing due or overdue show the next deadline and arrive silently.

## Motion

140 to 360ms, `cubic-bezier(0.25, 1, 0.5, 1)`. Rows slide to their new place when the list reorders (FLIP via the Web Animations API). Ticking a box fills it with a fading ring and draws the checkmark in. A new task flashes accent-soft once. Everything collapses to instant under reduced motion.

## Do's and Don'ts

- Do keep color for lateness and High priority only.
- Do edit in place; never open a modal.
- Don't add views (the phone's read-only copy is the one exception), tags, projects or settings.
- Don't use side-stripe borders, gradient text, or em dashes in copy.
