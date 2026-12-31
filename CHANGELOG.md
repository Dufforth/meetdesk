# Changelog

All notable changes to MeetDesk. Versions follow [Semantic Versioning](https://semver.org/).

## [2.8.0] - 2026-12-30

### Changed
- **One floating bar per call.** With several calls open, each has its own bar with its own name, microphone button and speaker, instead of one shared bar showing "+1". Clicking a bar opens that call. Each bar can be dragged separately and its place is remembered.

## [2.7.0] - 2026-12-30

### Removed
- **Meetings without Krisp** (added in 2.6.0): the tab menu option, the NO KRISP buttons and labels, and its settings page. Every meeting now uses the microphone and speakers selected in the meeting itself.

### Changed
- **Less memory.** The captions and speakers windows are only loaded while they are used, instead of sitting hidden from startup (about 25 to 55 MB less).

### Fixed
- Closing the captions window with Alt+F4 now turns captions off; before, it could not be opened again until a restart.
- Moving the captions window no longer makes it a little bigger each time on scaled displays.

## [2.6.0] - 2026-12-23

### Added
- **Meetings without Krisp.** Right-click a meeting tab and choose "Never use Krisp in this meeting" (or click NO KRISP next to a saved meeting). That meeting always uses your real microphone and speakers instead of Krisp's virtual ones, so Krisp has no audio to record. It is remembered for every future session of the same link; other meetings are unchanged. Works for Meet, Zoom and Teams links.
- Settings > Meetings without Krisp: choose which microphone and speaker those meetings use.

## [2.5.3] - 2026-12-08

### Fixed
- **Sharing your screen no longer slows the PC down.** The "Choose what to share" window used to capture a live preview of every open window before it appeared (about 3.5 seconds of heavy CPU and GPU work with a dozen windows open). It now opens at once with names and app icons, shows the screen previews within about a second, and loads window previews only when you open the Window tab.

## [2.5.2] - 2026-12-08

### Changed
- **Idle timer pill.** The small idle view is now a pill in the same style and size as the floating status bar (fits on the taskbar): a countdown ring in the timer colour around the CloudApper squares, and the minutes left.
- Clicking the idle timer no longer hides it: it switches between the pill and the full countdown card, so it stays on screen. The card still pops up by itself in the last minute.
- With the timer shown in the floating status bar, the countdown card now also pops up in the last minute and after the limit.

### Fixed
- Teams: mic state is read more robustly (`data-state` values such as muted/unmuted, and the Unmute/Mute button labels), so a muted Teams call no longer shows as live. Each change is logged to `mic-debug.json` in the app data folder to tune it on real calls.

## [2.5.1] - 2026-12-08

### Changed
- **Idle timer is smaller.** While more than a minute is left it shows only a small coloured circle with the minutes left (like the mic status). The big CloudApper card appears only in the last minute and after the limit. Both grow and shrink from the same right edge.

### Fixed
- Windows no longer asks "Get an app to open this 'about' link" when a meeting page (for example while popping out a shared screen) opens a blank window. Only web and mail links are handed to the default browser.

## [2.5.0] - 2026-12-08

### Added
- **Idle timer.** Counts how long your PC has had no keyboard or mouse input, in any app, so you notice before a time tracker marks you idle. It counts down from a limit you choose (5 minutes by default), then keeps counting your idle time instead of starting over. Colours: green while more than 3 minutes are left, yellow for 3 to 1 minutes, red in the last minute and after.
  - Shows in its own floating card in the CloudApper style (cloud loader), which you can drag anywhere and click to hide until you are back, or inside the floating status bar.
  - A lone input event from another app or a driver no longer restarts the timer; it only resets when you really use the keyboard or mouse.
  - Settings → Idle timer: on/off, limit (1 to 30 minutes), where to show it, when to show it (after 10 seconds idle, only in the last minute, or always).

## [2.4.2] - 2026-12-07

### Fixed
- Opening a Teams (or Zoom or Meet) meeting from the Calendar tab could open it in a separate window that couldn't be moved back into MeetDesk. Meeting links from the calendar, including Google-wrapped links, Outlook safe links and the Teams launcher page, now open as a new tab, and the calendar stays where it was.
- Other links that pages open in a new window now open as tabs. Only sign-in pop-ups still get their own window, and if one ends on a meeting page, the meeting moves into a tab.
## [2.4.1] - 2026-12-07

### Changed
- While a shared screen is popped out, the meeting no longer shows it: it used to be drawn large over the meeting, behind Meet's side panels. A note shows where it was instead. Meet still sends it in full quality.
- The pop-out bar says "loading full quality…" for the few seconds Meet takes to switch to the sharper stream.
## [2.4.0] - 2026-12-07

### Added
- **Full-quality pop-out.** Google Meet sends a shared screen at about the size it draws it, so the pop-out used to look blurry when the presentation was small in the meeting. While the pop-out is open, MeetDesk now draws the presentation large in the meeting tab so Meet sends it at full resolution (up to 1920×1080). The pop-out bar shows the resolution being received. Settings → Captions & screen share → "Pop out the shared screen in full quality".
- **Status bar size** setting (Small, Compact, Normal, Large). The default is Compact, a little smaller than before.

### Changed
- The pop-out only opens when you ask for it (Pop out button or Ctrl+Shift+P); it no longer opens by itself when someone presents.
- New Home tab: bigger "New meeting" and "Join a meeting" areas, a clock, a cleaner "My meetings" list with search, and a shortcuts panel.
- The tray icon uses the Google Meet icon during calls too, with a red dot when your mic is live and a grey dot when muted. The taskbar uses the Meet icon as well. Builds made with `npm run update` also put the Meet icon on `MeetDesk.exe` itself (it is generated locally and never committed); the published installer keeps the generic icon.

### Fixed
- Running MeetDesk from source or in a test could change the Desktop and Start-menu shortcut icons. Only the installed copy updates them now.
## [2.3.0] - 2026-12-07

### Added
- **Pop-out shared screen.** When someone shares their screen in Google Meet, it can open in its own window. You can move that window to any monitor, resize or maximise it, make it full screen (double-click or F11), keep it on top, or switch between fit and fill. It opens by itself when a presentation is detected (Settings → Captions & screen share), or by hand with the **Pop out** button or Ctrl+Shift+P. MeetDesk remembers the window's size and position.
- **Who is talking in the floating status bar.** The status bar shows the profile picture and name of whoever is speaking, with "+N" when several people talk at once (Google Meet).
- `scripts/update.ps1` (`npm run update`): builds MeetDesk from source and installs it over the current installation.
- `scripts/release.ps1`: builds the installer and the portable exe and publishes them as a GitHub release.

### Changed
- The in-page "Focus view" overlay is replaced by the pop-out window.
- The separate "Speaking" widget is now off by default (Settings → Meeting indicators → Separate "Speaking" widget), because the status bar already shows the speaker.

### Fixed
- Floating widgets (status bar, captions, speakers) sometimes went back to their default spot after a restart. Their position is now only saved when you drag or resize them, it is written to disk before MeetDesk quits, and a spot on the edge between two monitors is kept.

## [2.2.0] - 2026-12

First tracked version.

- Google Meet, Zoom and Teams web meetings in tabs, sharing one signed-in session.
- Mic state per meeting, global mute hotkey (Ctrl+Shift+M), taskbar colours, thumbnail mute buttons and jump list.
- Floating status bar with a "you're muted" alert when you talk while muted.
- Floating captions window for Google Meet.
- Home page with quick join and saved meetings.
- Settings window, tray icon, and self-install to `%LOCALAPPDATA%\Programs\MeetDesk`.

[2.5.3]: https://github.com/Dufforth/meetdesk/releases/tag/v2.5.3
[2.5.2]: https://github.com/Dufforth/meetdesk/releases/tag/v2.5.2
[2.5.1]: https://github.com/Dufforth/meetdesk/releases/tag/v2.5.1
[2.5.0]: https://github.com/Dufforth/meetdesk/releases/tag/v2.5.0
[2.4.2]: https://github.com/Dufforth/meetdesk/releases/tag/v2.4.2
[2.4.1]: https://github.com/Dufforth/meetdesk/releases/tag/v2.4.1
[2.4.0]: https://github.com/Dufforth/meetdesk/releases/tag/v2.4.0
[2.3.0]: https://github.com/Dufforth/meetdesk/releases/tag/v2.3.0
[2.2.0]: https://github.com/Dufforth/meetdesk/commits/v2.3.0
