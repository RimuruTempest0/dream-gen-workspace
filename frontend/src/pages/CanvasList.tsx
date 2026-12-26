// The canvas list (0.9.0): one card per canvas with its first image as the
// cover. Making, renaming and deleting happen here; the editor is /canvas/:id.
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, Form, Input, Modal } from "antd";
import {
  BlockOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { call, type Canvas, type CanvasSummary } from "../api";
import { useQuery } from "@tanstack/react-query";
import { AssetImage, DataState, Header, time, useActions } from "../ui";
import { t } from "../i18n";
import { motion } from "../tokens";

type NameDialog =
  | { mode: "create" }
  | { mode: "rename"; canvas: CanvasSummary };

/** A list read slower than this: show the list as it was last known. */
const LIST_WAIT_MS = 250;
/** The canvas the editor was last on: the list comes back to its tile. */
let lastCanvas = "";
export function noteCanvasOpened(id: string) {
  lastCanvas = id;
}

export function CanvasList() {
  // Kept for the whole run, not the default five minutes: the editor does not
  // observe it, and after a long stay the way back would start from nothing
  // (a spinner, then the list).
  const q = useQuery<CanvasSummary[]>({
    queryKey: ["canvases"],
    queryFn: () => call<CanvasSummary[]>("ListCanvases"),
    gcTime: Infinity,
  });
  const actions = useActions();
  const nav = useNavigate();
  const [dialog, setDialog] = useState<NameDialog | null>(null);
  const [form] = Form.useForm<{ name: string }>();
  const items = q.data ?? [];

  // ---- coming back ----
  // What is in the cache is from before the last save: shown at once it would
  // move under the pointer when the new order comes. So it is shown once.
  const [late, setLate] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setLate(true), LIST_WAIT_MS);
    return () => window.clearTimeout(id);
  }, []);
  const shown = q.isFetchedAfterMount || late;
  // The canvas just left has the focus and is in view.
  const listEl = useRef<HTMLDivElement>(null);
  const returning = shown && !!q.data;
  useEffect(() => {
    if (!returning || !lastCanvas) return;
    // A frame later: the page's own scroll to the top has run by then.
    const frame = requestAnimationFrame(() => {
      const tile = listEl.current?.querySelector<HTMLElement>(
        `[data-canvas-tile="${CSS.escape(lastCanvas)}"]`,
      );
      lastCanvas = "";
      tile?.focus({ preventScroll: true });
      tile?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [returning]);

  // ---- a deleted canvas ----
  // It keeps its place until the question has closed, then fades out: the list
  // is read again before that, behind the question.
  const [gone, setGone] = useState<{
    canvas: CanvasSummary;
    at: number;
    leaving: boolean;
  } | null>(null);
  const rows =
    gone && !items.some((c) => c.id === gone.canvas.id)
      ? [...items.slice(0, gone.at), gone.canvas, ...items.slice(gone.at)]
      : items;
  useEffect(() => {
    if (!gone?.leaving) return;
    const id = window.setTimeout(
      () => setGone(null),
      parseFloat(motion.instant),
    );
    return () => window.clearTimeout(id);
  }, [gone?.leaving]);

  // ---- the name window ----
  // What it says stays while it closes (the dialog is null by then).
  const mode = useRef<NameDialog["mode"]>("create");
  if (dialog) mode.current = dialog.mode;
  // The canvas just made: opened once the window has closed.
  const made = useRef<Canvas | null>(null);

  function openDialog(next: NameDialog) {
    made.current = null;
    form.setFieldsValue({
      name: next.mode === "rename" ? next.canvas.name : t("canvas.nameDefault"),
    });
    setDialog(next);
  }
  async function submit() {
    const d = dialog;
    if (!d) return;
    let name: string;
    try {
      ({ name } = await form.validateFields());
    } catch {
      return; // the form shows what is missing
    }
    if (d.mode === "create") {
      await actions.run(async () => {
        made.current = await call<Canvas>("CreateCanvas", name.trim());
        // Closed now, not after the reads that follow an action: those go on
        // behind it, and the page changes as the window closes.
        setDialog(null);
      });
      return;
    }
    const done = await actions.run(async () => {
      await call("RenameCanvas", d.canvas.id, name.trim());
      return true;
    });
    if (done) setDialog(null);
  }
  // The tile that is about to leave may hold the keyboard (the question gave it
  // back to 删除): the next canvas takes it, else the one before, else 新建画布.
  const newButton = useRef<HTMLButtonElement>(null);
  function handOn(id: string) {
    const tile = listEl.current?.querySelector<HTMLElement>(
      `[data-canvas-tile="${CSS.escape(id)}"]`,
    )?.parentElement;
    const at = document.activeElement;
    if (!tile || (at && at !== document.body && !tile.contains(at))) return;
    const beside = tile.nextElementSibling ?? tile.previousElementSibling;
    const to =
      beside?.querySelector<HTMLElement>("[data-canvas-tile]") ??
      newButton.current;
    to?.focus({ preventScroll: true });
  }
  function remove(c: CanvasSummary) {
    const at = items.findIndex((x) => x.id === c.id);
    // (The question also closes on 取消: then 删除 keeps the keyboard.)
    let deleted = false;
    actions.confirm(
      t("canvas.deleteTitle", { name: c.name }),
      t("canvas.deleteBody"),
      async () => {
        await call("DeleteCanvas", c.id);
        deleted = true;
        setGone({ canvas: c, at, leaving: false });
      },
      true,
      t("canvas.deleteOk"),
      undefined,
      undefined,
      () => {
        if (!deleted) return;
        handOn(c.id);
        setGone((g) => g && { ...g, leaving: true });
      },
    );
  }

  return (
    <>
      <Header
        title={t("shell.nav.canvas")}
        sub={t("canvas.sub")}
        action={
          <Button
            ref={newButton}
            type="primary"
            icon={<PlusOutlined aria-hidden="true" />}
            onClick={() => openDialog({ mode: "create" })}
          >
            {t("canvas.new")}
          </Button>
        }
      />
      <DataState query={q}>
        <div
          ref={listEl}
          className={shown ? "canvas-list is-in" : "canvas-list"}
        >
          {rows.length === 0 ? (
            <div className="canvas-empty">
              <h2>{t("canvas.empty.title")}</h2>
              <p>{t("canvas.empty.body")}</p>
              <Button
                type="primary"
                icon={<PlusOutlined aria-hidden="true" />}
                onClick={() => openDialog({ mode: "create" })}
              >
                {t("canvas.new")}
              </Button>
            </div>
          ) : (
            <ul className="canvas-grid">
              {rows.map((c) => (
                <li
                  className={
                    gone?.leaving && gone.canvas.id === c.id
                      ? "canvas-tile is-leaving"
                      : "canvas-tile"
                  }
                  key={c.id}
                >
                  <Link
                    to={`/canvas/${c.id}`}
                    className="canvas-tile-link"
                    data-canvas-tile={c.id}
                  >
                    <div className="canvas-cover">
                      {c.coverAssetID ? (
                        <AssetImage id={c.coverAssetID} />
                      ) : (
                        <BlockOutlined aria-hidden="true" />
                      )}
                    </div>
                    <strong className="canvas-tile-name" title={c.name}>
                      {c.name}
                    </strong>
                    <small>
                      {c.cardCount
                        ? t(
                            c.cardCount === 1
                              ? "canvas.count.one"
                              : "canvas.count",
                            {
                              count: c.cardCount,
                            },
                          )
                        : t("canvas.cardsNone")}
                      {" · "}
                      {t("canvas.updated", { time: time(c.updatedAt) })}
                    </small>
                  </Link>
                  <div className="canvas-tile-actions">
                    <Button
                      size="small"
                      icon={<EditOutlined aria-hidden="true" />}
                      aria-label={t("canvas.renameAria", { name: c.name })}
                      title={t("canvas.rename")}
                      onClick={() => openDialog({ mode: "rename", canvas: c })}
                    />
                    <Button
                      size="small"
                      danger
                      icon={<DeleteOutlined aria-hidden="true" />}
                      aria-label={t("canvas.deleteAria", { name: c.name })}
                      title={t("canvas.delete")}
                      onClick={() => remove(c)}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DataState>
      <Modal
        open={!!dialog}
        title={t(
          mode.current === "rename"
            ? "canvas.renameTitle"
            : "canvas.createTitle",
        )}
        okText={t(
          mode.current === "rename" ? "canvas.renameOk" : "canvas.createOk",
        )}
        cancelText={t("ui.confirm.cancel")}
        confirmLoading={actions.busy && !!dialog}
        onOk={submit}
        onCancel={() => setDialog(null)}
        afterClose={() => {
          form.resetFields();
          const next = made.current;
          made.current = null;
          if (next) nav(`/canvas/${next.id}`, { state: { name: next.name } });
        }}
        destroyOnHidden
        forceRender
      >
        <Form
          form={form}
          layout="vertical"
          validateTrigger="onSubmit"
          onFinish={submit}
          noValidate
        >
          <Form.Item
            name="name"
            label={t("canvas.nameLabel")}
            rules={[
              {
                required: true,
                whitespace: true,
                message: t("canvas.nameRequired"),
              },
            ]}
            extra={mode.current === "create" ? t("canvas.nameHint") : undefined}
          >
            <Input
              maxLength={80}
              placeholder={t("canvas.namePlaceholder")}
              autoFocus
              onFocus={(e) => e.target.select()}
            />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
