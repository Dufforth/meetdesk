// Runs inside meeting pages (Google Meet, Zoom web client, Teams web) and their frames.
// Reports call/mic state to MeetDesk and powers: talking-while-muted alert, active speakers,
// floating captions and the focus view for shared screens.
const { ipcRenderer, contextBridge, webFrame } = require('electron');

const isTop = window === window.top;
const host = location.hostname;
const provider = host === 'meet.google.com' ? 'meet'
  : /(^|\.)zoom\.(us|com)$/.test(host) ? 'zoom'
  : /(^|\.)teams\.(microsoft|live)\.com$|(^|\.)teams\.cloud\.microsoft$/.test(host) ? 'teams'
  : 'web';

// The pop-out window (about:blank opened by the meeting page) is driven from its opener.
const isPopout = location.protocol === 'about:' && !!window.opener;
if (!isPopout && (isTop || provider !== 'web')) init();

function init() {
  // ------------------------------------------------ "No Krisp" meetings (main world, before the page runs)
  // Synchronous on purpose: the page can ask for the microphone before an async answer arrives.
  let noKrisp = null;
  try { noKrisp = ipcRenderer.sendSync('call:nokrisp', location.href, isTop); } catch {}
  if (noKrisp) {
    const fn = require('./preload-nokrisp.js');
    try { contextBridge.executeInMainWorld({ func: fn, args: [noKrisp] }); }
    catch { webFrame.executeJavaScript(`(${fn})(${JSON.stringify(noKrisp)})`); }
  }

  // ------------------------------------------------ mic track hook (main world)
  const hook = () => {
    if (window.__mdHooked || !navigator.mediaDevices) return;
    window.__mdHooked = true;
    const tracks = new Set();
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      const s = await orig(c);
      for (const t of s.getAudioTracks()) tracks.add(t);
      return s;
    };
    setInterval(() => {
      let live = false, any = false, deviceId = null;
      for (const t of tracks) {
        if (t.readyState === 'ended') { tracks.delete(t); continue; }
        any = true;
        if (t.enabled && !t.muted) live = true;
        try { deviceId = t.getSettings().deviceId || deviceId; } catch {}
      }
      window.postMessage({ __md: 'tracks', live, any, deviceId }, '*');
    }, 600);
  };
  try {
    if (contextBridge.executeInMainWorld) contextBridge.executeInMainWorld({ func: hook });
    else webFrame.executeJavaScript(`(${hook})()`);
  } catch { try { webFrame.executeJavaScript(`(${hook})()`); } catch {} }

  const tracks = { live: false, any: false, deviceId: null };
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data) return;
    if (e.data.__md === 'tracks') Object.assign(tracks, e.data);
    if (noKrisp && e.data.__md === 'notice') ipcRenderer.send('call:notice', String(e.data.text));
  });

  let cfg = { swmEnabled: true, swmSensitivity: 5, speakersEnabled: true, captionsHide: false, popoutFullQuality: true, focusHideDelay: 2.5 };
  ipcRenderer.invoke('call:get-config').then((c) => { cfg = { ...cfg, ...c }; applyCaptionHide(); }).catch(() => {});
  ipcRenderer.on('call:config', (_e, c) => { cfg = { ...cfg, ...c }; applyCaptionHide(); if (!cfg.speakersEnabled) stopSpeakers(); });

  const q = (sel) => document.querySelector(sel);
  const qa = (sel) => [...document.querySelectorAll(sel)];
  const visible = (el) => !!el && (el.offsetParent !== null || el.getClientRects().length > 0);
  const label = (el) => `${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-tooltip') || ''} ${el.getAttribute('title') || ''}`;

  // ------------------------------------------------ provider adapters
  const MIC_RE = /micr[oó]fono|microphone|mikrofon|microfone|microfono|micro\b|マイク|麦克风|마이크/i;
  const CAM_RE = /c[aá]mara|camera|câmera|kamera|caméra|カメラ|摄像头|카메라/i;
  const LEAVE_RE = /leave call|salir de la llamada|abandonar la llamada|sair da chamada|anruf verlassen|quitter l'appel|lascia la chiamata|通話から退出|退出通话|통화에서 나가기/i;

  const adapters = {
    meet: {
      mic() {
        const btns = qa('[data-is-muted]').filter(visible);
        return btns.find((b) => MIC_RE.test(label(b)) && !CAM_RE.test(label(b))) || btns.find((b) => !CAM_RE.test(label(b))) || null;
      },
      muted: (b) => b.getAttribute('data-is-muted') === 'true',
      leave: () => q('[jsname="CQylAd"]') || qa('button[aria-label], [role="button"][aria-label]').find((b) => LEAVE_RE.test(b.getAttribute('aria-label'))),
    },
    zoom: {
      mic() {
        return qa('button[aria-label]').filter(visible).find((b) => /^(un)?mute( my microphone)?\b|silenciar|reactivar audio|activar audio/i.test(b.getAttribute('aria-label').trim())) || null;
      },
      muted: (b) => /unmute|reactivar|activar audio/i.test(b.getAttribute('aria-label')),
      leave: () => q('.footer__leave-btn, button[aria-label="Leave"], button[aria-label="Salir"]') || qa('button[aria-label]').find((b) => /^(leave|end)( meeting)?$|^salir$/i.test(b.getAttribute('aria-label').trim())),
    },
    teams: {
      // Not verified on a real Teams call yet: mic-debug.json in the app data folder logs what the page shows.
      mic() {
        const d = q('#microphone-button, [data-tid="microphone-button"], button[data-inp="microphone-button"], [data-tid="toggle-mute"]');
        if (d && visible(d)) return d;
        return qa('button[aria-label], button[title]').filter(visible)
          .find((b) => /\b(un)?mute\b|\bmic\b|micr[oó]fono|silenciar|reactivar/i.test(label(b)) && !CAM_RE.test(label(b)) && !/speaker|altavoz|everyone|todos|participant/i.test(label(b))) || d || null;
      },
      muted(b) {
        const st = (b.getAttribute('data-state') || '').toLowerCase();
        if (/unmuted|^mic$|(^|-)on$/.test(st)) return false;
        if (/muted|off|disabled/.test(st)) return true;
        const l = label(b);
        if (/\bunmute\b|reactivar|^\s*activar|turn on (the )?mic/i.test(l)) return true;    // the button offers to unmute → muted
        if (/\bmute\b|silenciar|desactivar|turn off (the )?mic/i.test(l)) return false;
        return !tracks.live;
      },
      leave: () => q('#hangup-button, [data-tid="hangup-main-btn"], [data-tid="call-hangup"], [data-tid="hangup-leave-button"]'),
    },
  };
  const ad = adapters[provider];

  // ------------------------------------------------ talking-while-muted meter
  let meter = null, meterStarting = false, meterFailedAt = 0, loud = 0, talkingUntil = 0;
  async function startMeter() {
    if (meter || meterStarting || Date.now() - meterFailedAt < 30000) return;
    // This world isn't covered by the No Krisp hook: only open the exact mic the meeting is using.
    if (noKrisp && !tracks.deviceId) return;
    meterStarting = true;
    try {
      const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: false };
      if (tracks.deviceId) audio.deviceId = noKrisp ? { exact: tracks.deviceId } : { ideal: tracks.deviceId };
      const s = await navigator.mediaDevices.getUserMedia({ audio });
      const ctx = new AudioContext();
      const an = ctx.createAnalyser(); an.fftSize = 1024;
      ctx.createMediaStreamSource(s).connect(an);
      const buf = new Float32Array(an.fftSize);
      const timer = setInterval(() => {
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        an.getFloatTimeDomainData(buf);
        let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        const rms = Math.sqrt(sum / buf.length);
        const thr = 0.04 * Math.pow(0.72, (cfg.swmSensitivity || 5) - 1);
        loud = rms > thr ? Math.min(loud + 1, 10) : Math.max(loud - 1, 0);
        if (loud >= 4) talkingUntil = Date.now() + 2500;
      }, 100);
      meter = { s, ctx, timer };
    } catch { meterFailedAt = Date.now(); }
    finally { meterStarting = false; }
  }
  function stopMeter() {
    if (!meter) return;
    clearInterval(meter.timer);
    meter.s.getTracks().forEach((t) => t.stop());
    meter.ctx.close().catch(() => {});
    meter = null; loud = 0; talkingUntil = 0;
  }

  // ------------------------------------------------ state reporting
  let last = '', lastSent = 0;
  function readState() {
    let mic = null, inCall = false, muted = true;
    if (ad) {
      mic = ad.mic();
      const leave = ad.leave();
      inCall = !!leave || (provider !== 'meet' && !!mic && tracks.any);
      muted = mic ? ad.muted(mic) : !tracks.live;
    } else {
      inCall = tracks.any;
      muted = !tracks.live;
    }
    const hasMicButton = !!mic;
    if (cfg.swmEnabled && inCall && muted && (hasMicButton || !ad)) startMeter(); else stopMeter();
    return {
      inCall, muted, hasMicButton,
      talkingMuted: inCall && muted && Date.now() < talkingUntil,
      presenting: provider === 'meet' && isTop && inCall ? !!lastPresenting : false,
      captionsOn: provider === 'meet' && isTop ? !!captionRegion() : false,
      focusActive: !!focus.active,
    };
  }
  // Teams mic detection is unverified on real calls: log what the page shows when the state changes
  // (written to mic-debug.json in the app data folder, last 20 entries).
  function micDebug(s) {
    try {
      const attrs = (b) => ({ tag: b.tagName, id: b.id, tid: b.getAttribute('data-tid'), state: b.getAttribute('data-state'),
        aria: b.getAttribute('aria-label'), title: b.getAttribute('title'), pressed: b.getAttribute('aria-pressed'), visible: visible(b) });
      const cands = qa('button, [role="button"]').filter((b) => /mic|mute|micr|silenc|audio/i.test(`${b.id} ${b.getAttribute('data-tid') || ''} ${label(b)}`)).slice(0, 12).map(attrs);
      const m = ad.mic();
      ipcRenderer.send('call:mic-debug', { at: new Date().toISOString(), url: location.pathname, top: isTop, state: s, chosen: m ? attrs(m) : null, tracks: { ...tracks }, candidates: cands });
    } catch {}
  }
  function report(force) {
    const s = readState();
    const key = JSON.stringify(s);
    if (provider === 'teams' && key !== last && (s.inCall || s.hasMicButton)) micDebug(s);
    const relevant = isTop || s.inCall || s.hasMicButton;
    if (!relevant && !force) return;
    if (force || key !== last || Date.now() - lastSent > 2500) {
      last = key; lastSent = Date.now();
      ipcRenderer.send('call:state', s);
    }
  }

  ipcRenderer.on('call:set-mute', (_e, mute) => {
    const mic = ad && ad.mic();
    if (!mic) return;
    if (ad.muted(mic) !== mute) mic.click();
    setTimeout(() => report(true), 150);
    setTimeout(() => report(true), 700);
  });

  let pending = null;
  const kick = () => { if (!pending) pending = setTimeout(() => { pending = null; report(false); meetExtras(); }, 200); };
  window.addEventListener('DOMContentLoaded', () => {
    new MutationObserver(kick).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-is-muted', 'aria-label', 'data-state'] });
    report(true);
  });
  setInterval(() => { report(false); meetExtras(); }, 600);
  window.addEventListener('beforeunload', () => { stopMeter(); ipcRenderer.send('call:state', { inCall: false, muted: true, hasMicButton: false }); });

  // ================================================ Google Meet extras (top frame only)
  let lastPresenting = false, extrasAt = 0;
  function meetExtras() {
    if (provider !== 'meet' || !isTop || !document.body) return;
    if (Date.now() - extrasAt < 300) return;
    extrasAt = Date.now();
    speakersTick();
    captionsTick();
    const inCall = !!adapters.meet.leave();
    const p = inCall ? findPresentation() : null;
    lastPresenting = !!p;
    try { focusTick(p, inCall); } catch (e) { console.error('[md] popout error', e && e.stack || e); }
  }

  // ------------------------------------------------ participants (structure taken from the live Meet page)
  // Each person is a tile [data-participant-id]. Its name is a span.notranslate (also in the
  // "More options for <name>" button), and [jsname="QgSmzd"] is the speaking indicator, which
  // carries the class "gjg47c" while that person is silent.
  const SILENT_CLASS = 'gjg47c';
  function tiles() {
    const all = qa('[data-participant-id]');
    return all.filter((t) => !t.parentElement || !t.parentElement.closest('[data-participant-id]'));
  }
  function tileName(tile) {
    for (const sp of tile.querySelectorAll('span.notranslate')) {
      if (sp.closest('[aria-hidden="true"], button')) continue;
      const t = (sp.textContent || '').trim();
      if (t && t.length <= 80) return t;
    }
    for (const b of tile.querySelectorAll('button[aria-label]')) {
      const m = /^(?:More options for|Más opciones para|Mais opções para|Plus d'options pour|Weitere Optionen für)\s+(.+)$/i.exec(b.getAttribute('aria-label'));
      if (m) return m[1].trim();
    }
    return '';
  }
  function tileAvatar(tile) {
    const imgs = [...tile.querySelectorAll('img[src*="googleusercontent"]')];
    const big = imgs.find((i) => /=s1[0-9]{2}|=s[2-9][0-9]{2}/.test(i.src)) || imgs[0];
    return big ? big.src : null;
  }
  const indicatorOf = (tile) => tile.querySelector('[jsname="QgSmzd"], [jscontroller="YQvg8b"]');

  // ------------------------------------------------ active speakers
  let lastSpeakers = '';
  const speakingSince = new Map();
  function stopSpeakers() {
    speakingSince.clear();
    if (lastSpeakers !== '[]') { lastSpeakers = '[]'; ipcRenderer.send('call:speakers', []); }
  }
  function speakersTick() {
    if (!cfg.speakersEnabled || !adapters.meet.leave()) { stopSpeakers(); return; }
    const list = tiles().map((t) => ({ t, ind: indicatorOf(t) })).filter((x) => x.ind);
    const anySilentClass = list.some((x) => x.ind.classList.contains(SILENT_CLASS));
    // Fallback if Google renames the class: the most common indicator class = silent.
    let common = null;
    if (!anySilentClass && list.length > 2) {
      const counts = {};
      for (const x of list) counts[x.ind.className] = (counts[x.ind.className] || 0) + 1;
      common = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    }
    const now = Date.now();
    const out = [];
    const seen = new Set();
    for (const { t, ind } of list) {
      const id = t.getAttribute('data-participant-id');
      if (seen.has(id)) continue;
      seen.add(id);
      const speaking = anySilentClass ? !ind.classList.contains(SILENT_CLASS) : common ? ind.className !== common : false;
      if (speaking) speakingSince.set(id, now);
      if (!(speakingSince.has(id) && now - speakingSince.get(id) < 1200)) continue;
      const name = tileName(t);
      if (PRESENT_RE.test(name)) continue;
      out.push({ id, name: name || 'Participant', avatar: tileAvatar(t) });
    }
    const key = JSON.stringify(out.map((o) => [o.id, o.name, o.avatar]));
    if (key !== lastSpeakers) { lastSpeakers = key; ipcRenderer.send('call:speakers', out); }
  }

  // ------------------------------------------------ captions → floating window
  // Turning captions on adds [role=region][aria-label="Captions"] inside a box pinned above the
  // controls. The bottom-bar button now opens a "Captions and translation" menu, so we use
  // Meet's own shortcut (c) or an explicit "Turn on/off captions" button instead.
  const CAPTION_LABEL = /^(captions|subtítulos|legendas|sous-titres|untertitel|sottotitoli)$/i;
  const captionRegion = () => qa('[role="region"][aria-label]').find((r) => CAPTION_LABEL.test(r.getAttribute('aria-label').trim())) || null;
  function captionBox(region) {
    let e = region;
    for (let i = 0; i < 6 && e && e.parentElement; i++) {
      if ((e.parentElement.getAttribute('style') || '').includes('bottom')) return e;
      e = e.parentElement;
    }
    return region.parentElement || region;
  }
  function leafTexts(root) {
    const out = [];
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      const t = (n.nodeValue || '').trim();
      const p = n.parentElement;
      if (!t || !p || p.closest('button, [aria-hidden="true"], i, style, script')) continue;
      out.push({ t, el: p });
    }
    return out;
  }
  let lastCaptions = '';
  function captionsTick() {
    const region = captionRegion();
    applyCaptionHide(region);
    if (!region) { if (lastCaptions) { lastCaptions = ''; ipcRenderer.send('call:captions', []); } return; }
    const blocks = [];
    const imgs = [...region.querySelectorAll('img')];
    for (const img of imgs) {
      let block = img;
      while (block.parentElement && block.parentElement !== region && block.parentElement.querySelectorAll('img').length === 1) block = block.parentElement;
      const parts = leafTexts(block);
      if (!parts.length) continue;
      const name = parts.length > 1 ? parts[0].t : '';
      const text = (parts.length > 1 ? parts.slice(1) : parts).map((x) => x.t).join(' ').replace(/\s+/g, ' ');
      blocks.push({ name, text, avatar: img.src });
    }
    if (!imgs.length) {
      const text = leafTexts(region).map((x) => x.t).join(' ').trim();
      if (text) blocks.push({ name: '', text, avatar: null });
    }
    const recent = blocks.slice(-6);
    const key = JSON.stringify(recent);
    if (key !== lastCaptions) { lastCaptions = key; ipcRenderer.send('call:captions', recent); }
  }
  let hideStyle = null;
  function applyCaptionHide(region) {
    if (provider !== 'meet' || !isTop) return;
    if (!document.head) return;
    if (!hideStyle || !hideStyle.isConnected) {
      hideStyle = document.createElement('style');
      hideStyle.textContent = '[data-md-hide] { display: none !important; }';
      document.head.appendChild(hideStyle);
    }
    region = region === undefined ? captionRegion() : region;
    const box = region ? captionBox(region) : null;
    for (const el of qa('[data-md-hide]')) if (el !== box || !cfg.captionsHide) el.removeAttribute('data-md-hide');
    if (box && cfg.captionsHide) box.setAttribute('data-md-hide', '');
  }
  function captionButton(on) {
    const re = on ? /^(turn on captions|activar subtítulos|ativar legendas|activer les sous-titres|untertitel aktivieren)/i
                  : /^(turn off captions|desactivar subtítulos|desativar legendas|désactiver les sous-titres|untertitel deaktivieren)/i;
    return qa('button[aria-label], [role="button"][aria-label], [role="menuitem"][aria-label], [role="menuitemcheckbox"][aria-label], [role="switch"][aria-label]')
      .find((b) => re.test(b.getAttribute('aria-label').trim()));
  }
  function setCaptions(on, attempt = 0) {
    if (!!captionRegion() === on) return;
    const b = captionButton(on);
    if (b && attempt === 0) b.click(); else ipcRenderer.send('call:key', 'c');
    setTimeout(() => { if (!!captionRegion() !== on && attempt < 2) setCaptions(on, attempt + 1); report(true); }, 1500);
  }
  ipcRenderer.on('call:set-captions', (_e, on) => setCaptions(!!on));

  // ------------------------------------------------ focus view for shared screens
  const PRESENT_RE = /\(presentation\)|\(presentación\)|\(apresentação\)|\(présentation\)|is presenting|está presentando|está apresentando|presenting/i;
  const SELF_PRESENT_RE = /you('re| are) presenting|estás presentando|você está apresentando|\byou\b.*\(presentation\)|\(tú\).*\(presentación\)/i;
  const streams = new WeakMap();
  function streamOf(v) {
    if (v.srcObject) return v.srcObject;
    if (!streams.has(v) && v.captureStream) { try { streams.set(v, v.captureStream()); } catch {} }
    return streams.get(v) || null;
  }
  const area = (el) => { const r = el.getBoundingClientRect(); return r.width * r.height; };
  const liveVideos = (root) => [...root.querySelectorAll('video')].filter((v) => v.videoWidth > 0 && visible(v) && !v.closest('#md-focus-root'));
  function findPresentation() {
    // 1) a tile whose name says it is a presentation
    for (const t of tiles()) {
      const name = tileName(t);
      if (!PRESENT_RE.test(name) || SELF_PRESENT_RE.test(name)) continue;
      const v = liveVideos(t).sort((a, b) => area(b) - area(a))[0];
      if (v) return { video: v, name };
    }
    // 2) Meet says someone is presenting somewhere on the page → use the biggest video on screen
    const bodyText = document.body ? document.body.textContent || '' : '';
    if (!/is presenting|está presentando|está apresentando|présente/i.test(bodyText)) return null;
    const chip = qa('[aria-live], [role="status"], div, span').find((el) => el.childElementCount === 0 && /is presenting|está presentando|está apresentando|présente/i.test(el.textContent || '') && !SELF_PRESENT_RE.test(el.textContent || ''));
    if (chip) {
      const v = liveVideos(document).sort((a, b) => area(b) - area(a))[0];
      if (v) return { video: v, name: chip.textContent.trim() };
    }
    return null;
  }
  function largestVideo() {
    const v = liveVideos(document).sort((a, b) => area(b) - area(a))[0];
    if (!v) return null;
    const tile = v.closest('[data-participant-id]');
    return { video: v, name: (tile && tileName(tile)) || 'Pinned video' };
  }

  // ------------------------------------------------ pop-out window for shared screens
  // Like Firefox's "detach" video: the shared screen plays in its own normal window that can be
  // moved to any monitor, resized, maximised, put full screen or kept on top. The window is
  // opened with window.open('', 'md-popout') so it lives in this same page process and plays the
  // very same MediaStream Meet receives (no re-encoding). window.open returns null in this
  // isolated preload world, so the window is driven by a small engine in the page's main world:
  // we mark the source <video> with data-md-pop-src and talk to it with DOM CustomEvents
  // (md-pop-cmd in, md-pop-evt out; JSON strings so they cross worlds). The DOM is built with
  // createElement + style.cssText only: the about:blank window inherits Meet's CSP and Trusted Types.
  const popEngine = () => {
    if (window.__mdPop) return;
    window.__mdPop = true;
    const S = { win: null, video: null, label: null, bTop: null, bFit: null, timer: null, fit: 'contain', delay: 2.5 };
    const emit = (evt, extra) => document.dispatchEvent(new CustomEvent('md-pop-evt', { detail: JSON.stringify(Object.assign({ evt }, extra || {})) }));
    const isOpen = () => !!(S.win && !S.win.closed);
    const BTN = 'border:none;border-radius:16px;padding:6px 12px;background:#3c4043;color:#e8eaed;font:600 12px "Segoe UI",sans-serif;cursor:pointer;';
    const mk = (d, tag, css, text) => { const e = d.createElement(tag); if (css) e.style.cssText = css; if (text) e.textContent = text; return e; };
    const streamOf = (v) => {
      if (v.srcObject) return v.srcObject;
      if (!v.__mdStream && v.captureStream) { try { v.__mdStream = v.captureStream(); } catch (e) {} }
      return v.__mdStream || null;
    };
    function build() {
      const w = window.open('', 'md-popout');
      if (!w) return false;
      const d = w.document;
      if (!d.body) d.documentElement.appendChild(d.createElement('body'));
      while (d.body.firstChild) d.body.firstChild.remove();
      d.documentElement.style.cssText = 'height:100%;background:#000;';
      d.body.style.cssText = 'margin:0;height:100%;background:#000;overflow:hidden;cursor:default;';
      const video = mk(d, 'video', 'position:fixed;inset:0;width:100%;height:100%;object-fit:contain;background:#000;display:block;');
      video.autoplay = true; video.muted = true; video.playsInline = true;
      const bar = mk(d, 'div', 'position:fixed;top:12px;left:50%;transform:translateX(-50%);display:flex;gap:8px;align-items:center;background:rgba(32,33,36,.92);color:#e8eaed;font:13px "Segoe UI",sans-serif;padding:6px 6px 6px 14px;border-radius:20px;box-shadow:0 2px 10px rgba(0,0,0,.5);white-space:nowrap;transition:opacity .18s ease;opacity:1;z-index:2;');
      const label = mk(d, 'span', 'max-width:40vw;overflow:hidden;text-overflow:ellipsis;', 'Shared screen');
      const res = mk(d, 'span', 'color:#9aa0a6;font-size:11px;', '');
      res.title = 'Resolution Meet is sending';
      const bTop = mk(d, 'button', BTN, 'Keep on top');
      const bFit = mk(d, 'button', BTN, 'Fill window');
      const bFull = mk(d, 'button', BTN, 'Full screen');
      const bClose = mk(d, 'button', BTN.replace('background:#3c4043;color:#e8eaed', 'background:#8ab4f8;color:#202124'), 'Close');
      bTop.onclick = () => emit('ontop');
      bFull.onclick = () => emit('fullscreen');
      bClose.onclick = () => emit('close-click');
      video.ondblclick = () => emit('fullscreen');
      bFit.onclick = () => { S.fit = S.fit === 'contain' ? 'cover' : 'contain'; video.style.objectFit = S.fit; bFit.textContent = S.fit === 'contain' ? 'Fill window' : 'Fit whole screen'; };
      bar.append(label, res, bTop, bFit, bFull, bClose);
      d.body.append(video, bar);
      const show = () => {
        bar.style.opacity = '1'; bar.style.pointerEvents = 'auto'; d.body.style.cursor = 'default';
        clearTimeout(S.timer);
        S.timer = setTimeout(() => { bar.style.opacity = '0'; bar.style.pointerEvents = 'none'; d.body.style.cursor = 'none'; }, S.delay * 1000);
      };
      d.addEventListener('mousemove', show, true);
      d.addEventListener('keydown', (e) => { if (e.key === 'Escape') emit('exit-fullscreen'); }, true);
      Object.assign(S, { win: w, video, label, res, bTop, bFit, show });
      show();
      return true;
    }
    document.addEventListener('md-pop-cmd', (e) => {
      let c; try { c = JSON.parse(e.detail); } catch (x) { return; }
      if (c.cmd === 'show') {
        const v = document.querySelector('video[data-md-pop-src]');
        const s = v && streamOf(v);
        if (!s) { emit('failed', { why: 'no-stream' }); return; }
        S.delay = c.delay || 2.5;
        if (!isOpen() && !build()) { emit('failed', { why: 'no-window' }); return; }
        if (S.video.srcObject !== s) S.video.srcObject = s;
        S.video.play().catch(() => {});
        S.label.textContent = c.name || 'Shared screen';
        try { S.win.document.title = (c.name || 'Shared screen') + ' — MeetDesk'; } catch (x) {}
        emit('opened');
      } else if (c.cmd === 'close') {
        if (S.video) S.video.srcObject = null;
        if (isOpen()) { try { S.win.close(); } catch (x) {} }
        S.win = null; S.video = null;
      } else if (c.cmd === 'res' && S.res) {
        S.res.textContent = (c.w ? `${c.w}×${c.h}` : '') + (c.loading ? (c.w ? ' · ' : '') + 'loading full quality…' : '');
      } else if (c.cmd === 'ontop' && S.bTop) {
        S.bTop.textContent = c.on ? 'On top ✓' : 'Keep on top';
        S.bTop.style.background = c.on ? '#1e8e3e' : '#3c4043';
      }
    });
    setInterval(() => { if (S.win && S.win.closed) { S.win = null; S.video = null; emit('closed'); } }, 400);
  };
  if (provider === 'meet' && isTop) {
    try {
      if (contextBridge.executeInMainWorld) contextBridge.executeInMainWorld({ func: popEngine });
      else webFrame.executeJavaScript(`(${popEngine})()`);
    } catch { try { webFrame.executeJavaScript(`(${popEngine})()`); } catch {} }
  }

  const focus = { active: false, source: null, manual: false, dismissedFor: null, opened: false };
  const popCmd = (c) => document.dispatchEvent(new CustomEvent('md-pop-cmd', { detail: JSON.stringify(c) }));
  document.addEventListener('md-pop-evt', (e) => {
    let m; try { m = JSON.parse(e.detail); } catch { return; }
    if (m.evt === 'opened') focus.opened = true;
    else if (m.evt === 'failed') { focus.opened = false; focus.failWhy = m.why; }
    else if (m.evt === 'closed' || m.evt === 'close-click') { if (focus.active) exitFocus(true); }
    else if (m.evt === 'ontop' || m.evt === 'fullscreen' || m.evt === 'exit-fullscreen') ipcRenderer.send('call:popout', m.evt);
  });
  ipcRenderer.on('call:popout-state', (_e, s) => popCmd({ cmd: 'ontop', on: !!s.onTop }));

  // Point the main-world engine at this video and (re)open the window. Events fire synchronously.
  function bindSource(src) {
    for (const v of document.querySelectorAll('video[data-md-pop-src]')) if (v !== src.video) v.removeAttribute('data-md-pop-src');
    src.video.setAttribute('data-md-pop-src', '');
    focus.opened = false;
    popCmd({ cmd: 'show', name: src.name || 'Shared screen', delay: cfg.focusHideDelay || 2.5 });
    if (!focus.opened) return false;
    focus.source = src.video;
    return true;
  }
  function enterFocus(src, manual) {
    if (!bindSource(src)) {
      if (focus.failWhy === 'no-window') ipcRenderer.send('call:notice', 'MeetDesk could not open the pop-out window.');
      focus.dismissedFor = src.video;   // don't retry this video every tick
      return false;
    }
    focus.active = true; focus.manual = manual; focus.openedAt = Date.now(); focus.hdAt = 0;
    if (cfg.popoutFullQuality !== false) enlarge(focus.source);
    report(true);
    return true;
  }
  function exitFocus(userAction) {
    if (userAction) focus.dismissedFor = focus.source || 'manual';
    focus.active = false;
    popCmd({ cmd: 'close' });
    shrink();
    if (focus.source) focus.source.removeAttribute('data-md-pop-src');
    focus.source = null;
    report(true);
  }
  // Full quality: Meet sends a video at about the size it draws it (box × devicePixelRatio), so a
  // small presentation tile gives a small stream. While popped out we lay the source tile out at
  // 1920×1080 device pixels (fixed, scaled to fit Meet's view) so Meet asks for the full-resolution
  // stream, but keep it invisible (opacity 0, no clicks): the meeting itself no longer shows the
  // shared screen, only a note where it was. Removed when the pop-out closes.
  let bigStyle = null, bigNote = null;
  function clearBig() {
    for (const el of document.querySelectorAll('[data-md-big],[data-md-big-in]')) { el.removeAttribute('data-md-big'); el.removeAttribute('data-md-big-in'); }
  }
  function placeNote(r) {
    if (!bigNote || !bigNote.isConnected) {
      bigNote = document.createElement('div');
      bigNote.textContent = 'Shared screen is open in the pop-out window';
      (document.body || document.documentElement).appendChild(bigNote);
    }
    const w = Math.max(220, r.width), h = Math.max(60, r.height);
    bigNote.style.cssText = `position:fixed;left:${Math.round(r.left)}px;top:${Math.round(r.top)}px;width:${Math.round(w)}px;height:${Math.round(h)}px;display:flex;align-items:center;justify-content:center;text-align:center;padding:12px;box-sizing:border-box;background:#202124;color:#9aa0a6;font:500 14px "Google Sans","Segoe UI",sans-serif;border-radius:12px;pointer-events:none;z-index:1;`;
  }
  function enlarge(video) {
    if (!video || !video.isConnected) return;
    const tile = video.closest('[data-participant-id]') || video.parentElement;
    if (!tile) return;
    if (!tile.hasAttribute('data-md-big')) {
      clearBig();
      const r = tile.getBoundingClientRect();   // its spot in Meet's layout, before we move it
      if (r.width > 40 && r.height > 40) placeNote(r);
    }
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(1920 / dpr), H = Math.round(1080 / dpr);
    const vw = window.innerWidth, vh = Math.max(200, window.innerHeight - 88);
    const s = Math.min(1, vw / W, vh / H);
    const x = Math.round((vw - W * s) / 2), y = Math.round((vh - H * s) / 2);
    if (!bigStyle || !bigStyle.isConnected) { bigStyle = document.createElement('style'); (document.head || document.documentElement).appendChild(bigStyle); }
    const css = `[data-md-big]{position:fixed !important;left:${x}px !important;top:${y}px !important;right:auto !important;bottom:auto !important;width:${W}px !important;height:${H}px !important;max-width:none !important;max-height:none !important;transform:scale(${s}) !important;transform-origin:0 0 !important;z-index:0 !important;opacity:0 !important;pointer-events:none !important;margin:0 !important;}` +
      '[data-md-big-in]{position:absolute !important;inset:0 !important;width:100% !important;height:100% !important;max-width:none !important;max-height:none !important;transform:none !important;margin:0 !important;}' +
      '[data-md-big] video[data-md-pop-src]{position:absolute !important;inset:0 !important;width:100% !important;height:100% !important;object-fit:contain !important;transform:none !important;}';
    if (bigStyle.textContent !== css) bigStyle.textContent = css;
    tile.setAttribute('data-md-big', '');
    for (let el = video.parentElement; el && el !== tile; el = el.parentElement) el.setAttribute('data-md-big-in', '');
  }
  function shrink() {
    clearBig();
    if (bigStyle) { bigStyle.remove(); bigStyle = null; }
    if (bigNote) { bigNote.remove(); bigNote = null; }
  }  function focusTick(p, inCall) {
    if (!focus.active) return;   // the pop-out only opens on demand (button / Ctrl+Shift+P)
    if (!inCall) { exitFocus(false); return; }
    const keep = focus.source && focus.source.isConnected && focus.source.videoWidth > 0;
    const src = keep ? null : (p || largestVideo());
    if (src && src.video !== focus.source) bindSource(src);
    else if (!src && !keep) { exitFocus(false); return; }
    if (cfg.popoutFullQuality !== false) enlarge(focus.source); else shrink();
    if (focus.source) {
      const w = focus.source.videoWidth, h = focus.source.videoHeight;
      if (w >= 1600 || h >= 900) focus.hdAt = focus.hdAt || Date.now();
      // Meet takes a few seconds to switch to the bigger stream after the tile grows.
      const loading = cfg.popoutFullQuality !== false && !focus.hdAt && Date.now() - (focus.openedAt || 0) < 15000;
      popCmd({ cmd: 'res', w, h, loading });
    }
  }
  // What the page shows, for tuning the detection on real meetings (written to popout-debug.json).
  function debugCandidates(reason) {
    try {
      const vids = [...document.querySelectorAll('video')].map((v) => {
        const tile = v.closest('[data-participant-id]');
        const r = v.getBoundingClientRect();
        return { tile: tile ? tileName(tile) : null, w: v.videoWidth, h: v.videoHeight, box: [Math.round(r.width), Math.round(r.height)], visible: visible(v), hasStream: !!v.srcObject };
      });
      const chips = qa('div, span').filter((e) => e.childElementCount === 0 && /present/i.test(e.textContent || '') && (e.textContent || '').length < 120).slice(0, 10).map((e) => e.textContent.trim());
      ipcRenderer.send('call:popout-debug', { reason, at: new Date().toISOString(), tiles: tiles().map(tileName), videos: vids, presentingTexts: chips });
    } catch {}
  }
  ipcRenderer.on('call:focus', () => {
    if (focus.active) { exitFocus(true); return; }
    const p = findPresentation();
    const src = p || largestVideo();
    debugCandidates(p ? 'manual: presentation found' : src ? 'manual: no presentation, used largest video' : 'manual: nothing found');
    if (src) enterFocus(src, true);
    else ipcRenderer.send('call:notice', 'Nothing to pop out yet: someone needs to share their screen or have a camera on.');
  });

  // ------------------------------------------------ Claude Meetings: fill in the meeting link
  if (host === 'claude.ai' && isTop) {
    const fill = (link) => {
      if (!link) return;
      let tries = 0;
      const timer = setInterval(() => {
        tries++;
        const field = qa('input, textarea').filter(visible).find((el) => /meet|link|url|zoom|teams|meeting|reuni/i.test(`${el.placeholder || ''} ${el.getAttribute('aria-label') || ''} ${el.name || ''}`));
        if (field) {
          clearInterval(timer);
          const proto = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, link);
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.dispatchEvent(new Event('change', { bubbles: true }));
          field.focus();
          ipcRenderer.send('claude:filled');
        } else if (tries > 60) clearInterval(timer);
      }, 1000);
    };
    window.addEventListener('DOMContentLoaded', () => ipcRenderer.invoke('claude:pending-link').then(fill).catch(() => {}));
    ipcRenderer.on('claude:fill-link', (_e, link) => fill(link));
  }
}
