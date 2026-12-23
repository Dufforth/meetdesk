// "No Krisp" meetings: this function runs in the page's main world, before the page's own code, and
// only in meetings the user marked. It sends the microphone and the sound to real devices, so nothing
// passes through Krisp's virtual devices and Krisp has nothing to record.
// The device list is left as it is: all tabs share one session, and hiding Krisp here could make the
// page forget it as the preferred device for the other meetings.
// opts: { pattern, mic, speaker } (mic/speaker: device label chosen in Settings, '' = automatic)
module.exports = function noKrisp(opts) {
  const md = navigator.mediaDevices;
  if (window.__mdNoKrisp || !md) return;
  window.__mdNoKrisp = true;
  const VIRTUAL = new RegExp(opts.pattern, 'i');
  const ALIAS = new Set(['', 'default', 'communications']);
  const enumerate = md.enumerateDevices.bind(md);
  const notice = (text) => window.postMessage({ __md: 'notice', text }, '*');

  // The real device for a kind: the one chosen in Settings, else what Windows uses by default, else the first real one.
  function pick(devs, kind) {
    const all = devs.filter((d) => d.kind === kind && d.label);
    const real = all.filter((d) => !ALIAS.has(d.deviceId) && !VIRTUAL.test(d.label));
    const chosen = kind === 'audioinput' ? opts.mic : opts.speaker;
    const behind = (id) => {                         // "Default - Speakers (X)" → the "Speakers (X)" entry
      const a = all.find((d) => d.deviceId === id);
      return a && real.find((d) => a.label.endsWith(d.label));
    };
    return (chosen && real.find((d) => d.label === chosen)) || behind('default') || behind('communications') || real[0] || null;
  }
  const isVirtual = (devs, kind, id) => devs.some((d) => d.kind === kind && d.deviceId === id && VIRTUAL.test(d.label));

  // ---------------------------------------------- microphone
  const gum = md.getUserMedia.bind(md);
  const askedIds = (c) => {
    const v = c && typeof c === 'object' ? c.deviceId : null;
    const x = v && typeof v === 'object' && !Array.isArray(v) ? (v.exact ?? v.ideal) : v;
    return x == null ? [] : [].concat(x);
  };
  let told = '';
  md.getUserMedia = async (c) => {
    if (!c || !c.audio) return gum(c);
    const devs = await enumerate();
    const ids = askedIds(c.audio);
    let audio = c.audio;
    if (!ids.length || ids.some((id) => ALIAS.has(id) || isVirtual(devs, 'audioinput', id))) {
      const mic = pick(devs, 'audioinput');
      if (!mic) { notice('No Krisp: no other microphone was found, so your mic stays off in this meeting.'); throw new DOMException('No real microphone', 'NotFoundError'); }
      audio = { ...(typeof c.audio === 'object' ? c.audio : {}), deviceId: { exact: mic.deviceId } };
    }
    const s = await gum({ ...c, audio });
    const t = s.getAudioTracks()[0];
    if (t && VIRTUAL.test(t.label)) {                // never let Krisp through, whatever happened above
      s.getTracks().forEach((x) => x.stop());
      notice('No Krisp: the microphone still pointed to Krisp, so it was blocked.');
      throw new DOMException('Krisp microphone blocked', 'NotFoundError');
    }
    const out = pick(devs, 'audiooutput');
    const msg = t ? `No Krisp in this meeting. Mic: ${t.label}. Sound: ${out ? out.label : 'no other speaker found, muted'}.` : '';
    if (msg && msg !== told) { told = msg; notice(msg); }
    return s;
  };

  // ---------------------------------------------- sound
  // A page that never picks a speaker plays on the Windows default, which can be Krisp: every media
  // element and AudioContext is pointed at a real speaker, not only the ones the page sets itself.
  const elSink = HTMLMediaElement.prototype.setSinkId;
  const asked = new WeakMap();                       // element/context -> speaker the page asked for
  const applied = new WeakMap();
  let outId = null;
  async function resolveOut(id) {
    const devs = await enumerate();
    if (id != null && !ALIAS.has(id) && !isVirtual(devs, 'audiooutput', id)) return id;
    const o = pick(devs, 'audiooutput');
    outId = o ? o.deviceId : null;
    return outId;
  }
  async function route(target, setSink, silence) {
    const id = await resolveOut(asked.get(target));
    if (id == null) { silence(); return; }
    if (applied.get(target) === id) return;
    await setSink.call(target, id);
    applied.set(target, id);
  }
  const elements = new Set();                        // WeakRefs, to route again when devices change
  const contexts = new Set();
  const routeEl = (el) => {
    if (!el.__mdSeen) { Object.defineProperty(el, '__mdSeen', { value: true }); elements.add(new WeakRef(el)); }
    return route(el, elSink, () => { el.volume = 0; }).catch(() => {});
  };
  HTMLMediaElement.prototype.setSinkId = function (id) { asked.set(this, id); return routeEl(this); };
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (applied.has(this)) { routeEl(this); return play.call(this); }
    return routeEl(this).then(() => play.call(this));
  };
  const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject');
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { ...src, set(v) { if (v) routeEl(this); src.set.call(this, v); } });
  document.addEventListener('play', (e) => { if (e.target instanceof HTMLMediaElement) routeEl(e.target); }, true);

  const Ctx = window.AudioContext;
  if (Ctx && Ctx.prototype.setSinkId) {
    const ctxSink = Ctx.prototype.setSinkId;
    const routeCtx = (ctx) => route(ctx, ctxSink, () => ctxSink.call(ctx, { type: 'none' })).catch(() => {});
    Ctx.prototype.setSinkId = function (id) {
      if (id && typeof id === 'object') { asked.delete(this); applied.set(this, 'none'); return ctxSink.call(this, id); }
      asked.set(this, id); return routeCtx(this);
    };
    const Wrapped = new Proxy(Ctx, {
      construct(T, [o], N) {
        const want = o && o.sinkId;
        if (want && typeof want === 'object') return Reflect.construct(T, [o], N);
        const { sinkId, ...rest } = o || {};
        const ctx = Reflect.construct(T, [outId ? { ...rest, sinkId: outId } : rest], N === Wrapped ? T : N);
        if (want != null) asked.set(ctx, want);
        contexts.add(new WeakRef(ctx));
        routeCtx(ctx);
        return ctx;
      },
    });
    window.AudioContext = Wrapped;
    if (window.webkitAudioContext) window.webkitAudioContext = Wrapped;
    md.addEventListener('devicechange', () => { for (const r of contexts) { const x = r.deref(); if (!x || x.state === 'closed') contexts.delete(r); else if (applied.get(x) !== 'none') routeCtx(x); } });
  }
  md.addEventListener('devicechange', () => { for (const r of elements) { const x = r.deref(); if (x) routeEl(x); else elements.delete(r); } });
  resolveOut().catch(() => {});
};
