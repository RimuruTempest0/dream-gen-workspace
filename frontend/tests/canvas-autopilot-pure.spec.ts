// 一键做成视频 (0.9.15): what the run does next, tested without a window. The rules
// that matter because this can spend a customer's money: nothing is started that
// the confirmation did not say, nothing is started twice, anything failing stops
// everything at once, and a changed narration stops it.
import { test, expect } from "@playwright/test";
import canvasMessages from "../src/i18n/messages/canvas.json" with { type: "json" };
import type {
  CanvasScriptCard,
  CanvasShotCard,
  ClipState,
  ShotImageState,
} from "../src/api";
import {
  CLIP_MAX_SECONDS,
  SEND_HALTED,
  atOf,
  autoCountsOf,
  autoGoing,
  beginRun,
  stoppedBy,
  resumeBlocked,
  waitingIds,
  checkingAt,
  autoShotsOf,
  autoViewOf,
  clipEstimate,
  clipSecondsOf,
  budgetOf,
  clipsBreach,
  decideAuto,
  filmFailureOf,
  imageLineOf,
  imagesBreach,
  inFlightAt,
  inFlightSent,
  learnShots,
  mayStillSend,
  missingModel,
  newRun,
  offeredAt,
  openBudget,
  planEstimate,
  retriesNamed,
  roundYuan,
  shotCeilingOf,
  staleStop,
  stopped,
  videoLineOf,
  withSent,
  type AutoBudget,
  type AutoFilm,
  type AutoInput,
  type AutoRun,
  type AutoStop,
  type AutoShot,
} from "../src/canvas/autopilot";
import { autoStopText } from "../src/canvas/autopilotText";
import { nextStepOf, type NextStepInput } from "../src/canvas/nextStep";
import {
  fingerprint,
  undoClipRequests,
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
    replaces: {},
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
    stop: { at: "images", why: "lost", shots: [2] },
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
  ).toEqual({ kind: "draw", shots: ["h1"], replaces: { h1: "q1" } });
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
    replaces: {},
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
    stop: { at: "clips", why: "unknown", shots: [2], resends: 2 },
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
  ).toEqual({ kind: "clips", shots: ["h1"], replaces: { h1: "r1" } });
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
  // A result that is unknown but still asked about is not "being made" (that can take a day): it is checking, and unknown.
  expect(by(6)).toMatchObject({
    clipsWaiting: false,
    clipsChecking: true,
    clipsUnknown: true,
    clipsFailed: false,
  });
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

test("the card: the button is offered from 拆成镜头 up to 生成片段 while nothing is under way", () => {
  const n = (cards: CanvasShotCard[], extra: Partial<NextStepInput> = {}) =>
    nextStepOf(stepInput({ shots: cards, ...extra }));
  expect(offeredAt(n([], { script: script({ text: "" }) }))).toBe(false); // 写旁白
  expect(offeredAt(n([]))).toBe(true); // 拆成镜头
  expect(offeredAt(n([shot(1)]))).toBe(true);
  expect(offeredAt(n([cand(1)]))).toBe(true); // 挑图 is the button's own work
  expect(offeredAt(n([picked(1)]))).toBe(true);
  // Only 拼成片 is left: that step's own button is the whole way.
  expect(offeredAt(n([clipped(1)]))).toBe(false);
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

test("at 拼成片 nothing is offered, and a run that stopped or runs there is still shown", () => {
  const next = nextStepOf(stepInput({ shots: [clipped(1)] }));
  expect(next.current).toBe("film");
  expect(autoViewOf(next, all, undefined)).toBeNull();
  const failed = stopped(run(), { at: "film", why: "failed", error: "坏了" });
  expect(autoViewOf(next, all, failed)).toMatchObject({
    state: "stopped",
    stop: { at: "film", why: "failed", error: "坏了" },
    missing: null,
  });
  expect(autoViewOf(next, all, run())).toMatchObject({
    state: "running",
    at: "film",
  });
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
    inFlight: 0,
    checking: 0,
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

// ---- the review round (0.9.15): what was confirmed is all that is ever sent --------------

const videoLine = {
  ready: true,
  hosted: false,
  connectionID: "v1",
  connectionName: "视频线路",
  model: "wan",
  resolution: "720p",
  voice: "female" as const,
  perSecond: 0.1,
  priced: true,
  fromSettings: false,
};
const imageLine = {
  ready: true,
  connectionID: "i1",
  connectionName: "图片线路",
  model: "img",
  size: "1024x1024",
  fromSettings: false,
};
/** A run confirmed with the shots there were (h1..hN), what they lacked, and the lines. */
const budgeted = (
  n: number,
  more: Partial<AutoBudget> = {},
  sent: Partial<AutoRun["sent"]> = {},
): AutoRun =>
  withSent(
    newRun(n, fingerprint(TEXT), {
      token: "A",
      budget: {
        shots: Array.from({ length: n }, (_, i) => `h${i + 1}`),
        images: Array.from({ length: n }, (_, i) => `h${i + 1}`),
        clips: Array.from({ length: n }, (_, i) => `h${i + 1}`),
        clipCount: n,
        seconds: n * 5,
        imageLine: imageLineOf(imageLine),
        videoLine: videoLineOf(videoLine),
        ...more,
      },
    }),
    sent,
  );

test("M1: what is being made when a run is confirmed is counted as sent: if it fails later, the run stops and never sends it again", () => {
  const images = new Map<string, ShotImageState>([
    ["q3", { requestID: "q3", state: "waiting", assetIDs: [], failed: 0 }],
    ["q4", { requestID: "q4", state: "waiting", assetIDs: [], failed: 0 }],
  ]);
  const cards = [shot(3, { requests: ["q3"] }), shot(4, { requests: ["q4"] })];
  const seen = autoShotsOf(cards, images, new Map());
  expect(inFlightSent(seen).images).toEqual(["h3", "h4"]);
  // The clips of a shot that are being made too.
  const clips = new Map<string, ClipState>([
    ["r1", { requestID: "r1", state: "waiting", resends: 0 }],
  ]);
  const withClip = autoShotsOf(
    [picked(1, { clipRequests: ["r1"] })],
    new Map(),
    clips,
  );
  expect(inFlightSent(withClip).clips).toEqual(["h1"]);
  // Shot 4 then fails: nothing is drawn again; the run stops with the failure.
  const r = withSent(budgeted(4), inFlightSent(seen));
  const failed = new Map(images).set("q4", {
    requestID: "q4",
    state: "failed",
    assetIDs: [],
    failed: 2,
    error: "额度不足",
  });
  const d = decide(
    look(
      [
        cand(1),
        cand(2),
        shot(3, { requests: ["q3"] }),
        shot(4, { requests: ["q4"] }),
      ],
      r,
      {},
      {},
      { images: failed },
    ),
  );
  expect(d).toEqual({
    kind: "stop",
    stop: { at: "images", why: "failed", shots: [4], error: "额度不足" },
  });
});

test("M1: 继续 waits for what the step it stopped at still has under way (and what is held back counts)", () => {
  const images = new Map<string, ShotImageState>([
    ["q1", { requestID: "q1", state: "waiting", assetIDs: [], failed: 0 }],
    [
      "q2",
      {
        requestID: "q2",
        state: "waiting",
        assetIDs: [],
        failed: 0,
        paused: "额度用完",
      },
    ],
  ]);
  const clips = new Map<string, ClipState>([
    ["r1", { requestID: "r1", state: "waiting", resends: 0 }],
  ]);
  const seen = autoShotsOf(
    [
      shot(1, { requests: ["q1"] }),
      shot(2, { requests: ["q2"] }),
      picked(3, { clipRequests: ["r1"] }),
    ],
    images,
    clips,
  );
  expect(inFlightAt(seen, "images")).toBe(2);
  expect(inFlightAt(seen, "clips")).toBe(1);
  expect(inFlightAt(seen, "split")).toBe(0);
  const next = nextStepOf(stepInput({ shots: [shot(1)] }));
  const r = stopped(run(), { at: "images", why: "failed", shots: [3] });
  expect(autoViewOf(next, all, r, 2)).toMatchObject({
    state: "stopped",
    inFlight: 2,
  });
});

test("M2: shots that are not the ones confirmed (cut again, deleted, added) stop the run before anything is sent", () => {
  const r = budgeted(2);
  const same = decide(look([shot(1), shot(2)], r));
  expect(same.kind).toBe("draw");
  // A re-split makes other shots (other ids): stopped, though there are as many.
  const cut = decide(look([shot(7), shot(8)], r));
  expect(cut).toEqual({ kind: "stop", stop: { at: "images", why: "changed" } });
  // One deleted, one added.
  expect(decide(look([shot(1)], r))).toEqual({
    kind: "stop",
    stop: { at: "images", why: "changed" },
  });
  expect(decide(look([shot(1), shot(2), shot(3)], r))).toEqual({
    kind: "stop",
    stop: { at: "images", why: "changed" },
  });
  // Candidates taken away from a shot that had pictures: it is not drawn for (the confirmation did not count it).
  const half = budgeted(2, { images: ["h1"] });
  expect(decide(look([shot(1), cand(2)], half)).kind).toBe("draw");
  expect(decide(look([cand(1), shot(2)], half))).toEqual({
    kind: "stop",
    stop: { at: "images", why: "changed" },
  });
  // The same for the clips.
  const clipsOnly = budgeted(2, { clips: ["h1"] });
  expect(decide(look([picked(1), picked(2)], clipsOnly))).toEqual({
    kind: "stop",
    stop: { at: "clips", why: "changed" },
  });
  expect(decide(look([picked(1), clipped(2)], clipsOnly)).kind).toBe("clips");
});

test("M2: a run that split by itself works on the shots its split made (never more than confirmed), and learns them once", () => {
  const sentSplit = run(3, { split: true });
  const cards = [shot(1), shot(2)];
  const learned = learnShots(sentSplit, look(cards, sentSplit));
  expect(learned.budget.shots).toEqual(["h1", "h2"]);
  expect(learnShots(learned, look(cards, learned))).toBe(learned);
  // Not before the split is there, not when it made more than was confirmed, not for a run that did not split.
  expect(learnShots(sentSplit, look([], sentSplit))).toBe(sentSplit);
  const more = [shot(1), shot(2), shot(3), shot(4)];
  expect(learnShots(sentSplit, look(more, sentSplit))).toBe(sentSplit);
  expect(decide(look(more, sentSplit)).kind).toBe("stop");
  expect(learnShots(run(), look(cards, run()))).toEqual(run());
  // Later the shots are cut again: other ids, stopped.
  expect(decide(look([shot(8), shot(9)], learned))).toEqual({
    kind: "stop",
    stop: { at: "images", why: "changed" },
  });
});

test("M2: the shots were there and are gone (the split was undone): stopped, never cut again by itself", () => {
  const learned = budgeted(2);
  expect(decide(look([], learned))).toEqual({
    kind: "stop",
    stop: { at: "split", why: "gone" },
  });
  // A split under way (the customer cuts again) is still waited for: the card does not offer it while a run goes.
  expect(
    decide(look([shot(1), shot(2)], learned, { splitting: true })),
  ).toEqual({
    kind: "wait",
  });
});

test("M2: the clips plan is compared with what was confirmed: other shots, more clips, more seconds or another video line stop it", () => {
  const b = budgeted(2).budget;
  const plan = (more: Partial<Parameters<typeof clipsBreach>[1]> = {}) => ({
    clips: 2,
    seconds: 8,
    line: videoLine,
    items: [{ cardID: "h1" }, { cardID: "h2" }],
    ...more,
  });
  expect(clipsBreach(b, plan())).toBeNull();
  expect(
    clipsBreach(b, plan({ clips: 1, seconds: 4, items: [{ cardID: "h2" }] })),
  ).toBeNull();
  expect(
    clipsBreach(b, plan({ items: [{ cardID: "h1" }, { cardID: "h9" }] })),
  ).toBe("shots");
  expect(clipsBreach(b, plan({ clips: 3 }))).toBe("clips");
  expect(clipsBreach(b, plan({ seconds: 11 }))).toBe("seconds");
  for (const other of [
    { model: "wan-pro" },
    { resolution: "1080p" },
    { perSecond: 0.3 },
    { connectionID: "v2" },
    { hosted: true },
  ])
    expect(clipsBreach(b, plan({ line: { ...videoLine, ...other } }))).toBe(
      "line",
    );
  // A budget made without lines (or without a ceiling) holds nothing but the shots.
  expect(clipsBreach(openBudget(), plan({ seconds: 99, clips: 9 }))).toBeNull();
  // The pictures: other shots, another image line.
  expect(imagesBreach(b, { line: imageLine }, ["h1", "h2"])).toBeNull();
  expect(imagesBreach(b, { line: imageLine }, ["h1", "h5"])).toBe("shots");
  expect(
    imagesBreach(b, { line: { ...imageLine, model: "other" } }, ["h1"]),
  ).toBe("line");
  // The confirmation's numbers make the budget: before the split nothing about the shots, the most about the rest.
  const pre = budgetOf(
    autoCountsOf(script(), nextStepOf(stepInput({ shots: [] })), []),
    imageLineOf(imageLine),
    videoLineOf(videoLine),
    45,
  );
  expect(pre).toMatchObject({
    shots: null,
    images: null,
    clips: null,
    seconds: 45,
  });
  expect(pre.clipCount).toBeGreaterThan(0);
  const post = budgetOf(
    autoCountsOf(
      script(),
      nextStepOf(stepInput({ shots: [shot(1), cand(2)] })),
      [shot(1), cand(2)],
    ),
    imageLineOf(imageLine),
    videoLineOf(videoLine),
    10,
  );
  expect(post).toMatchObject({
    shots: ["h1", "h2"],
    images: ["h1"],
    clips: ["h1", "h2"],
  });
});

test("M3: pictures the program holds back are not waited for forever: the run stops with its reason and leaves them alone", () => {
  const images = new Map<string, ShotImageState>([
    [
      "q1",
      {
        requestID: "q1",
        state: "waiting",
        assetIDs: [],
        failed: 0,
        paused: "额度用完了",
      },
    ],
    ["q2", { requestID: "q2", state: "waiting", assetIDs: [], failed: 0 }],
  ]);
  const held = [shot(1, { requests: ["q1"] }), shot(2, { requests: ["q2"] })];
  const seen = autoShotsOf(held, images, new Map());
  expect(seen[0]).toMatchObject({
    imagesWaiting: false,
    imagesPaused: "额度用完了",
  });
  expect(seen[1]).toMatchObject({ imagesWaiting: true, imagesPaused: "" });
  const r = budgeted(2, {}, { images: ["h1", "h2"] });
  // One is really being made: wait for it.
  expect(decide(look(held, r, {}, {}, { images })).kind).toBe("wait");
  // Everything left is held back: stop, say why, send nothing.
  const done = new Map(images).set("q2", {
    requestID: "q2",
    state: "done",
    assetIDs: ["a"],
    failed: 0,
  });
  expect(
    decide(
      look(
        [shot(1, { requests: ["q1"] }), cand(2)],
        r,
        {},
        {},
        { images: done },
      ),
    ),
  ).toEqual({
    kind: "stop",
    stop: { at: "images", why: "paused", shots: [1], error: "额度用完了" },
  });
  // A request that is waiting without a pause is waiting, whatever its age.
  expect(
    autoShotsOf([shot(1, { requests: ["q2"] })], images, new Map())[0]
      .imagesWaiting,
  ).toBe(true);
});

test("M4: an action of an earlier run (or of a canvas that was left) may not send: the run is the one with its token, not stopped, narration the same", () => {
  const r = budgeted(2);
  const print = fingerprint(TEXT);
  expect(mayStillSend(r, "A", print, true)).toBe(true);
  // Another run of the same script (停下, then 继续 and 开始): the old action's token is not its token.
  const next = { ...budgeted(2), token: "B" };
  expect(mayStillSend(next, "A", print, true)).toBe(false);
  expect(mayStillSend(next, "B", print, true)).toBe(true);
  // Stopped, gone, canvas left.
  expect(
    mayStillSend(stopped(r, { at: "images", why: "user" }), "A", print, true),
  ).toBe(false);
  expect(mayStillSend(undefined, "A", print, true)).toBe(false);
  expect(mayStillSend(r, "A", print, false)).toBe(false);
  // M5: the narration changed while the action waited for the save, or the script is gone.
  expect(mayStillSend(r, "A", fingerprint(TEXT + "多一句。"), true)).toBe(
    false,
  );
  expect(mayStillSend(r, "A", null, true)).toBe(false);
});

test("M5: a changed narration stops the run first, also while one of its actions is being sent", () => {
  const i = look(
    [shot(1)],
    budgeted(1),
    {},
    { busy: true, print: fingerprint("别的旁白。") },
  );
  expect(decide(i)).toEqual({
    kind: "stop",
    stop: { at: "images", why: "text" },
  });
  expect(decide(look([shot(1)], budgeted(1), {}, { busy: true })).kind).toBe(
    "wait",
  );
});

test("a retry takes the place of the failed request (replaces), as the manual 重试 does", () => {
  const images = new Map<string, ShotImageState>([
    [
      "q1",
      {
        requestID: "q1",
        state: "failed",
        assetIDs: [],
        failed: 2,
        error: "坏",
      },
    ],
  ]);
  const clips = new Map<string, ClipState>([
    ["r1", { requestID: "r1", state: "failed", resends: 0, error: "拒绝" }],
    ["r2", { requestID: "r2", state: "unknown", resends: 2 }],
  ]);
  const draw = decide(
    look(
      [shot(1, { requests: ["q1"] }), shot(2)],
      budgeted(2),
      {},
      {},
      { images },
    ),
  );
  expect(draw).toEqual({
    kind: "draw",
    shots: ["h1", "h2"],
    replaces: { h1: "q1" },
  });
  const make = decide(
    look(
      [
        picked(1, { clipRequests: ["r1"] }),
        picked(2, { clipRequests: ["r2"] }),
        picked(3),
      ],
      budgeted(3),
      {},
      {},
      { clips },
    ),
  );
  expect(make).toEqual({
    kind: "clips",
    shots: ["h1", "h2", "h3"],
    replaces: { h1: "r1", h2: "r2" },
  });
});

test("the confirmation names the shots whose earlier request did not come, and the ones whose result is unknown", () => {
  const images = new Map<string, ShotImageState>([
    ["q1", { requestID: "q1", state: "failed", assetIDs: [], failed: 2 }],
  ]);
  const clips = new Map<string, ClipState>([
    ["r2", { requestID: "r2", state: "failed", resends: 0 }],
    ["r3", { requestID: "r3", state: "unknown", resends: 2 }],
  ]);
  const seen = autoShotsOf(
    [
      shot(1, { requests: ["q1"] }),
      picked(2, { clipRequests: ["r2"] }),
      picked(3, { clipRequests: ["r3"] }),
      picked(4),
    ],
    images,
    clips,
  );
  expect(retriesNamed(seen)).toEqual({
    images: [1],
    clips: [2],
    unknown: [3],
    download: [],
  });
  expect(
    retriesNamed(autoShotsOf([shot(1), picked(2)], new Map(), new Map())),
  ).toEqual({
    images: [],
    clips: [],
    unknown: [],
    download: [],
  });
});

test("the estimate: the program's own figure where there is a plan, and the same figure the program gives for the same seconds before it", () => {
  // The rule of internal/core/video.go: seconds × price, to a tenth of a fen, halves up.
  expect(clipEstimate(45, { priced: true, perSecond: 0.14 })).toBe(6.3);
  expect(clipEstimate(7, { priced: true, perSecond: 0.0333 })).toBe(0.2331);
  expect(clipEstimate(1, { priced: true, perSecond: 0.00005 })).toBe(0.0001);
  expect(clipEstimate(3, { priced: false, perSecond: 0.1 })).toBeNull();
  const line = { hosted: false, priced: true, perSecond: 0.14 };
  // With a plan the program's figure stands; the shots it left out (no picture yet) add by the same rule.
  expect(
    planEstimate({ estimateYuan: 2.1, priced: true, line, skipped: [] }),
  ).toBe(2.1);
  expect(
    planEstimate({
      estimateYuan: 2.1,
      priced: true,
      line,
      skipped: [{ seconds: 5 }, { seconds: 4 }],
    }),
  ).toBe(3.36);
  expect(
    planEstimate({
      estimateYuan: 0,
      priced: false,
      line: { ...line, priced: false },
      skipped: [],
    }),
  ).toBeNull();
  expect(
    planEstimate({
      estimateYuan: 0,
      priced: true,
      line: { ...line, hosted: true },
      skipped: [],
    }),
  ).toBeNull();
});

test("a stop is dropped once its step is done by hand, and the film's failure is derived here", () => {
  const stop = (at: "images" | "clips"): AutoRun =>
    stopped(run(), { at, why: "failed", shots: [1] });
  const atImages = nextStepOf(stepInput({ shots: [shot(1)] }));
  const atClips = nextStepOf(stepInput({ shots: [picked(1)] }));
  const nothing = nextStepOf(
    stepInput({ shots: [clipped(1)], filmMade: true }),
  );
  expect(staleStop(stop("images"), atImages)).toBe(false);
  expect(staleStop(stop("images"), atClips)).toBe(true);
  expect(staleStop(stop("clips"), atClips)).toBe(false);
  expect(staleStop(stop("clips"), atImages)).toBe(false);
  expect(staleStop(stop("clips"), nothing)).toBe(true);
  expect(staleStop(run(), atClips)).toBe(false);
  // The card then offers the button again, not the old stop.
  expect(autoViewOf(atClips, all, stop("images"))).toEqual({
    state: "offer",
    missing: null,
  });
  expect(autoViewOf(atImages, all, stop("images"))?.state).toBe("stopped");
  // The film: failed, canceled or gone say so (with their words); a running or made one is not a failure.
  expect(filmFailureOf({ state: "failed", error: "没空间" })).toBe("没空间");
  expect(filmFailureOf({ state: "canceled" })).toBe("");
  expect(filmFailureOf({ state: "gone" })).toBe("");
  expect(filmFailureOf({ state: "running" })).toBeNull();
  expect(filmFailureOf({ state: "done" })).toBeNull();
  expect(filmFailureOf(undefined)).toBeNull();
});

test("the words: every 一键做成视频 sentence is in the five languages with the same blanks, and 结果未知 is said with the glossary's word", () => {
  const all5 = canvasMessages as Record<string, Record<string, string>>;
  const langs = ["zh-CN", "en", "vi", "ja", "ko"];
  const blanks = (v: string) => (v.match(/\{[a-zA-Z]+\}/g) ?? []).sort().join();
  const keys = Object.keys(all5["zh-CN"]).filter((k) =>
    /^canvas\.(auto\.|pace\.lockedAuto|count\.lockedAuto)/.test(k),
  );
  expect(keys.length).toBeGreaterThan(50);
  for (const k of keys)
    for (const l of langs.slice(1)) {
      expect(all5[l][k], `${l} ${k}`).toBeTruthy();
      expect(blanks(all5[l][k]), `${l} ${k}`).toBe(blanks(all5["zh-CN"][k]));
    }
  // GLOSSARY: 结果未知 (never 不明 / 失败 / 超时), as the manual way says it in each language.
  const unknown: Record<string, string> = {
    "zh-CN": "结果未知",
    en: "Result unknown",
    vi: "Chưa rõ kết quả",
    ja: "結果が不明",
    ko: "결과를 알 수 없",
  };
  for (const l of langs) {
    for (const k of ["unknown", "unknownNoResend", "unknownChecking"])
      expect(all5[l][`canvas.auto.why.${k}`], `${l} ${k}`).toContain(
        unknown[l],
      );
    expect(all5[l]["canvas.auto.why.lostClip"], l).toBeTruthy();
    expect(all5[l]["canvas.auto.confirm.retryUnknown"], l).toBeTruthy();
  }
  expect(all5["zh-CN"]["canvas.auto.confirm.retryUnknown"]).toContain(
    "可能已经被计费",
  );
  expect(all5["zh-CN"]["canvas.auto.why.unknown"]).not.toContain("不明");
  // The old sentence that named only the step is gone.
  expect(all5["zh-CN"]["canvas.auto.confirm.retry"]).toBeUndefined();
});

// ---- round 3: the clip states that spent money twice or hung --------------------------------

const clipStates = (...list: ClipState[]) =>
  new Map(list.map((c) => [c.requestID, c]));

test("a clip whose download failed was made and paid for: it is never failed, never retried, never named as a paid retry", () => {
  const clips = clipStates({
    requestID: "r2",
    state: "failed",
    stage: "downloadFailed",
    resends: 0,
    error: "连接被重置",
  });
  const seen = autoShotsOf(
    [picked(2, { clipRequests: ["r2"] })],
    new Map(),
    clips,
  );
  expect(seen[0]).toMatchObject({
    clipsDownloadFailed: true,
    clipsFailed: false,
    clipsUnknown: false,
    clipsWaiting: false,
    clipDownload: "r2",
    error: "连接被重置",
  });
  expect(seen[0].clipRetry).toBeUndefined();
  // The confirmation names it as a free download, not as a retry that is billed again.
  expect(retriesNamed(seen)).toEqual({
    images: [],
    clips: [],
    unknown: [],
    download: [2],
  });
  // And the confirmation does not count a clip for it (nothing is made for it).
  expect([...waitingIds(seen).clips]).toEqual(["h2"]);
  const counts = autoCountsOf(
    script(),
    nextStepOf(stepInput({ shots: [picked(1), picked(2)] })),
    [picked(1), picked(2, { clipRequests: ["r2"] })],
    waitingIds(seen),
  );
  expect(counts.ids.clips).toEqual(["h1"]);
});

test("a clip whose download failed: the run asks for the download again once (free), waits for it, and only then stops with its own reason; a paid request is never made for it", () => {
  const clips = clipStates({
    requestID: "r2",
    state: "failed",
    stage: "downloadFailed",
    resends: 0,
    error: "连接被重置",
  });
  const cards = [
    picked(1, { clips: ["c1"] }),
    picked(2, { clipRequests: ["r2"] }),
  ];
  const first = decide(
    look(cards, run(2, { clips: ["h2"] }), {}, {}, { clips }),
  );
  expect(first).toEqual({
    kind: "redownload",
    requests: [{ shot: "h2", request: "r2" }],
  });
  // Also when it was not this run's request, and with other clips still being made.
  const mixed = clipStates(
    { requestID: "r2", state: "failed", stage: "downloadFailed", resends: 0 },
    { requestID: "r3", state: "waiting", resends: 0 },
  );
  expect(
    decide(
      look(
        [
          picked(2, { clipRequests: ["r2"] }),
          picked(3, { clipRequests: ["r3"] }),
        ],
        run(3, { clips: ["h3"] }),
        {},
        {},
        { clips: mixed },
      ),
    ),
  ).toMatchObject({ kind: "redownload" });
  // It was asked for again (the program says it is downloading): waited for.
  const again = clipStates({
    requestID: "r2",
    state: "waiting",
    stage: "downloading",
    resends: 0,
  });
  expect(
    decide(
      look(
        cards,
        run(2, { clips: ["h2"], redownloads: ["h2"] }),
        {},
        {},
        {
          clips: again,
        },
      ),
    ),
  ).toEqual({ kind: "wait" });
  // And it failed again: its own reason, the shot named, never a new clip.
  const stop = decide(
    look(
      cards,
      run(2, { clips: ["h2"], redownloads: ["h2"] }),
      {},
      {},
      { clips },
    ),
  );
  expect(stop).toEqual({
    kind: "stop",
    stop: { at: "clips", why: "download", shots: [2], error: "连接被重置" },
  });
  // Whatever the run has or has not sent, no decision ever sends a clip request for that shot.
  for (const sent of [[], ["h2"]])
    for (const redownloads of [[], ["h2"]]) {
      const d = decide(
        look(cards, run(2, { clips: sent, redownloads }), {}, {}, { clips }),
      );
      expect(d.kind).not.toBe("clips");
    }
});

test("a clip whose result is unknown but still asked about stops the run at once (it is not 'being made' for up to a day) and says it may be billed", () => {
  const clips = clipStates(
    {
      requestID: "r1",
      state: "unknown",
      watching: true,
      resends: 1,
      error: "查询超时",
    },
    { requestID: "r2", state: "waiting", resends: 0 },
  );
  const cards = [
    picked(1, { clipRequests: ["r1"] }),
    picked(2, { clipRequests: ["r2"] }),
  ];
  // Another clip is being made, and this run sent both: the unknown one is not waited for.
  expect(
    decide(look(cards, run(2, { clips: ["h1", "h2"] }), {}, {}, { clips })),
  ).toEqual({
    kind: "stop",
    stop: {
      at: "clips",
      why: "unknown",
      shots: [],
      checkingShots: [1],
      error: "查询超时",
    },
  });
  // Also when it is not this run's request: it is somebody's request that may be billed.
  expect(
    decide(look(cards, run(2, { clips: ["h2"] }), {}, {}, { clips })),
  ).toMatchObject({
    kind: "stop",
    stop: { why: "unknown", checkingShots: [1] },
  });
  // It still counts as under way for 继续 (and for a new run): nothing is sent twice.
  const seen = autoShotsOf(cards, new Map(), clips);
  expect(inFlightAt(seen, "clips")).toBe(2);
  expect(inFlightSent(seen).clips).toEqual(["h1", "h2"]);
  expect(retriesNamed(seen).unknown).toEqual([]);
  expect(
    resumeBlocked(stopped(run(), { at: "clips", why: "unknown" }), seen),
  ).toBe(true);
});

test("an older attempt still asked about while the newest clearly failed is the same: checking, never a retry", () => {
  const clips = clipStates({
    requestID: "r1",
    state: "failed",
    watching: true,
    resends: 1,
    error: "拒绝",
  });
  const seen = autoShotsOf(
    [picked(1, { clipRequests: ["r1"] })],
    new Map(),
    clips,
  );
  expect(seen[0]).toMatchObject({
    clipsChecking: true,
    clipsUnknown: true,
    clipsFailed: false,
    clipsWaiting: false,
  });
  expect(seen[0].clipRetry).toBeUndefined();
  expect(
    decide(
      look([picked(1, { clipRequests: ["r1"] })], run(1), {}, {}, { clips }),
    ),
  ).toMatchObject({
    kind: "stop",
    stop: { why: "unknown", checkingShots: [1] },
  });
});

test("a failed clip and an unknown one are not told under one reason, and a shot that was sent and is nowhere is 'lost' on its own", () => {
  const clips = clipStates(
    { requestID: "r1", state: "unknown", resends: 0 },
    { requestID: "r2", state: "failed", resends: 0, error: "拒绝" },
  );
  const cards = [
    picked(1, { clipRequests: ["r1"] }),
    picked(2, { clipRequests: ["r2"] }),
    picked(3),
  ];
  // A final 结果未知 stops at once even while another clip of the run is still being made.
  const withWaiting = new Map(clips).set("r4", {
    requestID: "r4",
    state: "waiting",
    resends: 0,
  });
  const d = decide(
    look(
      [...cards, picked(4, { clipRequests: ["r4"] })],
      run(4, { clips: ["h1", "h2", "h3", "h4"] }),
      {},
      {},
      { clips: withWaiting },
    ),
  );
  // The failure first, with only its own shot; the unknown one is said next time (it is still there).
  expect(d).toEqual({
    kind: "stop",
    stop: { at: "clips", why: "failed", shots: [2], error: "拒绝" },
  });
  const onlyUnknown = decide(
    look(
      [cards[0], picked(3), picked(4, { clipRequests: ["r4"] })],
      run(4, { clips: ["h1", "h3", "h4"] }),
      {},
      {},
      { clips: withWaiting },
    ),
  );
  expect(onlyUnknown).toEqual({
    kind: "stop",
    stop: { at: "clips", why: "unknown", shots: [1], resends: 0 },
  });
  // The shot that was sent and has nothing: lost, alone.
  expect(decide(look([picked(3)], run(3, { clips: ["h3"] })))).toEqual({
    kind: "stop",
    stop: { at: "clips", why: "lost", shots: [3] },
  });
});

test("继续 waits for a split that is still running and for a film that is still being made, as it does for pictures and clips", () => {
  const stoppedAt = (at: "split" | "images" | "clips" | "film") =>
    stopped(run(), { at, why: "user" });
  expect(resumeBlocked(stoppedAt("split"), [], { split: true })).toBe(true);
  expect(resumeBlocked(stoppedAt("split"), [], { split: false })).toBe(false);
  expect(resumeBlocked(stoppedAt("film"), [], { film: true })).toBe(true);
  expect(resumeBlocked(stoppedAt("film"), [], {})).toBe(false);
  expect(inFlightAt([], "split", { split: true })).toBe(1);
  // A running split does not block a stop that is at another step, and a run that goes is never "resumed".
  expect(resumeBlocked(stoppedAt("images"), [], { split: true })).toBe(false);
  expect(resumeBlocked(run(), [], { split: true })).toBe(false);
  expect(resumeBlocked(undefined, [], { split: true })).toBe(false);
});

test("what the editor must not forget: a new run counts what is being made as sent, 继续 is refused while it is, a stale action is not heard, and the ways to cut again are shut while it goes", () => {
  const images = new Map<string, ShotImageState>([
    ["q1", { requestID: "q1", state: "waiting", assetIDs: [], failed: 0 }],
    [
      "q2",
      {
        requestID: "q2",
        state: "waiting",
        assetIDs: [],
        failed: 0,
        paused: "额度用完",
      },
    ],
  ]);
  const clips = clipStates({ requestID: "r3", state: "waiting", resends: 0 });
  const seen = autoShotsOf(
    [
      shot(1, { requests: ["q1"] }),
      shot(2, { requests: ["q2"] }),
      picked(3, { clipRequests: ["r3"] }),
    ],
    images,
    clips,
  );
  // beginRun: the new run starts with them as sent.
  const r = beginRun(3, fingerprint(TEXT), openBudget(), "tok", seen);
  expect(r.sent.images).toEqual(["h1", "h2"]);
  expect(r.sent.clips).toEqual(["h3"]);
  expect(r.token).toBe("tok");
  expect(r.stop).toBeNull();
  // Nothing in flight: nothing is carried.
  expect(
    beginRun(
      3,
      "p",
      openBudget(),
      "t",
      autoShotsOf([shot(1)], new Map(), new Map()),
    ).sent,
  ).toEqual(newRun(3, "p").sent);
  // The token: only the run that started an action hears its answer.
  const stop = { at: "images", why: "failed" } as const;
  expect(stoppedBy(r, "tok", stop)?.stop).toEqual(stop);
  expect(stoppedBy(r, "other", stop)).toBe(r);
  expect(stoppedBy(undefined, "tok", stop)).toBeUndefined();
  // The first stop stays.
  expect(
    stoppedBy(stopped(r, { at: "split", why: "user" }), "tok", stop)?.stop?.why,
  ).toBe("user");
  // The ways to cut the shots again: shut while a run goes, open when it stopped or is not there.
  expect(autoGoing(r)).toBe(true);
  expect(autoGoing(stopped(r, { at: "images", why: "user" }))).toBe(false);
  expect(autoGoing(undefined)).toBe(false);
  // A guard that says no: the answer an action gives is the one that is not a refusal.
  expect(typeof SEND_HALTED).toBe("string");
  expect(SEND_HALTED).not.toBe("");
});

test("round 3 words: the stop that follows the download, the checking and the lost clip are in the five languages, 'changed' names the image model too, and 'unknown' says no resend when there was none", () => {
  const all5 = canvasMessages as Record<string, Record<string, string>>;
  const langs = ["zh-CN", "en", "vi", "ja", "ko"];
  for (const k of [
    "why.downloadFailed",
    "why.unknownChecking",
    "why.unknownNoResend",
    "confirm.retryDownload",
    "resume.waitSplit",
    "resume.waitFilm",
  ])
    for (const l of langs)
      expect(all5[l][`canvas.auto.${k}`], `${l} ${k}`).toBeTruthy();
  expect(all5["zh-CN"]["canvas.auto.why.changed"]).toContain("图片模型");
  expect(all5["zh-CN"]["canvas.auto.why.changed"]).toContain("视频模型");
  expect(all5["zh-CN"]["canvas.auto.why.unknownNoResend"]).not.toContain(
    "自动重发后",
  );
  expect(all5["zh-CN"]["canvas.auto.why.lostClip"]).not.toContain("没有发出");
  expect(all5["zh-CN"]["canvas.auto.why.downloadFailed"]).toContain("不计费");
});

// ---- round 4: polish ------------------------------------------------------------------------

/** The words as the customer reads them, filled in from the zh-CN catalogue (the keys are the program's own). */
const zh = (k: string, v: Record<string, string | number> = {}) =>
  (
    (canvasMessages as Record<string, Record<string, string>>)["zh-CN"][k] ?? k
  ).replace(/\{(\w+)\}/g, (_, n) => String(v[n] ?? ""));

test("one 结果未知 stop tells each group its own truth: shots still being asked about, and shots that are settled, by their own resends", () => {
  const clips = clipStates(
    { requestID: "r2", state: "unknown", watching: true, resends: 0 },
    { requestID: "r5", state: "unknown", resends: 0 },
    { requestID: "r6", state: "unknown", resends: 2 },
  );
  const cards = [
    picked(2, { clipRequests: ["r2"] }),
    picked(5, { clipRequests: ["r5"] }),
    picked(6, { clipRequests: ["r6"] }),
  ];
  const d = decide(
    look(cards, run(6, { clips: ["h5", "h6"] }), {}, {}, { clips }),
  );
  expect(d).toMatchObject({
    kind: "stop",
    stop: { why: "unknown", shots: [5, 6], checkingShots: [2], resends: 0 },
  });
  if (d.kind !== "stop") throw new Error("a stop");
  const text = autoStopText(zh as never, d.stop);
  // Shot 5 is not told it is still being asked about, and the shots with 0 and 2 resends are told the sentence for no resend.
  expect(text).toContain("镜头 5、6 的片段结果未知：没有自动重发");
  expect(text).toContain("镜头 2 的片段结果未知：程序还在查询");
  expect(text).not.toContain("镜头 5、6 的片段结果未知：程序还在查询");
  expect(text).not.toContain("自动重发 0 次");
  // All settled with resends: the resends are said; only checking: only the checking sentence.
  const settled = decide(
    look(
      [picked(6, { clipRequests: ["r6"] })],
      run(6, { clips: ["h6"] }),
      {},
      {},
      { clips },
    ),
  );
  if (settled.kind !== "stop") throw new Error("a stop");
  expect(autoStopText(zh as never, settled.stop)).toContain("自动重发 2 次后");
  expect(
    autoStopText(zh as never, {
      at: "clips",
      why: "unknown",
      shots: [],
      checkingShots: [2],
    }),
  ).not.toContain("没有自动重发");
});

test("in the hosted edition a stopped run never sends the customer to a video model of their own", () => {
  const stops = [
    { at: "clips", why: "unknown", shots: [3], checkingShots: [] },
    { at: "clips", why: "lost", shots: [3] },
    { at: "clips", why: "model", model: "video" },
  ] as const;
  for (const stop of stops) {
    const open = autoStopText(zh as never, stop as never);
    const hosted = autoStopText(zh as never, stop as never, true);
    expect(hosted, stop.why).not.toContain("后台");
    expect(hosted, stop.why).not.toBe(open);
    expect(hosted, stop.why).toContain("提供方");
  }
  // The other stops read the same in both.
  for (const stop of [
    { at: "images", why: "lost", shots: [2] },
    { at: "split", why: "model", model: "llm" },
  ] as const)
    expect(autoStopText(zh as never, stop as never, true)).toBe(
      autoStopText(zh as never, stop as never),
    );
});

test("继续 tells clips that are only asked about apart from clips being made, and the words promise nothing", () => {
  const clips = clipStates(
    { requestID: "r1", state: "unknown", watching: true, resends: 1 },
    { requestID: "r2", state: "waiting", resends: 0 },
  );
  const seen = autoShotsOf(
    [picked(1, { clipRequests: ["r1"] }), picked(2, { clipRequests: ["r2"] })],
    new Map(),
    clips,
  );
  expect(inFlightAt(seen, "clips")).toBe(2);
  expect(checkingAt(seen)).toBe(1);
  const next = nextStepOf(stepInput({ shots: [picked(1), picked(2)] }));
  const r = stopped(run(), { at: "clips", why: "unknown" });
  expect(autoViewOf(next, all, r, 2, 1)).toMatchObject({
    inFlight: 2,
    checking: 1,
  });
  const all5 = canvasMessages as Record<string, Record<string, string>>;
  for (const l of ["zh-CN", "en", "vi", "ja", "ko"]) {
    expect(all5[l]["canvas.auto.resume.waitChecking"], l).toBeTruthy();
    expect(all5[l]["canvas.auto.why.and"], l).toBeTruthy();
  }
  // "If it finishes", never "it will come".
  expect(all5["zh-CN"]["canvas.auto.why.unknownChecking"]).toContain(
    "如果它完成了，片段会自动放到镜头上",
  );
  expect(all5["zh-CN"]["canvas.auto.why.unknownChecking"]).not.toContain(
    "查到后",
  );
  expect(all5.en["canvas.auto.why.unknownChecking"]).toContain(
    "If it finishes",
  );
  expect(all5["zh-CN"]["canvas.auto.resume.waitChecking"]).toContain("不用等");
});

test("a clip request that never went out gives the request it was to replace back: the 结果未知 record stays on the card", () => {
  const was = picked(1, { clipRequests: ["old"] });
  const doc = {
    cards: [script(), was],
    links: [],
  } as unknown as Parameters<typeof undoClipRequests>[0];
  // Recorded: the new request took the place of the old one.
  const sent = {
    ...doc,
    cards: [script(), { ...was, clipRequests: ["new"] }],
  } as typeof doc;
  const reqs = [{ cardID: "h1", requestID: "new", replaces: "old" }];
  const back = undoClipRequests(sent, reqs);
  expect(
    (back.cards.find((c) => c.id === "h1") as CanvasShotCard).clipRequests,
  ).toEqual(["old"]);
  // Not twice, and nothing when the card has neither.
  expect(undoClipRequests(back, reqs)).toBe(back);
  // A fresh request with nothing to replace is just taken back (and the list goes when empty).
  const plain = undoClipRequests(
    {
      ...doc,
      cards: [script(), { ...was, clipRequests: ["new"] }],
    } as typeof doc,
    [{ cardID: "h1", requestID: "new" }],
  );
  expect((plain.cards[1] as CanvasShotCard).clipRequests).toBeUndefined();
  // Others on the shot are kept.
  const many = undoClipRequests(
    {
      ...doc,
      cards: [script(), { ...was, clipRequests: ["keep", "new"] }],
    } as typeof doc,
    reqs,
  );
  expect((many.cards[1] as CanvasShotCard).clipRequests).toEqual([
    "keep",
    "old",
  ]);
});
