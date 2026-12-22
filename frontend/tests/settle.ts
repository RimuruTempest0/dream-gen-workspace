import type { Page } from "@playwright/test";

// Call this before reloading right after a goto. A reload forgets the calls to
// the program that are still in flight, and their replies then reach the new
// page as "Callback '…' not registered". window.wails.callbacks is the Wails
// runtime's own list of those calls. It has to stay empty for a moment, because
// one reply often starts the next call a little later.
export async function callsSettled(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        const { callbacks } = (
          window as unknown as { wails: { callbacks: object } }
        ).wails;
        let quiet = 0;
        const timer = setInterval(() => {
          quiet = Object.keys(callbacks).length ? 0 : quiet + 1;
          if (quiet < 10) return;
          clearInterval(timer);
          done();
        }, 20);
      }),
  );
}
