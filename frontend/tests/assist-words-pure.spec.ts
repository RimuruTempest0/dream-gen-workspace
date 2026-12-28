// The assistant's words name things as the interface does (0.9.18): the button it
// tells the person to press, and the card it says to the model to speak of.
import { expect, test } from "@playwright/test";
import assist from "../src/i18n/messages/assist.json" with { type: "json" };
import session from "../src/i18n/messages/assistSession.json" with { type: "json" };
import canvas from "../src/i18n/messages/canvas.json" with { type: "json" };
import go from "../../internal/i18n/messages/assist.json" with { type: "json" };

type Table = Record<string, Record<string, string>>;
const LANGUAGES = ["zh-CN", "en", "vi", "ja", "ko"];

test("the note about stopping names the button the panel has", () => {
  for (const lang of LANGUAGES) {
    const resume = (assist as Table)[lang]["assist.resume"];
    for (const words of [
      (session as Table)[lang]["assistSession.note.maxSteps"],
      (session as Table)[lang]["assistSession.note.takeover"],
      (assist as Table)[lang]["assist.composer.placeholderPaused"],
    ])
      expect(words, lang).toContain(resume);
  }
});

test("the box names the two buttons of an approval as they are", () => {
  for (const lang of LANGUAGES)
    for (const key of ["assist.question.allow", "assist.question.deny"])
      expect(
        (assist as Table)[lang]["assist.composer.placeholderApprove"],
        `${lang} ${key}`,
      ).toContain((assist as Table)[lang][key]);
});

test("the model is told the names the cards that generate have on the canvas", () => {
  for (const lang of LANGUAGES) {
    const words = (go as Table)[lang]["assist.prompt.words"].toLowerCase();
    for (const kind of ["imagegen", "videogen", "audiogen"]) {
      const name = (canvas as Table)[lang][`canvas.make.name.${kind}`];
      expect(words, `${lang} ${kind}`).toContain(name.toLowerCase());
    }
  }
});
