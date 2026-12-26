import type { Locator, Page } from "@playwright/test";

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

// Resolves when no finite animation or transition runs in the target's subtree (or after 2 s): wait with it before axe or a box measurement.
export async function motionSettled(target: Page | Locator) {
  const root = "goto" in target ? target.locator(":root") : target;
  await root.evaluate(async (el) => {
    const until = performance.now() + 2000;
    for (;;) {
      // A frame first: what a press or the last ending set off has begun by then.
      await new Promise((done) => {
        requestAnimationFrame(done);
        setTimeout(done, 100);
      });
      const running = el
        .getAnimations({ subtree: true })
        .filter(
          (a) =>
            a.playState === "running" &&
            a.effect?.getComputedTiming().iterations !== Infinity,
        );
      const left = until - performance.now();
      if (!running.length || left <= 0) return;
      // (A cancelled one rejects: it is over too.)
      await Promise.race([
        Promise.allSettled(running.map((a) => a.finished)),
        new Promise((done) => setTimeout(done, left)),
      ]);
    }
  });
}
