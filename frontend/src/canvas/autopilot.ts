// 一键做成视频 (0.9.15): the pure part. One confirmation, then the program does
// the rest of the way of a 文字稿 card by itself: 拆成镜头 → 出图 → 挑每个镜头的
// 第一张候选图 → 生成片段 → 拼成片. This file holds every rule about what is done
// next, what is never done twice and when it stops; the editor only carries out
// the one answer `decideAuto` gives (autopilot's driver is useAutopilot.ts) and the
// card only shows `autoViewOf`. Nothing here asks a model or spends anything.
//
// The rules that matter, because this can spend a customer's money:
//   - Nothing is started that the confirmation did not say: a split gives more
//     shots than "最多 N 个" → it stops and asks again before any picture.
//   - Nothing is started twice: what this run sent (a split, the pictures of a
//     shot, the clip of a shot, the film) is written down in `run.sent`; a shot
//     that was sent, is not being made and still has nothing is a failure, never
//     a reason to send it again. Only 继续 (a new confirmation, a new run) sends
//     it again, and says so.
//   - Anything failing stops everything at once; what was sent is left alone.
//   - A changed narration stops it (the answer it works on would be stale).
import type {
  CanvasScriptCard,
  CanvasShotCard,
  ClipState,
  ShotImageState,
} from "../api";
import {
  needsPick,
  type ModelKind,
  type ModelsReady,
  type NextStep,
  type RunCounts,
} from "./nextStep";
import {
  IMAGES_PER_REQUEST,
  clampShotCount,
  estimateShots,
  latestRequestFailed,
  paceOf,
  shotCountOf,
  stillMaking,
  stillMakingClip,
} from "./script";

/** The most seconds one clip asks for (clipSeconds in internal/core/video.go), and the least. */
export const CLIP_MAX_SECONDS = 15;
export const CLIP_MIN_SECONDS = 3;
/**
 * How many times a clip whose result is unknown is sent again by itself
 * (maxVideoResends in internal/core/video.go; PlanClips says it too, and the
 * confirmation uses that number when it has a plan). The product decision of
 * docs/canvas/spec.md: at most 2.
 */
export const CLIP_RESENDS = 2;

/** The seconds asked for a shot's clip: its narration time plus one, between 3 and 15 (the same rule as the program). */
export const clipSecondsOf = (shotSeconds: number) =>
  Math.min(CLIP_MAX_SECONDS, Math.max(CLIP_MIN_SECONDS, shotSeconds + 1));

/** Yuan to a tenth of a fen, as the program rounds an estimate (roundYuan in internal/core/video.go). */
export const roundYuan = (v: number) => Math.floor(v * 10000 + 0.5) / 10000;

/** The estimate of making clips of `seconds` in all on a line, or null when the line has no price. */
export function clipEstimate(
  seconds: number,
  line: { priced: boolean; perSecond: number },
): number | null {
  return line.priced ? roundYuan(seconds * line.perSecond) : null;
}

// ---- where it is -------------------------------------------------------------------

/** The steps a stop is "at", named as the card names them (拆成镜头, 出图, 生成片段, 拼成片). */
export type AutoAt = "split" | "images" | "clips" | "film";

/** The step the way is at, as one of the four things this does. */
export function atOf(next: NextStep): AutoAt {
  switch (next.current) {
    case "script":
    case "shots":
      return "split";
    case "look":
    case "images":
      return "images";
    case "clips":
      return "clips";
    default:
      return "film";
  }
}

// ---- the run ----------------------------------------------------------------------

/** Why it stopped. `shots` are shot numbers (not ids), `error` the program's own words. */
export type AutoStop = {
  at: AutoAt;
  why:
    | "user" // 停下
    | "text" // the narration was changed
    | "gone" // the script or its shots are gone
    | "model" // a model went missing (`model`)
    | "failed" // pictures or clips failed (`shots`)
    | "unknown" // a clip's result is unknown even after the automatic resends (`shots`)
    | "lost" // a request that was sent is nowhere (refused, never queued) (`shots`)
    | "more" // the split gave more shots than was confirmed (`count`, `ceiling`)
    | "refused" // the program refused a request: licence, quota, not saved ... (`error`)
    | "split" // the split did not come (`error`)
    | "film" // the film failed (`error`)
    | "ffmpeg" // nothing to join the film with on this computer
    | "stuck"; // a pick that does not stay picked
  shots?: number[];
  error?: string;
  model?: ModelKind;
  count?: number;
  ceiling?: number;
};

/** What a run has sent so far (ids of shots; never sent again by the same run). */
export type AutoSent = {
  split: boolean;
  images: string[];
  picked: string[];
  clips: string[];
  film: boolean;
};

/**
 * A script's run of 一键做成视频. `ceiling` is the most shots the confirmation
 * allowed (the real number when the shots were there), `print` the narration it
 * was confirmed for (fingerprint), `stop` why it stopped (null while it runs).
 */
export type AutoRun = {
  ceiling: number;
  print: string;
  sent: AutoSent;
  stop: AutoStop | null;
};

export const newRun = (ceiling: number, print: string): AutoRun => ({
  ceiling,
  print,
  sent: { split: false, images: [], picked: [], clips: [], film: false },
  stop: null,
});

/** The run with more sent (the ids are added once). */
export function withSent(run: AutoRun, add: Partial<AutoSent>): AutoRun {
  const merge = (a: string[], b: string[] = []) => [...new Set([...a, ...b])];
  return {
    ...run,
    sent: {
      split: run.sent.split || !!add.split,
      images: merge(run.sent.images, add.images),
      picked: merge(run.sent.picked, add.picked),
      clips: merge(run.sent.clips, add.clips),
      film: run.sent.film || !!add.film,
    },
  };
}

/** The run, stopped (the first stop stays: a later one never replaces it). */
export const stopped = (run: AutoRun, stop: AutoStop): AutoRun =>
  run.stop ? run : { ...run, stop };

// ---- what it looks at -----------------------------------------------------------------

/** One shot as the run sees it. */
export type AutoShot = {
  id: string;
  order: number;
  candidates: string[];
  /** Pictures to choose from and none chosen (nextStep's needsPick). */
  needsPick: boolean;
  hasClip: boolean;
  /** A request for pictures is still being made. */
  imagesWaiting: boolean;
  /** The latest request for pictures failed, and nothing has come of the shot since. */
  imagesFailed: boolean;
  /** A request for clips is alive (being made, or an attempt still asked about). */
  clipsWaiting: boolean;
  /** The latest request of its clips failed / its result is unknown, and nothing has come of the shot since. */
  clipsFailed: boolean;
  clipsUnknown: boolean;
  /** The program's words for the failure of its latest pictures / clips. */
  error?: string;
};

/** The shots of a script as the run sees them, in the order of the shots. */
export function autoShotsOf(
  shots: CanvasShotCard[],
  images: Map<string, ShotImageState>,
  clips: Map<string, ClipState>,
): AutoShot[] {
  return [...shots]
    .sort((a, b) => a.order - b.order)
    .map((s) => {
      const hasClip = (s.clips?.length ?? 0) > 0;
      const lastClip = s.clipRequests?.[s.clipRequests.length - 1];
      const lastImage = s.requests?.[s.requests.length - 1];
      const clipsFailed = latestRequestFailed(
        s.clipRequests,
        hasClip,
        (r) => clips.get(r)?.state === "failed",
      );
      const clipsUnknown = latestRequestFailed(
        s.clipRequests,
        hasClip,
        (r) => clips.get(r)?.state === "unknown",
      );
      const error =
        (clipsFailed || clipsUnknown
          ? lastClip && clips.get(lastClip)?.error
          : lastImage && images.get(lastImage)?.error) || undefined;
      return {
        id: s.id,
        order: s.order,
        candidates: s.candidates ?? [],
        needsPick: needsPick(s),
        hasClip,
        // Only a request that says it failed is a failure. One that is done and not
        // yet put on the shot (the page does that a moment later), or that the
        // program has not heard of yet (it is being sent), is still waited for.
        imagesFailed: latestRequestFailed(
          s.requests,
          (s.candidates?.length ?? 0) > 0,
          (r) => images.get(r)?.state === "failed",
        ),
        imagesWaiting: (s.requests ?? []).some(
          (r) => stillMaking(images, r) || images.get(r)?.state !== "failed",
        ),
        clipsWaiting:
          !hasClip &&
          (s.clipRequests ?? []).some((r) => {
            const state = clips.get(r)?.state;
            return (
              stillMakingClip(clips, r) ||
              (state !== "failed" && state !== "unknown")
            );
          }),
        clipsFailed,
        clipsUnknown,
        ...(error ? { error } : {}),
      };
    });
}

/** What the run knows of the film of its script. */
export type AutoFilm = {
  /** The script has a 成片 card. */
  card: boolean;
  /** A film is being made. */
  making: boolean;
  /** The film this run asked for failed, was canceled or is gone: its words ("" when it gave none); null when not. */
  failed: string | null;
};

export type AutoInput = {
  run: AutoRun;
  /** The fingerprint of the narration now. */
  print: string;
  next: NextStep;
  shots: AutoShot[];
  film: AutoFilm;
  models: ModelsReady;
  hasFFmpeg: boolean;
  /** An action of this run is still being sent: nothing else is started meanwhile. */
  busy: boolean;
};

// ---- the one thing to do now ----------------------------------------------------------

/** The one thing to do now. The editor only carries it out. */
export type AutoDecision =
  /** Not running (stopped or never started): nothing. */
  | { kind: "idle" }
  /** Something is under way, or the answer is not in yet: nothing now. */
  | { kind: "wait" }
  | { kind: "split" }
  /** Ask for pictures for these shots (ids). */
  | { kind: "draw"; shots: string[] }
  /** Write the first candidate as the pick of each of these shots. */
  | { kind: "pick"; picks: { shot: string; asset: string }[] }
  /** Ask for clips for these shots (ids). */
  | { kind: "clips"; shots: string[] }
  /** The script has no 成片 card (it was deleted): make one. */
  | { kind: "filmCard" }
  | { kind: "film" }
  | { kind: "stop"; stop: AutoStop }
  /** Everything is made. */
  | { kind: "done" };

/**
 * What to do now. Every call looks at the cards as they are now and answers one
 * thing; it never answers with something that a request already sent covers.
 */
export function decideAuto(i: AutoInput): AutoDecision {
  const { run, next } = i;
  if (run.stop) return { kind: "idle" };
  if (i.busy) return { kind: "wait" };
  const at = atOf(next);
  const stop = (why: AutoStop["why"], more: Partial<AutoStop> = {}) =>
    ({ kind: "stop", stop: { at, why, ...more } }) as const;
  const orders = (list: AutoShot[]) => list.map((s) => s.order);

  // The narration the confirmation was for: anything else is a stale answer.
  if (i.print !== run.print) return stop("text");
  if (next.current === null) return { kind: "done" };
  if (next.current === "script") return stop("gone");

  // 拆成镜头
  if (next.main.kind === "busy" && next.main.what === "split")
    return { kind: "wait" };
  const split = !!next.steps.find((s) => s.key === "shots")?.done;
  if (!split) {
    if (!i.models.llm) return stop("model", { model: "llm" });
    // Sent: the editor says so when the job fails (stopSplit); until then it is awaited.
    return run.sent.split ? { kind: "wait" } : { kind: "split" };
  }
  // More shots than the confirmation said: ask again before anything is drawn.
  if (i.shots.length > run.ceiling)
    return stop("more", { count: i.shots.length, ceiling: run.ceiling });

  // 出图. A shot of this run that failed stops everything at once, while the others
  // that were sent are still being made (they are left alone, and nothing else starts).
  const failedNow = i.shots.filter(
    (s) => s.imagesFailed && run.sent.images.includes(s.id),
  );
  if (failedNow.length) {
    const why = failedNow.find((s) => s.error);
    return stop("failed", {
      shots: orders(failedNow),
      ...(why ? { error: why.error } : {}),
    });
  }
  if (i.shots.some((s) => s.imagesWaiting)) return { kind: "wait" };
  const noImage = i.shots.filter((s) => s.candidates.length === 0);
  if (noImage.length) {
    const lost = noImage.filter((s) => run.sent.images.includes(s.id));
    if (lost.length) {
      const why = lost.find((s) => s.error);
      return stop("failed", {
        shots: orders(lost),
        ...(why ? { error: why.error } : {}),
      });
    }
    if (!i.models.image) return stop("model", { model: "image" });
    return { kind: "draw", shots: noImage.map((s) => s.id) };
  }

  // 每个镜头的第一张候选图
  const unpicked = i.shots.filter((s) => s.needsPick);
  if (unpicked.length) {
    if (unpicked.some((s) => run.sent.picked.includes(s.id)))
      return stop("stuck", { shots: orders(unpicked) });
    return {
      kind: "pick",
      picks: unpicked.map((s) => ({ shot: s.id, asset: s.candidates[0] })),
    };
  }

  // 生成片段 (a clip of this run that failed stops everything at once, as with the pictures)
  const clipFailedNow = i.shots.filter(
    (s) => s.clipsFailed && !s.hasClip && run.sent.clips.includes(s.id),
  );
  if (clipFailedNow.length) {
    const why = clipFailedNow.find((s) => s.error);
    return stop("failed", {
      shots: orders(clipFailedNow),
      ...(why ? { error: why.error } : {}),
    });
  }
  if (i.shots.some((s) => s.clipsWaiting)) return { kind: "wait" };
  const noClip = i.shots.filter((s) => !s.hasClip);
  if (noClip.length) {
    const sent = noClip.filter((s) => run.sent.clips.includes(s.id));
    if (sent.length) {
      const failed = sent.filter((s) => s.clipsFailed);
      const unknown = sent.filter((s) => s.clipsUnknown);
      const why = failed.length
        ? "failed"
        : unknown.length
          ? "unknown"
          : "lost";
      const words = sent.find((s) => s.error);
      return stop(why, {
        shots: orders(sent),
        ...(words ? { error: words.error } : {}),
      });
    }
    if (!i.models.llm) return stop("model", { model: "llm" });
    if (!i.models.video) return stop("model", { model: "video" });
    return { kind: "clips", shots: noClip.map((s) => s.id) };
  }

  // 拼成片
  if (!i.film.card) return { kind: "filmCard" };
  if (i.film.making) return { kind: "wait" };
  if (run.sent.film) {
    if (i.film.failed !== null)
      return stop("film", i.film.failed ? { error: i.film.failed } : {});
    // Asked for, not failed, not made yet: the state is still on its way.
    return { kind: "wait" };
  }
  if (!i.hasFFmpeg) return stop("ffmpeg");
  return { kind: "film" };
}

// ---- what the card shows ----------------------------------------------------------------

/** What the card shows of this script's run (null: nothing, the card is as before). */
export type AutoView =
  /** The button 一键做成视频, or the way to the model it needs first. */
  | { state: "offer"; missing: ModelKind | null }
  /** It runs: the step and the numbers the step already shows. */
  | { state: "running"; at: AutoAt; counts: RunCounts }
  /** It stopped: where and why, and 继续 (or the way to the model it needs first). */
  | { state: "stopped"; stop: AutoStop; missing: ModelKind | null };

/**
 * The first model the steps still to do need and that is missing: the 语言模型
 * for the split and for the prompts of the clips, the 图片模型 for the pictures,
 * the 视频模型 for the clips (in that order), or null.
 */
export function missingModel(
  next: NextStep,
  models: ModelsReady,
): ModelKind | null {
  const left = (key: string) =>
    !next.steps.find((s) => s.key === key)?.done && next.current !== null;
  const needs: ModelKind[] = [];
  if (left("shots")) needs.push("llm");
  if (left("images")) needs.push("image");
  if (left("clips")) needs.push("llm", "video");
  return needs.find((m) => !models[m]) ?? null;
}

/**
 * Whether 一键做成视频 is offered on a card at this step: from 拆成镜头 on, while
 * something is left to do, and nothing is under way (the work of the manual way
 * finishes first; the button is back then).
 */
export function offeredAt(next: NextStep): boolean {
  if (next.current === null || next.current === "script") return false;
  if (next.main.kind === "busy" || next.running) return false;
  return true;
}

export function autoViewOf(
  next: NextStep,
  models: ModelsReady,
  run: AutoRun | undefined,
): AutoView | null {
  if (next.current === null || next.current === "script") return null;
  if (run?.stop)
    return {
      state: "stopped",
      stop: run.stop,
      missing: missingModel(next, models),
    };
  if (run) {
    const at = atOf(next);
    const r = next.running;
    const counts =
      r && (r.what === "images" || r.what === "clips") ? r.counts : null;
    return { state: "running", at, counts };
  }
  return offeredAt(next)
    ? { state: "offer", missing: missingModel(next, models) }
    : null;
}

// ---- what the confirmation says -------------------------------------------------------------

/** The numbers of the confirmation: what is still to do, and how much of it is a ceiling. */
export type AutoCounts = {
  /** The split is still to do (and replaces `replace` shots that were cut from an older text). */
  split: boolean;
  replace: number;
  /** How many shots; the most, when `atMost` (before the split nobody knows). */
  shots: number;
  atMost: boolean;
  /** Shots to draw for, clips to make, and their seconds (the most: 15 each, before the split). */
  images: number;
  clips: number;
  seconds: number;
  /** The film is still to make (always, while the run is offered). */
  film: boolean;
};

/**
 * The most shots a script can come to: the 镜头数 the customer set (held to what
 * the text allows), else the upper end of the estimate at its pace. 0 for a text
 * with nothing in it.
 */
export function shotCeilingOf(script: CanvasScriptCard): number {
  const text = script.text ?? "";
  return (
    clampShotCount(text, shotCountOf(script)).value ||
    estimateShots(text, paceOf(script))?.hi ||
    0
  );
}

/**
 * The numbers to confirm. Before the split the number of shots is the most it
 * can come to and the seconds are the most a clip may ask for (never more than
 * the numbers it then really comes to); after it they are the real ones, of the
 * shots that still lack pictures and clips, leaving out the shots whose pictures
 * or clips are being made already (`waiting`: the run waits for those and never
 * asks for them again).
 */
export function autoCountsOf(
  script: CanvasScriptCard,
  next: NextStep,
  shots: CanvasShotCard[],
  waiting: { images: Set<string>; clips: Set<string> } = {
    images: new Set(),
    clips: new Set(),
  },
): AutoCounts {
  const split = !next.steps.find((s) => s.key === "shots")?.done;
  if (split) {
    const n = shotCeilingOf(script);
    return {
      split: true,
      replace: next.staleShots ? shots.length : 0,
      shots: n,
      atMost: true,
      images: n,
      clips: n,
      seconds: n * CLIP_MAX_SECONDS,
      film: true,
    };
  }
  const noClip = shots.filter(
    (s) => (s.clips?.length ?? 0) === 0 && !waiting.clips.has(s.id),
  );
  return {
    split: false,
    replace: 0,
    shots: shots.length,
    atMost: false,
    images: shots.filter(
      (s) => (s.candidates?.length ?? 0) === 0 && !waiting.images.has(s.id),
    ).length,
    clips: noClip.length,
    seconds: noClip.reduce((sum, s) => sum + clipSecondsOf(s.seconds), 0),
    film: true,
  };
}

/** Candidate pictures asked for each shot (the existing per-request count). */
export const PICTURES_PER_SHOT = IMAGES_PER_REQUEST;
