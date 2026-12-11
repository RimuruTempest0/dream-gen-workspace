// 画布 (0.9.6): what the next step of a 文字稿 card is, tested without a window.
// The card (and, in ticket 05, the 成片 card) shows only what this says: which of
// 文字稿 → 镜头 → 出图 → 片段 → 成片 are done, the one main button, or why there is
// none and where to go.
import { test, expect } from "@playwright/test";
import type {
  CanvasFilmCard,
  CanvasScriptCard,
  CanvasShotCard,
} from "../src/api";
import {
  STEP_KEYS,
  needsPick,
  nextStepOf,
  scriptNextStep,
  type NextStepInput,
} from "../src/canvas/nextStep";
import type { CanvasProgress } from "../src/canvas/progress";

const script = (text = "海边的清晨。风很大。"): CanvasScriptCard => ({
  id: "s1",
  kind: "script",
  x: 0,
  y: 0,
  w: 380,
  h: 400,
  text,
});
const shot = (i: number, extra: Partial<CanvasShotCard> = {}): CanvasShotCard =>
  ({
    id: `h${i}`,
    kind: "shot",
    x: 0,
    y: 0,
    w: 340,
    h: 600,
    scriptID: "s1",
    order: i,
    narration: `旁白${i}`,
    visual: `画面${i}`,
    seconds: 4,
    ...extra,
  }) as CanvasShotCard;
// A shot with two pictures, the second one picked.
const drawn = (i: number, extra: Partial<CanvasShotCard> = {}) =>
  shot(i, { candidates: [`a${i}`, `b${i}`], chosen: `b${i}`, ...extra });
const clipped = (i: number, extra: Partial<CanvasShotCard> = {}) =>
  drawn(i, { clips: [`c${i}`], ...extra });

const all = { llm: true, image: true, video: true };
const input = (extra: Partial<NextStepInput> = {}): NextStepInput => ({
  script: script(),
  shots: [],
  stale: false,
  splitting: false,
  makingImages: new Set(),
  makingClips: new Set(),
  filmCard: false,
  filmMade: false,
  models: all,
  ...extra,
});
const done = (r: ReturnType<typeof nextStepOf>) =>
  r.steps.filter((s) => s.done).map((s) => s.key);

test("the way is the six 文字稿的步骤: 写旁白, 拆成镜头, 让镜头像同一个故事, 出图, 生成片段, 拼成片", () => {
  expect(STEP_KEYS).toEqual([
    "script",
    "shots",
    "look",
    "images",
    "clips",
    "film",
  ]);
  expect(nextStepOf(input()).steps.map((s) => s.key)).toEqual([...STEP_KEYS]);
});

test("让镜头像同一个故事 is the current step once the split is there, and it is done when a shot has a picture or is being drawn", () => {
  const split = nextStepOf(input({ shots: [shot(1), shot(2)] }));
  expect(done(split)).toEqual(["script", "shots"]);
  expect(split.current).toBe("look");
  // The main button of that step is 为全部镜头出图 (or the way to the 图片模型).
  expect(split.main).toEqual({
    kind: "action",
    action: "draw",
    missing: [1, 2],
  });
  const noModel = nextStepOf(
    input({ shots: [shot(1)], models: { ...all, image: false } }),
  );
  expect(noModel.current).toBe("look");
  expect(noModel.main).toEqual({
    kind: "blocked",
    reason: "model",
    model: "image",
  });
  // One picture is enough ...
  const drawing = nextStepOf(input({ shots: [drawn(1), shot(2)] }));
  expect(done(drawing)).toEqual(["script", "shots", "look"]);
  expect(drawing.current).toBe("images");
  // ... and so is a shot that waits for pictures.
  const waiting = nextStepOf(
    input({ shots: [shot(1), shot(2)], makingImages: new Set(["h1"]) }),
  );
  expect(done(waiting)).toEqual(["script", "shots", "look"]);
  expect(waiting.current).toBe("images");
  // Not before the split is done: a stale text or a running split is at 镜头.
  const stale = nextStepOf(input({ shots: [drawn(1)], stale: true }));
  expect(done(stale)).toEqual(["script"]);
  const splitting = nextStepOf(input({ shots: [drawn(1)], splitting: true }));
  expect(done(splitting)).toEqual(["script"]);
});

test("without any text the main button is 写文字稿, and no model is asked for", () => {
  const r = nextStepOf(
    input({
      script: script("  \n "),
      models: { llm: false, image: false, video: false },
    }),
  );
  expect(r.main).toEqual({ kind: "action", action: "write", missing: [] });
  expect(done(r)).toEqual([]);
  expect(r.current).toBe("script");
});

test("with text and no shots the main button is 拆成镜头", () => {
  const r = nextStepOf(input());
  expect(r.main).toEqual({ kind: "action", action: "split", missing: [] });
  expect(done(r)).toEqual(["script"]);
  expect(r.current).toBe("shots");
});

test("splitting without a 语言模型 is blocked, with a way to the 语言模型 tab", () => {
  const r = nextStepOf(input({ models: { ...all, llm: false } }));
  expect(r.main).toEqual({ kind: "blocked", reason: "model", model: "llm" });
});

test("while a split runs the card says so and offers no button", () => {
  const r = nextStepOf(input({ splitting: true, shots: [shot(1)] }));
  expect(r.main).toEqual({ kind: "busy", what: "split" });
  expect(done(r)).toEqual(["script"]);
});

test("with shots and no pictures the main button is 为全部镜头出图, naming the shots without one", () => {
  const r = nextStepOf(input({ shots: [shot(1), shot(2), shot(3)] }));
  expect(r.main).toEqual({
    kind: "action",
    action: "draw",
    missing: [1, 2, 3],
  });
  expect(done(r)).toEqual(["script", "shots"]);
  expect(r.current).toBe("look");
  // Some are drawn: the button is the same, the list is the ones left.
  const some = nextStepOf(
    input({ shots: [drawn(1), shot(2), drawn(3)], models: all }),
  );
  expect(some.main).toEqual({ kind: "action", action: "draw", missing: [2] });
});

test("drawing without an 图片模型 is blocked, with a way to the 图片模型 tab", () => {
  const r = nextStepOf(
    input({ shots: [shot(1)], models: { ...all, image: false } }),
  );
  expect(r.main).toEqual({ kind: "blocked", reason: "model", model: "image" });
});

test("while the pictures of a shot are being made the card waits", () => {
  const r = nextStepOf(
    input({
      shots: [drawn(1), shot(2), shot(3)],
      makingImages: new Set(["h2", "h3"]),
    }),
  );
  expect(r.main).toEqual({ kind: "busy", what: "images" });
  expect(r.current).toBe("images");
});

test("pictures that are not picked yet block the way on, naming the shots", () => {
  const r = nextStepOf(
    input({
      shots: [
        drawn(1),
        shot(2, { candidates: ["a2", "b2"] }),
        shot(3, { candidates: ["a3", "b3"] }),
      ],
    }),
  );
  expect(r.main).toEqual({ kind: "blocked", reason: "pick", shots: [2, 3] });
  expect(done(r)).toEqual(["script", "shots", "look"]);
});

test("a shot with only one picture has nothing to pick", () => {
  expect(needsPick(shot(1, { candidates: ["a"] }))).toBe(false);
  expect(needsPick(shot(1))).toBe(false);
  expect(needsPick(shot(1, { candidates: ["a", "b"] }))).toBe(true);
  expect(needsPick(shot(1, { candidates: ["a", "b"], chosen: "a" }))).toBe(
    false,
  );
  // A pick that is no longer among the pictures is no pick.
  expect(needsPick(shot(1, { candidates: ["a", "b"], chosen: "z" }))).toBe(
    true,
  );
  const r = nextStepOf(
    input({ shots: [shot(1, { candidates: ["a"] }), drawn(2)] }),
  );
  expect(r.main).toMatchObject({ kind: "action", action: "clips" });
});

test("with every shot picked the main button is 为全部镜头生成片段, naming the shots without one", () => {
  const r = nextStepOf(input({ shots: [drawn(1), drawn(2)] }));
  expect(r.main).toEqual({ kind: "action", action: "clips", missing: [1, 2] });
  expect(done(r)).toEqual(["script", "shots", "look", "images"]);
  expect(r.current).toBe("clips");
  const some = nextStepOf(input({ shots: [clipped(1), drawn(2), clipped(3)] }));
  expect(some.main).toEqual({ kind: "action", action: "clips", missing: [2] });
});

test("making clips without a 视频模型 is blocked, with a way to the 视频模型 tab", () => {
  const r = nextStepOf(
    input({ shots: [drawn(1)], models: { ...all, video: false } }),
  );
  expect(r.main).toEqual({ kind: "blocked", reason: "model", model: "video" });
});

test("while clips are being made the card waits", () => {
  const r = nextStepOf(
    input({ shots: [clipped(1), drawn(2)], makingClips: new Set(["h2"]) }),
  );
  expect(r.main).toEqual({ kind: "busy", what: "clips" });
  expect(r.current).toBe("clips");
});

test("with every clip there the main button goes to the 成片, and to the card when there is one", () => {
  const shots = [clipped(1), clipped(2)];
  const first = nextStepOf(input({ shots }));
  expect(first.main).toEqual({
    kind: "action",
    action: "film",
    missing: [],
    hasCard: false,
  });
  expect(done(first)).toEqual(["script", "shots", "look", "images", "clips"]);
  expect(first.current).toBe("film");
  const card = nextStepOf(input({ shots, filmCard: true }));
  expect(card.main).toMatchObject({ action: "film", hasCard: true });
  expect(card.current).toBe("film");
  // A film that is made completes the progress; the button still goes to it.
  const made = nextStepOf(input({ shots, filmCard: true, filmMade: true }));
  expect(done(made)).toEqual([...STEP_KEYS]);
  expect(made.current).toBeNull();
  expect(made.main).toMatchObject({ action: "film", hasCard: true });
});

test("the film button needs no model", () => {
  const r = nextStepOf(
    input({
      shots: [clipped(1)],
      models: { llm: false, image: false, video: false },
    }),
  );
  expect(r.main).toMatchObject({ kind: "action", action: "film" });
});

test("a text changed after the split takes the progress back to 镜头", () => {
  const shots = [clipped(1), clipped(2)];
  const r = nextStepOf(
    input({ shots, stale: true, filmCard: true, filmMade: true }),
  );
  expect(done(r)).toEqual(["script"]);
  expect(r.current).toBe("shots");
  expect(r.main).toEqual({ kind: "action", action: "split", missing: [] });
  // And with no 语言模型 it says so.
  const blocked = nextStepOf(
    input({ shots, stale: true, models: { ...all, llm: false } }),
  );
  expect(blocked.main).toEqual({
    kind: "blocked",
    reason: "model",
    model: "llm",
  });
});

test("a text emptied after the split is 写文字稿 again", () => {
  const r = nextStepOf(
    input({ script: script(""), shots: [drawn(1)], stale: true }),
  );
  expect(r.main).toEqual({ kind: "action", action: "write", missing: [] });
  expect(done(r)).toEqual([]);
});

test("shots are named by their number, in order, whatever order they arrive in", () => {
  const r = nextStepOf(input({ shots: [shot(3), shot(1), shot(2)] }));
  expect(r.main).toMatchObject({ missing: [1, 2, 3] });
});

test("the next step of a script is worked out from the cards of the canvas, ignoring other scripts' cards", () => {
  const other = shot(1, { id: "o1", scriptID: "s2" });
  const filmCard: CanvasFilmCard = {
    id: "f1",
    kind: "film",
    x: 0,
    y: 0,
    w: 380,
    h: 640,
    scriptID: "s1",
  };
  const ctx = {
    stale: false,
    splitting: false,
    makingImages: new Set<string>(),
    makingClips: new Set<string>(),
    filmMade: false,
    models: all,
  };
  const cards = [script(), other, clipped(1), clipped(2)];
  const first = scriptNextStep(cards, script(), ctx);
  expect(first.main).toMatchObject({ action: "film", hasCard: false });
  const withCard = scriptNextStep([...cards, filmCard], script(), ctx);
  expect(withCard.main).toMatchObject({ action: "film", hasCard: true });
  // The other script's shot has nothing drawn: it does not hold this one back.
  expect(done(withCard)).toEqual([
    "script",
    "shots",
    "look",
    "images",
    "clips",
  ]);
});

const summary = (r: ReturnType<typeof nextStepOf>, key: string) =>
  r.steps.find((s) => s.key === key)?.summary;

test("a step that is not done has no summary; a done one says what it came to", () => {
  const fresh = nextStepOf(input({ script: script("  \n") }));
  expect(fresh.steps.every((s) => s.summary === null)).toBe(true);
  const r = nextStepOf(input({ script: script("海边的清晨。") }));
  // The count is the card's: every character of the text.
  expect(summary(r, "script")).toEqual({ kind: "script", chars: 6 });
  expect(summary(r, "shots")).toBeNull();
});

test("the summary of 拆成镜头 is the shot count and the pace, or what was asked and what came out", () => {
  const shots = [shot(1), shot(2), shot(3), shot(4)];
  const plain = nextStepOf(input({ shots }));
  expect(summary(plain, "shots")).toEqual({
    kind: "shots",
    count: 4,
    pace: "moderate",
    asked: 0,
    got: 0,
  });
  const asked = nextStepOf(
    input({
      script: { ...script(), pace: "compact", shotCount: 6, shotGot: 4 },
      shots,
    }),
  );
  expect(summary(asked, "shots")).toEqual({
    kind: "shots",
    count: 4,
    pace: "compact",
    asked: 6,
    got: 4,
  });
});

test("the summary of 让镜头像同一个故事 is whether a look is written and how many 角色图 there are", () => {
  const shots = [drawn(1), shot(2)];
  const none = nextStepOf(input({ shots }));
  expect(summary(none, "look")).toEqual({
    kind: "look",
    look: false,
    characterImages: 0,
  });
  const some = nextStepOf(
    input({
      script: { ...script(), look: " 水彩风，女孩穿红衣 " },
      shots,
      characterImages: 2,
    }),
  );
  expect(summary(some, "look")).toEqual({
    kind: "look",
    look: true,
    characterImages: 2,
  });
  // A look of blanks is none.
  const blank = nextStepOf(
    input({ script: { ...script(), look: "  " }, shots }),
  );
  expect(summary(blank, "look")).toMatchObject({ look: false });
});

test("the summaries of 出图, 生成片段 and 拼成片 count the shots with a picked picture, the shots with a clip, and the film", () => {
  const r = nextStepOf(
    input({
      shots: [clipped(1), clipped(2), clipped(3)],
      filmCard: true,
      filmMade: true,
    }),
  );
  expect(summary(r, "images")).toEqual({ kind: "images", picked: 3, total: 3 });
  expect(summary(r, "clips")).toEqual({ kind: "clips", withClip: 3, total: 3 });
  expect(summary(r, "film")).toEqual({ kind: "film" });
  // One picture is a picked picture.
  const one = nextStepOf(
    input({ shots: [shot(1, { candidates: ["a"] }), drawn(2)] }),
  );
  expect(summary(one, "images")).toEqual({
    kind: "images",
    picked: 2,
    total: 2,
  });
});

// The program's answer the rail's ring is made of (progress.ts): the whole round,
// and the same count for the script "s1" (and for another one, "s2", at work too).
const round = (
  images: [number, number],
  clips: [number, number] = [0, 0],
  others: [number, number] = [0, 0],
): CanvasProgress => ({
  state: "running",
  images: { done: images[0] + others[0], total: images[1] + others[1] },
  clips: { done: clips[0] + others[0], total: clips[1] + others[1] },
  films: { done: 0, total: 0, fraction: 0 },
  scripts: {
    s1: {
      images: { done: images[0], total: images[1] },
      clips: { done: clips[0], total: clips[1] },
    },
    s2: {
      images: { done: others[0], total: others[1] },
      clips: { done: others[0], total: others[1] },
    },
  },
});

test("nothing is under way: no running part, no failed shots", () => {
  const r = nextStepOf(input({ shots: [drawn(1), shot(2)] }));
  expect(r.running).toBeNull();
  expect(r.failed).toEqual({ images: [], clips: [] });
});

test("a split under way is the running part, with when it began", () => {
  const r = nextStepOf(
    input({
      shots: [shot(1)],
      splitting: true,
      startedAt: { split: "2026-12-11T10:00:00Z" },
    }),
  );
  expect(r.running).toEqual({
    what: "split",
    startedAt: "2026-12-11T10:00:00Z",
  });
  // Without a start time it is still running.
  expect(
    nextStepOf(input({ shots: [shot(1)], splitting: true })).running,
  ).toEqual({
    what: "split",
    startedAt: undefined,
  });
});

test("the pictures under way show the done / total of the same answer the rail's ring is made of", () => {
  const r = nextStepOf(
    input({
      shots: [drawn(1), shot(2), shot(3)],
      makingImages: new Set(["h2", "h3"]),
      progress: round([6, 8], [1, 2]),
    }),
  );
  expect(r.running).toEqual({ what: "images", counts: { done: 6, total: 8 } });
  // The answer is not there (yet) or has no pictures: no numbers, not made-up ones.
  const none = nextStepOf(
    input({ shots: [shot(1)], makingImages: new Set(["h1"]) }),
  );
  expect(none.running).toEqual({ what: "images", counts: null });
  const empty = nextStepOf(
    input({
      shots: [shot(1)],
      makingImages: new Set(["h1"]),
      progress: round([0, 0]),
    }),
  );
  expect(empty.running).toEqual({ what: "images", counts: null });
});

test("a script's numbers are its own: the work of the other scripts, and of 生成图片, is in the ring and not on the card", () => {
  const r = nextStepOf(
    input({
      shots: [drawn(1), shot(2)],
      makingImages: new Set(["h2"]),
      progress: round([2, 4], [1, 3], [5, 9]),
    }),
  );
  expect(r.running).toEqual({ what: "images", counts: { done: 2, total: 4 } });
  const c = nextStepOf(
    input({
      shots: [drawn(1), drawn(2)],
      makingClips: new Set(["h2"]),
      progress: round([2, 4], [1, 3], [5, 9]),
    }),
  );
  expect(c.running).toMatchObject({
    what: "clips",
    counts: { done: 1, total: 3 },
  });
  // Only the other script has work in the round: this card has no numbers.
  const alone = round([0, 0], [0, 0], [5, 9]);
  delete alone.scripts?.s1;
  expect(
    nextStepOf(
      input({
        shots: [shot(1)],
        makingImages: new Set(["h1"]),
        progress: alone,
      }),
    ).running,
  ).toEqual({ what: "images", counts: null });
  // An answer without the breakdown (an older program) gives no numbers either.
  const plain = round([2, 4]);
  delete plain.scripts;
  expect(
    nextStepOf(
      input({
        shots: [shot(1)],
        makingImages: new Set(["h1"]),
        progress: plain,
      }),
    ).running,
  ).toEqual({ what: "images", counts: null });
});

test("clips under way show done / total and when they began", () => {
  const r = nextStepOf(
    input({
      shots: [clipped(1), drawn(2)],
      makingClips: new Set(["h2"]),
      progress: round([0, 0], [2, 4]),
      startedAt: { clips: "2026-12-11T10:05:00Z" },
    }),
  );
  expect(r.running).toEqual({
    what: "clips",
    counts: { done: 2, total: 4 },
    startedAt: "2026-12-11T10:05:00Z",
  });
});

test("a film under way is the running part of 拼成片, with when it began", () => {
  const r = nextStepOf(
    input({
      shots: [clipped(1)],
      filmCard: true,
      makingFilm: true,
      startedAt: { film: "2026-12-11T10:09:00Z" },
    }),
  );
  expect(r.running).toEqual({
    what: "film",
    startedAt: "2026-12-11T10:09:00Z",
  });
  expect(r.main).toMatchObject({ action: "film" });
  // A film that is not being made is no running part.
  expect(
    nextStepOf(input({ shots: [clipped(1)], filmCard: true })).running,
  ).toBeNull();
});

test("the shots whose pictures or clips failed are named by number, in order", () => {
  const r = nextStepOf(
    input({
      shots: [drawn(1), shot(2), shot(3), shot(4)],
      failedImages: new Set(["h4", "h2", "gone"]),
      failedClips: new Set(["h1"]),
    }),
  );
  expect(r.failed).toEqual({ images: [2, 4], clips: [1] });
});

test("the 下一步 line says a time only where there is a ground: the recorded time per picture, nothing else (no estimate for the split, the clips or the film)", () => {
  const timing = (extra: Partial<NextStepInput>) =>
    nextStepOf(input(extra)).timing;
  // Nothing to say at 写旁白, 拆成镜头, 生成片段, 拼成片, and when everything is done.
  expect(timing({ script: script("") })).toEqual({ kind: "none" });
  expect(
    timing({ shots: [clipped(1)], filmCard: true, filmMade: true }),
  ).toEqual({ kind: "none" });
  expect(timing({})).toEqual({ kind: "none" });
  expect(timing({ shots: [drawn(1), drawn(2)] })).toEqual({ kind: "none" });
  expect(timing({ shots: [clipped(1)], filmCard: true })).toEqual({
    kind: "none",
  });
  // 出图 (and the step before it, whose button draws): a record per picture, or nothing.
  const shots = [shot(1), shot(2)];
  expect(timing({ shots, imageMs: 41_000 })).toEqual({
    kind: "perImage",
    ms: 41_000,
  });
  expect(timing({ shots: [drawn(1), shot(2)], imageMs: 41_000 })).toEqual({
    kind: "perImage",
    ms: 41_000,
  });
  expect(timing({ shots })).toEqual({ kind: "none" });
  expect(timing({ shots, imageMs: null })).toEqual({ kind: "none" });
  expect(timing({ shots, imageMs: 0 })).toEqual({ kind: "none" });
});

test("a shot that already has a clip counts as picked, so a canvas from 0.9.5 is not stuck at 还没挑图", () => {
  // 0.9.5 never wrote the pick: it made the clip from the first picture.
  const old = (i: number, extra: Partial<CanvasShotCard> = {}) =>
    shot(i, { candidates: [`a${i}`, `b${i}`], ...extra });
  expect(needsPick(old(1))).toBe(true);
  expect(needsPick(old(1, { clips: ["c1"] }))).toBe(false);
  // A request in flight (or whose result is unknown) used a picture too.
  expect(needsPick(old(1, { clipRequests: ["r1"] }))).toBe(false);
  const r = nextStepOf(
    input({
      shots: [old(1, { clips: ["c1"] }), old(2, { clips: ["c2"] })],
      filmCard: true,
    }),
  );
  expect(done(r)).toEqual(["script", "shots", "look", "images", "clips"]);
  expect(r.current).toBe("film");
  expect(r.main).toMatchObject({ action: "film", hasCard: true });
  // A shot with neither a pick nor a clip is still waiting for one.
  const mixed = nextStepOf(
    input({ shots: [old(1, { clips: ["c1"] }), old(2)] }),
  );
  expect(mixed.main).toEqual({ kind: "blocked", reason: "pick", shots: [2] });
});

test("a text changed after the split says the shots are old (staleShots): the card then tells to split again", () => {
  // Split and text agree: nothing is old.
  expect(nextStepOf(input({ shots: [shot(1)] })).staleShots).toBe(false);
  // Changed after the split: the shots are about to be replaced.
  expect(nextStepOf(input({ shots: [shot(1)], stale: true })).staleShots).toBe(
    true,
  );
  // No shots yet, or no text: nothing old to speak of.
  expect(nextStepOf(input({ stale: true })).staleShots).toBe(false);
  expect(
    nextStepOf(input({ script: script(""), shots: [shot(1)], stale: true }))
      .staleShots,
  ).toBe(false);
});
