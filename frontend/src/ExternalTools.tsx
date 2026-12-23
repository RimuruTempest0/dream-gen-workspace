// 外部工具连接 (0.9.17): the panel on the settings page where the user turns the
// local MCP server on and decides what an external tool may do, and the
// “外部工具” tag of what it asked for. Only the user's own build has the panel.
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
  Space,
  Switch,
  Tag,
} from "antd";
import {
  CopyOutlined,
  DeleteOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  FolderAddOutlined,
  LinkOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import { call } from "./api";
import { ExternalConfirmSwitch } from "./ExternalConfirm";
import { DataState, useActions } from "./ui";
import { t } from "./i18n";
import {
  connectCommand,
  DAILY_RANGE,
  inRange,
  mcpAddress,
  PER_REQUEST_RANGE,
  PORT_RANGE,
  REMOVE_COMMAND,
  stateView,
  type MCPSettings,
  type Range,
} from "./externalToolsHelpers";

export function ExternalTag() {
  return <Tag className="origin-tag">{t("externalTools.tag")}</Tag>;
}

// Asked again every few seconds: the state (a port freed) and the images used
// today change without the user doing anything here.
function useMCPSettings() {
  return useQuery<MCPSettings>({
    queryKey: ["mcp-settings"],
    queryFn: () => call<MCPSettings>("MCPSettings"),
    refetchInterval: (q) => (q.state.data?.available ? 3000 : false),
  });
}

export function ExternalTools() {
  const q = useMCPSettings();
  // Nothing until it is known that this build has the feature.
  if (q.isPending || (q.data && !q.data.available)) return null;
  return (
    <section
      className="panel external-tools-panel"
      aria-labelledby="external-tools-title"
    >
      {q.data ? (
        <Panel settings={q.data} />
      ) : (
        <>
          <div className="panel-heading">
            <Title />
          </div>
          <DataState query={q}>{null}</DataState>
        </>
      )}
    </section>
  );
}

function Title() {
  return (
    <h2 id="external-tools-title">
      <LinkOutlined aria-hidden="true" /> {t("externalTools.title")}
    </h2>
  );
}

// A number the user is typing: undefined shows what is saved, so the refresh
// every few seconds never overwrites it.
type Draft = number | null | undefined;

function NumberField({
  id,
  label,
  range,
  value,
  onChange,
}: {
  id: string;
  label: string;
  range: Range;
  value: number | null;
  onChange: (v: number | null) => void;
}) {
  const bad = !inRange(value, range);
  return (
    <Form.Item
      label={label}
      htmlFor={id}
      validateStatus={bad ? "error" : undefined}
      help={
        bad ? (
          <span id={`${id}-error`} role="alert">
            {t("externalTools.range", {
              min: String(range.min),
              max: String(range.max),
            })}
          </span>
        ) : undefined
      }
    >
      <InputNumber
        id={id}
        value={value}
        onChange={onChange}
        aria-invalid={bad}
        aria-describedby={bad ? `${id}-error` : undefined}
      />
    </Form.Item>
  );
}

function Panel({ settings }: { settings: MCPSettings }) {
  const actions = useActions();
  const [port, setPort] = useState<Draft>(undefined);
  const [perRequest, setPerRequest] = useState<Draft>(undefined);
  const [daily, setDaily] = useState<Draft>(undefined);
  // The token in plain text only while the user has it shown.
  const [token, setToken] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const portValue = port === undefined ? settings.port : port;
  const perRequestValue =
    perRequest === undefined ? settings.maxImagesPerRequest : perRequest;
  const dailyValue = daily === undefined ? settings.dailyLimit : daily;
  const state = stateView(settings.state);

  const setEnabled = (on: boolean) =>
    actions.run(() => call("SetMCPEnabled", on));

  async function savePort() {
    if (!inRange(portValue, PORT_RANGE)) return;
    const saved = await actions.run(
      () => call<MCPSettings>("SetMCPPort", portValue),
      t("externalTools.port.saved"),
    );
    if (saved) setPort(undefined);
  }
  async function saveLimits() {
    if (
      !inRange(perRequestValue, PER_REQUEST_RANGE) ||
      !inRange(dailyValue, DAILY_RANGE)
    )
      return;
    const saved = await actions.run(
      () => call<MCPSettings>("SetMCPLimits", perRequestValue, dailyValue),
      t("externalTools.limits.saved"),
    );
    if (saved) {
      setPerRequest(undefined);
      setDaily(undefined);
    }
  }
  // The token reaches the clipboard only here, on a click.
  const copyCommand = () =>
    actions.run(async () => {
      const secret = await call<string>("MCPToken");
      await navigator.clipboard.writeText(
        connectCommand(settings.port, secret),
      );
    }, t("externalTools.connect.copied"));
  const copyToken = () =>
    actions.run(
      async () => navigator.clipboard.writeText(await call<string>("MCPToken")),
      t("externalTools.token.copied"),
    );
  async function toggleToken() {
    if (token !== null) return setToken(null);
    const secret = await actions.run(() => call<string>("MCPToken"));
    if (secret) setToken(secret);
  }
  function regenerate() {
    actions.confirm(
      t("externalTools.token.regenerate.title"),
      t("externalTools.token.regenerate.body"),
      async () => {
        await call("RegenerateMCPToken");
        setToken(null);
      },
      true,
      t("externalTools.token.regenerate"),
    );
  }
  const addFolder = () =>
    actions.run(async () => {
      const folder = await call<string>("ChooseMCPFolder");
      if (folder) await call("AddMCPFolder", folder);
    });
  async function removeFolder(folder: string) {
    await actions.run(() => call("RemoveMCPFolder", folder));
    // The button that had the focus is gone with its row.
    addButton.current?.focus();
  }

  return (
    <>
      <div className="panel-heading">
        <Title />
        <Space>
          <span role="status">
            <Tag color={state.color}>{t(state.label)}</Tag>
          </span>
          <Switch
            aria-labelledby="external-tools-title"
            aria-describedby="external-tools-about"
            checked={settings.enabled}
            onChange={setEnabled}
          />
        </Space>
      </div>
      <p id="external-tools-about" className="hint">
        {t("externalTools.about")}
        <br />
        {t("externalTools.about.folders")}
      </p>
      {settings.state === "portInUse" && (
        <Alert
          className="external-alert"
          type="error"
          showIcon
          message={t("externalTools.portInUse.title", {
            port: String(settings.port),
          })}
          description={t("externalTools.portInUse.body")}
          action={
            <Button onClick={() => setEnabled(true)}>
              {t("externalTools.retry")}
            </Button>
          }
        />
      )}
      {settings.state === "error" && (
        <Alert
          className="external-alert"
          type="error"
          showIcon
          message={t("externalTools.error.title")}
          description={settings.error}
          action={
            <Button onClick={() => setEnabled(true)}>
              {t("externalTools.retry")}
            </Button>
          }
        />
      )}

      <div className="external-item">
        <h3>{t("externalTools.connect.title")}</h3>
        <Button
          icon={<CopyOutlined aria-hidden="true" />}
          disabled={!settings.hasToken}
          aria-describedby="external-connect-hint"
          onClick={copyCommand}
        >
          {t("externalTools.connect.copy")}
        </Button>
        <p id="external-connect-hint" className="hint">
          {settings.hasToken
            ? t("externalTools.connect.hint")
            : t("externalTools.connect.needToken")}
        </p>
        <p className="hint">
          {t("externalTools.connect.again")}
          <br />
          <code>{REMOVE_COMMAND}</code>
        </p>
        <p className="hint">
          {t("externalTools.address")} <code>{mcpAddress(settings.port)}</code>
        </p>
      </div>

      <div className="external-item">
        <h3>{t("externalTools.folders.title")}</h3>
        {settings.folders.length ? (
          <ul className="external-folders">
            {settings.folders.map((folder) => (
              <li key={folder}>
                <code className="data-path">{folder}</code>
                <Button
                  icon={<DeleteOutlined aria-hidden="true" />}
                  aria-label={t("externalTools.folders.removeAria", {
                    path: folder,
                  })}
                  onClick={() => removeFolder(folder)}
                >
                  {t("externalTools.folders.remove")}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">{t("externalTools.folders.empty")}</p>
        )}
        <Button
          ref={addButton}
          icon={<FolderAddOutlined aria-hidden="true" />}
          onClick={addFolder}
        >
          {t("externalTools.folders.add")}
        </Button>
      </div>

      <div className="external-item">
        <h3>{t("externalTools.limits.title")}</h3>
        <Form layout="vertical" noValidate onFinish={saveLimits}>
          <div className="external-fields">
            <NumberField
              id="external-per-request"
              label={t("externalTools.limits.perRequest")}
              range={PER_REQUEST_RANGE}
              value={perRequestValue}
              onChange={setPerRequest}
            />
            <NumberField
              id="external-daily"
              label={t("externalTools.limits.daily")}
              range={DAILY_RANGE}
              value={dailyValue}
              onChange={setDaily}
            />
            <Button htmlType="submit" className="external-save">
              {t("externalTools.limits.save")}
            </Button>
          </div>
        </Form>
        <p className="external-used">
          {t("externalTools.limits.used", {
            used: settings.usedToday,
            limit: settings.dailyLimit,
          })}
        </p>
        {settings.usedToday >= settings.dailyLimit && (
          <p className="external-reached" role="status">
            {t("externalTools.limits.reached")}
          </p>
        )}
        <p className="hint">{t("externalTools.limits.hint")}</p>
        <ExternalConfirmSwitch on={settings.confirm} />
      </div>

      <div className="external-item">
        <h3 id="external-token-title">{t("externalTools.token.title")}</h3>
        <div className="external-row">
          <Input
            className="external-token mono"
            readOnly
            aria-labelledby="external-token-title"
            type={token === null ? "password" : "text"}
            value={token ?? (settings.hasToken ? "•".repeat(32) : "")}
            placeholder={t("externalTools.token.none")}
          />
          <Button
            disabled={!settings.hasToken}
            icon={
              token === null ? (
                <EyeOutlined aria-hidden="true" />
              ) : (
                <EyeInvisibleOutlined aria-hidden="true" />
              )
            }
            onClick={toggleToken}
          >
            {t(
              token === null
                ? "externalTools.token.show"
                : "externalTools.token.hide",
            )}
          </Button>
          <Button
            disabled={!settings.hasToken}
            icon={<CopyOutlined aria-hidden="true" />}
            onClick={copyToken}
          >
            {t("externalTools.token.copy")}
          </Button>
          <Button
            disabled={!settings.hasToken}
            icon={<ReloadOutlined aria-hidden="true" />}
            onClick={regenerate}
          >
            {t("externalTools.token.regenerate")}
          </Button>
        </div>
      </div>

      <div className="external-item">
        <h3>{t("externalTools.port.title")}</h3>
        <Form layout="vertical" noValidate onFinish={savePort}>
          <div className="external-fields">
            <NumberField
              id="external-port"
              label={t("externalTools.port.label")}
              range={PORT_RANGE}
              value={portValue}
              onChange={setPort}
            />
            <Button htmlType="submit" className="external-save">
              {t("externalTools.port.save")}
            </Button>
          </div>
        </Form>
        <p className="hint">{t("externalTools.port.hint")}</p>
      </div>
    </>
  );
}
