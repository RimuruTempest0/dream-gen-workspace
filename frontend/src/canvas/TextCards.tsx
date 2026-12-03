// The contents of a 文字稿 card and a 镜头 card (0.9.1). The card element itself
// (place, selection, keyboard focus) is CanvasCardView's; these draw what is
// inside it. Everything in a card is laid out at a fixed design width and the
// whole is scaled with the card (the CSS variable --s), so resizing a card
// scales its text like an image.
//
// Editing a field is a textarea that lives while the customer edits it. Every
// keystroke goes to the page (which keeps the document up to date, so a close
// in the middle of typing still saves it); the whole editing session is one
// undo step.
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Link } from "react-router-dom";
import { Button, Dropdown, Tag, Tooltip } from "antd";
import {
  CheckOutlined,
  DownOutlined,
  EditOutlined,
  EllipsisOutlined,
  FileTextOutlined,
  LoadingOutlined,
  PictureOutlined,
  PlayCircleOutlined,
  VideoCameraOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { durationText } from "../ui";
import { useI18n, type MessageKey } from "../i18n";
import { fill } from "../i18n/fill";
import type {
  CanvasFilmCard,
  CanvasScriptCard,
  CanvasShotCard,
  CanvasSplit,
  ClipState,
  ShotImageState,
} from "../api";
import { CanvasImage } from "./CanvasImage";
import { ClipPrompts } from "./ClipPrompts";
import { LinkSlot, type SlotInfo } from "./LinkSlot";
import { ShotPacing } from "./ShotPacing";
import type { Tier } from "./geometry";
import {
  IMAGES_PER_REQUEST,
  LOOK_MAX,
  SCRIPT_MAX,
  VISUAL_MAX,
  chosenClipOf,
  chosenOf,
  paceOf,
  shotCountOf,
  type Pace,
} from "./script";
import { needsPick, type MainAction, type NextStep } from "./nextStep";
import { modelTabPath } from "../modelConnections";
import type { FrameKind } from "./frame";

export type Field = "text" | "look" | "visual" | "title";

/** What a card can ask the page to do. Stable for the life of the page. */
export type CardOps = {
  startEdit: (id: string, field: Field) => void;
  change: (id: string, field: Field, value: string) => void;
  endEdit: (id: string, field: Field, escape: boolean) => void;
  split: (id: string) => void;
  /** Set the 镜头节奏 of a 文字稿 card (one undo step). */
  pace: (id: string, pace: Pace) => void;
  /** Set the 镜头数 of a 文字稿 card, 0 for none (one undo step). */
  count: (id: string, count: number) => void;
  drawScript: (id: string) => void;
  draw: (id: string, replaces?: string) => void;
  choose: (id: string, assetID: string) => void;
  // 角色图 and 参考图 slots (0.9.6)
  pickLink: (id: string) => void;
  unlink: (linkID: string) => void;
  // 片段 (0.9.2)
  makeClip: (id: string, replaces?: string) => void;
  makeClips: (scriptID: string) => void;
  chooseClip: (id: string, clipID: string) => void;
  redownload: (requestID: string) => void;
  dismissClip: (id: string, requestID: string) => void;
  captureFrame: (
    id: string,
    clipID: string,
    kind: FrameKind,
    video?: HTMLVideoElement | null,
  ) => void;
  // 成片 (0.9.3)
  makeFilm: (scriptID: string) => void;
  // 分组 (0.9.11)
  commitGroupTitle: (id: string, title: string) => void;
  filmSet: (id: string, patch: FilmPatch) => void;
  filmStart: (id: string) => void;
  filmCancel: (filmID: string) => void;
  filmMusic: (id: string) => void;
  filmChoose: (id: string, filmID: string) => void;
  filmExport: (filmID: string, kind: "mp4" | "srt") => void;
  filmReveal: (filmID: string) => void;
  filmDismiss: (id: string, filmID: string) => void;
};

/** What a 成片 card's settings can be changed to (one undo step each). */
export type FilmPatch = Partial<
  Pick<
    CanvasFilmCard,
    "transition" | "subtitles" | "musicVolume" | "musicID" | "musicName"
  >
>;

/** The clip that is playing now: starting another one stops it. */
let playing: HTMLVideoElement | null = null;

/**
 * A clip of a shot. Nothing is loaded and nothing plays until the customer asks:
 * the button becomes a player (metadata only, with controls) and starts it. Its
 * keys are the player's own (Space plays, arrows seek), never the canvas's.
 */
export function Player({
  src,
  play,
  label,
  tab,
  className = "doc-clip-video",
  buttonClass = "doc-clip-play",
  onVideoChange,
}: {
  src: string;
  play: string;
  label: string;
  tab: number;
  className?: string;
  buttonClass?: string;
  onVideoChange?: (video: HTMLVideoElement | null, ready: boolean) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  // Another video is shown: back to the button.
  useEffect(() => {
    setLoaded(false);
    onVideoChange?.(null, false);
  }, [src, onVideoChange]);
  useEffect(() => {
    if (!loaded) return;
    // The button that was pressed is gone: the keyboard goes to the player.
    video.current?.focus({ preventScroll: true });
    void video.current?.play().catch(() => {});
  }, [loaded]);
  useEffect(
    () => () => {
      if (playing === video.current) playing = null;
      onVideoChange?.(null, false);
    },
    [onVideoChange],
  );
  if (!loaded)
    return (
      <button
        type="button"
        className={buttonClass}
        data-nodrag
        tabIndex={tab}
        aria-label={play}
        onClick={() => setLoaded(true)}
      >
        <PlayCircleOutlined aria-hidden="true" />
        <span>{play}</span>
      </button>
    );
  const reportReady = (el: HTMLVideoElement) => {
    onVideoChange?.(
      el,
      el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0,
    );
  };
  return (
    <div
      className={className}
      data-nodrag
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <video
        ref={video}
        src={src}
        controls
        playsInline
        preload="metadata"
        tabIndex={tab}
        aria-label={label}
        onLoadedData={(e) => reportReady(e.currentTarget)}
        onCanPlay={(e) => reportReady(e.currentTarget)}
        onSeeked={(e) => reportReady(e.currentTarget)}
        onEmptied={() => onVideoChange?.(null, false)}
        onError={() => onVideoChange?.(null, false)}
        onPlay={(e) => {
          if (playing && playing !== e.currentTarget) playing.pause();
          playing = e.currentTarget;
        }}
        onPause={(e) => {
          if (playing === e.currentTarget) playing = null;
        }}
        onEnded={(e) => {
          if (playing === e.currentTarget) playing = null;
        }}
      />
    </div>
  );
}

/** A clip of a shot, played by Player. */
function ClipPlayer({
  clipID,
  n,
  tab,
  onVideoChange,
}: {
  clipID: string;
  n: number;
  tab: number;
  onVideoChange?: (video: HTMLVideoElement | null, ready: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <Player
      src={`/media/clip/${encodeURIComponent(clipID)}`}
      play={t("canvas.clip.play", { n })}
      label={t("canvas.clip.player", { n })}
      tab={tab}
      onVideoChange={onVideoChange}
    />
  );
}

const waitingKeys: Record<string, MessageKey> = {
  preparing: "canvas.clip.waiting.preparing",
  queued: "canvas.clip.waiting.queued",
  sending: "canvas.clip.waiting.sending",
  making: "canvas.clip.waiting.making",
  downloading: "canvas.clip.waiting.downloading",
};

/** Seconds since an ISO time, counting up once a second (its own timer). */
function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const at = Date.parse(since);
  return (
    <>{durationText(Math.max(0, Math.floor((now - (at || now)) / 1000)))}</>
  );
}

/**
 * One text field of a card: the text (clamped to a few lines) with an edit
 * button, or the textarea while it is being edited. Double-clicking the text or
 * pressing Enter on the card starts the edit too (the page handles those).
 */
export function TextField({
  id,
  field,
  label,
  editLabel,
  value,
  max,
  editing,
  required,
  placeholder,
  active,
  ops,
  lines,
  hint,
  locked,
  single,
}: {
  id: string;
  field: Field;
  label: string;
  editLabel: string;
  value: string;
  max: number;
  editing: boolean;
  /** An empty text is not kept: the field goes back to what it was. */
  required?: boolean;
  placeholder?: string;
  active: boolean;
  ops: CardOps;
  lines: number;
  hint?: string;
  /** The text cannot be edited for now (its card is about to be replaced). */
  locked?: boolean;
  /** One line: Enter ends the edit and a line break is never kept. */
  single?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const box = useRef<HTMLTextAreaElement>(null);
  const was = useRef(false);
  // The draft starts from the stored text when editing starts.
  if (editing && !was.current) {
    was.current = true;
    if (draft !== value) setDraft(value);
  }
  if (!editing && was.current) was.current = false;
  useEffect(() => {
    if (!editing) return;
    const el = box.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing]);
  const empty = required && !draft.trim();
  const onKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // Typing is the field's: none of it reaches the canvas shortcuts. Escape
    // ends the edit and puts the keyboard back on the card.
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      ops.endEdit(id, field, true);
    } else if (single && e.key === "Enter") {
      // A single line: Enter is the end of it.
      e.preventDefault();
      ops.endEdit(id, field, true);
    }
  };
  const labelId = `${id}-${field}`;
  return (
    <section className={`doc-field doc-field-${field}`}>
      <div className="doc-label">
        <span id={labelId}>{label}</span>
        {hint && <span className="doc-hint">{hint}</span>}
        {!editing && (
          <Button
            type="text"
            size="small"
            className="doc-edit"
            icon={<EditOutlined aria-hidden="true" />}
            aria-label={editLabel}
            disabled={locked}
            tabIndex={active ? 0 : -1}
            onClick={() => ops.startEdit(id, field)}
          />
        )}
      </div>
      {editing ? (
        <>
          <textarea
            ref={box}
            className={single ? "doc-input is-single" : "doc-input"}
            data-nodrag
            aria-labelledby={labelId}
            aria-invalid={empty || undefined}
            maxLength={max}
            rows={single ? 1 : undefined}
            value={draft}
            onChange={(e) => {
              const value = single
                ? e.target.value.replace(/[\r\n]+/g, " ")
                : e.target.value;
              setDraft(value);
              // An empty required text is not written: it would not save.
              if (!(required && !value.trim())) ops.change(id, field, value);
            }}
            onBlur={() => ops.endEdit(id, field, false)}
            onKeyDown={onKey}
            onKeyUp={(e) => e.stopPropagation()}
          />
          {empty && (
            <span className="doc-warn" role="alert">
              {placeholder}
            </span>
          )}
        </>
      ) : (
        <div
          className={`doc-body${value ? "" : " is-empty"}`}
          data-field={field}
          style={{ WebkitLineClamp: lines }}
        >
          {value || placeholder}
        </div>
      )}
    </section>
  );
}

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
  /** The progress and the main button (see nextStep.ts). */
  next: NextStep;
  /** Its 角色图 slot. */
  slot: SlotInfo;
  ops: CardOps;
};

export const ScriptDoc = memo(function ScriptDoc({
  card,
  editing,
  active,
  split,
  shotCount,
  canDraw,
  canClip,
  next,
  slot,
  ops,
}: ScriptProps) {
  const { t } = useI18n();
  const text = card.text ?? "";
  const tab = active ? 0 : -1;
  return (
    <div className="doc doc-script">
      <header className="doc-head">
        <span className="doc-kind">
          <FileTextOutlined aria-hidden="true" />
          {t("canvas.script.title")}
        </span>
        <span className="doc-count">
          {t("canvas.script.count", {
            count: String([...text].length),
            max: String(SCRIPT_MAX),
          })}
        </span>
      </header>
      <TextField
        id={card.id}
        field="text"
        label={t("canvas.script.title")}
        editLabel={t("canvas.script.edit")}
        value={text}
        max={SCRIPT_MAX}
        editing={editing === "text"}
        placeholder={t("canvas.script.placeholder")}
        active={active}
        ops={ops}
        lines={8}
      />
      <TextField
        id={card.id}
        field="look"
        label={t("canvas.script.look")}
        editLabel={t("canvas.script.lookEdit")}
        value={card.look ?? ""}
        max={LOOK_MAX}
        editing={editing === "look"}
        placeholder={t("canvas.script.lookEmpty")}
        active={active}
        ops={ops}
        lines={4}
      />
      <LinkSlot
        id={card.id}
        role="character"
        slot={slot}
        tab={tab}
        onAdd={ops.pickLink}
        onRemove={ops.unlink}
      />
      <ScriptNext
        id={card.id}
        text={text}
        pace={paceOf(card)}
        asked={shotCountOf(card)}
        got={card.shotGot ?? 0}
        split={split}
        shotCount={shotCount}
        canDraw={canDraw}
        canClip={canClip}
        next={next}
        tab={tab}
        ops={ops}
      />
    </div>
  );
});

/**
 * The progress of a script's way (文字稿 → 镜头 → 出图 → 片段 → 成片), what is
 * done ticked. The 文字稿 card and the 成片 card show the same one.
 */
export function NextSteps({ next }: { next: NextStep }) {
  const { t } = useI18n();
  return (
    <ol
      className="doc-steps"
      aria-label={t("canvas.next.progress")}
      data-next-progress
      data-nodrag
    >
      {next.steps.map((s) => (
        <li
          key={s.key}
          className={
            "doc-step" +
            (s.done ? " is-done" : "") +
            (s.key === next.current ? " is-current" : "")
          }
          data-step={s.key}
          data-done={s.done ? "true" : "false"}
          aria-current={s.key === next.current ? "step" : undefined}
        >
          {s.done && <CheckOutlined aria-hidden="true" />}
          {t(`canvas.next.step.${s.key}`)}
          {s.done && (
            <span className="sr-only">
              {", "}
              {t("canvas.next.stepDone")}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

type ScriptNextProps = {
  id: string;
  text: string;
  pace: Pace;
  /** The 镜头数 the script was asked to be split into (0 = none), and how many came out when that was not it. */
  asked: number;
  got: number;
  split?: CanvasSplit;
  shotCount: number;
  canDraw: boolean;
  canClip: boolean;
  next: NextStep;
  tab: number;
  ops: CardOps;
};

/** The actions under 更多, in this order (the one the main button is is left out). */
const MORE_ACTIONS: MainAction[] = ["split", "draw", "clips", "film"];

/**
 * The foot of a 文字稿 card (0.9.6): the progress (文字稿 → 镜头 → 出图 → 片段 →
 * 成片, what is done ticked), one main button for the next step (or why there is
 * none and where to go), and the other actions under 更多. It shows only what
 * nextStepOf says. The data-next-* attributes are for tests and for the 新手指引.
 */
function ScriptNext({
  id,
  text,
  pace,
  asked,
  got,
  split,
  shotCount,
  canDraw,
  canClip,
  next,
  tab,
  ops,
}: ScriptNextProps) {
  const { t } = useI18n();
  const moreButton = useRef<HTMLButtonElement>(null);
  const main = next.main;
  // A split of this script is running (the same fact nextStepOf is told).
  const running = main.kind === "busy" && main.what === "split";
  const hasText = !!next.steps.find((s) => s.key === "script")?.done;
  const shots = (list: number[]) => list.join(t("canvas.next.sep"));
  const action = main.kind === "action" ? main.action : null;
  // The words under the main button's row: how many shots, or which are left.
  const left =
    main.kind === "action" &&
    (main.action === "draw" || main.action === "clips") &&
    main.missing.length > 0 &&
    main.missing.length < shotCount
      ? t(
          main.action === "draw"
            ? "canvas.next.missingImages"
            : "canvas.next.missingClips",
          { shots: shots(main.missing) },
        )
      : shotCount > 0
        ? t("canvas.script.shots", { count: shotCount })
        : "";
  // One row per action: the words on the main button and under 更多, what it
  // does and whether it can be done now. 更多 is built from the same rows.
  const rows: Record<
    MainAction,
    { label: string; moreLabel: string; run: () => void; disabled: boolean }
  > = {
    write: {
      label: t("canvas.script.write"),
      moreLabel: t("canvas.script.write"),
      run: () => ops.startEdit(id, "text"),
      disabled: false,
    },
    split: {
      // A text with shots already is a text that was changed: they are cut again.
      label: t(shotCount > 0 ? "canvas.script.resplit" : "canvas.script.split"),
      moreLabel: t("canvas.script.resplit"),
      run: () => ops.split(id),
      disabled: running || !hasText,
    },
    draw: {
      label: t("canvas.script.drawAll"),
      moreLabel: t("canvas.script.drawMore"),
      run: () => ops.drawScript(id),
      disabled: !canDraw || running,
    },
    clips: {
      label: t("canvas.script.makeClips"),
      moreLabel: t("canvas.script.makeClips"),
      run: () => ops.makeClips(id),
      disabled: !canClip || running,
    },
    film: {
      // The 成片 card is there from the split on: the button takes to it (去拼成片)
      // until the film is made, then it is for looking at it (查看成片). Under
      // 更多 it is always 查看成片: it goes to the card, and puts one again when
      // it was deleted.
      label: t(
        next.steps.find((s) => s.key === "film")?.done
          ? "canvas.script.openFilm"
          : "canvas.script.goFilm",
      ),
      moreLabel: t("canvas.script.openFilm"),
      run: () => ops.makeFilm(id),
      disabled: running,
    },
  };
  // The other actions, without the one the main button is.
  const more = MORE_ACTIONS.filter((key) => key !== action).map((key) => ({
    key,
    label: rows[key].moreLabel,
    disabled: rows[key].disabled,
    run: rows[key].run,
  }));
  return (
    <footer className="doc-foot doc-next">
      <NextSteps next={next} />
      <ShotPacing
        pace={pace}
        text={text}
        // Not while a split runs; once the shots are there a change is asked
        // about first (splitting again loses the images and clips).
        lock={running ? "running" : null}
        done={shotCount > 0}
        tab={tab}
        onPick={(p) => ops.pace(id, p)}
        count={asked}
        got={got}
        onCount={(n) => ops.count(id, n)}
      />
      <div className="doc-status" data-nodrag>
        {left && <span>{left}</span>}
      </div>
      <div className="doc-actions" data-nodrag>
        {main.kind === "action" && action && (
          <Button
            size="small"
            type="primary"
            disabled={rows[action].disabled}
            tabIndex={tab}
            data-next-main={action}
            onClick={rows[action].run}
          >
            {rows[action].label}
          </Button>
        )}
        {main.kind === "blocked" && main.reason === "model" && (
          <Link
            className="doc-main-link"
            to={modelTabPath(main.model)}
            tabIndex={tab}
            data-next-main="model"
            data-next-model={main.model}
          >
            {t(`canvas.next.model.${main.model}`)}
          </Link>
        )}
        {main.kind === "blocked" && main.reason === "pick" && (
          <span className="doc-main-note" data-next-main="pick">
            {t("canvas.next.pick", { shots: shots(main.shots) })}
          </span>
        )}
        {main.kind === "busy" && (
          <span className="doc-main-note doc-busy" data-next-main="busy">
            <LoadingOutlined aria-hidden="true" />
            {main.what === "split" && split?.state === "running"
              ? fill(t("canvas.script.splitting"), {
                  time: <Elapsed since={split.startedAt} />,
                })
              : main.what === "clips"
                ? t("canvas.next.busyClips")
                : main.what === "images"
                  ? t("canvas.next.busyImages")
                  : fill(t("canvas.script.splitting"), { time: "" })}
          </span>
        )}
        {shotCount > 0 && more.length > 0 && (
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
              data-next-more
            >
              {t("canvas.script.more")}
            </Button>
          </Dropdown>
        )}
      </div>
    </footer>
  );
}

export type ShotProps = {
  card: CanvasShotCard;
  editing: Field | null;
  active: boolean;
  stale: boolean;
  /** The state of this shot's image requests, by request id. */
  states: Map<string, ShotImageState>;
  /** The script of this shot is being split again: the shot is about to be replaced. */
  splitting: boolean;
  tier: Tier;
  /** The canvas's 画面比例, as "9:16". */
  ratio: string;
  /** The state of this shot's clip requests, by request id. */
  clipStates: Map<string, ClipState>;
  /** The script has a shot after this one (a last frame can go to it). */
  hasNext: boolean;
  /** A last frame of this shot is being cut out now. */
  framing: boolean;
  /** Its 参考图 slot. */
  slot: SlotInfo;
  ops: CardOps;
};

function ratioCss(ratio: string) {
  const [a, b] = ratio.split(":").map(Number);
  return a > 0 && b > 0 ? `${a} / ${b}` : "9 / 16";
}

export const ShotDoc = memo(function ShotDoc({
  card,
  editing,
  active,
  stale,
  splitting,
  states,
  tier,
  ratio,
  clipStates,
  framing,
  slot,
  ops,
}: ShotProps) {
  const { t } = useI18n();
  const tab = active ? 0 : -1;
  const clips = card.clips ?? [];
  const chosenClip = chosenClipOf(card);
  const clipRequests = (card.clipRequests ?? []).map((id) => ({
    id,
    state: clipStates.get(id),
  }));
  const clipWaiting = clipRequests.filter(
    (r) => !r.state || r.state.state === "waiting",
  );
  const clipOver = clipRequests.filter(
    (r) => r.state && r.state.state !== "waiting",
  );
  // The card shows the candidate images, or the clips; it opens on the clips when it has some.
  const [view, setView] = useState<"images" | "clips">(
    clips.length > 0 || clipRequests.length > 0 ? "clips" : "images",
  );
  const [playerVideo, setPlayerVideo] = useState<HTMLVideoElement | null>(null);
  const [playerReady, setPlayerReady] = useState(false);
  const [frameMenuOpen, setFrameMenuOpen] = useState(false);
  const frameButton = useRef<HTMLButtonElement>(null);
  const handleVideoChange = useCallback(
    (video: HTMLVideoElement | null, ready: boolean) => {
      setPlayerVideo(video);
      setPlayerReady(ready);
    },
    [],
  );
  // A clip being asked for brings the card to the clips (also for "all shots").
  const clipsWaiting = clipWaiting.length > 0;
  useEffect(() => {
    if (clipsWaiting) setView("clips");
  }, [clipsWaiting]);
  const candidates = card.candidates ?? [];
  // Several pictures and none picked yet: nothing is marked as chosen, and the
  // card asks for a pick (the first picture is only what is used if none is).
  const pick = needsPick(card);
  const chosen = pick ? "" : chosenOf(card);
  const requests = (card.requests ?? []).map((id) => ({
    id,
    state: states.get(id),
  }));
  const waiting = requests.filter(
    (r) => !r.state || r.state.state === "waiting",
  );
  const failed = requests.filter((r) => r.state?.state === "failed");
  const missed = card.missed ?? 0;
  const image = tier === "thumb" ? "thumb" : "preview";
  const drawn = candidates.length > 0 || requests.length > 0 || missed > 0;
  return (
    <div className="doc doc-shot">
      <header className="doc-head">
        <span className="doc-kind">
          {t("canvas.shot.title", { n: card.order })}
        </span>
        <span className="doc-tags">
          <span className="doc-count">
            {t("canvas.shot.seconds", { n: card.seconds })}
          </span>
          {card.check && (
            <Tooltip title={t("canvas.shot.checkWhy")}>
              <Tag
                color="warning"
                className="doc-tag"
                title={t("canvas.shot.checkWhy")}
              >
                {t("canvas.shot.check")}
              </Tag>
            </Tooltip>
          )}
        </span>
      </header>
      {splitting ? (
        <p className="doc-stale" role="status">
          <WarningOutlined aria-hidden="true" />
          {t("canvas.shot.splitting")}
        </p>
      ) : (
        stale && (
          <p className="doc-stale">
            <WarningOutlined aria-hidden="true" />
            {t("canvas.shot.stale")}
          </p>
        )
      )}
      <section className="doc-field doc-field-narration">
        <div className="doc-label">
          <span>{t("canvas.shot.narration")}</span>
        </div>
        <div className="doc-body" style={{ WebkitLineClamp: 4 }}>
          {card.narration}
        </div>
      </section>
      <TextField
        id={card.id}
        field="visual"
        label={t("canvas.shot.visual")}
        editLabel={t("canvas.shot.visualEdit")}
        value={card.visual}
        max={VISUAL_MAX}
        editing={editing === "visual"}
        required
        placeholder={t("canvas.shot.visualEmpty")}
        active={active}
        ops={ops}
        lines={4}
        locked={splitting}
      />
      <LinkSlot
        id={card.id}
        role="reference"
        slot={slot}
        tab={tab}
        locked={splitting}
        onAdd={ops.pickLink}
        onRemove={ops.unlink}
      />
      <section className="doc-field doc-field-images">
        <div className="doc-label">
          <div
            className="doc-views"
            role="group"
            aria-label={t("canvas.shot.views")}
            data-nodrag
          >
            <button
              type="button"
              className="doc-view"
              aria-pressed={view === "images"}
              tabIndex={tab}
              onClick={() => setView("images")}
            >
              <PictureOutlined aria-hidden="true" />
              {t("canvas.shot.candidates")}
              {candidates.length > 0 ? ` (${candidates.length})` : ""}
            </button>
            <button
              type="button"
              className="doc-view"
              aria-pressed={view === "clips"}
              tabIndex={tab}
              onClick={() => setView("clips")}
            >
              {clipWaiting.length > 0 ? (
                <LoadingOutlined aria-hidden="true" />
              ) : (
                <VideoCameraOutlined aria-hidden="true" />
              )}
              {t("canvas.shot.clips")}
              {clips.length > 0 ? ` (${clips.length})` : ""}
            </button>
          </div>
          {pick && view === "images" && (
            <span className="doc-pick" data-pick-hint>
              {t("canvas.shot.pickHint")}
            </span>
          )}
        </div>
        {view === "clips" && (
          <div
            className="doc-clips"
            style={{ ["--ratio" as string]: ratioCss(ratio) }}
            data-nodrag
          >
            <div className="doc-clip-main">
              {chosenClip ? (
                <ClipPlayer
                  clipID={chosenClip}
                  n={clips.indexOf(chosenClip) + 1}
                  tab={tab}
                  onVideoChange={handleVideoChange}
                />
              ) : (
                <div className="doc-clip-empty">
                  <VideoCameraOutlined aria-hidden="true" />
                  <span>{t("canvas.clip.none")}</span>
                </div>
              )}
            </div>
            <div className="doc-clip-side">
              {clips.length > 0 && (
                <div
                  className="doc-clip-chips"
                  role="group"
                  aria-label={t("canvas.shot.clips")}
                >
                  {clips.map((id, i) => (
                    <button
                      key={id}
                      type="button"
                      className={`doc-clip-chip${id === chosenClip ? " is-chosen" : ""}`}
                      aria-pressed={id === chosenClip}
                      aria-label={
                        t("canvas.clip.title", { n: i + 1 }) +
                        (id === chosenClip
                          ? `, ${t("canvas.shot.chosen")}`
                          : "")
                      }
                      title={t("canvas.clip.title", { n: i + 1 })}
                      tabIndex={tab}
                      disabled={splitting}
                      onClick={() => ops.chooseClip(card.id, id)}
                    >
                      {id === chosenClip && (
                        <CheckOutlined aria-hidden="true" />
                      )}
                      {i + 1}
                    </button>
                  ))}
                </div>
              )}
              <ClipPrompts
                tab={tab}
                items={[
                  ...clips.map((id, i) => ({
                    id,
                    kind: "clip" as const,
                    n: i + 1,
                  })),
                  ...clipRequests.flatMap((r, i) =>
                    r.state &&
                    r.state.state !== "unsent" &&
                    r.state.state !== "done"
                      ? [{ id: r.id, kind: "request" as const, n: i + 1 }]
                      : [],
                  ),
                ]}
              />
              {clipWaiting.map((r) => (
                <div className="doc-clip-note is-waiting" key={r.id}>
                  <LoadingOutlined aria-hidden="true" />
                  <span>
                    {fill(
                      t(
                        waitingKeys[r.state?.stage ?? "queued"] ??
                          "canvas.clip.waiting.queued",
                      ),
                      {
                        time: r.state?.startedAt ? (
                          <Elapsed since={r.state.startedAt} />
                        ) : (
                          durationText(0)
                        ),
                      },
                    )}
                    {(r.state?.resends ?? 0) > 0 && (
                      <> {t("canvas.clip.resent", { n: r.state!.resends })}</>
                    )}
                    {r.state?.problem && (
                      <>
                        {" "}
                        {t("canvas.clip.checkProblem", {
                          reason: r.state.problem,
                        })}
                      </>
                    )}
                  </span>
                </div>
              ))}
              {clipOver.map((r) => {
                const st = r.state!;
                // Its clip is on the shot, and another attempt is still being asked about.
                if (st.state === "done")
                  return (
                    <div className="doc-clip-note is-waiting" key={r.id}>
                      <LoadingOutlined aria-hidden="true" />
                      <span>{t("canvas.clip.alsoChecking")}</span>
                    </div>
                  );
                const checking = !!st.watching && st.stage !== "downloadFailed";
                const text =
                  st.stage === "downloadFailed"
                    ? t("canvas.clip.downloadFailed", {
                        reason: st.error ?? "",
                      })
                    : st.state === "unknown"
                      ? st.resends > 0
                        ? t("canvas.clip.unknown", {
                            n: st.resends,
                            reason: st.error ?? "",
                          })
                        : t("canvas.clip.unknownNoResend", {
                            reason: st.error ?? "",
                          })
                      : t("canvas.clip.failed", { reason: st.error ?? "" });
                return (
                  <div
                    className="doc-clip-note is-failed"
                    key={r.id}
                    role="group"
                    aria-label={text}
                  >
                    <span className="doc-reason" title={text}>
                      <WarningOutlined aria-hidden="true" /> {text}
                    </span>
                    {checking && (
                      <span className="doc-reason">
                        {t("canvas.clip.stillChecking")}
                      </span>
                    )}
                    <span className="doc-clip-note-actions">
                      {checking ? null : st.stage === "downloadFailed" ? (
                        <Button
                          size="small"
                          tabIndex={tab}
                          onClick={() => ops.redownload(r.id)}
                        >
                          {t("canvas.clip.redownload")}
                        </Button>
                      ) : (
                        <Button
                          size="small"
                          tabIndex={tab}
                          disabled={splitting || clipWaiting.length > 0}
                          onClick={() => ops.makeClip(card.id, r.id)}
                        >
                          {t("canvas.shot.retry")}
                        </Button>
                      )}
                      {!checking && (
                        <Button
                          size="small"
                          type="text"
                          tabIndex={tab}
                          onClick={() => ops.dismissClip(card.id, r.id)}
                        >
                          {t("canvas.clip.dismiss")}
                        </Button>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        <div
          hidden={view !== "images"}
          className={
            "doc-thumbs" +
            (candidates.length > 2 ? " is-many" : "") +
            (candidates.length === 0 ? " is-none" : "") +
            (candidates.length > 1 && !pick ? " has-chosen" : "")
          }
          style={{ ["--ratio" as string]: ratioCss(ratio) }}
          data-nodrag
        >
          {candidates.map((id, i) => (
            <button
              key={id}
              type="button"
              className={`doc-thumb${id === chosen ? " is-chosen" : ""}`}
              aria-pressed={id === chosen}
              aria-label={
                t("canvas.shot.candidate", { n: i + 1 }) +
                (id === chosen ? `, ${t("canvas.shot.chosen")}` : "")
              }
              tabIndex={tab}
              disabled={splitting}
              onClick={() => ops.choose(card.id, id)}
            >
              <CanvasImage assetID={id} tier={image} />
              {id === chosen && (
                <span className="doc-chosen" aria-hidden="true">
                  <CheckOutlined />
                  <span className="doc-chosen-text">
                    {t("canvas.shot.chosen")}
                  </span>
                </span>
              )}
            </button>
          ))}
          {waiting.map((r) => (
            <div className="doc-thumb is-waiting" key={r.id}>
              <LoadingOutlined aria-hidden="true" />
              <span>
                {fill(t("canvas.shot.generating"), {
                  time: r.state?.startedAt ? (
                    <Elapsed since={r.state.startedAt} />
                  ) : (
                    durationText(0)
                  ),
                })}
              </span>
            </div>
          ))}
          {failed.map((r) => (
            <div className="doc-thumb is-failed" key={r.id}>
              <WarningOutlined aria-hidden="true" />
              <span className="doc-reason">
                {t("canvas.shot.failed", { reason: r.state?.error ?? "" })}
              </span>
              <Button
                size="small"
                tabIndex={tab}
                disabled={splitting}
                onClick={() => ops.draw(card.id, r.id)}
              >
                {t("canvas.shot.retry")}
              </Button>
            </div>
          ))}
          {missed > 0 && (
            <div className="doc-thumb is-failed is-missed">
              <WarningOutlined aria-hidden="true" />
              <span className="doc-reason">
                {t("canvas.shot.missed", { count: missed })}
              </span>
              <Button
                size="small"
                tabIndex={tab}
                disabled={splitting || waiting.length > 0}
                onClick={() => ops.draw(card.id)}
              >
                {t("canvas.shot.retry")}
              </Button>
            </div>
          )}
          {!drawn && (
            <div className="doc-thumb is-empty">
              <PictureOutlined aria-hidden="true" />
              <span>{t("canvas.shot.noCandidates")}</span>
            </div>
          )}
        </div>
      </section>
      <footer className="doc-foot">
        {view === "images" ? (
          <Button
            size="small"
            type={drawn ? "default" : "primary"}
            disabled={waiting.length > 0 || splitting}
            tabIndex={tab}
            onClick={() => ops.draw(card.id)}
          >
            {drawn
              ? t("canvas.shot.drawMore", { count: IMAGES_PER_REQUEST })
              : t("canvas.shot.draw")}
          </Button>
        ) : (
          <div className="doc-actions">
            <Button
              size="small"
              type={clips.length > 0 ? "default" : "primary"}
              icon={<VideoCameraOutlined aria-hidden="true" />}
              disabled={
                clipWaiting.length > 0 || splitting || candidates.length === 0
              }
              title={
                candidates.length === 0
                  ? t("canvas.clip.needsImage")
                  : undefined
              }
              tabIndex={tab}
              onClick={() => ops.makeClip(card.id)}
            >
              {clips.length > 0
                ? t("canvas.clip.makeMore")
                : t("canvas.clip.make")}
            </Button>
            <Dropdown
              trigger={["click"]}
              placement="topRight"
              open={frameMenuOpen && !!chosenClip && !framing && !splitting}
              onOpenChange={(open) => {
                if (!chosenClip || framing || splitting) return;
                setFrameMenuOpen(open);
              }}
              autoFocus
              menu={{
                items: [
                  { key: "last", label: t("canvas.clip.frameLast") },
                  { key: "first", label: t("canvas.clip.frameFirst") },
                  {
                    key: "current",
                    disabled: !playerReady,
                    label: playerReady ? (
                      t("canvas.clip.frameCurrent")
                    ) : (
                      <Tooltip
                        title={t("canvas.clip.frameCurrentHint")}
                        placement="right"
                      >
                        <span
                          className="doc-frame-disabled-item"
                          title={t("canvas.clip.frameCurrentHint")}
                        >
                          {t("canvas.clip.frameCurrent")}
                          <span className="doc-frame-hint">
                            {t("canvas.clip.frameCurrentHint")}
                          </span>
                        </span>
                      </Tooltip>
                    ),
                  },
                ],
                onClick: ({ key }) => {
                  setFrameMenuOpen(false);
                  frameButton.current?.focus({ preventScroll: true });
                  ops.captureFrame(
                    card.id,
                    chosenClip,
                    key as FrameKind,
                    playerVideo,
                  );
                },
              }}
              popupRender={(menu) => (
                <div data-nodrag onPointerDown={(e) => e.stopPropagation()}>
                  {menu}
                </div>
              )}
            >
              <Button
                ref={frameButton}
                size="small"
                disabled={!chosenClip || framing || splitting}
                loading={framing}
                title={
                  !chosenClip ? t("canvas.clip.lastFrameNoClip") : undefined
                }
                aria-haspopup="menu"
                aria-expanded={frameMenuOpen}
                tabIndex={tab}
                onKeyDown={(e) => {
                  if (
                    e.key === "ArrowDown" &&
                    !frameMenuOpen &&
                    chosenClip &&
                    !framing &&
                    !splitting
                  ) {
                    e.preventDefault();
                    setFrameMenuOpen(true);
                  }
                }}
              >
                {t("canvas.clip.captureFrame")}
                <DownOutlined className="canvas-add-caret" aria-hidden="true" />
              </Button>
            </Dropdown>
          </div>
        )}
      </footer>
    </div>
  );
});
