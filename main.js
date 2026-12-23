// MeetDesk — a desktop home for Google Meet (plus Zoom & Teams web) with tabs, mute controls,
// floating meeting widgets, captions, a focus view for shared screens and Home dashboards.
const {
  app, BrowserWindow, WebContentsView, ipcMain, session, shell, Tray, Menu, nativeImage,
  globalShortcut, screen, desktopCapturer, dialog, Notification, clipboard, net, powerMonitor,
} = require('electron');
const path = require('path');
const fs = require('fs');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const APP_ID = 'com.meetdesk.app';
const MEET_HOME = 'https://meet.google.com/landing';
const CLAUDE_MEETINGS_URL = 'https://claude.ai/meetings';
const CALENDAR_URL = 'https://calendar.google.com/calendar/r';
const PARTITION = 'persist:meet';
const TOPBAR = 46;
const asset = (f) => path.join(__dirname, 'assets', f);
const uiFile = (f) => path.join(__dirname, 'ui', f);

// ---------------------------------------------------------------- settings
const DEFAULTS = {
  muteHotkey: 'CommandOrControl+Shift+M',
  closeAction: 'ask',            // ask | tray | quit
  statusMode: 'away',            // away | always | live | never
  swmEnabled: true,              // warn when talking while muted
  swmSensitivity: 5,             // 1..10
  speakersEnabled: true,         // show who is talking in the floating status bar (Meet)
  speakerWidget: 'off',          // off | away | always: the separate "Speaking" widget
  captionsFontSize: 18,
  captionsHideInMeeting: true,
  captionsLines: 3,
  popoutFullQuality: true,       // make Meet send the presentation at full resolution while popped out
  statusSize: 'compact',         // floating status bar size: small | compact | normal | large
  idleEnabled: true,             // idle timer: counts how long the PC has had no keyboard or mouse input
  idleMinutes: 5,                // the countdown length; after it the timer keeps counting idle time
  idleDisplay: 'widget',         // widget (own floating card) | status (inside the floating status bar)
  idleShow: 'idle',              // always | idle (after 10 s without input) | last (last minute and after)
  idleIgnoreBlips: true,         // a lone input event (another app, a sensor) doesn't restart the timer
  focusHideDelay: 2.5,
  claudeInviteUrl: CLAUDE_MEETINGS_URL,
  appIconPath: '',               // icon the user picked (wins over the site icon)
  useSiteIcon: true,             // use the icon Google Meet's website provides
  taskbarStatus: true,           // colour the taskbar button + mute buttons on its thumbnail
  saved: [],                     // [{id, name, url}]
  noKrisp: {},                   // meetings that never use Krisp's virtual devices: { meetingKey: true }
  noKrispMic: '',                // device labels to use in those meetings ('' = automatic)
  noKrispSpeaker: '',
  widgetPos: {},
  popoutOnTop: false,            // pop-out shared screen window stays on top
  installPrompted: false,
};
let settings = { ...DEFAULTS };
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    settings = { ...DEFAULTS, ...saved };
    // v2.3: speakersEnabled now means "speaker in the status bar"; the old floating widget moved to speakerWidget.
    if (!('speakerWidget' in saved)) { settings.speakersEnabled = true; delete settings.speakersMode; }
    // v2.4: the pop-out only opens on demand.
    delete settings.focusAuto;
  } catch {}
}
let saveTimer = null;
function saveSettingsNow() {
  clearTimeout(saveTimer); saveTimer = null;
  try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch {}
}
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettingsNow, 200);
}

// ---------------------------------------------------------------- helpers
const ALLOWED_HOST = /(^|\.)(google\.com|gstatic\.com|googleusercontent\.com|youtube\.com|zoom\.us|zoom\.com|microsoft\.com|microsoftonline\.com|live\.com|office\.com|office\.net|skype\.com|cloud\.microsoft|msauth\.net|msftauth\.net|claude\.ai|anthropic\.com)$/i;
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
const openOutside = (u) => { if (/^https?:\/\//i.test(u || '') || /^mailto:/i.test(u || '')) shell.openExternal(u); };
const isAllowed = (u) => /^https:/i.test(u || '') && ALLOWED_HOST.test(hostOf(u));

function providerOf(url) {
  const h = hostOf(url);
  if (h === 'meet.google.com') return 'meet';
  if (/(^|\.)zoom\.(us|com)$/.test(h)) return 'zoom';
  if (/(^|\.)teams\.(microsoft|live)\.com$|(^|\.)teams\.cloud\.microsoft$/.test(h)) return 'teams';
  if (h === 'calendar.google.com') return 'calendar';
  if (h === 'claude.ai') return 'claude';
  return 'web';
}

// Calendar and mail links are often wrapped (google.com/url?q=…, Outlook safe links, the Teams
// launcher page). Unwrap them so a meeting link is recognised as one.
function unwrapLink(u) {
  for (let i = 0; i < 3; i++) {
    let url; try { url = new URL(u); } catch { return u; }
    const h = url.hostname;
    let inner = null;
    if (/(^|\.)google\.[a-z.]+$/.test(h) && url.pathname === '/url') inner = url.searchParams.get('q') || url.searchParams.get('url');
    else if (/safelinks\.protection\.outlook\.com$/.test(h)) inner = url.searchParams.get('url');
    else if (/^teams\./.test(h) && /\/dl\/launcher\//.test(url.pathname)) {
      const rel = url.searchParams.get('url');
      if (rel) inner = new URL(rel.replace(/^\/_#/, ''), url.origin).href;
    }
    if (!inner || !/^https?:/i.test(inner)) return u;
    u = inner;
  }
  return u;
}
const isMeetingLink = (u) => {
  const p = providerOf(u);
  return (p === 'meet' && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}|^\/lookup\/|^\/new/i.test(new URL(u).pathname))
    || (p === 'zoom' && /\/(j|w|s|wc)\//.test(u))
    || (p === 'teams' && /meetup-join|\/meet\//.test(u));
};
// Sign-in pop-ups need a real window (they talk back to their opener); everything else opens as a tab.
const isSignInHost = (u) => /^(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|login\.microsoft\.com|zoom\.us|.*\.zoom\.us)$/i.test(hostOf(u)) && /signin|login|oauth|authorize|ServiceLogin|saml/i.test(u);

// Identifies a meeting whatever link it was opened from (null when the URL has no meeting in it).
function meetingKey(u) {
  let url; try { url = new URL(u); } catch { return null; }
  const p = providerOf(u);
  if (p === 'meet') { const m = /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})(\/|$)/i.exec(url.pathname); return m && `meet:${m[1].toLowerCase()}`; }
  if (p === 'zoom') { const m = /\/(?:j|w|s|wc|wc\/join)\/(\d{9,})/.exec(url.pathname); return m && `zoom:${m[1]}`; }
  if (p === 'teams') {
    let s = u;
    for (let i = 0; i < 3; i++) { try { s = decodeURIComponent(s); } catch { break; } }
    const m = /19:meeting_[\w-]+@thread\.v2/i.exec(s) || /\/meet\/(\d+)/.exec(s);
    return m && `teams:${m[1] || m[0]}`;
  }
  return null;
}

function zoomWebUrl(u) {
  try {
    const url = new URL(u);
    const m = /^\/(?:j|w|s)\/(\d+)/.exec(url.pathname);
    if (/zoom\.(us|com)$/.test(url.hostname) && m) return `https://app.zoom.us/wc/join/${m[1]}${url.search}`;
  } catch {}
  return u;
}

function normalizeInput(input) {
  let s = (input || '').trim();
  if (!s) return MEET_HOME;
  if (/^webcal:/i.test(s)) return s;
  if (!/^https?:\/\//i.test(s) && /^[\w.-]+\.[a-z]{2,}\//i.test(s)) s = 'https://' + s;
  if (/^https?:\/\//i.test(s)) return zoomWebUrl(s.replace(/^http:/i, 'https:'));
  const code = s.replace(/\s+/g, '').toLowerCase();
  if (/^[a-z]{3}-?[a-z]{4}-?[a-z]{3}$/.test(code)) {
    const c = code.replace(/-/g, '');
    return `https://meet.google.com/${c.slice(0, 3)}-${c.slice(3, 7)}-${c.slice(7)}`;
  }
  const digits = s.replace(/[\s-]/g, '');
  if (/^\d{9,11}$/.test(digits)) return `https://app.zoom.us/wc/join/${digits}`;
  return `https://meet.google.com/${encodeURIComponent(code)}`;
}

// ---------------------------------------------------------------- state
let win = null, tray = null, settingsWin = null;
const widgets = {};              // name -> BrowserWindow
let tabs = [];                   // see newTab()
let activeId = null;
let nextId = 1;
let quitting = false;
let captionsTabId = null;
let captionsOpen = false;

const tabById = (id) => tabs.find((t) => t.id === id);
const tabByWc = (wc) => tabs.find((t) => t.view.webContents === wc);
const callTabs = () => tabs.filter((t) => t.state.inCall);
const isLive = (t) => t.state.inCall && !t.state.muted;
const tabTitle = (t) => t.customTitle || t.title;

// ---------------------------------------------------------------- session
function setupSession() {
  const ses = session.fromPartition(PARTITION);
  const ua = ses.getUserAgent().replace(/\s?Electron\/\S+/, '').replace(/\s?meetdesk\/\S+/i, '');
  ses.setUserAgent(ua);
  app.userAgentFallback = ua;

  const allowed = new Set(['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen',
    'display-capture', 'speaker-selection', 'window-management', 'background-sync']);
  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    const origin = details.requestingUrl || wc.getURL();
    cb(isAllowed(origin) && allowed.has(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => isAllowed(origin) && allowed.has(permission));

  ses.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      // No thumbnails here: capturing a preview of every window took seconds and loaded the PC.
      // The picker opens at once with names and icons; previews load afterwards (pickSource).
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: true });
      const chosen = await pickSource(sources);
      if (!chosen) return callback({});
      const src = sources.find((s) => s.id === chosen.id);
      callback(chosen.audio && process.platform === 'win32' ? { video: src, audio: 'loopback' } : { video: src });
    } catch { callback({}); }
  });
}

function pickSource(sources) {
  return new Promise((resolve) => {
    const picker = new BrowserWindow({
      parent: win, modal: true, width: 760, height: 560, resizable: false, minimizable: false,
      title: 'Share your screen', backgroundColor: '#1f1f1f', autoHideMenuBar: true, icon: currentIcon(),
      webPreferences: { preload: path.join(__dirname, 'preload-picker.js') },
    });
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); if (!picker.isDestroyed()) picker.close(); };
    ipcMain.once('picker-choose', (_e, v) => finish(v));
    // Previews: screens right away; window previews only when the Window tab is opened.
    const thumbs = async (type) => {
      try {
        const list = await desktopCapturer.getSources({ types: [type], thumbnailSize: { width: 320, height: 180 } });
        if (!done && !picker.isDestroyed()) picker.webContents.send('picker-thumbs', list.map((s) => ({ id: s.id, thumb: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL() })));
      } catch {}
    };
    let windowsAsked = false;
    const wantWindows = (e) => { if (e.sender === picker.webContents && !windowsAsked) { windowsAsked = true; thumbs('window'); } };
    ipcMain.on('picker-want-windows', wantWindows);
    picker.on('closed', () => { ipcMain.removeAllListeners('picker-choose'); ipcMain.removeListener('picker-want-windows', wantWindows); finish(null); });
    picker.loadFile(uiFile('picker.html'));
    picker.webContents.once('did-finish-load', () => {
      picker.webContents.send('picker-sources', sources.map((s) => ({
        id: s.id, name: s.name, isScreen: s.id.startsWith('screen:'),
        thumb: null, icon: s.appIcon ? s.appIcon.toDataURL() : null,
      })));
      thumbs('screen');
    });
  });
}

// ---------------------------------------------------------------- icons
const siteIconFile = () => path.join(app.getPath('userData'), 'site-icon.png');
function currentIcon() {
  const candidates = [];
  if (settings.appIconPath) candidates.push(settings.appIconPath);
  if (settings.useSiteIcon) candidates.push(siteIconFile());
  for (const f of candidates) {
    if (!fs.existsSync(f)) continue;
    const img = nativeImage.createFromPath(f);
    if (!img.isEmpty()) return img;
  }
  return nativeImage.createFromPath(asset('icon.png'));
}
const usingImageIcon = () => (settings.appIconPath && fs.existsSync(settings.appIconPath)) || (settings.useSiteIcon && fs.existsSync(siteIconFile()));

// Download the app icon Google Meet's website publishes (the one Chrome uses for "Install Meet").
async function fetchSiteIcon(force = false) {
  if (!settings.useSiteIcon || (!force && fs.existsSync(siteIconFile()))) return false;
  const ses = session.fromPartition(PARTITION);
  const get = (u) => ses.fetch(u, { headers: { 'user-agent': ses.getUserAgent() } });
  try {
    const page = 'https://meet.google.com/landing';
    const html = await (await get(page)).text();
    const urls = [];
    const man = /<link[^>]+rel=["']manifest["'][^>]*>/i.exec(html);
    const manHref = man && /href=["']([^"']+)["']/i.exec(man[0]);
    if (manHref) {
      try {
        const mUrl = new URL(manHref[1].replace(/&amp;/g, '&'), page).href;
        const m = await (await get(mUrl)).json();
        (m.icons || [])
          .map((i) => ({ src: new URL(i.src, mUrl).href, size: Math.max(...String(i.sizes || '0').split(/\s+/).map((x) => parseInt(x, 10) || 0)) }))
          .sort((a, b) => b.size - a.size).forEach((i) => urls.push(i.src));
      } catch {}
    }
    for (const m of html.matchAll(/<link[^>]+rel=["'](?:apple-touch-icon|icon|shortcut icon)["'][^>]*>/gi)) {
      const h = /href=["']([^"']+)["']/i.exec(m[0]);
      if (h) urls.push(new URL(h[1].replace(/&amp;/g, '&'), page).href);
    }
    for (const u of urls) {
      try {
        const buf = Buffer.from(await (await get(u)).arrayBuffer());
        const img = nativeImage.createFromBuffer(buf);
        if (img.isEmpty() || img.getSize().width < 32) continue;
        fs.writeFileSync(siteIconFile(), img.resize({ width: 256, height: 256, quality: 'best' }).toPNG());
        applyIcon();
        return true;
      } catch {}
    }
  } catch {}
  return false;
}

// Build a .ico (PNG-in-ICO) from any image so Windows shortcuts / taskbar pins can use it.
function makeIco(img) {
  const png = img.resize({ width: 256, height: 256, quality: 'best' }).toPNG();
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4);
  header.writeUInt8(0, 6); header.writeUInt8(0, 7); header.writeUInt8(0, 8); header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10); header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14); header.writeUInt32LE(22, 18);
  return Buffer.concat([header, png]);
}

function icoPath() {
  const p = path.join(app.getPath('userData'), usingImageIcon() ? 'app-icon.ico' : 'icon.ico');
  try {
    if (usingImageIcon()) fs.writeFileSync(p, makeIco(currentIcon()));
    else fs.writeFileSync(p, fs.readFileSync(asset('icon.ico')));
  } catch {}
  return p;
}

function trayIdleImage() {
  return usingImageIcon() ? currentIcon().resize({ width: 32, height: 32, quality: 'best' }) : nativeImage.createFromPath(asset('tray-idle.png'));
}

// Tray icon during a call: the app icon with a coloured dot (red = mic live, grey = muted).
function trayCallImage(live) {
  if (!usingImageIcon()) return nativeImage.createFromPath(asset(live ? 'tray-live.png' : 'tray-muted.png'));
  const N = 32, img = currentIcon().resize({ width: N, height: N, quality: 'best' });
  const buf = Buffer.from(img.toBitmap());   // BGRA
  const [b, g, r] = live ? [44, 37, 217] : [110, 104, 96];
  const cx = 23.5, cy = 23.5, R = 8;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const d = Math.hypot(x - cx, y - cy), i = (y * N + x) * 4;
    if (d <= R - 2) { buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = 255; }
    else if (d <= R) { buf[i] = 255; buf[i + 1] = 255; buf[i + 2] = 255; buf[i + 3] = 255; }
  }
  return nativeImage.createFromBitmap(buf, { width: N, height: N });
}

function applyIcon() {
  const img = currentIcon();
  for (const w of [win, settingsWin]) if (w && !w.isDestroyed()) w.setIcon(img);
  if (process.platform === 'win32' && win && !win.isDestroyed() && usingImageIcon()) {
    try { win.setAppDetails({ appId: APP_ID, appIconPath: icoPath(), appIconIndex: 0, relaunchDisplayName: 'MeetDesk' }); } catch {}
  }
  lastTrayKey = '';
  if (tray && !tabs.some((t) => t.state.inCall)) tray.setImage(trayIdleImage());
  updateShortcutIcons();
}

// ---------------------------------------------------------------- install & shortcuts (Windows)
const installDir = () => path.join(app.getPath('home'), 'AppData', 'Local', 'Programs', 'MeetDesk');
const shortcutPaths = () => [
  path.join(app.getPath('desktop'), 'MeetDesk.lnk'),
  path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'MeetDesk.lnk'),
];
const isInstalled = () => process.platform === 'win32' && path.resolve(path.dirname(process.execPath)).toLowerCase() === path.resolve(installDir()).toLowerCase();

function writeShortcuts(exe) {
  if (process.platform !== 'win32') return false;
  const icon = icoPath();
  let ok = true;
  for (const p of shortcutPaths()) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      ok = shell.writeShortcutLink(p, 'create', { target: exe, cwd: path.dirname(exe), description: 'MeetDesk', icon, iconIndex: 0, appUserModelId: APP_ID }) && ok;
    } catch { ok = false; }
  }
  return ok;
}

function updateShortcutIcons() {
  // Only the installed copy owns the shortcuts (a dev or test run must not repoint them).
  if (process.platform !== 'win32' || !isInstalled()) return;
  const icon = icoPath();
  for (const p of shortcutPaths()) {
    if (fs.existsSync(p)) { try { shell.writeShortcutLink(p, 'update', { icon, iconIndex: 0 }); } catch {} }
  }
}

async function installApp() {
  if (process.platform !== 'win32' || !app.isPackaged) return { ok: false, message: 'Install only works in the packaged Windows app.' };
  const src = path.dirname(process.execPath);
  const dest = installDir();
  const exe = path.join(dest, path.basename(process.execPath));
  if (!isInstalled()) {
    process.noAsar = true; // copy app.asar as a file, not as a folder
    try { await fs.promises.cp(src, dest, { recursive: true, force: true }); }
    catch (e) { return { ok: false, message: 'Copy failed: ' + e.message }; }
    finally { process.noAsar = false; }
  }
  writeShortcuts(exe);
  return { ok: true, exe, relaunch: !isInstalled() };
}

async function maybeOfferInstall() {
  if (process.platform !== 'win32' || !app.isPackaged || isInstalled() || settings.installPrompted) return;
  settings.installPrompted = true; saveSettings();
  const r = await dialog.showMessageBox(win, {
    type: 'question', buttons: ['Install', 'Not now'], defaultId: 0, cancelId: 1, title: 'Install MeetDesk',
    message: 'Install MeetDesk on this PC?',
    detail: `Copies the app to ${installDir()} and adds MeetDesk to your Start menu and Desktop. You can do this later from Settings.`,
  });
  if (r.response === 0) finishInstall(await installApp());
}

function finishInstall(res) {
  if (!res.ok) { dialog.showMessageBox(win, { type: 'error', message: 'Could not install MeetDesk', detail: res.message }); return; }
  if (res.relaunch) {
    dialog.showMessageBoxSync(win, { type: 'info', message: 'MeetDesk is installed', detail: 'It will now restart from its new location. You can delete the folder you unzipped.' });
    quitting = true;
    app.relaunch({ execPath: res.exe, args: [] });
    app.exit(0);
  } else {
    dialog.showMessageBox(win, { type: 'info', message: 'Shortcuts created', detail: 'MeetDesk is on your Desktop and in the Start menu.' });
  }
}

// ---------------------------------------------------------------- main window & tabs
function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 840, minWidth: 760, minHeight: 480, show: false,
    title: 'MeetDesk', icon: currentIcon(), backgroundColor: '#1b1c1e', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload-ui.js') },
  });
  win.setMenu(null);
  win.loadFile(uiFile('index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('resize', layout);
  for (const ev of ['focus', 'blur', 'minimize', 'restore', 'show', 'hide']) win.on(ev, updateWidgets);
  win.on('show', () => { lastTaskbarKey = ''; updateWidgets(); });
  win.on('close', (e) => {
    if (quitting) return;
    const calls = callTabs();
    let action = settings.closeAction;
    if (action === 'ask' && !calls.length) action = 'quit';
    if (action === 'ask') {
      const r = dialog.showMessageBoxSync(win, {
        type: 'question', buttons: ['Keep running in tray', 'Leave calls and quit', 'Cancel'], defaultId: 0, cancelId: 2,
        title: 'You are in a meeting', message: `You are in ${calls.length} meeting${calls.length > 1 ? 's' : ''}.`,
        detail: 'Keep MeetDesk running in the system tray, or leave and quit?',
      });
      action = r === 0 ? 'tray' : r === 1 ? 'quit' : 'cancel';
    }
    if (action === 'tray') { e.preventDefault(); win.hide(); return; }
    if (action === 'cancel') { e.preventDefault(); return; }
    quitting = true;
    app.quit();
  });
  win.webContents.on('before-input-event', handleShortcut);
  win.webContents.once('did-finish-load', () => {
    newTab('home', { kind: 'home', activate: true });
    const args = process.argv.slice(1).filter((a) => /^https?:\/\//.test(a) && isAllowed(a));
    args.forEach((a) => newTab(normalizeInput(a)));
    setTimeout(maybeOfferInstall, 1500);
  });
}

function layout() {
  if (!win) return;
  const [w, h] = win.getContentSize();
  for (const t of tabs) {
    const visible = t.id === activeId;
    t.view.setVisible(visible);
    t.view.setBounds(visible ? { x: 0, y: TOPBAR, width: w, height: Math.max(0, h - TOPBAR) } : { x: 0, y: TOPBAR, width: 0, height: 0 });
  }
}


function bringToFront() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  // Windows blocks background apps from taking focus; briefly going always-on-top gets around it.
  win.setAlwaysOnTop(true);
  win.moveTop();
  win.focus();
  setTimeout(() => { if (!win.isDestroyed()) win.setAlwaysOnTop(false); }, 250);
}

function newTab(url, opts = {}) {
  const kind = opts.kind || 'web';
  const existingHome = kind === 'home' && tabs.find((t) => t.kind === 'home');
  if (existingHome) { activateTab(existingHome.id); return existingHome; }
  const id = nextId++;
  const isHome = kind === 'home';
  const view = new WebContentsView({
    webPreferences: isHome
      ? { preload: path.join(__dirname, 'preload-ui.js') }
      : {
          partition: PARTITION,
          preload: path.join(__dirname, 'preload-call.js'),
          contextIsolation: true,
          sandbox: false,
          nodeIntegrationInSubFrames: true, // Zoom's web client runs inside an iframe
          backgroundThrottling: false,
        },
  });
  view.setBackgroundColor(isHome ? '#1b1c1e' : '#202124');
  const tab = {
    id, kind, view, url, title: isHome ? 'Home' : (opts.title || 'Loading…'), customTitle: isHome ? null : (opts.title || null),
    provider: isHome ? 'home' : providerOf(url), audioMuted: false, audible: false,
    frames: new Map(), speakers: [], captions: [],
    key: isHome ? null : meetingKey(url), noKrispOn: false,   // noKrispOn: what the loaded page is using
    state: { inCall: false, muted: true, talkingMuted: false, presenting: false, captionsOn: false, focusActive: false },
  };
  tabs.push(tab);
  win.contentView.addChildView(view);
  const wc = view.webContents;

  if (isHome) {
    wc.loadFile(uiFile('home.html'));
  } else {
    wc.setWindowOpenHandler(({ url: u, frameName }) => {
      if (frameName === 'md-popout' && (!u || u === 'about:blank')) return { action: 'allow', overrideBrowserWindowOptions: popoutOptions() };
      u = unwrapLink(u);
      // A meeting link clicked inside the calendar or another page opens as its own tab.
      if (isMeetingLink(u)) { newTab(normalizeInput(u)); return { action: 'deny' }; }
      if (isAllowed(u) && isSignInHost(u)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: currentIcon(), webPreferences: { partition: PARTITION } } };
      // Any other page opens as a tab too, never as a separate window that can't be brought back.
      if (isAllowed(u)) { newTab(u); return { action: 'deny' }; }
      openOutside(u);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, u) => {
      if (/^(msteams|zoommtg|zoomus):/i.test(u)) { e.preventDefault(); return; } // stay in the web client
      // A meeting link clicked in the calendar opens in a new tab and leaves the calendar where it is.
      if (providerOf(wc.getURL()) === 'calendar') { const m = unwrapLink(u); if (isMeetingLink(m)) { e.preventDefault(); newTab(normalizeInput(m)); return; } }
      if (isAllowed(u)) return;
      e.preventDefault(); openOutside(u);
    });
    wc.on('page-title-updated', (_e, t) => { tab.title = cleanTitle(t, wc.getURL(), tab.provider); sendTabs(); });
    const onNav = (_e, u) => {
      tab.url = u; tab.provider = providerOf(u);
      tab.title = cleanTitle(wc.getTitle(), u, tab.provider); sendTabs();
    };
    // Zoom and Teams drop the meeting id from the address after joining, so the last one seen is kept.
    const onKey = (u) => { const k = meetingKey(u); if (k || ['meet', 'calendar', 'claude'].includes(providerOf(u))) tab.key = k; };
    wc.on('did-navigate', (e, u) => { onKey(u); if (!isCallProvider(providerOf(u))) tab.noKrispOn = false; onNav(e, u); });
    wc.on('did-navigate-in-page', (e, u, isMainFrame) => {
      if (isMainFrame) {
        onKey(u);
        // Went into a marked meeting without a page load: load it again so the setting applies.
        if (isCallProvider(providerOf(u)) && noKrispFor(tab.key) !== tab.noKrispOn && !tab.state.inCall) wc.reload();
      }
      onNav(e, u);
    });
    wc.on('audio-state-changed', (e) => { tab.audible = !!e.audible; sendTabs(); });
    wc.on('render-process-gone', () => { tab.frames.clear(); recompute(tab); });
    wc.on('did-create-window', (child, { frameName }) => {
      if (frameName === 'md-popout') { setupPopout(tab, child); return; }
      // A sign-in pop-up that ends up on a meeting page moves into a tab.
      const toTab = (e, u) => { const m = unwrapLink(u); if (isMeetingLink(m)) { if (e && e.preventDefault) e.preventDefault(); newTab(normalizeInput(m)); setImmediate(() => { if (!child.isDestroyed()) child.close(); }); } };
      child.webContents.on('will-navigate', toTab);
      child.webContents.on('will-redirect', toTab);
      child.webContents.setWindowOpenHandler(({ url: u }) => { u = unwrapLink(u); if (isMeetingLink(u)) newTab(normalizeInput(u)); else if (isAllowed(u)) newTab(u); else openOutside(u); return { action: 'deny' }; });
    });
    wc.loadURL(url);
  }
  wc.on('before-input-event', handleShortcut);

  if (opts.activate !== false) activeId = id;
  layout(); sendTabs(); updateWidgets();
  return tab;
}

function cleanTitle(t, url, provider) {
  const m = /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/.exec(url || '');
  if (m) return m[1];
  if (provider === 'zoom') { const z = /\/wc\/(?:join\/)?(\d+)/.exec(url || ''); return z ? `Zoom ${z[1]}` : 'Zoom'; }
  if (provider === 'teams') return 'Teams meeting';
  if (provider === 'calendar') return 'Calendar';
  if (!t || /^(Google Meet|Meet)$/i.test(t)) return 'Google Meet';
  return t.replace(/^Meet\s*[-–]\s*/, '');
}

function activateTab(id) {
  const t = tabById(id);
  if (!t) return;
  activeId = id; layout(); sendTabs(); updateWidgets();
  t.view.webContents.focus();
}

function closeTab(id, force = false) {
  const t = tabById(id);
  if (!t || t.kind === 'home') return;
  if (t.state.inCall && !force) {
    const r = dialog.showMessageBoxSync(win, { type: 'question', buttons: ['Leave meeting', 'Cancel'], defaultId: 1, cancelId: 1,
      title: 'Leave meeting?', message: `Close the tab and leave ${tabTitle(t)}?` });
    if (r !== 0) return;
  }
  if (t.popout && !t.popout.isDestroyed()) t.popout.close();
  win.contentView.removeChildView(t.view);
  t.view.webContents.close();
  const idx = tabs.indexOf(t);
  tabs.splice(idx, 1);
  if (captionsTabId === id) setCaptionsWindow(false);
  if (activeId === id) activeId = tabs.length ? tabs[Math.min(idx, tabs.length - 1)].id : null;
  layout(); sendTabs(); updateWidgets();
}

function cycleTab(dir) {
  if (!tabs.length) return;
  const i = tabs.findIndex((t) => t.id === activeId);
  activateTab(tabs[(i + dir + tabs.length) % tabs.length].id);
}

function handleShortcut(e, input) {
  if (input.type !== 'keyDown') return;
  const ctrl = input.control || input.meta;
  const k = (input.key || '').toLowerCase();
  if (ctrl && !input.shift && k === 't') { e.preventDefault(); win.webContents.send('md:focus-join'); win.webContents.focus(); }
  else if (ctrl && input.shift && k === 'p') { e.preventDefault(); ipcMain.emit('md:focus-toggle'); }
  else if (ctrl && k === 'w') { e.preventDefault(); if (activeId) closeTab(activeId); }
  else if (ctrl && k === 'tab') { e.preventDefault(); cycleTab(input.shift ? -1 : 1); }
  else if (ctrl && /^[1-9]$/.test(k)) { e.preventDefault(); const t = tabs[Number(k) - 1]; t && activateTab(t.id); }
  else if (ctrl && k === 'r') { e.preventDefault(); const t = tabById(activeId); t && t.view.webContents.reload(); }
  else if (ctrl && k === ',') { e.preventDefault(); openSettings(); }
  else if (ctrl && input.shift && k === 'a') { e.preventDefault(); const t = tabById(activeId); t && toggleTabAudio(t); }
  else if (k === 'f11') { e.preventDefault(); win.setFullScreen(!win.isFullScreen()); }
}

function sendTabs() {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('md:tabs', {
    activeId,
    captionsOpen,
    tabs: tabs.map((t) => ({
      id: t.id, kind: t.kind, provider: t.provider, title: tabTitle(t), renamed: !!t.customTitle,
      inCall: t.state.inCall, muted: t.state.muted, live: isLive(t), talkingMuted: t.state.talkingMuted,
      audioMuted: t.audioMuted, audible: t.audible, presenting: t.state.presenting,
      captionsOn: t.state.captionsOn, focusActive: t.state.focusActive, noKrisp: t.noKrispOn,
    })),
  });
}

// ---------------------------------------------------------------- call state from pages
const frameKey = (e) => `${e.processId}:${e.frameId}`;

ipcMain.on('call:state', (e, s) => {
  const t = tabByWc(e.sender);
  if (!t) return;
  t.frames.set(frameKey(e), { s, at: Date.now(), pid: e.processId, fid: e.frameId });
  recompute(t);
});

function recompute(t) {
  const now = Date.now();
  let inCall = false, micFrame = null, anyCallFrame = null;
  const flags = { talkingMuted: false, presenting: false, captionsOn: false, focusActive: false };
  for (const [k, f] of t.frames) {
    if (now - f.at > 7000) { t.frames.delete(k); continue; }
    if (f.s.inCall) { inCall = true; anyCallFrame = anyCallFrame || f; }
    if (f.s.hasMicButton && !micFrame) micFrame = f;
    for (const key of Object.keys(flags)) if (f.s[key]) flags[key] = true;
  }
  const muted = micFrame ? !!micFrame.s.muted : anyCallFrame ? !!anyCallFrame.s.muted : true;
  const prev = JSON.stringify(t.state);
  t.micFrame = micFrame;
  t.state = { inCall, muted, ...flags, talkingMuted: inCall && muted && flags.talkingMuted };
  if (!inCall) { t.speakers = []; }
  if (JSON.stringify(t.state) !== prev) { sendTabs(); updateWidgets(); }
}
setInterval(() => tabs.forEach((t) => t.kind !== 'home' && recompute(t)), 2000);

ipcMain.on('call:speakers', (e, list) => {
  const t = tabByWc(e.sender);
  if (!t) return;
  t.speakers = Array.isArray(list) ? list.slice(0, 8) : [];
  updateWidgets();
});

ipcMain.on('call:captions', (e, blocks) => {
  const t = tabByWc(e.sender);
  if (!t) return;
  t.captions = blocks;
  if (captionsOpen && (captionsTabId === t.id || captionsTabId == null)) {
    captionsTabId = t.id;
    widgets.captions?.webContents.send('md:captions', { title: tabTitle(t), blocks, fontSize: settings.captionsFontSize, lines: settings.captionsLines });
  }
});

ipcMain.on('call:key', (e, key) => {
  const t = tabByWc(e.sender);
  if (!t) return;
  t.view.webContents.focus();
  sendKey(t.view.webContents, key);
});
ipcMain.on('call:notice', (_e, msg) => win && win.webContents.send('md:toast', String(msg).slice(0, 200)));

ipcMain.handle('call:get-config', () => callConfig());

// ---------------------------------------------------------------- "No Krisp" meetings
const isCallProvider = (p) => ['meet', 'zoom', 'teams'].includes(p);
const noKrispFor = (key) => !!(key && settings.noKrisp[key]);
// Asked by every meeting page before its own code runs (preload-call.js). returnValue is sent on the first assignment: set it once, always.
ipcMain.on('call:nokrisp', (e, url, isTop) => {
  const t = tabByWc(e.sender);
  if (!t) { e.returnValue = null; return; }
  const key = (isTop && meetingKey(url)) || (isTop && providerOf(url) === 'meet' ? null : t.key);
  const on = noKrispFor(key) && isCallProvider(providerOf(url));
  if (isTop && t.noKrispOn !== on) { t.noKrispOn = on; setImmediate(sendTabs); }
  e.returnValue = !on ? null : { pattern: (process.env.MEETDESK_TEST && process.env.MEETDESK_KRISP_RE) || 'krisp', mic: settings.noKrispMic, speaker: settings.noKrispSpeaker };
});
function setNoKrisp(key, on) {
  if (!key) return;
  if (on) settings.noKrisp[key] = true; else delete settings.noKrisp[key];
  saveSettings(); pushHome();
  for (const t of tabs.filter((x) => x.key === key && x.noKrispOn !== on)) {
    if (t.state.inCall) {
      const r = dialog.showMessageBoxSync(win, { type: 'question', buttons: ['Rejoin now', 'Next time I join'], defaultId: 1, cancelId: 1,
        title: on ? 'No Krisp' : 'Use Krisp again', message: `${tabTitle(t)} has to be reloaded for this to apply.`,
        detail: on ? 'Until you rejoin, this call can still be recorded by Krisp.' : 'Until you rejoin, this call keeps using your real microphone and speakers.' });
      if (r !== 0) continue;
    }
    t.view.webContents.reload();
  }
}

function callConfig() {
  return {
    swmEnabled: settings.swmEnabled, swmSensitivity: settings.swmSensitivity,
    speakersEnabled: settings.speakersEnabled,
    captionsHide: settings.captionsHideInMeeting && captionsOpen,
    popoutFullQuality: settings.popoutFullQuality, focusHideDelay: settings.focusHideDelay,
  };
}

function broadcastConfig() {
  const cfg = callConfig();
  for (const t of tabs) {
    if (t.kind === 'home') continue;
    const wc = t.view.webContents;
    wc.send('call:config', cfg);
    for (const f of t.frames.values()) { try { wc.sendToFrame([f.pid, f.fid], 'call:config', cfg); } catch {} }
  }
}

// ---------------------------------------------------------------- controls
function sendKey(wc, key) {
  const mods = [];
  const parts = key.split('+');
  const k = parts.pop();
  for (const p of parts) mods.push(p.toLowerCase());
  wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: mods });
  if (k.length === 1 && !mods.length) wc.sendInputEvent({ type: 'char', keyCode: k });
  wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: mods });
}

function setMute(t, mute) {
  if (!t || !t.state.inCall || t.state.muted === mute) return;
  const wc = t.view.webContents;
  if (t.micFrame) {
    try { wc.sendToFrame([t.micFrame.pid, t.micFrame.fid], 'call:set-mute', mute); return; } catch {}
  }
  const fallback = { meet: 'Control+D', teams: 'Control+Shift+M', zoom: 'Alt+A' }[t.provider];
  if (fallback) sendKey(wc, fallback);
}

function muteAll() { tabs.filter(isLive).forEach((t) => setMute(t, true)); }

function toggleMuteHotkey() {
  const live = tabs.filter(isLive);
  if (live.length) { live.forEach((t) => setMute(t, true)); return; }
  const calls = callTabs();
  const active = calls.find((t) => t.id === activeId);
  const target = active || (calls.length === 1 ? calls[0] : null);
  if (target) setMute(target, false);
  else if (calls.length > 1) notify('Several meetings are open — switch to the one you want to unmute.');
}

function toggleTabAudio(t) {
  if (!t || t.kind === 'home') return;
  t.audioMuted = !t.audioMuted;
  t.view.webContents.setAudioMuted(t.audioMuted);
  sendTabs(); updateWidgets();
}

function toggleCaptions(t) {
  if (!t || t.provider !== 'meet') return;
  const turningOn = !(captionsOpen && captionsTabId === t.id);
  if (turningOn) {
    captionsTabId = t.id;
    setCaptionsWindow(true);
    t.view.webContents.send('call:set-captions', true);
  } else {
    setCaptionsWindow(false);
  }
}

function setCaptionsWindow(open) {
  captionsOpen = open;
  const w = widgets.captions;
  if (!w || w.isDestroyed()) return;
  if (open) {
    const t = tabById(captionsTabId);
    w.webContents.send('md:captions', { title: t ? tabTitle(t) : '', blocks: t ? t.captions : [], fontSize: settings.captionsFontSize, lines: settings.captionsLines });
    showWidget(w);
  } else {
    const t = tabById(captionsTabId);
    if (t) t.view.webContents.send('call:set-captions', false);
    w.hide();
    captionsTabId = null;
  }
  broadcastConfig(); sendTabs();
}

function meetingLink(t) {
  const u = t.view.webContents.getURL();
  try { const x = new URL(u); if (x.hostname === 'meet.google.com') return `https://meet.google.com${x.pathname}`; } catch {}
  return u;
}

let pendingClaudeInvite = null;
function inviteClaude(t) {
  if (!t || t.kind === 'home' || !['meet', 'zoom', 'teams'].includes(t.provider)) return;
  const link = meetingLink(t);
  clipboard.writeText(link);
  pendingClaudeInvite = { link, at: Date.now() };
  let ct = tabs.find((x) => x.provider === 'claude');
  if (ct) { activateTab(ct.id); ct.view.webContents.send('claude:fill-link', link); }
  else newTab(settings.claudeInviteUrl || CLAUDE_MEETINGS_URL, { title: 'Claude Meetings' });
  win.webContents.send('md:toast', 'Meeting link copied — paste it into Claude Meetings if it is not filled in for you.');
}
ipcMain.handle('claude:pending-link', () => (pendingClaudeInvite && Date.now() - pendingClaudeInvite.at < 10 * 60000 ? pendingClaudeInvite.link : null));
ipcMain.on('claude:filled', () => { if (win) win.webContents.send('md:toast', 'Meeting link filled in Claude Meetings — send Claude, then switch back to your meeting tab.'); });

function notify(body, onClick) {
  if (win && !win.isDestroyed()) win.webContents.send('md:toast', body);
  if (Notification.isSupported()) {
    const n = new Notification({ title: 'MeetDesk', body, icon: currentIcon() });
    if (onClick) n.on('click', onClick);
    n.show();
  }
}

function showWindow() { bringToFront(); }

// ---------------------------------------------------------------- pop-out shared screen
// A normal, resizable window showing the shared screen (opened by preload-call.js with
// window.open('', 'md-popout')). Its size and spot are remembered in widgetPos.popout.
function popoutOptions() {
  const saved = settings.widgetPos.popout;
  let b;
  if (saved && saved.w && onScreen(saved)) b = { x: saved.x, y: saved.y, width: saved.w, height: saved.h };
  else {
    // First time: use another monitor than the MeetDesk window if there is one.
    const here = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
    const d = screen.getAllDisplays().find((x) => x.id !== here.id) || here;
    const wa = d.workArea, width = Math.round(wa.width * 0.8), height = Math.round(wa.height * 0.8);
    b = { x: Math.round(wa.x + (wa.width - width) / 2), y: Math.round(wa.y + (wa.height - height) / 2), width, height };
  }
  return { ...b, minWidth: 320, minHeight: 180, title: 'Shared screen — MeetDesk', backgroundColor: '#000000', autoHideMenuBar: true,
    icon: currentIcon(), alwaysOnTop: !!settings.popoutOnTop, fullscreenable: true, show: true,
    // Same session and sandbox setting as the meeting tab; otherwise Chromium puts the window in
    // another process and window.open() returns null (so the page can't hand it the video).
    webPreferences: { partition: PARTITION, preload: path.join(__dirname, 'preload-call.js'), contextIsolation: true, sandbox: false, nodeIntegrationInSubFrames: true, backgroundThrottling: false } };
}
function setupPopout(tab, child) {
  tab.popout = child;
  child.setMenu(null);
  // Re-apply the saved bounds once the window exists: sizes passed to the constructor come out a
  // few pixels bigger on scaled screens and would creep on every reopen.
  const sp = settings.widgetPos.popout;
  if (sp && sp.w && onScreen(sp)) child.setBounds({ x: sp.x, y: sp.y, width: sp.w, height: sp.h });
  if (sp && sp.max) child.maximize();
  const state = () => !child.isDestroyed() && !tab.view.webContents.isDestroyed() && tab.view.webContents.send('call:popout-state', { onTop: child.isAlwaysOnTop() });
  const remember = () => {
    if (child.isDestroyed() || child.isFullScreen()) return;
    const max = child.isMaximized();
    const b = max ? (settings.widgetPos.popout || child.getNormalBounds()) : child.getBounds();
    const o = settings.widgetPos.popout;   // ignore 1-3 px rounding noise from scaled screens
    if (o && !max && !o.max && Math.abs(o.x - b.x) <= 3 && Math.abs(o.y - b.y) <= 3 && Math.abs(o.w - b.width) <= 3 && Math.abs(o.h - b.height) <= 3) return;
    settings.widgetPos.popout = { x: b.x, y: b.y, w: b.w || b.width, h: b.h || b.height, max };
    saveSettings();
  };
  child.on('moved', remember); child.on('resized', remember); child.on('maximize', remember); child.on('unmaximize', remember);
  child.on('page-title-updated', (e) => { e.preventDefault(); child.setTitle(child.webContents.getTitle() || 'Shared screen — MeetDesk'); });
  child.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') { e.preventDefault(); child.setFullScreen(!child.isFullScreen()); }
  });
  child.on('closed', () => { if (tab.popout === child) tab.popout = null; });
  child.webContents.once('did-finish-load', state);
  setTimeout(state, 300);
}
ipcMain.on('call:popout', (e, cmd) => {
  const t = tabs.find((x) => x.view.webContents === e.sender);
  const c = t && t.popout;
  if (!c || c.isDestroyed()) return;
  if (cmd === 'ontop') {
    settings.popoutOnTop = !c.isAlwaysOnTop(); saveSettings();
    c.setAlwaysOnTop(settings.popoutOnTop, 'floating');
  } else if (cmd === 'fullscreen') c.setFullScreen(!c.isFullScreen());
  else if (cmd === 'exit-fullscreen') c.setFullScreen(false);
  if (!t.view.webContents.isDestroyed()) t.view.webContents.send('call:popout-state', { onTop: c.isAlwaysOnTop() });
});
ipcMain.on('call:mic-debug', (_e, info) => {
  try {
    const f = path.join(app.getPath('userData'), 'mic-debug.json');
    let log = []; try { log = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
    log.push(info); fs.writeFileSync(f, JSON.stringify(log.slice(-20), null, 2));
  } catch {}
});
ipcMain.on('call:popout-debug', (_e, info) => {
  try {
    const f = path.join(app.getPath('userData'), 'popout-debug.json');
    let log = []; try { log = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
    log.push(info); fs.writeFileSync(f, JSON.stringify(log.slice(-20), null, 2));
  } catch {}
});

// ---------------------------------------------------------------- floating widgets
function defaultPos(name, w, h) {
  const wa = screen.getPrimaryDisplay().workArea;
  if (name === 'status') return { x: Math.round(wa.x + wa.width / 2 - w / 2), y: wa.y + 12 };
  if (name === 'speakers') return { x: wa.x + wa.width - w - 16, y: wa.y + 90 };
  if (name === 'idle') return { x: wa.x + wa.width - w - 16, y: wa.y + 16 };
  return { x: Math.round(wa.x + wa.width / 2 - w / 2), y: wa.y + wa.height - h - 40 };
}

// A saved spot is usable if enough of the widget (40x20 px) still lands on some screen.
// Checking the whole rectangle (not just the top-left corner) keeps widgets that were dragged
// onto the edge between two monitors, or partly above the top of a screen.
function onScreen(p, w = 40, h = 20) {
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  const pw = p.w || w, ph = p.h || h;
  return screen.getAllDisplays().some((d) => {
    const a = d.bounds;
    const ix = Math.min(p.x + pw, a.x + a.width) - Math.max(p.x, a.x);
    const iy = Math.min(p.y + ph, a.y + a.height) - Math.max(p.y, a.y);
    return ix >= Math.min(40, pw) && iy >= Math.min(20, ph);
  });
}

// Where a widget should sit: its saved spot if still visible, else the default spot.
function widgetPlace(name, w, h) {
  const saved = settings.widgetPos[name];
  if (!onScreen(saved)) return defaultPos(name, w, h);
  // The idle widget switches between a small circle and a card: keep its right edge where it was.
  if (name === 'idle' && saved.w) return { x: saved.x + saved.w - w, y: saved.y };
  return { x: saved.x, y: saved.y };
}

// Windows can shift a window when it is first shown on a monitor with a different scale
// (mixed-DPI setups), so we put the widget on its saved spot again right after showing it.
function showWidget(w) {
  if (!w || w.isDestroyed() || w.isVisible()) return;
  w.anchorRight = null;
  // Only move it when it is really somewhere else: on mixed-DPI setups even a "move to the same
  // spot" can shift a window, so never re-apply a position it already has. The spot is worked out
  // from the current size each time (the idle widget can resize itself right after it is shown).
  const fix = () => {
    const b = w.getBounds();
    const p = widgetPlace(w.widgetName, b.width, b.height);
    if (Math.abs(b.x - p.x) > 2 || Math.abs(b.y - p.y) > 2) w.setBounds({ x: p.x, y: p.y, width: b.width, height: b.height });
  };
  w.placing = true;
  fix();
  w.showInactive();
  setTimeout(() => {
    if (w.isDestroyed()) return;
    fix();
    w.placing = false;
  }, 150);
}

function rememberWidget(w) {
  if (!w || w.isDestroyed() || !w.widgetName || w.placing) return;
  const b = w.getBounds();
  settings.widgetPos[w.widgetName] = { x: b.x, y: b.y, w: b.width, h: b.height };
  saveSettings();
}

function createWidget(name, file, { width, height, resizable = false, transparent = true, focusable = false, minW, minH }) {
  const saved = settings.widgetPos[name];
  const size = saved && saved.w && resizable ? { width: saved.w, height: saved.h } : { width, height };
  const pos = widgetPlace(name, size.width, size.height);
  const w = new BrowserWindow({
    ...size, x: pos.x, y: pos.y, frame: false, transparent, resizable, alwaysOnTop: true, skipTaskbar: true,
    focusable, show: false, hasShadow: !transparent, minimizable: false, maximizable: false, fullscreenable: false,
    minWidth: minW, minHeight: minH, backgroundColor: transparent ? '#00000000' : '#141517',
    webPreferences: { preload: path.join(__dirname, 'preload-ui.js') },
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  w.loadFile(uiFile(file));
  w.widgetName = name;
  // Positions are saved when a drag ends (stopDrag) or the user resizes; not on 'moved',
  // which Windows also fires when it relocates a window by itself at startup.
  if (resizable) w.on('resized', () => rememberWidget(w));
  widgets[name] = w;
  return w;
}

// Manual dragging: reliable for non-focusable windows and across monitors.
const drags = new Map();
ipcMain.on('md:drag-start', (e) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w) return;
  const c = screen.getCursorScreenPoint();
  const b = w.getBounds();
  clearInterval(drags.get(w.id));
  const started = Date.now();
  drags.set(w.id, setInterval(() => {
    if (w.isDestroyed() || Date.now() - started > 60000) return stopDrag(w);
    const p = screen.getCursorScreenPoint();
    w.setBounds({ x: b.x + p.x - c.x, y: b.y + p.y - c.y, width: b.width, height: b.height });
  }, 12));
});
function stopDrag(w) {
  clearInterval(drags.get(w.id)); drags.delete(w.id); w.anchorRight = null;
  if (!w.isDestroyed()) { w.placing = false; rememberWidget(w); }
}
ipcMain.on('md:drag-end', (e) => { const w = BrowserWindow.fromWebContents(e.sender); w && stopDrag(w); });
ipcMain.on('md:widget-size', (e, wd, h) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w || w.isDestroyed() || drags.has(w.id)) return;
  const b = w.getBounds();
  const nw = wd ? Math.max(w.widgetName === 'idle' ? 30 : 80, Math.min(600, Math.round(wd))) : b.width;
  const nh = h ? Math.max(30, Math.min(600, Math.round(h))) : b.height;
  // idle grows/shrinks from a fixed right edge (kept on the window so DPI rounding can't make it creep)
  if (w.widgetName === 'idle' && w.anchorRight == null) w.anchorRight = b.x + b.width;
  const x = w.widgetName === 'idle' ? w.anchorRight - nw : b.x;
  if (b.height !== nh || b.width !== nw) { w.setBounds({ x, y: b.y, width: nw, height: nh }); }
});

function resetWidgetPositions() {
  settings.widgetPos = {}; saveSettings();
  for (const [name, w] of Object.entries(widgets)) {
    if (w.isDestroyed()) continue;
    const [ww, hh] = w.getSize();
    const p = defaultPos(name, ww, hh);
    w.setBounds({ x: p.x, y: p.y, width: ww, height: hh });
  }
}

function meetingOnScreen(t) {
  return win && win.isVisible() && !win.isMinimized() && win.isFocused() && activeId === t.id;
}

// Windows lets the taskbar (also "always on top") cover our widgets after it is clicked,
// so while a widget is showing we keep re-asserting that it is the top-most window.
setInterval(() => {
  for (const w of Object.values(widgets)) {
    if (!w || w.isDestroyed() || !w.isVisible() || drags.has(w.id)) continue;
    w.setAlwaysOnTop(true, 'screen-saver');
    w.moveTop();
  }
}, 1000);

// ---------------------------------------------------------------- idle timer
// Counts how long the PC has had no keyboard or mouse input (Windows' last-input time). It counts
// down from idleMinutes (green > 3 min left, yellow > 1 min, red in the last minute) and then keeps
// counting idle time instead of starting over. Windows' last-input time can be reset by a single
// event that isn't the user (another app, a pen or sensor driver), which made the old standalone
// timer start again at 5:00; with idleIgnoreBlips idle only ends when input is seen on 3 checks spanning at least 2 s (within 6 s).
let idleRaw = () => powerMonitor.getSystemIdleTime();
const idle = { start: 0, hits: [], dismissed: false, visible: false };
function idleInfo(now = Date.now()) {
  const total = Math.max(1, Number(settings.idleMinutes) || 5) * 60;
  const elapsed = idle.start ? Math.max(0, Math.floor((now - idle.start) / 1000)) : 0;
  const remaining = total - elapsed;
  const state = remaining > 180 ? 'green' : remaining > 60 ? 'yellow' : remaining > 0 ? 'red' : 'over';
  return { elapsed, remaining, total, state };
}
function idleTick() {
  const now = Date.now();
  let raw = 0; try { raw = idleRaw(); } catch {}
  idle.hits = idle.hits.filter((t) => now - t < 6000);
  if (raw <= 1) {
    if (idle.start) {
      idle.hits.push(now);
      if (!settings.idleIgnoreBlips || (idle.hits.length >= 3 && now - idle.hits[0] >= 1800)) { idle.start = 0; idle.hits = []; idle.dismissed = false; }
    }
  } else if (!idle.start) {
    idle.start = now - raw * 1000;
  }
  const info = idleInfo(now);
  const when = settings.idleShow === 'always' || (settings.idleShow === 'last' ? info.remaining <= 60 : info.elapsed >= 10);
  const visible = !!settings.idleEnabled && when && !idle.dismissed;
  const changed = visible !== idle.visible;
  idle.visible = visible;
  const scale = ({ small: 0.75, compact: 0.88, normal: 1, large: 1.2 })[settings.statusSize] || 0.88;
  const inBar = settings.idleDisplay === 'status';
  const payload = { ...info, visible, scale, inBar };
  const card = widgets.idle;
  if (card && !card.isDestroyed()) {
    // Status-bar mode still pops up the countdown card in the last minute so it can't be missed.
    if (visible && (!inBar || info.remaining <= 60)) { card.webContents.send('md:idle', payload); showWidget(card); }
    else if (card.isVisible()) card.hide();
  }
  const st = widgets.status;
  if (st && !st.isDestroyed()) st.webContents.send('md:idle', settings.idleDisplay === 'status' ? payload : { visible: false });
  if (changed) updateWidgets();
}
ipcMain.on('md:idle-dismiss', () => { idle.dismissed = true; idleTick(); });   // no longer sent by the widget (v2.5.2: click switches views)

// ---------------------------------------------------------------- taskbar status (Windows)
// Red taskbar button while your mic is on, amber when you talk while muted, plus a small
// badge and Mute / Open buttons on the taskbar thumbnail.
let lastTaskbarKey = '';
function updateTaskbar(calls, live, talkingMuted) {
  if (!win || win.isDestroyed()) return;
  const on = settings.taskbarStatus;
  const state = !on || !calls.length ? 'none' : talkingMuted.length ? 'warn' : live.length ? 'live' : 'muted';
  const primary = talkingMuted[0] || live[0] || calls.find((t) => t.id === activeId) || calls[0] || null;
  const key = `${state}|${primary ? primary.id : ''}|${win.isVisible()}`;
  if (key === lastTaskbarKey) return;
  lastTaskbarKey = key;
  const badge = { live: 'badge-live.png', muted: 'badge-muted.png', warn: 'badge-warn.png' }[state];
  const label = { live: 'In a meeting — microphone ON', muted: 'In a meeting — muted', warn: 'You are muted and talking' }[state] || '';
  if (process.platform === 'win32') win.setOverlayIcon(badge ? nativeImage.createFromPath(asset(badge)) : null, label);
  if (state === 'live') win.setProgressBar(1, { mode: 'error' });
  else if (state === 'warn') win.setProgressBar(1, { mode: 'paused' });
  else win.setProgressBar(-1);
  if (process.platform === 'win32') {
    const hk = settings.muteHotkey.replace('CommandOrControl', 'Ctrl');
    const buttons = !on || !primary ? [] : [
      { tooltip: primary.state.muted ? `Unmute — ${tabTitle(primary)} (${hk})` : `Mute — ${tabTitle(primary)} (${hk})`,
        icon: nativeImage.createFromPath(asset(primary.state.muted ? 'thumb-mic-off.png' : 'thumb-mic.png')),
        click: () => setMute(primary, !primary.state.muted) },
      { tooltip: 'Open this meeting', icon: nativeImage.createFromPath(asset('thumb-open.png')),
        click: () => { bringToFront(); activateTab(primary.id); } },
    ];
    try { win.setThumbarButtons(buttons); } catch {}
  }
}

// Right-click menu of the taskbar button: works even when MeetDesk is in the background.
function setJumpList() {
  if (process.platform !== 'win32') return;
  try {
    app.setUserTasks([
      { program: process.execPath, arguments: '--toggle-mute', iconPath: process.execPath, iconIndex: 0, title: 'Mute / unmute my mic', description: 'Mute every live meeting, or unmute the current one' },
      { program: process.execPath, arguments: '--mute-all', iconPath: process.execPath, iconIndex: 0, title: 'Mute all meetings', description: 'Mute your mic in every meeting' },
    ]);
  } catch {}
}

let lastTrayKey = '';
function updateWidgets() {
  const calls = callTabs();
  const live = calls.filter((t) => !t.state.muted);
  const talkingMuted = calls.filter((t) => t.state.talkingMuted);
  const away = calls.filter((t) => !meetingOnScreen(t));

  // Meeting status widget
  const status = widgets.status;
  if (status && !status.isDestroyed()) {
    let show = false;
    switch (settings.statusMode) {
      case 'always': show = calls.length > 0; break;
      case 'away': show = away.length > 0; break;
      case 'live': show = live.some((t) => !meetingOnScreen(t)); break;
      default: show = false;
    }
    if (settings.swmEnabled && talkingMuted.length) show = true;
    if (idle.visible && settings.idleDisplay === 'status') show = true;   // the idle timer lives in the status bar
    const ordered = [...talkingMuted, ...live, ...calls].filter((t, i, a) => a.indexOf(t) === i);
    status.webContents.send('md:status', {
      calls: ordered.map((t) => ({ id: t.id, title: tabTitle(t), muted: t.state.muted, talkingMuted: t.state.talkingMuted, audioMuted: t.audioMuted, provider: t.provider,
        speakers: settings.speakersEnabled ? t.speakers.map((s) => ({ name: s.name, avatar: s.avatar })) : [] })),
      hotkey: settings.muteHotkey.replace('CommandOrControl', 'Ctrl'),
      scale: ({ small: 0.75, compact: 0.88, normal: 1, large: 1.2 })[settings.statusSize] || 0.88,
    });
    if (show) showWidget(status);
    else if (status.isVisible()) status.hide();
  }

  // Separate "Speaking" widget (off by default: the status bar shows the speaker now)
  const sp = widgets.speakers;
  if (sp && !sp.isDestroyed()) {
    const mode = settings.speakerWidget;
    const source = mode === 'always' ? calls : mode === 'away' ? away : [];
    const people = settings.speakersEnabled ? source.flatMap((t) => t.speakers.map((s) => ({ ...s, meeting: tabTitle(t), multi: calls.length > 1 }))) : [];
    sp.webContents.send('md:speakers', people);
    if (people.length) showWidget(sp);
    else if (sp.isVisible()) sp.hide();
  }

  // Tray, taskbar badge, window title
  const trayKey = `${live.length}|${calls.length}`;
  if (tray && trayKey !== lastTrayKey) {
    tray.setImage(live.length ? trayCallImage(true) : calls.length ? trayCallImage(false) : trayIdleImage());
    tray.setToolTip(live.length ? `MeetDesk — MIC IS LIVE (${live.map(tabTitle).join(', ')})`
      : calls.length ? `MeetDesk — in ${calls.length} meeting(s), muted` : 'MeetDesk');
    buildTrayMenu();
    lastTrayKey = trayKey;
  }
  updateTaskbar(calls, live, talkingMuted);
  if (win && !win.isDestroyed()) {
    win.setTitle(live.length ? '🔴 MIC LIVE — MeetDesk' : calls.length ? 'In meeting (muted) — MeetDesk' : 'MeetDesk');
  }
}

function buildTrayMenu() {
  if (!tray) return;
  const live = tabs.filter(isLive).length;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show MeetDesk', click: showWindow },
    { label: 'Mute all meetings', enabled: !!live, click: muteAll },
    { label: `Mute / unmute hotkey: ${settings.muteHotkey.replace('CommandOrControl', 'Ctrl')}`, enabled: false },
    { type: 'separator' },
    { label: 'Settings…', click: openSettings },
    { label: 'Reset widget positions', click: resetWidgetPositions },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
}

// ---------------------------------------------------------------- settings window
function openSettings(section) {
  section = typeof section === 'string' ? section : null;
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); if (section) settingsWin.webContents.send('md:settings-section', section); return; }
  settingsWin = new BrowserWindow({
    width: 760, height: 760, minWidth: 600, minHeight: 500, title: 'MeetDesk settings', icon: currentIcon(),
    backgroundColor: '#1b1c1e', autoHideMenuBar: true, parent: undefined,
    webPreferences: { preload: path.join(__dirname, 'preload-ui.js') },
  });
  settingsWin.setMenu(null);
  settingsWin.loadFile(uiFile('settings.html'), section ? { query: { s: section } } : undefined);
  settingsWin.on('closed', () => { settingsWin = null; });
}

function publicSettings() {
  return {
    ...settings,
    startWithWindows: app.getLoginItemSettings().openAtLogin,
    installed: isInstalled(),
    canInstall: process.platform === 'win32' && app.isPackaged,
    installDir: installDir(),
    version: app.getVersion(),
  };
}

function registerHotkey(acc) {
  globalShortcut.unregisterAll();
  try { return globalShortcut.register(acc, toggleMuteHotkey); } catch { return false; }
}

ipcMain.handle('md:get-settings', () => publicSettings());
ipcMain.handle('md:set-setting', (_e, key, value) => {
  if (key === 'startWithWindows') { app.setLoginItemSettings({ openAtLogin: !!value }); return { ok: true }; }
  if (!(key in DEFAULTS) || ['saved', 'noKrisp', 'widgetPos', 'installPrompted'].includes(key)) return { ok: false, message: 'Unknown setting' };
  if (key === 'taskbarStatus') lastTaskbarKey = '';
  if (key === 'muteHotkey') {
    lastTaskbarKey = '';
    const old = settings.muteHotkey;
    if (!registerHotkey(value)) { registerHotkey(old); return { ok: false, message: 'That shortcut is not available (another app may be using it).' }; }
  }
  settings[key] = value;
  saveSettings();
  if (['swmEnabled', 'swmSensitivity', 'speakersEnabled', 'captionsHideInMeeting', 'popoutFullQuality', 'focusHideDelay'].includes(key)) broadcastConfig();
  if (key.startsWith('idle')) { idle.dismissed = false; setImmediate(idleTick); }
  if (key === 'useSiteIcon') { if (value) fetchSiteIcon(true); else applyIcon(); }
  if (key === 'captionsFontSize' || key === 'captionsLines') { const t = tabById(captionsTabId); widgets.captions?.webContents.send('md:captions', { title: t ? tabTitle(t) : '', blocks: t ? t.captions : [], fontSize: settings.captionsFontSize, lines: settings.captionsLines }); }
  updateWidgets(); buildTrayMenu();
  return { ok: true };
});
ipcMain.handle('md:choose-icon', async () => {
  const r = await dialog.showOpenDialog(settingsWin || win, { title: 'Choose an app icon', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'ico', 'jpg', 'jpeg'] }] });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const img = nativeImage.createFromPath(r.filePaths[0]);
  if (img.isEmpty()) return { ok: false, message: 'That image could not be read. Try a PNG.' };
  const dest = path.join(app.getPath('userData'), 'custom-icon.png');
  fs.writeFileSync(dest, img.resize({ width: 256, height: 256, quality: 'best' }).toPNG());
  settings.appIconPath = dest; saveSettings(); applyIcon();
  return { ok: true, preview: img.resize({ width: 64, height: 64 }).toDataURL() };
});
ipcMain.handle('md:reset-icon', () => { settings.appIconPath = ''; saveSettings(); applyIcon(); return { ok: true }; });
ipcMain.handle('md:icon-preview', () => currentIcon().resize({ width: 64, height: 64 }).toDataURL());
ipcMain.handle('md:install', async () => { const r = await installApp(); finishInstall(r); return r; });
ipcMain.handle('md:create-shortcuts', () => ({ ok: writeShortcuts(process.execPath) }));
ipcMain.on('md:reset-widgets', resetWidgetPositions);
ipcMain.on('md:open-settings', (_e, section) => openSettings(section));

// ---------------------------------------------------------------- shell / home IPC
ipcMain.on('md:new-tab', (_e, input, title) => newTab(normalizeInput(input), { title }));
ipcMain.on('md:activate', (_e, id) => activateTab(id));
ipcMain.on('md:reorder', (_e, ids) => {
  if (!Array.isArray(ids)) return;
  const home = tabs.filter((t) => t.kind === 'home');
  const rest = ids.map(tabById).filter((t) => t && t.kind !== 'home');
  const missing = tabs.filter((t) => t.kind !== 'home' && !rest.includes(t));
  tabs = [...home, ...rest, ...missing];
  sendTabs();
});
ipcMain.on('md:close', (_e, id) => closeTab(id));
ipcMain.on('md:toggle-mute', (_e, id) => { const t = tabById(id); t && setMute(t, !t.state.muted); });
ipcMain.on('md:toggle-audio', (_e, id) => toggleTabAudio(tabById(id)));
ipcMain.on('md:rename', (_e, id, name) => { const t = tabById(id); if (t && t.kind !== 'home') { t.customTitle = (name || '').trim().slice(0, 60) || null; sendTabs(); updateWidgets(); } });
ipcMain.on('md:mute-all', muteAll);
ipcMain.on('md:captions-toggle', () => toggleCaptions(tabById(activeId)));
ipcMain.on('md:captions-close', () => setCaptionsWindow(false));
ipcMain.on('md:captions-font', (_e, d) => {
  settings.captionsFontSize = Math.max(12, Math.min(40, settings.captionsFontSize + d)); saveSettings();
  const t = tabById(captionsTabId);
  widgets.captions?.webContents.send('md:captions', { title: t ? tabTitle(t) : '', blocks: t ? t.captions : [], fontSize: settings.captionsFontSize, lines: settings.captionsLines });
});
ipcMain.on('md:focus-toggle', () => { const t = tabById(activeId); t && t.provider === 'meet' && t.view.webContents.send('call:focus', 'toggle'); });
ipcMain.on('md:invite-claude', () => inviteClaude(tabById(activeId)));
ipcMain.on('md:open-calendar', () => {
  const t = tabs.find((x) => x.provider === 'calendar');
  t ? activateTab(t.id) : newTab(CALENDAR_URL, { title: 'Calendar' });
});
ipcMain.on('md:status-toggle-mic', (_e, id) => { const t = tabById(id); t && setMute(t, !t.state.muted); });
ipcMain.on('md:status-show', (_e, id) => {
  bringToFront();
  const t = (id && tabById(id)) || tabs.find(isLive) || callTabs()[0];
  if (t) activateTab(t.id);
});
ipcMain.on('md:tab-menu', (_e, id) => {
  const t = tabById(id);
  if (!t || t.kind === 'home') return;
  Menu.buildFromTemplate([
    { label: 'Rename tab…', click: () => win.webContents.send('md:start-rename', id) },
    ...(t.customTitle ? [{ label: 'Reset name', click: () => { t.customTitle = null; sendTabs(); } }] : []),
    { type: 'separator' },
    { label: t.audioMuted ? 'Unmute meeting audio' : 'Mute meeting audio', accelerator: 'Ctrl+Shift+A', click: () => toggleTabAudio(t) },
    { label: t.state.muted ? 'Unmute my microphone' : 'Mute my microphone', enabled: t.state.inCall, click: () => setMute(t, !t.state.muted) },
    { type: 'separator' },
    { label: 'Never use Krisp in this meeting', type: 'checkbox', checked: noKrispFor(t.key), enabled: !!t.key, click: () => setNoKrisp(t.key, !noKrispFor(t.key)) },
    { type: 'separator' },
    { label: 'Save to my meetings', click: () => saveMeeting(tabTitle(t), t.view.webContents.getURL()) },
    { label: 'Copy meeting link', click: () => clipboard.writeText(t.view.webContents.getURL()) },
    { label: 'Invite Claude to this meeting', click: () => inviteClaude(t) },
    { type: 'separator' },
    { label: 'Reload', click: () => t.view.webContents.reload() },
    { label: 'Close tab', click: () => closeTab(id) },
  ]).popup({ window: win });
});
ipcMain.handle('md:get-hotkey', () => settings.muteHotkey.replace('CommandOrControl', 'Ctrl'));

// Saved meetings + calendar data for the home page
function saveMeeting(name, url) {
  url = normalizeInput(url);
  if (!settings.saved.some((s) => s.url === url)) {
    settings.saved.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: (name || url).slice(0, 80), url });
    saveSettings();
  }
  pushHome();
  win?.webContents.send('md:toast', `Saved "${name}" to your meetings.`);
}
ipcMain.on('md:save-meeting', (_e, name, url) => saveMeeting(name, url));
ipcMain.on('md:remove-saved', (_e, id) => { settings.saved = settings.saved.filter((s) => s.id !== id); saveSettings(); pushHome(); });
ipcMain.on('md:rename-saved', (_e, id, name) => { const s = settings.saved.find((x) => x.id === id); if (s && name) { s.name = name.slice(0, 80); saveSettings(); pushHome(); } });
ipcMain.on('md:saved-nokrisp', (_e, id) => { const s = settings.saved.find((x) => x.id === id); const k = s && meetingKey(s.url); setNoKrisp(k, !noKrispFor(k)); });
ipcMain.handle('md:home-data', () => homeData());

function homeData() {
  return { saved: settings.saved.map((s) => { const k = meetingKey(s.url); return { ...s, canNoKrisp: !!k, noKrisp: noKrispFor(k) }; }), hotkey: settings.muteHotkey.replace('CommandOrControl', 'Ctrl') };
}
function pushHome() {
  const home = tabs.find((t) => t.kind === 'home');
  home && home.view.webContents.send('md:home-update', homeData());
}

// ---------------------------------------------------------------- lifecycle
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--toggle-mute')) { toggleMuteHotkey(); return; }
    if (argv.includes('--mute-all')) { muteAll(); return; }
    showWindow();
    argv.filter((a) => /^https?:\/\//.test(a) && isAllowed(a)).forEach((a) => newTab(normalizeInput(a)));
  });

  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
    loadSettings();
    setupSession();
    if (process.env.MEETDESK_TEST) require(process.env.MEETDESK_TEST === 'nokrisp' ? './test/nokrisp' : './test/harness')({ setNoKrisp, meetingKey, get tabs() { return tabs; }, widgets, newTab, setMute, toggleMuteHotkey, toggleCaptions, toggleTabAudio, activateTab, updateWidgets, homeData, fetchSiteIcon, toggleCaptions, openSettings, normalizeInput, idleTick, idleInfo, setIdleRaw: (fn) => { idleRaw = fn; }, get settingsWin() { return settingsWin; }, get win() { return win; }, settings, PARTITION });
    createWindow();
    createWidget('status', 'status.html', { width: 300, height: 40 });
    createWidget('speakers', 'speakers.html', { width: 260, height: 60 });
    createWidget('idle', 'idle.html', { width: 220, height: 136 });
    setInterval(idleTick, 1000);
    createWidget('captions', 'captions.html', { width: 720, height: 170, resizable: true, transparent: false, focusable: true, minW: 320, minH: 90 });
    tray = new Tray(trayIdleImage());
    tray.on('click', showWindow);
    buildTrayMenu();
    applyIcon();
    if (!registerHotkey(settings.muteHotkey)) console.warn('Could not register hotkey', settings.muteHotkey);
    fetchSiteIcon();
    setJumpList();
    updateWidgets();
  });

  app.on('before-quit', () => { quitting = true; if (saveTimer) saveSettingsNow(); });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => app.quit());
}
