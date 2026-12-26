// 成片组件: what is said where it cannot be downloaded. Only a reader who can get
// the full package is told to get it; the others are told of the folder, or of
// 提供方.
import { test, expect } from "@playwright/test";
import canvas from "../src/i18n/messages/canvas.json" with { type: "json" };
import component from "../src/i18n/messages/component.json" with { type: "json" };
import { noDownloadWords } from "../src/canvas/component";

const FULL_PACKAGE: Record<keyof typeof component, RegExp> = {
  "zh-CN": /完整包/,
  en: /full package/i,
  vi: /gói đầy đủ/i,
  ja: /フルパッケージ/,
  ko: /전체 패키지/,
};

test("who cannot get the full package is not told to get it", () => {
  for (const [lang, full] of Object.entries(FULL_PACKAGE)) {
    const table: Record<string, string> = {
      ...canvas[lang as keyof typeof canvas],
      ...component[lang as keyof typeof component],
    };
    const say = (from: string) => {
      const words = noDownloadWords(from);
      return [table[words.film], table[words.auto]];
    };
    for (const text of say("package")) expect(text, lang).toMatch(full);
    for (const from of ["folder", "provider"])
      for (const text of say(from)) {
        expect(text, `${lang} ${from}`).toBeTruthy();
        expect(text, `${lang} ${from}`).not.toMatch(full);
      }
    // The folder is named to who can restore it, not to who has to ask.
    for (const text of say("folder")) expect(text, lang).toContain("ffmpeg");
    for (const text of say("provider"))
      expect(text, lang).not.toContain("ffmpeg");
  }
});
