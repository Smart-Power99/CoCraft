import assert from "node:assert/strict";
import test from "node:test";
import { zoomAround, fitViewport, layoutGrid, MAX_ZOOM } from "../vendor/open-vetta/canvas.ts";

test("clamped zoom keeps the canvas point under the cursor", () => {
  const view = zoomAround({ x: -80, y: 30, zoom: 2 }, 100, 200, 60);
  assert.equal(view.zoom, MAX_ZOOM);
  assert.equal((200 - view.x) / view.zoom, 140);
  assert.equal((60 - view.y) / view.zoom, 15);
});
test("fit centers negative positions and preserves padding", () => {
  const size = { width: 320, height: 400 };
  assert.equal(fitViewport(null, size, 10), null);
  assert.deepEqual(fitViewport({ x: -200, y: -100, width: 600, height: 200 }, size, 10), {
    x: 110,
    y: 200,
    zoom: 0.5,
  });
});
test("grid respects visual order, variable device sizes and shared coordinates", () => {
  const items = [
    { id: "watch", x: 50, y: 20, width: 208, height: 248 },
    { id: "phone", x: 100, y: 70, width: 390, height: 844 },
    { id: "web", x: 0, y: 30, width: 1440, height: 900 },
  ];
  const grid = layoutGrid(
    items,
    { order: ["phone", "watch", "web"], columns: 2, gapX: 60, gapY: 100 },
    { x: 0, y: 0 },
  );
  assert.deepEqual(grid.get("watch"), { x: 1500, y: 0 });
  assert.deepEqual(grid.get("web"), { x: 0, y: 944 });
  assert.equal(items[0]?.x, 50);
});
