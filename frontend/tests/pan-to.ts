import { expect, type Locator } from "@playwright/test";

// Pans the canvas, as a user would, until the thing is inside it. The canvas
// keeps no scroll offset, so a click cannot scroll back to what an earlier step
// left beyond the left or top edge.
export async function panTo(target: Locator) {
  const page = target.page();
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  const box = (await target.boundingBox())!;
  const off = (at: number, size: number, from: number, room: number) =>
    at < from || at + size > from + room ? at - from - 24 : 0;
  const dx = off(box.x, box.width, stage.x, stage.width);
  const dy = off(box.y, box.height, stage.y, stage.height);
  if (!dx && !dy) return;
  await page.mouse.move(stage.x + stage.width / 2, stage.y + 60);
  // A sideways delta, however small, is read as a pan and not as a zoom.
  await page.mouse.wheel(dx || 1, dy);
  await expect
    .poll(async () => {
      const now = (await target.boundingBox())!;
      return (
        now.x >= stage.x &&
        now.y >= stage.y &&
        now.x + now.width <= stage.x + stage.width &&
        now.y + now.height <= stage.y + stage.height
      );
    })
    .toBe(true);
}

// Pans the canvas, as a user would, until `whole` (the card) is inside it and the
// thing itself out from
// under the minimap, which lies over the canvas's bottom right corner: a click
// brings a card beyond the right edge just into view, its last row under the
// minimap.
export async function panClear(target: Locator, whole: Locator = target) {
  await panTo(whole);
  const page = target.page();
  const under = async () => {
    const map = await page.locator(".canvas-minimap").boundingBox();
    const box = (await target.boundingBox())!;
    return map &&
      box.x + box.width > map.x &&
      box.x < map.x + map.width &&
      box.y + box.height > map.y &&
      box.y < map.y + map.height
      ? box.x + box.width - map.x + 24
      : 0;
  };
  const dx = await under();
  if (!dx) return;
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  await page.mouse.move(stage.x + stage.width / 2, stage.y + 60);
  // (Sideways only: read as a pan.)
  await page.mouse.wheel(dx, 0);
  await expect.poll(under).toBe(0);
}
