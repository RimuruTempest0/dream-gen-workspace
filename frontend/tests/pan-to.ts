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
