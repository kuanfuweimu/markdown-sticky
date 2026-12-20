// Only compensate a missing status-bar-sized strip in a full-width Home Screen
// window. A shorter Safari tab, a split window or a keyboard is a real constraint.
export function standaloneHeight(innerHeight, visualHeight, screenHeight, topInset, isStandalone, keyboardOpen) {
  const base = visualHeight > 0 ? Math.min(innerHeight, visualHeight) : innerHeight;
  if (!isStandalone || keyboardOpen || topInset <= 0 || screenHeight <= 0) return base;
  const gap = screenHeight - base;
  if (Math.abs(gap - topInset) <= 2) return Math.min(screenHeight, base + topInset);
  return base;
}

export function bindMobileViewport(win, doc) {
  const root = doc.documentElement;
  let baseline = 0;
  let width = 0;
  let settleTimer;
  function fit() {
    const vv = win.visualViewport;
    const ih = win.innerHeight || vv?.height || root.clientHeight;
    const vh = vv?.height || ih;
    if (!ih || !vh || (vv?.scale && Math.abs(vv.scale - 1) > 0.01)) return;
    const iw = win.innerWidth || root.clientWidth;
    if (Math.abs(iw - width) > 2) baseline = 0;
    width = iw;
    baseline = Math.max(baseline, ih, vh);
    const keyboard = !!vv && baseline - vh > 120;
    const home = win.navigator.standalone === true || win.matchMedia?.('(display-mode: standalone)')?.matches;
    const portrait = home && win.screen.height > win.screen.width &&
      Math.abs(win.screen.width - iw) <= 2 && Math.abs(vv?.offsetTop || 0) < 2;
    const top = portrait ? parseFloat(win.getComputedStyle(doc.body).paddingTop) || 0 : 0;
    const height = standaloneHeight(ih, vh, win.screen.height, top, portrait, keyboard);
    root.classList.toggle('kb-open', keyboard);
    if (keyboard) {
      root.style.setProperty('--kb-height', Math.round(vh) + 'px');
      root.style.setProperty('--kb-top', Math.max(0, Math.round(vv.offsetTop || 0)) + 'px');
    } else {
      root.style.removeProperty('--kb-height');
      root.style.removeProperty('--kb-top');
      root.style.setProperty('--mobile-height', Math.round(height) + 'px');
    }
  }
  function settle() {
    win.clearTimeout(settleTimer);
    fit();
    // WebKit may publish final safe-area values after the first resize.
    settleTimer = win.setTimeout(fit, 350);
  }
  win.visualViewport?.addEventListener('resize', fit);
  win.visualViewport?.addEventListener('scroll', fit);
  win.addEventListener('resize', settle);
  win.addEventListener('orientationchange', () => { baseline = 0; settle(); });
  win.addEventListener('pageshow', settle);
  doc.addEventListener('visibilitychange', () => { if (!doc.hidden) settle(); });
  doc.addEventListener('focusout', () => win.setTimeout(() => {
    if (doc.activeElement?.matches('input, textarea, [contenteditable="true"]')) return;
    if (win.scrollY || win.scrollX) win.scrollTo(0, 0);
    settle();
  }, 80));
  settle();
}
