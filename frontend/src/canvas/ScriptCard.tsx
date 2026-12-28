// The contents of a 文字稿 card (0.9.13): a stepped card. It lists the six 文字稿的
// 步骤, opens only one of them (the current step, or the done step the customer
// chose with 改), puts what that step asks for and its button inside it, and
// shuts the steps that are done into one line each. It shows only what
// nextStepOf says (nextStep.ts) and keeps no rule of its own: which step is open
// is stepCard.ts's, and it is the card's own state, not the canvas's.
//
// What the step the way is at tells, besides its button: how far the work under
// way is (data-step-run: the numbers of the rail's ring, or the time since it
// began), the shots that failed (data-step-failed, each one takes the view to
// its shot), the 下一步 line above the main button (data-next-line: what the
// button does and, only where there is a ground for it, how long) and, for the
// steps that bring a new word (镜头, 镜头节奏, 人物与画风, 角色图, 候选图, 片段,
// 成片), one light line on it (data-term, only while the step is open).
import {
  memo,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import { Button, Dropdown } from "antd";
import {
  CheckOutlined,
  EllipsisOutlined,
  FileTextOutlined,
  LoadingOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { useI18n } from "../i18n";
import { fill } from "../i18n/fill";
import type { CanvasScriptCard, CanvasSplit } from "../api";
import { Elapsed, TextField, type CardOps, type Field } from "./TextCards";
import { LinkSlot, type SlotInfo } from "./LinkSlot";
import { ShotPacing } from "./ShotPacing";
import { DraftEntry, DraftWindow } from "./DraftNarration";
import { LookPresetPicker } from "./LookPresetPicker";
import { LOOK_MAX, SCRIPT_MAX, paceOf, shotCountOf } from "./script";
import {
  STEP_KEYS,
  type MainAction,
  type NextStep,
  type StepKey,
  type StepSummary,
} from "./nextStep";
import {
  canOpen,
  failedOf,
  nextLineOf,
  openStepOf,
  rhythmOf,
  mainStepOf,
  scriptLead,
  showsTerm,
  stepByKey,
  stepStateOf,
  toggleChoice,
  type StepChoice,
} from "./stepCard";
import { modelTabPath } from "../modelConnections";
import { motion } from "../tokens";
import { EnterScope, Entering } from "./Entering";
import { AutopilotBar, lacksComponent, NoVideoLine } from "./AutopilotBar";
import type { ComponentStatus } from "./component";
import type { AutoView } from "./autopilot";
import { useHosted } from "../License";

export type ScriptProps = {
  card: CanvasScriptCard;
  /** This card's own field being edited, if any. */
  editing: Field | null;
  /** The keyboard is on this card or it is selected: its buttons are in the Tab order. */
  active: boolean;
  split?: CanvasSplit;
  shotCount: number;
  /** Some shot of this script can still be drawn (none is waiting for images, no split is running). */
  canDraw: boolean;
  /** Some shot of this script has a picture and none is waiting for a clip. */
  canClip: boolean;
  /** The steps, the current one and the main button (see nextStep.ts). */
  next: NextStep;
  /** Its 角色图 slot. */
  slot: SlotInfo;
  /** 一键做成视频 (0.9.15): what the card shows of it, or null (see autopilot.ts). */
  auto?: AutoView | null;
  /** The 成片组件, while the run was asked for without it. */
  component?: ComponentStatus;
  /** The canvas it is on, and whether a 语言模型 can write for 帮我写旁白 (draft). */
  canvasID: string;
  llm: boolean;
  ops: CardOps;
};

/** The actions under 更多, in this order (the one the main button is is left out). */
const MORE_ACTIONS: MainAction[] = ["split", "draw", "clips", "film"];

/** How many characters of the text the done line of 写旁白 shows. */
const HEAD_CHARS = 8;

/** The name of a row's glide, so that a new one can take over from it. */
const GLIDE = "step-glide";

/**
 * Another step is open: the rows of the list move to their new places instead
 * of jumping there. Inside one card, in its own units (offsetTop), so the zoom
 * does not matter; no height changes, and never the card itself.
 */
function useRowGlide(open: StepKey) {
  const list = useRef<HTMLOListElement>(null);
  const was = useRef<{ open: StepKey; tops: number[] } | null>(null);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const rows = Array.from(el.children) as HTMLElement[];
    const tops = rows.map((row) => row.offsetTop);
    const before = was.current;
    was.current = { open, tops };
    if (
      !before ||
      before.open === open ||
      el.closest(".canvas-stage.is-panning") ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    rows.forEach((row, i) => {
      // From where the row is drawn: a glide still under way counts.
      const running = row.getAnimations().filter((a) => a.id === GLIDE);
      const drawn = running.length
        ? new DOMMatrix(getComputedStyle(row).transform).m42
        : 0;
      for (const a of running) a.cancel();
      const from = before.tops[i] + drawn - tops[i];
      if (from)
        row.animate(
          [{ transform: `translateY(${from}px)` }, { transform: "none" }],
          {
            id: GLIDE,
            duration: parseFloat(motion.layout),
            easing: motion.ease,
          },
        );
    });
  });
  return list;
}

type Translate = ReturnType<typeof useI18n>["t"];

/** What a done step came to, on one line. */
function summaryText(t: Translate, s: StepSummary, text: string): string {
  switch (s.kind) {
    case "script": {
      const { head, cut } = scriptLead(text, HEAD_CHARS);
      return t("canvas.step.sum.script", {
        head: head + (cut ? "…" : ""),
        count: String(s.chars),
      });
    }
    case "shots":
      if (s.asked > 0 && s.got > 0)
        return t("canvas.step.sum.shotsMiss", {
          want: String(s.asked),
          got: String(s.got),
        });
      if (s.asked > 0)
        return t("canvas.step.sum.shotsAsked", { count: String(s.count) });
      return t("canvas.step.sum.shots", {
        count: String(s.count),
        pace: t(`canvas.pace.${s.pace}`),
      });
    case "look":
      return t(s.look ? "canvas.step.sum.lookOn" : "canvas.step.sum.lookOff", {
        n: String(s.characterImages),
      });
    case "images":
      return t("canvas.step.sum.images", {
        picked: String(s.picked),
        total: String(s.total),
      });
    case "clips":
      return t("canvas.step.sum.clips", {
        n: String(s.withClip),
        total: String(s.total),
      });
    case "film":
      return t("canvas.step.sum.film");
  }
}

export const ScriptDoc = memo(function ScriptDoc({
  card,
  editing,
  active,
  shotCount,
  canDraw,
  canClip,
  next,
  slot,
  auto,
  component,
  canvasID,
  llm,
  ops,
}: ScriptProps) {
  const { t } = useI18n();
  const hosted = useHosted();
  const text = card.text ?? "";
  const tab = active ? 0 : -1;
  const moreButton = useRef<HTMLButtonElement>(null);
  // 帮我写旁白: its window is the card's, not the step's (a step body closes when the
  // way moves on, and a window with a request in it must stay).
  const [draftOpen, setDraftOpen] = useState(false);
  const draftButton = useRef<HTMLButtonElement>(null);
  const draftApplied = useRef(false);
  const doc = useRef<HTMLDivElement>(null);
  // The card's own state, not the canvas's: which done step the customer opened
  // with 改, and whether 调整 is open on 拆成镜头.
  const [choice, setChoice] = useState<StepChoice>(null);
  // A new current step takes the choice away for good (not only while it differs).
  if (choice && choice.current !== next.current) setChoice(null);
  const [adjusting, setAdjusting] = useState(false);
  // The step the customer is writing in is open whatever else is chosen.
  const open: StepKey =
    editing === "text"
      ? "script"
      : editing === "look"
        ? "look"
        : openStepOf(next, choice);
  // The step the way is at (the last one when all are done): the main button is in it.
  const main = next.main;
  const mainStep: StepKey = mainStepOf(next);
  // The step is open because the customer chose it (not by itself, nor for a field being written in).
  const byChoice =
    editing !== "text" && editing !== "look" && open !== mainStep;
  // A split of this script is running (`run` below is the work under way, whatever it is).
  const splitting = main.kind === "busy" && main.what === "split";
  const hasText = !!stepByKey(next, "script")?.done;
  const filmDone = !!stepByKey(next, "film")?.done;
  const action = main.kind === "action" ? main.action : null;
  const shots = (list: number[]) => list.join(t("canvas.next.sep"));
  // 一键做成视频: while it runs the step's own buttons rest (a second request for the
  // same pictures or clips would be billed twice), and where it is offered the step's
  // own button is the quieter one.
  const autoRuns = auto?.state === "running";
  // Pressed without the 成片组件: the step the way is at opens, where the card says so.
  const wanted =
    auto && auto.state !== "running" ? (auto.needsComponent ?? 0) : 0;
  const [answered, setAnswered] = useState(wanted);
  if (wanted !== answered) {
    setAnswered(wanted);
    if (wanted) setChoice(null);
  }
  // What a button that rests meanwhile points at: the running line says why.
  const autoLineID = useId();
  const autoWhy = autoRuns ? autoLineID : undefined;
  const autoOffered = auto?.state === "offer" && !auto.missing;
  // The stopped line has a solid button: 继续, or, where the 成片组件 is wanted in
  // its place, the download (not while it comes, nor where none is offered).
  const stoppedSolid =
    auto?.state === "stopped" &&
    (lacksComponent(auto, component)
      ? !!component?.offer && !component.stage
      : !auto.missing);
  // 一键做成视频 is offered, or the stopped line is solid: one solid button on a
  // card, so the step's own (去挑图 included) is the quieter one.
  const autoSolid = autoOffered || stoppedSolid;
  // Pictures wait to be picked: the way's button goes to the first of those shots.
  const toPick =
    main.kind === "blocked" && main.reason === "pick" ? main.shots : null;
  // The step has a next move of its own (a button to press): a missing model
  // that only 一键做成视频 needs is said quietly beside it.
  const quiet = main.kind === "action" || !!toPick;
  const autoLink =
    !!auto &&
    (auto.state === "offer" || auto.state === "stopped") &&
    auto.missing !== null &&
    main.kind === "blocked" &&
    main.reason === "model" &&
    main.model === auto.missing;

  // One row per action: the words on the main button and under 更多, what it
  // does and whether it can be done now. 更多 is built from the same rows.
  const rows: Record<
    MainAction,
    { label: string; moreLabel: string; run: () => void; disabled: boolean }
  > = {
    write: {
      label: t("canvas.script.write"),
      moreLabel: t("canvas.script.write"),
      run: () => ops.startEdit(card.id, "text"),
      disabled: false,
    },
    split: {
      // A text with shots already is a text that was changed: they are cut again.
      label: t(shotCount > 0 ? "canvas.script.resplit" : "canvas.script.split"),
      moreLabel: t("canvas.script.resplit"),
      run: () => ops.split(card.id),
      disabled: splitting || !hasText || autoRuns,
    },
    draw: {
      label: t("canvas.script.drawAll"),
      moreLabel: t("canvas.script.drawMore"),
      run: () => ops.drawScript(card.id),
      disabled: !canDraw || splitting || autoRuns,
    },
    clips: {
      label: t("canvas.script.makeClips"),
      moreLabel: t("canvas.script.makeClips"),
      run: () => ops.makeClips(card.id),
      disabled: !canClip || splitting || autoRuns,
    },
    film: {
      // The 成片 card is there from the split on: the button takes to it (去拼成片)
      // until the film is made, then it is for looking at it (查看成片). Under
      // 更多 it is always 查看成片: it goes to the card, and puts one again when
      // it was deleted.
      label: t(filmDone ? "canvas.script.openFilm" : "canvas.script.goFilm"),
      moreLabel: t("canvas.script.openFilm"),
      run: () => ops.makeFilm(card.id),
      disabled: splitting,
    },
  };
  // The other actions, without the one the main button is.
  const more = MORE_ACTIONS.filter((key) => key !== action).map((key) => ({
    key,
    label:
      autoRuns && rows[key].disabled && key !== "film" ? (
        <>
          {rows[key].moreLabel}
          <span className="sr-only">
            {", "}
            {t("canvas.auto.locked")}
          </span>
        </>
      ) : (
        rows[key].moreLabel
      ),
    disabled: rows[key].disabled,
    run: rows[key].run,
  }));

  /** How far the work under way is, as one line: the same numbers as the rail's ring, or the time since it began. */
  const runText = (r: NonNullable<NextStep["running"]>): ReactNode => {
    switch (r.what) {
      case "split":
        return r.startedAt
          ? fill(t("canvas.script.splitting"), {
              time: <Elapsed since={r.startedAt} />,
            })
          : t("canvas.step.run.splitPlain");
      case "images":
        return r.counts
          ? t("canvas.step.run.images", {
              done: String(r.counts.done),
              total: String(r.counts.total),
            })
          : t("canvas.next.busyImages");
      case "clips":
        if (!r.counts) return t("canvas.next.busyClips");
        return r.startedAt
          ? fill(
              t("canvas.step.run.clips", {
                done: String(r.counts.done),
                total: String(r.counts.total),
              }),
              { time: <Elapsed since={r.startedAt} /> },
            )
          : t("canvas.step.run.clipsPlain", {
              done: String(r.counts.done),
              total: String(r.counts.total),
            });
      case "film":
        return r.startedAt
          ? fill(t("canvas.step.run.film"), {
              time: <Elapsed since={r.startedAt} />,
            })
          : t("canvas.step.run.filmPlain");
    }
  };
  const rowList = useRowGlide(open);
  const run = next.running;
  const failed = failedOf(next);
  const line = nextLineOf(next, shotCount);
  /** The 下一步 line: what the button does and, only where there is a ground for it, how long. */
  const lineText = () => {
    if (!line) return null;
    const what =
      line.kind === "clips" || line.kind === "split" || line.kind === "film"
        ? t(`canvas.next.line.${line.kind}`)
        : !line.time
          ? t("canvas.next.line.images", {
              shots: String(line.shots),
              per: String(line.per),
            })
          : t(
              line.time.unit === "seconds"
                ? "canvas.next.line.imagesSeconds"
                : "canvas.next.line.imagesMinutes",
              {
                shots: String(line.shots),
                per: String(line.per),
                n: String(line.time.n),
              },
            );
    return t("canvas.next.line", { what });
  };

  /** The main button's row, in the step the way is at: what is under way, the shots that failed and the 下一步 line above; the words on how many shots (or which are left, or still to pick) and the one button (or why there is none) below. */
  const mainRow = (
    <div className="doc-plan-foot" data-step-act>
      {run && run.what === "film" && (
        <p className="doc-run doc-busy" role="status" data-step-run="film">
          <LoadingOutlined aria-hidden="true" />
          {runText(run)}
        </p>
      )}
      {failed && (
        <Entering>
          <div
            className="doc-failed"
            data-step-failed={failed.kind}
            data-nodrag
          >
            {failed.shots.map((n) => (
              <button
                key={n}
                type="button"
                className="doc-failed-shot"
                tabIndex={tab}
                data-failed-shot={n}
                // It moves the view and takes the keyboard: the person's.
                data-assist-skip
                onClick={() => ops.focusShot(card.id, n)}
              >
                <WarningOutlined aria-hidden="true" />
                {t(
                  failed.kind === "images"
                    ? "canvas.step.failed.image"
                    : "canvas.step.failed.clip",
                  { n: String(n) },
                )}
                <span className="sr-only">
                  {", "}
                  {t("canvas.step.failed.goAria", { n: String(n) })}
                </span>
              </button>
            ))}
          </div>
        </Entering>
      )}
      <div className="doc-plan-act">
        <div className="doc-status" data-nodrag>
          {/* The 下一步 line stands where the number of shots did (it names them too). */}
          {line && (
            <p className="doc-next-line" data-next-line={line.kind}>
              {lineText()}
            </p>
          )}
          {main.kind === "action" &&
          (main.action === "draw" || main.action === "clips") &&
          main.missing.length > 0 &&
          main.missing.length < shotCount ? (
            <span>
              {t(
                main.action === "draw"
                  ? "canvas.next.missingImages"
                  : "canvas.next.missingClips",
                { shots: shots(main.missing) },
              )}
            </span>
          ) : toPick ? (
            <span data-next-pick>
              {t("canvas.next.pick", { shots: shots(toPick) })}
            </span>
          ) : (
            !line &&
            shotCount > 0 && (
              <span>{t("canvas.script.shots", { count: shotCount })}</span>
            )
          )}
        </div>
        <div className="doc-actions" data-nodrag>
          {auto && shotCount === 0 && (
            <AutopilotBar
              part="button"
              auto={auto}
              scriptID={card.id}
              tab={tab}
              linkShown={autoLink}
              quiet={quiet}
              onStart={ops.autoStart}
              onStop={ops.autoStop}
              component={component}
              onDownload={ops.componentDownload}
              onCancel={ops.componentCancel}
            />
          )}
          {main.kind === "action" && action && (
            <Button
              size="small"
              type={autoSolid ? "default" : "primary"}
              disabled={rows[action].disabled}
              aria-describedby={rows[action].disabled ? autoWhy : undefined}
              tabIndex={tab}
              data-next-main={action}
              // 写文字稿 opens the text for typing: it would take the person's
              // open editor and keyboard (the assistant has write_text).
              data-assist-skip={action === "write" || undefined}
              onClick={rows[action].run}
            >
              {rows[action].label}
            </Button>
          )}
          {main.kind === "blocked" &&
            main.reason === "model" &&
            (hosted && main.model === "video" ? (
              <NoVideoLine data-next-main="model" data-next-model="video" />
            ) : (
              <Link
                className="doc-main-link"
                to={modelTabPath(main.model)}
                tabIndex={tab}
                data-next-main="model"
                data-next-model={main.model}
              >
                {t(`canvas.next.model.${main.model}`)}
              </Link>
            ))}
          {/* A run picks by itself and only passes through this state: a
              button here would flash. */}
          {toPick && !autoRuns && (
            <Button
              size="small"
              type={autoSolid ? "default" : "primary"}
              tabIndex={tab}
              data-next-main="pick"
              // It moves the view and takes the keyboard: the person's. It picks
              // nothing and sends nothing.
              data-assist-skip
              onClick={() => ops.focusShot(card.id, toPick[0])}
            >
              {t("canvas.next.pickGo", { count: toPick.length })}
            </Button>
          )}
          {main.kind === "busy" && (
            <span
              className="doc-main-note doc-busy"
              role="status"
              data-next-main="busy"
              data-step-run={main.what}
            >
              <LoadingOutlined aria-hidden="true" />
              {run
                ? runText(run)
                : t(
                    main.what === "images"
                      ? "canvas.next.busyImages"
                      : main.what === "clips"
                        ? "canvas.next.busyClips"
                        : "canvas.step.run.splitPlain",
                  )}
            </span>
          )}
        </div>
      </div>
      {auto && (
        <AutopilotBar
          part="status"
          auto={auto}
          scriptID={card.id}
          tab={tab}
          linkShown={autoLink}
          lineID={autoLineID}
          onStart={ops.autoStart}
          onStop={ops.autoStop}
          component={component}
          onDownload={ops.componentDownload}
          onCancel={ops.componentCancel}
        />
      )}
    </div>
  );

  /** The light line on the words a step brings (only in the step that is open, which is where this is called). */
  const term = (key: Exclude<StepKey, "script">) =>
    showsTerm(key, slot.images.length) && (
      <p className="doc-term" data-term={key}>
        {t(`canvas.step.term.${key}`)}
      </p>
    );

  /** What a step puts in its open part. */
  const body = (key: StepKey) => {
    // The main button is in the step the way is at. While the customer is
    // writing in a step that is not it (the first letter of a text moves the way
    // on), the button stays in reach under the box, as it was.
    const writing =
      (key === "script" && editing === "text") ||
      (key === "look" && editing === "look");
    const mine = key === mainStep || writing;
    const sum = stepByKey(next, key)?.summary;
    switch (key) {
      case "script":
        return (
          <>
            <p className="doc-note" data-step-note="script">
              {t("canvas.step.script.note")}
            </p>
            <TextField
              id={card.id}
              field="text"
              label={t("canvas.script.title")}
              editLabel={t("canvas.script.edit")}
              value={text}
              max={SCRIPT_MAX}
              editing={editing === "text"}
              placeholder={t("canvas.script.placeholder")}
              hint={t("canvas.script.count", {
                count: String([...text].length),
                max: String(SCRIPT_MAX),
              })}
              active={active}
              ops={ops}
              lines={6}
              extra={
                <DraftEntry
                  cardID={card.id}
                  llm={llm}
                  busy={splitting}
                  tab={tab}
                  buttonRef={draftButton}
                  onOpen={() => {
                    draftApplied.current = false;
                    setDraftOpen(true);
                  }}
                />
              }
            />
            {mine && mainRow}
          </>
        );
      case "shots": {
        const rhythm = rhythmOf(text, paceOf(card), shotCountOf(card));
        const pace = t(`canvas.pace.${paceOf(card)}`);
        const rhythmLine = sum
          ? summaryText(t, sum, text)
          : !rhythm
            ? ""
            : rhythm.kind === "count"
              ? t("canvas.step.rhythm.count", { count: String(rhythm.count) })
              : rhythm.kind === "one"
                ? t("canvas.step.rhythm.one", {
                    pace,
                    count: String(rhythm.count),
                  })
                : t("canvas.step.rhythm.range", {
                    pace,
                    lo: String(rhythm.lo),
                    hi: String(rhythm.hi),
                  });
        return (
          <>
            {next.staleShots && (
              <Entering>
                <p className="doc-stale" role="status" data-step-stale>
                  <WarningOutlined aria-hidden="true" />
                  {t("canvas.step.shots.stale")}
                </p>
              </Entering>
            )}
            {term("shots")}
            <div className="doc-rhythm" data-rhythm>
              <span className="doc-rhythm-line" data-rhythm-line>
                {rhythmLine}
              </span>
              <Button
                size="small"
                type="text"
                className="doc-adjust"
                aria-expanded={adjusting}
                aria-label={t("canvas.step.shots.adjustAria")}
                tabIndex={tab}
                data-adjust
                onClick={() => setAdjusting((v) => !v)}
              >
                {t("canvas.step.shots.adjust")}
              </Button>
            </div>
            {adjusting && (
              <Entering>
                <ShotPacing
                  pace={paceOf(card)}
                  text={text}
                  // Not while a split runs; once the shots are there a change
                  // is asked about first (splitting again loses the images and
                  // clips).
                  lock={splitting ? "running" : autoRuns ? "auto" : null}
                  done={shotCount > 0}
                  tab={tab}
                  onPick={(p) => ops.pace(card.id, p)}
                  count={shotCountOf(card)}
                  got={card.shotGot ?? 0}
                  onCount={(n) => ops.count(card.id, n)}
                />
              </Entering>
            )}
            {mine && mainRow}
          </>
        );
      }
      case "look":
        return (
          <>
            <p className="doc-note" data-step-note="look">
              {t("canvas.step.look.note")}
            </p>
            {term("look")}
            <TextField
              id={card.id}
              field="look"
              labelExtra={
                <LookPresetPicker
                  id={card.id}
                  look={card.look ?? ""}
                  tab={tab}
                  ops={ops}
                />
              }
              label={t("canvas.script.look")}
              editLabel={t("canvas.script.lookEdit")}
              value={card.look ?? ""}
              max={LOOK_MAX}
              editing={editing === "look"}
              placeholder={t("canvas.script.lookEmpty")}
              active={active}
              ops={ops}
              lines={2}
            />
            <LinkSlot
              id={card.id}
              role="character"
              slot={slot}
              tab={tab}
              onAdd={ops.pickLink}
              onRemove={ops.unlink}
            />
            {mine && mainRow}
          </>
        );
      case "images":
      case "clips":
      case "film":
        return (
          <>
            {term(key)}
            {key === "film" && (
              <p className="doc-note" data-step-note="film">
                {t("canvas.step.film.note")}
              </p>
            )}
            {mine ? (
              mainRow
            ) : (
              <>
                {sum && (
                  <p className="doc-note" data-step-note={key}>
                    {summaryText(t, sum, text)}
                  </p>
                )}
                <p className="doc-note">
                  {t("canvas.step.done.more", {
                    more: t("canvas.script.more"),
                  })}
                </p>
              </>
            )}
          </>
        );
    }
  };

  return (
    <div
      className="doc doc-script"
      ref={doc}
      data-script-card
      data-step-open={open}
    >
      <header className="doc-head">
        <span className="doc-kind">
          <FileTextOutlined aria-hidden="true" />
          {t("canvas.script.cardTitle")}
        </span>
      </header>
      <ol
        ref={rowList}
        className="doc-plan"
        aria-label={t("canvas.step.list")}
        data-next-progress
      >
        {STEP_KEYS.map((key, n) => {
          const state = stepStateOf(next, key);
          const isOpen = key === open;
          const name = t(`canvas.step.name.${key}`);
          const sum = stepByKey(next, key)?.summary;
          const summary = sum ? summaryText(t, sum, text) : "";
          // Its button: 改 on a step that is done, 展开 on the current one while
          // another is open, 收起 on the one open by choice. The step the card
          // opened by itself has none, and a step that is not its turn cannot be opened.
          const toggle = canOpen(next, key) && (!isOpen || byChoice);
          const label = isOpen
            ? t("canvas.step.close")
            : t(state === "done" ? "canvas.step.edit" : "canvas.step.open");
          const aria = isOpen
            ? t("canvas.step.closeAria", { name })
            : t(
                state === "done"
                  ? "canvas.step.editAria"
                  : "canvas.step.openAria",
                {
                  name,
                },
              );
          const bodyID = `${card.id}-step-${key}`;
          return (
            <li
              key={key}
              className={`doc-plan-step is-${state}${isOpen ? " is-open" : ""}`}
              data-step={key}
              data-done={state === "done" ? "true" : "false"}
              data-state={state}
              data-open={isOpen ? "true" : "false"}
              aria-current={state === "current" ? "step" : undefined}
            >
              <div className="doc-plan-head">
                <span className="doc-plan-no" aria-hidden="true">
                  {state === "done" ? <CheckOutlined /> : n + 1}
                </span>
                <span className="doc-plan-name">
                  {name}
                  <span className="sr-only">
                    {", "}
                    {t(`canvas.step.state.${state}`)}
                    {isOpen && `, ${t("canvas.step.state.open")}`}
                  </span>
                </span>
                {key === "look" && state !== "done" && (
                  <span className="doc-plan-opt">
                    {t("canvas.step.optional")}
                  </span>
                )}
                {!isOpen && key === mainStep && run && (
                  <span
                    className="doc-plan-sum"
                    data-step-summary
                    data-step-run={run.what}
                  >
                    {runText(run)}
                  </span>
                )}
                {!isOpen && summary && (
                  <span
                    className="doc-plan-sum"
                    data-step-summary
                    title={summary}
                  >
                    {summary}
                  </span>
                )}
                {toggle && (
                  <button
                    type="button"
                    className="doc-plan-toggle"
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? bodyID : undefined}
                    aria-label={aria}
                    tabIndex={tab}
                    data-step-toggle={key}
                    data-nodrag
                    onClick={() => setChoice(toggleChoice(next, choice, key))}
                  >
                    {label}
                  </button>
                )}
              </div>
              {isOpen && (
                <Entering>
                  <div
                    className="doc-plan-body"
                    id={bodyID}
                    data-step-body={key}
                  >
                    <EnterScope>{body(key)}</EnterScope>
                  </div>
                </Entering>
              )}
            </li>
          );
        })}
      </ol>
      <DraftWindow
        open={draftOpen}
        canvasID={canvasID}
        cardText={text}
        onApply={(value) => ops.setText(card.id, value)}
        onClose={(applied) => {
          draftApplied.current = applied;
          setDraftOpen(false);
        }}
        afterClose={() => {
          // The keyboard goes back where the customer was: the button that opened
          // the window, or, when the narration moved the way on (the step with the
          // button is shut), the card's main button, or the card.
          const root = doc.current;
          const target =
            (!draftApplied.current ? draftButton.current : null) ??
            root?.querySelector<HTMLElement>(
              "button[data-next-main], a[data-next-main]",
            ) ??
            draftButton.current ??
            root?.closest<HTMLElement>(".canvas-card");
          target?.focus({ preventScroll: true });
        }}
      />
      {shotCount > 0 && (more.length > 0 || auto?.state === "offer") && (
        <footer className="doc-foot doc-next">
          {/* Once there are shots the button waits in the footer, in the row 更多 is in: the open step has no room for another row. */}
          {auto?.state === "offer" && (
            <div className="doc-actions doc-auto-offer" data-nodrag>
              <AutopilotBar
                part="button"
                auto={auto}
                scriptID={card.id}
                tab={tab}
                linkShown={autoLink}
                quiet={quiet}
                onStart={ops.autoStart}
                onStop={ops.autoStop}
                component={component}
                onDownload={ops.componentDownload}
                onCancel={ops.componentCancel}
              />
            </div>
          )}
          <div className="doc-actions" data-nodrag>
            <Dropdown
              trigger={["click"]}
              placement="topRight"
              menu={{
                items: more.map((item) => ({
                  key: item.key,
                  label: item.label,
                  disabled: item.disabled,
                })),
                onClick: ({ key }) => {
                  // The keyboard stays on 更多 (a dialog the action opens gives
                  // it back there when it closes).
                  moreButton.current?.focus({ preventScroll: true });
                  more.find((item) => item.key === key)?.run();
                },
              }}
              // The menu lives outside the card: a press in it is not a press
              // on the canvas (no pan, no selection).
              popupRender={(menu) => (
                <div data-nodrag onPointerDown={(e) => e.stopPropagation()}>
                  {menu}
                </div>
              )}
            >
              <Button
                ref={moreButton}
                size="small"
                icon={<EllipsisOutlined aria-hidden="true" />}
                tabIndex={tab}
                aria-describedby={autoWhy}
                data-next-more
              >
                {t("canvas.script.more")}
              </Button>
            </Dropdown>
          </div>
        </footer>
      )}
    </div>
  );
});
