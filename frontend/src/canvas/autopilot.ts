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
  CanvasImageLine,
  CanvasScriptCard,
  CanvasShotCard,
  CanvasVideoLine,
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

/**
 * The estimate of the clips a plan makes, in yuan (null: hosted, or the line has
 * no price): the program's own figure for the clips it plans, and for the shots
 * it left out of the plan because they have no picture yet (the run makes those
 * too) the same rule on their seconds.
 */
export function planEstimate(plan: {
  estimateYuan: number;
  priced: boolean;
  line: { hosted: boolean; perSecond: number; priced: boolean };
  skipped: { seconds: number }[];
}): number | null {
  if (plan.line.hosted || !plan.priced) return null;
  const left = plan.skipped.reduce((n, s) => n + s.seconds, 0);
  return left > 0
    ? roundYuan(plan.estimateYuan + (clipEstimate(left, plan.line) ?? 0))
    : plan.estimateYuan;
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
    | "unknown" // a clip's result is unknown (`shots`: settled, no longer asked about, with `resends` = the fewest automatic resends any of them had; `checkingShots`: still being asked about)
    | "lost" // a request that was sent is nowhere (refused, never queued, or taken off the shot since) (`shots`)
    | "download" // a clip was made, but its download failed twice: asking again is free, by hand (`shots`, `error`)
    | "paused" // the pictures still to come are held back by the program (`shots`, `error` is its reason)
    | "changed" // the shots, their seconds or the video model are not what was confirmed
    | "more" // the split gave more shots than was confirmed (`count`, `ceiling`)
    | "refused" // the program refused a request: licence, quota, not saved ... (`error`)
    | "split" // the split did not come (`error`)
    | "film" // the film failed (`error`)
    | "ffmpeg" // nothing to join the film with on this computer
    | "stuck"; // the pick of the first candidate was undone (`shots`)
  shots?: number[];
  error?: string;
  model?: ModelKind;
  count?: number;
  ceiling?: number;
  /** "unknown": the shots whose clip is still being asked about by the program (it may be billed, and may still come). */
  checkingShots?: number[];
  /** "unknown": the fewest automatic resends any of the settled shots had (0: the sentence for no resend). */
  resends?: number;
};

/** What a run has sent so far (ids of shots; never sent again by the same run). */
export type AutoSent = {
  split: boolean;
  images: string[];
  picked: string[];
  clips: string[];
  /** Shots whose finished clip was asked for again (the free download), once each. */
  redownloads: string[];
  film: boolean;
};

/** The video line a confirmation was given for (the numbers that decide what a clip costs). */
export type AutoVideoLine = {
  connectionID: string;
  model: string;
  resolution: string;
  perSecond: number;
  priced: boolean;
  hosted: boolean;
};

/** The image line a confirmation was given for. */
export type AutoImageLine = {
  connectionID: string;
  model: string;
  size: string;
};

export const videoLineOf = (l: CanvasVideoLine): AutoVideoLine => ({
  connectionID: l.connectionID,
  model: l.model,
  resolution: l.resolution,
  perSecond: l.perSecond,
  priced: l.priced,
  hosted: l.hosted,
});

export const imageLineOf = (l: CanvasImageLine): AutoImageLine => ({
  connectionID: l.connectionID,
  model: l.model,
  size: l.size,
});

/**
 * What the confirmation covered: the most the run may ever send. Anything
 * beyond it (other shots, more seconds, another video line) is not asked for;
 * the run stops and the customer is asked again. `null` and `Infinity` mean
 * "not fixed" (before the split the shots are not known; a run made without a
 * budget, as the tests do, is not held to one).
 */
export type AutoBudget = {
  /** The shots the run works on (ids): its own split's once it is seen, the shots there were at confirm after a split. */
  shots: string[] | null;
  /** The shots pictures may be asked for / clips may be made for; null: every shot of `shots`. */
  images: string[] | null;
  clips: string[] | null;
  /** The most clips and seconds of clips (before the split: the ceiling × 15). */
  clipCount: number;
  seconds: number;
  imageLine: AutoImageLine | null;
  videoLine: AutoVideoLine | null;
};

export const openBudget = (): AutoBudget => ({
  shots: null,
  images: null,
  clips: null,
  clipCount: Infinity,
  seconds: Infinity,
  imageLine: null,
  videoLine: null,
});

/**
 * A script's run of 一键做成视频. `ceiling` is the most shots the confirmation
 * allowed (the real number when the shots were there), `print` the narration it
 * was confirmed for (fingerprint), `budget` what else was confirmed, `token`
 * which run this is (an action that was started by an earlier run of the same
 * script is not this one's), `stop` why it stopped (null while it runs).
 */
export type AutoRun = {
  ceiling: number;
  print: string;
  budget: AutoBudget;
  token: string;
  sent: AutoSent;
  stop: AutoStop | null;
};

export const newRun = (
  ceiling: number,
  print: string,
  more: { budget?: AutoBudget; token?: string } = {},
): AutoRun => ({
  ceiling,
  print,
  budget: more.budget ?? openBudget(),
  token: more.token ?? "",
  sent: {
    split: false,
    images: [],
    picked: [],
    clips: [],
    redownloads: [],
    film: false,
  },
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
      redownloads: merge(run.sent.redownloads, add.redownloads),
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
  /** A request for pictures is being made (not one the program holds back: that is `imagesPaused`). */
  imagesWaiting: boolean;
  /** Every request for pictures that is still open is held back by the program: its reason ("" is not paused). */
  imagesPaused: string;
  /** The latest request for pictures failed, and nothing has come of the shot since. */
  imagesFailed: boolean;
  /** A request for clips is alive (being made, or an attempt still asked about). */
  clipsWaiting: boolean;
  /** The latest request of its clips failed / its result is unknown, and nothing has come of the shot since. */
  clipsFailed: boolean;
  /** The result of its clips is unknown (the latest request, or any that is still asked about). */
  clipsUnknown: boolean;
  /** Some attempt is still being asked about (free; it may be billed, and may still bring the clip): never sent again meanwhile. */
  clipsChecking: boolean;
  /** The clip was made and only its download failed: asking again is free, and it is the only thing ever done for the shot. */
  clipsDownloadFailed: boolean;
  /** How many times its latest clip request was sent again by the program itself. */
  clipResends: number;
  /** The request whose download is asked for again. */
  clipDownload?: string;
  /** The request a retry takes the place of (the latest one, when it failed / its result is unknown): sent as `replaces`, as the manual 重试 does. */
  imageRetry?: string;
  clipRetry?: string;
  /** The program's words for the failure of its latest pictures / clips. */
  error?: string;
};

/**
 * What one request of a clip stands at, as the program says it: being made (or done
 * and not yet put on the shot, or not yet known to the program), only its download
 * failed (free to ask again), still asked about after a result that is unknown or a
 * failure (it may be billed and may still come: never sent again), failed, unknown.
 */
type ClipKind = "waiting" | "download" | "checking" | "failed" | "unknown";

function clipKindOf(clips: Map<string, ClipState>, id: string): ClipKind {
  const st = clips.get(id);
  if (!st) return "waiting";
  if (st.state === "failed" && st.stage === "downloadFailed") return "download";
  if ((st.state === "failed" || st.state === "unknown") && st.watching)
    return "checking";
  if (st.state === "failed") return "failed";
  if (st.state === "unknown") return "unknown";
  return "waiting";
}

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
      const kinds = (s.clipRequests ?? []).map((r) => clipKindOf(clips, r));
      const lastKind = kinds[kinds.length - 1];
      const clipsChecking = !hasClip && kinds.includes("checking");
      const clipsFailed = !hasClip && !clipsChecking && lastKind === "failed";
      const clipsUnknown =
        !hasClip &&
        (clipsChecking || lastKind === "unknown" || lastKind === "checking");
      const clipsDownloadFailed =
        !hasClip && !clipsChecking && lastKind === "download";
      const imagesFailed = latestRequestFailed(
        s.requests,
        (s.candidates?.length ?? 0) > 0,
        (r) => images.get(r)?.state === "failed",
      );
      const error =
        (clipsFailed || clipsUnknown || clipsDownloadFailed
          ? lastClip && clips.get(lastClip)?.error
          : lastImage && images.get(lastImage)?.error) || undefined;
      // Open requests: one the program holds back (it says "waiting" and why) is not
      // being made, and when nothing else is, the run must not wait for it.
      const open = (s.requests ?? []).filter(
        (r) => stillMaking(images, r) || images.get(r)?.state !== "failed",
      );
      const held = open
        .map((r) => images.get(r))
        .filter((st) => st?.state === "waiting" && !!st.paused);
      const imagesWaiting = open.length > held.length;
      return {
        id: s.id,
        order: s.order,
        candidates: s.candidates ?? [],
        needsPick: needsPick(s),
        hasClip,
        // Only a request that says it failed is a failure. One that is done and not
        // yet put on the shot (the page does that a moment later), or that the
        // program has not heard of yet (it is being sent), is still waited for.
        imagesFailed,
        imagesWaiting,
        imagesPaused:
          !imagesWaiting && held.length ? (held[0]?.paused ?? "") : "",
        // Being made. A request whose result is unknown and still asked about is not
        // "being made" (it can take a day): it is `clipsChecking`, and the run stops for it.
        clipsWaiting: !hasClip && kinds.includes("waiting"),
        clipsFailed,
        clipsUnknown,
        clipsChecking,
        clipsDownloadFailed,
        clipResends: (lastClip && clips.get(lastClip)?.resends) || 0,
        ...(clipsDownloadFailed && lastClip ? { clipDownload: lastClip } : {}),
        ...(imagesFailed && lastImage ? { imageRetry: lastImage } : {}),
        ...((clipsFailed || (clipsUnknown && !clipsChecking)) && lastClip
          ? { clipRetry: lastClip }
          : {}),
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

/**
 * The words of a film that did not come (its latest state failed, was canceled
 * or is gone; "" when it gave none), null when it did not fail (or is not known).
 */
export function filmFailureOf(
  last: { state: string; error?: string } | undefined,
): string | null {
  if (!last) return null;
  return last.state === "failed" ||
    last.state === "canceled" ||
    last.state === "gone"
    ? (last.error ?? "")
    : null;
}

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

/**
 * Whether an action started by the run of `token` may still send a request: the
 * script still has that very run (not another one, not stopped), the canvas is
 * still open, and the narration is the one that was confirmed (`narration` is
 * its fingerprint now, null when the script is gone).
 */
export function mayStillSend(
  run: AutoRun | undefined,
  token: string,
  narration: string | null,
  open: boolean,
): boolean {
  return (
    open &&
    !!run &&
    !run.stop &&
    run.token === token &&
    narration !== null &&
    narration === run.print
  );
}

const sameIds = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/**
 * The run once it has seen the split it asked for done: the shots that came out
 * (never more than were confirmed) are the shots it works on from then on. The
 * same run comes back otherwise.
 */
export function learnShots(run: AutoRun, i: AutoInput): AutoRun {
  if (run.stop || run.budget.shots || !run.sent.split) return run;
  if (!i.next.steps.find((s) => s.key === "shots")?.done) return run;
  if (i.next.main.kind === "busy" && i.next.main.what === "split") return run;
  if (!i.shots.length || i.shots.length > run.ceiling) return run;
  return {
    ...run,
    budget: { ...run.budget, shots: i.shots.map((s) => s.id) },
  };
}

// ---- the one thing to do now ----------------------------------------------------------

/** The one thing to do now. The editor only carries it out. */
export type AutoDecision =
  /** Not running (stopped or never started): nothing. */
  | { kind: "idle" }
  /** Something is under way, or the answer is not in yet: nothing now. */
  | { kind: "wait" }
  | { kind: "split" }
  /** Ask for pictures for these shots (ids); `replaces` is the failed request a retry takes the place of, by shot. */
  | { kind: "draw"; shots: string[]; replaces: Record<string, string> }
  /** Write the first candidate as the pick of each of these shots. */
  | { kind: "pick"; picks: { shot: string; asset: string }[] }
  /** Ask for clips for these shots (ids). */
  | { kind: "clips"; shots: string[]; replaces: Record<string, string> }
  /** Ask for the download of these finished clips again (free: never a new clip), by shot id and request id. */
  | { kind: "redownload"; requests: { shot: string; request: string }[] }
  /** The script has no 成片 card (it was deleted): make one. */
  | { kind: "filmCard" }
  | { kind: "film" }
  | { kind: "stop"; stop: AutoStop }
  /** Everything is made. */
  | { kind: "done" };

/**
 * What to do now. Every call looks at the cards as they are now and answers one
 * thing; it never answers with something that a request already sent covers,
 * and never with something the confirmation did not cover.
 */
export function decideAuto(i: AutoInput): AutoDecision {
  const { run, next } = i;
  if (run.stop) return { kind: "idle" };
  const at = atOf(next);
  const stop = (why: AutoStop["why"], more: Partial<AutoStop> = {}) =>
    ({ kind: "stop", stop: { at, why, ...more } }) as const;
  const orders = (list: AutoShot[]) => list.map((s) => s.order);

  // The narration the confirmation was for: anything else is a stale answer. This is
  // asked before anything else, also while an action of the run is being sent (the
  // action asks again just before the request goes out and takes it back).
  if (i.print !== run.print) return stop("text");
  if (i.busy) return { kind: "wait" };
  if (next.current === null) return { kind: "done" };
  if (next.current === "script") return stop("gone");

  // 拆成镜头
  if (next.main.kind === "busy" && next.main.what === "split")
    return { kind: "wait" };
  const split = !!next.steps.find((s) => s.key === "shots")?.done;
  if (!split) {
    // The shots were there (or this run split them) and are not any more: undone, never cut again by itself.
    if (run.budget.shots) return stop("gone");
    if (!i.models.llm) return stop("model", { model: "llm" });
    // Sent: the editor says so when the job fails (stopSplit); until then it is awaited.
    return run.sent.split ? { kind: "wait" } : { kind: "split" };
  }
  // The shots are the ones confirmed: other shots (cut again, deleted, added) were never agreed to.
  if (run.budget.shots) {
    if (
      !sameIds(
        run.budget.shots,
        i.shots.map((s) => s.id),
      )
    )
      return stop("changed");
  } else if (i.shots.length > run.ceiling) {
    // More shots than the confirmation said: ask again before anything is drawn.
    return stop("more", { count: i.shots.length, ceiling: run.ceiling });
  }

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
  // What the program holds back (no quota, a refused key, the line is down) ends by itself or by the
  // customer: the run does not wait for it, and leaves it alone.
  const held = i.shots.filter((s) => s.imagesPaused);
  if (held.length)
    return stop("paused", {
      shots: orders(held),
      error: held[0].imagesPaused,
    });
  const noImage = i.shots.filter((s) => s.candidates.length === 0);
  if (noImage.length) {
    const lost = noImage.filter((s) => run.sent.images.includes(s.id));
    if (lost.length) {
      const why = lost.find((s) => s.error);
      return stop(why ? "failed" : "lost", {
        shots: orders(lost),
        ...(why ? { error: why.error } : {}),
      });
    }
    // Shots without pictures that the confirmation did not count (their pictures were taken away since).
    const allowed = run.budget.images ?? run.budget.shots;
    if (allowed && noImage.some((s) => !allowed.includes(s.id)))
      return stop("changed");
    if (!i.models.image) return stop("model", { model: "image" });
    return {
      kind: "draw",
      shots: noImage.map((s) => s.id),
      replaces: retriesOf(noImage, "imageRetry"),
    };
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

  // 生成片段. A clip of this run that failed, and any clip whose result is unknown
  // (also when it is still being asked about: that can take a day, and it may be
  // billed already), stops everything at once; the others are left alone.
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
  const clipUnknownNow = i.shots.filter(
    (s) =>
      s.clipsUnknown &&
      !s.hasClip &&
      (s.clipsChecking || run.sent.clips.includes(s.id)),
  );
  if (clipUnknownNow.length) {
    const why = clipUnknownNow.find((s) => s.error);
    const checking = clipUnknownNow.filter((s) => s.clipsChecking);
    const settled = clipUnknownNow.filter((s) => !s.clipsChecking);
    return stop("unknown", {
      shots: orders(settled),
      ...(checking.length ? { checkingShots: orders(checking) } : {}),
      ...(settled.length
        ? { resends: Math.min(...settled.map((s) => s.clipResends)) }
        : {}),
      ...(why ? { error: why.error } : {}),
    });
  }
  // A clip that was made and only its download failed: the clip is paid for, asking
  // again is free. Once each; when that fails again too, it is the customer's (and
  // never a new clip: that would be paid for twice and lose the one that was made).
  const download = i.shots.filter((s) => s.clipsDownloadFailed && !s.hasClip);
  if (download.length) {
    const again = download.filter((s) => run.sent.redownloads.includes(s.id));
    if (again.length) {
      const why = again.find((s) => s.error);
      return stop("download", {
        shots: orders(again),
        ...(why ? { error: why.error } : {}),
      });
    }
    return {
      kind: "redownload",
      requests: download.flatMap((s) =>
        s.clipDownload ? [{ shot: s.id, request: s.clipDownload }] : [],
      ),
    };
  }
  if (i.shots.some((s) => s.clipsWaiting)) return { kind: "wait" };
  const noClip = i.shots.filter((s) => !s.hasClip);
  if (noClip.length) {
    // Sent by this run, not being made, no failure said: the request is nowhere.
    const lost = noClip.filter((s) => run.sent.clips.includes(s.id));
    if (lost.length) return stop("lost", { shots: orders(lost) });
    const allowed = run.budget.clips ?? run.budget.shots;
    if (allowed && noClip.some((s) => !allowed.includes(s.id)))
      return stop("changed");
    if (!i.models.llm) return stop("model", { model: "llm" });
    if (!i.models.video) return stop("model", { model: "video" });
    return {
      kind: "clips",
      shots: noClip.map((s) => s.id),
      replaces: retriesOf(noClip, "clipRetry"),
    };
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

/** The requests a retry takes the place of, by shot (only shots whose latest request failed / has no known result). */
function retriesOf(
  shots: AutoShot[],
  key: "imageRetry" | "clipRetry",
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of shots) {
    const id = s[key];
    if (id) out[s.id] = id;
  }
  return out;
}

// ---- what a confirmation covers, and when what is about to be sent is more ----------------

/** Why what is about to be sent is not what was confirmed (null: it is). */
export type BudgetBreach = "shots" | "clips" | "seconds" | "line" | null;

/**
 * The clips plan against the confirmation: more clips or seconds than were
 * confirmed, clips for shots that were not counted, or another video line
 * (another connection, model, resolution or price) is a breach. Run just before
 * the clips are sent, with the plan the program has just made.
 */
export function clipsBreach(
  budget: AutoBudget,
  plan: {
    clips: number;
    seconds: number;
    line: CanvasVideoLine;
    items: { cardID: string }[];
  },
): BudgetBreach {
  const allowed = budget.clips ?? budget.shots;
  if (allowed && plan.items.some((i) => !allowed.includes(i.cardID)))
    return "shots";
  if (plan.clips > budget.clipCount) return "clips";
  if (plan.seconds > budget.seconds) return "seconds";
  const was = budget.videoLine;
  if (was) {
    const now = videoLineOf(plan.line);
    if (
      (Object.keys(was) as (keyof AutoVideoLine)[]).some(
        (k) => was[k] !== now[k],
      )
    )
      return "line";
  }
  return null;
}

/** The pictures plan against the confirmation: shots that were not counted, or another image line. */
export function imagesBreach(
  budget: AutoBudget,
  plan: { line: CanvasImageLine },
  shots: string[],
): BudgetBreach {
  const allowed = budget.images ?? budget.shots;
  if (allowed && shots.some((id) => !allowed.includes(id))) return "shots";
  const was = budget.imageLine;
  if (was) {
    const now = imageLineOf(plan.line);
    if (
      (Object.keys(was) as (keyof AutoImageLine)[]).some(
        (k) => was[k] !== now[k],
      )
    )
      return "line";
  }
  return null;
}

/**
 * What a new run starts with, from the shots as they are when it is confirmed:
 * whatever is being made or held back already is somebody else's request (the
 * customer's own, or an earlier run's), and counts as sent, so that when it
 * fails the run stops and never sends it again by itself.
 */
export function inFlightSent(
  shots: AutoShot[],
): Pick<AutoSent, "images" | "clips"> {
  return {
    images: shots
      .filter((s) => s.imagesWaiting || s.imagesPaused)
      .map((s) => s.id),
    // A clip that is still asked about is somebody's request that may be billed: not this run's to send again.
    clips: shots
      .filter((s) => s.clipsWaiting || s.clipsChecking)
      .map((s) => s.id),
  };
}

/** What else is under way for a script, apart from its shots' pictures and clips. */
export type AutoAlso = { split?: boolean; film?: boolean };

/**
 * What the step a stop is at still has under way (pictures, held back too; clips,
 * also those still asked about; the split; the film): 继续 waits until it is over,
 * or it would be sent a second time.
 */
export function inFlightAt(
  shots: AutoShot[],
  at: AutoAt,
  also: AutoAlso = {},
): number {
  if (at === "split") return also.split ? 1 : 0;
  if (at === "film") return also.film ? 1 : 0;
  if (at === "images")
    return shots.filter((s) => s.imagesWaiting || s.imagesPaused).length;
  return shots.filter((s) => s.clipsWaiting || s.clipsChecking).length;
}

/** How many of the clips still under way are being asked about (a result that is unknown), not made. */
export const checkingAt = (shots: AutoShot[]) =>
  shots.filter((s) => s.clipsChecking).length;

/**
 * 继续 is not given while the step the run stopped at still has requests under
 * way: the confirmation would count them again, and they would be sent twice.
 */
export function resumeBlocked(
  run: AutoRun | undefined,
  shots: AutoShot[],
  also: AutoAlso = {},
): boolean {
  return !!run?.stop && inFlightAt(shots, run.stop.at, also) > 0;
}

/** A run of this script that goes on (not stopped): the ways to cut its shots again are shut meanwhile. */
export const autoGoing = (run: AutoRun | undefined) => !!run && !run.stop;

/** The run, stopped by an action of the run of `token`; the same run comes back for the action of any other (its answer is not heard). */
export function stoppedBy(
  run: AutoRun | undefined,
  token: string,
  stop: AutoStop,
): AutoRun | undefined {
  if (!run || run.token !== token) return run;
  return stopped(run, stop);
}

/**
 * A new run's start: nothing is carried over from an earlier run but what is being
 * made at this moment (the customer's own work, or an earlier run's): that counts
 * as sent, and when it fails the run stops and never sends it again by itself.
 */
export function beginRun(
  ceiling: number,
  print: string,
  budget: AutoBudget,
  token: string,
  shots: AutoShot[],
): AutoRun {
  return withSent(
    newRun(ceiling, print, { budget, token }),
    inFlightSent(shots),
  );
}

/** What an action that sends for a run answers when its question just before the request is no: nothing was sent, and nothing is said. */
export const SEND_HALTED = "\u0000halted";

/**
 * The shots whose pictures / clips the confirmation does not count, because
 * somebody's request for them is under way, held back or still asked about, or
 * (clips) the clip was made and only its download is to be asked for again.
 */
export function waitingIds(shots: AutoShot[]): {
  images: Set<string>;
  clips: Set<string>;
} {
  return {
    images: new Set(
      shots.filter((s) => s.imagesWaiting || s.imagesPaused).map((s) => s.id),
    ),
    clips: new Set(
      shots
        .filter(
          (s) => s.clipsWaiting || s.clipsChecking || s.clipsDownloadFailed,
        )
        .map((s) => s.id),
    ),
  };
}

/** What an earlier request that did not come left behind, for a confirmation to name (shot numbers). */
export type AutoRetries = {
  /** Pictures whose latest request failed. */
  images: number[];
  /** Clips whose latest request failed. */
  clips: number[];
  /** Clips whose latest request ended 结果未知: it may have been billed already. */
  unknown: number[];
  /** Clips that were made and whose download failed: asked for again, free, and never made again. */
  download: number[];
};

export function retriesNamed(shots: AutoShot[]): AutoRetries {
  const num = (list: AutoShot[]) => list.map((s) => s.order);
  return {
    images: num(shots.filter((s) => s.imagesFailed && !s.imagesWaiting)),
    // (A clip that was made and only its download failed is never one of these: it is not sent again.)
    clips: num(
      shots.filter((s) => s.clipsFailed && !s.hasClip && !s.clipsWaiting),
    ),
    unknown: num(
      shots.filter(
        (s) =>
          s.clipsUnknown && !s.clipsChecking && !s.hasClip && !s.clipsWaiting,
      ),
    ),
    download: num(shots.filter((s) => s.clipsDownloadFailed && !s.hasClip)),
  };
}

// ---- what the card shows ----------------------------------------------------------------

/** What the card shows of this script's run (null: nothing, the card is as before). */
export type AutoView =
  /**
   * The button 一键做成视频, or the way to the model it needs first.
   * `needsComponent`: it was pressed with no 成片组件 to join the film with, so
   * nothing was asked (the number counts the presses).
   */
  | { state: "offer"; missing: ModelKind | null; needsComponent?: number }
  /** It runs: the step and the numbers the step already shows. */
  | { state: "running"; at: AutoAt; counts: RunCounts }
  /**
   * It stopped: where and why, and 继续 (or the way to the model it needs first).
   * `inFlight` shots of the step it stopped at are still being made (or held back):
   * 继续 waits until they are over, or it would send them a second time.
   */
  | {
      state: "stopped";
      stop: AutoStop;
      missing: ModelKind | null;
      inFlight: number;
      /** Of those, the clips whose result is unknown and still asked about (they can take a day). */
      checking: number;
      /** As above, for 继续. */
      needsComponent?: number;
    };

const ORDER: AutoAt[] = ["split", "images", "clips", "film"];

/**
 * A stop whose step is over (the customer did that step by hand since, or the whole
 * way is done) says nothing any more: the button is offered as if it never stopped.
 */
export function staleStop(run: AutoRun, next: NextStep): boolean {
  if (!run.stop) return false;
  if (next.current === null) return true;
  return ORDER.indexOf(atOf(next)) > ORDER.indexOf(run.stop.at);
}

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
 * Whether 一键做成视频 is offered on a card at this step: from 拆成镜头 up to
 * 生成片段, while nothing is under way (the work of the manual way finishes first;
 * the button is back then). Where only 拼成片 is left, that step's own button is
 * the whole way and the main one.
 */
export function offeredAt(next: NextStep): boolean {
  if (
    next.current === null ||
    next.current === "script" ||
    next.current === "film"
  )
    return false;
  if (next.main.kind === "busy" || next.running) return false;
  return true;
}

export function autoViewOf(
  next: NextStep,
  models: ModelsReady,
  run: AutoRun | undefined,
  inFlight = 0,
  checking = 0,
): AutoView | null {
  if (next.current === null || next.current === "script") return null;
  if (run && staleStop(run, next)) run = undefined;
  if (run?.stop)
    return {
      state: "stopped",
      stop: run.stop,
      missing: missingModel(next, models),
      inFlight,
      checking,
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
  /** Which shots these are (ids); `shots` is null before the split: nobody knows them yet. */
  ids: { shots: string[] | null; images: string[]; clips: string[] };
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
      ids: { shots: null, images: [], clips: [] },
    };
  }
  const noClip = shots.filter(
    (s) => (s.clips?.length ?? 0) === 0 && !waiting.clips.has(s.id),
  );
  const noImage = shots.filter(
    (s) => (s.candidates?.length ?? 0) === 0 && !waiting.images.has(s.id),
  );
  return {
    split: false,
    replace: 0,
    shots: shots.length,
    atMost: false,
    images: noImage.length,
    clips: noClip.length,
    seconds: noClip.reduce((sum, s) => sum + clipSecondsOf(s.seconds), 0),
    film: true,
    ids: {
      shots: shots.map((s) => s.id),
      images: noImage.map((s) => s.id),
      clips: noClip.map((s) => s.id),
    },
  };
}

/**
 * What the confirmation covered, from its numbers: the shots (once they are
 * known), the pictures and clips it counted, the seconds, and the lines it named.
 */
export function budgetOf(
  counts: AutoCounts,
  imageLine: AutoImageLine | null,
  videoLine: AutoVideoLine | null,
  seconds: number,
): AutoBudget {
  return {
    shots: counts.ids.shots,
    images: counts.split ? null : counts.ids.images,
    clips: counts.split ? null : counts.ids.clips,
    clipCount: counts.clips,
    seconds,
    imageLine,
    videoLine,
  };
}

/** Candidate pictures asked for each shot (the existing per-request count). */
export const PICTURES_PER_SHOT = IMAGES_PER_REQUEST;
