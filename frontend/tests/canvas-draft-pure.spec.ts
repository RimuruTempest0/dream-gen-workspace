// 画布 (0.9.15): 帮我写旁白, tested without a window. The three lengths and what
// they ask for at the canvas's reading speeds, what an idea may be, and what the
// window's state does with an answer: a cancelled or late one changes nothing.
import { test, expect } from "@playwright/test";
import {
  DEFAULT_DRAFT_LENGTH,
  DRAFT_FORM,
  DRAFT_IDEA_MAX,
  DRAFT_LENGTHS,
  draftReducer,
  draftSeconds,
  draftTarget,
  ideaOf,
  ideaProblem,
  draftCountLanguage,
  draftLanguage,
  readingSeconds,
  narrationUsable,
  newDraftRequestID,
  type DraftState,
} from "../src/canvas/draft";
import { SCRIPT_MAX, narrationSeconds } from "../src/canvas/script";

test("three lengths of 15, 30 and 60 seconds, 30 the default", () => {
  expect(DRAFT_LENGTHS.map((l) => [l.key, l.seconds])).toEqual([
    ["short", 15],
    ["medium", 30],
    ["long", 60],
  ]);
  expect(DEFAULT_DRAFT_LENGTH).toBe("medium");
  expect(draftSeconds("long")).toBe(60);
});

test("a length asks for characters or words at the speeds the shots are estimated with", () => {
  expect(DRAFT_LENGTHS.map((l) => draftTarget(l.key, "zh"))).toEqual([
    { count: 68, unit: "characters" },
    { count: 135, unit: "characters" },
    { count: 270, unit: "characters" },
  ]);
  expect(DRAFT_LENGTHS.map((l) => draftTarget(l.key, "English"))).toEqual([
    { count: 38, unit: "words" },
    { count: 75, unit: "words" },
    { count: 150, unit: "words" },
  ]);
  // Said without punctuation, as many characters take as many seconds (the
  // pauses of the punctuation come on top, and the window shows the estimate).
  for (const l of DRAFT_LENGTHS) {
    const chars = draftTarget(l.key, "zh").count;
    expect(
      Math.abs(narrationSeconds("字".repeat(chars)) - l.seconds),
    ).toBeLessThan(0.2);
    const words = draftTarget(l.key, "English").count;
    expect(
      Math.abs(
        narrationSeconds(Array(words).fill("word").join(" ")) - l.seconds,
      ),
    ).toBeLessThan(0.5);
  }
});

test("the language of an idea is the script with the larger share, the same cases as the program's", () => {
  // The same table as TestDraftLanguageIsTheScriptWithTheLargerShare in Go.
  for (const [idea, ui, want] of [
    ["一只流浪猫找到家", "en", "zh"],
    ["A video about 小笼包 in Shanghai", "zh-CN", "English"],
    ["Tokyo 東京 trip", "zh-CN", "English"],
    ["做 iPhone 开箱视频", "en", "zh"],
    ["東京夜景", "ja", "Japanese"],
    ["東京夜景", "zh-CN", "zh"],
    ["東京夜景", "en", "zh"],
    ["東京の夜景を撮る", "zh-CN", "Japanese"],
    ["바닷가의 아침", "en", "Korean"],
    ["Một ngày ở Hà Nội", "en", "Vietnamese"],
    ["A stray cat finds a home", "ja", "English"],
    ["Un día en París", "en", ""],
    ["2024", "en", ""],
    ["", "en", ""],
    ["东京 abcd", "en", ""],
    ["东京 abc", "en", "zh"],
  ] as const)
    expect(draftLanguage(idea, ui), `${idea} (${ui})`).toBe(want);
});

test("a length is counted in characters or words by the idea's language, and by the interface's before there is an idea", () => {
  const unit = (idea: string, ui: string) =>
    draftTarget("medium", draftCountLanguage(idea, ui)).unit;
  expect(unit("一只流浪猫找到家", "en")).toBe("characters");
  expect(unit("海辺の朝の一分間", "en")).toBe("characters");
  expect(unit("바닷가의 아침", "en")).toBe("characters");
  expect(unit("A stray cat finds a home", "zh-CN")).toBe("words");
  expect(unit("Một con mèo hoang tìm được nhà", "ja")).toBe("words");
  // A video about 小笼包 in Shanghai is English, so it is counted in words.
  expect(unit("A video about 小笼包 in Shanghai", "zh-CN")).toBe("words");
  expect(unit("Un día en París", "zh-CN")).toBe("words");
  // No idea yet: the interface's language says.
  expect(unit("", "zh-CN")).toBe("characters");
  expect(unit("  ", "ja")).toBe("characters");
  expect(unit("", "ko")).toBe("characters");
  expect(unit("", "en")).toBe("words");
  expect(unit("", "vi")).toBe("words");
});

test("the reading time of a narration is the canvas's own estimate in whole seconds", () => {
  expect(readingSeconds("字".repeat(135))).toBe(30);
  expect(readingSeconds("字")).toBe(1);
  expect(readingSeconds("")).toBe(1);
  expect(readingSeconds(Array(75).fill("word").join(" "))).toBe(30);
});

test("an idea has to be there, and at most 200 characters", () => {
  expect(DRAFT_IDEA_MAX).toBe(200);
  expect(ideaProblem("")).toBe("empty");
  expect(ideaProblem("  \n\t ")).toBe("empty");
  expect(ideaProblem("一只流浪猫找到家")).toBeNull();
  expect(ideaProblem("字".repeat(200))).toBeNull();
  expect(ideaProblem("字".repeat(201))).toBe("long");
  // The spaces around it do not count, and a character is a character (not a code unit).
  expect(ideaProblem(" " + "字".repeat(200) + " ")).toBeNull();
  expect(ideaProblem("😀".repeat(200))).toBeNull();
  expect(ideaProblem("😀".repeat(201))).toBe("long");
  expect(ideaOf("  海边的清晨\n")).toBe("海边的清晨");
});

test("a narration can be used when it says something and fits a 文字稿", () => {
  expect(narrationUsable("")).toBe(false);
  expect(narrationUsable("  \n")).toBe(false);
  expect(narrationUsable("清晨的海边很安静。")).toBe(true);
  expect(narrationUsable("字".repeat(SCRIPT_MAX))).toBe(true);
  expect(narrationUsable("字".repeat(SCRIPT_MAX + 1))).toBe(false);
});

test("a request has a name the program accepts", () => {
  const a = newDraftRequestID();
  expect(a).toMatch(/^[0-9a-zA-Z_-]{1,64}$/);
  expect(newDraftRequestID()).not.toBe(a);
});

const waiting = (
  id: string,
  prior = "",
  at = 1000,
  priorTrimmed = false,
): DraftState => ({
  kind: "waiting",
  id,
  at,
  prior,
  priorTrimmed,
});

test("asking moves to waiting, the answer to the result", () => {
  let s = draftReducer(DRAFT_FORM, { type: "start", id: "a", at: 1000 });
  expect(s).toEqual(waiting("a"));
  s = draftReducer(s, {
    type: "answer",
    id: "a",
    text: "旁白。",
    trimmed: false,
  });
  expect(s).toEqual({ kind: "result", text: "旁白。", trimmed: false });
});

test("a cancelled request changes nothing when its answer comes", () => {
  let s = draftReducer(DRAFT_FORM, { type: "start", id: "a", at: 1 });
  s = draftReducer(s, { type: "cancel", id: "a" });
  expect(s).toEqual(DRAFT_FORM);
  // The answer and the failure of the request that was given up are ignored.
  expect(
    draftReducer(s, { type: "answer", id: "a", text: "晚了", trimmed: false }),
  ).toBe(s);
  expect(draftReducer(s, { type: "fail", id: "a", error: "已取消" })).toBe(s);
});

test("a late answer of an earlier request is ignored while a newer one waits", () => {
  let s = draftReducer(DRAFT_FORM, { type: "start", id: "a", at: 1 });
  s = draftReducer(s, { type: "cancel", id: "a" });
  s = draftReducer(s, { type: "start", id: "b", at: 2 });
  expect(
    draftReducer(s, { type: "answer", id: "a", text: "旧的", trimmed: false }),
  ).toBe(s);
  expect(draftReducer(s, { type: "fail", id: "a", error: "旧的" })).toBe(s);
  expect(draftReducer(s, { type: "cancel", id: "a" })).toBe(s);
  expect(
    draftReducer(s, { type: "answer", id: "b", text: "新的", trimmed: true }),
  ).toEqual({
    kind: "result",
    text: "新的",
    trimmed: true,
  });
});

test("an answer when nothing is waited for changes nothing", () => {
  const result: DraftState = { kind: "result", text: "旁白。", trimmed: false };
  for (const s of [DRAFT_FORM, result]) {
    expect(
      draftReducer(s, { type: "answer", id: "a", text: "x", trimmed: false }),
    ).toBe(s);
    expect(draftReducer(s, { type: "fail", id: "a", error: "x" })).toBe(s);
    expect(draftReducer(s, { type: "cancel", id: "a" })).toBe(s);
  }
});

test("a failure is said in the form until the next try", () => {
  let s = draftReducer(DRAFT_FORM, { type: "start", id: "a", at: 1 });
  s = draftReducer(s, { type: "fail", id: "a", error: "语言模型没有回应" });
  expect(s).toEqual({ kind: "form", error: "语言模型没有回应" });
  // The next try takes it away.
  s = draftReducer(s, { type: "start", id: "b", at: 2 });
  expect(s).toEqual(waiting("b", "", 2));
  expect((s as { error?: string }).error).toBeUndefined();
});

test("writing again keeps the narration that is there if the new try fails or is cancelled", () => {
  const edited: DraftState = {
    kind: "result",
    text: "改过的旁白。",
    trimmed: true,
  };
  let s = draftReducer(edited, { type: "start", id: "b", at: 5 });
  expect(s).toEqual(waiting("b", "改过的旁白。", 5, true));
  expect(draftReducer(s, { type: "fail", id: "b", error: "没回应" })).toEqual({
    kind: "result",
    text: "改过的旁白。",
    trimmed: true,
    error: "没回应",
  });
  expect(draftReducer(s, { type: "cancel", id: "b" })).toEqual(edited);
  // And an answer replaces it.
  s = draftReducer(s, {
    type: "answer",
    id: "b",
    text: "新旁白。",
    trimmed: false,
  });
  expect(s).toEqual({ kind: "result", text: "新旁白。", trimmed: false });
});

test("the result can be edited, and the idea changed again", () => {
  let s: DraftState = { kind: "result", text: "一。", trimmed: true };
  s = draftReducer(s, { type: "edit", text: "二。" });
  // Edited by hand, it is no longer the text that was cut.
  expect(s).toEqual({ kind: "result", text: "二。", trimmed: false });
  expect(draftReducer(s, { type: "back" })).toEqual(DRAFT_FORM);
  // Editing and going back mean nothing outside a result.
  expect(draftReducer(DRAFT_FORM, { type: "edit", text: "x" })).toBe(
    DRAFT_FORM,
  );
  expect(draftReducer(waiting("a"), { type: "back" })).toEqual(waiting("a"));
  expect(draftReducer(s, { type: "reset" })).toEqual(DRAFT_FORM);
});
