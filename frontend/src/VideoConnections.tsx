// 视频服务 (0.9.2): the third kind of connection, next to the image services and
// the AI models. The test only reads the model list (free) and shows the video
// lines; the line can also be typed in when the list cannot be read.
import { useEffect, useRef, useState } from "react";
import {
  Alert,
  AutoComplete,
  Button,
  Form as UIForm,
  Input,
  InputNumber,
  Modal,
  Select as UISelect,
  Space,
  Tag,
} from "antd";
import { ApiOutlined, DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { call, errorText, type Connection, type TestResult } from "./api";
import {
  DataState,
  SecretInput,
  hostedLineName,
  useActions,
  useData,
} from "./ui";
import { useLicense } from "./License";
import { t } from "./i18n";
import { resolutionsFor } from "./canvas/script";
import { resolveVideoTabMode } from "./modelConnections";

export function VideoConnections({ embedded = false }: { embedded?: boolean }) {
  const q = useData<Connection[]>(["connections"], "ListConnections");
  const license = useLicense();
  const customer = !!license.data && license.data.mode !== "developer";
  const actions = useActions();
  const [editing, setEditing] = useState<Connection | null | undefined>();
  const [form] = UIForm.useForm();
  const model = UIForm.useWatch("model", form) as string | undefined;
  const resolution = UIForm.useWatch("resolution", form) as string | undefined;
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState("");
  const [testing, setTesting] = useState(false);
  const testID = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (testID.current)
        call("CancelConnectionTest", testID.current).catch(() => {});
    },
    [],
  );
  function open(c: Connection | null) {
    setEditing(c);
    setError("");
    setResult(null);
    form.resetFields();
    form.setFieldsValue(
      c
        ? { ...c, key: "", perSecond: c.perSecond || undefined }
        : {
            name: "",
            baseURL: "",
            key: "",
            model: "h3-enhanced-fast",
            resolution: "768p",
            perSecond: undefined,
          },
    );
  }
  function cancelTest() {
    const id = testID.current;
    testID.current = null;
    setTesting(false);
    if (id) call("CancelConnectionTest", id).catch(() => {});
  }
  async function getModels() {
    if (testID.current) return;
    const id = crypto.randomUUID();
    testID.current = id;
    setTesting(true);
    setResult(null);
    setError("");
    try {
      await form.validateFields(["baseURL", "key"]);
      const out = await call<TestResult>("TestConnection", {
        ...form.getFieldsValue(),
        id: editing?.id || "",
        kind: "video",
        testRequestID: id,
      });
      if (testID.current === id) setResult(out);
    } catch (e) {
      if (
        testID.current === id &&
        !(e && typeof e === "object" && "errorFields" in e)
      )
        setError(errorText(e));
    } finally {
      if (testID.current === id) {
        setTesting(false);
        testID.current = null;
      }
    }
  }
  async function save() {
    try {
      const values = await form.validateFields();
      const out = await actions.run(
        () =>
          call<Connection>("SaveConnection", {
            ...values,
            perSecond: values.perSecond || 0,
            id: editing?.id || "",
            kind: "video",
            clearKey: false,
          }),
        t("settings.video.saved"),
      );
      if (out) {
        setEditing(undefined);
        form.resetFields();
      }
    } catch {
      form.scrollToField("baseURL", { focus: true });
    }
  }
  function close() {
    if (testing || actions.busy) return;
    const done = async () => {
      setEditing(undefined);
      form.resetFields();
    };
    if (form.isFieldsTouched())
      actions.confirm(
        t("settings.discard.title"),
        t("settings.discard.body"),
        done,
      );
    else void done();
  }
  const videos = q.data?.filter((c) => c.kind === "video") || [];
  const mode = resolveVideoTabMode(customer, videos.length > 0);
  const Container = embedded ? "div" : "section";
  return (
    <Container
      className={embedded ? "model-tab-pane" : "panel"}
      aria-labelledby="video-services-title"
    >
      <div className="panel-heading">
        <h2 id="video-services-title">
          <ApiOutlined aria-hidden="true" /> {t("settings.video.title")}
        </h2>
        {mode === "editable" && (
          <Button
            icon={<PlusOutlined aria-hidden="true" />}
            onClick={() => open(null)}
          >
            {t("settings.video.add")}
          </Button>
        )}
      </div>
      <p className="hint">{t("settings.video.hint")}</p>
      {mode === "unavailable" && !q.isPending && !q.error ? (
        <Alert
          type="info"
          showIcon
          message={t("settings.video.unavailableTitle")}
          description={t("settings.video.unavailableBody")}
        />
      ) : (
        <DataState
          query={q}
          empty={!videos.length}
          emptyText={t("settings.video.empty")}
        >
          <div className="connection-list">
            {videos.map((c) => (
              <div className="connection-row" key={c.id}>
                <div className="connection-icon">
                  <ApiOutlined aria-hidden="true" />
                </div>
                <div className="connection-info">
                  <strong>
                    {hostedLineName(c)}{" "}
                    <Tag color={c.hasKey ? "success" : "warning"}>
                      {c.hasKey
                        ? t("settings.key.saved")
                        : t("settings.key.needed")}
                    </Tag>
                  </strong>
                  {c.managed ? (
                    <p className="hint">{t("settings.managed.by")}</p>
                  ) : (
                    <p className="mono">{c.baseURL}</p>
                  )}
                  <small>
                    {t("settings.video.line", {
                      model: c.model,
                      resolution: c.resolution || "768p",
                    })}
                    {!c.managed && (
                      <>
                        {" · "}
                        {c.perSecond
                          ? t("settings.video.price", { price: c.perSecond })
                          : t("settings.video.priceBuiltin")}
                      </>
                    )}
                  </small>
                </div>
                {c.managed ? (
                  <Tag>{t("settings.managed.tag")}</Tag>
                ) : (
                  <Space wrap>
                    <Button onClick={() => open(c)}>
                      {t("settings.editTest")}
                    </Button>
                    {c.hasKey && (
                      <Button
                        onClick={() =>
                          actions.confirm(
                            t("settings.clearKey.title"),
                            t("settings.clearKey.body"),
                            () =>
                              call("SaveConnection", {
                                ...c,
                                key: "",
                                clearKey: true,
                              }),
                          )
                        }
                      >
                        {t("settings.clearKey")}
                      </Button>
                    )}
                    <Button
                      danger
                      aria-label={t("settings.delete.aria", {
                        name: hostedLineName(c),
                      })}
                      icon={<DeleteOutlined aria-hidden="true" />}
                      onClick={() =>
                        actions.confirm(
                          t("settings.delete.title", {
                            name: hostedLineName(c),
                          }),
                          t("settings.delete.body"),
                          () => call("DeleteConnection", c.id),
                          true,
                        )
                      }
                    />
                  </Space>
                )}
              </div>
            ))}
          </div>
        </DataState>
      )}
      <Modal
        title={
          editing ? t("settings.video.editTitle") : t("settings.video.add")
        }
        open={editing !== undefined}
        onCancel={close}
        onOk={save}
        okText={t("settings.video.saveOk")}
        cancelText={t("settings.video.cancel")}
        confirmLoading={actions.busy}
        okButtonProps={{ disabled: testing }}
        maskClosable={!testing}
        width={640}
        destroyOnHidden
      >
        <UIForm form={form} layout="vertical" noValidate disabled={testing}>
          <UIForm.Item
            name="name"
            label={t("settings.video.name")}
            rules={[
              { required: true, message: t("settings.video.name.required") },
            ]}
          >
            <Input maxLength={100} />
          </UIForm.Item>
          <UIForm.Item
            name="baseURL"
            label="Base URL"
            extra={t("settings.video.baseURL.hint")}
            rules={[
              { required: true, message: t("settings.video.baseURL.required") },
              {
                validator: (_, v) => {
                  try {
                    const u = new URL(v);
                    if (
                      !["http:", "https:"].includes(u.protocol) ||
                      u.username ||
                      u.password ||
                      u.search ||
                      u.hash
                    )
                      throw new Error();
                    return Promise.resolve();
                  } catch {
                    return Promise.reject(
                      new Error(t("settings.video.baseURL.invalid")),
                    );
                  }
                },
              },
            ]}
          >
            <Input placeholder="https://example.com/v1" autoComplete="off" />
          </UIForm.Item>
          <UIForm.Item
            name="key"
            label="API Key"
            extra={
              editing?.hasKey
                ? t("settings.video.key.keep")
                : t("settings.video.key.hint")
            }
            rules={
              editing?.hasKey
                ? []
                : [
                    {
                      required: true,
                      message: t("settings.video.key.required"),
                    },
                  ]
            }
          >
            <SecretInput autoComplete="off" />
          </UIForm.Item>
          <UIForm.Item
            name="model"
            label={t("settings.video.model")}
            extra={t("settings.video.model.hint")}
          >
            <AutoComplete
              options={(result?.ids ?? []).map((id) => ({ value: id }))}
              placeholder="h3-enhanced-fast"
            />
          </UIForm.Item>
          <UIForm.Item name="resolution" label={t("settings.video.resolution")}>
            <UISelect
              options={resolutionsFor(model || "", resolution).map((r) => ({
                value: r,
                label: r,
              }))}
            />
          </UIForm.Item>
          <UIForm.Item
            name="perSecond"
            label={t("settings.video.perSecond")}
            extra={t("settings.video.perSecond.hint")}
          >
            <InputNumber
              min={0}
              max={100}
              step={0.001}
              className="full-width"
            />
          </UIForm.Item>
          <Space wrap>
            <Button loading={testing} onClick={getModels}>
              {t("settings.video.getModels")}
            </Button>
            {testing && (
              <Button disabled={false} onClick={cancelTest}>
                {t("settings.video.cancelQuery")}
              </Button>
            )}
            <span className="muted">{t("settings.video.queryOnly")}</span>
          </Space>
          {error && <Alert type="error" showIcon message={error} />}
          {result && (
            <div className="test-result">
              <Alert
                type={result.ids.length ? "success" : "warning"}
                showIcon
                message={result.auth}
                description={result.models}
              />
              {!!result.ids.length && (
                <UISelect
                  className="full-width"
                  showSearch
                  aria-label={t("settings.video.lines")}
                  options={result.ids.map((id) => ({ value: id, label: id }))}
                  onChange={(id) => form.setFieldValue("model", id)}
                />
              )}
            </div>
          )}
        </UIForm>
      </Modal>
    </Container>
  );
}
