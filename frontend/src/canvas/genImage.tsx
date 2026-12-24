// 出图卡片 (0.9.18): what only this kind knows. The program plans and sends from
// the saved canvas (internal/core/canvas_gencard_image.go); the pictures go
// through the ordinary image queue, whose states say how a request stands.
import { Select } from "antd";
import { call, type CanvasImagePlan, type ShotImageState } from "../api";
import { formatNumber, t, useI18n } from "../i18n";
import { CanvasImage } from "./CanvasImage";
import { GEN_MAX_COUNT, countOf, genSlots } from "./gen";
import {
  useFitResult,
  type GenDriver,
  type GenModule,
  type GenOptionsProps,
  type GenPlan,
  type GenRequestState,
} from "./genDriver";
import { RatioSelect } from "./GenOptions";

/** PlanCardImage: as a 生成图片 plan, with what goes along. */
type CardImagePlan = Omit<CanvasImagePlan, "references"> & {
  references: { cardID: string; assetID: string }[];
  texts: string[];
};

/** A CanvasImageStates answer, with what an 出图卡片 tells apart. */
type CardImageState = ShotImageState & {
  unknown?: number;
  undownloaded?: number;
};

const money = (n: number, digits: number) =>
  formatNumber(n, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });

/**
 * The plan in the page's words: what would be sent, the image model, the cost
 * (measured from this computer's own records, or unknown), what goes along. The
 * confirmation adds the pictures themselves and that it is a paid request.
 */
function planOf(p: CardImagePlan): GenPlan {
  if (p.blocked)
    return {
      ok: false,
      blocked: p.blocked,
      summary: [],
      cost: "",
      token: "",
    };
  const e = p.estimate;
  const known = !!e.cost && !!e.costPerImage;
  const cost = known ? money(e.cost!, 2) : "";
  const unit = e.costUnit ?? "";
  return {
    ok: true,
    blocked: "",
    cost: known
      ? t("genImage.cost", { cost, unit }).trim()
      : t("genImage.costUnknown"),
    summary: [
      t("genImage.what", { count: p.images, size: p.size }),
      t("genImage.model", {
        name: p.line.connectionName,
        model: p.line.model,
      }),
      known
        ? t("genImage.costLine", {
            cost,
            unit,
            each: money(e.costPerImage!, 3),
          })
        : t("genImage.costUnknownLine"),
      ...(p.texts.length
        ? [t("genImage.texts", { count: p.texts.length })]
        : []),
      ...(p.references.length
        ? [t("genImage.refs", { count: p.references.length })]
        : []),
    ],
    token: "",
  };
}

/**
 * How a request stands on the card. A result that is unknown is never called
 * failed; images that were made and not saved are fetched again, not made again.
 */
function stateOf(s: CardImageState): GenRequestState {
  const base = {
    requestID: s.requestID,
    startedAt: s.startedAt,
    results: s.assetIDs,
  };
  if (s.state === "unsent") return { ...base, state: "unsent" };
  if (s.state === "waiting")
    return s.paused
      ? { ...base, state: "paused", error: s.paused }
      : { ...base, state: "waiting" };
  // Short words of the card's own: the task's long ones are in 生成记录, and on
  // the card they would push the note about the charge out of sight.
  if (s.unknown)
    return {
      ...base,
      state: "unknown",
      error: t("genImage.unknownWhy", { count: s.unknown }),
      mayBeCharged: true,
    };
  if (s.undownloaded)
    return {
      ...base,
      state: "failed",
      error: s.error,
      recover: {
        label: t("genImage.recover"),
        note: t("genImage.recoverNote"),
      },
    };
  return s.state === "done"
    ? { ...base, state: "done", missed: s.failed }
    : { ...base, state: "failed", error: s.error };
}

/** The card's picture: the card takes its height from the picture's shape. */
function Body({ result }: { result: string }) {
  const fit = useFitResult(result);
  return <CanvasImage assetID={result} tier="preview" onSize={fit} />;
}

function Options({ card, canvasRatio, set }: GenOptionsProps) {
  const { t } = useI18n();
  if (card.kind !== "imagegen") return null;
  return (
    <>
      <RatioSelect
        value={card.ratio ?? ""}
        canvasRatio={canvasRatio}
        onChange={(ratio) => set({ ratio })}
      />
      <Select
        size="small"
        className="canvas-composer-count"
        aria-label={t("canvas.make.count")}
        popupMatchSelectWidth={false}
        value={countOf(card)}
        onChange={(count) => set({ count })}
        options={Array.from({ length: GEN_MAX_COUNT }, (_, i) => ({
          value: i + 1,
          label: t("canvas.make.countOption", { n: i + 1 }),
        }))}
      />
    </>
  );
}

const driver: GenDriver = {
  ...genSlots("imagegen"),
  plan: async (canvasID, card) =>
    planOf(await call<CardImagePlan>("PlanCardImage", canvasID, card.id)),
  start: (canvasID, card, requestID) =>
    call("GenerateCardImage", canvasID, card.id, requestID),
  states: async (ids) =>
    (await call<CardImageState[]>("CanvasImageStates", ids)).map(stateOf),
  release: (canvasID, card, requestID) =>
    call("ReleaseCardImage", canvasID, card.id, requestID),
  recover: (canvasID, card, requestID) =>
    call("RecoverCardImage", canvasID, card.id, requestID),
  Body,
};

export const imageGen: GenModule = { driver, Options };
