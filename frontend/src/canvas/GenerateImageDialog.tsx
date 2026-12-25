// "生成图片": the small window of the canvas where a picture is described, the
// number of images and the 画面比例 are set, and the 参考图 (the image cards that
// were selected) can be taken out. It shows which image model draws and what it is
// likely to cost; its button is the confirmation. The request itself is made by
// the page (CanvasEditor), which writes it on the canvas first.
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Input, InputNumber, Modal, Select } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import { CloseOutlined } from "@ant-design/icons";
import {
  call,
  canvasErrorText,
  type CanvasImageInput,
  type CanvasImagePlan,
} from "../api";
import { AssetImage } from "../ui";
import { formatNumber, t, type MessageKey } from "../i18n";
import { modelTabPath } from "../modelConnections";
import {
  DEFAULT_GENERATION_COUNT,
  MAX_GENERATION_COUNT,
  MAX_GENERATION_PROMPT,
} from "./generate";
import { MAX_REFERENCES } from "./script";

export const GENERATE_RATIOS = ["9:16", "16:9", "1:1", "3:4", "4:3"] as const;

export type GenerateAnswer = {
  prompt: string;
  count: number;
  ratio: string;
  references: string[];
  plan: CanvasImagePlan;
};

/** What the window starts with when a request that did not come is asked again. */
export type GenerateStart = { prompt: string; count: number; ratio: string };

export function GenerateImageDialog({
  open,
  canvasID,
  ratio: canvasRatio,
  selected,
  start,
  onClose,
  onConfirm,
  afterClose,
}: {
  open: boolean;
  canvasID: string;
  /** The canvas's 画面比例 (what the window starts with). */
  ratio: string;
  /** The assets of the image cards selected when the window was opened. */
  selected: string[];
  /** The words, number and 画面比例 of the request that is asked again. */
  start?: GenerateStart;
  onClose: () => void;
  onConfirm: (answer: GenerateAnswer) => void;
  /** The window is gone and has given the keyboard back. */
  afterClose: () => void;
}) {
  return (
    <Modal
      afterClose={afterClose}
      rootClassName="canvas-dialog"
      open={open}
      title={t("canvas.gen.title")}
      onCancel={onClose}
      footer={null}
      width={520}
      destroyOnHidden
    >
      <GenerateForm
        canvasID={canvasID}
        ratio={canvasRatio}
        selected={selected}
        start={start}
        onClose={onClose}
        onConfirm={onConfirm}
      />
    </Modal>
  );
}

function GenerateForm({
  canvasID,
  ratio: canvasRatio,
  selected,
  start,
  onClose,
  onConfirm,
}: {
  canvasID: string;
  ratio: string;
  selected: string[];
  start?: GenerateStart;
  onClose: () => void;
  onConfirm: (answer: GenerateAnswer) => void;
}) {
  const nav = useNavigate();
  const [prompt, setPrompt] = useState(start?.prompt ?? "");
  const [count, setCount] = useState(start?.count ?? DEFAULT_GENERATION_COUNT);
  const [ratio, setRatio] = useState(start?.ratio ?? canvasRatio);
  // The selected cards, minus the ones taken out; only the first few go along.
  const [out, setOut] = useState<string[]>([]);
  const kept = selected.filter((id) => !out.includes(id));
  const refs = kept.slice(0, MAX_REFERENCES);
  const [plan, setPlan] = useState<CanvasImagePlan | null>(null);
  const [problem, setProblem] = useState("");
  const asked = useRef(0);
  // The window takes the keyboard when it has opened; the words come first.
  const promptBox = useRef<TextAreaRef>(null);
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = window.setTimeout(() => {
      // Not when the keyboard is already on one of the fields (someone was quick).
      if (!form.current?.contains(document.activeElement))
        promptBox.current?.focus();
    }, 150);
    return () => window.clearTimeout(id);
  }, []);
  const refKey = refs.join(",");
  useEffect(() => {
    const mine = ++asked.current;
    const input: CanvasImageInput = {
      count: Math.min(MAX_GENERATION_COUNT, Math.max(1, count || 1)),
      ratio,
      references: refs,
    };
    call<CanvasImagePlan>("PlanCanvasImage", canvasID, input)
      .then((p) => {
        if (mine !== asked.current) return;
        setPlan(p);
        setProblem("");
      })
      .catch((e) => {
        if (mine === asked.current) setProblem(canvasErrorText(e));
      });
  }, [canvasID, count, ratio, refKey]);
  const text = prompt.trim();
  const noModel = !!plan && !plan.line.ready;
  const ready = !!plan?.line.ready && !plan.blocked;
  const n = Math.min(MAX_GENERATION_COUNT, Math.max(1, count || 1));
  const est = plan?.estimate;
  return (
    <div className="canvas-gen-form" ref={form}>
      <div>
        <label htmlFor="canvas-gen-prompt">{t("canvas.gen.prompt")}</label>
        <Input.TextArea
          id="canvas-gen-prompt"
          value={prompt}
          ref={promptBox}
          rows={4}
          maxLength={MAX_GENERATION_PROMPT}
          placeholder={t("canvas.gen.promptPlaceholder")}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </div>
      <div className="canvas-gen-row">
        <div>
          <label htmlFor="canvas-gen-count">{t("canvas.gen.count")}</label>
          <InputNumber
            id="canvas-gen-count"
            min={1}
            max={MAX_GENERATION_COUNT}
            precision={0}
            value={count}
            onChange={(v) => setCount(typeof v === "number" ? v : 1)}
          />
        </div>
        <div>
          <label htmlFor="canvas-gen-ratio">{t("canvas.gen.ratio")}</label>
          <Select
            id="canvas-gen-ratio"
            className="canvas-gen-ratio"
            value={ratio}
            options={GENERATE_RATIOS.map((r) => ({
              value: r,
              label: t(`canvas.ratio.${r.replace(":", "x")}` as MessageKey),
            }))}
            onChange={setRatio}
          />
        </div>
      </div>
      <div>
        <div className="canvas-gen-label" id="canvas-gen-refs-label">
          {t("canvas.gen.refs")}
        </div>
        {refs.length ? (
          <ul
            className="canvas-gen-refs"
            aria-labelledby="canvas-gen-refs-label"
          >
            {refs.map((id, i) => (
              <li key={id} className="canvas-gen-ref">
                <AssetImage id={id} />
                <button
                  type="button"
                  className="canvas-gen-ref-x"
                  aria-label={t("canvas.gen.refRemove", { n: i + 1 })}
                  onClick={() => setOut((old) => [...old, id])}
                >
                  <CloseOutlined aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="canvas-settings-note">{t("canvas.gen.refsNone")}</p>
        )}
        {kept.length > MAX_REFERENCES && (
          <p className="canvas-settings-note">
            {t("canvas.gen.refsCut", {
              count: kept.length,
              max: MAX_REFERENCES,
            })}
          </p>
        )}
      </div>
      <div className="canvas-gen-plan" aria-live="polite">
        {problem ? (
          <Alert type="error" showIcon message={problem} />
        ) : noModel ? (
          <Alert type="warning" showIcon message={t("canvas.gen.noLine")} />
        ) : plan?.blocked ? (
          // The licence or the quota of a hosted edition refuses it: said as the request would be.
          <Alert type="error" showIcon message={plan.blocked} />
        ) : plan ? (
          <>
            <p>
              {t("canvas.gen.line", {
                name: plan.line.connectionName,
                model: plan.line.model,
                size: plan.size,
              })}
            </p>
            <p className="canvas-settings-note">
              {est?.cost && est.costPerImage
                ? t("canvas.gen.costKnown", {
                    cost: formatNumber(est.cost, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    }),
                    each: formatNumber(est.costPerImage, {
                      minimumFractionDigits: 3,
                      maximumFractionDigits: 3,
                    }),
                    unit: est.costUnit || "",
                  })
                : t("canvas.gen.costUnknown")}
            </p>
          </>
        ) : null}
      </div>
      <div className="canvas-gen-footer">
        <Button onClick={onClose}>{t("canvas.gen.cancel")}</Button>
        {noModel ? (
          // No image model to draw with: the button goes to where one is added.
          <Button
            type="primary"
            data-gen-model="image"
            // It leaves the canvas for 系统 → 连接.
            data-assist-person
            onClick={() => nav(modelTabPath("image"))}
          >
            {t("canvas.next.model.image")}
          </Button>
        ) : (
          <Button
            type="primary"
            // It starts a paid request: the person's press only.
            data-assist-person
            disabled={!ready || !text}
            title={!text ? t("canvas.gen.promptRequired") : undefined}
            onClick={() =>
              plan &&
              onConfirm({
                prompt: text,
                count: n,
                ratio,
                references: refs,
                plan,
              })
            }
          >
            {t("canvas.gen.ok", { count: n })}
          </Button>
        )}
      </div>
    </div>
  );
}
