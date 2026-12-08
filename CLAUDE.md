# MeetDesk

A Windows desktop app (Electron 45) for Google Meet, with Zoom and Teams web clients as a bonus. It targets Windows 10/11.

## What it does
- Meetings in tabs (one `WebContentsView` per tab) sharing one persistent session (`persist:meet`), so Google, Zoom and Microsoft sign-ins stick. Tabs can be reordered by dragging (Home stays first), renamed (double-click) and have a right-click menu.
- Mic state is detected per tab. Mute/unmute works from the tab, the global hotkey (Ctrl+Shift+M by default), the floating status bar, the taskbar thumbnail buttons and the jump list (`--toggle-mute`, `--mute-all` args through `second-instance`).
- Per-tab **audio** mute (`webContents.setAudioMuted`), like muting a browser tab.
- Floating, draggable, always-on-top widgets (`ui/status.html`, `ui/speakers.html`, `ui/captions.html`):
  - **Status bar:** size setting `statusSize` (CSS `zoom` on the pill, default compact 0.88; the window size comes from `getBoundingClientRect`). Shows mic on/muted, plus the avatar and name of whoever is talking (Meet; setting `speakersEnabled`). It turns orange if you talk while muted (an AudioContext level meter in `preload-call.js`). Clicking the name brings the app to the front. A 1-second timer re-asserts `setAlwaysOnTop('screen-saver') + moveTop()` so it stays above the taskbar.
  - **Speakers:** separate list of who is talking (Meet only). Off by default since v2.3 (`speakerWidget`: off | away | always); the status bar shows the speaker instead.
  - **Idle timer (v2.5, `ui/idle.html` card or a chip in the status bar; settings `idle*`):** `idleTick()` runs every second on `powerMonitor.getSystemIdleTime()` (Windows last-input time). Idle starts when that is = 2 s; it ends only when input is seen on 3 checks spanning = 2 s (`idleIgnoreBlips`), because a lone synthetic input event used to restart the old standalone timer. Elapsed time is wall-clock from the idle start, so it keeps counting past the limit. States: green > 180 s left, yellow > 60 s, red, over. The card copies the CloudApper loader (cloud outline in the state colour, travelling gap, four flipping squares in CloudApper blue #04a6f4, ink #04202b) from the earlier standalone tool in the workspace's `platform/tools/idle-timer`. The harness drives it with `setIdleRaw`.
  - **Captions:** shows Meet captions in a resizable window, and hides Meet's own caption box.
- **Taskbar status (Windows):** `setProgressBar` is red (`error`) while the mic is live and amber (`paused`) when talking while muted. There's an overlay badge, plus thumbnail toolbar buttons for Mute and Open.
- **Pop-out shared screen (Meet, v2.3, replaced the old in-page focus overlay):** the Pop out button / Ctrl+Shift+P (on demand only since v2.4) opens a normal window (`md-popout`) playing the presentation stream, movable to any monitor, resizable, full screen (double-click/F11), optional keep-on-top. How it works: a main-world engine in `preload-call.js` calls `window.open('', 'md-popout')` (it returns null from the isolated preload world) and sets `srcObject`; the isolated world picks the video (`data-md-pop-src`) and talks to it with `md-pop-cmd` / `md-pop-evt` CustomEvents. The child window **must** get the same `partition` and `sandbox:false` as the tab (`popoutOptions()`), or Chromium opens it in another process and `window.open` returns null. Bounds are saved in `widgetPos.popout`. **Full quality (v2.4, `popoutFullQuality`):** Meet sends a stream at about the drawn size × DPR, so while popped out `enlarge()` marks the source tile `data-md-big` (and the video's wrappers `data-md-big-in`) and an injected style lays it out at 1920×1080 device px, fixed and `transform: scale()`d to fit the tab, but invisible (`opacity:0`, no pointer events; v2.4.1) with a note div in the tile's old spot, so the meeting doesn't show the share; `shrink()` removes it. Re-applied every tick because Meet re-renders. The pop-out bar shows `videoWidth×videoHeight`. Unverified on a real share: whether Meet sizes the stream from layout size (what we change) or on-screen size. Each pop-out attempt logs the page's tiles and videos to `%APPDATA%\MeetDesk\popout-debug.json` (last 20) to tune detection on real meetings.
- **Invite Claude:** opens `https://claude.ai/meetings` in a tab, copies the meeting link, and tries to auto-fill it into a field whose placeholder or label mentions meet/link/url. The autofill is unverified because we never saw that page signed in.
- **Links that open new windows (v2.4.2):** `setWindowOpenHandler` unwraps links (`unwrapLink`: google.com/url, Outlook safe links, Teams `/dl/launcher/`); meeting links (`isMeetingLink`) and any other allowed page open as tabs; only sign-in pop-ups (`isSignInHost`) get a real window, and those move to a tab if they navigate to a meeting. In the Calendar tab, `will-navigate` to a meeting opens a new tab instead. Don't let pages create free-floating windows: they can't be re-attached.
- **Home** (`ui/home.html`): quick join plus saved meetings ("favorites"). The Calendar button opens `calendar.google.com` in a tab. Embedded dashboards (calendar panels, third-party time trackers) and an iCal integration were tried and dropped on purpose; don't bring them back.
- **App icon:** the tray uses it in calls too (`trayCallImage` adds a red/grey dot) and `setAppDetails` gives it to the taskbar. `updateShortcutIcons` only runs in the installed copy (a dev/test run once repointed the real shortcuts at a temp folder). `scripts/update.ps1` turns `%APPDATA%\MeetDesk\site-icon.png` into the gitignored `build/local-icon.ico` and builds with it, so the locally installed exe has the Meet icon. Downloads Google Meet's web-app manifest icon at runtime (`fetchSiteIcon`, the same icon Chrome uses for "Install Meet"). The user can also pick their own image. Don't bundle Google's logo in the repo.
- **Self-installer:** on first run from an unzipped folder it offers to copy itself to `%LOCALAPPDATA%\Programs\MeetDesk` and create Desktop and Start-menu shortcuts (`shell.writeShortcutLink`). Set `process.noAsar = true` while copying.
- **Settings window:** `ui/settings.html`, open with Ctrl+,. Settings are stored in `%APPDATA%\MeetDesk\settings.json`.

## Files
- `main.js`: everything in the main process (tabs, IPC, widgets, taskbar, tray, install, settings).
- `preload-call.js`: runs in every meeting page and its subframes (`nodeIntegrationInSubFrames`, because Zoom's web client is in an iframe). It contains the provider adapters, the mic-track hook in the main world, the talking-while-muted meter, and the Meet-only features (speakers, captions, focus) plus the claude.ai autofill.
- `preload-ui.js`: bridge for the app's own pages. Only `md:*` channels are allowed.
- `preload-picker.js` + `ui/picker.html`: screen-share picker (`setDisplayMediaRequestHandler`, with loopback audio on Windows).
- `ui/drag.js`: manual widget dragging. Movement over 4px starts a drag; otherwise it fires an `md-click` on `[data-click]`.
- `test/harness.js` + `test/*.html`: mock Meet, Zoom and Teams pages served through `protocol.handle('https')`.

## Real Google Meet DOM (inspected live, Dec 2026). Selectors depend on this.
- Mic: `button[jsname="hw0c9"][data-is-muted]`. Camera: `jsname="psRWwc"`. Leave: `button[jsname="CQylAd"]` (aria "Leave call").
- Participant tile: `div[data-participant-id]` (class `oZRSLe`). The name is the `span.notranslate` that isn't under `[aria-hidden]` or a button. Fallback: the button aria-label "More options for <name>". There is **no** `data-self-name`.
- Speaking indicator: `[jsname="QgSmzd"][jscontroller="YQvg8b"]`. It has class `gjg47c` while **silent**. Fallback: the most common indicator class means silent.
- Video sits in `div[data-ssrc]` inside the tile. Use `srcObject` or `video.captureStream()`.
- Captions: the bottom-bar button is "Captions and translation" and **opens a menu** (aria-haspopup=dialog); it does not toggle. Toggle captions with Meet's `c` shortcut: main does `webContents.focus()` + `sendInputEvent`. A button labelled "Turn on captions" also exists sometimes.
- When captions are on there is `[role=region][aria-label="Captions"]` (class `vNKgIf`). It sits inside a box (`.a4cQT`) whose parent has inline `style="bottom: 80px"`. Hide that box with `display:none` (attribute `data-md-hide`) so the video area doesn't shrink. The injected `<style>` must be re-added if it gets disconnected.
- Avatars: `img[src*="googleusercontent"]` (`=s160` is the big one).
- Manifest: `https://meet.google.com/_/MeetingsDesktopUi/manifest.json` (icons 192 and 512).
- Not yet verified live: how a remote participant's presentation tile is labelled (we assume "(Presentation)" or "is presenting"), and captions with real speech.

## Widget positions
- Saved on drag end / resize only (not on `moved`, which Windows also fires when it relocates a window at startup); flushed on quit. `onScreen` accepts a spot if part of the widget is on any display, so widgets on the edge between monitors are kept.  Test on mixed-DPI setups (e.g. a 125% laptop with a 100% monitor above it, which gives negative y coordinates).

## Run, test, build
- `npm install` (npm 11 skips install scripts: run `node node_modules\electron\install.js` once to fetch the Electron binary) then `npm start`.
- **Update the installed app:** `npm run update` (= `scripts\update.ps1`): builds `dist\win-unpacked` and mirrors it into `%LOCALAPPDATA%\Programs\MeetDesk` (the shortcuts' target), then starts it. `-Force` closes a running installed copy, `-NoLaunch` skips starting. Bump `version` in package.json for each release.
- Mock test: set the env var `MEETDESK_TEST=1` and start Electron with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --user-data-dir=<tmp>`. Lines starting `[T]` print results; screenshots go to `MEETDESK_SHOTS` (default: the OS temp folder) as `md-*.png`. Use a temp `--user-data-dir` so it doesn't hit the single-instance lock of a running copy.
- Windows build: `npm run dist:win` creates the NSIS installer and portable exe in `dist/`.
- **Release:** add a `## [x.y.z]` section to `CHANGELOG.md`, bump `version` in package.json, commit, then `npm run release`: it builds, tags `vx.y.z`, pushes and creates the GitHub release (Dufforth/meetdesk, public) with both exes and the changelog section as notes.

## Not verified on real Windows yet
Taskbar colours and thumbnail buttons, the floating bar staying above the taskbar, bring-to-front from widgets, the pop-out with a real remote screen share (works with the mock), and the claude.ai autofill.
