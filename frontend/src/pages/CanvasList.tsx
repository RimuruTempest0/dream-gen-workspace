// The canvas list (0.9.0): one card per canvas with its first image as the
// cover. Making, renaming and deleting happen here; the editor is /canvas/:id.
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, Form, Input, Modal } from "antd";
import {
  BlockOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { call, type Canvas, type CanvasSummary } from "../api";
import {
  AssetImage,
  DataState,
  Header,
  time,
  useActions,
  useData,
} from "../ui";
import { t } from "../i18n";

type NameDialog =
  | { mode: "create" }
  | { mode: "rename"; canvas: CanvasSummary };

export function CanvasList() {
  const q = useData<CanvasSummary[]>(["canvases"], "ListCanvases");
  const actions = useActions();
  const nav = useNavigate();
  const [dialog, setDialog] = useState<NameDialog | null>(null);
  const [form] = Form.useForm<{ name: string }>();
  const items = q.data ?? [];

  function openDialog(next: NameDialog) {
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
    const done = await actions.run(async () => {
      if (d.mode === "create")
        return (await call<Canvas>("CreateCanvas", name.trim())).id;
      await call("RenameCanvas", d.canvas.id, name.trim());
      return "";
    });
    if (done === undefined) return;
    setDialog(null);
    if (done) nav(`/canvas/${done}`);
  }
  function remove(c: CanvasSummary) {
    actions.confirm(
      t("canvas.deleteTitle", { name: c.name }),
      t("canvas.deleteBody"),
      () => call("DeleteCanvas", c.id),
      true,
      t("canvas.deleteOk"),
    );
  }

  return (
    <>
      <Header
        title={t("shell.nav.canvas")}
        sub={t("canvas.sub")}
        action={
          <Button
            type="primary"
            icon={<PlusOutlined aria-hidden="true" />}
            onClick={() => openDialog({ mode: "create" })}
          >
            {t("canvas.new")}
          </Button>
        }
      />
      <DataState query={q}>
        {items.length === 0 ? (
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
            {items.map((c) => (
              <li className="canvas-tile" key={c.id}>
                <Link to={`/canvas/${c.id}`} className="canvas-tile-link">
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
      </DataState>
      <Modal
        open={!!dialog}
        title={t(
          dialog?.mode === "rename"
            ? "canvas.renameTitle"
            : "canvas.createTitle",
        )}
        okText={t(
          dialog?.mode === "rename" ? "canvas.renameOk" : "canvas.createOk",
        )}
        cancelText={t("ui.confirm.cancel")}
        confirmLoading={actions.busy}
        onOk={submit}
        onCancel={() => setDialog(null)}
        afterClose={() => form.resetFields()}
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
            extra={dialog?.mode === "create" ? t("canvas.nameHint") : undefined}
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
