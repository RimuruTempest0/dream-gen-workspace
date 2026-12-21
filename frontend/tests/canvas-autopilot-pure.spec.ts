// 一键做成视频 (0.9.15): what the run does next, tested without a window. The rules
// that matter because this can spend a customer's money: nothing is started that
// the confirmation did not say, nothing is started twice, anything failing stops
// everything at once, and a changed narration stops it.
import { test, expect } from "@playwright/test";
import type {
  CanvasScriptCard,
  CanvasShotCard,
  ClipState,
  ShotImageState,
} from "../src/api";
import {
  CLIP_MAX_SECONDS,
  atOf,
  autoCountsOf,
  autoShotsOf,
  autoViewOf,
  clipEstimate,
  clipSecondsOf,
  decideAuto,
  missingModel,
  newRun,
  offeredAt,
  roundYuan,
  shotCeilingOf,
  stopped,
  withSent,
  type AutoFilm,
  type AutoInput,
  type AutoRun,
  type AutoStop,
  type AutoShot,
} from "../src/canvas/autopilot";
import { nextStepOf, type NextStepInput } from "../src/canvas/nextStep";
import {
  fingerprint,
  stillMaking,
  stillMakingClip,
} from "../src/canvas/script";

const TEXT = "海边的清晨。风很大。她沿着沙滩慢慢走。";
const script = (extra: Partial<CanvasScriptCard> = {}): CanvasScriptCard => ({
  id: "s1",
  kind: "script",
  x: 0,
  y: 0,
  w: 380,
  h: 448,
  text: TEXT,
  ...extra,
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
const all = { llm: true, image: true, video: true };
const stepInput = (extra: Partial<NextStepInput> = {}): NextStepInput => ({
  script: script(),
  shots: [],
  stale: false,
  splitting: false,
  makingImages: new Set(),
  makingClips: new Set(),
  filmCard: true,
  filmMade: false,
  models: all,
  ...extra,
});
const ready: AutoFilm = { card: true, making: false, failed: null };

/** A run confirmed for the narration TEXT, for at most `ceiling` shots. */
const run = (ceiling = 3, sent: Partial<AutoRun["sent"]> = {}): AutoRun => {
  const r = newRun(ceiling, fingerprint(TEXT));
  return withSent(r, sent);
};

/** The input of one look at the cards: the cards say everything, the run what it sent. */
function look(
  cards: CanvasShotCard[],
  r: AutoRun,
  extra: Partial<NextStepInput> = {},
  more: Partial<AutoInput> = {},
  states: {
    images?: Map<string, ShotImageState>;
    clips?: Map<string, ClipState>;
  } = {},
): AutoInput {
  const images = states.images ?? new Map();
  const clips = states.clips ?? new Map();
  const next = nextStepOf(
    stepInput({
      shots: cards,
      makingImages: new Set(
        cards
          .filter((c) => (c.requests ?? []).some((q) => stillMaking(images, q)))
          .map((c) => c.id),
      ),
      makingClips: new Set(
        cards
          .filter((c) =>
            (c.clipRequests ?? []).some((q) => stillMakingClip(clips, q)),
          )
          .map((c) => c.id),
      ),
      ...extra,
    }),
  );
  return {
    run: r,
    print: fingerprint(TEXT),
    next,
    shots: autoShotsOf(cards, images, clips),
    film: ready,
    models: all,
    hasFFmpeg: true,
    busy: false,
    ...more,
  };
}
const decide = (i: AutoInput) => decideAuto(i);

const cand = (i: number, n = 2, extra: Partial<CanvasShotCard> = {}) =>
  shot(i, {
    candidates: Array.from({ length: n }, (_, k) => `a${i}-${k}`),
    ...extra,
  });
const picked = (i: number, extra: Partial<CanvasShotCard> = {}) =>
  cand(i, 2, { chosen: `a${i}-1`, ...extra });
const clipped = (i: number, extra: Partial<CanvasShotCard> = {}) =>
  picked(i, { clips: [`c${i}`], ...extra });

test("a stopped run asks for nothing, and while an action of the run is being sent nothing else is started", () => {
  const stoppedRun = stopped(run(), { at: "images", why: "user" });
  expect(decide(look([shot(1)], stoppedRun))).toEqual({ kind: "idle" });
  expect(decide(look([shot(1)], run(), {}, { busy: true }))).toEqual({
    kind: "wait",
  });
  // The first stop stays: a later one never replaces it.
  expect(stopped(stoppedRun, { at: "clips", why: "failed" }).stop?.why).toBe(
    "user",
  );
});

test("the narration changed: it stops at once, whatever the cards say (a stale answer is never acted on)", () => {
  const i = look(
    [shot(1)],
    run(),
    {},
    { print: fingerprint(TEXT + "新加的一句。") },
  );
  expect(decide(i)).toEqual({
    kind: "stop",
    stop: { at: "images", why: "text" },
  });
  // Even before anything was sent, and at the split.
  expect(
    decide(look([], run(), {}, { print: fingerprint("别的话。") })),
  ).toEqual({ kind: "stop", stop: { at: "split", why: "text" } });
});

test("拆成镜头: asked once, never again by the same run, and awaited while it runs", () => {
  expect(decide(look([], run()))).toEqual({ kind: "split" });
  // It was sent: the answer is awaited (the editor says when the job failed).
  expect(decide(look([], run(3, { split: true })))).toEqual({ kind: "wait" });
  // A split under way is awaited too.
  expect(decide(look([shot(1)], run(), { splitting: true }))).toEqual({
    kind: "wait",
  });
  // A text that was changed after the split is cut again (the old shots are replaced).
  expect(decide(look([cand(1)], run(), { stale: true }))).toEqual({
    kind: "split",
  });
  // Without a 语言模型 nothing is started.
  expect(
    decide(
      look(
        [],
        run(),
        { models: { ...all, llm: false } },
        {
          models: { ...all, llm: false },
        },
      ),
    ),
  ).toEqual({
    kind: "stop",
    stop: { at: "split", why: "model", model: "llm" },
  });
});

test("more shots than the confirmation said: it stops and asks again before any picture is requested", () => {
  const r = run(2);
  const d = decide(look([shot(1), shot(2), shot(3)], r));
  expect(d).toEqual({
    kind: "stop",
    stop: { at: "images", why: "more", count: 3, ceiling: 2 },
  });
  // As many as confirmed (or fewer) go on.
  expect(decide(look([shot(1), shot(2)], r)).kind).toBe("draw");
  expect(decide(look([shot(1)], r)).kind).toBe("draw");
});

test("出图: pictures for every shot that has none, once; a shot that already has pictures is left alone", () => {
  expect(decide(look([shot(1), cand(2), shot(3)], run()))).toEqual({
    kind: "draw",
    shots: ["h1", "h3"],
  });
  // Waiting for pictures: wait, whatever else is missing.
  const images = new Map<string, ShotImageState>();
  const waiting = [shot(1, { requests: ["q1"] }), shot(2)];
  expect(decide(look(waiting, run(), {}, {}, { images }))).toEqual({
    kind: "wait",
  });
  // Without an 图片模型 nothing is requested.
  expect(
    decide(
      look(
        [shot(1)],
        run(),
        { models: { ...all, image: false } },
        {
          models: { ...all, image: false },
        },
      ),
    ),
  ).toEqual({
    kind: "stop",
    stop: { at: "images", why: "model", model: "image" },
  });
});

test("出图 is never sent twice: what the run sent and is not being made is a failure, never a reason to send it again", () => {
  const r = run(3, { images: ["h1", "h2"] });
  // Both were sent; shot 2 came back with nothing and no request is left on it.
  const d = decide(look([cand(1), shot(2)], r));
  expect(d).toEqual({
    kind: "stop",
    stop: { at: "images", why: "failed", shots: [2] },
  });
  // The program's own words come with it.
  const images = new Map<string, ShotImageState>([
    [
      "q2",
      {
        requestID: "q2",
        state: "failed",
        assetIDs: [],
        failed: 2,
        error: "额度不足",
      },
    ],
  ]);
  const withWords = decide(
    look([cand(1), shot(2, { requests: ["q2"] })], r, {}, {}, { images }),
  );
  expect(withWords).toEqual({
    kind: "stop",
    stop: { at: "images", why: "failed", shots: [2], error: "额度不足" },
  });
  // A failure from an earlier time (not sent by this run) is drawn again, as the confirmation said.
  const old = new Map<string, ShotImageState>([
    ["q1", { requestID: "q1", state: "failed", assetIDs: [], failed: 2 }],
  ]);
  expect(
    decide(
      look([shot(1, { requests: ["q1"] })], run(), {}, {}, { images: old }),
    ),
  ).toEqual({ kind: "draw", shots: ["h1"] });
});

test("a failed shot of the run stops everything at once, while others that were sent are still being made", () => {
  const images = new Map<string, ShotImageState>([
    [
      "q1",
      {
        requestID: "q1",
        state: "failed",
        assetIDs: [],
        failed: 2,
        error: "额度不足",
      },
    ],
    ["q2", { requestID: "q2", state: "waiting", assetIDs: [], failed: 0 }],
  ]);
  const r = run(3, { images: ["h1", "h2"] });
  expect(
    decide(
      look(
        [shot(1, { requests: ["q1"] }), shot(2, { requests: ["q2"] })],
        r,
        {},
        {},
        { images },
      ),
    ),
  ).toEqual({
    kind: "stop",
    stop: { at: "images", why: "failed", shots: [1], error: "额度不足" },
  });
  // The same for a clip: nothing waits for the others once one failed.
  const clips = new Map<string, ClipState>([
    ["r1", { requestID: "r1", state: "failed", resends: 0, error: "拒绝" }],
    ["r2", { requestID: "r2", state: "waiting", resends: 0 }],
  ]);
  expect(
    decide(
      look(
        [
          picked(1, { clipRequests: ["r1"] }),
          picked(2, { clipRequests: ["r2"] }),
        ],
        run(3, { clips: ["h1", "h2"] }),
        {},
        {},
        { clips },
      ),
    ),
  ).toEqual({
    kind: "stop",
    stop: { at: "clips", why: "failed", shots: [1], error: "拒绝" },
  });
});

test("the first candidate of each shot that still needs a pick is written once (shots with one picture, or a pick already, are left alone)", () => {
  const cards = [cand(1), picked(2), cand(3, 1), cand(4)];
  expect(decide(look(cards, run(4)))).toEqual({
    kind: "pick",
    picks: [
      { shot: "h1", asset: "a1-0" },
      { shot: "h4", asset: "a4-0" },
    ],
  });
  // A pick that does not stay picked (undone meanwhile) is not written again and again.
  const again = withSent(run(4), { picked: ["h1", "h4"] });
  expect(decide(look(cards, again))).toEqual({
    kind: "stop",
    stop: { at: "images", why: "stuck", shots: [1, 4] },
  });
});

test("生成片段: clips for every shot without one, once; waiting is waiting", () => {
  const cards = [picked(1), clipped(2), picked(3)];
  expect(decide(look(cards, run()))).toEqual({
    kind: "clips",
    shots: ["h1", "h3"],
  });
  // A clip being made (or asked about) for any shot: wait.
  const states = new Map<string, ClipState>([
    ["r1", { requestID: "r1", state: "waiting", resends: 0 }],
  ]);
  expect(
    decide(
      look(
        [picked(1, { clipRequests: ["r1"] }), picked(2)],
        run(),
        {},
        {},
        {
          clips: states,
        },
      ),
    ),
  ).toEqual({ kind: "wait" });
  // The 语言模型 writes the prompts of the clips, and the 视频模型 makes them.
  const noLlm = { ...all, llm: false };
  expect(
    decide(look([picked(1)], run(), { models: noLlm }, { models: noLlm })),
  ).toEqual({
    kind: "stop",
    stop: { at: "clips", why: "model", model: "llm" },
  });
  const noVideo = { ...all, video: false };
  expect(
    decide(look([picked(1)], run(), { models: noVideo }, { models: noVideo })),
  ).toEqual({
    kind: "stop",
    stop: { at: "clips", why: "model", model: "video" },
  });
});

test("生成片段 is never sent twice: failed, unknown or lost after sending stops it; only an earlier failure is asked for again", () => {
  const r = run(3, { clips: ["h1", "h2", "h3"] });
  const clips = new Map<string, ClipState>([
    [
      "r1",
      { requestID: "r1", state: "failed", resends: 0, error: "审核未通过" },
    ],
    ["r2", { requestID: "r2", state: "unknown", resends: 2 }],
  ]);
  const failed = decide(
    look(
      [picked(1, { clipRequests: ["r1"] }), clipped(2), picked(3)],
      r,
      {},
      {},
      { clips },
    ),
  );
  expect(failed).toEqual({
    kind: "stop",
    stop: { at: "clips", why: "failed", shots: [1], error: "审核未通过" },
  });
  const unknown = decide(
    look(
      [picked(2, { clipRequests: ["r2"] })],
      run(3, { clips: ["h2"] }),
      {},
      {},
      {
        clips,
      },
    ),
  );
  expect(unknown).toEqual({
    kind: "stop",
    stop: { at: "clips", why: "unknown", shots: [2] },
  });
  // Sent, then forgotten (refused, never queued): lost.
  expect(decide(look([picked(3)], run(3, { clips: ["h3"] })))).toEqual({
    kind: "stop",
    stop: { at: "clips", why: "lost", shots: [3] },
  });
  // A failure the run did not send is asked for again (a new request, said in the confirmation).
  expect(
    decide(
      look([picked(1, { clipRequests: ["r1"] })], run(), {}, {}, { clips }),
    ),
  ).toEqual({ kind: "clips", shots: ["h1"] });
});

test("拼成片: started once with the card's settings; a failed film stops it; ffmpeg missing says so", () => {
  const cards = [clipped(1), clipped(2)];
  expect(decide(look(cards, run()))).toEqual({ kind: "film" });
  // No 成片 card (deleted): one is made first.
  expect(
    decide(look(cards, run(), {}, { film: { ...ready, card: false } })),
  ).toEqual({ kind: "filmCard" });
  // A film under way is waited for.
  expect(
    decide(look(cards, run(), {}, { film: { ...ready, making: true } })),
  ).toEqual({ kind: "wait" });
  // Asked for and not seen yet (or just done): waited for, never asked again.
  const asked = run(3, { film: true });
  expect(decide(look(cards, asked))).toEqual({ kind: "wait" });
  expect(
    decide(look(cards, asked, {}, { film: { ...ready, failed: "磁盘已满" } })),
  ).toEqual({
    kind: "stop",
    stop: { at: "film", why: "film", error: "磁盘已满" },
  });
  expect(
    decide(look(cards, asked, {}, { film: { ...ready, failed: "" } })),
  ).toEqual({ kind: "stop", stop: { at: "film", why: "film" } });
  expect(decide(look(cards, run(), {}, { hasFFmpeg: false }))).toEqual({
    kind: "stop",
    stop: { at: "film", why: "ffmpeg" },
  });
});

test("everything made: done (and a made film ends it, whatever else the cards say)", () => {
  const cards = [clipped(1), clipped(2)];
  expect(
    decide(look(cards, run(3, { film: true }), { filmMade: true })),
  ).toEqual({ kind: "done" });
});

test("a whole run, step by step, asks for each thing exactly once", () => {
  let r = run(2);
  const asked: string[] = [];
  const go = (cards: CanvasShotCard[], extra: Partial<NextStepInput> = {}) => {
    const d = decide(look(cards, r, extra));
    if (d.kind === "split") {
      asked.push("split");
      r = withSent(r, { split: true });
    } else if (d.kind === "draw") {
      asked.push(`draw ${d.shots}`);
      r = withSent(r, { images: d.shots });
    } else if (d.kind === "pick") {
      asked.push(`pick ${d.picks.map((p) => p.shot)}`);
      r = withSent(r, { picked: d.picks.map((p) => p.shot) });
    } else if (d.kind === "clips") {
      asked.push(`clips ${d.shots}`);
      r = withSent(r, { clips: d.shots });
    } else if (d.kind === "film") {
      asked.push("film");
      r = withSent(r, { film: true });
    }
    return d.kind;
  };
  expect(go([])).toBe("split");
  // The job runs, the effect asks again (more than once): still one split.
  expect(go([])).toBe("wait");
  expect(go([])).toBe("wait");
  // The split arrived.
  expect(go([shot(1), shot(2)])).toBe("draw");
  expect(
    go([shot(1, { requests: ["q1"] }), shot(2, { requests: ["q2"] })]),
  ).toBe("wait");
  // The pictures arrived.
  expect(go([cand(1), cand(2)])).toBe("pick");
  expect(go([picked(1), picked(2)])).toBe("clips");
  expect(
    go([
      picked(1, { clipRequests: ["r1"] }),
      picked(2, { clipRequests: ["r2"] }),
    ]),
  ).toBe("wait");
  expect(go([clipped(1), clipped(2)])).toBe("film");
  expect(go([clipped(1), clipped(2)])).toBe("wait");
  expect(go([clipped(1), clipped(2)], { filmMade: true })).toBe("done");
  expect(asked).toEqual([
    "split",
    "draw h1,h2",
    "pick h1,h2",
    "clips h1,h2",
    "film",
  ]);
});

test("a script that is no longer there or has no text is stopped, not driven", () => {
  const empty = look([], run(), { script: script({ text: "" }) });
  // The text is gone: the narration differs from the confirmed one.
  expect(decide(empty).kind).toBe("stop");
});

test("where it is: the step the way is at, as the four things it does", () => {
  const at = (cards: CanvasShotCard[], extra: Partial<NextStepInput> = {}) =>
    atOf(nextStepOf(stepInput({ shots: cards, ...extra })));
  expect(at([])).toBe("split");
  expect(at([shot(1)])).toBe("images"); // 让镜头像同一个故事 is part of the pictures
  expect(at([cand(1), shot(2)])).toBe("images");
  expect(at([picked(1)])).toBe("clips");
  expect(at([clipped(1)])).toBe("film");
  expect(at([clipped(1)], { filmMade: true })).toBe("film");
});

test("the shots as the run sees them: waiting, failed, unknown, and the program's words", () => {
  const images = new Map<string, ShotImageState>([
    ["q1", { requestID: "q1", state: "waiting", assetIDs: [], failed: 0 }],
    [
      "q2",
      {
        requestID: "q2",
        state: "failed",
        assetIDs: [],
        failed: 2,
        error: "坏了",
      },
    ],
  ]);
  const clips = new Map<string, ClipState>([
    ["r3", { requestID: "r3", state: "waiting", resends: 0 }],
    ["r4", { requestID: "r4", state: "unknown", resends: 2 }],
    ["r5", { requestID: "r5", state: "failed", resends: 0, error: "拒绝" }],
    ["r6", { requestID: "r6", state: "unknown", watching: true, resends: 1 }],
  ]);
  const shots = autoShotsOf(
    [
      shot(2, { requests: ["q2"] }),
      shot(1, { requests: ["q1"] }),
      picked(3, { clipRequests: ["r3"] }),
      picked(4, { clipRequests: ["r4"] }),
      picked(5, { clipRequests: ["r5"] }),
      picked(6, { clipRequests: ["r6"] }),
    ],
    images,
    clips,
  );
  const by = (n: number) => shots.find((s) => s.order === n) as AutoShot;
  expect(shots.map((s) => s.order)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(by(1).imagesWaiting).toBe(true);
  expect(by(2).imagesWaiting).toBe(false);
  expect(by(2).error).toBe("坏了");
  expect(by(3).clipsWaiting).toBe(true);
  expect(by(4)).toMatchObject({ clipsWaiting: false, clipsUnknown: true });
  expect(by(5)).toMatchObject({ clipsFailed: true, error: "拒绝" });
  // A result that is unknown but still asked about counts as waiting, not as unknown.
  expect(by(6).clipsWaiting).toBe(true);
  // A shot with a clip is never a failure.
  const ok = autoShotsOf([clipped(1, { clipRequests: ["r5"] })], images, clips);
  expect(ok[0]).toMatchObject({ hasClip: true, clipsFailed: false });
});

test("a request that is done and not yet put on the shot is still waited for, never taken for a failure", () => {
  const images = new Map<string, ShotImageState>([
    ["q1", { requestID: "q1", state: "done", assetIDs: ["a"], failed: 0 }],
  ]);
  const clips = new Map<string, ClipState>([
    ["r1", { requestID: "r1", state: "done", resends: 0 }],
  ]);
  const [a] = autoShotsOf([shot(1, { requests: ["q1"] })], images, clips);
  expect(a.imagesWaiting).toBe(true);
  // One the program has not heard of yet (being sent) is waited for too; only a failed one is not.
  const unsent = new Map<string, ShotImageState>([
    ["q1", { requestID: "q1", state: "unsent", assetIDs: [], failed: 0 }],
  ]);
  expect(
    autoShotsOf([shot(1, { requests: ["q1"] })], unsent, clips)[0]
      .imagesWaiting,
  ).toBe(true);
  const sentImages = run(3, { images: ["h1"] });
  expect(
    decide(
      look([shot(1, { requests: ["q1"] })], sentImages, {}, {}, { images }),
    ),
  ).toEqual({ kind: "wait" });
  const [c] = autoShotsOf([picked(1, { clipRequests: ["r1"] })], images, clips);
  expect(c.clipsWaiting).toBe(true);
  // Once the clip is on the shot nothing is waited for.
  const [d] = autoShotsOf(
    [clipped(1, { clipRequests: ["r1"] })],
    images,
    clips,
  );
  expect(d.clipsWaiting).toBe(false);
});

test("the models the steps still to do need: the 语言模型 for the split and for the prompts of the clips, in this order", () => {
  const n = (cards: CanvasShotCard[]) =>
    nextStepOf(stepInput({ shots: cards, models: all }));
  const none = { llm: false, image: false, video: false };
  expect(missingModel(n([]), none)).toBe("llm");
  expect(missingModel(n([]), { ...all, image: false })).toBe("image");
  expect(missingModel(n([]), { ...all, video: false })).toBe("video");
  // After the split the 语言模型 is still needed for the clips.
  expect(missingModel(n([shot(1)]), { ...all, llm: false })).toBe("llm");
  // Done with pictures: only the clips' models.
  expect(missingModel(n([picked(1)]), { ...all, image: false })).toBeNull();
  expect(missingModel(n([picked(1)]), { ...all, video: false })).toBe("video");
  // At 拼成片 no model is needed.
  expect(missingModel(n([clipped(1)]), none)).toBeNull();
  expect(missingModel(n([]), all)).toBeNull();
});

test("the card: the button is offered from 拆成镜头 on while something is left and nothing is under way", () => {
  const n = (cards: CanvasShotCard[], extra: Partial<NextStepInput> = {}) =>
    nextStepOf(stepInput({ shots: cards, ...extra }));
  expect(offeredAt(n([], { script: script({ text: "" }) }))).toBe(false); // 写旁白
  expect(offeredAt(n([]))).toBe(true); // 拆成镜头
  expect(offeredAt(n([shot(1)]))).toBe(true);
  expect(offeredAt(n([cand(1)]))).toBe(true); // 挑图 is the button's own work
  expect(offeredAt(n([picked(1)]))).toBe(true);
  expect(offeredAt(n([clipped(1)]))).toBe(true);
  // Under way: not offered (the button is back when it is over).
  expect(offeredAt(n([], { splitting: true }))).toBe(false);
  expect(offeredAt(n([shot(1)], { makingImages: new Set(["h1"]) }))).toBe(
    false,
  );
  expect(offeredAt(n([picked(1)], { makingClips: new Set(["h1"]) }))).toBe(
    false,
  );
  expect(offeredAt(n([clipped(1)], { makingFilm: true }))).toBe(false);
  // All made: nothing is left.
  expect(offeredAt(n([clipped(1)], { filmMade: true }))).toBe(false);
});

test("what the card shows: offer, running with the step's own numbers, stopped with where and why", () => {
  const next = nextStepOf(stepInput({ shots: [shot(1)] }));
  expect(autoViewOf(next, all, undefined)).toEqual({
    state: "offer",
    missing: null,
  });
  expect(autoViewOf(next, { ...all, video: false }, undefined)).toEqual({
    state: "offer",
    missing: "video",
  });
  const r = run();
  // Running at 出图: the numbers are the ones the step already shows (no percentage).
  const busy = nextStepOf(
    stepInput({
      shots: [shot(1, { requests: ["q"] })],
      makingImages: new Set(["h1"]),
      progress: {
        state: "running",
        images: { done: 1, total: 4 },
        clips: { done: 0, total: 0 },
        films: { done: 0, total: 0, fraction: 0 },
        scripts: {
          s1: {
            images: { done: 1, total: 4 },
            clips: { done: 0, total: 0 },
          },
        },
      },
    }),
  );
  expect(autoViewOf(busy, all, r)).toEqual({
    state: "running",
    at: "images",
    counts: { done: 1, total: 4 },
  });
  const quiet = autoViewOf(next, all, r);
  expect(quiet).toEqual({ state: "running", at: "images", counts: null });
  const stop: AutoStop = { at: "images", why: "failed", shots: [3] };
  expect(autoViewOf(next, all, stopped(r, stop))).toEqual({
    state: "stopped",
    stop,
    missing: null,
  });
  // Nothing to show on 写旁白 or when everything is made.
  expect(
    autoViewOf(nextStepOf(stepInput({ script: script({ text: "" }) })), all, r),
  ).toBeNull();
  expect(
    autoViewOf(
      nextStepOf(stepInput({ shots: [clipped(1)], filmMade: true })),
      all,
      r,
    ),
  ).toBeNull();
});

test("the confirmation's numbers: the most before the split, the real ones after", () => {
  const before = (
    extra: Partial<CanvasScriptCard> = {},
    cards: CanvasShotCard[] = [],
  ) => {
    const s = script(extra);
    return autoCountsOf(
      s,
      nextStepOf(stepInput({ script: s, shots: cards })),
      cards,
    );
  };
  // No 镜头数 asked: the upper end of the estimate at the pace.
  const c = before();
  expect(c.split).toBe(true);
  expect(c.atMost).toBe(true);
  expect(c.shots).toBe(shotCeilingOf(script()));
  expect(c.shots).toBeGreaterThan(0);
  expect([c.images, c.clips]).toEqual([c.shots, c.shots]);
  // Every clip asks for at most 15 seconds: the most it can come to.
  expect(c.seconds).toBe(c.shots * CLIP_MAX_SECONDS);
  expect(c.replace).toBe(0);
  // The 镜头数 the customer set (held to what the text allows).
  const asked = before({ shotCount: 2 });
  expect(asked.shots).toBe(2);
  expect(asked.seconds).toBe(2 * CLIP_MAX_SECONDS);
  // A text changed after the split is cut again: the shots it has are replaced.
  const old = [cand(1), cand(2)];
  const s = script();
  const stale = autoCountsOf(
    s,
    nextStepOf(stepInput({ script: s, shots: old, stale: true })),
    old,
  );
  expect(stale).toMatchObject({ split: true, replace: 2 });
  // After the split the numbers are the real ones, of what is still to do.
  const cards = [
    cand(1, 2, { seconds: 4 }),
    shot(2, { seconds: 8 }),
    clipped(3),
  ];
  const real = autoCountsOf(
    s,
    nextStepOf(stepInput({ script: s, shots: cards })),
    cards,
  );
  expect(real).toMatchObject({
    split: false,
    atMost: false,
    shots: 3,
    images: 1,
    clips: 2,
  });
  expect(real.seconds).toBe(clipSecondsOf(4) + clipSecondsOf(8));
});

test("the seconds of a clip and the estimate follow the program's own rules", () => {
  // Narration time plus one second, between 3 and 15.
  expect(clipSecondsOf(1)).toBe(3);
  expect(clipSecondsOf(4)).toBe(5);
  expect(clipSecondsOf(14)).toBe(15);
  expect(clipSecondsOf(40)).toBe(15);
  // To a tenth of a fen, as roundYuan in the program.
  expect(roundYuan(0.12345)).toBe(0.1235);
  expect(roundYuan(1.00004)).toBe(1);
  expect(clipEstimate(100, { priced: true, perSecond: 0.1 })).toBe(10);
  expect(clipEstimate(33, { priced: true, perSecond: 0.07 })).toBe(2.31);
  // No price: no estimate (never one made up).
  expect(clipEstimate(100, { priced: false, perSecond: 0 })).toBeNull();
});
