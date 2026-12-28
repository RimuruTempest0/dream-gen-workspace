// The pure rules of the assistant's panel and pointer (0.9.18): what Enter does
// in the composer, the longest message, what an approval answers, when the list
// follows, where the pointer may go and how long it takes, what the free part
// of the stage is beside the panel, and the view 看看 goes to.
import { test, expect } from "@playwright/test";
import {
  approvalAnswer,
  approved,
  arrowTip,
  atEnd,
  canPause,
  carried,
  clampMessage,
  clampPoint,
  freeStage,
  glideMs,
  intentSide,
  intentSlide,
  keptIn,
  messageLength,
  noticeKeys,
  onStage,
  restPoint,
  sendsOnKey,
  showPlan,
  untoldNotices,
  PANEL_OVER,
  POINTER_MARGIN,
  POINTER_TIMES,
} from "../src/assist/panelLogic";
import type { AssistItem } from "../src/assist/contract";

const enter = {
  key: "Enter",
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  isComposing: false,
  keyCode: 13,
};

test("Enter sends; Shift + Enter and an input method's Enter do not", () => {
  expect(sendsOnKey(enter)).toBe(true);
  expect(sendsOnKey({ ...enter, shiftKey: true })).toBe(false);
  expect(sendsOnKey({ ...enter, ctrlKey: true })).toBe(false);
  expect(sendsOnKey({ ...enter, altKey: true })).toBe(false);
  expect(sendsOnKey({ ...enter, metaKey: true })).toBe(false);
  // Composing Chinese, Japanese or Korean: Enter only confirms the candidate.
  expect(sendsOnKey({ ...enter, isComposing: true })).toBe(false);
  expect(sendsOnKey({ ...enter, keyCode: 229 })).toBe(false);
  expect(sendsOnKey({ ...enter, key: "a", keyCode: 65 })).toBe(false);
});

test("a message is at most 2000 characters, not units", () => {
  expect(clampMessage("abc")).toBe("abc");
  expect(clampMessage("x".repeat(2000))).toHaveLength(2000);
  expect(clampMessage("x".repeat(2001))).toHaveLength(2000);
  // 2000 characters of two units each stay whole, and none is cut in half.
  const faces = "😀".repeat(2001);
  const cut = clampMessage(faces);
  expect(messageLength(cut)).toBe(2000);
  expect(cut).toBe("😀".repeat(2000));
  expect(messageLength("好的ab")).toBe(4);
});

const question = (
  options: string[],
  answer?: string,
): Extract<AssistItem, { kind: "question" }> => ({
  kind: "question",
  id: "q",
  question: "删掉这 2 张卡片吗？",
  options,
  purpose: "approve",
  state: answer === undefined ? "open" : "answered",
  answer,
});

test("an approval answers with the question's own two options, or yes and nothing", () => {
  expect(approvalAnswer(question(["允许", "不允许"]), true)).toBe("允许");
  expect(approvalAnswer(question(["允许", "不允许"]), false)).toBe("不允许");
  expect(approvalAnswer(question([]), true)).toBe("yes");
  expect(approvalAnswer(question([]), false)).toBe("");
  expect(approved(question([], "yes"))).toBe(true);
  expect(approved(question([], ""))).toBe(false);
  expect(approved(question(["允许", "不允许"], "不允许"))).toBe(false);
  expect(approved(question(["允许", "不允许"], "允许"))).toBe(true);
});

test("the list follows while it is at the end", () => {
  const list = { scrollHeight: 1000, clientHeight: 400 };
  expect(atEnd({ ...list, scrollTop: 600 })).toBe(true);
  expect(atEnd({ ...list, scrollTop: 570 })).toBe(true);
  expect(atEnd({ ...list, scrollTop: 500 })).toBe(false);
});

test("only a turn that is working can be paused", () => {
  expect(canPause("thinking", true)).toBe(true);
  expect(canPause("asking", true)).toBe(true);
  expect(canPause("paused", true)).toBe(false);
  expect(canPause("ready", false)).toBe(false);
});

test("the pointer stays on the stage and waits at the nearest edge", () => {
  const stage = { w: 1000, h: 600 };
  expect(clampPoint({ x: 500, y: 300 }, stage)).toEqual({ x: 500, y: 300 });
  expect(clampPoint({ x: -200, y: 300 }, stage)).toEqual({
    x: POINTER_MARGIN.left,
    y: 300,
  });
  expect(clampPoint({ x: 5000, y: 900 }, stage)).toEqual({
    x: 1000 - POINTER_MARGIN.right,
    y: 600 - POINTER_MARGIN.bottom,
  });
  // A stage too small for the margins: still on it, at its start.
  expect(clampPoint({ x: 9, y: 9 }, { w: 20, h: 20 })).toEqual({
    x: POINTER_MARGIN.left,
    y: POINTER_MARGIN.top,
  });
  const rest = restPoint(stage);
  expect(clampPoint(rest, stage)).toEqual(rest);
  expect(rest.x).toBeGreaterThan(stage.w / 2);
});

test("a resting pointer goes with the canvas: by the pan and by the zoom", () => {
  const before = { x: 40, y: 60, k: 1 };
  // A pan moves it as far as the canvas.
  expect(carried({ x: 300, y: 200 }, before, { x: 90, y: 40, k: 1 })).toEqual({
    x: 350,
    y: 180,
  });
  // A zoom keeps it on the same place of the canvas: (260, 140) from the
  // canvas's corner is twice as far from it at 200%, half as far at 50%.
  expect(carried({ x: 300, y: 200 }, before, { x: 10, y: 20, k: 2 })).toEqual({
    x: 530,
    y: 300,
  });
  expect(carried({ x: 300, y: 200 }, before, { x: 10, y: 20, k: 0.5 })).toEqual(
    { x: 140, y: 90 },
  );
  // There and back is where it was.
  const away = carried({ x: 300, y: 200 }, before, { x: -900, y: 7, k: 0.25 });
  expect(carried(away, { x: -900, y: 7, k: 0.25 }, before)).toEqual({
    x: 300,
    y: 200,
  });
});

test("a tip past any edge is off the stage; on the edge it is still on", () => {
  const stage = { w: 1000, h: 600 };
  expect(onStage({ x: 0, y: 0 }, stage)).toBe(true);
  expect(onStage({ x: 1000, y: 600 }, stage)).toBe(true);
  expect(onStage({ x: -1, y: 300 }, stage)).toBe(false);
  expect(onStage({ x: 500, y: -1 }, stage)).toBe(false);
  expect(onStage({ x: 1001, y: 300 }, stage)).toBe(false);
  expect(onStage({ x: 500, y: 601 }, stage)).toBe(false);
});

test("the home drawing's tip is where the arrow's is, at any size", () => {
  expect(arrowTip({ left: 100, top: 50, width: 22, height: 24 })).toEqual({
    x: 102,
    y: 52,
  });
  const small = arrowTip({
    left: 100,
    top: 50,
    width: 18,
    height: (18 * 24) / 22,
  });
  expect(small.x).toBeCloseTo(100 + (2 * 18) / 22, 6);
  expect(small.y).toBeCloseTo(50 + (2 * 18) / 22, 6);
});

test("after a turn the words go first, then it dims, then it goes home", () => {
  expect(POINTER_TIMES).toEqual({ words: 900, dim: 5000, home: 45000 });
});

test("a longer glide takes longer, within limits, and a step of nothing none", () => {
  expect(glideMs(0)).toBe(0);
  expect(glideMs(1)).toBe(0);
  // 300 + half the distance, between 360 and 900.
  expect(glideMs(2)).toBe(360);
  expect(glideMs(40)).toBe(360);
  expect(glideMs(200)).toBe(400);
  expect(glideMs(500)).toBe(550);
  expect(glideMs(800)).toBe(700);
  expect(glideMs(1200)).toBe(900);
  expect(glideMs(5000)).toBe(900);
  expect(glideMs(300)).toBeLessThan(glideMs(600));
});

test("the words turn away from the right and bottom edges", () => {
  const stage = { w: 900, h: 600 };
  expect(intentSide({ x: 100, y: 100 }, stage)).toEqual({
    left: false,
    up: false,
  });
  expect(intentSide({ x: 800, y: 560 }, stage)).toEqual({
    left: true,
    up: true,
  });
  // By what the words measure: short ones stay on the right.
  expect(intentSide({ x: 700, y: 540 }, stage, { w: 100, h: 24 })).toEqual({
    left: false,
    up: false,
  });
  expect(intentSide({ x: 700, y: 540 }, stage, { w: 260, h: 62 })).toEqual({
    left: true,
    up: true,
  });
});

test("on a narrow stage the words slide until they are whole on it", () => {
  const narrow = { w: 244, h: 500 };
  const box = { w: 228, h: 62 };
  // Neither right nor left of the pointer: from the stage's margin.
  expect(intentSlide({ x: 122, y: 100 }, narrow, box)).toBe(8 - 122);
  expect(intentSlide({ x: 200, y: 100 }, narrow, box)).toBe(8 - 200);
  // A side that holds them is used.
  expect(intentSlide({ x: 40, y: 100 }, { w: 900, h: 500 }, box)).toBeNull();
  expect(intentSlide({ x: 800, y: 100 }, { w: 900, h: 500 }, box)).toBeNull();
  expect(keptIn(-30, 100, 500)).toBe(8);
  expect(keptIn(450, 100, 500)).toBe(392);
  expect(keptIn(200, 100, 500)).toBe(200);
});

test("an overlaid panel leaves the part beside it; with little left, controls stack", () => {
  const wide = { w: 1000, h: 600 };
  const whole = { area: wide, aside: false, tight: false };
  expect(freeStage(wide, false, true)).toEqual(whole);
  // Docked: the stage itself is already narrower.
  expect(freeStage(wide, true, false)).toEqual(whole);
  expect(freeStage(wide, true, true)).toEqual({
    area: { w: 1000 - PANEL_OVER, h: 600 },
    aside: true,
    tight: false,
  });
  // However little is left, nothing is laid out under the panel.
  expect(freeStage({ w: 600, h: 500 }, true, true)).toEqual({
    area: { w: 600 - PANEL_OVER, h: 500 },
    aside: true,
    tight: true,
  });
});

test("看看 keeps the view when the cards are in sight and moves it when not", () => {
  const area = { w: 800, h: 600 };
  const view = { x: 0, y: 0, k: 1 };
  const seen = showPlan(view, [{ x: 100, y: 100, w: 200, h: 100 }], area)!;
  expect(seen.moved).toBe(false);
  expect(seen.view).toBe(view);
  expect(seen.rect).toEqual({ x: 100, y: 100, w: 200, h: 100 });
  const far = showPlan(view, [{ x: 3000, y: 100, w: 200, h: 100 }], area)!;
  expect(far.moved).toBe(true);
  expect(far.view.k).toBe(1);
  // In the new view the cards are in the middle of the area.
  expect(far.rect.x + far.rect.w / 2).toBeCloseTo(400);
  expect(far.rect.y + far.rect.h / 2).toBeCloseTo(300);
  expect(showPlan(view, [], area)).toBeNull();
});

test("what changed since they agreed is told once, the older first", () => {
  const of = (...told: string[]) =>
    untoldNotices((key) => told.includes(key)).map((n) => n.line);
  // Told of neither: both, in the order the changes came.
  expect(of()).toEqual(["assist.history.notice", "assist.frames.notice"]);
  // Told that chats are kept: only the new one.
  expect(of("assist-history-told")).toEqual(["assist.frames.notice"]);
  // After 知道了 and after a fresh agreement every key is written: none.
  expect(noticeKeys).toEqual(["assist-history-told", "assist-frames-told"]);
  expect(of(...noticeKeys)).toEqual([]);
});
