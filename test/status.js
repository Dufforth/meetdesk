// Checks that every call has its own floating status bar: MEETDESK_TEST=status. Exits with 1 if a check fails.
const { session, app, ipcMain } = require('electron');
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
    const W = api.widgets, S = api.settings;
    S.statusMode = 'always'; S.swmEnabled = false;
    await wait(2000);
    const open = async (code, title) => { const t = api.newTab('https://meet.google.com/' + code, { title }); await until(() => t.state.inCall, 10000); return t; };
    const bars = () => Object.keys(W).filter((n) => n.startsWith('status')).sort().join(',');
    const shows = (n, re) => until(async () => W[n]?.isVisible() && re.test(await text(W[n])));
    const apart = (p, q) => { const a = W[p].getBounds(), b = W[q].getBounds(); return a.y + a.height <= b.y || b.y + b.height <= a.y || a.x + a.width <= b.x || b.x + b.width <= a.x; };
    const a = await open('aaa-aaaa-aaa', 'Alpha');
    check('one call, one bar', await shows('status', /Alpha/) && bars() === 'status', bars());
    const b = await open('bbb-bbbb-bbb', 'Beta');
    check('second call has its own bar', await shows('status2', /Beta/));
    check('first bar still shows only the first call', /Alpha/.test(await text(W.status)) && !/Beta|\+1/.test(await text(W.status)), await text(W.status));
    const c = await open('ccc-cccc-ccc', 'Gamma');
    check('third call has its own bar', await shows('status3', /Gamma/)); await wait(400);
    check('bars do not overlap', apart('status', 'status2') && apart('status2', 'status3') && apart('status', 'status3'), JSON.stringify(['status', 'status2', 'status3'].map((n) => W[n].getBounds())));
    if (process.env.MEETDESK_SHOTS) for (const n of ['status', 'status2']) fs.writeFileSync(path.join(process.env.MEETDESK_SHOTS, `md-${n}.png`), (await W[n].webContents.capturePage()).toPNG());

    const was = [a, b, c].map((t) => t.state.muted);
    await W.status2.webContents.executeJavaScript(`document.getElementById('mic').click()`);
    check('mic button changes only its own call', await until(() => b.state.muted !== was[1]) && a.state.muted === was[0] && c.state.muted === was[2]);
    await W.status.webContents.executeJavaScript(`document.getElementById('pill').dispatchEvent(new CustomEvent('md-click'))`);
    const on = () => a.view.getVisible ? a.view.getVisible() && !b.view.getVisible() : true;
    check('clicking a bar opens its call', await until(on));

    // "When the meeting is not on screen": only the bar of the call being looked at hides.
    S.statusMode = 'away'; api.activateTab(a.id);
    const real = api.win.isFocused; api.win.isFocused = () => true; api.updateWidgets();
    check('only the bar of the call on screen hides', !W.status.isVisible() && W.status2.isVisible() && W.status3.isVisible());
    api.win.isFocused = real; S.statusMode = 'always'; api.updateWidgets(); await wait(400);

    W.status2.setBounds({ ...W.status2.getBounds(), x: 200, y: 400 });
    ipcMain.emit('md:drag-start', { sender: W.status2.webContents }); ipcMain.emit('md:drag-end', { sender: W.status2.webContents });
    check('each bar remembers its own place', Math.abs(S.widgetPos.status2?.x - 200) < 5 && !S.widgetPos.status, JSON.stringify(S.widgetPos));

    const hangUp = (t) => t.view.webContents.executeJavaScript(`document.querySelector('[jsname=CQylAd]').remove()`);
    await hangUp(a);
    check('ending the first call hides only its bar', await until(() => !W.status.isVisible()) && await shows('status2', /Beta/) && await shows('status3', /Gamma/));
    const d = await open('ddd-dddd-ddd', 'Delta');
    check('a new call takes the free bar', await shows('status', /Delta/) && bars() === 'status,status2,status3', bars());
    await hangUp(b);
    check('ending the second call removes its bar', await until(() => !W.status2) && !!W.status3, bars());
    const e2 = await open('eee-eeee-eee', 'Epsilon'); await shows('status2', /Epsilon/); await wait(300);
    check('the bar comes back where it was dragged', Math.abs(W.status2.getBounds().x - 200) < 5, JSON.stringify(W.status2.getBounds()));
    S.statusMode = 'never'; api.updateWidgets(); await wait(200);
    check('no bars when turned off', !W.status.isVisible() && bars() === 'status', bars());
    S.statusMode = 'always'; api.updateWidgets(); await shows('status3', /Gamma/);
    ipcMain.emit('md:reset-widgets', {}); await wait(300);
    check('reset positions leaves them apart', apart('status', 'status2') && apart('status2', 'status3'));
    log(failed ? `${failed} FAILED` : 'ALL PASSED');
    app.exit(failed ? 1 : 0);
  });
};
