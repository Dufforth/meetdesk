// Drag a frameless MeetDesk widget by any element marked data-drag. A press that doesn't move
// counts as a click on the nearest [data-click] element (fires a "md-click" event).
(() => {
  let start = null, dragging = false;
  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.target.closest('[data-drag]') || e.target.closest('button, input, a, [data-nodrag]')) return;
    start = { x: e.screenX, y: e.screenY, target: e.target };
    try { e.target.setPointerCapture(e.pointerId); } catch {}
    e.preventDefault();
  });
  document.addEventListener('pointermove', (e) => {
    if (!start || dragging) return;
    if (Math.abs(e.screenX - start.x) + Math.abs(e.screenY - start.y) > 4) { dragging = true; md.send('md:drag-start'); }
  });
  const end = (e) => {
    if (!start) return;
    const wasDrag = dragging, target = start.target;
    start = null; dragging = false;
    if (wasDrag) { md.send('md:drag-end'); return; }
    if (e && e.type === 'pointerup') {
      const c = target.closest('[data-click]');
      if (c) c.dispatchEvent(new CustomEvent('md-click', { bubbles: true }));
    }
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  window.addEventListener('blur', () => end());
})();
