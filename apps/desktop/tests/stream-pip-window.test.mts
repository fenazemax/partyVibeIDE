import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeCenteredBoundsOnDisplay,
  isBoundsVisibleOnDisplays,
} from '../src/daemon/stream-window-geometry.ts';
import {
  clampPipRect,
  computeMaxPipWidth,
  computePipHeightForWidth,
  defaultPipRect,
  PIP_HEADER_HEIGHT,
  PIP_MARGIN,
  PIP_MIN_WIDTH,
  resizePipRect,
} from '../src/renderer/src/utils/streamPipGeometry.ts';

test('streamPipGeometry resizes PiP across corners and edges while preserving video aspect ratio (#146)', () => {
  const viewport = { width: 1440, height: 900 };
  const aspect = 16 / 9;
  const origin = defaultPipRect(viewport, aspect);
  assert.equal(origin.width, 380);
  assert.equal(origin.height, computePipHeightForWidth(380, aspect));

  // Drag top-left corner outward (negative dx/dy) -> bottom-right corner stays anchored
  const originRight = origin.left + origin.width;
  const originBottom = origin.top + origin.height;
  const enlarged = resizePipRect(origin, 'nw', -320, -180, viewport, aspect);
  assert.equal(enlarged.width, 700);
  assert.equal(enlarged.height, computePipHeightForWidth(700, aspect));
  assert.equal(enlarged.left + enlarged.width, originRight);
  assert.equal(enlarged.top + enlarged.height, originBottom);

  // Drag bottom-right corner inward -> clamps to PIP_MIN_WIDTH without collapsing
  const shrunk = resizePipRect(origin, 'se', -500, -500, viewport, aspect);
  assert.equal(shrunk.width, PIP_MIN_WIDTH);
  assert.equal(shrunk.height, computePipHeightForWidth(PIP_MIN_WIDTH, aspect));
  assert.equal(shrunk.left, origin.left);
  assert.equal(shrunk.top, origin.top);

  // Drag north edge upward to extreme -> stays inside viewport and preserves aspect ratio
  const maxed = resizePipRect(origin, 'n', 0, -2000, viewport, aspect);
  const maxW = computeMaxPipWidth(viewport, aspect);
  assert.ok(maxed.width <= maxW);
  assert.ok(maxed.left >= PIP_MARGIN);
  assert.ok(maxed.top >= PIP_MARGIN);
  assert.ok(maxed.left + maxed.width <= viewport.width - PIP_MARGIN);
  assert.ok(maxed.top + maxed.height <= viewport.height - PIP_MARGIN);
  const videoH = maxed.height - PIP_HEADER_HEIGHT;
  assert.ok(Math.abs(maxed.width / videoH - aspect) < 0.05);
});

test('clampPipRect keeps saved PiP rect inside resized IDE viewport (#146)', () => {
  const saved = { left: 1200, top: 750, width: 900, height: 542 };
  const smallViewport = { width: 1024, height: 640 };
  const clamped = clampPipRect(saved, smallViewport, 16 / 9);
  assert.ok(clamped.left >= PIP_MARGIN);
  assert.ok(clamped.top >= PIP_MARGIN);
  assert.ok(clamped.left + clamped.width <= smallViewport.width - PIP_MARGIN);
  assert.ok(clamped.top + clamped.height <= smallViewport.height - PIP_MARGIN);
});

test('stream-window-geometry validates display visibility and centers popout bounds on target monitor (#146)', () => {
  const displays = [
    { x: 0, y: 0, width: 1920, height: 1040 },
    { x: 1920, y: 0, width: 2560, height: 1400 },
  ];

  // Bounds on secondary monitor are visible
  assert.equal(
    isBoundsVisibleOnDisplays({ x: 2200, y: 120, width: 960, height: 540 }, displays),
    true,
  );
  // Bounds on disconnected third monitor are rejected
  assert.equal(
    isBoundsVisibleOnDisplays({ x: 5200, y: 120, width: 960, height: 540 }, displays),
    false,
  );

  // Centering on secondary monitor places window cleanly inside its workArea
  const centered = computeCenteredBoundsOnDisplay(displays[1]!, 960, 540);
  assert.equal(centered.width, 960);
  assert.equal(centered.height, 540);
  assert.equal(centered.x, 1920 + Math.round((2560 - 960) / 2));
  assert.equal(centered.y, Math.round((1400 - 540) / 2));

  // Centering on small display clamps to 90% of workArea
  const smallDisplay = { x: 0, y: 0, width: 800, height: 500 };
  const clamped = computeCenteredBoundsOnDisplay(smallDisplay, 1280, 720);
  assert.equal(clamped.width, 720);
  assert.equal(clamped.height, 450);
});
