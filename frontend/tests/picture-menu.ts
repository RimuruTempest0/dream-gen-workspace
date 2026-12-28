// The canvas toolbar's 图片 button and its menu (0.9.21), for the specs that add
// pictures from the bar.
import type { Page } from "@playwright/test";

/** The 图片 button: the one of the bar that opens a menu, in any language. */
export const pictureButton = (page: Page) =>
  page.locator('.canvas-toolbar [aria-haspopup="menu"]');

export const pictureMenu = (page: Page) => page.locator(".canvas-picture-menu");

/** An entry by its name (a line saying what it does follows the name). */
export const pictureItem = (page: Page, name: string) =>
  pictureMenu(page).getByRole("menuitem", {
    name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
  });

/** Opens the menu and chooses an entry, as a person does with the mouse. */
export async function addPicture(page: Page, name: string) {
  await pictureButton(page).click();
  await pictureItem(page, name).click();
}
