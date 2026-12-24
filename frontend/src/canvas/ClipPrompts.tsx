// 开发者模式 (0.9.9): under the clips of a shot, a button per clip that opens the
// prompt sent to the video model (read-only, monospace, with a copy button). It
// draws something only while the switch in the preferences is on; every build has
// the switch.
import { useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { App as AntApp, Button, Modal, Tag } from "antd";
import { CheckOutlined, CopyOutlined } from "@ant-design/icons";
import { useI18n } from "../i18n";
import { readClipPrompt, useDeveloperMode } from "../developerMode";

export type ClipPromptItem = {
  /** A clip id (a finished clip) or a request id (not finished yet). */
  id: string;
  kind: "clip" | "request";
  /** Its number on the card, from 1. */
  n: number;
};

const stop = (e: SyntheticEvent) => e.stopPropagation();

/** A copy button that says "copied" for a moment. */
function CopyButton({ text, label }: { text: string; label: string }) {
  const { t } = useI18n();
  const { message } = AntApp.useApp();
  const [done, setDone] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setDone(false), 2000);
    } catch {
      message.error(t("canvas.dev.copyFailed"));
    }
  };
  return (
    <Button
      size="small"
      icon={
        done ? (
          <CheckOutlined aria-hidden="true" />
        ) : (
          <CopyOutlined aria-hidden="true" />
        )
      }
      aria-label={`${t("canvas.dev.copy")}: ${label}`}
      // It writes the person's clipboard.
      data-assist-person
      disabled={!text}
      onClick={copy}
    >
      {done ? t("canvas.dev.copied") : t("canvas.dev.copy")}
    </Button>
  );
}

function Block({
  label,
  text,
  empty,
}: {
  label: string;
  text: string;
  empty?: ReactNode;
}) {
  return (
    <section className="dev-block">
      <div className="dev-block-head">
        <h4>{label}</h4>
        <CopyButton text={text} label={label} />
      </div>
      <pre className="dev-prompt" tabIndex={0} aria-label={label}>
        {text || empty}
      </pre>
    </section>
  );
}

function PromptDialog({
  item,
  open,
  onClose,
  onClosed,
}: {
  item: ClipPromptItem;
  open: boolean;
  onClose: () => void;
  /** The dialog is gone: the keyboard goes back to the button that opened it. */
  onClosed: () => void;
}) {
  const { t } = useI18n();
  const query = useQuery({
    queryKey: ["clipPrompt", item.id],
    queryFn: () => readClipPrompt(item.id),
    enabled: open,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const d = query.data;
  return (
    <div
      onPointerDown={stop}
      onMouseDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onKeyDown={stop}
      onContextMenu={stop}
    >
      <Modal
        rootClassName="canvas-dialog"
        title={t("canvas.dev.title")}
        open={open}
        onCancel={onClose}
        afterClose={onClosed}
        footer={null}
        width={720}
        destroyOnHidden
      >
        <div className="dev-detail" data-dev-detail>
          {query.isLoading && <p role="status">{t("canvas.dev.loading")}</p>}
          {query.error && (
            <p role="alert">
              {t("canvas.dev.failed", {
                reason:
                  query.error instanceof Error
                    ? query.error.message
                    : String(query.error),
              })}
            </p>
          )}
          {d && (
            <>
              {d.legacy && (
                <p className="dev-legacy">
                  <Tag>{t("canvas.dev.legacy")}</Tag>{" "}
                  {t("canvas.dev.legacyHint")}
                </p>
              )}
              <Block
                label={t("canvas.dev.prompt")}
                text={d.prompt}
                empty={
                  <span className="dev-empty">{t("canvas.dev.notReady")}</span>
                }
              />
              <Block label="negative_prompt" text={d.negativePrompt} />
              {!d.legacy && d.prompt && (
                <dl className="dev-facts">
                  <dt>{t("canvas.dev.writer")}</dt>
                  <dd>
                    {[d.connection, d.model].filter(Boolean).join(" / ") || "-"}
                  </dd>
                  <dt>{t("canvas.dev.source")}</dt>
                  <dd>
                    {d.reused ? t("canvas.dev.reused") : t("canvas.dev.fresh")}
                  </dd>
                  <dt>{t("canvas.dev.version")}</dt>
                  <dd>{d.version || "-"}</dd>
                </dl>
              )}
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}

function ClipPromptButton({
  item,
  tab,
}: {
  item: ClipPromptItem;
  tab: number;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="doc-dev-open"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={t("canvas.dev.title")}
        tabIndex={tab}
        onClick={() => setOpen(true)}
      >
        {t(
          item.kind === "clip"
            ? "canvas.dev.shortClip"
            : "canvas.dev.shortRequest",
          { n: item.n },
        )}
      </button>
      <PromptDialog
        item={item}
        open={open}
        onClose={() => setOpen(false)}
        onClosed={() => trigger.current?.focus({ preventScroll: true })}
      />
    </>
  );
}

/** The prompt buttons of a shot's clips; nothing unless the developer mode is on. */
export function ClipPrompts({
  items,
  tab,
}: {
  items: ClipPromptItem[];
  tab: number;
}) {
  const { t } = useI18n();
  const dev = useDeveloperMode();
  if (!dev.active || items.length === 0) return null;
  return (
    <div
      className="doc-clip-dev"
      role="group"
      aria-label={t("canvas.dev.title")}
      data-dev-prompts
    >
      {items.map((item) => (
        <ClipPromptButton key={item.id} item={item} tab={tab} />
      ))}
    </div>
  );
}
