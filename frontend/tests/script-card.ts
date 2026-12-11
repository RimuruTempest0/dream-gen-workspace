// Helpers for the desktop specs of the stepped 文字稿 card (0.9.13): which step of
// a 文字稿 card is open, and 调整 of 拆成镜头 (the shot pacing and the number of
// shots are behind it).
import { expect, type Locator } from "@playwright/test";

/**
 * The buttons are pressed with a click event sent to them (a shot card may lie
 * over another script of the canvas, and then a pointer click would reach the shot).
 */
/** Opens a step of the card: 改 on a done step, 展开 on the current one while another is open. Nothing to do when it is open. */
export async function openStep(card: Locator, key: string) {
  const step = card.locator(`[data-step="${key}"]`);
  await expect(step).toBeVisible();
  if ((await step.getAttribute("data-open")) !== "true")
    await step.locator("[data-step-toggle]").dispatchEvent("click");
  await expect(step).toHaveAttribute("data-open", "true");
}

/** Opens 拆成镜头 and its 调整, so the shot pacing and the number of shots are on show. */
export async function openAdjust(card: Locator) {
  await openStep(card, "shots");
  const button = card.locator("[data-adjust]");
  await expect(button).toBeVisible();
  if ((await button.getAttribute("aria-expanded")) !== "true")
    await button.dispatchEvent("click");
  await expect(card.locator(".doc-pace")).toBeVisible();
}
