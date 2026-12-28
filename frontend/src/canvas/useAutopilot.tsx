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
//
// Every run has a token, and every action it starts carries it: an action that
// outlives its run (停下 and 继续 pressed while it was waiting for a save, the
// canvas left) finds another token or none, sends nothing, and its answer is not
// heard. Just before a request goes out the action asks once more (`alive`):
// same run, not stopped, the canvas still open, the narration still the one that
// was confirmed. What was confirmed (`run.budget`) is compared with the program's
// plan before pictures or clips are sent.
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
import { needsPick, type ModelsReady, type NextStep } from "./nextStep";
import {
  autoCountsOf,
  autoShotsOf,
  autoViewOf,
  atOf,
  autoGoing,
  beginRun,
  budgetOf,
  checkingAt,
  clipEstimate,
  clipsBreach,
  decideAuto,
  filmFailureOf,
  imageLineOf,
  imagesBreach,
  inFlightAt,
  learnShots,
  mayStillSend,
  planEstimate,
  resumeBlocked,
  retriesNamed,
  SEND_HALTED,
  staleStop,
  stopped,
  stoppedBy,
  videoLineOf,
  waitingIds,
  withSent,
  type AutoAlso,
  type AutoAt,
  type AutoBudget,
  type AutoCounts,
  type AutoImageLine,
  type AutoRun,
  type AutoStop,
  type AutoView,
  type AutoVideoLine,
} from "./autopilot";
import { focusAutoControl } from "./AutopilotBar";
import type { ComponentStatus } from "./component";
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
  /** This script has a run that goes on (not stopped): a way to cut it again is shut meanwhile. */
  going: (scriptID: string) => boolean;
  /** Some run goes on: leaving the canvas asks first. */
  anyGoing: () => boolean;
};

export type AutopilotDeps = {
  canvasID: string;
  cards: CanvasCard[];
  models: ModelsReady;
  hasFFmpeg: boolean;
  /** How the 成片组件 stands now (asked of the program). */
  lookComponent: () => Promise<ComponentStatus>;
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
  /** Asks the program for the download of a finished clip again (free) and looks the clips up again; the error's words ("" when none). */
  redownload: (requestID: string) => Promise<string>;
  /** Puts back the deleted 成片 card of a script (and goes to it, unless the customer is busy). */
  restoreFilmCard: (scriptID: string) => void;
  /** A run is over, its film is made: says so (and goes to it, unless the customer is busy). */
  filmReady: (scriptID: string) => void;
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
  // The scripts an action of a run is being sent for (with the run's token): nothing else is acted on meanwhile.
  const busy = useRef(new Map<string, string>());
  const [tick, setTick] = useState(0);
  // The scripts whose 一键做成视频 was pressed with no 成片组件 (how often): their
  // cards say so and offer it. In memory, like the runs.
  const [wanting, setWanting] = useState(new Map<string, number>());
  const asking = useRef(false);
  const views = useRef(new Map<string, AutoView | null>());
  // Where each run was last announced to be (a screen reader hears the step change, not every count).
  const announced = useRef(new Map<string, AutoAt>());
  // The runs that already tried to put a 成片 card on the canvas (once is all: no room is no room).
  const filmTried = useRef(new Set<string>());
  const mounted = useRef(true);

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
      announced.current.delete(id);
      if (!runsRef.current.has(id)) return;
      const next = new Map(runsRef.current);
      next.delete(id);
      commit(next);
    },
    [commit],
  );
  const stopRun = useCallback(
    (id: string, stop: AutoStop) => update(id, (r) => stopped(r, stop)),
    [update],
  );
  /** A stop from an action of the run of `rid`: heard only if that is still the script's run. */
  const stopRunOf = useCallback(
    (id: string, rid: string, stop: AutoStop) =>
      update(id, (r) => stoppedBy(r, rid, stop) ?? r),
    [update],
  );
  /** The run of this token is still the script's run, and it is not stopped. */
  const current = useCallback((id: string, rid: string) => {
    const r = runsRef.current.get(id);
    return mounted.current && !!r && r.token === rid;
  }, []);
  /**
   * Whether this run may still send what its action is about to send: it is the
   * script's run, not stopped, the canvas is open, and the narration is still the
   * one that was confirmed (read from the canvas itself, not from the last drawing).
   */
  const alive = useCallback((id: string, rid: string) => {
    const now = latest.current.hist.current.present.cards.find(
      (c): c is CanvasScriptCard => c.id === id && isScriptCard(c),
    );
    return mayStillSend(
      runsRef.current.get(id),
      rid,
      now ? fingerprint(now.text ?? "") : null,
      mounted.current,
    );
  }, []);

  // Leaving the canvas (or its reload) ends every run: what was sent goes on, nothing new is sent.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const all = new Map(runsRef.current);
      for (const [id, r] of all)
        all.set(id, stopped(r, { at: "split", why: "gone" }));
      runsRef.current = all;
    };
  }, []);

  // ---- carrying out the answer ----

  /** Carries out an action that is sent: nothing else is acted on until it is over. */
  const launch = useCallback(
    (
      id: string,
      rid: string,
      at: AutoStop["at"],
      run: () => Promise<AutoStop | void>,
    ) => {
      busy.current.set(id, rid);
      run()
        .then((stop) => {
          if (stop && current(id, rid)) stopRunOf(id, rid, stop);
        })
        .catch((e) => {
          // A stop pressed meanwhile (or another run) is the reason, not the error it caused.
          if (current(id, rid))
            stopRunOf(id, rid, {
              at,
              why: "refused",
              error: canvasErrorText(e),
            });
        })
        .finally(() => {
          if (busy.current.get(id) === rid) busy.current.delete(id);
          if (mounted.current) setTick((n) => n + 1);
        });
    },
    [current, stopRunOf],
  );

  const step = useCallback(
    (id: string) => {
      const L = latest.current;
      const tt = tRef.current;
      let run = runsRef.current.get(id);
      if (!run) return;
      const script = L.cards.find(
        (c): c is CanvasScriptCard => c.id === id && isScriptCard(c),
      );
      if (!script) {
        drop(id);
        return;
      }
      const next = L.nextOf(script);
      // A stop whose step the customer did by hand since says nothing any more.
      if (run.stop) {
        if (staleStop(run, next)) drop(id);
        return;
      }
      // The clips as the program said them last (this moment, not the last drawing: a
      // free download that was just asked for must be seen as it is, or it would be
      // taken for one that failed again).
      const shots = autoShotsOf(
        shotsOf(L.cards, id),
        L.imageStates,
        L.clipStatesRef.current,
      );
      const filmCard = filmCardOf(L.cards, id);
      const lastFilm = filmCard?.films?.[filmCard.films.length - 1];
      const input = {
        run,
        print: fingerprint(script.text ?? ""),
        next,
        shots,
        film: {
          card: !!filmCard,
          making: !!filmCard && !!filmInProgress(filmCard, L.filmStates),
          failed: run.sent.film
            ? filmFailureOf(lastFilm ? L.filmStates.get(lastFilm) : undefined)
            : null,
        },
        models: L.models,
        hasFFmpeg: L.hasFFmpeg,
        busy: busy.current.has(id),
      };
      // The shots its own split made are the ones it works on from now on.
      const learned = learnShots(run, input);
      if (learned !== run) {
        update(id, () => learned);
        run = learned;
        input.run = learned;
      }
      const rid = run.token;
      const at = atOf(next);
      if (announced.current.get(id) !== at && !input.busy) {
        // The step changed: said once (the counts of a step are not).
        if (announced.current.has(id))
          L.announce(
            tt("canvas.auto.say.step", {
              step: tt(`canvas.step.name.${at === "split" ? "shots" : at}`),
            }),
          );
        announced.current.set(id, at);
      }
      const d = decideAuto(input);
      switch (d.kind) {
        case "idle":
        case "wait":
          return;
        case "stop":
          stopRun(id, d.stop);
          return;
        case "done":
          drop(id);
          L.filmReady(id);
          return;
        case "filmCard": {
          // The card was deleted: this makes one, once.
          const key = `${id}:${rid}`;
          if (filmTried.current.has(key)) {
            stopRun(id, {
              at: "film",
              why: "film",
              error: tt("canvas.auto.why.filmCard"),
            });
            return;
          }
          filmTried.current.add(key);
          L.restoreFilmCard(id);
          setTick((n) => n + 1);
          return;
        }
        case "pick": {
          // Written like a manual pick (one undo step): the first candidate that arrived.
          update(id, (r) =>
            withSent(r, { picked: d.picks.map((p) => p.shot) }),
          );
          // What the canvas says now: a shot that has been picked, or lost the picture, meanwhile is left alone.
          const doc = L.hist.current.present;
          const pick = new Map(d.picks.map((p) => [p.shot, p.asset]));
          let wrote = false;
          const cards = doc.cards.map((c) => {
            if (c.kind !== "shot" || !pick.has(c.id)) return c;
            const asset = pick.get(c.id);
            if (
              !asset ||
              !needsPick(c) ||
              !(c.candidates ?? []).includes(asset)
            )
              return c;
            wrote = true;
            return { ...c, chosen: asset };
          });
          if (wrote) L.change({ ...doc, cards });
          else setTick((n) => n + 1);
          return;
        }
        case "split":
          update(id, (r) => withSent(r, { split: true }));
          launch(id, rid, "split", async () => {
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
            if (!alive(id, rid)) return;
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
          launch(id, rid, "images", async () => {
            const end = await L.flush();
            if (end !== "saved")
              return {
                at: "images",
                why: "refused",
                error: tt("canvas.images.notSaved"),
              };
            let plan: ShotImagePlan;
            try {
              plan = await call<ShotImagePlan>(
                "PlanShotImages",
                L.canvasID,
                d.shots,
              );
            } catch (e) {
              return {
                at: "images",
                why: "refused",
                error: canvasErrorText(e),
              };
            }
            if (!plan.line.ready)
              return { at: "images", why: "model", model: "image" };
            const budget = runsRef.current.get(id)?.budget;
            if (!budget || imagesBreach(budget, plan, d.shots))
              return { at: "images", why: "changed" };
            if (!alive(id, rid)) return;
            const err = await L.submitDraw(d.shots, d.replaces, {
              quiet: true,
              guard: () => alive(id, rid),
            });
            // (Asked once more just before it went out, and the answer was no: nothing was sent, and nothing is said.)
            if (err && err !== SEND_HALTED)
              return { at: "images", why: "refused", error: err };
          });
          return;
        case "redownload":
          // Free: the clip is made and paid for; only its download is asked for again, once.
          update(id, (r) =>
            withSent(r, { redownloads: d.requests.map((x) => x.shot) }),
          );
          launch(id, rid, "clips", async () => {
            for (const x of d.requests) {
              if (!alive(id, rid)) return;
              const err = await L.redownload(x.request);
              if (err) return { at: "clips", why: "refused", error: err };
            }
          });
          return;
        case "clips":
          launch(id, rid, "clips", async () => {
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
            // Stopped, or the narration changed, while the plan was made: nothing is sent.
            if (!alive(id, rid)) return;
            // More than was confirmed (other shots, more seconds, another video model): nothing is sent.
            const budget = runsRef.current.get(id)?.budget;
            if (!budget || clipsBreach(budget, plan))
              return { at: "clips", why: "changed" };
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
            const send = plan.items.map((i) => i.cardID);
            update(id, (r) => withSent(r, { clips: send }));
            const replaces: Record<string, string> = {};
            for (const sid of send)
              if (d.replaces[sid]) replaces[sid] = d.replaces[sid];
            const err = await L.submitClips(send, replaces, plan.token, {
              quiet: true,
              guard: () => alive(id, rid),
            });
            if (err && err !== SEND_HALTED)
              return { at: "clips", why: "refused", error: err };
          });
          return;
        case "film":
          if (!filmCard) return;
          update(id, (r) => withSent(r, { film: true }));
          launch(id, rid, "film", async () => {
            if (!alive(id, rid)) return;
            const err = await L.filmStart(filmCard.id, true);
            if (err) return { at: "film", why: "film", error: err };
          });
          return;
      }
    },
    [alive, drop, launch, stopRun, update],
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

  /** What else is under way for a script (its split, its film): 继续 waits for that too. */
  const alsoOf = useCallback((scriptID: string, next: NextStep): AutoAlso => {
    const L = latest.current;
    const card = filmCardOf(L.cards, scriptID);
    return {
      split: next.main.kind === "busy" && next.main.what === "split",
      film: !!card && !!filmInProgress(card, L.filmStates),
    };
  }, []);

  /** Starts a new run (the customer confirmed): nothing of an earlier run is carried over but what is being made now. */
  const begin = useCallback(
    (
      scriptID: string,
      counts: AutoCounts,
      print: string,
      budget: AutoBudget,
    ) => {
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
      // Whatever is being made or held back at this moment is not this run's to send again:
      // if it fails the run stops (the confirmation did not count it).
      const token = crypto.randomUUID();
      announced.current.set(scriptID, atOf(L.nextOf(now)));
      commit(
        new Map(runsRef.current).set(
          scriptID,
          beginRun(
            counts.shots,
            print,
            budget,
            token,
            autoShotsOf(
              shotsOf(L.cards, scriptID),
              L.imageStates,
              L.clipStates,
            ),
          ),
        ),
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
        // What the step it stopped at has under way is not sent again: it is waited for first.
        if (resumeBlocked(earlier, seen, alsoOf(scriptID, next))) {
          notice.current.info({ message: tt("canvas.auto.resume.waitInfo") });
          return;
        }
        const counts = autoCountsOf(script, next, shots, waitingIds(seen));
        if (counts.shots === 0) {
          notice.current.info({ message: tt("canvas.auto.nothing") });
          return;
        }
        // The way ends by joining the film: with nothing to join it with, nothing
        // is asked and nothing is sent, so that no run gets there to find out.
        const found = (await L.lookComponent()).present;
        setWanting((old) => {
          if (found && !old.has(scriptID)) return old;
          const next = new Map(old);
          if (found) next.delete(scriptID);
          else next.set(scriptID, (next.get(scriptID) ?? 0) + 1);
          return next;
        });
        if (!found) return;
        const print = fingerprint(script.text ?? "");
        // The program reads the saved canvas for the lines and the plans.
        if ((await L.flush()) !== "saved") {
          notice.current.error({ message: tt("canvas.images.notSaved") });
          return;
        }
        let images: ConfirmImages | null = null;
        let imageLine: AutoImageLine | null = null;
        let clips: ConfirmClips | null = null;
        let videoLine: AutoVideoLine | null = null;
        if (counts.images > 0) {
          if (counts.split) {
            const line = await call<CanvasImageLine>(
              "ResolveCanvasImageLine",
              L.canvasID,
            );
            images = { name: line.connectionName, ready: line.ready, cut: 0 };
            imageLine = imageLineOf(line);
          } else {
            const plan = await call<ShotImagePlan>(
              "PlanShotImages",
              L.canvasID,
              counts.ids.images,
            );
            images = {
              name: plan.line.connectionName,
              ready: plan.line.ready,
              cut: plan.cut,
            };
            imageLine = imageLineOf(plan.line);
          }
          if (!images.ready) {
            notice.current.warning({ message: tt("canvas.images.noService") });
            return;
          }
        }
        let clipSeconds = 0;
        if (counts.clips > 0) {
          let line: CanvasVideoLine;
          let seconds = counts.seconds;
          let resends: number | null = null;
          let estimate: number | null = null;
          if (counts.split) {
            line = await call<CanvasVideoLine>(
              "ResolveCanvasVideoLine",
              L.canvasID,
            );
            estimate = line.hosted ? null : clipEstimate(seconds, line);
          } else {
            try {
              const plan = await call<ClipPlan>(
                "PlanClips",
                L.canvasID,
                counts.ids.clips,
              );
              line = plan.line;
              resends = plan.resends;
              // Shots that have no picture yet are left out of the plan's own total; the run makes them too.
              seconds =
                plan.seconds + plan.skipped.reduce((n, s) => n + s.seconds, 0);
              // The program's own figure (and the same rule on the shots it left out).
              estimate = planEstimate(plan);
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
          clipSeconds = seconds;
          videoLine = videoLineOf(line);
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
            estimate,
            priced: line.priced,
            resends,
          };
        }
        // Before the split the real number of clips is not known: only what is certain (at least one) can block.
        const blocked =
          counts.clips > 0 &&
          isVideoTrialBlocked(L.license, counts.split ? 1 : counts.clips);
        const budget = budgetOf(counts, imageLine, videoLine, clipSeconds);
        L.actions.confirm(
          tt("canvas.auto.confirm.title"),
          <AutoConfirm
            counts={counts}
            resume={earlier?.stop ?? null}
            retries={counts.split ? null : retriesNamed(seen)}
            images={images}
            clips={clips}
            imageMs={L.imageMs}
            license={L.license}
          />,
          async () => begin(scriptID, counts, print, budget),
          false,
          tt("canvas.auto.confirm.ok"),
          undefined,
          blocked,
          // The button that opened it is gone (the run began): the keyboard goes to 停下.
          () => focusAutoControl(scriptID),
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
    [alsoOf, begin],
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
    splitEnded: (scriptID, error) => {
      // Only the split this run asked for: a job of the customer's own is theirs.
      const r = runsRef.current.get(scriptID);
      if (!r || r.stop || !r.sent.split) return;
      stopRun(scriptID, {
        at: "split",
        why: "split",
        ...(error ? { error } : {}),
      });
    },
    going: (scriptID) => autoGoing(runsRef.current.get(scriptID)),
    anyGoing: () => [...runsRef.current.values()].some(autoGoing),
  });

  /** What the card shows for this script (the same object while it says the same). */
  const viewOf = (
    script: CanvasScriptCard,
    next: NextStep,
  ): AutoView | null => {
    const run = runs.get(script.id);
    const seen = run?.stop
      ? autoShotsOf(
          shotsOf(deps.cards, script.id),
          deps.imageStates,
          deps.clipStates,
        )
      : [];
    const inFlight = run?.stop
      ? inFlightAt(seen, run.stop.at, alsoOf(script.id, next))
      : 0;
    const checking = run?.stop?.at === "clips" ? checkingAt(seen) : 0;
    const seenAs = autoViewOf(next, deps.models, run, inFlight, checking);
    const wants = wanting.get(script.id);
    const v: AutoView | null =
      wants && seenAs && seenAs.state !== "running"
        ? { ...seenAs, needsComponent: wants }
        : seenAs;
    const old = views.current.get(script.id);
    if (old !== undefined && JSON.stringify(old) === JSON.stringify(v))
      return old;
    views.current.set(script.id, v);
    return v;
  };

  return { viewOf, ask, stop, api: api.current };
}
