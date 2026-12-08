const DEFAULT_SIZE = { width: 450, height: 590 };
const CASCADE_STEP = 32;
const SIDE_GAP = 16;

function isVisibleOnAnyDisplay(bounds, displays) {
  return displays.some(d => {
    const wa = d.workArea;
    return bounds.x < wa.x + wa.width && bounds.x + bounds.width > wa.x &&
      bounds.y < wa.y + wa.height && bounds.y + bounds.height > wa.y;
  });
}

function clampToWorkArea(bounds, wa) {
  const width = Math.min(bounds.width, wa.width);
  const height = Math.min(bounds.height, wa.height);
  const maxX = wa.x + wa.width - width;
  const maxY = wa.y + wa.height - height;
  return {
    x: Math.max(wa.x, Math.min(bounds.x, maxX)),
    y: Math.max(wa.y, Math.min(bounds.y, maxY)),
    width,
    height,
  };
}

function collides(candidate, existingBounds) {
  return existingBounds.some(b => Math.abs(b.x - candidate.x) < 16 && Math.abs(b.y - candidate.y) < 16);
}

function resolveWindowBounds({ savedBounds, fromBounds, existingBounds = [], displays = [] }) {
  const base = savedBounds && Number.isFinite(savedBounds.width) && Number.isFinite(savedBounds.height)
    ? { ...savedBounds }
    : { ...DEFAULT_SIZE };
  const hasSavedPos = Number.isFinite(base.x) && Number.isFinite(base.y);
  const visibleSaved = hasSavedPos && displays.length > 0 && isVisibleOnAnyDisplay(base, displays);

  if (visibleSaved && !collides(base, existingBounds)) {
    return base;
  }

  const anchor = fromBounds && Number.isFinite(fromBounds.x) && Number.isFinite(fromBounds.y)
    ? fromBounds
    : (visibleSaved ? base : null);

  if (!anchor || displays.length === 0) {
    return visibleSaved ? base : { width: base.width, height: base.height };
  }

  const display = displays.find(d => {
    const wa = d.workArea;
    return anchor.x >= wa.x && anchor.x < wa.x + wa.width && anchor.y >= wa.y && anchor.y < wa.y + wa.height;
  }) || displays[0];
  const wa = display.workArea;

  const rightCandidate = {
    x: anchor.x + (anchor.width || base.width) + SIDE_GAP,
    y: anchor.y,
    width: base.width,
    height: base.height,
  };
  if (rightCandidate.x + rightCandidate.width <= wa.x + wa.width && !collides(rightCandidate, existingBounds)) {
    return clampToWorkArea(rightCandidate, wa);
  }

  const leftCandidate = {
    x: anchor.x - base.width - SIDE_GAP,
    y: anchor.y,
    width: base.width,
    height: base.height,
  };
  if (leftCandidate.x >= wa.x && !collides(leftCandidate, existingBounds)) {
    return clampToWorkArea(leftCandidate, wa);
  }

  let candidate = { x: anchor.x + CASCADE_STEP, y: anchor.y + CASCADE_STEP, width: base.width, height: base.height };
  for (let i = 0; i < 10; i++) {
    const clamped = clampToWorkArea(candidate, wa);
    if (!collides(clamped, existingBounds)) return clamped;
    candidate = { x: candidate.x + CASCADE_STEP, y: candidate.y + CASCADE_STEP, width: base.width, height: base.height };
  }
  return clampToWorkArea(candidate, wa);
}

module.exports = { resolveWindowBounds };
