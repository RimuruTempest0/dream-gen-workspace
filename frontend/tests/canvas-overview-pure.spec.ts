// 画布 (0.9.15): the simple faces of the cards when the canvas is zoomed out,
// tested without a window: the zoom threshold (and its hysteresis), what each
// face says, and where a double press takes the view.
import { test, expect } from "@playwright/test";
import type {
  CanvasFilmCard,
  CanvasGroupCard,
  CanvasImageCard,
  CanvasScriptCard,
  CanvasShotCard,
  ClipState,
  FilmState,
  ShotImageState,
} from "../src/api";
import { MAX_ZOOM, MIN_ZOOM, ZOOM_STEP } from "../src/canvas/geometry";
import { nextStepOf } from "../src/canvas/nextStep";
import {
  BODY_TEXT_PX,
  FACE_HEAD_CHARS,
  MIN_READABLE_PX,
  OVERVIEW_ENTER,
  OVERVIEW_EXIT,
  filmPoster,
  hasFace,
  isOverview,
  overviewFocusView,
  overviewOf,
} from "../src/canvas/overview";

test("the faces begin where the body text of a card would be under 9 px on screen", () => {
  expect(BODY_TEXT_PX * OVERVIEW_ENTER).toBeCloseTo(MIN_READABLE_PX, 6);
  expect(isOverview(0.68, false)).toBe(true);
  expect(isOverview(OVERVIEW_ENTER, false)).toBe(false);
  expect(isOverview(1, false)).toBe(false);
  expect(isOverview(MAX_ZOOM, false)).toBe(false);
  expect(isOverview(MIN_ZOOM, false)).toBe(true);
});

test("a zoom step from 100% keeps the full card, and the second one brings the faces", () => {
  expect(isOverview(1 / ZOOM_STEP, false)).toBe(false);
  expect(isOverview(1 / ZOOM_STEP / ZOOM_STEP, false)).toBe(true);
});

test("the faces do not flicker around the threshold: they stay until the zoom is clearly above it", () => {
  // Coming from below: still faces just above the threshold, gone at the exit zoom.
  expect(isOverview(OVERVIEW_ENTER + 0.01, true)).toBe(true);
  expect(isOverview(OVERVIEW_EXIT - 0.001, true)).toBe(true);
  expect(isOverview(OVERVIEW_EXIT, true)).toBe(false);
  // Coming from above: full cards until the threshold itself is crossed.
  expect(isOverview(OVERVIEW_ENTER + 0.01, false)).toBe(false);
  expect(isOverview(OVERVIEW_ENTER - 0.001, false)).toBe(true);
  // A zoom that wobbles inside the band changes nothing, either way.
  let on = false;
  const seen: boolean[] = [];
  for (const k of [0.8, 0.71, 0.72, 0.71, 0.7, 0.69, 0.7, 0.72, 0.73, 0.74]) {
    on = isOverview(k, on);
    seen.push(on);
  }
  expect(seen).toEqual([
    false,
    false,
    false,
    false,
    false,
    true,
    true,
    true,
    true,
    false,
  ]);
});

test("a zoom that is not a number turns the faces off rather than hide every card", () => {
  expect(isOverview(0, false)).toBe(false);
  expect(isOverview(-1, true)).toBe(false);
  expect(isOverview(Number.NaN, true)).toBe(false);
});

// ---- what a face says ----
const scriptCard = (
  extra: Partial<CanvasScriptCard> = {},
): CanvasScriptCard => ({
  id: "s1",
  kind: "script",
  x: 0,
  y: 0,
  w: 380,
  h: 448,
  text: "海边的清晨。\n风很大。",
  ...extra,
});
const shotCard = (i: number, extra: Partial<CanvasShotCard> = {}) =>
  ({
    id: `h${i}`,
    kind: "shot",
    x: 0,
    y: 0,
    w: 340,
    h: 600,
    scriptID: "s1",
    order: i,
    narration: "旁白",
    visual: "画面",
    seconds: 4,
    ...extra,
  }) as CanvasShotCard;
const filmCard = (extra: Partial<CanvasFilmCard> = {}): CanvasFilmCard => ({
  id: "f1",
  kind: "film",
  x: 0,
  y: 0,
  w: 360,
  h: 400,
  scriptID: "s1",
  ...extra,
});
const nextFor = (
  shots: CanvasShotCard[],
  extra: Partial<Parameters<typeof nextStepOf>[0]> = {},
) =>
  nextStepOf({
    script: scriptCard(),
    shots,
    stale: false,
    splitting: false,
    makingImages: new Set(),
    makingClips: new Set(),
    filmCard: false,
    filmMade: false,
    models: { llm: true, image: true, video: true },
    ...extra,
  });
const four = [1, 2, 3, 4].map((i) => shotCard(i));
const withPicture = (i: number, extra: Partial<CanvasShotCard> = {}) =>
  shotCard(i, { candidates: [`a${i}`], chosen: `a${i}`, ...extra });
const withClip = (i: number) =>
  withPicture(i, { clips: [`c${i}`], chosenClip: `c${i}` });

test("a text without shots is at 拆成镜头 (step 2), with the first words of the narration on one line", () => {
  const face = overviewOf(scriptCard(), { next: nextFor([]) });
  expect(face).toEqual({
    kind: "script",
    step: { n: 2, key: "shots" },
    allDone: false,
    head: "海边的清晨。 风很大。",
    marks: [],
    run: null,
    need: null,
  });
  const empty = overviewOf(scriptCard({ text: "" }), {
    next: nextFor([], { script: scriptCard({ text: "" }) }),
  });
  expect(empty).toMatchObject({ step: { n: 1, key: "script" }, head: "" });
});

test("the step is numbered as the card numbers it (the optional look step is the third)", () => {
  const shots = four.map((s) => withPicture(s.order));
  const next = nextFor(shots.slice(0, 2).concat(four.slice(2)));
  expect(overviewOf(scriptCard(), { next })).toMatchObject({
    step: { n: 4, key: "images" },
  });
  const look = nextFor(four, { makingImages: new Set(["h1"]) });
  expect(look.current).toBe("images");
  expect(overviewOf(scriptCard(), { next: look })).toMatchObject({
    step: { n: 4, key: "images" },
    marks: ["working"],
  });
});

test("a long narration is cut to a few dozen characters, a whole character at a time", () => {
  const long = "我".repeat(200) + "😀";
  const face = overviewOf(scriptCard({ text: long }), { next: nextFor([]) });
  expect(face?.kind === "script" && [...face.head].length).toBe(
    FACE_HEAD_CHARS,
  );
});

test("a text whose way is done says so once, in its own line, with no mark besides", () => {
  const shots = [1, 2].map(withClip);
  const next = nextFor(shots, { filmMade: true, filmCard: true });
  expect(next.current).toBeNull();
  expect(overviewOf(scriptCard(), { next })).toMatchObject({
    step: null,
    allDone: true,
    marks: [],
  });
});

test("a text with work under way is marked working, and one with failed shots is marked failed", () => {
  const splitting = nextFor(four, { splitting: true });
  expect(overviewOf(scriptCard(), { next: splitting })).toMatchObject({
    marks: ["working"],
  });
  const failed = nextFor(four, { failedImages: new Set(["h2"]) });
  expect(overviewOf(scriptCard(), { next: failed })).toMatchObject({
    step: { n: 3, key: "look" },
    marks: ["failed"],
  });
  // Both are said, the one that needs the customer first.
  const both = nextFor(four, {
    failedImages: new Set(["h2"]),
    makingImages: new Set(["h1"]),
  });
  expect(overviewOf(scriptCard(), { next: both })).toMatchObject({
    marks: ["failed", "working"],
  });
});

test("a text says what stops its way: shots to pick (a few numbers, then more), or a model to add", () => {
  const two = [withPicture(1), shotCard(2, { candidates: ["x", "y"] })];
  const pick = nextFor(
    two.concat(four.slice(2).map((s) => withPicture(s.order))),
  );
  expect(pick.main).toMatchObject({ kind: "blocked", reason: "pick" });
  expect(overviewOf(scriptCard(), { next: pick })).toMatchObject({
    need: { reason: "pick", shots: [2], more: false },
  });
  const many = Array.from({ length: 9 }, (_, i) =>
    shotCard(i + 1, { candidates: ["x", "y"] }),
  );
  const face = overviewOf(scriptCard(), { next: nextFor(many) });
  expect(face).toMatchObject({
    need: { reason: "pick", shots: [1, 2, 3, 4, 5, 6], more: true },
  });
  const noModel = nextFor(four, {
    models: { llm: true, image: false, video: true },
  });
  expect(overviewOf(scriptCard(), { next: noModel })).toMatchObject({
    need: { reason: "model", model: "image" },
  });
  // Nothing in the way: nothing said.
  expect(overviewOf(scriptCard(), { next: nextFor(four) })).toMatchObject({
    need: null,
  });
});

test("the run of 一键做成视频 is given as it is, in its own place, and changes nothing else", () => {
  const next = nextFor(four);
  const run = {
    state: "running" as const,
    text: "一键做成视频 · 正在出图 3/8",
  };
  const face = overviewOf(scriptCard(), { next, run });
  expect(face).toMatchObject({ run, step: { n: 3, key: "look" } });
  const stopped = { state: "stopped" as const, text: "停在出图" };
  expect(overviewOf(scriptCard(), { next, run: stopped })).toMatchObject({
    run: stopped,
  });
  expect(overviewOf(scriptCard(), { next, run: null })).toMatchObject({
    run: null,
  });
  // A run says nothing for the other cards.
  expect(overviewOf(shotCard(1), { shot: noStates, run })).not.toHaveProperty(
    "run",
  );
});

const noStates = {
  states: new Map<string, ShotImageState>(),
  clipStates: new Map<string, ClipState>(),
  splitting: false,
  stale: false,
};

test("a shot says its number and shows its chosen picture as the whole face", () => {
  const face = overviewOf(withPicture(3), { shot: noStates });
  expect(face).toEqual({
    kind: "shot",
    n: 3,
    picture: "a3",
    pick: [],
    candidates: 1,
    state: null,
    stale: false,
    check: false,
  });
  // The picture that was chosen, not the first.
  const picked = shotCard(2, { candidates: ["x", "y"], chosen: "y" });
  expect(overviewOf(picked, { shot: noStates })).toMatchObject({
    picture: "y",
    candidates: 2,
  });
});

test("a shot with several pictures and none chosen has no one picture: it shows them all, to pick from", () => {
  const face = overviewOf(shotCard(1, { candidates: ["x", "y", "z"] }), {
    shot: noStates,
  });
  expect(face).toMatchObject({
    picture: "",
    pick: ["x", "y", "z"],
    candidates: 3,
  });
  // One that was chosen, or one that already has a clip, is no longer a pick.
  expect(
    overviewOf(shotCard(1, { candidates: ["x", "y"], chosen: "x" }), {
      shot: noStates,
    }),
  ).toMatchObject({ picture: "x", pick: [] });
  expect(overviewOf(shotCard(1), { shot: noStates })).toMatchObject({
    picture: "",
    candidates: 0,
  });
});

test("a shot is working while pictures or clips are asked for, or its script is split again", () => {
  const asked = withPicture(1, { requests: ["r1"] });
  // A request the program has not answered for yet counts as working.
  expect(overviewOf(asked, { shot: noStates })).toMatchObject({
    state: "working",
  });
  const waiting = new Map([
    ["r1", { requestID: "r1", state: "waiting" } as ShotImageState],
  ]);
  expect(
    overviewOf(asked, { shot: { ...noStates, states: waiting } }),
  ).toMatchObject({ state: "working" });
  const clip = withPicture(1, { clipRequests: ["q1"] });
  const clipWaiting = new Map([
    ["q1", { requestID: "q1", state: "waiting", resends: 0 } as ClipState],
  ]);
  expect(
    overviewOf(clip, { shot: { ...noStates, clipStates: clipWaiting } }),
  ).toMatchObject({ state: "working" });
  expect(
    overviewOf(withPicture(1), { shot: { ...noStates, splitting: true } }),
  ).toMatchObject({ state: "working" });
});

test("a shot is failed when its latest pictures or clips failed and nothing has come of it, as the script card and the rail say", () => {
  const asked = shotCard(1, { requests: ["r1"] });
  const failed = new Map([
    ["r1", { requestID: "r1", state: "failed" } as ShotImageState],
  ]);
  expect(
    overviewOf(asked, { shot: { ...noStates, states: failed } }),
  ).toMatchObject({ state: "failed" });
  // A shot that has a picture is not failed because an earlier request was.
  const has = withPicture(1, { requests: ["r1"] });
  expect(
    overviewOf(has, { shot: { ...noStates, states: failed } }),
  ).toMatchObject({ state: null });
  // A picture that did not come, with others that did, is no failure either.
  expect(
    overviewOf(withPicture(1, { missed: 1 }), { shot: noStates }),
  ).toMatchObject({ state: null });
  // Only the latest request counts: a later one that is under way is work.
  const later = shotCard(1, { requests: ["r1", "r2"] });
  const laterStates = new Map([
    ["r1", { requestID: "r1", state: "failed" } as ShotImageState],
    ["r2", { requestID: "r2", state: "done" } as ShotImageState],
  ]);
  expect(
    overviewOf(later, { shot: { ...noStates, states: laterStates } }),
  ).toMatchObject({ state: null });
  const clip = withPicture(1, { clipRequests: ["q1"] });
  const clipFailed = new Map([
    ["q1", { requestID: "q1", state: "failed", resends: 0 } as ClipState],
  ]);
  expect(
    overviewOf(clip, { shot: { ...noStates, clipStates: clipFailed } }),
  ).toMatchObject({ state: "failed" });
  // A failed attempt that is still being watched is work, not a failure.
  const watched = new Map([
    [
      "q1",
      {
        requestID: "q1",
        state: "failed",
        watching: true,
        resends: 1,
      } as ClipState,
    ],
  ]);
  expect(
    overviewOf(clip, { shot: { ...noStates, clipStates: watched } }),
  ).toMatchObject({ state: "working" });
  expect(overviewOf(withClip(1), { shot: noStates })).toMatchObject({
    state: "done",
  });
});

test("a clip whose result is unknown is 结果未知, never failed: it may have been billed", () => {
  const clip = withPicture(1, { clipRequests: ["q1"] });
  const unknown = new Map([
    ["q1", { requestID: "q1", state: "unknown", resends: 2 } as ClipState],
  ]);
  expect(
    overviewOf(clip, { shot: { ...noStates, clipStates: unknown } }),
  ).toMatchObject({ state: "unknown" });
  // Still being watched, or sent again: work first.
  const again = new Map([
    [
      "q1",
      {
        requestID: "q1",
        state: "unknown",
        watching: true,
        resends: 1,
      } as ClipState,
    ],
  ]);
  expect(
    overviewOf(clip, { shot: { ...noStates, clipStates: again } }),
  ).toMatchObject({ state: "working" });
  // A shot with a clip already is not held back by an earlier unknown one.
  const has = withClip(1);
  expect(
    overviewOf(
      { ...has, clipRequests: ["q1"] },
      { shot: { ...noStates, clipStates: unknown } },
    ),
  ).toMatchObject({ state: "done" });
  // The order: working, unknown, failed, done.
  const both = shotCard(1, {
    candidates: ["a1"],
    chosen: "a1",
    requests: ["r1"],
    clipRequests: ["q1"],
  });
  const failedImage = new Map([
    ["r1", { requestID: "r1", state: "failed" } as ShotImageState],
  ]);
  expect(
    overviewOf(both, {
      shot: { ...noStates, states: failedImage, clipStates: unknown },
    }),
  ).toMatchObject({ state: "unknown" });
});

test("a shot says when its text was changed after the split and when it needs a look", () => {
  const checked = shotCard(1, { check: true, candidates: ["a"], chosen: "a" });
  expect(
    overviewOf(checked, { shot: { ...noStates, stale: true } }),
  ).toMatchObject({ stale: true, check: true });
  // While the script is cut again the shot says that, not the old text.
  expect(
    overviewOf(checked, {
      shot: { ...noStates, stale: true, splitting: true },
    }),
  ).toMatchObject({ stale: false, state: "working" });
  expect(overviewOf(checked, { shot: noStates })).toMatchObject({
    stale: false,
    check: true,
  });
});

const doneFilm = (id: string) =>
  ({ id, state: "done", progress: 1 }) as FilmState;
const filmStates = (entries: Record<string, FilmState["state"]>) =>
  new Map(
    Object.entries(entries).map(([id, state]) => [
      id,
      { id, state, progress: 0 } as FilmState,
    ]),
  );

test("a 成片 face counts the shots that have a clip, and has no poster before a film is made", () => {
  const face = overviewOf(filmCard(), {
    film: { states: new Map(), withClip: 2, total: 4, poster: "a1" },
  });
  expect(face).toEqual({
    kind: "film",
    made: false,
    poster: "",
    withClip: 2,
    total: 4,
    state: null,
  });
});

test("a 成片 face is working while a film is made, done once one is made, failed when the last one failed", () => {
  const ctx = (states: Map<string, FilmState>) => ({
    film: { states, withClip: 4, total: 4, poster: "a1" },
  });
  const making = filmCard({ films: ["m1"] });
  expect(overviewOf(making, ctx(filmStates({ m1: "running" })))).toMatchObject({
    state: "working",
    made: false,
  });
  // A film just asked for, not yet answered for, is being made.
  expect(overviewOf(making, ctx(new Map()))).toMatchObject({
    state: "working",
  });
  const made = filmCard({ films: ["m1"] });
  expect(
    overviewOf(made, ctx(new Map([["m1", doneFilm("m1")]]))),
  ).toMatchObject({ state: "done", made: true, poster: "a1" });
  expect(overviewOf(making, ctx(filmStates({ m1: "failed" })))).toMatchObject({
    state: "failed",
    made: false,
    poster: "",
  });
  // Canceled is no failure.
  expect(overviewOf(making, ctx(filmStates({ m1: "canceled" })))).toMatchObject(
    { state: null },
  );
  // A film made earlier stands while a newer one failed.
  const two = filmCard({ films: ["m1", "m2"] });
  expect(
    overviewOf(two, ctx(filmStates({ m1: "done", m2: "failed" }))),
  ).toMatchObject({ state: "done", made: true });
});

test("the poster of a film is the picture of the first shot that has one", () => {
  expect(filmPoster([])).toBe("");
  expect(filmPoster(four)).toBe("");
  const shots = [
    withPicture(3),
    shotCard(2),
    shotCard(1, { candidates: ["x", "y"], chosen: "y" }),
  ];
  expect(filmPoster(shots)).toBe("y");
  expect(filmPoster([withPicture(3), shotCard(2)])).toBe("a3");
});

test("a group face is its title, a picture has no face", () => {
  const group: CanvasGroupCard = {
    id: "g1",
    kind: "group",
    x: 0,
    y: 0,
    w: 800,
    h: 600,
    title: "第一章",
  };
  expect(overviewOf(group, {})).toEqual({ kind: "group", title: "第一章" });
  expect(overviewOf({ ...group, title: undefined }, {})).toEqual({
    kind: "group",
    title: "",
  });
  const image: CanvasImageCard = {
    id: "i1",
    kind: "image",
    x: 0,
    y: 0,
    w: 300,
    h: 200,
    assetID: "a",
  };
  expect(overviewOf(image, {})).toBeNull();
  expect(hasFace(image)).toBe(false);
  expect(hasFace(group)).toBe(true);
  expect(hasFace(scriptCard())).toBe(true);
});

test("a text card without what it needs has no face (the full card is drawn)", () => {
  expect(overviewOf(scriptCard(), {})).toBeNull();
  expect(overviewOf(shotCard(1), {})).toBeNull();
  expect(overviewOf(filmCard(), {})).toBeNull();
});

// ---- the double press ----
test("a double press brings the card whole, to the middle, at a zoom where the faces are gone", () => {
  const win = { w: 1200, h: 800 };
  const card = { x: 1000, y: 500, w: 380, h: 448 };
  const v = overviewFocusView(card, win);
  expect(isOverview(v.k, true)).toBe(false);
  expect(v.k).toBeGreaterThanOrEqual(OVERVIEW_EXIT);
  expect(v.k).toBeLessThanOrEqual(1);
  // The card's middle is the window's middle.
  expect(v.x + (card.x + card.w / 2) * v.k).toBeCloseTo(win.w / 2, 6);
  expect(v.y + (card.y + card.h / 2) * v.k).toBeCloseTo(win.h / 2, 6);
});

test("a card too big for the window at that zoom is shown from its top left corner", () => {
  const win = { w: 800, h: 500 };
  const card = { x: 100, y: 200, w: 340, h: 600 };
  const v = overviewFocusView(card, win);
  expect(v.k).toBeCloseTo(OVERVIEW_EXIT, 6);
  expect(v.y + card.y * v.k).toBeCloseTo(72, 6);
  // It still fits sideways: centred there.
  expect(v.x + (card.x + card.w / 2) * v.k).toBeCloseTo(win.w / 2, 6);
  // A group much bigger than the window: its corner, at the zoom the faces leave.
  const group = { x: -2000, y: -1000, w: 6000, h: 4000 };
  const g = overviewFocusView(group, win);
  expect(g.k).toBeCloseTo(OVERVIEW_EXIT, 6);
  expect(g.x + group.x * g.k).toBeCloseTo(72, 6);
  expect(g.y + group.y * g.k).toBeCloseTo(72, 6);
});
