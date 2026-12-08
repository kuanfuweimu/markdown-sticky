import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { resolveWindowBounds } = require('../window-bounds.cjs');

const display = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };

test('resolveWindowBounds keeps visible saved bounds when not colliding with open windows', () => {
  const res = resolveWindowBounds({
    savedBounds: { x: 900, y: 120, width: 480, height: 600 },
    fromBounds: { x: 100, y: 100, width: 450, height: 590 },
    existingBounds: [{ x: 100, y: 100, width: 450, height: 590 }],
    displays: [display],
  });
  assert.deepEqual(res, { x: 900, y: 120, width: 480, height: 600 });
});

test('resolveWindowBounds places a new window beside the source window when bounds are missing or collide', () => {
  const from = { x: 200, y: 140, width: 450, height: 590 };
  const sideBySide = resolveWindowBounds({
    savedBounds: null,
    fromBounds: from,
    existingBounds: [from],
    displays: [display],
  });
  assert.deepEqual(sideBySide, { x: 666, y: 140, width: 450, height: 590 });

  const collidingSaved = resolveWindowBounds({
    savedBounds: { ...from },
    fromBounds: from,
    existingBounds: [from],
    displays: [display],
  });
  assert.deepEqual(collidingSaved, { x: 666, y: 140, width: 450, height: 590 });
});

test('resolveWindowBounds falls back to left side or diagonal cascade when right side is unavailable', () => {
  const rightEdge = { x: 1420, y: 140, width: 450, height: 590 };
  const leftSide = resolveWindowBounds({
    savedBounds: null,
    fromBounds: rightEdge,
    existingBounds: [rightEdge],
    displays: [display],
  });
  assert.deepEqual(leftSide, { x: 954, y: 140, width: 450, height: 590 });

  const narrowDisplay = { workArea: { x: 0, y: 0, width: 800, height: 700 } };
  const anchor = { x: 120, y: 60, width: 450, height: 590 };
  const cascaded = resolveWindowBounds({
    savedBounds: null,
    fromBounds: anchor,
    existingBounds: [anchor],
    displays: [narrowDisplay],
  });
  assert.deepEqual(cascaded, { x: 152, y: 92, width: 450, height: 590 });
});

test('resolveWindowBounds recovers off-screen saved bounds onto an active display', () => {
  const from = { x: 100, y: 100, width: 450, height: 590 };
  const recovered = resolveWindowBounds({
    savedBounds: { x: 3200, y: 200, width: 460, height: 580 },
    fromBounds: from,
    existingBounds: [from],
    displays: [display],
  });
  assert.deepEqual(recovered, { x: 566, y: 100, width: 460, height: 580 });
});
