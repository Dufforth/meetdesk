// Checks "No Krisp" meetings: MEETDESK_TEST=nokrisp. With fake devices, MEETDESK_KRISP_RE names the ones that play Krisp;
// with real devices, leave it out and Krisp's own devices are used.
const { session, app } = require('electron');
const fs = require('fs'); const path = require('path');
module.exports = (api) => {
  const RE = process.env.MEETDESK_KRISP_RE || 'krisp';
  const page = `<!DOCTYPE html><title>Meet</title><button data-is-muted="true" aria-label="Turn on microphone" jsname="hw0c9">mic</button>${process.env.MD_CALL ? '<button jsname="CQylAd" aria-label="Leave call">x</button>' : ''}
<script>window.early = navigator.mediaDevices.getUserMedia({audio:true}).then(s=>{window.__s=s;return s.getAudioTracks()[0].label}, e=>'ERR '+e.name);</script>`;
  session.fromPartition(api.PARTITION).protocol.handle('https', () => new Response(page, { headers: { 'content-type': 'text/html' } }));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => console.log('[T]', ...a);
  const probe = `(async()=>{
    const ds=await navigator.mediaDevices.enumerateDevices(); const bad=new RegExp(${JSON.stringify(RE)},'i');
    const name=(id)=>(ds.find(d=>d.kind==='audiooutput'&&d.deviceId===(id||'default'))||{}).label||String(id);
    const k=ds.find(d=>d.kind==='audioinput'&&bad.test(d.label)&&d.deviceId!=='default'), ko=ds.find(d=>d.kind==='audiooutput'&&bad.test(d.label)&&d.deviceId!=='default');
    const mic=async(a)=>{try{const s=await navigator.mediaDevices.getUserMedia({audio:a});const l=s.getAudioTracks()[0].label;s.getTracks().forEach(t=>t.stop());return l}catch(e){return 'ERR '+e.name}};
    const r={listed:ds.filter(d=>bad.test(d.label)).length, early:await window.early, micKrisp:k?await mic({deviceId:{exact:k.deviceId}}):'none', micDefault:await mic({deviceId:'default'})};
    const el=document.createElement('audio'); el.srcObject=window.__s; el.muted=true; await el.play().catch(()=>{}); r.elUntouched=name(el.sinkId);
    if(ko){await el.setSinkId(ko.deviceId).catch(e=>r.elErr=e.name); r.elKrisp=name(el.sinkId);}
    const c=new AudioContext(); await new Promise(x=>setTimeout(x,500)); r.ctx=name(c.sinkId); r.ctxInstance=c instanceof AudioContext;
    if(ko){await c.setSinkId(ko.deviceId).catch(e=>r.ctxErr=e.name); r.ctxKrisp=name(c.sinkId);} c.close();
    return JSON.stringify(r,null,1)})()`;
  app.whenReady().then(async () => {
    await wait(2000);
    for (const u of ['https://meet.google.com/abc-defg-hij?authuser=1', 'https://meet.google.com/landing', 'https://app.zoom.us/wc/join/81234567890?pwd=a', 'https://app.zoom.us/wc/81234567890/start', 'https://us02web.zoom.us/j/81234567890',
      'https://teams.microsoft.com/l/meetup-join/19%3ameeting_AbC-1%40thread.v2/0?context=x', 'https://teams.microsoft.com/v2/?meetingjoin=true#/l/meetup-join/19:meeting_AbC-1@thread.v2/0', 'https://teams.live.com/meet/9312345?p=x']) log('key', u, '=>', api.meetingKey(u));
    const run = (t) => t.view.webContents.executeJavaScript(probe, true);
    const a = api.newTab('https://meet.google.com/abc-defg-hij'); await wait(2500);
    log('NORMAL', a.noKrispOn, await run(a));
    api.setNoKrisp('meet:abc-defg-hij', true); await wait(3000);
    log('MARKED (reloaded by itself)', a.noKrispOn, await run(a));
    const b = api.newTab('https://meet.google.com/xyz-defg-hij'); await wait(2500);
    log('OTHER MEETING', b.noKrispOn, await run(b));
    await b.view.webContents.executeJavaScript(`history.pushState({},'','/abc-defg-hij')`); await wait(2500);
    log('in-page move into the marked meeting (expect true)', b.noKrispOn);
    await wait(500);
    require('electron').ipcMain.emit('md:save-meeting', {}, 'Private call', 'abc-defg-hij'); api.activateTab(api.tabs[0].id); await wait(1000);
    const shot = async (wc, n) => fs.writeFileSync(path.join(process.env.MEETDESK_SHOTS || require('os').tmpdir(), `md-nk-${n}.png`), (await wc.capturePage()).toPNG());
    await shot(api.win.webContents, 'bar'); await shot(api.tabs[0].view.webContents, 'home');
    api.openSettings('nokrisp'); await wait(1500);
    log('settings', await api.settingsWin.webContents.executeJavaScript(`[...document.querySelectorAll('select')].map(s=>[...s.options].map(o=>o.text).join(' | ')).join(' || ')`));
    await shot(api.settingsWin.webContents, 'settings');
    api.setNoKrisp('meet:abc-defg-hij', false); await wait(2500);
    log('UNMARKED (expect false)', a.noKrispOn);
    app.exit(0);
  });
};
