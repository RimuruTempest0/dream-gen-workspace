// Before the first desktop spec: the QA window is the one the specs are written
// for. Its page is drawn at 100% on any display (scripts\desktop-qa.ps1 starts
// the webview so), and here its inside is made 1424 x 881 real pixels, what the
// program's window has on a display at 100%. So which picture size a card asks
// for, the width of a hairline, a step of the wheel and the pictures in docs\ do
// not change with the scale of the display. A window that is not so stops the
// run here and says why, rather than in the specs that count device pixels.
import { chromium } from "@playwright/test";

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const INSIDE = { width: 1424, height: 881 };

type QAWindow = {
  go?: {
    main?: {
      App?: { QAPinWindow?: (w: number, h: number) => Promise<number[]> };
    };
  };
};

export default async function desktopScreen() {
  const browser = await chromium.connectOverCDP(cdp);
  try {
    const page = browser.contexts()[0].pages()[0];
    const scale = await page.evaluate(() => window.devicePixelRatio);
    if (scale !== 1)
      throw new Error(
        `The QA window draws its page at ${Math.round(scale * 100)}%, not at 100%. ` +
          "Start it with scripts\\qa.ps1 (or scripts\\desktop-qa.ps1): they build the " +
          "QA program so that it draws at 100% on any display.",
      );
    await page.evaluate(
      ({ width, height }) =>
        (window as unknown as QAWindow).go?.main?.App?.QAPinWindow?.(
          width,
          height,
        ),
      INSIDE,
    );
    // The page hears of its new size a moment after the window has it.
    const seen = { width: 0, height: 0 };
    for (let i = 0; i < 50; i++) {
      Object.assign(
        seen,
        await page.evaluate(() => ({
          width: window.innerWidth,
          height: window.innerHeight,
        })),
      );
      if (seen.width === INSIDE.width && seen.height === INSIDE.height) return;
      await page.waitForTimeout(100);
    }
    throw new Error(
      `The inside of the QA window is ${seen.width} x ${seen.height}, not ` +
        `${INSIDE.width} x ${INSIDE.height}: the QA program is older than this ` +
        "checkout (scripts\\qa.ps1 builds it), or its window cannot take that size.",
    );
  } finally {
    // Leaves the QA program running: this only ends the connection.
    await browser.close();
  }
}
