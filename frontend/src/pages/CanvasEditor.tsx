// The canvas editor (0.9.0): one transform layer in a viewport, image cards on
// it. Built for many cards: pan and zoom only move the layer (one setState per
// animation frame, cards are memoised and the ones far off screen are not
// rendered at all), and dragging or resizing writes straight to the card
// elements and commits one undo step when the gesture ends.
//
// Mouse: wheel zooms around the cursor; a trackpad two-finger slide (small or
// sideways wheel steps) pans and a pinch zooms (see wheelIntent); dragging the
// background, or anything while Space is held, or the middle button, pans; Shift + drag on the
// background selects a box; Shift + click adds to the selection.
// Keyboard: Tab enters the cards (one stop, then the arrow keys move between
// them); Enter or Space selects the focused card; arrow keys move the selected
// cards (Shift: farther), Ctrl + arrow moves the focus to the next card,
// Ctrl + Shift + arrow resizes the selected cards.
//
// Gestures keep their start in canvas units (not screen pixels), so zooming
// with the wheel while dragging cannot throw the maths off.
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router-dom";
import {
  App as AntApp,
  Alert,
  Button,
  Modal,
  Popover,
  Select,
  Spin,
  Tooltip,
} from "antd";
import {
  ArrowLeftOutlined,
  CheckOutlined,
  ExpandOutlined,
  FileAddOutlined,
  LoadingOutlined,
  MinusOutlined,
  PictureOutlined,
  PlusOutlined,
  QuestionCircleOutlined,
  UploadOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import {
  call,
  canvasErrorText,
  isNeedsLLM,
  type Asset,
  type Canvas,
  type CanvasCard,
  type CanvasGeneration,
  type CanvasGroupCard,
  type CanvasScriptCard,
  type CanvasImageLine,
  type CanvasModels,
  type CanvasSplit,
  type CanvasVideoLine,
  type ClipPlan,
  type ClipState,
  type ClipSubmitted,
  type Connection,
  type FilmState,
  type ImageTiming,
  type MusicFile,
  type ShotImagePlan,
  type ShotImageState,
  type ShotImageSubmitted,
} from "../api";
import {
  IMAGE_TIMING_KEY,
  ModelSelect,
  hostedLineName,
  useActions,
  useData,
} from "../ui";
import { useLicense } from "../License";
import { isVideoTrialBlocked } from "../licenseHelpers";
import { modelTabPath } from "../modelConnections";
import { useI18n, type MessageKey } from "../i18n";
import {
  ZOOM_STEP,
  cardSize,
  centerOf,
  fitView,
  focusView,
  gridStyle,
  intersects,
  isPinch,
  neighbourInDirection,
  newCardLongSide,
  pickTier,
  placeCards,
  pushZoom,
  rectFrom,
  resizeFromCorner,
  sameView,
  viewTransform,
  scaleCard,
  visibleRect,
  wheelIntent,
  zoomAround,
  type Corner,
  type Direction,
  type Rect,
  type Size,
  type Tier,
  type View,
} from "../canvas/geometry";
import {
  GROUP_DEFAULT_SIZE,
  isGroupCard,
  membersOfGroup,
  normalizeGroupTitle,
  resizeGroupFromCorner,
  resolveGroupAction,
} from "../canvas/group";
import {
  buildCopyPayload,
  classifyPasteInput,
  pasteCanvasPayload,
  pasteTextAsScript,
  type ClipboardPayload,
} from "../canvas/clipboard";
import { SelectionBar } from "../canvas/CanvasSelectionBar";
import { CanvasToolbar } from "../canvas/CanvasToolbar";
import { useElementWidth } from "../canvas/useElementWidth";
import type { SelectionBarActionId } from "../canvas/selectionBar";
import {
  amend,
  commit,
  mapAll,
  redo,
  startHistory,
  undo,
  type Doc,
  type History,
} from "../canvas/history";
import {
  loadCanvasForEditor,
  useCanvasSaver,
  type SaveState,
} from "../canvas/useCanvasSaver";
import { paintView, useZoomGlide } from "../canvas/useZoomGlide";
import { Minimap } from "../canvas/CanvasMinimap";
import { CanvasOffscreen } from "../canvas/CanvasOffscreen";
import { MINIMAP_STORAGE_KEY } from "../canvas/minimap";
import {
  isCanvasModalOpen,
  resolveBlankPointerAction,
  resolvePointerShortcut,
  type PointerMode,
  type ToolbarButtonId,
} from "../canvas/toolbar";
import {
  CanvasCardView,
  type FilmInfo,
  type ScriptInfo,
  type ShotInfo,
} from "../canvas/CanvasCardView";
import type { CardOps, Field, FilmPatch } from "../canvas/TextCards";
import type { FilmStats } from "../canvas/FilmCard";
import { scriptNextStep, type NextStep } from "../canvas/nextStep";
import { SEND_HALTED } from "../canvas/autopilot";
import {
  filmPoster,
  hasFace,
  isOverview,
  overviewFocusView,
} from "../canvas/overview";
import { useCanvasProgress } from "../canvas/RailProgress";
import {
  useAutopilot,
  type AutopilotApi,
  type SubmitOptions,
} from "../canvas/useAutopilot";
import {
  DEFAULT_MUSIC_VOLUME,
  IMAGES_PER_REQUEST,
  MAX_CARDS,
  MAX_CANDIDATES,
  MAX_CLIPS,
  MAX_SCRIPTS,
  UnsentTracker,
  addFilm,
  addFrameCard,
  addLinks,
  applySplit,
  candidateCount,
  chosenFilmOf,
  clipCount,
  dropFilm,
  filmCardOf,
  filmInProgress,
  filmShotStats,
  filmsMakingIn,
  forgetClipRequests,
  undoClipRequests,
  forgetRequests,
  isFilm,
  isScript,
  isShot,
  linkBetween,
  linkSlot,
  linkByDrop,
  linkMidpoint,
  linkTarget,
  unlink,
  mergeClipRequests,
  mergeRequestsCounted,
  newScriptCard,
  paceOf,
  clampShotCount,
  shotCountOf,
  nextShotOf,
  ownStates,
  pendingClipRequests,
  pendingFilms,
  pendingRequests,
  placeFrameCard,
  recordClipRequests,
  safeExportFilename,
  recordRequests,
  removeCards,
  SCRIPT_SIZE,
  scriptFootprint,
  newScriptSpot,
  takenSpace,
  shotsMaking,
  shotsHoldingClips,
  shotsMakingClips,
  shotsOf,
  splitFits,
  splitStatus,
  staleScripts,
  stillMaking,
  stillMakingClip,
  shotIdsWhere,
  latestRequestFailed,
  stillMakingFilm,
  hostedVideoModels,
  resolutionsFor,
  updateStates,
  VOICES,
  withDependents,
  withSplitSettings,
  withFilmCard,
  yuan,
  type LinkRole,
  type Pace,
} from "../canvas/script";
import { AssetPicker } from "../canvas/AssetPicker";
import {
  GenerateImageDialog,
  type GenerateAnswer,
} from "../canvas/GenerateImageDialog";
import { GenerationSlot } from "../canvas/GenerationSlot";
import { useArrange } from "../canvas/useArrange";
import {
  MAX_GENERATIONS,
  addMade,
  generationProblem,
  mergeGenerations,
  openSlots,
  pendingGenerationIds,
  reserveSlots,
  retryCount,
  reuseSlots,
} from "../canvas/generate";
import { LinkPicker, type LinkPick } from "../canvas/LinkPicker";
import type { SlotInfo } from "../canvas/LinkSlot";
import { CanvasTipLayer, useCanvasTips } from "../canvas/CanvasTipLayer";
import { CanvasTourLayer, useCanvasTour } from "../canvas/CanvasTour";
import { TOUR_BUBBLE, revealView } from "../canvas/tour";
import {
  captureClipFrame,
  captureVideoFrame,
  type FrameKind,
} from "../canvas/frame";

const NO_ASSETS = new Set<string>();
const NO_IDS: string[] = [];

/** The program is asked to forget a split job (its result is on the canvas and saved, or was shown). */
const dismissSplit = (id: string) =>
  void call("DismissSplit", id).catch(() => {});

/** Screen pixels around the viewport in which cards are still rendered. */
const CULL_MARGIN = 480;
/** A press must move this far (screen pixels) to count as a drag. */
const DRAG_SLOP = 3;
/** The zoom must rest this long before cards ask for another image size. */
const SETTLE_MS = 180;
const NUDGE_MERGE_MS = 700;
/** Two presses on the same text this close together open it for editing. */
const DOUBLE_CLICK_MS = 450;
/** How often the page asks for finished split jobs and images (events come sooner). */
const POLL_MS = 4000;
/** An event of the queue is followed by one look-up after this quiet time (many come in a row). */
const EVENT_QUIET_MS = 400;
/** The 画面比例 a canvas can be set to. */
const RATIOS = ["9:16", "16:9", "1:1", "3:4", "4:3"] as const;
/** Keyboard resizing: one press makes the selected cards this much bigger. */
const KEY_SCALE = 1.1;
/** The editor is narrower than this (pixels): icon-only buttons, hints in a popover. */
const NARROW = 1000;
/** What the page assumes about the models until it has been told. */
const ALL_MODELS: CanvasModels = { llm: true, image: true, video: true };
/** The screen reader hears a finished save this long after the last change. */
const SAVED_QUIET_MS = 1500;
/** And the number of selected cards this long after the selection settled. */
const SELECTION_QUIET_MS = 300;

// ---- the page: loads the canvas, then hands it to the editor -----------------

export function CanvasEditor() {
  const { t } = useI18n();
  const { id = "" } = useParams();
  const [canvas, setCanvas] = useState<Canvas | null>(null);
  const [error, setError] = useState("");
  // Loading another version (after a conflict) mounts the editor afresh.
  const [mount, setMount] = useState(0);
  useEffect(() => {
    let dead = false;
    setCanvas(null);
    setError("");
    // An earlier visit's save may still be running: wait for it, so its own
    // result is not taken for a change made elsewhere.
    loadCanvasForEditor(id).then(
      (c) => !dead && setCanvas(c),
      (e) => !dead && setError(canvasErrorText(e)),
    );
    return () => {
      dead = true;
    };
  }, [id]);
  if (error)
    return (
      <div className="canvas-state">
        <Alert
          type="error"
          showIcon
          message={t("canvas.loadFailed")}
          description={error}
          action={
            <Link to="/canvas">
              <Button>{t("canvas.back")}</Button>
            </Link>
          }
        />
      </div>
    );
  if (!canvas)
    return (
      <div className="canvas-state">
        {/* The tip is drawn only around something (antd 5). */}
        <Spin tip={t("ui.data.loading")}>
          <div className="canvas-loading" />
        </Spin>
      </div>
    );
  return (
    <Editor
      key={`${canvas.id}:${mount}`}
      initial={canvas}
      onReload={(latest) => {
        setCanvas(latest);
        setMount((n) => n + 1);
      }}
    />
  );
}

// ---- small parts that must not re-render while the view moves -----------------
// They read the language through useI18n, so a switch renders them again.

function MinimapIcon() {
  return (
    <span className="anticon" aria-hidden="true">
      <svg
        width="1em"
        height="1em"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="2" y="3" width="12" height="10" rx="1.6" />
        <rect x="4.5" y="5.5" width="4.5" height="3.5" rx="0.6" />
      </svg>
    </span>
  );
}

const SaveStatus = memo(function SaveStatus({
  state,
  onRetry,
}: {
  state: SaveState;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  const icon =
    state === "saving" ? (
      <LoadingOutlined aria-hidden="true" />
    ) : state === "saved" ? (
      <CheckOutlined aria-hidden="true" />
    ) : state === "failed" || state === "conflict" ? (
      <WarningOutlined aria-hidden="true" />
    ) : null;
  // Not a live region: it changes on every pan. What the screen reader hears is
  // in SaveAnnouncement.
  return (
    <span className={`canvas-status is-${state}`}>
      {icon}
      <span>{t(`canvas.status.${state}`)}</span>
      {state === "failed" && (
        <Button type="link" size="small" onClick={onRetry}>
          {t("canvas.status.retry")}
        </Button>
      )}
    </span>
  );
});

/**
 * What a screen reader is told about saving: a failure at once, and "saved" once
 * after a burst of changes (not "changes / saving / saved" for every pan).
 */
function SaveAnnouncement({
  state,
  reason,
}: {
  state: SaveState;
  reason: string;
}) {
  const { t } = useI18n();
  const [said, setSaid] = useState<"" | "saved" | "failed" | "conflict">("");
  const changed = useRef(false);
  useEffect(() => {
    if (state === "failed" || state === "conflict") {
      changed.current = true;
      setSaid(state);
      return;
    }
    if (state !== "saved") {
      changed.current = true;
      setSaid("");
      return;
    }
    if (!changed.current) return;
    const id = window.setTimeout(() => {
      changed.current = false;
      setSaid("saved");
    }, SAVED_QUIET_MS);
    return () => window.clearTimeout(id);
  }, [state]);
  return (
    <div className="sr-only" role="status" aria-live="polite">
      {said ? t(`canvas.status.${said}`) : ""}
      {said === "failed" && reason ? ` ${reason}` : ""}
    </div>
  );
}

/** The number of selected cards, said after the selection has settled. */
function SelectionAnnouncement({
  count,
  holding,
}: {
  count: number;
  /** A box is being drawn: the selection changes with every move. */
  holding: boolean;
}) {
  const { t } = useI18n();
  const [said, setSaid] = useState(count);
  useEffect(() => {
    if (holding) return;
    const id = window.setTimeout(() => setSaid(count), SELECTION_QUIET_MS);
    return () => window.clearTimeout(id);
  }, [count, holding]);
  return (
    <div className="sr-only" aria-live="polite">
      {said
        ? t(said === 1 ? "canvas.selection.one" : "canvas.selection", {
            count: said,
          })
        : ""}
    </div>
  );
}

const ZoomControls = memo(function ZoomControls({
  wrapRef,
  percent,
  help,
  minimapCollapsed,
  onToggleMinimap,
  onOut,
  onIn,
  onFit,
  onReset,
}: {
  wrapRef?: React.Ref<HTMLDivElement>;
  percent: number;
  help: ReactNode;
  minimapCollapsed: boolean;
  onToggleMinimap: () => void;
  onOut: () => void;
  onIn: () => void;
  onFit: () => void;
  onReset: () => void;
}) {
  const { t } = useI18n();
  const minimapLabel = t(
    minimapCollapsed ? "canvas.minimap.show" : "canvas.minimap.hide",
  );
  return (
    <div
      ref={wrapRef}
      className="canvas-zoom"
      role="group"
      aria-label={t("canvas.zoom.group")}
    >
      <Tooltip title={t("canvas.zoom.out")}>
        <Button
          type="text"
          icon={<MinusOutlined aria-hidden="true" />}
          aria-label={t("canvas.zoom.out")}
          onClick={onOut}
        />
      </Tooltip>
      <Tooltip title={t("canvas.zoom.resetAt", { percent: `${percent}%` })}>
        <Button
          type="text"
          className="canvas-zoom-level"
          aria-label={t("canvas.zoom.resetAt", { percent: `${percent}%` })}
          onClick={onReset}
        >
          {percent}%
        </Button>
      </Tooltip>
      <Tooltip title={t("canvas.zoom.in")}>
        <Button
          type="text"
          icon={<PlusOutlined aria-hidden="true" />}
          aria-label={t("canvas.zoom.in")}
          onClick={onIn}
        />
      </Tooltip>
      <span className="canvas-zoom-sep" aria-hidden="true" />
      <Tooltip title={t("canvas.zoom.fit")}>
        <Button
          type="text"
          icon={<ExpandOutlined aria-hidden="true" />}
          aria-label={t("canvas.zoom.fit")}
          onClick={onFit}
        />
      </Tooltip>
      <Tooltip title={minimapLabel}>
        <Button
          type="text"
          className={
            "canvas-minimap-toggle" + (!minimapCollapsed ? " is-active" : "")
          }
          icon={<MinimapIcon />}
          aria-label={minimapLabel}
          aria-pressed={!minimapCollapsed}
          onClick={onToggleMinimap}
        />
      </Tooltip>
      {help}
    </div>
  );
});

/** The shortcuts, as a list (beside the canvas, or in the "?" popover). */
function Shortcuts({ className }: { className?: string }) {
  const { t } = useI18n();
  return (
    <ul className={className} aria-label={t("canvas.hint.label")}>
      <li>{t("canvas.hint.mode")}</li>
      <li>{t("canvas.hint.zoom")}</li>
      <li>{t("canvas.hint.pan")}</li>
      <li>{t("canvas.hint.box")}</li>
      <li>{t("canvas.hint.focus")}</li>
      <li>{t("canvas.hint.move")}</li>
      <li>{t("canvas.hint.edit")}</li>
      <li>{t("canvas.hint.delete")}</li>
    </ul>
  );
}

// ---- gestures ------------------------------------------------------------------

type Pt = { x: number; y: number };
// The card an image being dragged would link to: its role, and whether Alt is
// down (the target is lit up) or not yet (it only says how).
type LinkHint = { id: string; role: LinkRole; armed: boolean };
// Every gesture keeps where it started in canvas units (wx, wy) and the screen
// point it started at (sx, sy, only for the DRAG_SLOP test), and the last pointer
// position, so a zoom in the middle of it can be applied again.
type Gesture =
  | {
      kind: "pan";
      sx: number;
      sy: number;
      wx: number;
      wy: number;
      last: Pt;
      moved: boolean;
      clearOnClick: boolean;
    }
  | {
      kind: "drag";
      sx: number;
      sy: number;
      wx: number;
      wy: number;
      last: Pt;
      ids: string[];
      origin: Map<string, Pt>;
      moved: boolean;
      dx: number;
      dy: number;
      // Alt is down: letting go over a script or shot links the image.
      alt: boolean;
      // A click without a drag: toggle this card off / keep only this card.
      toggleOff?: string;
      only?: string;
      // The second press of a double press on a face: let go without a drag, the
      // view goes to this card.
      zoomTo?: string;
    }
  | {
      kind: "resize";
      sx: number;
      sy: number;
      last: Pt;
      id: string;
      corner: Corner;
      start: Rect;
      now: Rect;
      // Pointer to corner, in canvas units: the card does not jump to the pointer.
      grab: Pt;
      began: boolean;
      free: boolean;
    }
  | {
      kind: "box";
      sx: number;
      sy: number;
      wx: number;
      wy: number;
      last: Pt;
      base: Set<string>;
      moved: boolean;
      clearOnClick: boolean;
    };

const same = (a: Set<string>, b: Set<string>) =>
  a.size === b.size && [...a].every((x) => b.has(x));

const sameRect = (a: Rect, b: Rect) =>
  a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

const cornerOf = (r: Rect, c: Corner): Pt => ({
  x: c === "nw" || c === "sw" ? r.x : r.x + r.w,
  y: c === "nw" || c === "ne" ? r.y : r.y + r.h,
});

function Editor({
  initial,
  onReload,
}: {
  initial: Canvas;
  onReload: (latest: Canvas) => void;
}) {
  const { t, lang } = useI18n();
  const nav = useNavigate();
  const { notification } = AntApp.useApp();
  const actions = useActions();
  const license = useLicense().data;

  // The document: cards and links, with undo history. The viewport is separate.
  const hist = useRef<History>(
    startHistory({ cards: initial.cards, links: initial.links }),
  );
  const [doc, setDoc] = useState<Doc>(hist.current.present);
  const [steps, setSteps] = useState({ undo: false, redo: false });
  const view = useRef<View>({ ...initial.viewport });
  const [shown, setShown] = useState<View>(view.current);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  // Zoom at rest: cards pick their image size from it, not from the zoom in motion.
  const [rest, setRest] = useState(view.current.k);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pointerMode, setPointerMode] = useState<PointerMode>("hand");
  const pointerModeRef = useRef<PointerMode>("hand");
  pointerModeRef.current = pointerMode;
  const [panMode, setPanMode] = useState(false);
  const [gesturing, setGesturing] = useState<
    "" | "pan" | "drag" | "resize" | "box"
  >("");
  const [viewportMoving, setViewportMoving] = useState(false);
  const [picker, setPicker] = useState(false);
  // 生成图片: the window (with the assets of the image cards that were selected
  // when it opened) and the requests under way, which are kept with the canvas but
  // not in the undo history (a picture that was paid for is never taken back).
  // `again` is the request that did not come, when the window asks for it again.
  const [genDialog, setGenDialog] = useState<{
    selected: string[];
    again?: CanvasGeneration;
  } | null>(null);
  const [generations, setGenerationsState] = useState<CanvasGeneration[]>(
    initial.generations ?? [],
  );
  const gensRef = useRef(generations);
  // The requests the program says were never sent (and the page believes it).
  const [unsentGens, setUnsentGens] = useState<string[]>([]);
  // The card whose 角色图 / 参考图 slot is being filled (its picker is open).
  const [slotTarget, setSlotTarget] = useState<string | null>(null);
  // The card the keyboard is on (the one stop of the cards in the Tab order).
  const [focusId, setFocusId] = useState("");
  // Leaving with unsaved changes: the question.
  const [asking, setAsking] = useState(false);
  // The canvas's 出图设置 and 画面比例 (kept with the canvas, not in the undo history).
  const [line, setLine] = useState({
    connectionID: initial.imageConnectionID ?? "",
    model: initial.imageModel ?? "",
    ratio: initial.ratio,
    videoConnectionID: initial.videoConnectionID ?? "",
    videoModel: initial.videoModel ?? "",
    videoResolution: initial.videoResolution ?? "",
    voice: (initial.voice ?? "") as "" | "female" | "male",
  });
  const lineRef = useRef(line);
  lineRef.current = line;
  const [settings, setSettings] = useState<null | typeof line>(null);
  const [videoLine, setVideoLine] = useState<CanvasVideoLine | null>(null);
  const videoHosted = !!videoLine?.hosted;
  const videoReady = !!videoLine?.ready;
  // The text being edited, and the key of the undo step the edit is.
  const [editing, setEditing] = useState<{ id: string; field: Field } | null>(
    null,
  );
  const editSession = useRef("");
  // Where a press on a text was last, for the double press that opens it.
  const lastDown = useRef<{ id: string; field: Field; at: number } | null>(
    null,
  );
  // Split jobs that are running, the state of the image requests on the shots,
  // and what the screen reader is told about them.
  const [splits, setSplits] = useState<Map<string, CanvasSplit>>(new Map());
  const [imageStates, setImageStates] = useState<Map<string, ShotImageState>>(
    new Map(),
  );
  const imageStatesRef = useRef(imageStates);
  imageStatesRef.current = imageStates;
  const splitsRef = useRef(splits);
  splitsRef.current = splits;
  const sending = useRef(new Set<string>());
  // The same for the 片段: states of the clip requests, the requests being sent,
  // the shots whose last frame is being cut out.
  const [clipStates, setClipStates] = useState<Map<string, ClipState>>(
    new Map(),
  );
  const clipStatesRef = useRef(clipStates);
  clipStatesRef.current = clipStates;
  const clipSending = useRef(new Set<string>());
  const clipTracker = useRef(new UnsentTracker());
  const clipPolls = useRef({ asked: 0, applied: 0, failed: 0 });
  const [clipPollError, setClipPollError] = useState("");
  const [framing, setFraming] = useState<Set<string>>(new Set());
  // 成片: the states of the films written on the 成片 cards.
  const [filmStates, setFilmStates] = useState<Map<string, FilmState>>(
    new Map(),
  );
  const filmStatesRef = useRef(filmStates);
  filmStatesRef.current = filmStates;
  const filmStarting = useRef(new Set<string>());
  const [hasFFmpeg, setHasFFmpeg] = useState(true);
  // Which "unsent" answers can be believed (see UnsentTracker), and the order of
  // the answers to the look-ups of images (one that was overtaken is dropped).
  const tracker = useRef(new UnsentTracker());
  const polls = useRef({ asked: 0, applied: 0, failed: 0 });
  const [pollError, setPollError] = useState("");
  const appliedSplits = useRef(new Set<string>());
  // Split jobs whose shots are on the canvas, to be forgotten once that is saved.
  const toDismiss = useRef(new Set<string>());
  const [announcement, setAnnouncement] = useState("");
  // 一键做成视频 (0.9.15): what the split result handler tells the driver.
  const autoRef = useRef<AutopilotApi | null>(null);
  // 0.9.6: the 新手指引 tour, and the one-time tips, which keep quiet while the
  // tour is on screen (no tip appears then and none stays).
  const tourWalk = useCanvasTour(
    initial.id,
    doc.cards,
    initial.cards.length === 0,
    editing,
  );
  const tour = tourWalk.tour;
  const tourRef = useRef(tour);
  tourRef.current = tour;
  const replayTour = tourWalk.replay;
  const [helpOpen, setHelpOpen] = useState(false);
  const tipsSuppressed = tour !== null;
  const tips = useCanvasTips(tipsSuppressed);
  // The card the pointer is over: it shows its border and resize handles.
  const [hoverId, setHoverId] = useState("");
  // 0.9.15: the faces of zoomed-out cards (canvas/overview.ts). Whether they were
  // on at the last render (the zoom threshold has a little hysteresis), the card
  // that holds the keyboard inside one of its fields (it keeps its full body), the
  // cards with a video playing (they keep it too), and the two presses of a
  // double press on a face.
  const zoomedOut = useRef(false);
  const [heldId, setHeldId] = useState("");
  const [playing, setPlaying] = useState<ReadonlySet<string>>(new Set());
  const lastFace = useRef<{ id: string; at: number } | null>(null);

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const boxEl = useRef<HTMLDivElement>(null);
  const cardEls = useRef(new Map<string, HTMLElement>());
  const tiers = useRef(new Map<string, Tier>());
  const gesture = useRef<Gesture | null>(null);
  const space = useRef(false);
  const [linkHint, setLinkHint] = useState<LinkHint | null>(null);
  const hintRef = useRef<LinkHint | null>(null);
  const live = useRef({
    doc,
    selected,
    size,
    picker: false,
    conflict: false,
    asking: false,
    settings: false,
  });
  // 生成设置 and 生成图片 open after a wait (the canvas is saved, the program is
  // asked): until the window is drawn the keys are not the cards'.
  const opening = useRef(false);
  const nudged = useRef({ at: 0, key: "" });
  const wantFocus = useRef("");
  const focusRef = useRef(focusId);
  focusRef.current = focusId;
  const frame = useRef(0);
  const settle = useRef<number | undefined>(undefined);

  const saver = useCanvasSaver(initial, () => ({
    viewport: view.current,
    cards: hist.current.present.cards,
    links: hist.current.present.links,
    ratio: lineRef.current.ratio,
    imageConnectionID: lineRef.current.connectionID,
    imageModel: lineRef.current.model,
    videoConnectionID: lineRef.current.videoConnectionID,
    videoModel: lineRef.current.videoModel,
    videoResolution: lineRef.current.videoResolution,
    voice: lineRef.current.voice as Canvas["voice"],
    generations: gensRef.current,
  }));
  const saverRef = useRef(saver);
  saverRef.current = saver;
  const setGenerations = useCallback(
    (next: CanvasGeneration[]) => {
      gensRef.current = next;
      setGenerationsState(next);
      saver.markDirty();
    },
    [saver.markDirty],
  );
  const conflict = saver.state === "conflict";
  live.current = {
    doc,
    selected,
    size,
    picker: picker || slotTarget !== null || genDialog !== null,
    conflict,
    asking,
    settings: settings !== null,
  };
  const narrow = size.w > 0 && size.w <= NARROW;

  // ---- leaving the page ----
  // Rail clicks, the back button and the browser's own back all go through the
  // router, which asks here first: with unsaved changes the page stays, saves,
  // and goes only when that worked. When it did not, the customer is asked.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      saver.unsaved() && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    let dead = false;
    void saver.flush().then((end) => {
      if (dead) return;
      if (end === "saved") blocker.proceed();
      else setAsking(true);
    });
    return () => {
      dead = true;
    };
  }, [blocker.state]);
  const stay = () => {
    setAsking(false);
    if (blocker.state === "blocked") blocker.reset();
  };
  const leaveAnyway = () => {
    saver.discard();
    setAsking(false);
    if (blocker.state === "blocked") blocker.proceed();
  };

  // ---- viewport: one frame, one state update ----
  /** The zoom is on the move: the image sizes wait until it has rested. */
  const armSettle = useCallback(() => {
    setViewportMoving(true);
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => {
      setViewportMoving(false);
      setRest(view.current.k);
    }, SETTLE_MS);
  }, []);
  const showView = useCallback(() => {
    if (!frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        setShown(view.current);
      });
    armSettle();
  }, [armSettle]);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      window.clearTimeout(settle.current);
    },
    [],
  );
  const putView = useCallback(
    (next: View) => {
      // Nothing moved (the wheel at a zoom limit): nothing to save.
      if (sameView(view.current, next)) return;
      view.current = next;
      // The layer is where the view says in the same frame as the move (a pinch
      // or a slide takes effect at once); the page's state follows.
      paintView(layer.current, stage.current, next);
      showView();
      saver.markDirty();
    },
    [showView, saver.markDirty],
  );
  // ---- zoom glide (0.9.8; frontend/src/canvas/useZoomGlide.ts) ----
  // The wheel, the buttons, the keys and the percentage glide to a target view.
  // A pinch, a slide, a drag and every other move go through moveView, which
  // stops the glide where it is. A glide frame only moves the layer; the view
  // state and the saved view follow, and the image sizes after the zoom rests.
  const { glideTo, moveView, stopGlide, glideBase } = useZoomGlide({
    view,
    layer,
    stage,
    putView,
    moved: useCallback(() => {
      armSettle();
      saver.markDirty();
    }, [armSettle, saver.markDirty]),
    commit: useCallback(() => setShown(view.current), []),
  });

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---- pointer positions ----
  const point = (e: { clientX: number; clientY: number }): Pt => {
    const r = stage.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const world = (p: Pt): Pt => ({
    x: (p.x - view.current.x) / view.current.k,
    y: (p.y - view.current.y) / view.current.k,
  });
  const screenOf = (w: Pt): Pt => ({
    x: w.x * view.current.k + view.current.x,
    y: w.y * view.current.k + view.current.y,
  });

  // The wheel listener is native: React's is passive and could not stop the page.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // A text being edited scrolls by itself.
      if (!e.ctrlKey && (e.target as Element).closest?.("textarea")) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const v = view.current;
      const intent = wheelIntent({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaMode: e.deltaMode,
        ctrl: e.ctrlKey,
      });
      if (intent.kind === "pan") {
        // A trackpad slide: the canvas follows the fingers.
        moveView({ x: v.x - intent.dx, y: v.y - intent.dy, k: v.k });
      } else if (isPinch(e.deltaY, e.deltaMode, e.ctrlKey) || gesture.current) {
        // A pinch follows the fingers at once, and so does a wheel step in the
        // middle of a drag (the dragged thing is held to the pointer).
        moveView(
          zoomAround(
            v,
            v.k * intent.factor,
            e.clientX - r.left,
            e.clientY - r.top,
          ),
        );
      } else {
        // A wheel step glides: the target moves on from where the last one
        // was heading, with the point under the cursor staying under it.
        glideTo(
          pushZoom(
            v,
            glideBase(),
            intent.factor,
            e.clientX - r.left,
            e.clientY - r.top,
          ),
        );
      }
      // A gesture in progress follows the new view from its canvas-unit start.
      // A background pan dragged while sliding has no start to keep any more
      // (applying it would snap the slide back): it goes on from here.
      const g = gesture.current;
      if (g?.kind === "pan" && intent.kind === "pan") {
        const k = view.current.k;
        g.wx = (g.last.x - view.current.x) / k;
        g.wy = (g.last.y - view.current.y) / k;
      } else if (g) applyGesture(g, g.last);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [moveView, glideTo]);

  // ---- document changes ----
  const select = useCallback((next: Set<string>) => {
    live.current.selected = next;
    setSelected(next);
  }, []);
  const apply = useCallback(
    // `byHistory`: a step undone or redone, not a card the customer adds (that
    // is the moment of the first-card tip).
    (h: History, byHistory = false) => {
      const before = hist.current.present.cards.length;
      hist.current = h;
      const lead = h.present.cards[0];
      if (!byHistory)
        tips.cardsChanged(
          before,
          h.present.cards.length,
          lead ? { x: lead.x, y: lead.y, w: lead.w, h: lead.h } : null,
        );
      setDoc(h.present);
      setSteps({ undo: h.past.length > 0, redo: h.future.length > 0 });
      saver.markDirty();
    },
    [saver.markDirty, tips.cardsChanged],
  );
  const change = useCallback(
    (next: Doc) => {
      nudged.current = { at: 0, key: "" };
      apply(commit(hist.current, next));
    },
    [apply],
  );
  const dropMissing = (h: History) => {
    const ids = new Set(h.present.cards.map((c) => c.id));
    const keep = new Set(
      [...live.current.selected].filter((id) => ids.has(id)),
    );
    if (!same(keep, live.current.selected)) select(keep);
  };
  // A step that would take away a shot that holds a clip request still alive
  // would leave a paid clip with nowhere to go: it is refused.
  const refusesClips = (h: History) => {
    const keep = new Set(h.present.cards.map((c) => c.id));
    const lost = shotsHoldingClips(
      hist.current.present.cards,
      clipStatesRef.current,
    ).filter((c) => !keep.has(c.id)).length;
    if (lost > 0)
      notification.warning({
        message: t("canvas.clips.busyUndo", { count: lost }),
        duration: 8,
      });
    // And a 成片 card whose film is being made would be left without a card.
    const gone = new Set(
      hist.current.present.cards
        .filter((c) => !keep.has(c.id))
        .map((c) => c.id),
    );
    const films = filmsMakingIn(
      hist.current.present.cards,
      gone,
      filmStatesRef.current,
    ).length;
    if (films > 0 && lost === 0)
      notification.warning({
        message: t("canvas.film.busyUndo", { count: films }),
        duration: 8,
      });
    return lost > 0 || films > 0;
  };
  const doUndo = useCallback(() => {
    const h = undo(hist.current);
    if (h === hist.current || refusesClips(h)) return;
    apply(h, true);
    dropMissing(h);
  }, [apply]);
  const doRedo = useCallback(() => {
    const h = redo(hist.current);
    if (h === hist.current || refusesClips(h)) return;
    apply(h, true);
    dropMissing(h);
  }, [apply]);
  const removeSelected = useCallback(() => {
    const ids = live.current.selected;
    if (!ids.size) return;
    // A clip being made (and paid for) has to land on its shot: shots that wait
    // for one are not deleted, nor the script they belong to.
    const going = withDependents(hist.current.present.cards, ids);
    const waiting = hist.current.present.cards.filter(
      (c) =>
        c.kind === "shot" &&
        going.has(c.id) &&
        (c.clipRequests ?? []).some((r) =>
          stillMakingClip(clipStatesRef.current, r),
        ),
    ).length;
    if (waiting > 0) {
      notification.warning({
        message: t("canvas.clips.busyDelete", { count: waiting }),
        duration: 8,
      });
      return;
    }
    // A film that is being made has to land on its card: the card (and its
    // script) stay until it is over.
    const making = filmsMakingIn(
      hist.current.present.cards,
      going,
      filmStatesRef.current,
    ).length;
    if (making > 0) {
      notification.warning({
        message: t("canvas.film.busyDelete", { count: making }),
        duration: 8,
      });
      return;
    }
    // A script takes its shots and its final video with it (neither can be saved without it).
    change(removeCards(hist.current.present, ids));
    select(new Set());
  }, [change, select, notification, t]);

  const clipboardRef = useRef<ClipboardPayload | null>(null);

  const copySelected = useCallback(() => {
    const d = hist.current.present;
    const res = buildCopyPayload(d.cards, d.links, live.current.selected);
    if (res.kind === "empty") return;
    if (res.kind === "refused") {
      notification.warning({
        message: t("canvas.clipboard.cannotCopyDependent"),
      });
      return;
    }
    clipboardRef.current = res.payload;
    navigator.clipboard?.writeText?.(res.payload.marker).catch(() => {});
    if (res.skippedCount > 0) {
      notification.info({
        message: t("canvas.clipboard.copiedSkipped", {
          count: res.skippedCount,
        }),
      });
    } else {
      setAnnouncement(
        t("canvas.clipboard.copied", { count: res.payload.cards.length }),
      );
    }
  }, [notification, t]);

  /** New image cards for works, placed around the middle of the view. */
  const imageCardsFor = useCallback(
    (assets: Asset[], existing: CanvasCard[]): CanvasCard[] => {
      const v = view.current;
      const area = live.current.size;
      const long = newCardLongSide(v.k);
      const sizes = assets.map((a) => cardSize(a.width, a.height, long));
      const spots = placeCards(
        sizes,
        centerOf(v, area),
        existing,
        Math.max(long * 2, (area.w / v.k) * 0.8),
      );
      return assets.map((a, i) => ({
        id: crypto.randomUUID(),
        kind: "image",
        x: spots[i].x,
        y: spots[i].y,
        w: sizes[i].w,
        h: sizes[i].h,
        assetID: a.id,
      }));
    },
    [],
  );
  /** The canvas is full: no more cards (the one message every way of adding a card gives). */
  const warnCardsMax = useCallback(
    () =>
      notification.warning({
        message: t("canvas.cardsMax", { max: MAX_CARDS }),
      }),
    [notification, t],
  );
  const addAssets = useCallback(
    (assets: Asset[]) => {
      if (!assets.length) return;
      const d = hist.current.present;
      if (d.cards.length + assets.length > MAX_CARDS) return warnCardsMax();
      const added = imageCardsFor(assets, d.cards);
      change({ ...d, cards: [...d.cards, ...added] });
      select(new Set(added.map((c) => c.id)));
    },
    [change, select, warnCardsMax, imageCardsFor],
  );

  const pasteFromPayload = useCallback(
    (payload: ClipboardPayload) => {
      const res = pasteCanvasPayload(hist.current.present, payload, () =>
        crypto.randomUUID(),
      );
      if (!res.ok) {
        if (res.reason === "cards-max") warnCardsMax();
        else if (res.reason === "scripts-max") {
          notification.warning({
            message: t("canvas.scriptsMax", { max: MAX_SCRIPTS }),
          });
        }
        return;
      }
      clipboardRef.current = { ...payload, pasteCount: res.nextPasteCount };
      change(res.doc);
      select(new Set(res.addedIds));
    },
    [change, notification, select, t, warnCardsMax],
  );

  const pastePlainText = useCallback(
    (text: string) => {
      const d = hist.current.present;
      const v = view.current;
      const area = live.current.size;
      const mid = centerOf(v, area);
      const [spot] = placeCards(
        [SCRIPT_SIZE],
        mid,
        takenSpace(d.cards, lineRef.current.ratio),
        SCRIPT_SIZE.w * 2,
      );
      const res = pasteTextAsScript(d, text, spot, () => crypto.randomUUID());
      if (!res.ok) {
        if (res.reason === "text-too-long") {
          notification.warning({
            message: t("canvas.clipboard.textTooLong", {
              length: res.length,
              max: res.max,
            }),
          });
        } else if (res.reason === "scripts-max") {
          notification.warning({
            message: t("canvas.scriptsMax", { max: MAX_SCRIPTS }),
          });
        } else if (res.reason === "cards-max") {
          warnCardsMax();
        }
        return;
      }
      change(res.doc);
      select(new Set([res.addedId]));
    },
    [change, notification, select, t, warnCardsMax],
  );

  const pasteImageFile = useCallback(
    async (file: File) => {
      if (hist.current.present.cards.length + 1 > MAX_CARDS) {
        warnCardsMax();
        return;
      }
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () =>
            typeof reader.result === "string"
              ? resolve(reader.result)
              : reject(new Error("unreadable"));
          reader.onerror = () =>
            reject(reader.error ?? new Error("unreadable"));
          reader.readAsDataURL(file);
        });
        const asset = await call<Asset>(
          "ImportCanvasImage",
          initial.id,
          file.name || "clipboard.png",
          dataUrl,
        );
        addAssets([asset]);
        setAnnouncement(t("canvas.clipboard.imagePasted"));
      } catch (e) {
        notification.error({
          message: t("canvas.clipboard.imageFailed"),
          description: e instanceof Error ? e.message : String(e),
        });
      }
    },
    [addAssets, initial.id, notification, t, warnCardsMax],
  );
  // ---- the slots on 文字稿 and 镜头 cards: 角色图 and 参考图 ----
  const pickLink = useCallback((id: string) => setSlotTarget(id), []);
  const unlinkSlot = useCallback(
    (linkID: string) => {
      const d = hist.current.present;
      const next = unlink(d, linkID);
      if (next === d) return;
      change(next);
      setAnnouncement(t("canvas.slot.removed"));
    },
    [change, t],
  );
  /**
   * Link the ticked pictures to the card whose slot was opened. A picture from
   * the works goes on the canvas as an image card first (or the card it already
   * has is used), and the cards and the links are one change: one undo step.
   */
  const confirmLink = useCallback(
    (picks: LinkPick[]) => {
      const target = slotTarget;
      if (!target || !picks.length) return;
      const d = hist.current.present;
      const card = d.cards.find((c) => c.id === target);
      const slot = card && linkSlot(d, card);
      if (!card || !slot) return;
      const have = new Map<string, string>();
      for (const c of d.cards)
        if (c.kind === "image") have.set(c.assetID, c.id);
      const fresh = picks.flatMap((p) =>
        !p.cardID && !have.has(p.assetID) && p.asset ? [p.asset] : [],
      );
      if (d.cards.length + fresh.length > MAX_CARDS) return warnCardsMax();
      const added = imageCardsFor(fresh, d.cards);
      const made = new Map(fresh.map((a, i) => [a.id, added[i].id]));
      const ids = picks.flatMap((p) => {
        const id = p.cardID ?? have.get(p.assetID) ?? made.get(p.assetID);
        return id ? [id] : [];
      });
      const next = addLinks(
        { ...d, cards: [...d.cards, ...added] },
        target,
        ids,
        () => crypto.randomUUID(),
      );
      if (next.links === d.links) return;
      change(next);
      setAnnouncement(
        t(
          slot.role === "character"
            ? "canvas.slot.addedCharacter"
            : "canvas.slot.addedReference",
          { count: next.links.length - d.links.length },
        ),
      );
    },
    [slotTarget, change, warnCardsMax, t, imageCardsFor],
  );
  const importLocal = async () => {
    const assets = await actions.run(() => call<Asset[]>("ImportFiles"));
    if (assets?.length) addAssets(assets);
  };
  const zoomRef = useRef<HTMLDivElement>(null);
  const [minimapCollapsed, setMinimapCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(MINIMAP_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleMinimap = useCallback(() => {
    setMinimapCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(MINIMAP_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage errors in restricted environments.
      }
      return next;
    });
  }, []);
  const zoomWidth = useElementWidth(zoomRef);

  // ---- 文字稿 and 镜头: editing ----
  /** The shots of a script that is being split again are about to be replaced. */
  const isSplitting = (card: CanvasCard | undefined) =>
    card?.kind === "shot" && splitsRef.current.has(card.scriptID);
  const startEdit = useCallback(
    (id: string, field: Field) => {
      const card = hist.current.present.cards.find((c) => c.id === id);
      if (!card || card.kind === "image" || isSplitting(card)) return;
      editSession.current = "";
      select(new Set([id]));
      setEditing({ id, field });
    },
    [select],
  );
  // Every keystroke goes into the document (so a close in the middle of typing
  // still saves it); the first one is an undo step and the rest are part of it.
  const editChange = useCallback(
    (id: string, field: Field, value: string) => {
      const d = hist.current.present;
      // The card is gone (a split replaced it while it was being edited).
      if (!d.cards.some((c) => c.id === id)) return;
      const next = {
        ...d,
        cards: d.cards.map((c) =>
          c.id === id && c.kind !== "image"
            ? ({ ...c, [field]: value } as CanvasCard)
            : c,
        ),
      };
      nudged.current = { at: 0, key: "" };
      const key = `${id}:${field}`;
      if (editSession.current === key) apply(amend(hist.current, next));
      else {
        editSession.current = key;
        apply(commit(hist.current, next));
      }
    },
    [apply],
  );
  const endEdit = useCallback((id: string, field: Field, escape: boolean) => {
    editSession.current = "";
    setEditing((cur) =>
      cur && cur.id === id && cur.field === field ? null : cur,
    );
    // Escape puts the keyboard back on the card; clicking elsewhere does not.
    if (escape) cardEls.current.get(id)?.focus({ preventScroll: true });
  }, []);
  const commitGroupTitle = useCallback(
    (id: string, raw: string) => {
      const d = hist.current.present;
      const card = d.cards.find((c) => c.id === id);
      if (!card || !isGroupCard(card)) return;
      const title = normalizeGroupTitle(raw);
      if ((card.title ?? "") === title) return;
      change({
        ...d,
        cards: d.cards.map((c) => {
          if (c.id !== id || !isGroupCard(c)) return c;
          if (!title) {
            const { title: _old, ...rest } = c;
            return rest;
          }
          return { ...c, title };
        }),
      });
    },
    [change],
  );
  const createGroup = useCallback(() => {
    const d = hist.current.present;
    if (d.cards.length + 1 > MAX_CARDS) return warnCardsMax();
    const action = resolveGroupAction(d.cards, live.current.selected);
    if (action.kind === "only-groups") {
      notification.info({
        message: t("canvas.group.noNesting"),
        duration: 3,
      });
      return;
    }
    let rect: Rect;
    if (action.kind === "empty") {
      const mid = centerOf(view.current, live.current.size);
      const [spot] = placeCards(
        [GROUP_DEFAULT_SIZE],
        mid,
        d.cards,
        GROUP_DEFAULT_SIZE.w * 2,
      );
      rect = {
        x: spot.x,
        y: spot.y,
        w: GROUP_DEFAULT_SIZE.w,
        h: GROUP_DEFAULT_SIZE.h,
      };
    } else {
      rect = action.rect;
    }
    const card: CanvasGroupCard = {
      id: crypto.randomUUID(),
      kind: "group",
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
    };
    change({ ...d, cards: [...d.cards, card] });
    select(new Set([card.id]));
  }, [change, notification, select, t, warnCardsMax]);
  const choose = useCallback(
    (id: string, assetID: string) => {
      const d = hist.current.present;
      const card = d.cards.find((c) => c.id === id);
      if (
        !card ||
        card.kind !== "shot" ||
        card.chosen === assetID ||
        isSplitting(card)
      )
        return;
      change({
        ...d,
        cards: d.cards.map((c) =>
          c.id === id ? ({ ...c, chosen: assetID } as CanvasCard) : c,
        ),
      });
    },
    [change],
  );

  // `middle`: the card itself is in the middle of what the window shows (the
  // entry of an empty canvas); otherwise it sits to the left with room for its
  // shots on the right (the toolbar button).
  const addScript = useCallback(
    (middle = false) => {
      const d = hist.current.present;
      if (d.cards.filter(isScript).length >= MAX_SCRIPTS) {
        notification.warning({
          message: t("canvas.scriptsMax", { max: MAX_SCRIPTS }),
        });
        return;
      }
      if (d.cards.length + 1 > MAX_CARDS) return warnCardsMax();
      const v = view.current;
      const area = live.current.size;
      const ratio = lineRef.current.ratio;
      const foot = scriptFootprint(ratio);
      const mid = centerOf(v, area);
      // Room for the script and the shots to its right: the script itself sits
      // near the left edge of the view, clear of the cards and of the shot rows
      // the scripts already there keep (0.9.14).
      const wide = area.w / v.k;
      const spot = middle
        ? placeCards(
            [SCRIPT_SIZE],
            mid,
            takenSpace(d.cards, ratio),
            SCRIPT_SIZE.w * 2,
          )[0]
        : newScriptSpot(
            d.cards,
            { x: mid.x - wide / 2 + wide * 0.05 + foot.w / 2, y: mid.y },
            ratio,
          );
      const card = newScriptCard(crypto.randomUUID(), spot);
      change({ ...d, cards: [...d.cards, card] });
      // Below the scripts already there it may be out of the window: the
      // window goes to it, so what is typed is seen.
      const shown = visibleRect(v, area, 0);
      if (
        card.x < shown.x ||
        card.y < shown.y ||
        card.x + card.w > shown.x + shown.w ||
        card.y + card.h > shown.y + shown.h
      )
        glideTo(focusView(v, [card], area));
      startEdit(card.id, "text");
    },
    [change, glideTo, notification, startEdit, warnCardsMax],
  );

  // ---- 文字稿: cutting into shots (the request runs in the program) ----
  // A result is put on the canvas once and forgotten by the program when what
  // it made is saved. If the save does not come in time (a failing disk, a
  // closed window) the job stays; the script card carries its id, so a job found
  // again is not put on a second time (see splitStatus).
  const dismissWhenSaved = useCallback((id: string) => {
    toDismiss.current.add(id);
    void saverRef.current.flush().then((end) => {
      if (end !== "saved") return;
      for (const job of toDismiss.current) dismissSplit(job);
      toDismiss.current.clear();
    });
  }, []);
  // ... and any later save counts too: the first one may have failed.
  useEffect(() => {
    if (saver.state !== "saved" || !toDismiss.current.size) return;
    for (const job of toDismiss.current) dismissSplit(job);
    toDismiss.current.clear();
  }, [saver.state]);
  const takeSplits = useCallback(async () => {
    let jobs: CanvasSplit[];
    try {
      jobs = await call<CanvasSplit[]>("ListSplits", initial.id);
    } catch {
      return;
    }
    const running = new Map<string, CanvasSplit>();
    for (const job of jobs) {
      if (job.state === "running") {
        running.set(job.cardID, job);
        continue;
      }
      if (appliedSplits.current.has(job.id)) continue;
      appliedSplits.current.add(job.id);
      if (job.state === "failed") {
        notification.error({
          message: t("canvas.split.failedTitle"),
          description: job.error,
          duration: 0,
        });
        autoRef.current?.splitEnded(job.cardID, job.error ?? "");
        dismissSplit(job.id);
        continue;
      }
      const present = hist.current.present;
      const status = splitStatus(present, job);
      if (status === "gone") {
        notification.info({ message: t("canvas.split.gone") });
        autoRef.current?.splitEnded(job.cardID, t("canvas.split.gone"));
        dismissSplit(job.id);
        continue;
      }
      if (status === "applied") {
        // Already on the canvas (this page's earlier visit, or the save came
        // too late to dismiss it): only forget it.
        dismissWhenSaved(job.id);
        continue;
      }
      if (!splitFits(present, job)) {
        // The result stays in the program: it is put on when there is room.
        notification.error({
          message: t("canvas.split.cardsMax", { max: MAX_CARDS }),
          duration: 0,
        });
        autoRef.current?.splitEnded(
          job.cardID,
          t("canvas.split.cardsMax", { max: MAX_CARDS }),
        );
        continue;
      }
      // Only this script's cards change: whatever else was done meanwhile stays.
      // The 成片 card goes with it (the same step) when the script has none:
      // the end of the way is there from the start.
      const split = applySplit(
        present,
        job,
        () => crypto.randomUUID(),
        lineRef.current.ratio,
      );
      if (!split) {
        // Nothing was put on the canvas (the script changed, or is gone): a run that waits for it does not.
        autoRef.current?.splitEnded(job.cardID, t("canvas.split.gone"));
        continue;
      }
      const next = withFilmCard(split, job.cardID, () => crypto.randomUUID());
      // What is typed next is a step of its own, not part of the split's.
      editSession.current = "";
      change(next);
      select(new Set());
      setEditing((cur) =>
        cur && next.cards.some((c) => c.id === cur.id) ? cur : null,
      );
      setAnnouncement(
        t("canvas.say.splitDone", { count: job.shots?.length ?? 0 }),
      );
      dismissWhenSaved(job.id);
    }
    setSplits((old) => {
      const same =
        old.size === running.size &&
        [...running].every(([k, v]) => old.get(k)?.id === v.id);
      return same ? old : running;
    });
  }, [initial.id, change, select, notification, dismissWhenSaved]);
  // One look-up at a time; a request that comes meanwhile is made right after.
  const takingSplits = useRef({ busy: false, again: false });
  const refreshSplits = useCallback(async () => {
    const run = takingSplits.current;
    if (run.busy) {
      run.again = true;
      return;
    }
    run.busy = true;
    try {
      do {
        run.again = false;
        await takeSplits();
      } while (run.again);
    } finally {
      run.busy = false;
    }
  }, [takeSplits]);
  // Split a script (again). `set` is a new 镜头节奏 or 镜头数 the customer picked
  // on a card that is split already: it is asked about first (the same question
  // as 更多 → 重新拆镜头), and only a yes saves it and splits by it. A no leaves
  // the card as it was: nothing was written, so there is nothing to undo.
  const askSplit = useCallback(
    (id: string, set?: { pace?: Pace; count?: number }) => {
      const card = hist.current.present.cards.find((c) => c.id === id);
      if (!card || card.kind !== "script") return;
      // 一键做成视频 was confirmed for these shots: cutting them again (any way to it) waits for 停下.
      if (autoRef.current?.going(id)) {
        notification.info({ message: t("canvas.auto.locked") });
        return;
      }
      const text = card.text ?? "";
      if (!text.trim()) {
        notification.warning({ message: t("canvas.split.empty") });
        return;
      }
      // Images that are being made belong to shots the split would replace.
      const making = shotsMaking(
        hist.current.present.cards,
        id,
        imageStatesRef.current,
      ).length;
      if (making > 0) {
        notification.warning({
          message: t("canvas.split.busyImages", { count: making }),
        });
        return;
      }
      // The same for clips: they would have no shot to land on.
      const makingClips = shotsMakingClips(
        hist.current.present.cards,
        id,
        clipStatesRef.current,
      ).length;
      if (makingClips > 0) {
        notification.warning({
          message: t("canvas.split.busyClips", { count: makingClips }),
        });
        return;
      }
      const have = shotsOf(hist.current.present.cards, id).length;
      actions.confirm(
        t("canvas.split.confirmTitle"),
        <>
          <p>{t("canvas.split.confirmBody")}</p>
          {have > 0 && (
            <p>{t("canvas.split.confirmReplace", { count: have })}</p>
          )}
          {set?.pace !== undefined && (
            <p data-split-change="pace">
              {t("canvas.split.confirmPace", {
                pace: t(`canvas.pace.${set.pace}`),
              })}
            </p>
          )}
          {set?.count !== undefined && (
            <p data-split-change="count">
              {set.count > 0
                ? t("canvas.split.confirmCount", { count: set.count })
                : t("canvas.split.confirmNoCount", {
                    pace: t(`canvas.pace.${paceOf(card)}`),
                  })}
            </p>
          )}
        </>,
        async () => {
          // What is on the card now is what is split, with the new setting.
          const now = hist.current.present.cards.find((c) => c.id === id);
          const mine = now?.kind === "script" ? now : null;
          const pace = set?.pace ?? (mine ? paceOf(mine) : "moderate");
          const wanted = mine
            ? clampShotCount(mine.text ?? "", set?.count ?? shotCountOf(mine))
                .value
            : 0;
          const job = await call<CanvasSplit>(
            "StartSplit",
            initial.id,
            id,
            mine ? (mine.text ?? "") : text,
            // The 镜头节奏, and the 镜头数 as the text allows it.
            pace,
            wanted,
          );
          // The new setting is not written now: the job carries the 镜头节奏 and
          // the 镜头数 it was cut at, and they go on the card in the same undo
          // step as the shots, so undo can never leave the two disagreeing.
          setSplits((old) => new Map(old).set(id, job));
        },
        false,
        t("canvas.split.confirmOk"),
      );
    },
    [actions, initial.id, notification, t],
  );
  useEffect(() => {
    void refreshSplits();
    const timer = window.setInterval(() => void refreshSplits(), POLL_MS);
    // The queue says something often while images are made: look once it is quiet.
    let wait: number | undefined;
    const soon = () => {
      window.clearTimeout(wait);
      wait = window.setTimeout(() => void refreshSplits(), EVENT_QUIET_MS);
    };
    const off = window.runtime?.EventsOn("tasks:changed", soon);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(wait);
      off?.();
    };
  }, [refreshSplits]);

  // ---- 镜头: candidate images ----
  // `every` asks about all requests (an event of the queue); without it, the
  // ones that failed are left out: they only change when something else
  // (a retry in the task list) happens, which is an event.
  const pollImages = useCallback(
    async (every = false) => {
      const present = hist.current.present;
      // The images of the shots, and of the pictures drawn from words.
      const all = [
        ...pendingRequests(present.cards),
        ...pendingGenerationIds(gensRef.current),
      ];
      tracker.current.note(all);
      tracker.current.prune(new Set(all));
      const ids = every
        ? all
        : all.filter(
            (id) => imageStatesRef.current.get(id)?.state !== "failed",
          );
      if (!ids.length) return;
      const mine = ++polls.current.asked;
      let states: ShotImageState[];
      try {
        states = await call<ShotImageState[]>("CanvasImageStates", ids);
      } catch (e) {
        // Say so when it keeps failing; it is tried again with the next look-up.
        if (++polls.current.failed >= 2) setPollError(canvasErrorText(e));
        return;
      }
      polls.current.failed = 0;
      setPollError("");
      // An answer a later look-up has overtaken says less than what is known.
      if (mine < polls.current.applied) return;
      polls.current.applied = mine;
      tracker.current.observe(states);
      const live = new Set([
        ...pendingRequests(hist.current.present.cards),
        ...pendingGenerationIds(gensRef.current),
      ]);
      const known = updateStates(imageStatesRef.current, states, live);
      imageStatesRef.current = known;
      setImageStates(known);
      // Finished requests put their images on the shot; the change is made in every
      // undo step, so undoing something else never takes the images away.
      const before = candidateCount(hist.current.present);
      const guard = {
        sending: sending.current,
        unsent: (id: string) => tracker.current.isUnsent(id),
      };
      let dropped = 0;
      const now = hist.current.present;
      const merged = mapAll(hist.current, (d) => {
        let changed = false;
        const cards = d.cards.map((c) => {
          if (c.kind !== "shot" || !c.requests?.length) return c;
          const r = mergeRequestsCounted(c, known, guard);
          if (d === now) dropped += r.dropped;
          if (r.shot !== c) changed = true;
          return r.shot;
        });
        return changed ? { ...d, cards } : d;
      });
      if (merged !== hist.current) {
        apply(merged);
        const added = candidateCount(merged.present) - before;
        if (added > 0)
          setAnnouncement(t("canvas.say.imagesDone", { count: added }));
      }
      if (dropped > 0)
        notification.info({
          message: t("canvas.images.trimmed", {
            count: dropped,
            max: MAX_CANDIDATES,
          }),
          duration: 10,
        });
      // Pictures drawn from words: each that arrived becomes an image card in its
      // place, in every undo step (undoing never takes a paid picture back).
      const gens = gensRef.current;
      if (gens.length) {
        const r = mergeGenerations(
          hist.current.present.cards,
          gens,
          known,
          guard,
          () => crypto.randomUUID(),
        );
        if (r.generations !== gens) setGenerations(r.generations);
        if (r.made.length) {
          apply(mapAll(hist.current, (d) => addMade(d, r.made)));
          setAnnouncement(t("canvas.gen.arrived", { count: r.made.length }));
        }
        if (r.cut > 0) warnCardsMax();
        // A request that failed, came to only some of its pictures, was never sent
        // or is held back keeps its places and says so there (to retry or ignore).
        setUnsentGens((old) =>
          old.length === r.unsent.length &&
          old.every((id, i) => id === r.unsent[i])
            ? old
            : r.unsent,
        );
      }
    },
    [apply, notification, t, setGenerations, warnCardsMax],
  );
  const requestKey = [
    ...pendingRequests(doc.cards),
    ...pendingGenerationIds(generations),
  ].join(",");
  useEffect(() => {
    if (!requestKey) {
      setImageStates((old) => (old.size ? new Map() : old));
      setPollError("");
      return;
    }
    void pollImages();
    let wait: number | undefined;
    const soon = () => {
      window.clearTimeout(wait);
      wait = window.setTimeout(() => void pollImages(true), EVENT_QUIET_MS);
    };
    const timer = window.setInterval(() => void pollImages(), POLL_MS);
    const off = window.runtime?.EventsOn("tasks:changed", soon);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(wait);
      off?.();
    };
  }, [requestKey, pollImages]);

  // 一键做成视频 asks for a save right after it changed the card itself, when a
  // save may just have begun on its own: it waits for that one to end instead of
  // taking "saving" for a refusal (a failed or conflicting save is still one).
  const savedPatiently = useCallback(async () => {
    let end = await saverRef.current.flush();
    for (let i = 0; i < 8 && (end === "saving" || end === "dirty"); i++) {
      await new Promise((r) => window.setTimeout(r, 250));
      end = await saverRef.current.flush();
    }
    return end;
  }, []);
  const submitDraw = useCallback(
    // The first refusal's words come back ("" when none). `quiet`: no message of
    // its own (一键做成视频 says it on its card); `guard` is asked just before the
    // request goes out, and a no takes the requests back (停下 never starts more).
    async (
      ids: string[],
      replaces: Record<string, string>,
      opts?: SubmitOptions,
    ): Promise<string> => {
      const reqs = ids.map((cardID) => ({
        cardID,
        requestID: crypto.randomUUID(),
        ...(replaces[cardID] ? { replaces: replaces[cardID] } : {}),
      }));
      const mine = reqs.map((r) => r.requestID);
      for (const id of mine) sending.current.add(id);
      tracker.current.note(mine);
      // The requests are written on the shots first and saved: that is how a
      // program that is closed in between finds the images again. (Requests that
      // are still being made are never the ones that make room for them.)
      apply(
        mapAll(hist.current, (d) =>
          recordRequests(d, reqs, (id) =>
            stillMaking(imageStatesRef.current, id),
          ),
        ),
      );
      try {
        const end = opts
          ? await savedPatiently()
          : await saverRef.current.flush();
        if (end !== "saved") throw new Error(t("canvas.images.notSaved"));
        if (opts?.guard && !opts.guard()) {
          // Stopped (or another run) while it was being saved: nothing is sent, and nothing is said.
          apply(mapAll(hist.current, (d) => forgetRequests(d, mine)));
          return SEND_HALTED;
        }
        const out = await call<ShotImageSubmitted[]>(
          "GenerateShotImages",
          initial.id,
          reqs,
        );
        const bad = out.filter((r) => r.error);
        if (bad.length) {
          apply(
            mapAll(hist.current, (d) =>
              forgetRequests(
                d,
                bad.map((b) => b.requestID),
              ),
            ),
          );
          if (!opts?.quiet)
            notification.error({
              message: t("canvas.images.someFailed", { count: bad.length }),
              description: bad[0].error,
              duration: 0,
            });
          return bad[0].error ?? "";
        }
        return "";
      } catch (e) {
        apply(mapAll(hist.current, (d) => forgetRequests(d, mine)));
        throw e;
      } finally {
        for (const id of mine) sending.current.delete(id);
        void pollImages(true);
      }
    },
    [apply, initial.id, notification, pollImages, t],
  );
  // The second of the three confirmed steps: how many images, with which service.
  const askDraw = useCallback(
    async (ids: string[], replaces: Record<string, string> = {}) => {
      // A script that is being split again has no shots to draw for.
      ids = ids.filter(
        (id) =>
          !isSplitting(hist.current.present.cards.find((c) => c.id === id)),
      );
      if (!ids.length) return;
      const end = await saverRef.current.flush();
      if (end !== "saved") {
        notification.error({ message: t("canvas.images.notSaved") });
        return;
      }
      let plan: ShotImagePlan;
      try {
        plan = await call<ShotImagePlan>("PlanShotImages", initial.id, ids);
      } catch (e) {
        notification.error({
          message: t("ui.action.failed"),
          description: canvasErrorText(e),
        });
        return;
      }
      if (!plan.line.ready) {
        notification.warning({ message: t("canvas.images.noService") });
        return;
      }
      actions.confirm(
        t("canvas.images.confirmTitle", { total: plan.images }),
        <>
          <p>
            {t("canvas.images.confirmBody", {
              shots: plan.shots,
              per: IMAGES_PER_REQUEST,
              name: plan.line.connectionName,
            })}
          </p>
          {plan.cut > 0 && (
            <p>{t("canvas.images.confirmCut", { count: plan.cut })}</p>
          )}
        </>,
        () => submitDraw(ids, replaces),
        false,
        t("canvas.images.confirmOk"),
      );
    },
    [actions, initial.id, notification, submitDraw, t],
  );
  // ---- 生成图片: pictures drawn from words ----
  // The request is written on the canvas first, with the places kept for its
  // pictures, and saved; only then is it sent (so a program closed in between
  // finds the images again). The window's button was the confirmation.
  // `again` is a request that did not come, which this one takes the place of: its
  // images that were not sent are stopped, and it draws into the same places when
  // it asks for as many images in the same 画面比例.
  const submitGenerate = useCallback(
    async (a: GenerateAnswer, again?: CanvasGeneration) => {
      const d = hist.current.present;
      const others = gensRef.current.filter((g) => g.id !== again?.id);
      if (others.length >= MAX_GENERATIONS) {
        notification.warning({
          message: t("canvas.gen.max", { max: MAX_GENERATIONS }),
        });
        return;
      }
      if (d.cards.length + a.count > MAX_CARDS) return warnCardsMax();
      const id = crypto.randomUUID();
      if (again) {
        // The old request's images that were not sent (paused, for one) must never
        // go out later: stop them while the request is still on the saved canvas.
        try {
          const end = await saverRef.current.flush();
          if (end !== "saved") throw new Error(t("canvas.gen.notSaved"));
          await call("CancelCanvasImage", initial.id, again.id);
        } catch (e) {
          notification.error({
            message: t("ui.action.failed"),
            description: canvasErrorText(e),
            duration: 0,
          });
          return;
        }
      }
      const slots =
        (again && reuseSlots(again, a.count, a.ratio)) ||
        reserveSlots({
          count: a.count,
          size: a.plan.size,
          view: view.current,
          area: live.current.size,
          cards: d.cards,
          generations: others,
        });
      sending.current.add(id);
      tracker.current.note([id]);
      setGenerations([
        ...others,
        {
          id,
          prompt: a.prompt,
          count: a.count,
          ratio: a.ratio,
          ...(a.references.length ? { references: a.references } : {}),
          slots,
        },
      ]);
      setAnnouncement(t("canvas.gen.started", { count: a.count }));
      try {
        const end = await saverRef.current.flush();
        if (end !== "saved") throw new Error(t("canvas.gen.notSaved"));
        await call("GenerateCanvasImage", initial.id, id);
      } catch (e) {
        // Refused (or not saved): the new request goes, and the one it was to replace
        // is back, so its places and its reason are not lost with it.
        setGenerations([
          ...gensRef.current.filter((g) => g.id !== id),
          ...(again ? [again] : []),
        ]);
        notification.error({
          message: t("ui.action.failed"),
          description: canvasErrorText(e),
          duration: 0,
        });
      } finally {
        sending.current.delete(id);
        void pollImages(true);
      }
    },
    [initial.id, notification, pollImages, setGenerations, t, warnCardsMax],
  );
  /** Ignore a request that did not come: its places go, and what was not sent is stopped. */
  const ignoreGeneration = useCallback(
    async (g: CanvasGeneration) => {
      try {
        const end = await saverRef.current.flush();
        if (end !== "saved") throw new Error(t("canvas.gen.notSaved"));
        await call("CancelCanvasImage", initial.id, g.id);
      } catch (e) {
        notification.error({
          message: t("ui.action.failed"),
          description: canvasErrorText(e),
          duration: 0,
        });
        return;
      }
      setGenerations(gensRef.current.filter((x) => x.id !== g.id));
      setAnnouncement(t("canvas.gen.ignored"));
    },
    [initial.id, notification, setGenerations, t],
  );
  /** Ask again for a request that did not come: the window starts with what it asked. */
  const retryGeneration = useCallback(async (g: CanvasGeneration) => {
    opening.current = true;
    await saverRef.current.flush();
    setGenDialog({ selected: g.references ?? [], again: g });
  }, []);
  /** Open the window: the selected image cards are the 参考图 it starts with. */
  const openGenerate = useCallback(async () => {
    opening.current = true;
    // The canvas's 生成设置 are read from the saved canvas.
    await saverRef.current.flush();
    const assets: string[] = [];
    for (const c of hist.current.present.cards)
      if (
        c.kind === "image" &&
        live.current.selected.has(c.id) &&
        !assets.includes(c.assetID)
      )
        assets.push(c.assetID);
    setGenDialog({ selected: assets });
  }, []);
  /** Shots that are not waiting for images. */
  const idle = (cards: CanvasCard[], ids: string[]) =>
    ids.filter((id) => {
      const c = cards.find((x) => x.id === id);
      return (
        c?.kind === "shot" &&
        !(c.requests ?? []).some((r) => stillMaking(imageStatesRef.current, r))
      );
    });
  // ---- 片段: look-up, the third confirmed step, choosing, the last frame ----
  const pollClips = useCallback(
    async (every = false) => {
      const present = hist.current.present;
      const all = pendingClipRequests(present.cards);
      clipTracker.current.note(all);
      clipTracker.current.prune(new Set(all));
      // Over (failed, unknown) requests only change when something happens (an event).
      const ids = every
        ? all
        : all.filter((id) => {
            const st = clipStatesRef.current.get(id);
            return (
              !!st?.watching ||
              (st?.state !== "failed" && st?.state !== "unknown")
            );
          });
      if (!ids.length) return;
      const mine = ++clipPolls.current.asked;
      let states: ClipState[];
      try {
        states = await call<ClipState[]>("CanvasClipStates", ids);
      } catch (e) {
        if (++clipPolls.current.failed >= 2)
          setClipPollError(canvasErrorText(e));
        return;
      }
      clipPolls.current.failed = 0;
      setClipPollError("");
      if (mine < clipPolls.current.applied) return;
      clipPolls.current.applied = mine;
      clipTracker.current.observe(states);
      const live = new Set(pendingClipRequests(hist.current.present.cards));
      const known = updateStates(clipStatesRef.current, states, live);
      clipStatesRef.current = known;
      setClipStates(known);
      // Finished clips go on their shot, in every undo step.
      const before = clipCount(hist.current.present);
      const guard = {
        sending: clipSending.current,
        unsent: (id: string) => clipTracker.current.isUnsent(id),
      };
      let dropped = 0;
      const now = hist.current.present;
      const merged = mapAll(hist.current, (d) => {
        let changed = false;
        const cards = d.cards.map((c) => {
          if (c.kind !== "shot" || !c.clipRequests?.length) return c;
          const r = mergeClipRequests(c, known, guard);
          if (d === now) dropped += r.dropped;
          if (r.shot !== c) changed = true;
          return r.shot;
        });
        return changed ? { ...d, cards } : d;
      });
      if (merged !== hist.current) {
        apply(merged);
        const added = clipCount(merged.present) - before;
        if (added > 0)
          setAnnouncement(t("canvas.say.clipsDone", { count: added }));
      }
      if (dropped > 0)
        notification.info({
          message: t("canvas.clips.trimmed", {
            count: dropped,
            max: MAX_CLIPS,
          }),
          duration: 10,
        });
    },
    [apply, notification, t],
  );
  const clipKey = pendingClipRequests(doc.cards).join(",");
  useEffect(() => {
    if (!clipKey) {
      setClipStates((old) => (old.size ? new Map() : old));
      setClipPollError("");
      return;
    }
    void pollClips();
    let wait: number | undefined;
    const soon = () => {
      window.clearTimeout(wait);
      wait = window.setTimeout(() => void pollClips(true), EVENT_QUIET_MS);
    };
    const timer = window.setInterval(() => void pollClips(), POLL_MS);
    const off = window.runtime?.EventsOn("tasks:changed", soon);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(wait);
      off?.();
    };
  }, [clipKey, pollClips]);

  const submitClips = useCallback(
    async (
      ids: string[],
      replaces: Record<string, string>,
      token: string,
      opts?: SubmitOptions,
    ): Promise<string> => {
      const reqs = ids.map((cardID) => ({
        cardID,
        requestID: crypto.randomUUID(),
        ...(replaces[cardID] ? { replaces: replaces[cardID] } : {}),
      }));
      const mine = reqs.map((r) => r.requestID);
      for (const id of mine) clipSending.current.add(id);
      clipTracker.current.note(mine);
      // The requests are written on the shots first and saved: that is how a
      // program that is closed in between finds the clips again, and nothing is
      // sent before this is on disk.
      apply(
        mapAll(hist.current, (d) =>
          recordClipRequests(d, reqs, (id) =>
            stillMakingClip(clipStatesRef.current, id),
          ),
        ),
      );
      try {
        const end = opts
          ? await savedPatiently()
          : await saverRef.current.flush();
        if (end !== "saved") throw new Error(t("canvas.clips.notSaved"));
        if (opts?.guard && !opts.guard()) {
          apply(mapAll(hist.current, (d) => undoClipRequests(d, reqs)));
          return SEND_HALTED;
        }
        const out = await call<ClipSubmitted[]>(
          "GenerateClips",
          initial.id,
          reqs.map(({ cardID, requestID }) => ({ cardID, requestID })),
          token,
        );
        const bad = out.filter((r) => r.error);
        if (bad.length) {
          // (The request each refused one was to replace goes back: it may have been billed.)
          const refused = new Set(bad.map((b) => b.requestID));
          apply(
            mapAll(hist.current, (d) =>
              undoClipRequests(
                d,
                reqs.filter((r) => refused.has(r.requestID)),
              ),
            ),
          );
          if (!opts?.quiet)
            notification.error({
              message: t("canvas.clips.someFailed", { count: bad.length }),
              description: bad[0].error,
              duration: 0,
            });
          return bad[0].error ?? "";
        }
        return "";
      } catch (e) {
        apply(mapAll(hist.current, (d) => undoClipRequests(d, reqs)));
        throw e;
      } finally {
        for (const id of mine) clipSending.current.delete(id);
        void pollClips(true);
      }
    },
    [apply, initial.id, notification, pollClips, t],
  );
  // The third of the three confirmed steps: how many clips, how many seconds,
  // the estimate, and that a result that cannot be learned is sent again.
  const askClips = useCallback(
    async (ids: string[], replaces: Record<string, string> = {}) => {
      ids = ids.filter(
        (id) =>
          !isSplitting(hist.current.present.cards.find((c) => c.id === id)),
      );
      if (!ids.length) return;
      const end = await saverRef.current.flush();
      if (end !== "saved") {
        notification.error({ message: t("canvas.clips.notSaved") });
        return;
      }
      let plan: ClipPlan;
      try {
        plan = await call<ClipPlan>("PlanClips", initial.id, ids);
      } catch (e) {
        if (isNeedsLLM(e)) {
          // The prompts of the clips are written by a language model: without one
          // the customer is stopped here, with the way to add one.
          notification.warning({
            message: canvasErrorText(e),
            // (A notification is drawn outside the router: a button, not a <Link>.)
            description: (
              <Button
                type="link"
                size="small"
                onClick={() => nav(modelTabPath("llm"))}
              >
                {t("canvas.clips.needLLMLink")}
              </Button>
            ),
            duration: 0,
          });
          return;
        }
        notification.error({
          message: t("ui.action.failed"),
          description: canvasErrorText(e),
        });
        return;
      }
      if (plan.line.hosted && !plan.line.ready) {
        notification.info({ message: t("canvas.clips.hostedNoVideo") });
        return;
      }
      if (!plan.line.ready) {
        notification.warning({ message: t("canvas.clips.noService") });
        return;
      }
      if (!plan.clips) {
        notification.warning({ message: t("canvas.clips.nothing") });
        return;
      }
      const send = plan.items.map((i) => i.cardID);
      const trialMode = license?.mode === "trial";
      const videoBlocked = isVideoTrialBlocked(license, plan.clips);
      const licenseLink = (
        <Link to="/settings#license" onClick={() => Modal.destroyAll()}>
          {t("canvas.clips.trialActivateLink")}
        </Link>
      );
      actions.confirm(
        t("canvas.clips.confirmTitle", { count: plan.clips }),
        <>
          <p>
            {t("canvas.clips.confirmBody", {
              seconds: plan.seconds,
              name: plan.line.hosted
                ? hostedLineName({
                    name: plan.line.connectionName,
                    managed: "video-1",
                  })
                : plan.line.connectionName,
              model: plan.line.model,
              resolution: plan.line.resolution,
            })}
          </p>
          {trialMode && (
            <p>
              {license.videoTrialLimit === 0 ? (
                <>
                  {t("canvas.clips.trialDisabled")} {licenseLink}
                </>
              ) : plan.clips > license.videoTrialRemaining ? (
                <>
                  {t("canvas.clips.trialNotEnough", {
                    clips: plan.clips,
                    left: license.videoTrialRemaining,
                  })}{" "}
                  {licenseLink}
                </>
              ) : (
                t("canvas.clips.trialQuota", {
                  clips: plan.clips,
                  left: license.videoTrialRemaining,
                })
              )}
            </p>
          )}
          {!plan.line.hosted && (
            <p>
              {plan.priced
                ? t("canvas.clips.confirmEstimate", {
                    yuan: yuan(plan.estimateYuan),
                  })
                : t("canvas.clips.confirmNoPrice", { seconds: plan.seconds })}
            </p>
          )}
          {plan.skipped.length > 0 && (
            <p>
              {t("canvas.clips.confirmSkipped", {
                list: plan.skipped.map((s) => s.order).join(", "),
              })}
            </p>
          )}
          {plan.cutShots > 0 && (
            <p>{t("canvas.clips.confirmCut", { count: plan.cutShots })}</p>
          )}
          <p>{t("canvas.clips.confirmResend", { n: plan.resends })}</p>
        </>,
        () => submitClips(send, replaces, plan.token),
        false,
        t("canvas.clips.confirmOk"),
        undefined,
        videoBlocked,
      );
    },
    [actions, initial.id, license, nav, notification, submitClips, t],
  );
  /** Shots that are not waiting for a clip (the plan lists the ones without a picture and skips them). */
  const idleForClips = (cards: CanvasCard[], ids: string[]) =>
    ids.filter((id) => {
      const c = cards.find((x) => x.id === id);
      return (
        c?.kind === "shot" &&
        !(c.clipRequests ?? []).some((r) =>
          stillMakingClip(clipStatesRef.current, r),
        )
      );
    });
  const chooseClip = useCallback(
    (id: string, clipID: string) => {
      const d = hist.current.present;
      const card = d.cards.find((c) => c.id === id);
      if (
        !card ||
        card.kind !== "shot" ||
        card.chosenClip === clipID ||
        isSplitting(card)
      )
        return;
      change({
        ...d,
        cards: d.cards.map((c) =>
          c.id === id ? ({ ...c, chosenClip: clipID } as CanvasCard) : c,
        ),
      });
    },
    [change],
  );
  const redownload = useCallback(
    (requestID: string) => {
      call("RetryClipDownload", requestID)
        .catch((e) =>
          notification.error({
            message: t("ui.action.failed"),
            description: canvasErrorText(e),
          }),
        )
        .finally(() => void pollClips(true));
    },
    [notification, pollClips, t],
  );
  // The same free download, for 一键做成视频: its own words come back (no message of
  // its own), and the clips are looked up again before it answers.
  const redownloadQuiet = useCallback(
    async (requestID: string): Promise<string> => {
      try {
        await call("RetryClipDownload", requestID);
      } catch (e) {
        void pollClips(true);
        return canvasErrorText(e) || t("ui.action.failed");
      }
      await pollClips(true);
      return "";
    },
    [pollClips, t],
  );
  const dismissClip = useCallback(
    (_id: string, requestID: string) => {
      apply(mapAll(hist.current, (d) => forgetClipRequests(d, [requestID])));
    },
    [apply],
  );
  // A frame of a clip: cut out here, kept as an image of the project, put on
  // the canvas and (only for last frame with a next shot) linked as 参考图 (one undo step).
  const captureFrame = useCallback(
    async (
      id: string,
      clipID: string,
      kind: FrameKind,
      video?: HTMLVideoElement | null,
    ) => {
      const shot = hist.current.present.cards.find((c) => c.id === id);
      if (!shot || shot.kind !== "shot" || !clipID) return;
      if (framing.has(id)) return;
      setFraming((old) => new Set(old).add(id));
      try {
        const data =
          kind === "current"
            ? (() => {
                if (!video) throw new Error("not_ready");
                return captureVideoFrame(video);
              })()
            : await captureClipFrame(clipID, kind);
        const asset = await call<Asset>(
          "SaveClipFrame",
          initial.id,
          shot.order,
          data,
          kind,
        );
        const d = hist.current.present;
        const currentShot = d.cards.find((c) => c.id === id);
        if (!currentShot || currentShot.kind !== "shot") return;
        const target = nextShotOf(d.cards, currentShot);
        const long = newCardLongSide(view.current.k);
        const size = cardSize(asset.width, asset.height, long);
        const spot = placeFrameCard(currentShot, target, kind, size, d.cards);
        const cardID = crypto.randomUUID();
        const res = addFrameCard(
          d,
          id,
          kind,
          {
            id: cardID,
            assetID: asset.id,
            x: spot.x,
            y: spot.y,
            w: size.w,
            h: size.h,
          },
          crypto.randomUUID(),
        );
        if (!res) return warnCardsMax();
        change(res.doc);
        select(new Set([cardID]));
        setAnnouncement(
          res.to
            ? t("canvas.clip.lastFrameDone", { n: res.to.order })
            : t("canvas.clip.frameDone"),
        );
      } catch (e) {
        notification.error({
          message: t("canvas.clip.frameFailed"),
          description: canvasErrorText(e),
        });
      } finally {
        setFraming((old) => {
          const n = new Set(old);
          n.delete(id);
          return n;
        });
      }
    },
    [change, framing, initial.id, notification, select, t, warnCardsMax],
  );

  // ---- 成片: the card, the look-up, asking for a film, exporting ----
  // The states of the films on the cards. Looked at once the page opens and then
  // every second while a film waits or is made, else only when something happens.
  const filmKey = pendingFilms(doc.cards).join(",");
  const pollFilms = useCallback(async () => {
    const ids = pendingFilms(hist.current.present.cards);
    if (!ids.length) return false;
    let states: FilmState[];
    try {
      states = await call<FilmState[]>("CanvasFilmStates", ids);
    } catch {
      return true;
    }
    const before = filmStatesRef.current;
    const next = new Map<string, FilmState>();
    for (const s of states) {
      const old = before.get(s.id);
      // The same object while nothing changed: its card is not drawn again.
      next.set(
        s.id,
        old && JSON.stringify(old) === JSON.stringify(s) ? old : s,
      );
      const was = old ? stillMakingFilm(before, s.id) : false;
      if (was && s.state === "done") setAnnouncement(t("canvas.film.say.done"));
      else if (was && (s.state === "failed" || s.state === "gone"))
        setAnnouncement(t("canvas.film.say.failed"));
    }
    const same =
      next.size === before.size &&
      [...next].every(([id, s]) => before.get(id) === s);
    if (!same) {
      filmStatesRef.current = next;
      setFilmStates(next);
    }
    return states.some((s) => s.state === "queued" || s.state === "running");
  }, [t]);
  useEffect(() => {
    if (!filmKey) {
      setFilmStates((old) => (old.size ? new Map() : old));
      return;
    }
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      window.clearTimeout(timer);
      const active = await pollFilms();
      if (!stopped) timer = window.setTimeout(tick, active ? 1000 : 10000);
    };
    void tick();
    const off = window.runtime?.EventsOn("tasks:changed", () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(tick, EVENT_QUIET_MS);
    });
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      off?.();
    };
  }, [filmKey, pollFilms]);

  /** The button of a script: goes to its 成片 card, making one when there is none. */
  const makeFilm = useCallback(
    (scriptID: string) => {
      const d = hist.current.present;
      const script = d.cards.find((c) => c.id === scriptID);
      if (!script || !isScript(script)) return;
      const existing = filmCardOf(d.cards, scriptID);
      if (existing) {
        select(new Set([existing.id]));
        focusCard(existing.id);
        return;
      }
      if (d.cards.length + 1 > MAX_CARDS) return warnCardsMax();
      const next = withFilmCard(d, scriptID, () => crypto.randomUUID());
      const card = filmCardOf(next.cards, scriptID);
      if (!card) return;
      change(next);
      select(new Set([card.id]));
      focusCard(card.id);
    },
    [change, select, warnCardsMax],
  );
  /** A setting of a 成片 card: one undo step. A key set to undefined is taken away. */
  // The 镜头节奏 of a script: one undo step. 适中 is written as nothing, as
  // it is for a script from before 0.9.8. Not while the script is being split
  // (the card does not offer it; this is the same rule). A script that has its
  // shots is asked about first: splitting again loses the images and clips.
  const setPace = useCallback(
    (id: string, pace: Pace) => {
      const d = hist.current.present;
      const card = d.cards.find((c) => c.id === id);
      if (!card || !isScript(card) || paceOf(card) === pace) return;
      if (splits.get(id)?.state === "running") return;
      if (shotsOf(d.cards, id).length > 0) return askSplit(id, { pace });
      change(withSplitSettings(d, id, { pace }));
    },
    [askSplit, change, splits],
  );
  // The 镜头数 of a script: one undo step, and 0 takes it away. The same rule as
  // the pace. The number has been moved into the range the text allows before it
  // gets here.
  const setShotCount = useCallback(
    (id: string, count: number) => {
      const d = hist.current.present;
      const card = d.cards.find((c) => c.id === id);
      if (!card || !isScript(card) || shotCountOf(card) === count) return;
      if (splits.get(id)?.state === "running") return;
      if (shotsOf(d.cards, id).length > 0) return askSplit(id, { count });
      change(withSplitSettings(d, id, { count }));
    },
    [askSplit, change, splits],
  );
  // 帮我写旁白: the narration the customer chose goes on the script card as one undo
  // step of its own (what was being typed there is over). Not while the script is
  // being split: its words are what the shots are cut from.
  const setScriptText = useCallback(
    (id: string, text: string): boolean => {
      const d = hist.current.present;
      const card = d.cards.find((c) => c.id === id);
      if (!card || !isScript(card) || splitsRef.current.has(id)) return false;
      if ((card.text ?? "") === text) return true;
      editSession.current = "";
      setEditing((cur) => (cur && cur.id === id ? null : cur));
      change({
        ...d,
        cards: d.cards.map((c) => (c.id === id ? { ...card, text } : c)),
      });
      setAnnouncement(t("canvas.draft.say.applied"));
      return true;
    },
    [change, t],
  );
  const filmSet = useCallback(
    (id: string, patch: FilmPatch) => {
      const d = hist.current.present;
      const card = d.cards.find((c) => c.id === id);
      if (!card || !isFilm(card)) return;
      const next: Record<string, unknown> = { ...card, ...patch };
      for (const k of Object.keys(patch))
        if (next[k] === undefined) delete next[k];
      // The defaults are written as nothing.
      if (next.transition === "fade") delete next.transition;
      if (next.subtitles === "on") delete next.subtitles;
      if (next.musicVolume === DEFAULT_MUSIC_VOLUME) delete next.musicVolume;
      if (!next.musicID) {
        delete next.musicID;
        delete next.musicName;
        delete next.musicVolume;
      }
      change({
        ...d,
        cards: d.cards.map((c) => (c.id === id ? (next as CanvasCard) : c)),
      });
    },
    [change],
  );
  const filmMusic = useCallback(
    async (id: string) => {
      try {
        const path = await call<string>("ChooseMusicFile");
        if (!path) return;
        const music = await call<MusicFile>("ImportMusic", path);
        filmSet(id, { musicID: music.id, musicName: music.name });
      } catch (e) {
        notification.error({
          message: t("canvas.film.musicFailed"),
          description: canvasErrorText(e),
        });
      }
    },
    [filmSet, notification, t],
  );
  const filmStart = useCallback(
    // The words of why no film was started come back ("" when one was); `quiet`
    // leaves the message to 一键做成视频's card.
    async (id: string, quiet = false): Promise<string> => {
      const card = hist.current.present.cards.find((c) => c.id === id);
      if (!card || !isFilm(card)) return "";
      if (filmStarting.current.has(id)) return "";
      filmStarting.current.add(id);
      try {
        // The program makes the film from the canvas as saved (一键做成视频 waits for a save that has just begun).
        const end = quiet
          ? await savedPatiently()
          : await saverRef.current.flush();
        if (end !== "saved") {
          if (!quiet)
            notification.error({ message: t("canvas.clips.notSaved") });
          return t("canvas.clips.notSaved");
        }
        const state = await call<FilmState>("StartFilm", initial.id, id);
        const known = new Map(filmStatesRef.current).set(state.id, state);
        filmStatesRef.current = known;
        setFilmStates(known);
        // The film is written on its card in every undo step.
        apply(mapAll(hist.current, (d) => addFilm(d, id, state.id, known)));
        setAnnouncement(t("canvas.film.say.started"));
        return "";
      } catch (e) {
        if (!quiet)
          notification.error({
            message: t("canvas.film.startFailed"),
            description: canvasErrorText(e),
            duration: 0,
          });
        return canvasErrorText(e);
      } finally {
        filmStarting.current.delete(id);
      }
    },
    [apply, initial.id, notification, savedPatiently, t],
  );
  const filmCancel = useCallback(
    (filmID: string) => {
      call("CancelFilm", filmID)
        .catch((e) =>
          notification.error({
            message: t("ui.action.failed"),
            description: canvasErrorText(e),
          }),
        )
        .finally(() => void pollFilms());
    },
    [notification, pollFilms, t],
  );
  const filmChoose = useCallback(
    (id: string, filmID: string) => {
      const d = hist.current.present;
      const card = d.cards.find((c) => c.id === id);
      if (
        !card ||
        !isFilm(card) ||
        chosenFilmOf(card, filmStatesRef.current) === filmID
      )
        return;
      change({
        ...d,
        cards: d.cards.map((c) =>
          c.id === id ? ({ ...c, chosenFilm: filmID } as CanvasCard) : c,
        ),
      });
    },
    [change],
  );
  const filmExport = useCallback(
    async (filmID: string, kind: "mp4" | "srt") => {
      try {
        const path = await call<string>(
          "ChooseExportPath",
          safeExportFilename(saverRef.current.name, kind),
        );
        if (!path) return;
        await call("ExportFilmToPath", filmID, kind, path);
        notification.success({
          message: t(
            kind === "mp4"
              ? "canvas.film.exportedMp4"
              : "canvas.film.exportedSrt",
          ),
          description: path,
        });
      } catch (e) {
        notification.error({
          message: t("canvas.film.exportFailed"),
          description: canvasErrorText(e),
        });
      }
    },
    [notification, t],
  );
  const filmReveal = useCallback(
    (filmID: string) => {
      call("RevealFilm", filmID).catch((e) =>
        notification.error({
          message: t("ui.action.failed"),
          description: canvasErrorText(e),
        }),
      );
    },
    [notification, t],
  );
  const filmDismiss = useCallback(
    (id: string, filmID: string) => {
      apply(mapAll(hist.current, (d) => dropFilm(d, id, filmID)));
    },
    [apply],
  );

  const handlers = useRef<CardOps>(null as unknown as CardOps);
  const autoDrive = useRef<ReturnType<typeof useAutopilot> | null>(null);
  handlers.current = {
    startEdit,
    change: editChange,
    endEdit,
    setText: setScriptText,
    split: askSplit,
    pace: setPace,
    count: setShotCount,
    drawScript: (id) => {
      const cards = hist.current.present.cards;
      void askDraw(
        idle(
          cards,
          shotsOf(cards, id).map((s) => s.id),
        ),
      );
    },
    focusShot: (scriptID, order) => {
      const shot = shotsOf(hist.current.present.cards, scriptID).find(
        (s) => s.order === order,
      );
      if (shot) focusCard(shot.id);
    },
    draw: (id, replaces) =>
      void askDraw([id], replaces ? { [id]: replaces } : {}),
    choose,
    makeClip: (id, replaces) =>
      void askClips([id], replaces ? { [id]: replaces } : {}),
    makeClips: (scriptID) => {
      const cards = hist.current.present.cards;
      void askClips(
        idleForClips(
          cards,
          shotsOf(cards, scriptID).map((s) => s.id),
        ),
      );
    },
    chooseClip,
    redownload,
    dismissClip,
    captureFrame: (id, clipID, kind, video) =>
      void captureFrame(id, clipID, kind, video),
    makeFilm,
    filmSet,
    filmStart: (id) => void filmStart(id),
    filmCancel,
    filmMusic: (id) => void filmMusic(id),
    filmChoose,
    filmExport: (filmID, kind) => void filmExport(filmID, kind),
    filmReveal,
    filmDismiss,
    autoStart: (id) => void autoDrive.current?.ask(id),
    autoStop: (id) => autoDrive.current?.stop(id),
    pickLink,
    unlink: unlinkSlot,
    commitGroupTitle,
  };
  // The same functions for the life of the page, so cards are not rendered again for them.
  const ops = useMemo<CardOps>(
    () => ({
      startEdit: (...a) => handlers.current.startEdit(...a),
      change: (...a) => handlers.current.change(...a),
      endEdit: (...a) => handlers.current.endEdit(...a),
      setText: (...a) => handlers.current.setText(...a),
      split: (...a) => handlers.current.split(...a),
      pace: (...a) => handlers.current.pace(...a),
      count: (...a) => handlers.current.count(...a),
      drawScript: (...a) => handlers.current.drawScript(...a),
      focusShot: (...a) => handlers.current.focusShot(...a),
      draw: (...a) => handlers.current.draw(...a),
      choose: (...a) => handlers.current.choose(...a),
      makeClip: (...a) => handlers.current.makeClip(...a),
      makeClips: (...a) => handlers.current.makeClips(...a),
      chooseClip: (...a) => handlers.current.chooseClip(...a),
      redownload: (...a) => handlers.current.redownload(...a),
      dismissClip: (...a) => handlers.current.dismissClip(...a),
      captureFrame: (...a) => handlers.current.captureFrame(...a),
      makeFilm: (...a) => handlers.current.makeFilm(...a),
      filmSet: (...a) => handlers.current.filmSet(...a),
      filmStart: (...a) => handlers.current.filmStart(...a),
      filmCancel: (...a) => handlers.current.filmCancel(...a),
      filmMusic: (...a) => handlers.current.filmMusic(...a),
      filmChoose: (...a) => handlers.current.filmChoose(...a),
      filmExport: (...a) => handlers.current.filmExport(...a),
      filmReveal: (...a) => handlers.current.filmReveal(...a),
      filmDismiss: (...a) => handlers.current.filmDismiss(...a),
      autoStart: (...a) => handlers.current.autoStart(...a),
      autoStop: (...a) => handlers.current.autoStop(...a),
      pickLink: (...a) => handlers.current.pickLink(...a),
      unlink: (...a) => handlers.current.unlink(...a),
      commitGroupTitle: (...a) => handlers.current.commitGroupTitle(...a),
    }),
    [],
  );

  // ---- 出图设置 ----
  const connections = useData<Connection[]>(["connections"], "ListConnections");
  // Which kinds of model can work (for the next step of a 文字稿 card). Until
  // the answer is in, none is called missing. The key starts with "connections",
  // so saving a model in Settings makes it ask again.
  const modelsReady = useData<CanvasModels>(
    ["connections", "canvas-models"],
    "CanvasModelsReady",
  );
  const models = modelsReady.data ?? ALL_MODELS;
  const imageConnections = (connections.data ?? []).filter(
    (c) => c.kind === "image" && c.hasKey,
  );
  const videoConnections = (connections.data ?? []).filter(
    (c) => c.kind === "video" && c.hasKey,
  );
  const handleVideoModelChange = (videoModel: string) => {
    if (!settings) return;
    // The new line or model may not make the 清晰度 that was set.
    const service = videoHosted
      ? null
      : videoConnections.find((c) => c.id === settings.videoConnectionID);
    const defaultRes = videoHosted
      ? videoLine?.resolution
      : service?.resolution;
    const model = videoHosted ? videoModel : videoModel || service?.model || "";
    const offered = resolutionsFor(model, defaultRes);
    setSettings({
      ...settings,
      videoModel,
      videoResolution: offered.includes(settings.videoResolution)
        ? settings.videoResolution
        : defaultRes && offered.includes(defaultRes)
          ? defaultRes
          : offered[offered.length - 1],
    });
  };
  const openSettings = async () => {
    opening.current = true;
    let resolved: CanvasImageLine | null = null;
    let video: CanvasVideoLine | null = null;
    try {
      resolved = await call<CanvasImageLine>(
        "ResolveCanvasImageLine",
        initial.id,
      );
    } catch {
      // The settings still open, with what the canvas holds.
    }
    try {
      video = await call<CanvasVideoLine>("ResolveCanvasVideoLine", initial.id);
    } catch {
      // Same for the video part.
    }
    setVideoLine(video);
    const now = lineRef.current;
    setSettings({
      connectionID:
        now.connectionID || (resolved?.ready ? resolved.connectionID : ""),
      model: now.connectionID ? now.model : (resolved?.model ?? ""),
      ratio: now.ratio,
      videoConnectionID:
        now.videoConnectionID || (video?.ready ? video.connectionID : ""),
      videoModel: now.videoConnectionID
        ? now.videoModel
        : now.videoModel || (video?.model ?? ""),
      videoResolution: now.videoConnectionID
        ? now.videoResolution
        : now.videoResolution || (video?.resolution ?? ""),
      voice: now.voice || video?.voice || "female",
    });
  };
  const applySettings = () => {
    if (!settings) return;
    setLine({ ...settings });
    lineRef.current = { ...settings };
    saver.markDirty();
    setSettings(null);
  };

  // ---- 连线: a character image of a script, a reference image of a shot ----
  const selectedCards = [...selected]
    .map((id) => doc.cards.find((c) => c.id === id))
    .filter((c): c is CanvasCard => !!c);
  const linkSpec =
    selectedCards.length === 2
      ? linkBetween(selectedCards[0], selectedCards[1])
      : null;
  const linkNow = linkSpec
    ? doc.links.find(
        (l) =>
          l.from === linkSpec.from &&
          l.to === linkSpec.to &&
          l.role === linkSpec.role,
      )
    : undefined;
  const toggleLink = useCallback(() => {
    if (!linkSpec) return;
    const d = hist.current.present;
    change({
      ...d,
      links: linkNow
        ? d.links.filter((l) => l.id !== linkNow.id)
        : [...d.links, { id: crypto.randomUUID(), ...linkSpec }],
    });
  }, [change, linkNow, linkSpec]);

  const handleSelectionBarAction = useCallback(
    (actionId: SelectionBarActionId) => {
      switch (actionId) {
        case "generate":
          void openGenerate();
          break;
        case "link":
          toggleLink();
          break;
        case "rename": {
          const group = selectedCards.find((c) => c.kind === "group");
          if (group) startEdit(group.id, "title");
          break;
        }
        case "ungroup":
        case "delete":
          removeSelected();
          break;
        case "group":
          createGroup();
          break;
        case "copy":
          copySelected();
          break;
      }
    },
    [
      copySelected,
      createGroup,
      openGenerate,
      removeSelected,
      selectedCards,
      startEdit,
      toggleLink,
    ],
  );

  const cutLink = (id: string) => change(unlink(hist.current.present, id));

  // ---- zoom buttons and keys ----
  const zoomTo = useCallback(
    (k: number) => {
      const area = live.current.size;
      // The middle of the viewport stays put. Steps count from where a glide
      // under way is heading, so quick presses add up.
      glideTo(zoomAround(view.current, k, area.w / 2, area.h / 2));
    },
    [glideTo],
  );
  const zoomOut = useCallback(
    () => zoomTo(glideBase().k / ZOOM_STEP),
    [zoomTo],
  );
  const zoomIn = useCallback(() => zoomTo(glideBase().k * ZOOM_STEP), [zoomTo]);
  const zoomReset = useCallback(() => zoomTo(1), [zoomTo]);
  const zoomFit = useCallback(
    () => glideTo(fitView(hist.current.present.cards, live.current.size)),
    [glideTo],
  );

  // A double press (or Enter) on a face: the card whole, at a zoom where its
  // own text can be read.
  const zoomToCard = useCallback(
    (id: string) => {
      const c = hist.current.present.cards.find((x) => x.id === id);
      if (c) glideTo(overviewFocusView(c, live.current.size));
    },
    [glideTo],
  );

  // The toolbar's focus button: the selected cards to the middle of the window.
  const focusSelected = useCallback(
    () =>
      glideTo(
        focusView(
          view.current,
          hist.current.present.cards.filter((c) =>
            live.current.selected.has(c.id),
          ),
          live.current.size,
        ),
      ),
    [glideTo],
  );

  // ---- 新手指引 ----
  // "用示例文字试试": the sample text goes into the followed 文字稿 as one undo
  // step (the field is not being edited by then: pressing the button left it).
  const tourSample = useCallback(() => {
    const id = tourRef.current?.scriptId;
    if (!id) return;
    editChange(id, "text", t("canvas.tour.sampleText"));
    endEdit(id, "text", false);
  }, [editChange, endEdit, t]);
  // From step 2 on, the 文字稿 card the walk follows is brought into view whole,
  // with room under it for the bubble (after the split the shots may land off
  // to the right, and the card with its progress and main button must stay in
  // sight).
  const tourStep = tour?.step ?? 0;
  const tourScript = tour?.scriptId ?? "";
  useEffect(() => {
    if (tourStep < 2 || !tourScript) return;
    const card = hist.current.present.cards.find((c) => c.id === tourScript);
    if (!card) return;
    moveView(
      revealView(view.current, live.current.size, card, {
        pad: 24,
        below: TOUR_BUBBLE.h + 12,
      }),
    );
  }, [tourStep, tourScript, moveView]);

  // ---- keyboard ----
  /** Move the keyboard to a card, bringing it into view first when it is not. */
  const focusCard = useCallback(
    (id: string) => {
      const c = hist.current.present.cards.find((x) => x.id === id);
      if (!c) return;
      const v = view.current;
      const area = live.current.size;
      if (!intersects(c, visibleRect(v, area, 0)))
        moveView({
          ...v,
          x: area.w / 2 - (c.x + c.w / 2) * v.k,
          y: area.h / 2 - (c.y + c.h / 2) * v.k,
        });
      wantFocus.current = id;
      setFocusId(id);
    },
    [moveView],
  );
  useEffect(() => {
    // The card the keyboard was sent to may only now be drawn.
    const id = wantFocus.current;
    const el = id ? cardEls.current.get(id) : undefined;
    if (el) {
      wantFocus.current = "";
      el.focus({ preventScroll: true });
    }
  });

  // 0.9.15: a card with the keyboard inside one of its fields or buttons keeps
  // its full body while the faces are on (swapping it would drop the focus).
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const read = () => {
      const at = document.activeElement;
      // A face's own button (the one that stops 一键做成视频) is part of the face:
      // the face stays.
      const card =
        at instanceof HTMLElement &&
        at.dataset.card === undefined &&
        !at.closest(".canvas-face")
          ? at.closest<HTMLElement>("[data-card]")
          : null;
      setHeldId(card && el.contains(card) ? (card.dataset.card ?? "") : "");
    };
    // After a blur the new focus is only known a moment later.
    const later = () => void window.setTimeout(read, 0);
    // A playing video keeps its card whole too: the film would stop mid-play. The
    // media events do not bubble, so they are heard on the way down.
    const cardOf = (e: Event) =>
      e.target instanceof HTMLVideoElement
        ? (e.target.closest<HTMLElement>("[data-card]")?.dataset.card ?? "")
        : "";
    const hold = (e: Event) => {
      const id = cardOf(e);
      if (id) setPlaying((old) => (old.has(id) ? old : new Set(old).add(id)));
    };
    const release = (e: Event) => {
      const id = cardOf(e);
      if (!id) return;
      setPlaying((old) => {
        if (!old.has(id)) return old;
        const next = new Set(old);
        next.delete(id);
        return next;
      });
    };
    el.addEventListener("focusin", read);
    el.addEventListener("focusout", later);
    el.addEventListener("play", hold, true);
    el.addEventListener("pause", release, true);
    el.addEventListener("ended", release, true);
    return () => {
      el.removeEventListener("focusin", read);
      el.removeEventListener("focusout", later);
      el.removeEventListener("play", hold, true);
      el.removeEventListener("pause", release, true);
      el.removeEventListener("ended", release, true);
    };
  }, []);

  // Once a window is drawn its own state takes over from the flag.
  useEffect(() => {
    opening.current = false;
  }, [genDialog, settings]);

  useEffect(() => {
    // A target that is no element (the document, the window) is not typing.
    const typing = (el: EventTarget | null) =>
      el instanceof Element &&
      !!el.closest("input, textarea, select, [contenteditable='true']");
    const hasOpenModal = () => {
      const l = live.current;
      return isCanvasModalOpen(
        l.picker || l.conflict || l.asking || l.settings,
        document.querySelectorAll(".ant-modal-wrap"),
      );
    };
    const mine = (e: KeyboardEvent) => {
      const target = e.target as Element | null;
      // While a window opens the focus is still on the button that opened it:
      // the keys are the window's, not the cards' behind it.
      if (opening.current || hasOpenModal()) return false;
      if (!target || typing(target)) return false;
      return target === document.body || !!root.current?.contains(target);
    };
    const onDown = (e: KeyboardEvent) => {
      if (!mine(e)) return;
      const target = e.target as Element;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const nextPointerMode = resolvePointerShortcut({
        key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        editing: false,
        modalOpen: false,
      });
      if (nextPointerMode) {
        e.preventDefault();
        setPointerMode(nextPointerMode);
        return;
      }
      const onCard = target.closest<HTMLElement>("[data-card]");
      if (key === "Enter" && onCard && !target.closest("button, a")) {
        // On a 文字稿 or 镜头 card Enter edits its text (Space selects it).
        const card = live.current.doc.cards.find(
          (c) => c.id === onCard.dataset.card,
        );
        if (card && card.kind !== "image") {
          e.preventDefault();
          // On a face (zoomed out) the card also comes close enough to be read.
          if (!e.repeat && onCard.dataset.face) zoomToCard(card.id);
          if (!e.repeat)
            startEdit(
              card.id,
              card.kind === "script"
                ? "text"
                : card.kind === "film" || card.kind === "group"
                  ? "title"
                  : "visual",
            );
          return;
        }
      }
      if (key === " " || (key === "Enter" && onCard)) {
        // On a button Space and Enter still press the button.
        if (target.closest("button, a")) return;
        e.preventDefault();
        if (onCard) {
          // On a card: select it, or take it out of the selection.
          if (e.repeat) return;
          const id = onCard.dataset.card!;
          const next = new Set(live.current.selected);
          if (!next.delete(id)) next.add(id);
          select(next);
        } else if (key === " " && !space.current) {
          space.current = true;
          setPanMode(true);
        }
        return;
      }
      if (mod && key === "z") {
        e.preventDefault();
        e.shiftKey ? doRedo() : doUndo();
      } else if (mod && key === "y") {
        e.preventDefault();
        doRedo();
      } else if (mod && key === "a") {
        e.preventDefault();
        select(new Set(live.current.doc.cards.map((c) => c.id)));
      } else if (
        mod &&
        key === "c" &&
        !e.shiftKey &&
        !e.altKey &&
        live.current.selected.size > 0
      ) {
        e.preventDefault();
        copySelected();
      } else if (mod && key === "g" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        createGroup();
      } else if (key.startsWith("Arrow") && !target.closest("button, a")) {
        const dir: Direction =
          key === "ArrowLeft"
            ? "left"
            : key === "ArrowRight"
              ? "right"
              : key === "ArrowUp"
                ? "up"
                : "down";
        const dx = dir === "left" ? -1 : dir === "right" ? 1 : 0;
        const dy = dir === "up" ? -1 : dir === "down" ? 1 : 0;
        const ids = live.current.selected;
        if (e.altKey) return;
        e.preventDefault();
        if (mod && e.shiftKey) {
          // Ctrl + Shift + arrow: the selected cards bigger (right, up) or smaller.
          if (ids.size) resizeBy(ids, dx - dy > 0 ? KEY_SCALE : 1 / KEY_SCALE);
        } else if (mod) {
          // Ctrl + arrow: the keyboard moves to the next card that way.
          const cards = live.current.doc.cards;
          const from =
            cards.find((c) => c.id === onCard?.dataset.card) ??
            cards.find((c) => c.id === focusRef.current) ??
            cards.find((c) => ids.has(c.id));
          const to = from
            ? neighbourInDirection(cards, from, dir)
            : (cards[0] ?? null);
          if (to) focusCard(to.id);
        } else if (ids.size) {
          nudge(ids, dx, dy, e.shiftKey ? 50 : 10);
        } else if (onCard) {
          // A card has the focus and nothing is selected: the arrows walk the cards.
          const from = live.current.doc.cards.find(
            (c) => c.id === onCard.dataset.card,
          );
          const to = from
            ? neighbourInDirection(live.current.doc.cards, from, dir)
            : null;
          if (to) focusCard(to.id);
        } else {
          const v = view.current;
          moveView({ ...v, x: v.x - dx * 80, y: v.y - dy * 80 });
        }
      } else if (mod || e.altKey) {
        return;
      } else if (key === "Delete" || key === "Backspace") {
        e.preventDefault();
        removeSelected();
      } else if (key === "Escape") {
        if (live.current.selected.size) select(new Set());
      } else if (key === "+" || key === "=") {
        zoomIn();
      } else if (key === "-") {
        zoomOut();
      } else if (key === "0") {
        zoomReset();
      } else if (key === "1") {
        zoomFit();
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === " " && space.current) {
        space.current = false;
        setPanMode(false);
      }
    };
    const onBlur = () => {
      space.current = false;
      setPanMode(false);
    };
    const onPaste = (e: ClipboardEvent) => {
      if (hasOpenModal()) return;
      const target = e.target ?? document.activeElement;
      if (!(target instanceof Element) || typing(target)) return;
      if (target !== document.body && !root.current?.contains(target)) return;

      const dt = e.clipboardData;
      if (!dt) return;
      let imageFile: File | null = null;
      if (dt.items) {
        for (const item of Array.from(dt.items)) {
          if (item.kind === "file" && item.type.startsWith("image/")) {
            imageFile = item.getAsFile();
            if (imageFile) break;
          }
        }
      }
      if (!imageFile && dt.files) {
        for (const file of Array.from(dt.files)) {
          if (file.type.startsWith("image/")) {
            imageFile = file;
            break;
          }
        }
      }
      const text = dt.getData("text/plain") ?? "";
      const kind = classifyPasteInput({
        hasImage: !!imageFile,
        text,
        memoryPayload: clipboardRef.current,
      });
      if (kind === "image" && imageFile) {
        e.preventDefault();
        void pasteImageFile(imageFile);
      } else if (kind === "canvas" && clipboardRef.current) {
        e.preventDefault();
        pasteFromPayload(clipboardRef.current);
      } else if (kind === "text") {
        e.preventDefault();
        pastePlainText(text);
      }
    };
    document.addEventListener("keydown", onDown);
    document.addEventListener("keyup", onUp);
    document.addEventListener("paste", onPaste);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onDown);
      document.removeEventListener("keyup", onUp);
      document.removeEventListener("paste", onPaste);
      window.removeEventListener("blur", onBlur);
    };
  }, [
    doUndo,
    doRedo,
    createGroup,
    copySelected,
    pasteFromPayload,
    pastePlainText,
    pasteImageFile,
    removeSelected,
    select,
    zoomIn,
    zoomOut,
    zoomReset,
    zoomFit,
    moveView,
    focusCard,
    startEdit,
    zoomToCard,
  ]);

  // Alt: an image let go over a script or shot with Alt held is linked to it.
  // The key does nothing else: on Windows, pressing and letting go of Alt
  // would move the focus to the window menu. The target lights up the moment
  // Alt goes down, and goes back when it comes up.
  useEffect(() => {
    const onAlt = (e: KeyboardEvent) => {
      if (e.key !== "Alt") return;
      const target = e.target as Element | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']"))
        return;
      e.preventDefault();
      const g = gesture.current;
      if (g?.kind === "drag") {
        g.alt = e.type === "keydown";
        dropHintRef.current(g);
      }
    };
    document.addEventListener("keydown", onAlt);
    document.addEventListener("keyup", onAlt);
    return () => {
      document.removeEventListener("keydown", onAlt);
      document.removeEventListener("keyup", onAlt);
    };
  }, []);

  // Arrow keys move the selected cards; a run of presses is one undo step.
  function nudge(ids: Set<string>, dx: number, dy: number, by: number) {
    const d = hist.current.present;
    const next = {
      ...d,
      cards: d.cards.map((c) =>
        ids.has(c.id) ? { ...c, x: c.x + dx * by, y: c.y + dy * by } : c,
      ),
    };
    keyStep(`move:${[...ids].sort().join(",")}`, next);
  }
  // Ctrl + Shift + arrow: the selected cards bigger or smaller, about their centres.
  function resizeBy(ids: Set<string>, factor: number) {
    const d = hist.current.present;
    let any = false;
    const next = {
      ...d,
      cards: d.cards.map((c) => {
        if (!ids.has(c.id)) return c;
        const scaled = scaleCard(c, factor);
        if (scaled !== c) any = true;
        return scaled;
      }),
    };
    if (any) keyStep(`size:${[...ids].sort().join(",")}`, next);
  }
  // A run of the same key action is one step in the undo history.
  function keyStep(sig: string, next: Doc) {
    const n = nudged.current;
    const now = Date.now();
    if (n.key === sig && now - n.at < NUDGE_MERGE_MS) {
      apply(amend(hist.current, next));
    } else {
      apply(commit(hist.current, next));
    }
    nudged.current = { at: now, key: sig };
  }

  // ---- pointer ----
  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0 && e.button !== 1) return;
    const target = e.target as HTMLElement;
    if (target.closest("button, a, input, textarea, [data-nodrag]")) return;
    // Grabbing the canvas or a card stops a zoom glide where it is.
    stopGlide();
    const el = e.currentTarget;
    const p = point(e);
    const w = world(p);
    const pan = e.button === 1 || space.current;
    const handle = target.closest<HTMLElement>("[data-handle]");
    const cardEl = target.closest<HTMLElement>("[data-card]");
    let zoomOnRelease: string | undefined;
    if (cardEl && !pan && !handle && e.button === 0) {
      const now = performance.now();
      // 0.9.15: a second press on the same face, let go without a drag, brings
      // the card close enough to be read (the first press selected it as usual).
      if (cardEl.dataset.face && !e.shiftKey && !e.altKey) {
        const was = lastFace.current;
        if (
          was &&
          was.id === cardEl.dataset.card &&
          now - was.at < DOUBLE_CLICK_MS
        ) {
          lastFace.current = null;
          zoomOnRelease = was.id;
        } else lastFace.current = { id: cardEl.dataset.card!, at: now };
      }
      // A second press on the same text opens it for editing.
      const field = target.closest<HTMLElement>("[data-field]")?.dataset
        .field as Field | undefined;
      const last = lastDown.current;
      if (
        field &&
        !e.shiftKey &&
        last &&
        last.id === cardEl.dataset.card &&
        last.field === field &&
        now - last.at < DOUBLE_CLICK_MS
      ) {
        lastDown.current = null;
        e.preventDefault();
        startEdit(last.id, field);
        return;
      }
      lastDown.current = field
        ? { id: cardEl.dataset.card!, field, at: now }
        : null;
    }
    const origin = { sx: p.x, sy: p.y, last: p };
    let g: Gesture;
    if (pan) {
      g = {
        kind: "pan",
        ...origin,
        wx: w.x,
        wy: w.y,
        moved: false,
        clearOnClick: false,
      };
    } else if (handle && cardEl) {
      const card = live.current.doc.cards.find(
        (c) => c.id === cardEl.dataset.card,
      );
      if (!card) return;
      const start = { x: card.x, y: card.y, w: card.w, h: card.h };
      const corner = handle.dataset.handle as Corner;
      const at = cornerOf(start, corner);
      g = {
        kind: "resize",
        ...origin,
        id: card.id,
        corner,
        start,
        now: start,
        grab: { x: at.x - w.x, y: at.y - w.y },
        began: false,
        free: isGroupCard(card),
      };
    } else if (cardEl) {
      const id = cardEl.dataset.card!;
      let sel = live.current.selected;
      let toggleOff: string | undefined;
      let only: string | undefined;
      if (e.shiftKey) {
        if (sel.has(id)) toggleOff = id;
        else sel = new Set(sel).add(id);
      } else if (!sel.has(id)) sel = new Set([id]);
      else only = id;
      if (sel !== live.current.selected) select(sel);
      const starts = new Map<string, Pt>();
      for (const c of live.current.doc.cards) {
        if (!sel.has(c.id)) continue;
        starts.set(c.id, { x: c.x, y: c.y });
        // Snapshot non-group cards whose centers are inside the group at drag start.
        if (isGroupCard(c)) {
          for (const m of membersOfGroup(live.current.doc.cards, c)) {
            if (!starts.has(m.id)) starts.set(m.id, { x: m.x, y: m.y });
          }
        }
      }
      g = {
        kind: "drag",
        ...origin,
        wx: w.x,
        wy: w.y,
        ids: [...starts.keys()],
        origin: starts,
        moved: false,
        dx: 0,
        dy: 0,
        alt: e.altKey,
        toggleOff,
        only,
        zoomTo: zoomOnRelease,
      };
    } else {
      const blank = resolveBlankPointerAction({
        pointerMode: pointerModeRef.current,
        shiftKey: e.shiftKey,
        spaceHeld: space.current,
        middleButton: e.button === 1,
      });
      if (blank.kind === "box") {
        g = {
          kind: "box",
          ...origin,
          wx: w.x,
          wy: w.y,
          base: blank.replaceSelection
            ? new Set()
            : new Set(live.current.selected),
          moved: false,
          clearOnClick: blank.replaceSelection,
        };
      } else {
        g = {
          kind: "pan",
          ...origin,
          wx: w.x,
          wy: w.y,
          moved: false,
          clearOnClick: true,
        };
      }
    }
    gesture.current = g;
    el.setPointerCapture(e.pointerId);
    setGesturing(g.kind);
  }

  // An image dragged alone over a script or shot says what letting go with Alt
  // would make of it. Only a change of target or of Alt is a render: the drag
  // itself stays out of React.
  function showDropHint(g: Extract<Gesture, { kind: "drag" }>) {
    let next: LinkHint | null = null;
    const cards = hist.current.present.cards;
    const dragged =
      g.moved && g.ids.length === 1
        ? cards.find((c) => c.id === g.ids[0])
        : undefined;
    if (dragged) {
      const target = linkTarget(cards, dragged, world(g.last));
      const spec = target && linkBetween(dragged, target);
      if (target && spec)
        next = { id: target.id, role: spec.role, armed: g.alt };
    }
    const was = hintRef.current;
    if (was?.id === next?.id && was?.armed === next?.armed) return;
    hintRef.current = next;
    setLinkHint(next);
  }
  const dropHintRef = useRef(showDropHint);
  dropHintRef.current = showDropHint;

  // Applies the pointer at p (stage pixels) to the gesture. Called for every
  // pointer move, and again after the wheel zoomed in the middle of it.
  function applyGesture(g: Gesture, p: Pt) {
    g.last = p;
    const k = view.current.k;
    const slow = Math.hypot(p.x - g.sx, p.y - g.sy) < DRAG_SLOP;
    if (g.kind === "pan") {
      if (!g.moved && slow) return;
      g.moved = true;
      // The point that was grabbed stays under the pointer.
      view.current = { x: p.x - g.wx * k, y: p.y - g.wy * k, k };
      paintView(layer.current, stage.current, view.current);
      showView();
    } else if (g.kind === "drag") {
      if (!g.moved && slow) return;
      g.moved = true;
      const w = world(p);
      // The whole group's offset is rounded once, so the cards keep their
      // distances and what is shown is what is saved.
      g.dx = Math.round(w.x - g.wx);
      g.dy = Math.round(w.y - g.wy);
      for (const id of g.ids) {
        const o = g.origin.get(id)!;
        const el = cardEls.current.get(id);
        if (el)
          el.style.transform = `translate(${o.x + g.dx}px, ${o.y + g.dy}px)`;
      }
      showDropHint(g);
    } else if (g.kind === "resize") {
      if (!g.began && slow) return;
      g.began = true;
      const w = world(p);
      const targetPt = { x: w.x + g.grab.x, y: w.y + g.grab.y };
      g.now = g.free
        ? resizeGroupFromCorner(g.start, g.corner, targetPt)
        : resizeFromCorner(g.start, g.corner, targetPt, true);
      const el = cardEls.current.get(g.id);
      if (el) {
        el.style.transform = `translate(${g.now.x}px, ${g.now.y}px)`;
        el.style.width = `${g.now.w}px`;
        el.style.height = `${g.now.h}px`;
        // A text card scales its contents with its size.
        const base = Number(el.dataset.base);
        if (base) el.style.setProperty("--s", String(g.now.w / base));
      }
    } else if (g.kind === "box") {
      if (!g.moved && slow) return;
      g.moved = true;
      const from = screenOf({ x: g.wx, y: g.wy });
      const r = rectFrom(from, p);
      const b = boxEl.current;
      if (b) {
        b.hidden = r.w < DRAG_SLOP && r.h < DRAG_SLOP;
        b.style.transform = `translate(${r.x}px, ${r.y}px)`;
        b.style.width = `${r.w}px`;
        b.style.height = `${r.h}px`;
      }
      const wr = rectFrom({ x: g.wx, y: g.wy }, world(p));
      const hit = new Set(g.base);
      for (const c of live.current.doc.cards)
        if (intersects(c, wr)) hit.add(c.id);
      if (!same(hit, live.current.selected)) select(hit);
    }
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (g?.kind === "drag") g.alt = e.altKey;
    if (g) applyGesture(g, point(e));
  }

  function endGesture(
    e: ReactPointerEvent<HTMLDivElement>,
    cancelled: boolean,
  ) {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    setGesturing("");
    if (hintRef.current) {
      hintRef.current = null;
      setLinkHint(null);
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
    const d = hist.current.present;
    if (g.kind === "pan") {
      if (g.moved) {
        saver.markDirty();
        // The first drag of the empty background, with a few cards about.
        if (g.clearOnClick && !cancelled) tips.panned(d.cards.length);
      } else if (g.clearOnClick && !cancelled && live.current.selected.size)
        select(new Set());
    } else if (g.kind === "drag") {
      const putBack = () => {
        for (const id of g.ids) {
          const o = g.origin.get(id)!;
          const el = cardEls.current.get(id);
          if (el) el.style.transform = `translate(${o.x}px, ${o.y}px)`;
        }
      };
      // Let go with Alt held over a script or shot: an image that is alone is
      // linked to it (one step) and goes back to where it was.
      const dragged =
        g.ids.length === 1 ? d.cards.find((c) => c.id === g.ids[0]) : undefined;
      const target =
        g.moved && !cancelled && e.altKey && dragged
          ? linkTarget(d.cards, dragged, world(point(e)))
          : null;
      if (target && dragged) {
        putBack();
        const next = linkByDrop(d, dragged, target);
        if (next !== d) change(next);
      } else if (g.moved && !cancelled && (g.dx !== 0 || g.dy !== 0)) {
        change({
          ...d,
          cards: d.cards.map((c) => {
            const o = g.origin.get(c.id);
            return o ? { ...c, x: o.x + g.dx, y: o.y + g.dy } : c;
          }),
        });
      } else if (g.moved) {
        putBack();
      } else if (!cancelled) {
        if (g.zoomTo) zoomToCard(g.zoomTo);
        if (g.toggleOff) {
          const next = new Set(live.current.selected);
          next.delete(g.toggleOff);
          select(next);
        } else if (g.only) select(new Set([g.only]));
      }
    } else if (g.kind === "resize") {
      const el = cardEls.current.get(g.id);
      // A click on a handle, or a drag that ended where it began, changes
      // nothing and is no step in the history.
      if (cancelled || !g.began || sameRect(g.now, g.start)) {
        if (el) {
          el.style.transform = `translate(${g.start.x}px, ${g.start.y}px)`;
          el.style.width = `${g.start.w}px`;
          el.style.height = `${g.start.h}px`;
          const base = Number(el.dataset.base);
          if (base) el.style.setProperty("--s", String(g.start.w / base));
        }
      } else {
        const r = g.now;
        change({
          ...d,
          cards: d.cards.map((c) =>
            c.id === g.id ? { ...c, x: r.x, y: r.y, w: r.w, h: r.h } : c,
          ),
        });
      }
    } else if (g.kind === "box") {
      if (boxEl.current) boxEl.current.hidden = true;
      if (
        !g.moved &&
        g.clearOnClick &&
        !cancelled &&
        live.current.selected.size
      )
        select(new Set());
    }
  }

  const register = useCallback((id: string, el: HTMLElement | null) => {
    if (el) cardEls.current.set(id, el);
    else cardEls.current.delete(id);
  }, []);

  // ---- what is drawn ----
  const dpr = window.devicePixelRatio || 1;
  const area = visibleRect(shown, size, CULL_MARGIN);
  // 0.9.15: zoomed out too far to read a card, it shows its simple face. The
  // 新手指引 points at things inside full cards, so no face while it runs.
  // The ref is written while drawing on purpose: it only remembers the answer of
  // this render for the next one (the hysteresis), and drawing twice with the
  // same zoom gives the same answer, so a repeated or discarded render does no harm.
  const outNow = isOverview(shown.k, zoomedOut.current);
  zoomedOut.current = outNow;
  const faces = outNow && tour === null;
  const cards = doc.cards;
  const single = selected.size === 1;
  const inView: { c: CanvasCard; n: number }[] = [];
  // Only the cards near the view keep a remembered image size.
  const nextTiers = new Map<string, Tier>();
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    if (!intersects(c, area)) continue;
    nextTiers.set(
      c.id,
      pickTier(Math.max(c.w, c.h) * rest * dpr, tiers.current.get(c.id)),
    );
    inView.push({ c, n: i + 1 });
  }
  tiers.current = nextTiers;
  // One card is in the Tab order: the one the keyboard was on, else a selected
  // one, else the first that is drawn.
  const tabId =
    inView.find((v) => v.c.id === focusId)?.c.id ??
    inView.find((v) => selected.has(v.c.id))?.c.id ??
    inView[0]?.c.id;
  // What a text card needs to know besides itself. The objects are kept while
  // their contents stay the same, so a card is not drawn again for nothing.
  const stale = useMemo(() => staleScripts(cards), [cards]);
  const shotCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of cards)
      if (isShot(c)) m.set(c.scriptID, (m.get(c.scriptID) ?? 0) + 1);
    return m;
  }, [cards]);
  const waitingShots = useMemo(
    () =>
      shotIdsWhere(cards, (c) =>
        (c.requests ?? []).some((r) => stillMaking(imageStates, r)),
      ),
    [cards, imageStates],
  );
  const clipWaitingShots = useMemo(
    () =>
      shotIdsWhere(cards, (c) =>
        (c.clipRequests ?? []).some((r) => stillMakingClip(clipStates, r)),
      ),
    [cards, clipStates],
  );
  // The shots whose latest pictures / clips failed (named on their script's card).
  const failedImageShots = useMemo(
    () =>
      shotIdsWhere(cards, (c) =>
        latestRequestFailed(
          c.requests,
          (c.candidates?.length ?? 0) > 0,
          (r) => imageStates.get(r)?.state === "failed",
        ),
      ),
    [cards, imageStates],
  );
  const failedClipShots = useMemo(
    () =>
      shotIdsWhere(cards, (c) =>
        latestRequestFailed(
          c.clipRequests,
          (c.clips?.length ?? 0) > 0,
          (r) => clipStates.get(r)?.state === "failed",
        ),
      ),
    [cards, clipStates],
  );
  // The same answer the rail's ring is made of: the numbers of 出图 and 片段 on
  // a script's card are its own part of it (progress.scripts), not counted again.
  const railProgress = useCanvasProgress().data;
  // What one picture usually takes on this canvas's image model and size (from
  // the records of this computer; the 下一步 line of 出图 says it). Asked once per
  // canvas and kept: it is asked again only when the canvas's 出图设置 or 画面比例
  // that were saved change, never after an action (see notImages).
  const lineKey = `${line.connectionID}|${line.model}|${line.ratio}`;
  const [savedLine, setSavedLine] = useState(lineKey);
  useEffect(() => {
    // The program reads the saved canvas: ask when the change has been saved.
    if (saver.state === "saved") setSavedLine(lineKey);
  }, [saver.state, lineKey]);
  const imageMs =
    useData<ImageTiming>(
      [IMAGE_TIMING_KEY, initial.id, savedLine],
      "CanvasImageTiming",
      [initial.id],
    ).data?.medianMS ?? null;
  // The scripts that have a 成片 card.
  const filmScripts = useMemo(
    () => new Set(cards.filter(isFilm).map((c) => c.scriptID)),
    [cards],
  );
  const hasFilmCard = filmScripts.size > 0;
  useEffect(() => {
    if (!hasFilmCard) return;
    let alive = true;
    call<boolean>("HasFFmpeg")
      .then((ok) => {
        if (alive) setHasFFmpeg(ok);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [hasFilmCard]);
  // The place of each script among the scripts (for the accessible names).
  const scriptNo = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of cards) if (isScript(c)) m.set(c.id, m.size + 1);
    return m;
  }, [cards]);
  // The 角色图 and 参考图 slots of every 文字稿 and 镜头 card (one pass over the
  // document, only when its cards or links change).
  const slots = useMemo(() => {
    const byID = new Map(doc.cards.map((c) => [c.id, c]));
    const bySlot = new Map<string, NonNullable<ReturnType<typeof linkSlot>>>();
    for (const c of doc.cards) {
      const slot =
        c.kind === "script" || c.kind === "shot"
          ? linkSlot(doc, c, byID)
          : null;
      if (slot) bySlot.set(c.id, slot);
    }
    return bySlot;
  }, [doc]);
  const slotInfo = (id: string): SlotInfo => {
    const s = slots.get(id);
    const next: SlotInfo = {
      images: s?.images ?? [],
      room: s?.room ?? 0,
      shared: s?.shared ?? 0,
    };
    // The same content is the same object, so the card is not drawn again.
    const old = infos.current.slot.get(id);
    if (old && JSON.stringify(old) === JSON.stringify(next)) return old;
    infos.current.slot.set(id, next);
    return next;
  };
  const infos = useRef({
    slot: new Map<string, SlotInfo>(),
    script: new Map<string, ScriptInfo>(),
    shot: new Map<string, ShotInfo>(),
    film: new Map<string, FilmInfo>(),
    stats: new Map<string, FilmStats>(),
    next: new Map<string, NextStep>(),
  });
  // The next step of a script: what its 文字稿 card and its 成片 card both show.
  // The same answer is the same object, so the cards are not drawn again.
  const nextOf = (script: CanvasScriptCard): NextStep => {
    const filmCard = filmCardOf(cards, script.id);
    const split = splits.get(script.id);
    const filmID = filmCard ? filmInProgress(filmCard, filmStates) : "";
    // When the clips of this script began: the earliest of its requests still waiting.
    let clipsSince: string | undefined;
    for (const c of cards)
      if (isShot(c) && c.scriptID === script.id)
        for (const r of c.clipRequests ?? []) {
          const at = clipStates.get(r)?.startedAt;
          if (
            at &&
            stillMakingClip(clipStates, r) &&
            (!clipsSince || at < clipsSince)
          )
            clipsSince = at;
        }
    const next = scriptNextStep(cards, script, {
      stale: stale.has(script.id),
      splitting: split?.state === "running",
      makingImages: waitingShots,
      makingClips: clipWaitingShots,
      filmMade: !!filmCard && !!chosenFilmOf(filmCard, filmStates),
      models,
      characterImages: slots.get(script.id)?.images.length ?? 0,
      progress: railProgress,
      startedAt: {
        split: split?.state === "running" ? split.startedAt : undefined,
        clips: clipsSince,
        film: filmID ? filmStates.get(filmID)?.createdAt : undefined,
      },
      makingFilm: !!filmID,
      failedImages: failedImageShots,
      failedClips: failedClipShots,
      imageMs,
    });
    const old = infos.current.next.get(script.id);
    if (old && JSON.stringify(old) === JSON.stringify(next)) return old;
    infos.current.next.set(script.id, next);
    return next;
  };
  // 一键做成视频 (0.9.15): the driver and what a script's card shows of it (the
  // rules are autopilot.ts's; which script is on it is in-memory state, not the canvas).
  const auto = useAutopilot({
    canvasID: initial.id,
    cards,
    models,
    hasFFmpeg,
    imageStates,
    clipStates,
    filmStates,
    imageMs,
    license,
    nextOf,
    actions,
    hist,
    imageStatesRef,
    clipStatesRef,
    change,
    flush: savedPatiently,
    setSplits,
    submitDraw,
    submitClips,
    filmStart,
    redownload: redownloadQuiet,
    makeFilm,
    announce: setAnnouncement,
  });
  autoDrive.current = auto;
  autoRef.current = auto.api;
  const keep = <T extends object>(
    cache: Map<string, T>,
    id: string,
    next: T,
  ) => {
    const prev = cache.get(id);
    if (
      prev &&
      (Object.keys(next) as (keyof T)[]).every((k) => prev[k] === next[k])
    )
      return prev;
    cache.set(id, next);
    return next;
  };
  const visibleGroups: ReactNode[] = [];
  const visibleCards: ReactNode[] = [];
  for (const { c, n } of inView) {
    let script: ScriptInfo | undefined;
    let shot: ShotInfo | undefined;
    let film: FilmInfo | undefined;
    if (isScript(c)) {
      const count = shotCounts.get(c.id) ?? 0;
      const next = nextOf(c);
      script = keep(infos.current.script, c.id, {
        next,
        auto: auto.viewOf(c, next),
        no: scriptNo.get(c.id) ?? n,
        slot: slotInfo(c.id),
        canvasID: initial.id,
        llm: models.llm,
        split: splits.get(c.id),
        shotCount: count,
        canDraw:
          count > 0 &&
          !splits.has(c.id) &&
          cards.some(
            (x) => isShot(x) && x.scriptID === c.id && !waitingShots.has(x.id),
          ),
        canClip:
          count > 0 &&
          !splits.has(c.id) &&
          cards.some(
            (x) =>
              isShot(x) &&
              x.scriptID === c.id &&
              (x.candidates?.length ?? 0) > 0 &&
              !clipWaitingShots.has(x.id),
          ),
      });
    } else if (isShot(c)) {
      shot = keep(infos.current.shot, c.id, {
        stale: stale.has(c.scriptID),
        scriptNo: scriptNo.get(c.scriptID) ?? 0,
        splitting: splits.has(c.scriptID),
        // Only this shot's own states: another shot's images arriving do not
        // draw this card again.
        states: ownStates(
          infos.current.shot.get(c.id)?.states,
          c.requests,
          imageStates,
        ),
        ratio: line.ratio,
        clipStates: ownStates(
          infos.current.shot.get(c.id)?.clipStates,
          c.clipRequests,
          clipStates,
        ),
        framing: framing.has(c.id),
        slot: slotInfo(c.id),
      });
    } else if (isFilm(c)) {
      // The same numbers give the same object, so the card is not drawn again.
      const raw = filmShotStats(cards, c.scriptID);
      const old = infos.current.stats.get(c.id);
      const stats =
        old &&
        old.total === raw.total &&
        old.withClip === raw.withClip &&
        old.seconds === raw.seconds &&
        old.missing.join() === raw.missing.join()
          ? old
          : raw;
      infos.current.stats.set(c.id, stats);
      const owner = cards.find((x) => x.id === c.scriptID);
      film = keep(infos.current.film, c.id, {
        scriptNo: scriptNo.get(c.scriptID) ?? 0,
        stats,
        next: owner && isScript(owner) ? nextOf(owner) : undefined,
        states: ownStates(
          infos.current.film.get(c.id)?.states,
          c.films,
          filmStates,
        ),
        splitting: splits.has(c.scriptID),
        hasFFmpeg,
        poster: faces ? filmPoster(shotsOf(cards, c.scriptID)) : "",
      });
    }
    const node = (
      <CanvasCardView
        key={c.id}
        card={c}
        n={n}
        selected={selected.has(c.id)}
        handles={(selected.has(c.id) && single) || hoverId === c.id}
        tabbable={c.id === tabId}
        tier={nextTiers.get(c.id)!}
        register={register}
        ops={ops}
        editing={editing?.id === c.id ? editing.field : null}
        script={script}
        shot={shot}
        film={film}
        overview={
          faces &&
          hasFace(c) &&
          editing?.id !== c.id &&
          heldId !== c.id &&
          !playing.has(c.id)
        }
      />
    );
    if (isGroupCard(c)) visibleGroups.push(node);
    else visibleCards.push(node);
  }
  const onCanvas = useMemo(
    () =>
      new Set(cards.flatMap((c) => (c.kind === "image" ? [c.assetID] : []))),
    [cards],
  );
  // The slot whose picker is open; the last one stays while the picker closes.
  const openSlot = slotTarget ? slots.get(slotTarget) : undefined;
  const lastSlot = useRef<typeof openSlot>(undefined);
  if (openSlot) lastSlot.current = openSlot;
  const shownSlot = openSlot ?? lastSlot.current;
  const cardAt = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);
  // The layer and the dots are placed by where the view is now, not by the last
  // state: a glide moves them between two renders and a render must never put
  // them back.
  const viewNow = view.current;
  const stageStyle: CSSProperties = gridStyle(viewNow);
  const layerStyle = {
    transform: viewTransform(viewNow),
    "--k": viewNow.k,
  } as CSSProperties;
  const percent = Math.round(shown.k * 100);

  const reload = async () => {
    try {
      const latest =
        saver.latest ?? (await call<Canvas>("GetCanvas", initial.id));
      // What was not saved is given up: the next page starts from the server's.
      saver.discard();
      onReload(latest);
    } catch (e) {
      notification.error({
        message: t("canvas.loadFailed"),
        description: canvasErrorText(e),
      });
    }
  };
  // The conflict dialog says the unsaved changes are lost, so this needs no
  // second question.
  const backToList = () => {
    saver.discard();
    nav("/canvas");
  };

  // 整理画布 (0.9.16).
  const arrange = useArrange({
    hist,
    present: doc,
    generations: gensRef,
    ratio: line.ratio,
    size,
    change,
    undo: doUndo,
    glideTo,
  });
  const arrangeBlocked = !cards.length
    ? "empty"
    : editing !== null
      ? "editing"
      : cards.some((c) => c.kind === "script" && auto.api.going(c.id))
        ? "autopilot"
        : undefined;
  const handleToolbarAction = (id: ToolbarButtonId) => {
    switch (id) {
      case "mode":
        setPointerMode((m) => (m === "hand" ? "select" : "hand"));
        return;
      case "undo":
        return doUndo();
      case "redo":
        return doRedo();
      case "focus":
        return focusSelected();
      case "arrange":
        return arrange();
      case "import":
        return void importLocal();
      case "addScript":
        return addScript();
      case "pick":
        return setPicker(true);
      case "generate":
        return void openGenerate();
      case "group":
        return createGroup();
      case "settings":
        return void openSettings();
      case "delete":
        return removeSelected();
    }
  };
  const stageClass =
    "canvas-stage" +
    (pointerMode === "select" ? " is-select-mode" : "") +
    (panMode ? " is-space" : "") +
    (gesturing === "pan" ? " is-panning" : "");
  // The same element until the width class or the language changes, so the
  // memoised zoom controls are not drawn again for every frame of a pan.
  const help = useMemo(
    () => (
      <Popover
        trigger="click"
        placement="topRight"
        open={helpOpen}
        onOpenChange={setHelpOpen}
        content={
          <div className="canvas-help-pop">
            <Shortcuts className="canvas-hint-list" />
            <Button
              size="small"
              data-onboarding="replay"
              onClick={() => {
                setHelpOpen(false);
                replayTour();
              }}
            >
              {t("canvas.tour.replay")}
            </Button>
          </div>
        }
      >
        <Button
          type="text"
          icon={<QuestionCircleOutlined aria-hidden="true" />}
          aria-label={t("canvas.hint.label")}
          className="canvas-help"
        />
      </Popover>
    ),
    [lang, helpOpen, replayTour],
  );
  return (
    <div className="canvas-editor" ref={root}>
      <header className={narrow ? "canvas-bar is-narrow" : "canvas-bar"}>
        <div className="canvas-bar-left">
          <Tooltip title={t("canvas.back")}>
            <Button
              type="text"
              icon={<ArrowLeftOutlined aria-hidden="true" />}
              aria-label={t("canvas.back")}
              onClick={() => nav("/canvas")}
            />
          </Tooltip>
          <h1 className="canvas-title" title={saver.name}>
            {saver.name}
          </h1>
          <SaveStatus state={saver.state} onRetry={() => void saver.flush()} />
        </div>
      </header>
      {pollError && (
        <div className="canvas-banner" role="status">
          <WarningOutlined aria-hidden="true" />
          <span>{t("canvas.images.pollFailed", { reason: pollError })}</span>
        </div>
      )}
      {clipPollError && (
        <div className="canvas-banner" role="status">
          <WarningOutlined aria-hidden="true" />
          <span>{t("canvas.clips.pollFailed", { reason: clipPollError })}</span>
        </div>
      )}
      {saver.state === "failed" && (
        <div className="canvas-banner">
          <WarningOutlined aria-hidden="true" />
          <span>
            {saver.error
              ? t("canvas.status.reason", { reason: saver.error })
              : t("canvas.status.failed")}
          </span>
        </div>
      )}
      <div className="canvas-body">
        <div
          ref={stage}
          className={stageClass}
          style={stageStyle}
          tabIndex={0}
          role="region"
          aria-label={t("canvas.area")}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endGesture(e, false)}
          onPointerCancel={(e) => endGesture(e, true)}
          onPointerOver={(e) => {
            if (e.pointerType !== "mouse") return;
            const id =
              (e.target as HTMLElement).closest<HTMLElement>("[data-card]")
                ?.dataset.card ?? "";
            setHoverId(id);
          }}
          onPointerLeave={() => setHoverId("")}
          onMouseDown={(e) => {
            if (e.button === 1) e.preventDefault();
            // A click does not put the keyboard on a card (Space would then
            // select it instead of panning); the canvas keeps the focus.
            else if ((e.target as HTMLElement).closest("[data-card]")) {
              e.preventDefault();
              stage.current?.focus({ preventScroll: true });
            }
          }}
          onFocus={(e) => {
            const card = (e.target as HTMLElement).closest<HTMLElement>(
              "[data-card]",
            );
            if (card?.dataset.card) setFocusId(card.dataset.card);
          }}
          onAuxClick={(e) => e.preventDefault()}
          onDragStart={(e) => e.preventDefault()}
        >
          <div ref={layer} className="canvas-layer" style={layerStyle}>
            {visibleGroups}
            <svg className="canvas-links" aria-hidden="true">
              {doc.links.map((l) => {
                const a = cardAt.get(l.from);
                const b = cardAt.get(l.to);
                if (!a || !b) return null;
                const at = {
                  x1: a.x + a.w / 2,
                  y1: a.y + a.h / 2,
                  x2: b.x + b.w / 2,
                  y2: b.y + b.h / 2,
                };
                const mid = linkMidpoint(a, b);
                const r = 11 / shown.k;
                return (
                  <g key={l.id} className="canvas-link">
                    <line className={`is-${l.role}`} {...at} />
                    <line className="canvas-link-hit" {...at} />
                    <g
                      className="canvas-link-x"
                      data-nodrag
                      data-link={l.id}
                      transform={`translate(${mid.x} ${mid.y})`}
                      onClick={() => cutLink(l.id)}
                    >
                      <title>{t("canvas.link.remove")}</title>
                      <circle r={r} />
                      <path
                        d={`M ${-r * 0.4} ${-r * 0.4} L ${r * 0.4} ${r * 0.4} M ${r * 0.4} ${-r * 0.4} L ${-r * 0.4} ${r * 0.4}`}
                      />
                    </g>
                  </g>
                );
              })}
            </svg>
            {visibleCards}
            {/* The places kept for pictures that are being made: not cards (they
                cannot be selected or linked); a press goes through to the canvas. */}
            {generations.flatMap((g) => {
              const problem = sending.current.has(g.id)
                ? null
                : generationProblem(
                    imageStates.get(g.id),
                    unsentGens.includes(g.id),
                  );
              return openSlots(g).map((s, i) => (
                <GenerationSlot
                  key={`${g.id}:${(g.placed?.length ?? 0) + i}`}
                  g={g}
                  slot={s}
                  first={i === 0}
                  problem={problem}
                  onRetry={(x) => void retryGeneration(x)}
                  onIgnore={(x) => void ignoreGeneration(x)}
                />
              ));
            })}
            {linkHint &&
              (() => {
                const c = cardAt.get(linkHint.id);
                if (!c) return null;
                return (
                  <div
                    className={
                      "canvas-link-hint" + (linkHint.armed ? " is-armed" : "")
                    }
                    aria-hidden="true"
                    style={{
                      transform: `translate(${c.x}px, ${c.y}px)`,
                      width: c.w,
                      height: c.h,
                    }}
                  >
                    <span>
                      {t(
                        linkHint.role === "character"
                          ? "canvas.link.dropCharacter"
                          : "canvas.link.dropReference",
                      )}
                    </span>
                  </div>
                );
              })()}
          </div>
          <div className="canvas-box" ref={boxEl} hidden />
          <CanvasOffscreen
            cards={cards}
            pending={generations.flatMap(openSlots)}
            view={shown}
            size={size}
            moving={viewportMoving}
            suppressed={tour !== null || conflict}
            stage={stage}
            onBack={glideTo}
          />
          {!cards.length && (
            <div
              className="canvas-blank"
              role="group"
              aria-labelledby="canvas-blank-title"
            >
              <h2 id="canvas-blank-title">{t("canvas.blank.title")}</h2>
              <div className="canvas-entries">
                <button
                  type="button"
                  className="canvas-entry is-main"
                  data-onboarding="entry-script"
                  aria-labelledby="canvas-entry-script-title"
                  aria-describedby="canvas-entry-script-desc"
                  onClick={() => addScript(true)}
                >
                  <FileAddOutlined aria-hidden="true" />
                  <strong id="canvas-entry-script-title">
                    {t("canvas.entry.script.title")}
                  </strong>
                  <span id="canvas-entry-script-desc">
                    {t("canvas.entry.script.desc")}
                  </span>
                </button>
                <div className="canvas-entry-side">
                  <button
                    type="button"
                    className="canvas-entry"
                    data-onboarding="entry-images"
                    aria-labelledby="canvas-entry-images-title"
                    aria-describedby="canvas-entry-images-desc"
                    onClick={() => setPicker(true)}
                  >
                    <PictureOutlined aria-hidden="true" />
                    <strong id="canvas-entry-images-title">
                      {t("canvas.entry.images.title")}
                    </strong>
                    <span id="canvas-entry-images-desc">
                      {t("canvas.entry.images.desc")}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="canvas-entry-import"
                    data-onboarding="entry-import"
                    disabled={actions.busy}
                    onClick={importLocal}
                  >
                    <UploadOutlined aria-hidden="true" />
                    {t("canvas.entry.import")}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
        <SelectionBar
          selectedCards={selectedCards}
          links={doc.links}
          view={shown}
          stageSize={size}
          hidden={
            gesturing !== "" ||
            viewportMoving ||
            editing !== null ||
            settings !== null ||
            genDialog !== null ||
            picker ||
            !!openSlot ||
            conflict ||
            asking
          }
          onAction={handleSelectionBarAction}
        />
        <CanvasToolbar
          pointerMode={pointerMode}
          canUndo={!!steps.undo}
          canRedo={!!steps.redo}
          selectedCount={selected.size}
          deletableCount={selected.size}
          busy={actions.busy}
          arrangeBlocked={arrangeBlocked}
          stageWidth={size.w}
          zoomWidth={zoomWidth}
          onAction={handleToolbarAction}
        />
        <Minimap
          cards={cards}
          view={shown}
          stageSize={size}
          collapsed={minimapCollapsed}
          onPanTo={moveView}
          onPanEnd={armSettle}
        />
        <ZoomControls
          wrapRef={zoomRef}
          percent={percent}
          help={help}
          minimapCollapsed={minimapCollapsed}
          onToggleMinimap={toggleMinimap}
          onOut={zoomOut}
          onIn={zoomIn}
          onFit={zoomFit}
          onReset={zoomReset}
        />
        <CanvasTipLayer
          tip={tips.tip}
          view={shown}
          size={size}
          onDone={tips.dismiss}
        />
        <CanvasTourLayer
          tour={tour}
          llm={models.llm}
          splitting={!!tour && splits.get(tour.scriptId)?.state === "running"}
          onSkip={tourWalk.skip}
          onFinish={tourWalk.finish}
          onSample={tourSample}
          announce={setAnnouncement}
        />
      </div>
      <SelectionAnnouncement
        count={selected.size}
        holding={gesturing === "box"}
      />
      <SaveAnnouncement state={saver.state} reason={saver.error} />
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
      <Modal
        open={!!settings}
        title={t("canvas.settings.title")}
        okText={t("canvas.settings.ok")}
        cancelText={t("canvas.settings.cancel")}
        onOk={applySettings}
        onCancel={() => setSettings(null)}
      >
        {settings && (
          <div className="canvas-settings-form">
            <h3 className="canvas-settings-head">
              {t("canvas.settings.imageHead")}
            </h3>
            <div>
              <label htmlFor="canvas-image-service">
                {t("canvas.settings.service")}
              </label>
              <Select
                id="canvas-image-service"
                className="full-width"
                value={settings.connectionID || undefined}
                placeholder={t("canvas.settings.servicePlaceholder")}
                options={imageConnections.map((c) => ({
                  value: c.id,
                  label: hostedLineName(c),
                }))}
                onChange={(id) =>
                  setSettings({ ...settings, connectionID: id, model: "" })
                }
              />
            </div>
            <div>
              <label htmlFor="canvas-image-model">
                {t("canvas.settings.model")}
              </label>
              <ModelSelect
                id="canvas-image-model"
                connection={imageConnections.find(
                  (c) => c.id === settings.connectionID,
                )}
                value={settings.model}
                onChange={(model) => setSettings({ ...settings, model })}
              />
            </div>
            <div>
              <label htmlFor="canvas-ratio">{t("canvas.settings.ratio")}</label>
              <Select
                id="canvas-ratio"
                className="full-width"
                value={settings.ratio}
                options={RATIOS.map((r) => ({
                  value: r,
                  label: t(`canvas.ratio.${r.replace(":", "x")}` as MessageKey),
                }))}
                onChange={(ratio) => setSettings({ ...settings, ratio })}
              />
            </div>
            <p className="canvas-settings-note">{t("canvas.settings.note")}</p>
            <h3 className="canvas-settings-head">
              {t("canvas.settings.videoHead")}
            </h3>
            {videoHosted && !videoReady ? (
              <p className="canvas-settings-note">
                {t("canvas.clips.hostedNoVideo")}
              </p>
            ) : !videoHosted && !videoConnections.length ? (
              <p className="canvas-settings-note">
                {t("canvas.settings.videoNone")}
              </p>
            ) : (
              (() => {
                const selectedVideoConn = videoConnections.find(
                  (c) => c.id === settings.videoConnectionID,
                );
                return (
                  <>
                    {!videoHosted && (
                      <div>
                        <label htmlFor="canvas-video-service">
                          {t("canvas.settings.videoService")}
                        </label>
                        <Select
                          id="canvas-video-service"
                          className="full-width"
                          value={settings.videoConnectionID || undefined}
                          placeholder={t(
                            "canvas.settings.videoServicePlaceholder",
                          )}
                          options={videoConnections.map((c) => ({
                            value: c.id,
                            label: c.name,
                          }))}
                          onChange={(id) =>
                            setSettings({
                              ...settings,
                              videoConnectionID: id,
                              videoModel: "",
                              videoResolution:
                                videoConnections.find((c) => c.id === id)
                                  ?.resolution ?? "",
                            })
                          }
                        />
                      </div>
                    )}
                    <div>
                      <label htmlFor="canvas-video-model">
                        {t("canvas.settings.videoModel")}
                      </label>
                      {videoHosted ? (
                        <Select
                          id="canvas-video-model"
                          className="full-width"
                          value={
                            settings.videoModel || videoLine?.model || undefined
                          }
                          options={hostedVideoModels(
                            videoLine?.model,
                            settings.videoModel,
                          ).map((m) => ({ value: m, label: m }))}
                          onChange={handleVideoModelChange}
                        />
                      ) : (
                        <ModelSelect
                          id="canvas-video-model"
                          connection={selectedVideoConn}
                          value={settings.videoModel}
                          onChange={handleVideoModelChange}
                        />
                      )}
                    </div>
                    <div>
                      <label htmlFor="canvas-video-resolution">
                        {t("canvas.settings.resolution")}
                      </label>
                      <Select
                        id="canvas-video-resolution"
                        className="full-width"
                        value={settings.videoResolution || undefined}
                        options={resolutionsFor(
                          settings.videoModel ||
                            (videoHosted
                              ? videoLine?.model
                              : selectedVideoConn?.model) ||
                            "",
                          videoHosted
                            ? videoLine?.resolution
                            : selectedVideoConn?.resolution,
                          settings.videoResolution,
                        ).map((r) => ({ value: r, label: r }))}
                        onChange={(videoResolution) =>
                          setSettings({ ...settings, videoResolution })
                        }
                      />
                    </div>
                    <div>
                      <label htmlFor="canvas-voice">
                        {t("canvas.settings.voice")}
                      </label>
                      <Select
                        id="canvas-voice"
                        className="full-width"
                        value={settings.voice || "female"}
                        options={VOICES.map((v) => ({
                          value: v,
                          label: t(
                            v === "male"
                              ? "canvas.settings.voiceMale"
                              : "canvas.settings.voiceFemale",
                          ),
                        }))}
                        onChange={(voice) =>
                          setSettings({ ...settings, voice })
                        }
                      />
                    </div>
                    <p className="canvas-settings-note">
                      {t("canvas.settings.videoNote")}
                    </p>
                  </>
                );
              })()
            )}
          </div>
        )}
      </Modal>
      <GenerateImageDialog
        open={genDialog !== null}
        canvasID={initial.id}
        ratio={line.ratio}
        selected={genDialog?.selected ?? NO_IDS}
        start={
          genDialog?.again && {
            prompt: genDialog.again.prompt,
            count: retryCount(genDialog.again),
            ratio: genDialog.again.ratio,
          }
        }
        onClose={() => setGenDialog(null)}
        onConfirm={(answer) => {
          const again = genDialog?.again;
          setGenDialog(null);
          void submitGenerate(answer, again);
        }}
      />
      <AssetPicker
        open={picker}
        onClose={() => setPicker(false)}
        onAdd={addAssets}
        onCanvas={onCanvas}
      />
      <LinkPicker
        open={!!openSlot}
        role={shownSlot?.role ?? "reference"}
        room={shownSlot?.room ?? 0}
        counted={shownSlot?.counted ?? NO_ASSETS}
        cards={cards.flatMap((c) =>
          c.kind === "image" ? [{ cardID: c.id, assetID: c.assetID }] : [],
        )}
        onCanvas={onCanvas}
        onClose={() => setSlotTarget(null)}
        onConfirm={confirmLink}
      />
      <Modal
        open={conflict}
        title={t("canvas.conflict.title")}
        closable={false}
        maskClosable={false}
        keyboard={false}
        footer={
          <>
            <Button onClick={backToList}>{t("canvas.back")}</Button>
            <Button type="primary" onClick={reload}>
              {t("canvas.conflict.reload")}
            </Button>
          </>
        }
      >
        <p>{t("canvas.conflict.body")}</p>
      </Modal>
      <Modal
        open={asking}
        title={t("canvas.leave.title")}
        okText={t("canvas.leave.ok")}
        cancelText={t("canvas.leave.cancel")}
        okButtonProps={{ danger: true }}
        maskClosable={false}
        onOk={leaveAnyway}
        onCancel={stay}
      >
        <p>{t("canvas.leave.body")}</p>
        {saver.error && (
          <p className="canvas-leave-reason">
            {t("canvas.status.reason", { reason: saver.error })}
          </p>
        )}
      </Modal>
    </div>
  );
}
