const { session, protocol, net, app } = require('electron');
const fs = require('fs'); const path = require('path');
module.exports = (api) => {
  const iso = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const now = Date.now();
  const ics = fs.readFileSync(path.join(__dirname, 'cal.ics'), 'utf8')
    .replace('__S1__', iso(new Date(now + 60000))).replace('__E1__', iso(new Date(now + 1800000)))
    .replace('__S2__', iso(new Date(now + 3 * 3600000))).replace('__E2__', iso(new Date(now + 4 * 3600000)));
  const handler = (req) => {
    const u = new URL(req.url);
    if (u.pathname.endsWith('manifest.json')) return new Response(JSON.stringify({ icons: [{ src: 'https://www.gstatic.com/test/icon512.png', sizes: '512x512' }] }), { headers: { 'content-type': 'application/json' } });
    const file = u.hostname === 'meet.google.com' ? 'meet.html' : u.hostname === 'app.zoom.us' ? 'zoom.html' : u.hostname === 'teams.microsoft.com' ? 'teams.html' : null;
    if (file) return new Response(fs.readFileSync(path.join(__dirname, file)), { headers: { 'content-type': 'text/html; charset=utf-8' } });
    if (u.pathname.endsWith('manifest.json')) return new Response(JSON.stringify({ icons: [{ src: 'https://www.gstatic.com/test/icon512.png', sizes: '512x512' }] }), { headers: { 'content-type': 'application/json' } });
    if (u.hostname === 'www.gstatic.com') return new Response(fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.png')), { headers: { 'content-type': 'image/png' } });
    if (['calendar.google.com', 'claude.ai'].includes(u.hostname)) return new Response(`<html><body style="font:20px sans-serif;padding:20px"><h2>${u.hostname}</h2><input placeholder="Paste a meeting link" style="width:400px"></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    if (u.hostname.endsWith('googleusercontent.com')) return new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), { headers: { 'content-type': 'image/png' } });
    return new Response('blocked in test', { status: 404 });
  };
  session.fromPartition(api.PARTITION).protocol.handle('https', handler);
  session.defaultSession.protocol.handle('https', handler);

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const st = (t) => JSON.stringify({ title: t.customTitle || t.title, provider: t.provider, ...t.state, audioMuted: t.audioMuted, speakers: t.speakers.map((s) => s.name), captions: t.captions.length });
  const shot = async (wc, name) => { try { fs.writeFileSync(path.join(process.env.MEETDESK_SHOTS || require('os').tmpdir(), `md-${name}.png`), (await wc.capturePage()).toPNG()); } catch (e) { console.log('shot fail', name, e.message); } };
  const log = (...a) => console.log('[T]', ...a);

  app.whenReady().then(async () => {
    await wait(2500);
    log('site icon', await api.fetchSiteIcon(true), fs.existsSync(path.join(app.getPath('userData'), 'site-icon.png')));
    let spk = 0;
    const meet = api.newTab('https://meet.google.com/abc-defg-hij');
    meet.view.webContents.on('console-message', (e) => { const m = e.message || ''; if (/error|fail|\[spk\]|\[md\]/i.test(m) && (spk++ < 3 || !/spk/.test(m))) log('console:', m); });
    await wait(4000);
    log('meet', st(meet));
    api.toggleCaptions(meet); await wait(2500);
    const menuOpened = await meet.view.webContents.executeJavaScript('window.__menuOpened||0');
    const capHidden = await meet.view.webContents.executeJavaScript(`(()=>{const b=document.querySelector('.a4cQT');return b?getComputedStyle(b).display:'none-found'})()`);
    log('captions open', api.widgets.captions.isVisible(), 'captionsOn', meet.state.captionsOn, 'menuClicked', menuOpened, 'meetCaptionBox', capHidden, 'blocks', JSON.stringify(meet.captions));
    api.win.hide(); await wait(1500);
    log('status visible', api.widgets.status.isVisible(), api.widgets.status.getBounds(), 'speakers visible', !!api.widgets.speakers?.isVisible(), JSON.stringify(meet.speakers.map((s) => s.name)));
    await wait(1200);
    log('status speaker chip', await api.widgets.status.webContents.executeJavaScript(`(()=>{const s=document.getElementById('spk');return s.classList.contains('on')+' '+document.getElementById('spkNm').textContent+' '+(document.getElementById('spkAv').style.backgroundImage?'avatar':'initial')})()`), 'size', api.widgets.status.getBounds());
    await shot(api.widgets.status.webContents, 'status');
    if (api.widgets.speakers) await shot(api.widgets.speakers.webContents, 'speakers');
    await shot(api.widgets.captions.webContents, 'captions');
    api.win.show(); await wait(800);
    const popInfo = async () => {
      const c = meet.popout;
      if (!c || c.isDestroyed()) return 'no popout window';
      const v = await c.webContents.executeJavaScript(`(()=>{const v=document.querySelector('video');return v?v.videoWidth+'x'+v.videoHeight+' paused='+v.paused:'no video'})()`);
      return `open title="${c.getTitle()}" bounds=${JSON.stringify(c.getBounds())} video=${v}`;
    };
    const bigInfo = () => meet.view.webContents.executeJavaScript(`(()=>{const t=document.querySelector('[data-md-big]');if(!t)return 'not enlarged';const r=t.getBoundingClientRect();return 'enlarged layout='+t.offsetWidth+'x'+t.offsetHeight+' onscreen='+Math.round(r.width)+'x'+Math.round(r.height)+' opacity='+getComputedStyle(t).opacity+' note='+[...document.body.children].some(e=>/pop-out window/.test(e.textContent))})()`);
    log('no auto popout (expect false)', meet.state.focusActive, 'presenting', meet.state.presenting, await popInfo());
    meet.view.webContents.send('call:focus'); await wait(2000);
    log('after manual open', meet.state.focusActive, await popInfo(), await bigInfo());
    if (meet.popout) { log('pop bar res', await meet.popout.webContents.executeJavaScript(`[...document.querySelectorAll('span')].map(s=>s.textContent).join(' | ')`)); await shot(meet.popout.webContents, 'popout'); }
    await shot(meet.view.webContents, 'meet-enlarged');
    if (meet.popout) { meet.popout.setBounds({ x: 120, y: 90, width: 700, height: 420 }); meet.popout.emit('moved'); await wait(600); }
    log('saved popout pos', JSON.stringify(api.settings.widgetPos.popout));
    if (meet.popout) meet.popout.close(); await wait(1500);
    log('after closing window with X', meet.state.focusActive, await popInfo(), await bigInfo());
    for (let i = 0; i < 2; i++) { meet.view.webContents.send('call:focus'); await wait(1500); log('reopen', i, await popInfo()); if (meet.popout) { meet.popout.emit('moved'); await wait(400); log('saved', JSON.stringify(api.settings.widgetPos.popout)); meet.view.webContents.send('call:focus'); await wait(800); } }
    api.toggleCaptions(meet); await wait(2500);
    log('captions closed', !api.widgets.captions, 'captionsOn', meet.state.captionsOn);
    const zoom = api.newTab(api.normalizeInput('https://us02web.zoom.us/j/81234567890?pwd=abc'));
    const teams = api.newTab('https://teams.microsoft.com/l/meetup-join/xyz');
    await wait(3000);
    // Teams mic state variants (real Teams DOM unverified)
    const tset = async (js) => { await teams.view.webContents.executeJavaScript(`(()=>{const b=document.getElementById('microphone-button');${js}})()`); await wait(1200); return teams.state.muted; };
    log('teams mic', 'mic-off', await tset(`b.setAttribute('data-state','mic-off')`), 'mic', await tset(`b.setAttribute('data-state','mic')`),
      'muted', await tset(`b.setAttribute('data-state','muted')`), 'unmuted', await tset(`b.setAttribute('data-state','unmuted')`),
      'label Unmute', await tset(`b.removeAttribute('data-state');b.setAttribute('aria-label','Unmute mic (Ctrl+Shift+M)')`),
      'label Mute', await tset(`b.setAttribute('aria-label','Mute mic (Ctrl+Shift+M)')`), '(expect true false true false true false)');
    log('order before', api.tabs.map((t) => t.title).join(' | '));
    require('electron').ipcMain.emit('md:reorder', {}, [teams.id, meet.id, zoom.id]);
    log('order after', api.tabs.map((t) => t.title).join(' | '));
    require('electron').ipcMain.emit('md:invite-claude', {});
    await wait(3000);
    const ct = api.tabs.find((t) => t.provider === 'claude');
    log('claude tab', !!ct, ct && await ct.view.webContents.executeJavaScript('document.querySelector("input").value'));
    api.activateTab(api.tabs[0].id); await wait(2500);
    require('electron').ipcMain.emit('md:open-calendar', {}); await wait(1000);
    log('calendar tab', api.tabs.filter((t) => t.provider === 'calendar').map((t) => t.view.webContents.getURL()).join(','));
    require('electron').ipcMain.emit('md:save-meeting', {}, 'Daily stand-up', 'abc-defg-hij');
    require('electron').ipcMain.emit('md:save-meeting', {}, 'Client sync', 'https://us02web.zoom.us/j/81234567890?pwd=abc');
    api.activateTab(api.tabs[0].id); await wait(1000);
    await shot(api.tabs[0].view.webContents, 'home');
    await shot(api.win.webContents, 'bar');
    // Share picker: opens at once, previews load after
    {
      const { BrowserWindow } = require('electron');
      const t0 = Date.now();
      const got = meet.view.webContents.executeJavaScript(`navigator.mediaDevices.getDisplayMedia({video:true}).then(s=>s.getVideoTracks()[0].label).catch(e=>'ERR '+e.message)`, true);
      let pw = null; for (let i = 0; i < 100 && !pw; i++) { await wait(50); pw = BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Share your screen' || /picker\.html/.test(w.webContents.getURL())); }
      const cards = (sel) => pw.webContents.executeJavaScript(`document.querySelectorAll('${sel}').length`);
      let n = 0; for (let i = 0; i < 100 && !n; i++) { await wait(50); n = await cards('.src'); }
      const tList = Date.now() - t0;
      let th = 0; for (let i = 0; i < 100 && !th; i++) { await wait(50); th = await cards('.src img.t'); }
      log('picker', `list in ${tList}ms (${n} screens)`, `screen previews in ${Date.now() - t0}ms (${th})`);
      await pw.webContents.executeJavaScript(`document.querySelector('[data-k=window]').click()`);
      const t1 = Date.now(); let wn = 0; for (let i = 0; i < 200 && !wn; i++) { await wait(50); wn = await cards('.src img.t'); }
      log('picker windows', `${await cards('.src')} windows, ${wn} previews in ${Date.now() - t1}ms`);
      await pw.webContents.executeJavaScript(`document.querySelector('[data-k=screen]').click(); document.querySelector('.src').click(); document.getElementById('share').click()`);
      log('picker shared', await got);
    }
    // Idle timer: simulated Windows idle seconds
    let raw = 0; api.setIdleRaw(() => raw);
    const W = api.widgets;
    const idleLog = async (what) => { api.idleTick(); await wait(300); const i = api.idleInfo();
      log('idle', what, `elapsed=${i.elapsed} remaining=${i.remaining} state=${i.state}`, 'card', W.idle.isVisible(), 'status', W.status.isVisible()); };
    const active = async () => { raw = 0; await wait(3200); };   // real use: input on every 1 s check
    await active(); await idleLog('active (expect 0)');
    raw = 200; await idleLog('idle 200s (expect yellow, 100s left)');
    const sz = () => { const b = W.idle.getBounds(); return `${b.width}x${b.height} right=${b.x + b.width}`; };
    await wait(400); log('idle size (expect pill ~100x36)', sz());
    await shot(W.idle.webContents, 'idle-circle');
    const clickIdle = async (sel) => { await W.idle.webContents.executeJavaScript(`document.querySelector('${sel}').dispatchEvent(new Event('md-click'))`); await wait(500); };
    await clickIdle('#mini'); api.idleTick(); await wait(400); log('after pill click (expect card 220x136, visible)', sz(), W.idle.isVisible());
    await clickIdle('#card'); api.idleTick(); await wait(400); log('after card click (expect pill, visible)', sz(), W.idle.isVisible());
    raw = 0; await wait(1000); raw = 1; await wait(1000); raw = 2; await idleLog('after a lone blip (expect still ~202s)');
    await active(); await idleLog('after real input (expect reset)');
    raw = 260; await idleLog('idle 260s (expect red)');
    log('idle size (expect card 220x136, same right edge)', sz());
    await shot(W.idle.webContents, 'idle-card');
    await active(); raw = 400; await idleLog('idle 400s (expect over, keeps counting)');
    await wait(2000); await idleLog('2 s later (expect 402)');
    await shot(W.idle.webContents, 'idle-over');
    api.settings.idleDisplay = 'status'; await idleLog('status mode, over (expect card true)');
    await active(); raw = 200; await idleLog('status mode, 100s left (expect card false)');
    await active(); raw = 250; await idleLog('status mode, 50s left (expect card true)');
    await active(); raw = 400; await idleLog('status mode');
    log('status chip', await W.status.webContents.executeJavaScript(`document.getElementById('idl').className+' '+document.getElementById('idl').textContent`));
    await shot(W.status.webContents, 'idle-status');
    api.openSettings('idle'); await wait(1500);
    await shot(api.settingsWin.webContents, 'settings');
    app.exit(0);
  });
};
