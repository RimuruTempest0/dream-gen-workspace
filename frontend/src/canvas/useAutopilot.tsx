// 一键做成视频 (0.9.15): the driver the editor mounts. The rules are autopilot.ts's
// (what to do now, what is never done twice, when to stop); this carries out the
// one answer they give with the editor's own actions (the ones that need no
// confirmation of their own: the confirmation was this one) and keeps the runs.
//
// Which script is on 一键做成视频 is in-memory state of the editor, nowhere else:
// not in the canvas document, not in the undo history, not copied with a card,
// gone when the canvas is left or the program closes. Coming back, the card
// shows the ordinary next step and the button again, and nothing is started.
//
// Never twice: before anything is sent, what is about to be sent is written in
// the run (`sent`), and while an action of a script is still being sent (`busy`)
// no other answer is acted on. Effects run again and again; the answer to the
// same cards is the same, and a request under way is waited for, not repeated.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { App as AntApp } from "antd";
import { useI18n } from "../i18n";
import {
  call,
  type CanvasCard,
  type CanvasImageLine,
  type CanvasScriptCard,
  type CanvasSplit,
  type CanvasVideoLine,
  type ClipPlan,
  type ClipState,
  type FilmState,
  type ShotImagePlan,
  type ShotImageState,
} from "../api";
import { hostedLineName, type useActions } from "../ui";
import { isVideoTrialBlocked, type LicenseStatus } from "../licenseHelpers";
import { canvasErrorText, isNeedsLLM } from "./errors";
import type { History } from "./history";
import type { ModelsReady, NextStep } from "./nextStep";
import {
  autoCountsOf,
  autoShotsOf,
  autoViewOf,
  atOf,
  clipEstimate,
  decideAuto,
  newRun,
  stopped,
  withSent,
  type AutoCounts,
  type AutoRun,
  type AutoStop,
  type AutoView,
} from "./autopilot";
import {
  AutoConfirm,
  type ConfirmClips,
  type ConfirmImages,
} from "./AutopilotConfirm";
import {
  clampShotCount,
  filmCardOf,
  filmInProgress,
  fingerprint,
  isScript,
  paceOf,
  shotCountOf,
  shotsMaking,
  shotsMakingClips,
  shotsOf,
  type Doc,
} from "./script";

/** What a sending function is told: no message of its own, and a last question before the request goes out. */
export type SubmitOptions = {
  quiet?: boolean;
  guard?: () => boolean;
};

/** What the editor's split result handler may tell the driver. */
export type AutopilotApi = {
  /** The split of this script did not come (failed, the script is gone, no room for its cards). */
  splitEnded: (scriptID: string, error: string) => void;
};

export type AutopilotDeps = {
  canvasID: string;
  cards: CanvasCard[];
  models: ModelsReady;
  hasFFmpeg: boolean;
  imageStates: Map<string, ShotImageState>;
  clipStates: Map<string, ClipState>;
  filmStates: Map<string, FilmState>;
  /** The median time of one picture (ms), null without a record. */
  imageMs: number | null;
  license: LicenseStatus | undefined;
  nextOf: (script: CanvasScriptCard) => NextStep;
  actions: ReturnType<typeof useActions>;
  hist: MutableRefObject<History>;
  imageStatesRef: MutableRefObject<Map<string, ShotImageState>>;
  clipStatesRef: MutableRefObject<Map<string, ClipState>>;
  change: (doc: Doc) => void;
  flush: () => Promise<string>;
  setSplits: (
    f: (old: Map<string, CanvasSplit>) => Map<string, CanvasSplit>,
  ) => void;
  submitDraw: (
    ids: string[],
    replaces: Record<string, string>,
    opts?: SubmitOptions,
  ) => Promise<string>;
  submitClips: (
    ids: string[],
    replaces: Record<string, string>,
    token: string,
    opts?: SubmitOptions,
  ) => Promise<string>;
  filmStart: (id: string, quiet?: boolean) => Promise<string>;
  /** Goes to the 成片 card of a script (and makes one when it was deleted). */
  makeFilm: (scriptID: string) => void;
  announce: (text: string) => void;
};

const isScriptCard = (c: CanvasCard): c is CanvasScriptCard => isScript(c);

export function useAutopilot(deps: AutopilotDeps) {
  const { t } = useI18n();
  const { notification } = AntApp.useApp();
  // The latest of everything, read by the answers below (they are written once).
  const latest = useRef(deps);
  latest.current = deps;
  const tRef = useRef(t);
  tRef.current = t;
  const notice = useRef(notification);
  notice.current = notification;

  const runsRef = useRef(new Map<string, AutoRun>());
  const [runs, setRuns] = useState(runsRef.current);
  // The scripts an action of a run is being sent for: nothing else is acted on meanwhile.
  const busy = useRef(new Set<string>());
  const [tick, setTick] = useState(0);
  const asking = useRef(false);
  const views = useRef(new Map<string, AutoView | null>());

  const commit = useCallback((next: Map<string, AutoRun>) => {
    runsRef.current = next;
    setRuns(next);
  }, []);
  const update = useCallback(
    (id: string, f: (r: AutoRun) => AutoRun) => {
      const r = runsRef.current.get(id);
      if (!r) return;
      const n = f(r);
      if (n !== r) commit(new Map(runsRef.current).set(id, n));
    },
    [commit],
  );
  const drop = useCallback(
    (id: string) => {
      if (!runsRef.current.has(id)) return;
      const next = new Map(runsRef.current);
      next.delete(id);
      commit(next);
    },
    [commit],
  );
  /** Whether the run is still allowed to start something. */
  const going = useCallback((id: string) => {
    const r = runsRef.current.get(id);
    return !!r && !r.stop;
  }, []);
  const stopRun = useCallback(
    (id: string, stop: AutoStop) => update(id, (r) => stopped(r, stop)),
    [update],
  );

  // ---- carrying out the answer ----

  /** Carries out an action that is sent: nothing else is acted on until it is over. */
  const launch = useCallback(
    (id: string, at: AutoStop["at"], run: () => Promise<AutoStop | void>) => {
      busy.current.add(id);
      run()
        .then((stop) => {
          if (stop) stopRun(id, stop);
        })
        .catch((e) => {
          // A stop pressed meanwhile is the reason, not the error it caused.
          if (going(id))
            stopRun(id, {
              at,
              why: "refused",
              error: canvasErrorText(e),
            });
        })
        .finally(() => {
          busy.current.delete(id);
          setTick((n) => n + 1);
        });
    },
    [going, stopRun],
  );

  const step = useCallback(
    (id: string) => {
      const L = latest.current;
      const tt = tRef.current;
      const run = runsRef.current.get(id);
      if (!run || run.stop) return;
      const script = L.cards.find(
        (c): c is CanvasScriptCard => c.id === id && isScriptCard(c),
      );
      if (!script) {
        drop(id);
        return;
      }
      const next = L.nextOf(script);
      const shots = autoShotsOf(
        shotsOf(L.cards, id),
        L.imageStates,
        L.clipStates,
      );
      const filmCard = filmCardOf(L.cards, id);
      const lastFilm = filmCard?.films?.[filmCard.films.length - 1];
      const lastState = lastFilm ? L.filmStates.get(lastFilm) : undefined;
      const filmOver =
        lastState &&
        (lastState.state === "failed" ||
          lastState.state === "canceled" ||
          lastState.state === "gone");
      const d = decideAuto({
        run,
        print: fingerprint(script.text ?? ""),
        next,
        shots,
        film: {
          card: !!filmCard,
          making: !!filmCard && !!filmInProgress(filmCard, L.filmStates),
          failed: run.sent.film && filmOver ? (lastState?.error ?? "") : null,
        },
        models: L.models,
        hasFFmpeg: L.hasFFmpeg,
        busy: busy.current.has(id),
      });
      const at = atOf(next);
      switch (d.kind) {
        case "idle":
        case "wait":
          return;
        case "stop":
          stopRun(id, d.stop);
          return;
        case "done":
          drop(id);
          L.announce(tt("canvas.auto.say.done"));
          L.makeFilm(id);
          return;
        case "filmCard":
          // The card was deleted: this makes one (and goes to it).
          L.makeFilm(id);
          return;
        case "pick": {
          // Written like a manual pick (one undo step): the first candidate that arrived.
          update(id, (r) =>
            withSent(r, { picked: d.picks.map((p) => p.shot) }),
          );
          const doc = L.hist.current.present;
          const pick = new Map(d.picks.map((p) => [p.shot, p.asset]));
          L.change({
            ...doc,
            cards: doc.cards.map((c) =>
              c.kind === "shot" && pick.has(c.id)
                ? { ...c, chosen: pick.get(c.id) }
                : c,
            ),
          });
          return;
        }
        case "split":
          update(id, (r) => withSent(r, { split: true }));
          launch(id, "split", async () => {
            const cards = L.hist.current.present.cards;
            const text = script.text ?? "";
            if (!text.trim()) return { at, why: "text" };
            // The same two refusals as the manual split: work that waits for shots about to be replaced.
            const imgs = shotsMaking(
              cards,
              id,
              L.imageStatesRef.current,
            ).length;
            if (imgs > 0)
              return {
                at,
                why: "refused",
                error: tt("canvas.split.busyImages", { count: imgs }),
              };
            const clips = shotsMakingClips(
              cards,
              id,
              L.clipStatesRef.current,
            ).length;
            if (clips > 0)
              return {
                at,
                why: "refused",
                error: tt("canvas.split.busyClips", { count: clips }),
              };
            try {
              const job = await call<CanvasSplit>(
                "StartSplit",
                L.canvasID,
                id,
                text,
                paceOf(script),
                clampShotCount(text, shotCountOf(script)).value,
              );
              L.setSplits((old) => new Map(old).set(id, job));
            } catch (e) {
              return { at, why: "split", error: canvasErrorText(e) };
            }
          });
          return;
        case "draw":
          update(id, (r) => withSent(r, { images: d.shots }));
          launch(id, "images", async () => {
            const err = await L.submitDraw(
              d.shots,
              {},
              { quiet: true, guard: () => going(id) },
            );
            if (err) return { at: "images", why: "refused", error: err };
          });
          return;
        case "clips":
          launch(id, "clips", async () => {
            const end = await L.flush();
            if (end !== "saved")
              return {
                at: "clips",
                why: "refused",
                error: tt("canvas.clips.notSaved"),
              };
            let plan: ClipPlan;
            try {
              plan = await call<ClipPlan>("PlanClips", L.canvasID, d.shots);
            } catch (e) {
              return isNeedsLLM(e)
                ? { at: "clips", why: "model", model: "llm" }
                : {
                    at: "clips",
                    why: "refused",
                    error: canvasErrorText(e),
                  };
            }
            if (!plan.line.ready)
              return { at: "clips", why: "model", model: "video" };
            if (!plan.clips)
              return {
                at: "clips",
                why: "refused",
                error: tt("canvas.clips.nothing"),
              };
            const lic = L.license;
            if (isVideoTrialBlocked(lic, plan.clips))
              return {
                at: "clips",
                why: "refused",
                error:
                  lic?.videoTrialLimit === 0
                    ? tt("canvas.clips.trialDisabled")
                    : tt("canvas.clips.trialNotEnough", {
                        clips: plan.clips,
                        left: lic?.videoTrialRemaining ?? 0,
                      }),
              };
            // Stopped (or the narration changed) while the plan was made: nothing is sent.
            if (!going(id)) return;
            const now = latest.current.cards.find(
              (c): c is CanvasScriptCard => c.id === id && isScriptCard(c),
            );
            if (fingerprint(now?.text ?? "") !== run.print)
              return { at: "clips", why: "text" };
            const send = plan.items.map((i) => i.cardID);
            update(id, (r) => withSent(r, { clips: send }));
            const err = await L.submitClips(send, {}, plan.token, {
              quiet: true,
              guard: () => going(id),
            });
            if (err) return { at: "clips", why: "refused", error: err };
          });
          return;
        case "film":
          if (!filmCard) return;
          update(id, (r) => withSent(r, { film: true }));
          launch(id, "film", async () => {
            if (!going(id)) return;
            const err = await L.filmStart(filmCard.id, true);
            if (err) return { at: "film", why: "film", error: err };
          });
          return;
      }
    },
    [drop, going, launch, stopRun, update],
  );

  // Every change of the cards (or of what the program says of them) asks again.
  useEffect(() => {
    for (const id of [...runsRef.current.keys()]) step(id);
  }, [
    step,
    runs,
    tick,
    deps.cards,
    deps.imageStates,
    deps.clipStates,
    deps.filmStates,
    deps.models,
    deps.hasFFmpeg,
  ]);

  // ---- the confirmation ----

  /** Starts a new run (the customer confirmed): nothing of an earlier run is carried over. */
  const begin = useCallback(
    (scriptID: string, counts: AutoCounts, print: string) => {
      const L = latest.current;
      const now = L.cards.find(
        (c): c is CanvasScriptCard => c.id === scriptID && isScriptCard(c),
      );
      if (!now || fingerprint(now.text ?? "") !== print) {
        // The narration changed while the question was open: what was said no longer fits.
        notice.current.warning({
          message: tRef.current("canvas.auto.changed"),
        });
        return;
      }
      const old = runsRef.current.get(scriptID);
      if (old && !old.stop) return;
      commit(
        new Map(runsRef.current).set(scriptID, newRun(counts.shots, print)),
      );
      L.announce(tRef.current("canvas.auto.say.started"));
    },
    [commit],
  );

  /** The question: what will happen and what may be billed, with the numbers. One yes starts a run. */
  const ask = useCallback(
    async (scriptID: string) => {
      const L = latest.current;
      const tt = tRef.current;
      const script = L.cards.find(
        (c): c is CanvasScriptCard => c.id === scriptID && isScriptCard(c),
      );
      if (!script || asking.current) return;
      const earlier = runsRef.current.get(scriptID);
      if (earlier && !earlier.stop) return;
      asking.current = true;
      try {
        const next = L.nextOf(script);
        const shots = shotsOf(L.cards, scriptID);
        const seen = autoShotsOf(shots, L.imageStates, L.clipStates);
        const waiting = {
          images: new Set(seen.filter((s) => s.imagesWaiting).map((s) => s.id)),
          clips: new Set(seen.filter((s) => s.clipsWaiting).map((s) => s.id)),
        };
        const counts = autoCountsOf(script, next, shots, waiting);
        if (counts.shots === 0) return;
        const print = fingerprint(script.text ?? "");
        // The program reads the saved canvas for the lines and the plans.
        if ((await L.flush()) !== "saved") {
          notice.current.error({ message: tt("canvas.images.notSaved") });
          return;
        }
        let images: ConfirmImages | null = null;
        let clips: ConfirmClips | null = null;
        if (counts.images > 0) {
          if (counts.split) {
            const line = await call<CanvasImageLine>(
              "ResolveCanvasImageLine",
              L.canvasID,
            );
            images = { name: line.connectionName, ready: line.ready, cut: 0 };
          } else {
            const plan = await call<ShotImagePlan>(
              "PlanShotImages",
              L.canvasID,
              shots
                .filter(
                  (s) =>
                    (s.candidates?.length ?? 0) === 0 &&
                    !waiting.images.has(s.id),
                )
                .map((s) => s.id),
            );
            images = {
              name: plan.line.connectionName,
              ready: plan.line.ready,
              cut: plan.cut,
            };
          }
          if (!images.ready) {
            notice.current.warning({ message: tt("canvas.images.noService") });
            return;
          }
        }
        if (counts.clips > 0) {
          let line: CanvasVideoLine;
          let seconds = counts.seconds;
          let resends: number | null = null;
          if (counts.split) {
            line = await call<CanvasVideoLine>(
              "ResolveCanvasVideoLine",
              L.canvasID,
            );
          } else {
            try {
              const plan = await call<ClipPlan>(
                "PlanClips",
                L.canvasID,
                shots
                  .filter(
                    (s) =>
                      (s.clips?.length ?? 0) === 0 && !waiting.clips.has(s.id),
                  )
                  .map((s) => s.id),
              );
              line = plan.line;
              resends = plan.resends;
              // Shots that have no picture yet are left out of the plan's own total; the run makes them too.
              seconds =
                plan.seconds + plan.skipped.reduce((n, s) => n + s.seconds, 0);
            } catch (e) {
              notice.current.warning({ message: canvasErrorText(e) });
              return;
            }
          }
          if (line.hosted && !line.ready) {
            notice.current.info({ message: tt("canvas.clips.hostedNoVideo") });
            return;
          }
          if (!line.ready) {
            notice.current.warning({ message: tt("canvas.clips.noService") });
            return;
          }
          clips = {
            name: line.hosted
              ? hostedLineName({
                  name: line.connectionName,
                  managed: "video-1",
                })
              : line.connectionName,
            model: line.model,
            resolution: line.resolution,
            hosted: line.hosted,
            seconds,
            estimate: line.hosted ? null : clipEstimate(seconds, line),
            priced: line.priced,
            resends,
          };
        }
        const blocked =
          counts.clips > 0 && isVideoTrialBlocked(L.license, counts.clips);
        L.actions.confirm(
          tt("canvas.auto.confirm.title"),
          <AutoConfirm
            counts={counts}
            resume={earlier?.stop ?? null}
            images={images}
            clips={clips}
            imageMs={L.imageMs}
            license={L.license}
          />,
          async () => begin(scriptID, counts, print),
          false,
          tt("canvas.auto.confirm.ok"),
          undefined,
          blocked,
        );
      } catch (e) {
        notice.current.error({
          message: tt("ui.action.failed"),
          description: canvasErrorText(e),
        });
      } finally {
        asking.current = false;
      }
    },
    [begin],
  );

  /** 停下: nothing more is started; what is sent is left alone. */
  const stop = useCallback(
    (scriptID: string) => {
      const L = latest.current;
      const script = L.cards.find(
        (c): c is CanvasScriptCard => c.id === scriptID && isScriptCard(c),
      );
      if (!script) return;
      stopRun(scriptID, { at: atOf(L.nextOf(script)), why: "user" });
    },
    [stopRun],
  );

  const api = useRef<AutopilotApi>({
    splitEnded: (scriptID, error) =>
      stopRun(scriptID, {
        at: "split",
        why: "split",
        ...(error ? { error } : {}),
      }),
  });

  /** What the card shows for this script (the same object while it says the same). */
  const viewOf = (
    script: CanvasScriptCard,
    next: NextStep,
  ): AutoView | null => {
    const v = autoViewOf(next, deps.models, runs.get(script.id));
    const old = views.current.get(script.id);
    if (old !== undefined && JSON.stringify(old) === JSON.stringify(v))
      return old;
    views.current.set(script.id, v);
    return v;
  };

  return { viewOf, ask, stop, api: api.current };
}
