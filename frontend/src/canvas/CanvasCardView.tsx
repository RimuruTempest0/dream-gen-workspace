// One card on the canvas: an image (0.9.0), a 文字稿 or a 镜头 (0.9.1). Memoised:
// while the viewport moves, a card is rendered again only when its own props
// change (its place, selection or the size of image it needs). Dragging and
// resizing write the card's style straight to the element (see CanvasEditor) and
// commit once at the end.
import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n";
import type {
  CanvasCard,
  CanvasGroupCard,
  ClipState,
  FilmState,
  ShotImageState,
} from "../api";
import type { Corner, Tier } from "./geometry";
import { GROUP_TITLE_MAX } from "./group";
import { CanvasImage } from "./CanvasImage";
import { EnterScope, useNewCard, type CardArrivals } from "./Entering";
import { canLinkFrom } from "./connect";
import { LinkHandle } from "./LinkHandle";
import type { Cramped } from "./connect";
import type { NextStep } from "./nextStep";
import { FILM_SIZE, SCRIPT_SIZE, SHOT_SIZE } from "./script";
import { GEN_SIZE, isGenCard, isGenKind } from "./gen";
import { GenDoc } from "./GenCard";
import type { GenRequestState } from "./genDriver";
import { FilmDoc, type FilmStats } from "./FilmCard";
import type { ComponentStatus } from "./component";
import type { SlotInfo } from "./LinkSlot";
import { ShotDoc, type CardOps, type Field } from "./TextCards";
import { ScriptDoc, type ScriptProps } from "./ScriptCard";
import { CardOverview, faceHintID } from "./CardOverview";
import { overviewOf, type FaceRun } from "./overview";
import { faceRunOf } from "./AutopilotBar";
import { useHosted } from "../License";

const corners: Corner[] = ["nw", "ne", "sw", "se"];

/** What a 文字稿 card needs to know besides itself. */
export type ScriptInfo = Pick<
  ScriptProps,
  | "split"
  | "shotCount"
  | "canDraw"
  | "canClip"
  | "next"
  | "slot"
  | "canvasID"
  | "llm"
  | "auto"
  | "component"
> & {
  /** Its place among the scripts of the canvas (from 1), for the accessible name. */
  no: number;
};
/** And a 镜头 card. */
export type ShotInfo = {
  stale: boolean;
  /** The script's own place among the scripts of the canvas (from 1), for the accessible name. */
  scriptNo: number;
  /** The script of this shot is being split again. */
  splitting: boolean;
  /** Only the states of this shot's own requests. */
  states: Map<string, ShotImageState>;
  ratio: string;
  /** Only the states of this shot's own clip requests. */
  clipStates: Map<string, ClipState>;
  /** A last frame of this shot is being cut out. */
  framing: boolean;
  slot: SlotInfo;
  /** Counts the presses that brought the person here to pick a picture (see ShotProps). */
  asked: number;
};

/** And a 成片 card. */
export type FilmInfo = {
  /** The script's own place among the scripts of the canvas (from 1), for the accessible name. */
  scriptNo: number;
  stats: FilmStats;
  /** The progress of the script's way and its main button (see nextStep.ts). */
  next?: NextStep;
  /** Only the states of this card's own films. */
  states: Map<string, FilmState>;
  /** The script of this card is being split again. */
  splitting: boolean;
  /** The finished film shown no longer matches the card (see FilmProps). */
  outdated: boolean;
  /** The 成片组件 on this computer. */
  component?: ComponentStatus;
  /** The picture that stands for the film (filmPoster, overview.ts): in the simple face, and on the card until it is played. */
  poster: string;
};

/** And a card that generates. */
export type GenInfo = {
  /** Its number among the cards of its kind (from 1), for the accessible name. */
  no: number;
  /** Only the states of this card's own requests. */
  states: Map<string, GenRequestState>;
};

export type CardViewProps = {
  card: CanvasCard;
  /** 1-based number in the canvas, for the accessible name. */
  n: number;
  selected: boolean;
  /** Show the corner handles: this is the only selected card. */
  handles: boolean;
  /** This is the only selected card: its link handle is in the Tab order. */
  only?: boolean;
  /**
   * The card has its link handle now, in the place it has at this zoom
   * (connect.ts handleCramped).
   */
  link?: Cramped;
  /** The one card in the Tab order (roving tabindex); the others are reached
   *  with the arrow keys. */
  tabbable: boolean;
  tier: Tier;
  register: (id: string, el: HTMLElement | null) => void;
  /** Text cards only. */
  ops: CardOps;
  editing: Field | null;
  script?: ScriptInfo;
  shot?: ShotInfo;
  film?: FilmInfo;
  gen?: GenInfo;
  /** The canvas is zoomed out too far to read a card: draw its simple face instead (0.9.15; overview.ts). */
  overview?: boolean;
  /** A 文字稿 card: its run of 一键做成视频 for the face to show, and what stops it (the card's own `auto` gives both when these are not set). */
  run?: FaceRun | null;
  onStop?: () => void;
  /** The cards that came while the canvas was open (the same object for the life of the page). */
  born?: CardArrivals;
};

/** The width a text card is laid out at; the page scales it to the card's. */
export const designWidth = (kind: CanvasCard["kind"]) =>
  isGenKind(kind)
    ? GEN_SIZE[kind].w
    : kind === "script"
      ? SCRIPT_SIZE.w
      : kind === "film"
        ? FILM_SIZE.w
        : SHOT_SIZE.w;

export const CanvasCardView = memo(function CanvasCardView({
  card,
  n,
  selected,
  handles,
  only,
  link,
  tabbable,
  tier,
  register,
  ops,
  editing,
  script,
  shot,
  film,
  gen,
  overview,
  run,
  onStop,
  born,
}: CardViewProps) {
  // Read for the language: a switch renders the card again in the new one.
  const { t } = useI18n();
  const [isNew, shown] = useNewCard(card.id, born);
  // The simple face stands in for the card's body (the full card is not drawn
  // underneath); a card that has none keeps its body.
  const hosted = useHosted();
  const faceRun = run !== undefined ? run : faceRunOf(t, script?.auto, hosted);
  // 停下 on the face: only while it runs (a stopped run's 继续 is a question, asked on the full card).
  const stopFace =
    onStop ??
    (script?.auto?.state === "running"
      ? () => ops.autoStop(card.id)
      : undefined);
  const face = overview
    ? overviewOf(card, {
        next: script?.next,
        run: faceRun,
        shot: shot && {
          states: shot.states,
          clipStates: shot.clipStates,
          splitting: shot.splitting,
          stale: shot.stale,
        },
        film: film && {
          states: film.states,
          withClip: film.stats.withClip,
          total: film.stats.total,
          poster: film.poster,
        },
        gen: gen && { states: gen.states },
      })
    : null;
  const name = isGenCard(card)
    ? t(`canvas.make.label.${card.kind}`, { n: gen?.no ?? n })
    : card.kind === "script"
      ? t("canvas.card.labelScript", { n: script?.no ?? n })
      : card.kind === "shot"
        ? t("canvas.card.labelShot", {
            script: shot?.scriptNo ?? 0,
            n: card.order,
          })
        : card.kind === "film"
          ? t("canvas.card.labelFilm", { script: film?.scriptNo ?? 0 })
          : card.kind === "group"
            ? t("canvas.card.labelGroup", {
                name: card.title || t("canvas.group.untitled"),
              })
            : t("canvas.card.label", { n });
  const label = name + (selected ? `, ${t("canvas.card.selected")}` : "");
  const isGroup = card.kind === "group";
  const text = card.kind !== "image" && !isGroup;
  const base = designWidth(card.kind);
  const style: CSSProperties & Record<string, string | number> = {
    transform: `translate(${card.x}px, ${card.y}px)`,
    width: card.w,
    height: card.h,
  };
  if (text) {
    style["--base"] = base;
    style["--s"] = card.w / base;
  }
  return (
    <div
      ref={(el) => register(card.id, el)}
      className={
        "canvas-card" +
        (isGroup ? " is-group" : text ? ` is-doc is-${card.kind}` : "") +
        (selected ? " is-selected" : "") +
        (face ? " is-face" : "") +
        (isNew ? " is-new" : "")
      }
      onAnimationEnd={isNew ? shown : undefined}
      data-card={card.id}
      data-face={face ? "overview" : undefined}
      data-group={isGroup ? card.id : undefined}
      data-base={text ? base : undefined}
      role="group"
      aria-label={label}
      aria-describedby={face ? faceHintID(card.id) : undefined}
      tabIndex={tabbable ? 0 : -1}
      style={style}
    >
      {card.kind === "image" && (
        <CanvasImage assetID={card.assetID} tier={tier} />
      )}
      {face && (
        <CardOverview
          face={face}
          tier={tier}
          id={card.id}
          hint={handles}
          active={tabbable || selected}
          onStop={stopFace}
        />
      )}
      {!face && (
        // Its own first draw each time the full card comes back from the face.
        <EnterScope>
          {card.kind === "group" && (
            <GroupDoc card={card} editing={editing === "title"} ops={ops} />
          )}
          {card.kind === "script" && script && (
            <ScriptDoc
              card={card}
              editing={editing}
              active={tabbable || selected}
              ops={ops}
              split={script.split}
              shotCount={script.shotCount}
              canDraw={script.canDraw}
              canClip={script.canClip}
              next={script.next}
              slot={script.slot}
              canvasID={script.canvasID}
              llm={script.llm}
              auto={script.auto}
              component={script.component}
            />
          )}
          {card.kind === "shot" && shot && (
            <ShotDoc
              card={card}
              editing={editing}
              active={tabbable || selected}
              tier={tier}
              ops={ops}
              stale={shot.stale}
              splitting={shot.splitting}
              states={shot.states}
              ratio={shot.ratio}
              clipStates={shot.clipStates}
              framing={shot.framing}
              slot={shot.slot}
              asked={shot.asked}
            />
          )}
          {isGenCard(card) && gen && (
            <GenDoc
              card={card}
              active={tabbable || selected}
              states={gen.states}
              ops={ops}
            />
          )}
          {card.kind === "film" && film && (
            <FilmDoc
              card={card}
              editing={editing}
              active={tabbable || selected}
              stats={film.stats}
              next={film.next}
              states={film.states}
              splitting={film.splitting}
              outdated={film.outdated}
              component={film.component}
              poster={film.poster}
              tier={tier}
              ops={ops}
            />
          )}
        </EnterScope>
      )}
      {link !== undefined && canLinkFrom(card) && (
        <LinkHandle tab={only ? 0 : -1} cramped={link} />
      )}
      {handles &&
        corners.map((c) => (
          <span
            key={c}
            className={`canvas-handle canvas-handle-${c}`}
            data-handle={c}
            aria-hidden="true"
          />
        ))}
    </div>
  );
});

function GroupDoc({
  card,
  editing,
  ops,
}: {
  card: CanvasGroupCard;
  editing: boolean;
  ops: CardOps;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(card.title ?? "");
  const cancelledRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) return;
    cancelledRef.current = false;
    setDraft(card.title ?? "");
    const el = inputRef.current;
    if (el) {
      el.focus({ preventScroll: true });
      el.select();
    }
  }, [editing, card.title]);

  const commit = () => {
    if (cancelledRef.current) return;
    ops.commitGroupTitle(card.id, draft);
    ops.endEdit(card.id, "title", false);
  };

  const cancel = () => {
    cancelledRef.current = true;
    setDraft(card.title ?? "");
    ops.endEdit(card.id, "title", true);
  };

  return (
    <div className="canvas-group-titlebar" data-field="title">
      {editing ? (
        <input
          ref={inputRef}
          className="canvas-group-input"
          data-nodrag
          type="text"
          value={draft}
          maxLength={GROUP_TITLE_MAX}
          placeholder={t("canvas.group.titlePlaceholder")}
          aria-label={t("canvas.group.titlePlaceholder")}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              commit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              cancel();
            }
          }}
        />
      ) : (
        <span
          className={"canvas-group-title" + (!card.title ? " is-untitled" : "")}
        >
          {card.title || t("canvas.group.untitled")}
        </span>
      )}
    </div>
  );
}
