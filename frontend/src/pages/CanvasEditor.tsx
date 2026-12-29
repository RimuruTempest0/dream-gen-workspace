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
// Where things are: pointer gestures and the wheel (canvas/useCanvasPointer),
// keys (useCanvasKeyboard), copy and paste (useCanvasClipboard), adding cards
// (useAddCards, addCard), the links layer (CanvasLinks).
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { MessagesSquare, X } from "lucide-react";
import {
  Link,
  useBlocker,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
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
  CheckCircleFilled,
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
  type CanvasFilmCard,
  type CanvasCard,
  type CanvasGeneration,
  type CanvasScriptCard,
  type CanvasSummary,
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
  MAX_ZOOM,
  MIN_ZOOM,
  ZOOM_STEP,
  cardSize,
  fitView,
  focusView,
  gridStyle,
  intersects,
  newCardLongSide,
  pickTier,
  sameView,
  viewTransform,
  visibleRect,
  zoomAround,
  type Size,
  type Tier,
  type View,
} from "../canvas/geometry";
import { isGroupCard, normalizeGroupTitle } from "../canvas/group";
import { CanvasLinks, LinkDropHint } from "../canvas/CanvasLinks";
import { SelectionBar } from "../canvas/CanvasSelectionBar";
import { useCardViewer } from "../canvas/CardViewer";
import type { CanvasPoint } from "../canvas/addCard";
import { useAddCards } from "../canvas/useAddCards";
import { useCanvasClipboard } from "../canvas/useCanvasClipboard";
import { CanvasDropHint, useCanvasDrop } from "../canvas/useCanvasDrop";
import { useCanvasKeyboard } from "../canvas/useCanvasKeyboard";
import { useCanvasMenu } from "../canvas/useCanvasMenu";
import { useCanvasConnect, type ConnectApi } from "../canvas/useCanvasConnect";
import { handleCramped } from "../canvas/connect";
import { useStageScroll } from "../canvas/useStageScroll";
import { useQuietStageFocus } from "../canvas/useQuietStageFocus";
import { CANVAS_TIP } from "../canvas/tooltip";
import { useAnnouncer } from "../canvas/useAnnouncer";
import { same } from "../canvas/sameSet";
import { useCanvasPointer } from "../canvas/useCanvasPointer";
import { hasOpenCanvasModal, typing } from "../canvas/keyScope";
import { CanvasToolbar } from "../canvas/CanvasToolbar";
import { useElementWidth } from "../canvas/useElementWidth";
import { noteCanvasOpened } from "./CanvasList";
import { AssistPanel } from "../assist/AssistPanel";
import type { AssistPointer } from "../assist/AssistPointer";
import { useAssistChats, useAssistSession } from "../assist/useAssistSession";
import { useAssistBridge } from "../canvas/useAssistBridge";
import { openSurfaces } from "../assist/controls";
import { freeStage } from "../assist/panelLogic";
import {
  takenOver,
  useAssist,
  useAssistHeld,
  useAssistOverlay,
  useAssistPointer,
  useShowCards,
} from "../assist/useAssist";
import type { SelectionBarActionId } from "../canvas/selectionBar";
import {
  amend,
  commit,
  mapAll,
  redo,
  removeStep,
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
import {
  VIEW_MS,
  paintView,
  useAimedZoom,
  useZoomGlide,
  type ZoomAim,
} from "../canvas/useZoomGlide";
import { Minimap } from "../canvas/CanvasMinimap";
import { CanvasOffscreen } from "../canvas/CanvasOffscreen";
import { MINIMAP_STORAGE_KEY } from "../canvas/minimap";
import { type PointerMode, type ToolbarAction } from "../canvas/toolbar";
import {
  CanvasCardView,
  type FilmInfo,
  type GenInfo,
  type ScriptInfo,
  type ShotInfo,
} from "../canvas/CanvasCardView";
import { useCardArrivals } from "../canvas/Entering";
import type { CardOps, Field, FilmPatch } from "../canvas/TextCards";
import { ComposerPresence, GenComposer } from "../canvas/GenComposer";
import { markArriving, useForgetMarks } from "../canvas/CanvasImage";
import { GenGlyph } from "../canvas/GenGlyph";
import { useGenCards } from "../canvas/useGenCards";
import {
  GEN_KINDS,
  GEN_MAX_PICTURES,
  GEN_MAX_TEXTS,
  addInputs,
  composerView,
  genInputs,
  genRequests,
  inputLinkBetween,
  isGenCard,
  judgeInput,
  pictureOf,
  type CanvasGenCard,
} from "../canvas/gen";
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
  filmOutdated,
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
  unlink,
  mergeClipRequests,
  mergeRequestsCounted,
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
  shotsMaking,
  shotsHoldingClips,
  shotsMakingClips,
  shotsOf,
  splitFits,
  splitStatus,
  staleScripts,
  unchooseFilm,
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
  type Pace,
} from "../canvas/script";
import { AssetPicker } from "../canvas/AssetPicker";
import {
  GenerateImageDialog,
  type GenerateAnswer,
} from "../canvas/GenerateImageDialog";
import { GenerationSlot } from "../canvas/GenerationSlot";
import { useArrange } from "../canvas/useArrange";
import { useUndoToast } from "../canvas/useUndoToast";
import { useFilmComponent } from "../canvas/useComponent";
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
import { InputPicker, LinkPicker, type LinkPick } from "../canvas/LinkPicker";
import type { SlotInfo } from "../canvas/LinkSlot";
import { CanvasTipLayer, useCanvasTips } from "../canvas/CanvasTipLayer";
import { CanvasTourLayer, useCanvasTour } from "../canvas/CanvasTour";
import { TOUR_BUBBLE, bringView, revealView } from "../canvas/tour";
import {
  captureClipFrame,
  captureVideoFrame,
  type FrameKind,
} from "../canvas/frame";

const NO_ASSETS = new Set<string>();
/** The composer's height before it is drawn: the room a new card is placed with. */
const COMPOSER_ROOM = 190;
const NO_IDS: string[] = [];

/** The 候选图 of every 镜头 of these cards. */
const candidatesOf = (cards: CanvasCard[]) =>
  cards.flatMap((c) => (c.kind === "shot" ? (c.candidates ?? []) : []));

/** The program is asked to forget a split job (its result is on the canvas and saved, or was shown). */
const dismissSplit = (id: string) =>
  void call("DismissSplit", id).catch(() => {});

/** Screen pixels around the viewport in which cards are still rendered. */
const CULL_MARGIN = 480;
/** The zoom must rest this long before cards ask for another image size. */
const SETTLE_MS = 180;
/** How often the page asks for finished split jobs and images (events come sooner). */
const POLL_MS = 4000;
/** An event of the queue is followed by one look-up after this quiet time (many come in a row). */
const EVENT_QUIET_MS = 400;
/** The 画面比例 a canvas can be set to. */
const RATIOS = ["9:16", "16:9", "1:1", "3:4", "4:3"] as const;
/** The editor is narrower than this (pixels): icon-only buttons, hints in a popover. */
const NARROW = 1000;
/** What the page assumes about the models until it has been told. */
const ALL_MODELS: CanvasModels = { llm: true, image: true, video: true };
/** The screen reader hears a finished save this long after the last change. */
const SAVED_QUIET_MS = 1500;
/** A save shorter than this is not said on the page: the words stay as they were. */
const SAVING_QUIET_MS = 400;
/** Reading a canvas, or holding a way out, shows a spinner only after this. */
const SPINNER_QUIET_MS = 200;
/** And the number of selected cards this long after the selection settled. */
const SELECTION_QUIET_MS = 300;
/** The room a card is brought into view with (below: clear of the toolbar). */
const BRING_ROOM = { pad: 24, below: 64 };
/** The class of the notice that a film is made. */
const FILM_NOTICE = "canvas-film-notice";
/** The class of the question about leaving a run. */
const RUN_ASK = "canvas-leave-run";

// ---- the page: loads the canvas, then hands it to the editor -----------------

export function CanvasEditor() {
  const { t } = useI18n();
  const { id = "" } = useParams();
  const [canvas, setCanvas] = useState<Canvas | null>(null);
  const [error, setError] = useState("");
  // Loading another version (after a conflict) mounts the editor afresh.
  const [mount, setMount] = useState(0);
  useEffect(() => noteCanvasOpened(id), [id]);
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
      <CanvasFrame id={id}>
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
      </CanvasFrame>
    );
  if (!canvas)
    return (
      <CanvasFrame id={id}>
        {/* The tip is drawn only around something (antd 5). */}
        <Spin tip={t("ui.data.loading")} delay={SPINNER_QUIET_MS}>
          <div className="canvas-loading" />
        </Spin>
      </CanvasFrame>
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

/**
 * The editor's header around what stands in for the editor while its canvas is
 * read, or when it cannot be: the way back and the name are there at once.
 */
function CanvasFrame({ id, children }: { id: string; children: ReactNode }) {
  const nav = useNavigate();
  // From the list as it was read, or from whoever made the canvas just now.
  const listed = useQueryClient()
    .getQueryData<CanvasSummary[]>(["canvases"])
    ?.find((c) => c.id === id)?.name;
  const passed = (useLocation().state as { name?: string } | null)?.name;
  const name = listed ?? passed;
  const headerRef = useRef<HTMLElement>(null);
  const width = useElementWidth(headerRef);
  return (
    <div className="canvas-editor is-loading">
      <header
        ref={headerRef}
        className={
          width > 0 && width <= NARROW ? "canvas-bar is-narrow" : "canvas-bar"
        }
      >
        <div className="canvas-bar-left">
          <BackButton onClick={() => nav("/canvas")} />
          {name && (
            <h1 className="canvas-title" title={name}>
              {name}
            </h1>
          )}
        </div>
      </header>
      <div className="canvas-state">{children}</div>
    </div>
  );
}

/** Back to the list. `waiting`: the way out is held while the canvas is saved. */
function BackButton({
  waiting = false,
  onClick,
}: {
  waiting?: boolean;
  onClick: () => void;
}) {
  const { t } = useI18n();
  return (
    <Tooltip title={t("canvas.back")}>
      <Button
        type="text"
        icon={<ArrowLeftOutlined aria-hidden="true" />}
        loading={waiting && { delay: SPINNER_QUIET_MS }}
        aria-label={t("canvas.back")}
        data-assist-person
        onClick={onClick}
      />
    </Tooltip>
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

/**
 * The canvas's name in the header: a button, and where it is renamed. Enter or
 * leaving the field saves; Esc, an empty field or the same name changes nothing.
 * A name typed and not yet sent is not unsaved work: closing the program's window
 * with the field open drops it (the save before closing runs only for work the
 * page has reported, and nothing is reported before Enter or a blur).
 */
const CanvasTitle = memo(function CanvasTitle({
  name,
  rename,
}: {
  name: string;
  rename: (name: string) => Promise<void>;
}) {
  const { t } = useI18n();
  /** What the field holds; null at rest. */
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  /** The name does not fit: the tooltip says it whole. */
  const [cut, setCut] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  /** The field is going: a blur it has on the way says nothing. */
  const closed = useRef(true);
  const handBack = useRef(false);
  /** A pointer is held down while the field is open. */
  const pressed = useRef(false);
  const alive = useRef(true);
  const { notification } = AntApp.useApp();
  const problemID = useId();
  const editing = draft !== null;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!editing) return;
    const down = () => (pressed.current = true);
    const up = () => (pressed.current = false);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      pressed.current = false;
    };
  }, [editing]);
  useLayoutEffect(() => {
    if (editing) {
      field.current?.focus({ preventScroll: true });
      field.current?.select();
    } else if (handBack.current) {
      handBack.current = false;
      button.current?.focus({ preventScroll: true });
    }
  }, [editing]);
  const open = () => {
    closed.current = false;
    setProblem("");
    setDraft(name);
  };
  const close = () => {
    closed.current = true;
    // Back to the button only from the field (Enter, Esc): after a blur the
    // keyboard stays where the person went.
    handBack.current = document.activeElement === field.current;
    setProblem("");
    setDraft(null);
  };
  const commit = async () => {
    if (busy.current || draft === null) return;
    const next = draft.trim();
    if (!next || next === name) return close();
    busy.current = true;
    setSaving(true);
    setProblem("");
    try {
      await rename(next);
      close();
    } catch (e) {
      setProblem(canvasErrorText(e));
      // The page was left meanwhile (返回): the reason still has to be heard.
      if (!alive.current)
        notification.warning({
          message: canvasErrorText(e),
          description: next,
          duration: 8,
        });
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  /**
   * A press took the keyboard from the field: save when it is let go. The title
   * gets narrower as it closes, and what stands beside it (立即重试) would move
   * from under the pointer before the click.
   */
  const commitAfterPress = () => {
    const release = () => {
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      // (The click comes right after the release, in the same turn.)
      window.setTimeout(() => void commit());
    };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
  };
  return (
    <div className="canvas-title-box">
      <h1 className="canvas-title">
        {draft === null ? (
          <Tooltip
            placement="bottom"
            title={
              <>
                {cut && <div>{name}</div>}
                <div>{t("canvas.rename")}</div>
              </>
            }
            onOpenChange={(shown) => {
              const el = button.current;
              if (shown && el) setCut(el.scrollWidth > el.clientWidth);
            }}
          >
            {/* The name is the person's to change. */}
            <button
              ref={button}
              type="button"
              data-assist-person
              onClick={open}
            >
              {name}
            </button>
          </Tooltip>
        ) : (
          <input
            ref={field}
            value={draft}
            maxLength={80}
            readOnly={saving}
            aria-label={t("canvas.nameLabel")}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? problemID : undefined}
            data-assist-person
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // (The keys an input method is composing with are its own.)
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") {
                e.preventDefault();
                if (!e.repeat) void commit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                // A name already sent is not taken back.
                if (!busy.current) close();
              }
            }}
            onBlur={() => {
              // Not when only the window lost the keyboard: the field waits.
              if (closed.current || document.activeElement === field.current)
                return;
              if (pressed.current) commitAfterPress();
              else void commit();
            }}
          />
        )}
      </h1>
      {problem && (
        <p id={problemID} className="canvas-title-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
});

const SaveStatus = memo(function SaveStatus({
  state,
  viewOnly,
  onRetry,
  onGone,
}: {
  state: SaveState;
  viewOnly: boolean;
  onRetry: () => void;
  /** 立即重试 went while it had the keyboard. */
  onGone: () => void;
}) {
  const { t } = useI18n();
  // A local write is over in a blink: the words change to "saving" only when it
  // lasts, or when 立即重试 asked for it. A change leaves "saved" at once. A
  // moved view is no change to the person: while nothing else is unsaved the
  // words stay "saved" (a failure and a conflict are still said).
  const [kept, setKept] = useState(state);
  const [asked, setAsked] = useState(false);
  const still =
    viewOnly && kept === "saved" && (state === "dirty" || state === "saving");
  const holding =
    state === "saving" && !asked && (kept === "dirty" || kept === "failed");
  // A change made while a moved view is being sent: the words still say
  // "saved", and go to "changes" first, as for any change.
  const behind = !viewOnly && !asked && kept === "saved" && state === "saving";
  if (!still && !holding && kept !== state) setKept(behind ? "dirty" : state);
  useEffect(() => {
    if (state !== "saving") setAsked(false);
  }, [state]);
  useEffect(() => {
    if (!holding) return;
    const id = window.setTimeout(() => setKept("saving"), SAVING_QUIET_MS);
    return () => window.clearTimeout(id);
  }, [holding]);
  const said = still || holding ? kept : state;
  // 立即重试 stays, busy, while the save of a failed one runs: the keyboard on
  // it does not fall to the page.
  const failing = useRef(false);
  if (state !== "saving") failing.current = state === "failed";
  const retrying = said === "saving" && failing.current;
  const button = useRef<HTMLElement | null>(null);
  const handBack = useRef(false);
  // (A ref is let go before its element leaves the page: the focus is still seen.)
  const retryRef = useCallback((el: HTMLElement | null) => {
    if (!el && button.current && button.current === document.activeElement)
      handBack.current = true;
    button.current = el;
  }, []);
  useLayoutEffect(() => {
    if (!handBack.current) return;
    handBack.current = false;
    onGone();
  });
  // Not a live region: it changes with every save. What the screen reader hears
  // is in SaveAnnouncement. data-save-state is how things really stand.
  return (
    <span className={`canvas-status is-${said}`} data-save-state={state}>
      {/* Always there, so the words do not step aside for it. */}
      <i className="canvas-status-icon">
        {said === "saving" ? (
          <LoadingOutlined aria-hidden="true" />
        ) : said === "saved" ? (
          <CheckOutlined aria-hidden="true" />
        ) : said === "failed" || said === "conflict" ? (
          <WarningOutlined aria-hidden="true" />
        ) : null}
      </i>
      {/* The words change as they are, without a fade: a save ends by itself,
          at any moment, and words half faded in are too faint just then. */}
      <span className="canvas-status-text">{t(`canvas.status.${said}`)}</span>
      {(said === "failed" || retrying) && (
        <Button
          ref={retryRef}
          type="link"
          size="small"
          // (Without a name of its own, or the button's would change.)
          loading={retrying && { icon: <LoadingOutlined aria-hidden="true" /> }}
          aria-disabled={retrying || undefined}
          onClick={() => {
            if (retrying) return;
            setAsked(true);
            onRetry();
          }}
        >
          {t("canvas.status.retry")}
        </Button>
      )}
    </span>
  );
});

/**
 * What a screen reader is told about saving: a failure at once, and "saved" once
 * after a burst of changes (not "changes / saving / saved" for every one). The
 * save of a moved view alone says nothing.
 */
function SaveAnnouncement({
  state,
  viewOnly,
  reason,
}: {
  state: SaveState;
  viewOnly: boolean;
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
      // (A change or a failure still to be told of stays so.)
      if (viewOnly && !changed.current) return;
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
  }, [state, viewOnly]);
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

const percentOf = (k: number) => Math.round(k * 100);
const atZoomFloor = (k: number) => k <= MIN_ZOOM;
const atZoomCeiling = (k: number) => k >= MAX_ZOOM;

/** The percentage, the one thing of the zoom controls a wheel step renders. */
function ZoomLevel({
  aim,
  shownZoom,
  onReset,
}: {
  aim: ZoomAim;
  shownZoom: number;
  onReset: () => void;
}) {
  const { t } = useI18n();
  const percent = useAimedZoom(aim, shownZoom, percentOf);
  const label = t("canvas.zoom.resetAt", { percent: `${percent}%` });
  return (
    <Tooltip title={label} {...CANVAS_TIP}>
      <Button
        type="text"
        className="canvas-zoom-level"
        aria-label={label}
        data-assist-skip
        onClick={onReset}
      >
        {percent}%
      </Button>
    </Tooltip>
  );
}

const ZoomControls = memo(function ZoomControls({
  wrapRef,
  aim,
  shownZoom,
  help,
  minimapCollapsed,
  onToggleMinimap,
  onOut,
  onIn,
  onFit,
  onReset,
}: {
  wrapRef?: React.Ref<HTMLDivElement>;
  /** Where a glide is heading; the number says it at once. */
  aim: ZoomAim;
  /** The zoom of the page's view, shown when nothing glides. */
  shownZoom: number;
  help: ReactNode;
  minimapCollapsed: boolean;
  onToggleMinimap: () => void;
  onOut: () => void;
  onIn: () => void;
  onFit: () => void;
  onReset: () => void;
}) {
  const { t } = useI18n();
  // At its end the zoom cannot go further out, or in.
  const atMin = useAimedZoom(aim, shownZoom, atZoomFloor);
  const atMax = useAimedZoom(aim, shownZoom, atZoomCeiling);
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
      <Tooltip title={t("canvas.zoom.out")} {...CANVAS_TIP}>
        <Button
          type="text"
          icon={<MinusOutlined aria-hidden="true" />}
          aria-label={t("canvas.zoom.out")}
          // aria-disabled, not disabled: the focus is not lost at the limit.
          aria-disabled={atMin || undefined}
          data-assist-skip
          onClick={onOut}
        />
      </Tooltip>
      <ZoomLevel aim={aim} shownZoom={shownZoom} onReset={onReset} />
      <Tooltip title={t("canvas.zoom.in")} {...CANVAS_TIP}>
        <Button
          type="text"
          icon={<PlusOutlined aria-hidden="true" />}
          aria-label={t("canvas.zoom.in")}
          aria-disabled={atMax || undefined}
          data-assist-skip
          onClick={onIn}
        />
      </Tooltip>
      <span className="canvas-zoom-sep" aria-hidden="true" />
      <Tooltip title={t("canvas.zoom.fit")} {...CANVAS_TIP}>
        <Button
          type="text"
          icon={<ExpandOutlined aria-hidden="true" />}
          aria-label={t("canvas.zoom.fit")}
          data-assist-skip
          onClick={onFit}
        />
      </Tooltip>
      <Tooltip title={minimapLabel} {...CANVAS_TIP}>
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
      <li>{t("canvas.menu.hint")}</li>
      <li>{t("canvas.connect.help")}</li>
    </ul>
  );
}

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
  // The canvas's confirmations, which the assistant's side may keep closed
  // (useAssistBridge: an act of it that was stopped, or words being typed).
  const assistHold = useRef<() => boolean>(() => false);
  const ownActions = useActions();
  const actions: typeof ownActions = {
    ...ownActions,
    confirm: (...args) => !assistHold.current() && ownActions.confirm(...args),
  };
  const license = useLicense().data;
  // 托管版: no assistant and no new audio card (core/hosted_edition.go).
  const hosted = !!license?.hosted;

  // The document: cards and links, with undo history. The viewport is separate.
  const hist = useRef<History>(
    startHistory({ cards: initial.cards, links: initial.links }),
  );
  const [doc, setDoc] = useState<Doc>(hist.current.present);
  // The cards that come while the canvas is open fade in (CanvasCardView).
  const born = useCardArrivals(doc.cards);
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
  const [viewportMoving, setViewportMoving] = useState(false);
  const [picker, setPicker] = useState(false);
  // 生成图片: the window (with the assets of the image cards that were selected
  // when it opened) and the requests under way, which are kept with the canvas but
  // not in the undo history (a picture that was paid for is never taken back).
  // `again` is the request that did not come, when the window asks for it again.
  const [genDialog, setGenDialog] = useState<{
    selected: string[];
    again?: CanvasGeneration;
    at?: CanvasPoint;
  } | null>(null);
  const [generations, setGenerationsState] = useState<CanvasGeneration[]>(
    initial.generations ?? [],
  );
  const gensRef = useRef(generations);
  // The requests the program says were never sent (and the page believes it).
  const [unsentGens, setUnsentGens] = useState<string[]>([]);
  // The card whose 角色图 / 参考图 slot is being filled (its picker is open).
  const [slotTarget, setSlotTarget] = useState<string | null>(null);
  // The same for a card that generates (the composer's ＋), and the one whose
  // prompt is to take the keyboard.
  const [inputTarget, setInputTarget] = useState<string | null>(null);
  const [composerFocus, setComposerFocus] = useState("");
  // The card the keyboard is on (the one stop of the cards in the Tab order).
  const [focusId, setFocusId] = useState("");
  // Leaving with unsaved changes: the question.
  const [asking, setAsking] = useState(false);
  // Leaving while 一键做成视频 runs: the customer has answered 离开.
  const [leaveRun, setLeaveRun] = useState(false);
  const stayRef = useRef<HTMLButtonElement>(null);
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
  // Which "unsent" answers can be believed (see UnsentTracker), and the order of
  // the answers to the look-ups of images (one that was overtaken is dropped).
  const tracker = useRef(new UnsentTracker());
  const polls = useRef({ asked: 0, applied: 0, failed: 0 });
  // Opened with pictures still out: what the first answer brings was made while
  // the person was away, and is simply there.
  const awayLook = useRef(
    pendingRequests(initial.cards).length > 0 ||
      pendingGenerationIds(initial.generations ?? []).length > 0,
  );
  useForgetMarks();
  const [pollError, setPollError] = useState("");
  const appliedSplits = useRef(new Set<string>());
  // Split jobs whose shots are on the canvas, to be forgotten once that is saved.
  const toDismiss = useRef(new Set<string>());
  const [announcement, setWords] = useState("");
  const { say: setAnnouncement, again: sayAgain } = useAnnouncer(setWords);
  // The ffmpeg the film is joined with, and its download where the program has none.
  const component = useFilmComponent(setAnnouncement);
  // Until the program has said, nothing is held back.
  const hasFFmpeg = component.status?.present !== false;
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
  // cards with a video playing (they keep it too).
  const zoomedOut = useRef(false);
  const [heldId, setHeldId] = useState("");
  const [playing, setPlaying] = useState<ReadonlySet<string>>(new Set());

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const boxEl = useRef<HTMLDivElement>(null);
  const cardEls = useRef(new Map<string, HTMLElement>());
  const tiers = useRef(new Map<string, Tier>());
  const space = useRef(false);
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
  // The reason of a failed save lies over the stage from the failure until the
  // canvas is saved, found changed elsewhere, or 立即重试 is pressed. A retry by
  // itself (after the next pan, or on its timer) does not take it away and
  // bring it in again.
  const saveFailing = useRef(false);
  if (saver.state !== "saving") saveFailing.current = saver.state === "failed";
  const retrySave = useCallback(() => {
    saveFailing.current = false;
    void saver.flush();
  }, [saver.flush]);
  const retryGone = useCallback(() => {
    const at = document.activeElement;
    if (!at || at === document.body)
      stage.current?.focus({ preventScroll: true });
  }, []);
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
    picker:
      picker ||
      slotTarget !== null ||
      inputTarget !== null ||
      genDialog !== null,
    conflict,
    asking,
    settings: settings !== null,
  };
  // By the header's own width, not the stage's: the docked panel takes 380px of
  // the stage and none of the header.
  const headerRef = useRef<HTMLElement>(null);
  const headerWidth = useElementWidth(headerRef);
  const narrow = headerWidth > 0 && headerWidth <= NARROW;

  // ---- leaving the page ----
  // Rail clicks, the back button and the browser's own back all go through the
  // router, which asks here first: with unsaved changes the page stays, saves,
  // and goes only when that worked. When it did not, the customer is asked.
  // 一键做成视频 goes on only while the canvas is open: with a run going the
  // customer is asked before anything else. (Not on the way out of a save
  // conflict: what is here is given up, and the run with it.)
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      currentLocation.pathname !== nextLocation.pathname &&
      (saver.unsaved() || (!conflict && !!autoRef.current?.anyGoing())),
  );
  // (A run that ends while the question is open takes the question with it.)
  const askingRun =
    blocker.state === "blocked" && !leaveRun && !!autoRef.current?.anyGoing();
  live.current.asking ||= askingRun;
  useEffect(() => {
    if (blocker.state !== "blocked") return setLeaveRun(false);
    if (askingRun) return;
    let dead = false;
    void saver.flush().then((end) => {
      if (dead) return;
      if (end === "saved") return blocker.proceed();
      // A save that failed at once: the run's question is still closing, with
      // the keyboard on its 离开. This question would hand it back to that
      // button, which is gone by then, so it goes to the back button first.
      if (document.activeElement?.closest(`.${RUN_ASK}`))
        headerRef.current?.querySelector("button")?.focus();
      setAsking(true);
    });
    return () => {
      dead = true;
    };
  }, [blocker.state, askingRun]);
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
      saver.markDirty("view");
    },
    [showView, saver.markDirty],
  );
  // ---- zoom glide (0.9.8; frontend/src/canvas/useZoomGlide.ts) ----
  // The wheel, the buttons, the keys and the percentage glide to a target view.
  // A pinch, a slide, a drag and every other move go through moveView, which
  // stops the glide where it is. A glide frame only moves the layer; the view
  // state and the saved view follow, and the image sizes after the zoom rests.
  const { glideTo, moveView, stopGlide, glideBase, isGliding, aim } =
    useZoomGlide({
      view,
      layer,
      stage,
      putView,
      moved: useCallback(() => {
        armSettle();
        saver.markDirty("view");
        // The resting 协作鼠标 goes with every frame: the view state lags behind.
        pointerRef.current?.follow(view.current);
      }, [armSettle, saver.markDirty]),
      commit: useCallback(() => setShown(view.current), []),
    });
  useQuietStageFocus(stage);

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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
      // Typing that comes after another change is an undo step of its own.
      editSession.current = "";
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
    // The same for a card that generates and still waits for what it asked for.
    const leaving = new Set(
      hist.current.present.cards
        .filter((c) => !keep.has(c.id))
        .map((c) => c.id),
    );
    const waiting = genRef.current?.running(leaving) ?? 0;
    if (waiting > 0) {
      notification.warning({
        message: t("canvas.make.busyUndo", { count: waiting }),
        duration: 8,
      });
      return true;
    }
    const held = genRef.current?.held(leaving) ?? 0;
    if (held > 0) {
      notification.warning({
        message: t("canvas.make.pausedHold", { count: held }),
        duration: 8,
      });
      return true;
    }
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
  // The toast with 撤销: 整理画布's, and a delete's.
  const undoToast = useUndoToast({ hist, present: doc, undo: doUndo });
  /** Why these cards (and what goes with them) cannot be deleted now; "" when
   * they can. */
  const removalProblem = useCallback(
    (ids: ReadonlySet<string>) => {
      // A clip being made (and paid for) has to land on its shot: shots that
      // wait for one are not deleted, nor the script they belong to.
      const going = withDependents(hist.current.present.cards, new Set(ids));
      const waiting = hist.current.present.cards.filter(
        (c) =>
          c.kind === "shot" &&
          going.has(c.id) &&
          (c.clipRequests ?? []).some((r) =>
            stillMakingClip(clipStatesRef.current, r),
          ),
      ).length;
      if (waiting > 0) return t("canvas.clips.busyDelete", { count: waiting });
      const generating = genRef.current?.running(going) ?? 0;
      if (generating > 0)
        return t("canvas.make.busyDelete", { count: generating });
      // Held-back pictures could still be sent: their card stays until then.
      const held = genRef.current?.held(going) ?? 0;
      if (held > 0) return t("canvas.make.pausedHold", { count: held });
      // A film that is being made has to land on its card: the card (and its
      // script) stay until it is over.
      const making = filmsMakingIn(
        hist.current.present.cards,
        going,
        filmStatesRef.current,
      ).length;
      if (making > 0) return t("canvas.film.busyDelete", { count: making });
      return "";
    },
    [t],
  );
  /** Deletes the selection; `how`: 解散分组 takes only a frame and says nothing. */
  const removeSelected = useCallback(
    (how?: "ungroup") => {
      const ids = live.current.selected;
      if (!ids.size) return;
      const why = removalProblem(ids);
      if (why) {
        notification.warning({ message: why, duration: 8 });
        return;
      }
      // A script takes its shots and its final video with it (neither can be saved without it).
      const doc = hist.current.present;
      // What goes, worked out while it is still there.
      const going = withDependents(doc.cards, new Set(ids));
      const taken = doc.cards.flatMap((c) => (going.has(c.id) ? [c.id] : []));
      change(removeCards(doc, ids));
      select(new Set());
      // The card the keyboard was on, or the button that was pressed, may be gone.
      window.setTimeout(() => {
        if (document.activeElement === document.body)
          stage.current?.focus({ preventScroll: true });
      }, 0);
      if (how === "ungroup") return;
      // One card is seen to go; several may be more than were meant.
      if (taken.length === 1) sayAgain(t("canvas.removedOne"));
      else if (taken.length)
        undoToast.offer({
          message: t("canvas.removed", { count: taken.length }),
          description: taken.some((id) => !ids.has(id))
            ? t("canvas.removedWithScript")
            : undefined,
          step: (history) => removeStep(history, taken),
          back: ".canvas-stage",
        });
    },
    [change, select, notification, removalProblem, undoToast, sayAgain, t],
  );

  // What the cards that generate can do (made below, after the saver's helpers).
  const genRef = useRef<ReturnType<typeof useGenCards> | null>(null);
  /** A card that generates was added, or is to be written in: its composer in the window. */
  const genAdded = useCallback(
    (card: CanvasGenCard) => {
      setComposerFocus(card.id);
      // From where a glide under way is going (Enter on a face zooms in first),
      // not from where the view is now: that glide is kept, only moved.
      const from = glideBase();
      const next = composerView(from, live.current.size, card, COMPOSER_ROOM);
      if (next !== from) glideTo(next, VIEW_MS);
    },
    [glideBase, glideTo],
  );
  /** The shots of a script that is being split again are about to be replaced. */
  const isSplitting = (card: CanvasCard | undefined) =>
    card?.kind === "shot" && splitsRef.current.has(card.scriptID);
  const startEdit = useCallback(
    (id: string, field: Field) => {
      const card = hist.current.present.cards.find((c) => c.id === id);
      if (!card || card.kind === "image" || isSplitting(card)) return;
      editSession.current = "";
      select(new Set([id]));
      // A card that generates is written in its composer, not on the card.
      if (isGenCard(card)) return genAdded(card);
      setEditing({ id, field });
    },
    [genAdded, select],
  );
  // ---- adding cards (frontend/src/canvas/useAddCards.ts) ----
  const {
    addCard,
    addAssets,
    addPicked,
    addScript,
    createGroup,
    imageCardsFor,
    importLocal,
    openGenerate,
    warnCardsMax,
  } = useAddCards({
    announce: sayAgain,
    splits: splitsRef,
    hist,
    view,
    live,
    lineRef,
    saverRef,
    opening,
    notification,
    t,
    actions,
    change,
    select,
    glideTo,
    startEdit,
    setPicker,
    setGenDialog,
    reserved: () => gensRef.current.flatMap(openSlots),
    genAdded,
  });

  // ---- copy and paste (frontend/src/canvas/useCanvasClipboard.ts) ----
  const { copySelected } = useCanvasClipboard({
    canvasID: initial.id,
    root,
    hist,
    view,
    live,
    lineRef,
    notification,
    t,
    change,
    select,
    addAssets,
    warnCardsMax,
    announce: setAnnouncement,
  });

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

  // ---- 协作助手 (0.9.18; frontend/src/assist) ----
  // The panel beside the canvas (over it in a narrow window) and the drawn
  // pointer on the stage. `free` is the part of the stage it leaves uncovered:
  // only culling looks at the whole of it.
  const assist = useAssist();
  const assistOver = useAssistOverlay();
  // (The same object until one of the three changes: effects depend on it.)
  const {
    area: free,
    aside,
    tight,
  } = useMemo(
    () => freeStage(size, assist.open, assistOver),
    [size, assist.open, assistOver],
  );
  // What moves the view and what places a new card go by what is in sight.
  live.current.size = free;

  // ---- 文字稿 and 镜头: editing ----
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
  const choose = useCallback(
    (id: string, assetID: string) => {
      const d = hist.current.present;
      const card = d.cards.find((c) => c.id === id);
      if (card?.kind === "imagegen") return genRef.current?.choose(id, assetID);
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
  // The shot 去挑图 or 看大图's 下一个 last went to: its card shows the 候选图
  // again, also one the person had switched to 片段 (see ShotProps.asked).
  const [sentToPick, setSentToPick] = useState({ id: "", n: 0 });
  const goingToPick = useCallback(
    (id: string) => setSentToPick((old) => ({ id, n: old.n + 1 })),
    [],
  );
  // 看大图 / 保存到电脑 (0.9.16).
  const viewer = useCardViewer({
    cards: doc.cards,
    choose,
    splitting: isSplitting,
    root,
    onNextShot: goingToPick,
  });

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
      const fromAway = awayLook.current;
      awayLook.current = false;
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
      const had = new Set(candidatesOf(hist.current.present.cards));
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
        if (!fromAway)
          markArriving(
            candidatesOf(merged.present.cards).filter((id) => !had.has(id)),
          );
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
          if (!fromAway)
            markArriving(
              r.made.flatMap((c) => (c.kind === "image" ? [c.assetID] : [])),
            );
          // A picture that was made has its own arrival: no card fade on top.
          for (const c of r.made) born.set(c.id, -Infinity);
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
  // ---- 出图卡片, 视频卡片, 音频卡片 (frontend/src/canvas/useGenCards.tsx) ----
  const genCards = useGenCards({
    canvasID: initial.id,
    cards: doc.cards,
    hist,
    view,
    lineRef,
    apply,
    change,
    flush: savedPatiently,
    dialogOpen: () => hasOpenCanvasModal(live.current),
    actions,
    notification,
    t,
    announce: setAnnouncement,
    warnCardsMax,
  });
  genRef.current = genCards;
  /** The composer's words go on the card as they are typed: one undo step for the lot. */
  const endPrompt = useCallback(() => {
    editSession.current = "";
  }, []);
  /** The composer's ＋: link the ticked cards and works into the card, one undo step. */
  const confirmInputs = useCallback(
    (picks: LinkPick[]) => {
      const d = hist.current.present;
      const card = d.cards.find((c) => c.id === inputTarget);
      if (!card || !isGenCard(card) || !picks.length) return;
      const have = new Map<string, string>();
      for (const c of d.cards)
        if (c.kind === "image") have.set(c.assetID, c.id);
      const fresh = picks.flatMap((p) =>
        !p.cardID && !have.has(p.assetID) && p.asset ? [p.asset] : [],
      );
      if (d.cards.length + fresh.length > MAX_CARDS) return warnCardsMax();
      // A picture from the works lands to the left of the card it goes into.
      const long = newCardLongSide(view.current.k);
      const added = imageCardsFor(fresh, d.cards, {
        x: card.x - long,
        y: card.y + card.h / 2,
      });
      const made = new Map(fresh.map((a, i) => [a.id, added[i].id]));
      const ids = picks.flatMap((p) => {
        const id = p.cardID ?? have.get(p.assetID) ?? made.get(p.assetID);
        return id ? [id] : [];
      });
      const next = addInputs(
        { ...d, cards: [...d.cards, ...added] },
        card.id,
        ids,
        () => crypto.randomUUID(),
      );
      if (next.links === d.links) return;
      change(next);
      setAnnouncement(
        t("canvas.make.linkedIn", {
          count: next.links.length - d.links.length,
        }),
      );
    },
    [inputTarget, change, warnCardsMax, t, imageCardsFor],
  );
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
    async (a: GenerateAnswer, again?: CanvasGeneration, at?: CanvasPoint) => {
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
          at,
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
  /** Ask again for a request that did not come: the window starts with what it
   * asked. Over once the window is gone and what it asked is sent. */
  const retryClosed = useRef<() => void>(undefined);
  const retrySent = useRef<Promise<void>>(undefined);
  const retryGeneration = useCallback(async (g: CanvasGeneration) => {
    opening.current = true;
    await saverRef.current.flush();
    retrySent.current = undefined;
    // One window: a 重试 pressed while another still waited for the save takes
    // it, and the other one's wait ends here.
    retryClosed.current?.();
    const closed = new Promise<void>((done) => (retryClosed.current = done));
    setGenDialog({ selected: g.references ?? [], again: g });
    await closed;
    await retrySent.current;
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
        if (res.full)
          notification.info({
            message: t("canvas.connect.frameFull", { n: res.full.order }),
          });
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
  // 成片做好了, on screen (one notice a script), taken down when the canvas is left.
  const filmNotices = useRef(new Set<string>());
  // The scripts whose notice has the way to the film.
  const filmOffers = useRef(new Set<string>());
  // The press of 去看成片 that waits for a window to close.
  const filmWait = useRef<number | undefined>(undefined);
  // The canvas was left: an answer that comes after says nothing.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    const shown = filmNotices.current;
    return () => {
      left.current = true;
      window.clearTimeout(filmWait.current);
      for (const key of shown) notification.destroy(key);
      // (A press on a notice that is on its way out is not heard.)
      shown.clear();
    };
  }, [notification]);
  const dropFilmNotice = useCallback(
    (scriptID: string) => {
      const key = `film-ready-${scriptID}`;
      filmNotices.current.delete(key);
      filmOffers.current.delete(scriptID);
      notification.destroy(key);
    },
    [notification],
  );
  // The way to the film has nothing left to lead to once the 成片 card or its
  // script is gone, and nothing left to do once the card has been selected.
  useEffect(() => {
    for (const id of filmOffers.current)
      if (!filmCardOf(doc.cards, id) || !doc.cards.some((c) => c.id === id))
        dropFilmNotice(id);
  }, [doc.cards, dropFilmNotice]);
  useEffect(() => {
    for (const id of filmOffers.current) {
      const card = filmCardOf(hist.current.present.cards, id);
      if (card && selected.has(card.id)) dropFilmNotice(id);
    }
  }, [selected, dropFilmNotice]);
  /**
   * 去看成片. With a window open over the canvas the keyboard is the window's:
   * the way there waits until it has closed.
   */
  const goToFilm = useCallback(function go(scriptID: string) {
    window.clearTimeout(filmWait.current);
    if (hasOpenCanvasModal(live.current))
      filmWait.current = window.setTimeout(() => go(scriptID), 200);
    else if (filmCardOf(hist.current.present.cards, scriptID))
      handlers.current.makeFilm(scriptID);
  }, []);
  /**
   * `offer`: the customer's view was left alone, and the notice has the way to
   * the film (it stays until pressed or closed). Without it the view has gone
   * there already: a short notice, seen and not read out a second time.
   */
  const filmNotice = useCallback(
    (scriptID: string, offer: boolean) => {
      if (left.current) return;
      const key = `film-ready-${scriptID}`;
      filmNotices.current.add(key);
      if (offer) filmOffers.current.add(scriptID);
      else filmOffers.current.delete(scriptID);
      const words = offer ? t("canvas.film.ready") : t("canvas.auto.say.done");
      notification.success({
        key,
        className: FILM_NOTICE,
        icon: (
          <CheckCircleFilled
            aria-hidden="true"
            className="ant-notification-notice-icon-success"
          />
        ),
        message: offer ? words : <span aria-hidden="true">{words}</span>,
        duration: offer ? 0 : 4,
        actions: offer ? (
          <Button
            size="small"
            // The keyboard stays in a window that is open (it closes it).
            onMouseDown={(e) => {
              if (hasOpenCanvasModal(live.current)) e.preventDefault();
            }}
            onClick={() => {
              if (!filmNotices.current.has(key)) return;
              dropFilmNotice(scriptID);
              goToFilm(scriptID);
            }}
          >
            {t("canvas.film.goSee")}
          </Button>
        ) : null,
        // The keyboard is not to go with the notice: to the window that is
        // open, else to the canvas.
        onClose: () => {
          filmOffers.current.delete(scriptID);
          if (!document.activeElement?.closest(`.${FILM_NOTICE}`)) return;
          const open = [
            ...document.querySelectorAll<HTMLElement>(".ant-modal-wrap"),
          ].find((el) => getComputedStyle(el).display !== "none");
          (open ?? stage.current)?.focus({ preventScroll: true });
        },
      });
    },
    [notification, t, dropFilmNotice, goToFilm],
  );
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
    if (left.current) return false;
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
      if (was && s.state === "done") {
        const card = hist.current.present.cards.find(
          (c): c is CanvasFilmCard => isFilm(c) && !!c.films?.includes(s.id),
        );
        // The new film is the one to show, also after an older one was chosen
        // to be watched during the wait.
        if (card) {
          const h = mapAll(hist.current, (d) => unchooseFilm(d, card.id));
          if (h !== hist.current) apply(h);
        }
        // A film made by hand, finished out of sight. (一键做成视频 says its own.)
        if (
          card &&
          !autoRef.current?.going(card.scriptID) &&
          !intersects(card, visibleRect(view.current, live.current.size, 0))
        )
          filmNotice(card.scriptID, true);
        else setAnnouncement(t("canvas.film.say.done"));
      } else if (was && (s.state === "failed" || s.state === "gone"))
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
  }, [t, apply, filmNotice]);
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

  // The finished films that are no longer what 重拼 would make: the program says
  // which still are, from the saved canvas. Asked when the canvas opens, after
  // every save and when a film finishes (a clip that finishes is written on its
  // shot, which is saved). A film not asked about yet counts as one that matches.
  const [outdatedFilms, setOutdatedFilms] = useState<ReadonlySet<string>>(
    new Set<string>(),
  );
  const filmQuestion = useRef(0);
  const finishedFilms = pendingFilms(doc.cards)
    .filter((id) => filmStates.get(id)?.state === "done")
    .join(",");
  useEffect(() => {
    if (saver.state !== "saved" || !finishedFilms) return;
    const question = ++filmQuestion.current;
    const ids = finishedFilms.split(",");
    call<string[]>("CanvasFilmsCurrent", initial.id, ids).then(
      (current) => {
        // Not after the canvas was left, nor over the answer to a later question.
        if (left.current || question !== filmQuestion.current) return;
        const out = ids.filter((id) => !current.includes(id));
        setOutdatedFilms((old) =>
          old.size === out.length && out.every((id) => old.has(id))
            ? old
            : new Set(out),
        );
      },
      // (The next save asks again.)
      () => {},
    );
  }, [saver.state, finishedFilms, initial.id]);

  /** The button of a script: goes to its 成片 card, making one when there is none. */
  const makeFilm = useCallback(
    (scriptID: string) => {
      const d = hist.current.present;
      const script = d.cards.find((c) => c.id === scriptID);
      if (!script || !isScript(script)) return;
      const existing = filmCardOf(d.cards, scriptID);
      if (existing) {
        select(new Set([existing.id]));
        bringCard(existing.id);
        return;
      }
      if (d.cards.length + 1 > MAX_CARDS) return warnCardsMax();
      const next = withFilmCard(d, scriptID, () => crypto.randomUUID());
      const card = filmCardOf(next.cards, scriptID);
      if (!card) return;
      change(next);
      select(new Set([card.id]));
      bringCard(card.id);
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
      if (!shot) return;
      // Marked even when the view has nothing to move for it.
      select(new Set([shot.id]));
      bringCard(shot.id);
      goingToPick(shot.id);
    },
    draw: (id, replaces) =>
      void askDraw([id], replaces ? { [id]: replaces } : {}),
    choose,
    view: viewer.open,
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
    componentDownload: component.download,
    componentCancel: component.cancel,
    autoStart: (id) => void autoDrive.current?.ask(id),
    autoStop: (id) => autoDrive.current?.stop(id),
    pickLink,
    unlink: unlinkSlot,
    commitGroupTitle,
    genChoose: genCards.choose,
    genRetry: (id, requestID) => genCards.press(id, requestID),
    genRecover: (id, requestID) => genCards.recover(id, requestID),
    genDismissMissed: genCards.dismissMissed,
    genDismiss: (id, requestID) => genCards.dismiss(id, requestID),
    genFit: genCards.fit,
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
      view: (...a) => handlers.current.view(...a),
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
      componentDownload: () => handlers.current.componentDownload(),
      componentCancel: () => handlers.current.componentCancel(),
      autoStart: (...a) => handlers.current.autoStart(...a),
      autoStop: (...a) => handlers.current.autoStop(...a),
      pickLink: (...a) => handlers.current.pickLink(...a),
      unlink: (...a) => handlers.current.unlink(...a),
      commitGroupTitle: (...a) => handlers.current.commitGroupTitle(...a),
      genChoose: (...a) => handlers.current.genChoose(...a),
      genRetry: (...a) => handlers.current.genRetry(...a),
      genDismiss: (...a) => handlers.current.genDismiss(...a),
      genRecover: (...a) => handlers.current.genRecover(...a),
      genDismissMissed: (...a) => handlers.current.genDismissMissed(...a),
      genFit: (...a) => handlers.current.genFit(...a),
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
  const linkNow = !linkSpec
    ? undefined
    : linkSpec.role === "input"
      ? // Two 出图卡片 may be linked either way round.
        inputLinkBetween(doc.links, linkSpec.from, linkSpec.to)
      : doc.links.find(
          (l) =>
            l.from === linkSpec.from &&
            l.to === linkSpec.to &&
            l.role === linkSpec.role,
        );
  // Linking by the handle (made below the menu); Alt-drop and the bar use it too.
  const connectRef = useRef<ConnectApi | null>(null);
  const toggleLink = useCallback(() => {
    if (!linkSpec) return;
    if (linkNow) change(unlink(hist.current.present, linkNow.id));
    else connectRef.current?.link(linkSpec.from, linkSpec.to);
  }, [change, linkNow, linkSpec]);

  const handleSelectionBarAction = useCallback(
    (actionId: SelectionBarActionId) => {
      switch (actionId) {
        case "view":
          viewer.open(selectedCards[0].id);
          break;
        case "save":
          if (isGenCard(selectedCards[0]))
            genRef.current?.save(selectedCards[0].id);
          else viewer.save(selectedCards[0].id);
          break;
        case "place":
          void genRef.current?.place(selectedCards[0].id);
          break;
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
          removeSelected("ungroup");
          break;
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
      viewer,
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
    () =>
      glideTo(fitView(hist.current.present.cards, live.current.size), VIEW_MS),
    [glideTo],
  );

  // A double press (or Enter) on a face: the card whole, at a zoom where its
  // own text can be read.
  const zoomToCard = useCallback(
    (id: string) => {
      const c = hist.current.present.cards.find((x) => x.id === id);
      if (c) glideTo(overviewFocusView(c, live.current.size), VIEW_MS);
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
        VIEW_MS,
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
    // From where a glide under way is heading (the new card's), which is left
    // to finish when nothing more has to move.
    const from = glideBase();
    const next = revealView(from, live.current.size, card, {
      pad: 24,
      below: TOUR_BUBBLE.h + 12,
    });
    if (next !== from) glideTo(next, VIEW_MS);
  }, [tourStep, tourScript, glideTo, glideBase]);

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
  /**
   * A button said "go to that card": the view glides there with the card whole
   * (never zoomed, and not left under the minimap), and the keyboard follows.
   * A card that is not drawn yet gets it where the glide ends: not at all when
   * the glide is stopped on the way (the customer has taken the view). Nor does
   * it leave a field or AI 协作: there the press was the assistant's, or the
   * person has typed since.
   */
  const bringCard = useCallback(
    (id: string) => {
      const c = hist.current.present.cards.find((x) => x.id === id);
      if (!c) return;
      const from = glideBase();
      const at = stage.current?.getBoundingClientRect();
      const map = root.current
        ?.querySelector(".canvas-minimap")
        ?.getBoundingClientRect();
      const next = bringView(
        from,
        live.current.size,
        c,
        BRING_ROOM,
        at &&
          map && {
            x: map.x - at.x,
            y: map.y - at.y,
            w: map.width,
            h: map.height,
          },
      );
      const give = () => {
        wantFocus.current = id;
        setFocusId(id);
      };
      // A person's own press has the keyboard on the button they pressed. In a
      // field (typed in since, or the one they type in while the assistant
      // presses the button) or in AI 协作, it stays where it is.
      const stays = () => {
        const el = document.activeElement;
        return typing(el) || !!el?.closest("[data-assist-ui]");
      };
      if (cardEls.current.has(id)) {
        if (next !== from) glideTo(next, VIEW_MS);
        if (!stays()) give();
        return;
      }
      glideTo(next, VIEW_MS, () => {
        if (!stays()) give();
      });
    },
    [glideTo, glideBase],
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
        !at.closest(".canvas-face, [data-link-handle]")
          ? at.closest<HTMLElement>("[data-card]")
          : null;
      setHeldId(card && el.contains(card) ? (card.dataset.card ?? "") : "");
    };
    // After a blur the new focus is only known a moment later.
    const later = () => void window.setTimeout(read, 0);
    // A playing video keeps its card whole too: the film would stop mid-play. The
    // media events do not bubble, so they are heard on the way down.
    const cardOf = (e: Event) =>
      e.target instanceof HTMLMediaElement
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

  // The menu is made below, after the pointer hook; the keys reach it through this.
  const menuKey = useRef<(target: Element) => void>(() => {});
  useCanvasKeyboard({
    root,
    opening,
    live,
    hist,
    view,
    nudged,
    focusRef,
    space,
    setPanMode,
    setPointerMode,
    apply,
    select,
    doUndo,
    doRedo,
    removeSelected,
    createGroup,
    copySelected,
    startEdit,
    focusCard,
    moveView,
    zoomIn,
    zoomOut,
    zoomReset,
    zoomFit,
    zoomToCard,
    openMenu: useCallback((el: Element) => menuKey.current(el), []),
  });

  useStageScroll(stage, view, moveView, isGliding);

  // ---- pointer (frontend/src/canvas/useCanvasPointer.ts) ----
  const {
    gesturing,
    dragging,
    selecting,
    isGesturing,
    linkHint,
    onPointerDown,
    onPointerMove,
    endGesture,
    canvasPointAt,
    gestureCards,
  } = useCanvasPointer({
    stage,
    layer,
    boxEl,
    cardEls,
    view,
    hist,
    live,
    space,
    pointerModeRef,
    moveView,
    glideTo,
    glideBase,
    stopGlide,
    showView,
    markDirty: saver.markDirty,
    panned: tips.panned,
    select,
    change,
    startEdit,
    zoomToCard,
    connect: connectRef,
  });

  // ---- right-click, double-click, Menu key (frontend/src/canvas/useCanvasMenu.tsx) ----
  const menu = useCanvasMenu({
    root,
    stage,
    view,
    cardEls,
    live,
    cards: doc.cards,
    links: doc.links,
    selected,
    select,
    stopGlide,
    blocked: () =>
      tour !== null ||
      isGesturing() ||
      opening.current ||
      hasOpenCanvasModal(live.current),
    busy: actions.busy,
    addCard,
    onCardAction: handleSelectionBarAction,
  });
  menuKey.current = menu.openFromKeyboard;
  // ---- the link handle (frontend/src/canvas/useCanvasConnect.tsx) ----
  const connect = useCanvasConnect({
    root,
    hist,
    view,
    live,
    doc,
    splitting: (id) => splits.has(id),
    blocked: () =>
      tour !== null || opening.current || hasOpenCanvasModal(live.current),
    change,
    announce: sayAgain,
    notification,
    openAdd: menu.openAdd,
  });
  connectRef.current = connect.api;
  // ---- files dropped on the canvas (frontend/src/canvas/useCanvasDrop.tsx) ----
  const drop = useCanvasDrop({
    canvasID: initial.id,
    live,
    opening,
    hist,
    view,
    canvasPointAt,
    addCard,
    warnCardsMax,
    glideTo,
    announce: setAnnouncement,
    notification,
  });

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
  const lookForComponent = component.again;
  useEffect(() => {
    if (hasFilmCard) lookForComponent();
  }, [hasFilmCard, lookForComponent]);
  // The place of each script among the scripts (for the accessible names).
  const scriptNo = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of cards) if (isScript(c)) m.set(c.id, m.size + 1);
    return m;
  }, [cards]);
  // And of each card that generates among its own kind.
  const genNo = useMemo(() => {
    const m = new Map<string, number>();
    const counts = new Map<string, number>();
    for (const c of cards)
      if (isGenCard(c)) {
        const n = (counts.get(c.kind) ?? 0) + 1;
        counts.set(c.kind, n);
        m.set(c.id, n);
      }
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
    gen: new Map<string, GenInfo>(),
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
  /**
   * The customer is in the middle of something the view and the keyboard are not
   * to be taken from (asked at the moment a run would move them).
   */
  const engaged = () => {
    const at = document.activeElement;
    return (
      editing !== null ||
      isGesturing() ||
      opening.current ||
      typing(at) ||
      at instanceof HTMLVideoElement ||
      (at instanceof HTMLElement && at.isContentEditable) ||
      // A dialog, the picker, the viewer or a menu.
      hasOpenCanvasModal(live.current) ||
      openSurfaces().length > 0 ||
      // A small dialog that is none of those: 选画风 (which shuts when the view
      // moves), and the assistant panel's own, which openSurfaces leaves out.
      !!root.current?.querySelector(
        "[aria-haspopup='dialog'][aria-expanded='true']",
      )
    );
  };
  /** 一键做成视频 is over and its film is made: to the film, unless the customer is busy. */
  const filmReady = (scriptID: string) => {
    if (engaged()) return filmNotice(scriptID, true);
    setAnnouncement(t("canvas.auto.say.done"));
    makeFilm(scriptID);
    filmNotice(scriptID, false);
  };
  /** The run found its 成片 card deleted: it is put back, the view left alone for a busy customer. */
  const restoreFilmCard = (scriptID: string) => {
    if (!engaged()) return makeFilm(scriptID);
    const next = withFilmCard(hist.current.present, scriptID, () =>
      crypto.randomUUID(),
    );
    if (next === hist.current.present) return warnCardsMax();
    change(next);
  };
  // 一键做成视频 (0.9.15): the driver and what a script's card shows of it (the
  // rules are autopilot.ts's; which script is on it is in-memory state, not the canvas).
  const auto = useAutopilot({
    canvasID: initial.id,
    cards,
    models,
    hasFFmpeg,
    lookComponent: component.look,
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
    restoreFilmCard,
    filmReady,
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
    let gen: GenInfo | undefined;
    if (isGenCard(c)) {
      gen = keep(infos.current.gen, c.id, {
        no: genNo.get(c.id) ?? n,
        states: ownStates(
          infos.current.gen.get(c.id)?.states,
          genRequests(c),
          genCards.states,
        ),
      });
    } else if (isScript(c)) {
      const count = shotCounts.get(c.id) ?? 0;
      const next = nextOf(c);
      const view = auto.viewOf(c, next);
      script = keep(infos.current.script, c.id, {
        next,
        auto: view,
        // Only a card that asked for it is drawn again as the download goes on.
        component:
          view && view.state !== "running" && view.needsComponent
            ? component.status
            : undefined,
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
        asked: sentToPick.id === c.id ? sentToPick.n : 0,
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
        outdated: filmOutdated(c, filmStates, outdatedFilms),
        component: component.status,
        poster: filmPoster(shotsOf(cards, c.scriptID)),
      });
    }
    const node = (
      <CanvasCardView
        key={c.id}
        card={c}
        born={born}
        n={n}
        selected={selected.has(c.id)}
        handles={(selected.has(c.id) && single) || hoverId === c.id}
        only={selected.has(c.id) && single}
        link={
          // The card under the pointer, the one selected card, or the
          // keyboard's: the others have no handle at all.
          hoverId === c.id || (selected.has(c.id) ? single : c.id === tabId)
            ? handleCramped(c, cards, shown.k)
            : undefined
        }
        tabbable={c.id === tabId}
        tier={nextTiers.get(c.id)!}
        register={register}
        ops={ops}
        editing={editing?.id === c.id ? editing.field : null}
        script={script}
        shot={shot}
        film={film}
        gen={gen}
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
  // The one selected card that generates has its composer, once the press that
  // selected it is let go.
  const composerCard =
    !selecting &&
    selected.size === 1 &&
    selectedCards[0] &&
    isGenCard(selectedCards[0]) &&
    !conflict &&
    !asking &&
    !askingRun
      ? selectedCards[0]
      : null;
  // In the smallest layout the banners stand at the foot of the stage, and move
  // to the top (the map stepping aside) for a composer that stands there. While
  // a press that changes the selection is down they stay where they were, so
  // they move once at most, at the release.
  const [composerFoot, setComposerFoot] = useState(false);
  const composingWas = useRef(false);
  if (!selecting) composingWas.current = !!composerCard && composerFoot;
  const composing = composingWas.current;
  // Where the banners end while they stand at the top of the stage, for what
  // stands under them there (the assistant's note).
  const banners = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = banners.current;
    const body = el?.parentElement;
    if (!el || !body) return;
    const tell = () => {
      const atTop = el.offsetHeight > 0 && el.offsetTop < body.clientHeight / 2;
      body.style.setProperty(
        "--banners-floor",
        atTop ? `${el.offsetTop + el.offsetHeight}px` : "0px",
      );
    };
    tell();
    const watch = new ResizeObserver(tell);
    watch.observe(el);
    watch.observe(body);
    return () => watch.disconnect();
  }, [tight, composing]);
  // What the composer's ＋ offers (the last one stays while the window closes).
  const openInput = (() => {
    const target = doc.cards.find((c) => c.id === inputTarget);
    if (!target || !isGenCard(target)) return undefined;
    const { pictures, texts } = genInputs(doc, target.id);
    const linked = new Set([...pictures, ...texts].map((x) => x.card.id));
    // Cards that could be linked but for the room left, which the window counts.
    const takes = (c: CanvasCard) => {
      const v = judgeInput(doc, c.id, target.id);
      return (
        v.ok || v.why === "pictures" || v.why === "texts" || linked.has(c.id)
      );
    };
    return {
      pictureRoom: GEN_MAX_PICTURES[target.kind] - pictures.length,
      takesPictures: GEN_MAX_PICTURES[target.kind] > 0,
      textRoom: GEN_MAX_TEXTS - texts.length,
      linked,
      pictures: cards.flatMap((c) =>
        (c.kind === "image" || c.kind === "imagegen") &&
        pictureOf(c) &&
        takes(c)
          ? [{ cardID: c.id, assetID: pictureOf(c) }]
          : [],
      ),
      texts: cards.flatMap((c) =>
        c.kind === "script" && takes(c)
          ? [{ cardID: c.id, text: c.text ?? "" }]
          : [],
      ),
    };
  })();
  const lastInput = useRef<typeof openInput>(undefined);
  if (openInput) lastInput.current = openInput;
  const shownInput = openInput ?? lastInput.current;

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
    generations: gensRef,
    ratio: line.ratio,
    size: free,
    change,
    glideTo,
    toast: undoToast,
  });
  const arrangeBlocked = !cards.length
    ? "empty"
    : editing !== null
      ? "editing"
      : cards.some((c) => c.kind === "script" && auto.api.going(c.id))
        ? "autopilot"
        : undefined;
  // ---- 协作助手: what it may see and do here, and the conversation ----
  const assistPage = useAssistBridge({
    root,
    stage,
    hist,
    view,
    live,
    cardEls,
    editSession,
    generations: gensRef,
    unsentGenerations: unsentGens,
    connect: connectRef,
    doc,
    canvasID: initial.id,
    name: saver.name,
    ratio: line.ratio,
    editing: editing?.id ?? "",
    genCards,
    images: imageStates,
    clips: clipStates,
    films: filmStates,
    splitting: (id) => splitsRef.current.has(id),
    autoGoing: (id) => auto.api.going(id),
    stepOf: (id) => {
      const card = hist.current.present.cards.find((c) => c.id === id);
      return card && isScript(card) ? (nextOf(card).current ?? "done") : "";
    },
    gestureCards,
    apply,
    change,
    select,
    glideTo,
    glideBase,
    arrangeBlocked: arrangeBlocked ?? "",
    removalProblem,
    addWorks: () => addCard({ kind: "pick" }, { keepSelection: true }),
    confirmHold: assistHold,
  });
  const pointerRef = useRef<AssistPointer | null>(null);
  const assistSession = useAssistSession({
    canvasID: initial.id,
    page: assistPage,
    pointer: pointerRef,
    scripted: assist.scripted,
    refresh: assist.refresh,
  });
  // (With the canvas, not the panel: written also while the panel is hidden.
  // The hosted edition keeps none.)
  const assistChats = useAssistChats(
    initial.id,
    assist.absent ? null : assistSession,
  );
  const assistPointer = useAssistPointer(
    assistSession,
    assist.live,
    dragging,
    shown,
  );
  pointerRef.current = assistPointer.pointer;
  // (The panel says this itself when it is out; a panel remembered as hidden is
  // never mounted, so the conversation is told from here too.)
  useEffect(
    () => assistSession?.setPanelOpen(assist.open),
    [assistSession, assist.open],
  );
  // The header's switch: what it says, and what a hidden panel holds up.
  const assistHeld = useAssistHeld(assistSession, assist.open);
  const assistStill = assist.live && !assist.open ? assistHeld : "";
  const assistSays =
    assistStill &&
    t(
      assistStill === "news"
        ? "assist.mode.news"
        : `assist.phase.${assistStill}`,
    );
  const assistLabel = !assist.live
    ? t("assist.mode.start")
    : !assistStill
      ? t("assist.mode.on")
      : `${t("assist.mode.on")} · ${assistSays}`;
  // What is said once, by the status element: a question, an answer, or a turn
  // that stopped to wait. (A takeover's pause the pointer's note has said.)
  const assistWaiting =
    assistStill === "asking" ||
    assistStill === "news" ||
    (assistStill === "paused" &&
      !takenOver(assistSession, t("assistSession.note.takeover")))
      ? assistLabel
      : "";
  const assistToggle = useRef<HTMLButtonElement>(null);
  // 结束协作. The turn is stopped before the microphone goes, so that one note
  // says it; a confirmation the person opened and a paid request already
  // confirmed stay theirs, and one the assistant opened closes with nothing
  // sent.
  const endAssist = () => {
    assistSession?.stop();
    void assistSession?.setMic(false);
    assistSession?.setPanelOpen(false);
    assistPointer.pointer?.park();
    assistPointer.pointer?.setLive(false);
    assist.end();
    // Its button goes away: the keyboard must not fall to the page, where
    // Delete would reach the canvas.
    assistToggle.current?.focus({ preventScroll: true });
  };
  // The panel's 看看: those cards into view and ringed, the selection as it was.
  const showCards = useShowCards({
    pointer: assistPointer.pointer,
    stage,
    view,
    hist,
    area: free,
    glideTo,
  });

  const handleToolbarAction = (id: ToolbarAction) => {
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
        return addCard({ kind: "pick" });
      case "imagegen":
      case "videogen":
      case "audiogen":
        return addCard({ kind: id });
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
    (gesturing === "pan" ? " is-panning" : "") +
    (gesturing === "link" ? " is-linking" : "") +
    (tour !== null || conflict ? " no-linking" : "");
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
      <header
        ref={headerRef}
        className={narrow ? "canvas-bar is-narrow" : "canvas-bar"}
      >
        <div className="canvas-bar-left">
          <BackButton
            waiting={blocker.state === "blocked" && !asking && !askingRun}
            onClick={() => nav("/canvas")}
          />
          <CanvasTitle name={saver.name} rename={saver.rename} />
          <SaveStatus
            state={saver.state}
            viewOnly={saver.viewOnly}
            onRetry={retrySave}
            onGone={retryGone}
          />
        </div>
        {/* Collaboration's switch. data-assist-ui: a press here is not the
            person's own work on the canvas (ending must not count as their
            press, or a confirmation on its way would open afterwards), and the
            assistant does not see the buttons. */}
        {!assist.absent && (
          <div className="canvas-assist-mode" data-assist-ui>
            {/* Before the switch, so that the switch keeps the right end on and
                off: a second press where it was pressed never ends or restarts
                collaboration. */}
            {assist.live && (
              <Tooltip title={narrow ? t("assist.mode.end") : ""}>
                <button
                  type="button"
                  className="canvas-assist-end"
                  aria-label={narrow ? t("assist.mode.end") : undefined}
                  onClick={endAssist}
                >
                  {narrow ? (
                    <X size={16} aria-hidden="true" />
                  ) : (
                    t("assist.mode.end")
                  )}
                </button>
              </Tooltip>
            )}
            <button
              ref={assistToggle}
              type="button"
              className={assist.live ? "is-live" : undefined}
              data-assist-toggle
              data-off={t("assist.mode.start")}
              aria-expanded={assist.open}
              onClick={assist.toggle}
            >
              <span className="canvas-assist-face">
                <span className="canvas-assist-icon" aria-hidden="true">
                  {assist.live ? (
                    <i className="canvas-assist-live" data-held={assistStill} />
                  ) : (
                    <MessagesSquare size={16} />
                  )}
                </span>
                {/* The narrow header has no room for both beside a failed save:
                    it shows what holds, and keeps the whole sentence as the
                    name. */}
                {assistStill && narrow ? (
                  <span>
                    <span className="sr-only">{`${t("assist.mode.on")} · `}</span>
                    {assistSays}
                  </span>
                ) : (
                  assistLabel
                )}
              </span>
            </button>
          </div>
        )}
      </header>
      <div
        className={
          "canvas-work" +
          (assist.open && assistOver ? " is-assist-over" : "") +
          (assist.open && !assistOver ? " is-assist-docked" : "") +
          (aside ? " is-assist-aside" : "") +
          (tight ? " is-assist-tight" : "") +
          (composing ? " is-composing" : "")
        }
      >
        <div className="canvas-body">
          {/* Over the stage, so one that comes or goes moves nothing. */}
          <div ref={banners} className="canvas-banners">
            {pollError && (
              <div className="canvas-banner" role="status">
                <WarningOutlined aria-hidden="true" />
                <span>
                  {t("canvas.images.pollFailed", { reason: pollError })}
                </span>
              </div>
            )}
            {clipPollError && (
              <div className="canvas-banner" role="status">
                <WarningOutlined aria-hidden="true" />
                <span>
                  {t("canvas.clips.pollFailed", { reason: clipPollError })}
                </span>
              </div>
            )}
            {genCards.pollError && (
              <div className="canvas-banner" role="status">
                <WarningOutlined aria-hidden="true" />
                <span>
                  {t("canvas.make.pollFailed", { reason: genCards.pollError })}
                </span>
              </div>
            )}
            {saveFailing.current && (
              <div className="canvas-banner">
                <WarningOutlined aria-hidden="true" />
                <span>
                  {saver.error
                    ? t("canvas.status.reason", { reason: saver.error })
                    : t("canvas.status.failed")}
                </span>
              </div>
            )}
          </div>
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
              // A press in an open field (text, shot count, volume) is the
              // field's: it keeps the focus, the caret, the drag and its menu.
              if (e.button !== 1 && typing(e.target)) return;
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
            {...drop.handlers}
          >
            <div ref={layer} className="canvas-layer" style={layerStyle}>
              {visibleGroups}
              <CanvasLinks
                links={doc.links}
                cardAt={cardAt}
                zoom={shown.k}
                onCut={cutLink}
                selected={selected}
              />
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
                    onRetry={retryGeneration}
                    onIgnore={ignoreGeneration}
                  />
                ));
              })}
              {linkHint && <LinkDropHint hint={linkHint} cardAt={cardAt} />}
              {connect.element}
            </div>
            <div className="canvas-box" ref={boxEl} hidden />
            <CanvasDropHint over={drop.over} adding={drop.adding} />
            <CanvasOffscreen
              cards={cards}
              pending={generations.flatMap(openSlots)}
              view={shown}
              size={free}
              moving={viewportMoving}
              suppressed={tour !== null || conflict}
              stage={stage}
              onBack={(to) => glideTo(to, VIEW_MS)}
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
                    data-assist-skip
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
                      data-assist-add="pick"
                      aria-labelledby="canvas-entry-images-title"
                      aria-describedby="canvas-entry-images-desc"
                      onClick={() => addCard({ kind: "pick" })}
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
                      data-assist-person
                      disabled={actions.busy}
                      onClick={importLocal}
                    >
                      <UploadOutlined aria-hidden="true" />
                      {t("canvas.entry.import")}
                    </button>
                  </div>
                </div>
                <div
                  className="canvas-entry-make"
                  role="group"
                  aria-label={t("canvas.make.entry")}
                >
                  {GEN_KINDS.filter(
                    (kind) => !(hosted && kind === "audiogen"),
                  ).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className="canvas-entry-gen"
                      data-entry-gen={kind}
                      data-assist-skip
                      onClick={() => addCard({ kind })}
                    >
                      <GenGlyph kind={kind} />
                      {t(`canvas.make.${kind}`)}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <ComposerPresence>
            {composerCard ? (
              <GenComposer
                key={composerCard.id}
                card={composerCard}
                no={genNo.get(composerCard.id) ?? 1}
                doc={doc}
                canvasID={initial.id}
                canvasRatio={line.ratio}
                saved={saver.state === "saved"}
                lines={JSON.stringify(line)}
                view={shown}
                stage={free}
                hidden={
                  dragging || viewportMoving || editing !== null || menu.open
                }
                states={genCards.states}
                focusWanted={composerFocus === composerCard.id}
                onFocused={() => setComposerFocus("")}
                onPrompt={(value) =>
                  editChange(composerCard.id, "prompt", value)
                }
                onPromptStart={endPrompt}
                onPromptEnd={endPrompt}
                onOptions={(patch) =>
                  void genCards.setOptions(composerCard.id, patch)
                }
                onUnlink={unlinkSlot}
                onAddRef={() => setInputTarget(composerCard.id)}
                onSend={() => genCards.press(composerCard.id)}
                onLeave={() => focusCard(composerCard.id)}
                say={(words) => sayAgain(words)}
                onFoot={setComposerFoot}
              />
            ) : null}
          </ComposerPresence>
          <SelectionBar
            selectedCards={selectedCards}
            links={doc.links}
            view={shown}
            stageSize={free}
            // A card dragged or resized only puts it out of sight. A pan takes
            // it away, as a moving view does, and so does a box: each card the
            // box meets would build an unseen bar anew.
            held={dragging && (gesturing === "drag" || gesturing === "resize")}
            hidden={
              (dragging &&
                (gesturing === "pan" ||
                  gesturing === "link" ||
                  gesturing === "box")) ||
              selecting ||
              viewportMoving ||
              editing !== null ||
              settings !== null ||
              genDialog !== null ||
              picker ||
              !!openSlot ||
              conflict ||
              asking ||
              askingRun ||
              menu.open
            }
            onAction={handleSelectionBarAction}
          />
          {menu.element}
          <CanvasToolbar
            pointerMode={pointerMode}
            canUndo={!!steps.undo}
            canRedo={!!steps.redo}
            selectedCount={selected.size}
            deletableCount={selected.size}
            busy={actions.busy}
            arrangeBlocked={arrangeBlocked}
            hosted={hosted}
            scriptSelected={selectedCards.some(isScript)}
            stageWidth={free.w}
            zoomWidth={tight ? 0 : zoomWidth}
            onAction={handleToolbarAction}
          />
          <Minimap
            cards={cards}
            view={shown}
            stageSize={free}
            collapsed={minimapCollapsed}
            onPanTo={moveView}
            onPanEnd={armSettle}
          />
          <ZoomControls
            wrapRef={zoomRef}
            aim={aim}
            shownZoom={shown.k}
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
            size={free}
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
          <div className="assist-host" ref={assistPointer.host} />
        </div>
        <AssistPanel
          assist={assist}
          session={assistSession}
          chats={assistChats}
          pointer={assistPointer.pointer}
          overlay={assistOver}
          onShow={showCards}
          started={cards.some((c) => c.kind === "script")}
        />
      </div>
      {viewer.element}
      {/* (Before the page's own announcer, which stays the last.) */}
      <div className="sr-only" role="status" data-assist-waiting>
        {assistWaiting}
      </div>
      <SelectionAnnouncement
        count={selected.size}
        holding={gesturing === "box"}
      />
      <SaveAnnouncement
        state={saver.state}
        viewOnly={saver.viewOnly}
        reason={saver.error}
      />
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
      <Modal
        open={!!settings}
        title={t("canvas.settings.title")}
        rootClassName="canvas-dialog"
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
            <div data-assist-person>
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
            <div data-assist-person>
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
                      <div data-assist-person>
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
                    <div data-assist-person>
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
        afterClose={() => retryClosed.current?.()}
        onConfirm={(answer) => {
          const again = genDialog?.again;
          setGenDialog(null);
          retrySent.current = submitGenerate(answer, again, genDialog?.at);
        }}
      />
      <AssetPicker
        open={picker}
        onClose={() => setPicker(false)}
        onAdd={addPicked}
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
      <InputPicker
        open={!!openInput}
        pictureRoom={shownInput?.pictureRoom ?? 0}
        textRoom={shownInput?.textRoom ?? 0}
        linked={shownInput?.linked ?? NO_ASSETS}
        pictures={shownInput?.pictures ?? []}
        texts={shownInput?.texts ?? []}
        takesPictures={shownInput?.takesPictures ?? true}
        onCanvas={onCanvas}
        onClose={() => setInputTarget(null)}
        onConfirm={confirmInputs}
      />
      <Modal
        open={conflict}
        title={t("canvas.conflict.title")}
        rootClassName="canvas-dialog assist-person-dialog"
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
        rootClassName="canvas-dialog assist-person-dialog"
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
      <Modal
        open={askingRun}
        title={t("canvas.leave.run.title")}
        rootClassName={`canvas-dialog assist-person-dialog ${RUN_ASK}`}
        maskClosable={false}
        onCancel={stay}
        // Staying is what a press of Enter does.
        afterOpenChange={(open) => open && stayRef.current?.focus()}
        footer={
          <>
            <Button ref={stayRef} onClick={stay}>
              {t("canvas.leave.cancel")}
            </Button>
            <Button onClick={() => setLeaveRun(true)}>
              {t("canvas.leave.run.ok")}
            </Button>
          </>
        }
      >
        <p>{t("canvas.leave.run.body")}</p>
      </Modal>
    </div>
  );
}
