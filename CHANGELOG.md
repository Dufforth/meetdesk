# Changelog

All notable changes to MeetDesk. Versions follow [Semantic Versioning](https://semver.org/).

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

[2.3.0]: https://github.com/Dufforth/meetdesk/releases/tag/v2.3.0
[2.2.0]: https://github.com/Dufforth/meetdesk/commits/v2.3.0
