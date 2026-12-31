# MeetDesk

A Windows desktop app for Google Meet, with Zoom and Teams web meetings as a bonus. It keeps your meetings in tabs and always shows whether your mic is on.

## Download and install

Get the latest version from the [Releases page](https://github.com/Dufforth/meetdesk/releases/latest):

- **`MeetDesk-Setup-x.y.z.exe`**: installer (recommended). It installs for your Windows user only, so no admin rights are needed, and adds Desktop and Start-menu shortcuts.
- **`MeetDesk-Portable-x.y.z.exe`**: runs without installing.

The app isn't code-signed, so Windows SmartScreen may say "Windows protected your PC" the first time. To run it anyway, click **More info → Run anyway**.

To update, download and run the newer installer. Your settings and sign-ins are kept.

## Features

- **Meetings in tabs.** Google Meet, Zoom and Teams web meetings share one session, so you sign in once.
- **Always know if your mic is live.**
  - A floating status bar for each call stays on top of every window.
  - The taskbar button turns red while your mic is on.
  - You get a "you're muted" alert when you talk while muted.
  - A global mute hotkey (Ctrl+Shift+M) works from any app.
- **Who is talking.** The status bar shows the speaker's picture and name (Google Meet).
- **Pop-out shared screen.** With the Pop out button or Ctrl+Shift+P, a shared screen opens in its own window, in full quality, that you can put on any monitor, resize, make full screen or keep on top (Google Meet).
- **Idle timer.** Counts how long you have been away from the keyboard and mouse, in green, yellow and red as the limit gets close, and keeps counting after it. Shown in its own floating card or in the status bar.
- **Floating captions** in a resizable window (Google Meet).
- **Saved meetings**, tray icon, per-tab audio mute and settings (Ctrl+,).

## Build from source

Requirements: Windows 10/11, Node.js 20 or newer.

```powershell
npm install
node node_modules\electron\install.js   # only needed if npm skipped Electron's install script
npm start                               # run from source
npm run update                          # build and install over %LOCALAPPDATA%\Programs\MeetDesk
npm run dist:win                        # build the installer and portable exe into dist\
```

`CLAUDE.md` has the developer notes: architecture, the Google Meet page structure the features depend on, and how to run the mock test.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## Disclaimer

MeetDesk is an independent project and isn't affiliated with or endorsed by Google, Zoom or Microsoft. It loads their own web clients. The app icon is downloaded from Google Meet's website at runtime and isn't included in this repository, so the published installer and exe use a generic icon until MeetDesk has started once.

## License

[MIT](LICENSE)
