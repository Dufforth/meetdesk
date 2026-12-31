// Checks that the captions and speakers windows only exist while used: MEETDESK_TEST=widgets.
// MD_MEM=1 only prints the memory after startup. Exits with 1 if a check fails.
const { session, app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'); const path = require('path');
module.exports = (api) => {
  app.setUserTasks = () => true;   // leave the installed copy's jump list alone
  const page = fs.readFileSync(path.join(__dirname, 'meet.html'), 'utf8');
  const handler = (req) => (new URL(req.url).hostname === 'meet.google.com' && !req.url.includes('manifest.json')
    ? new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } }) : new Response('blocked in test', { status: 404 }));
  session.fromPartition(api.PARTITION).protocol.handle('https', handler);
  session.defaultSession.protocol.handle('https', handler);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => console.log('[T]', ...a);
  let failed = 0;
  const check = (what, ok, extra = '') => { if (!ok) failed++; log(ok ? 'PASS' : 'FAIL', what, extra); };
  const until = async (fn, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(50)) { if (await fn()) return true; } return false; };
  const text = (w) => w.webContents.executeJavaScript('document.body.innerText.replace(/\\s+/g," ")');
  process.on('uncaughtException', (e) => { log('FAIL uncaught', e.stack); app.exit(1); });
  process.on('unhandledRejection', (e) => { log('FAIL rejection', e && e.stack); app.exit(1); });

  app.whenReady().then(async () => {
    const W = api.widgets;
    if (process.env.MD_MEM) {
      await wait(9000);
      const m = app.getAppMetrics(); const mb = (l) => Math.round(l.reduce((a, p) => a + p.memory.privateBytes, 0) / 1024);
      const r = m.filter((p) => p.type === 'Tab');
      log(`MEM processes=${m.length} total=${mb(m)}MB pages=${r.length} pagesTotal=${mb(r)}MB`); app.exit(0); return;
    }
    await wait(2500);
    check('neither window exists at startup', !W.captions && !W.speakers, Object.keys(W).join(','));
    const meet = api.newTab('https://meet.google.com/abc-defg-hij');
    check('mock call detected', await until(() => meet.state.inCall));

    api.settings.speakerWidget = 'off'; api.updateWidgets(); await wait(3000);
    check('speakers stays absent while the setting is off', !W.speakers);
    api.settings.speakerWidget = 'always';
    api.updateWidgets();
    check('speakers window is made during the call', !!W.speakers);
    const s0 = Date.now();
    check('speakers opens when someone talks', await until(() => W.speakers?.isVisible(), 12000), `${Date.now() - s0}ms`);
    check('speakers shows the name', /Ana López/.test(await text(W.speakers)));
    const first = W.speakers;
    check('speakers hides in silence', await until(() => !W.speakers.isVisible()));
    check('speakers comes back in the same window', await until(() => W.speakers?.isVisible()) && W.speakers === first);
    ipcMain.emit('md:drag-start', { sender: first.webContents });
    api.settings.speakerWidget = 'off'; api.updateWidgets(); await wait(300);
    check('speakers removed when turned off, even mid-drag', !W.speakers && first.isDestroyed());

    // A plain captions button, because the "c" shortcut only works while the test window has the focus.
    await meet.view.webContents.executeJavaScript(`(()=>{const b=document.createElement('button');const l=()=>b.setAttribute('aria-label',captionsOn?'Turn off captions':'Turn on captions');b.textContent='cc';b.onclick=()=>{setCaptions(!captionsOn);l()};l();document.body.append(b)})()`);
    let t0 = Date.now(); api.toggleCaptions(meet);
    check('captions opens', await until(() => W.captions?.isVisible()), `${Date.now() - t0}ms`);
    check('captions shows live text', await until(async () => /Ana López.*Hola/.test(await text(W.captions))));
    const place = { x: 90, y: 80, width: 600, height: 200 };
    await wait(300);   // positions aren't saved in the first 150 ms after showing
    W.captions.setBounds(place); W.captions.emit('resized');
    const saved = JSON.stringify(api.settings.widgetPos.captions);
    let old = W.captions; api.toggleCaptions(meet);
    check('captions removed when closed', !W.captions && old.isDestroyed());
    check('meeting captions turned off', await until(() => !meet.state.captionsOn));
    api.toggleCaptions(meet);
    check('captions reopens with text', await until(async () => W.captions?.isVisible() && /Ana López.*Hola/.test(await text(W.captions))));
    await wait(300);
    const b = W.captions.getBounds();
    // Display scaling can add a few pixels on each creation, so sizes get 8 px of slack.
    check('captions keeps its place and size', ['x', 'y', 'width', 'height'].every((k) => Math.abs(b[k] - JSON.parse(saved)[{ width: 'w', height: 'h' }[k] || k]) <= 8), JSON.stringify(b));
    ipcMain.emit('md:drag-start', { sender: W.captions.webContents }); ipcMain.emit('md:drag-end', { sender: W.captions.webContents });
    const after = api.settings.widgetPos.captions, before = JSON.parse(saved);
    check('dragging does not change the saved size', after.w === before.w && after.h === before.h, JSON.stringify(after));
    W.captions.close();   // what Alt+F4 does
    check('closing with Alt+F4 also turns captions off', await until(() => !W.captions && !meet.state.captionsOn));
    api.toggleCaptions(meet); api.toggleCaptions(meet); await wait(1500);
    check('open then close at once leaves no window', !W.captions);
    check('and the meeting captions are off', await until(() => !meet.state.captionsOn));
    const times = [];
    for (let i = 0; i < 4; i++) { await until(() => !meet.state.captionsOn); t0 = Date.now(); api.toggleCaptions(meet); await until(() => W.captions?.isVisible()); times.push(Date.now() - t0); await wait(1700); api.toggleCaptions(meet); await wait(300); }
    log('captions opening times ms', times.join(' '));
    ipcMain.emit('md:reset-widgets', {});
    check('reset positions works without the windows', true);

    api.settings.speakerWidget = 'always';
    await until(() => W.speakers?.isVisible());
    await meet.view.webContents.executeJavaScript(`document.querySelector('[jsname=CQylAd]').remove()`);
    check('speakers removed when the call ends', await until(() => !W.speakers));
    check('status and idle windows still there', !!W.status && !!W.idle, `${BrowserWindow.getAllWindows().length} windows`);
    log(failed ? `${failed} FAILED` : 'ALL PASSED');
    app.exit(failed ? 1 : 0);
  });
};
