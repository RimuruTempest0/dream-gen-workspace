// One card on the canvas: an image (0.9.0), a 文字稿 or a 镜头 (0.9.1). Memoised:
// while the viewport moves, a card is rendered again only when its own props
// change (its place, selection or the size of image it needs). Dragging and
// resizing write the card's style straight to the element (see CanvasEditor) and
// commit once at the end.
import { memo, type CSSProperties } from "react";
import { useI18n } from "../i18n";
import type { CanvasCard, ClipState, ShotImageState } from "../api";
import type { Corner, Tier } from "./geometry";
import { CanvasImage } from "./CanvasImage";
import { SCRIPT_SIZE, SHOT_SIZE } from "./script";
import {
  ScriptDoc,
  ShotDoc,
  type CardOps,
  type Field,
  type ScriptProps,
} from "./TextCards";

const corners: Corner[] = ["nw", "ne", "sw", "se"];

/** What a 文字稿 card needs to know besides itself. */
export type ScriptInfo = Pick<
  ScriptProps,
  "split" | "shotCount" | "stale" | "canDraw" | "canClip"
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
  /** The script has a shot after this one. */
  hasNext: boolean;
  /** A last frame of this shot is being cut out. */
  framing: boolean;
};

export type CardViewProps = {
  card: CanvasCard;
  /** 1-based number in the canvas, for the accessible name. */
  n: number;
  selected: boolean;
  /** Show the corner handles: this is the only selected card. */
  handles: boolean;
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
};

/** The width a text card is laid out at; the page scales it to the card's. */
export const designWidth = (kind: CanvasCard["kind"]) =>
  kind === "script" ? SCRIPT_SIZE.w : SHOT_SIZE.w;

export const CanvasCardView = memo(function CanvasCardView({
  card,
  n,
  selected,
  handles,
  tabbable,
  tier,
  register,
  ops,
  editing,
  script,
  shot,
}: CardViewProps) {
  // Read for the language: a switch renders the card again in the new one.
  const { t } = useI18n();
  const name =
    card.kind === "script"
      ? t("canvas.card.labelScript", { n: script?.no ?? n })
      : card.kind === "shot"
        ? t("canvas.card.labelShot", {
            script: shot?.scriptNo ?? 0,
            n: card.order,
          })
        : t("canvas.card.label", { n });
  const label = name + (selected ? `, ${t("canvas.card.selected")}` : "");
  const text = card.kind !== "image";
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
        (text ? ` is-doc is-${card.kind}` : "") +
        (selected ? " is-selected" : "")
      }
      data-card={card.id}
      data-base={text ? base : undefined}
      role="group"
      aria-label={label}
      tabIndex={tabbable ? 0 : -1}
      style={style}
    >
      {card.kind === "image" && (
        <CanvasImage assetID={card.assetID} tier={tier} />
      )}
      {card.kind === "script" && script && (
        <ScriptDoc
          card={card}
          editing={editing}
          active={tabbable || selected}
          ops={ops}
          split={script.split}
          shotCount={script.shotCount}
          stale={script.stale}
          canDraw={script.canDraw}
          canClip={script.canClip}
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
          hasNext={shot.hasNext}
          framing={shot.framing}
        />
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
