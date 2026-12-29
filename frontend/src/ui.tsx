import {
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  type ReactNode,
  type ComponentProps,
} from "react";
import { flushSync } from "react-dom";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  App as AntApp,
  Button,
  type ButtonProps,
  Input,
  Alert,
  Empty,
  Modal,
  Popover,
  Select,
  Space,
  Spin,
  Tag,
} from "antd";
import { EyeOutlined, EyeInvisibleOutlined } from "@ant-design/icons";
import {
  call,
  errorText,
  stateNames,
  type Asset,
  type Connection,
  type Task,
} from "./api";
import { formatDateTime, formatTime, t, type MessageKey } from "./i18n";

export function useData<T>(
  key: unknown[],
  method: string,
  args: unknown[] = [],
  interval?: number,
) {
  return useQuery<T>({
    queryKey: key,
    queryFn: () => call<T>(method, ...args),
    refetchInterval: interval,
  });
}

// The admin tool writes each hosted line's name into the license file as
// 图片线路 N / LLM 线路 N / 视频线路 N. Such a default name on a hosted line is
// shown in the display language; any other name is the provider's or customer's
// data and is shown as written. These are for display only: never put the result
// into data that is edited or saved.
const defaultLineName = /^(?:(图片线路)|(LLM 线路)|(视频线路)) (\d+)$/;
function lineName(name: string): string {
  const m = defaultLineName.exec(name);
  if (!m) return name;
  const key = m[1] ? "ui.line.image" : m[2] ? "ui.line.llm" : "ui.line.video";
  return t(key, { n: m[4] });
}
// A connection's name for display: localized only for a hosted line.
export function hostedLineName(c: { name: string; managed?: string }): string {
  return c.managed ? lineName(c.name) : c.name;
}
// For a name stored without its connection (a task's earlier gateway, monitor
// rows): localized only when a hosted line currently carries that name.
export function useLineNames(): (name: string) => string {
  const connections = useData<Connection[]>(["connections"], "ListConnections");
  const hosted = new Set(
    (connections.data || []).filter((c) => c.managed).map((c) => c.name),
  );
  return (name) => (hosted.has(name) ? lineName(name) : name);
}
/** The key of the canvas's usual time per picture: a local record, asked once per canvas and not after an action. */
export const IMAGE_TIMING_KEY = "canvas-image-timing";
// A saved image never changes, so refreshing after an action skips the images.
// It also skips the relays' model lists: each is a GET /models over the network
// (up to 30 s from a relay busy with images), and an action waits for this refresh
// before its dialog closes or its button stops spinning. The lists are only marked
// stale (see markModelListsStale) and load again the next time a picker opens.
// The canvas's usual time per picture (IMAGE_TIMING_KEY) is skipped too.
export const notImages = {
  predicate: (q: { queryKey: readonly unknown[] }) =>
    q.queryKey[0] !== "image" &&
    q.queryKey[0] !== "connection-models" &&
    q.queryKey[0] !== IMAGE_TIMING_KEY,
};
export function markModelListsStale(qc: QueryClient) {
  void qc.invalidateQueries({
    queryKey: ["connection-models"],
    refetchType: "none",
  });
}

// Runs at most once per wait, after a burst ends: progress events arrive in bursts
// while images generate.
export function coalesce(fn: () => void, wait = 400) {
  let timer: number | undefined;
  return () => {
    if (timer === undefined)
      timer = window.setTimeout(() => {
        timer = undefined;
        fn();
      }, wait);
  };
}

// Common OpenAI-compatible sizes; a previously saved custom size stays selectable.
// The labels are getters: t() runs when a page reads them, never on import.
function preset(value: string, key: MessageKey) {
  return {
    value,
    get label() {
      return t(key);
    },
  };
}
export const presetSizes = [
  preset("auto", "ui.size.auto"),
  preset("1024x1024", "ui.size.square"),
  preset("1536x1024", "ui.size.landscape"),
  preset("1024x1536", "ui.size.portrait"),
  preset("1792x1024", "ui.size.wide"),
  preset("1024x1792", "ui.size.tall"),
];
export const presetQualities = [
  preset("auto", "ui.quality.auto"),
  preset("low", "ui.quality.low"),
  preset("medium", "ui.quality.medium"),
  preset("high", "ui.quality.high"),
];
// The presets plus a saved value that is not one of them.
export function withCurrent(
  options: { value: string; label: string }[],
  current?: string,
) {
  return !current || options.some((o) => o.value === current)
    ? options
    : [...options, { value: current, label: current }];
}

// What a person recognises a task by. Prompts open with fixed lines (the sample note,
// the refine wrapper), which made every row of a set look the same.
export function taskTitle(task: Task) {
  if (task.refineInstruction)
    return t("ui.taskTitle.refine", { text: task.refineInstruction });
  const lines = task.prompt
    .split("\n")
    .map((s) => s.trim())
    .filter(
      (s) =>
        s &&
        !s.startsWith("样板图：") &&
        !s.startsWith("Samples: reference image"),
    );
  return (lines[0] || task.prompt).replace(/^用途[：:]\s*/, "");
}

// Generated images are saved under random file names, which say nothing.
export function assetLabel(a: Asset) {
  return a.kind === "reference"
    ? a.name
    : t("ui.asset.generated", { time: time(a.createdAt) });
}

// Model picker for an image connection. The list is a GET /models of the saved
// connection (no generation, no cost); "" means the connection's default model.
export function ModelSelect({
  connection,
  value,
  onChange,
  id,
  disabled,
  load = true,
}: {
  connection?: { id?: string; model?: string };
  value: string;
  onChange: (model: string) => void;
  id: string;
  disabled?: boolean;
  load?: boolean;
}) {
  const models = useQuery({
    queryKey: ["connection-models", connection?.id],
    queryFn: () => call<string[]>("ListConnectionModels", connection!.id),
    enabled: !!connection?.id && load,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const options = [
    {
      value: "",
      label: t("ui.model.default", {
        model: connection?.model || t("ui.unset"),
      }),
    },
    ...[...new Set([...(models.data || []), ...(value ? [value] : [])])].map(
      (model) => ({ value: model, label: model }),
    ),
  ];
  return (
    <>
      <Select
        id={id}
        className="full-width"
        showSearch
        optionFilterProp="label"
        value={value}
        disabled={disabled || !connection}
        loading={models.isFetching}
        options={options}
        onChange={onChange}
      />
      {models.isError && <p className="hint">{t("ui.model.listFailed")}</p>}
    </>
  );
}

/** The class of the confirmations asked through useActions: the program's own
 * questions about one action, apart from the ones that close it. */
export const APP_CONFIRM = "app-action-confirm";
/** Added to one whose action failed: it stays open and asks again, so it can
 * still be taken back although the person pressed OK. */
export const APP_CONFIRM_FAILED = "app-action-failed";

export function useActions() {
  const { notification, modal } = AntApp.useApp();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const dialogOpen = useRef(false);
  const feedbackKey = useRef("action-" + crypto.randomUUID());
  async function run<T>(
    fn: () => Promise<T>,
    // As a function: what to say may depend on the outcome (nothing: undefined).
    success?: string | ((out: T) => string | undefined),
  ): Promise<T | undefined> {
    if (working.current) return undefined;
    working.current = true;
    setBusy(true);
    try {
      const out = await fn();
      markModelListsStale(qc);
      await qc.invalidateQueries(notImages);
      notification.destroy(feedbackKey.current);
      const said = typeof success === "function" ? success(out) : success;
      if (said) notification.success({ message: said });
      return out;
    } catch (e) {
      notification.error({
        key: feedbackKey.current,
        message: t("ui.action.failed"),
        description: errorText(e),
        duration: 0,
      });
      return undefined;
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  function confirm(
    title: string,
    content: ReactNode,
    fn: () => Promise<unknown>,
    danger = false,
    okText?: string,
    cancelText?: string,
    okDisabled?: boolean,
    // withdrawn: the signal closed the question; nobody answered it.
    afterClose?: (withdrawn: boolean) => void,
    // Aborted while the question is open and not answered: it is taken back.
    signal?: AbortSignal,
  ) {
    // False: another question of this caller is still open, so this one is not
    // asked; nor one that is taken back already.
    if (dialogOpen.current || signal?.aborted) return false;
    dialogOpen.current = true;
    // The person's answer stands, whatever the signal says after it; a 确认
    // whose action failed leaves the question open again.
    let answered = false;
    let withdrawn = false;
    const withdraw = () => {
      if (answered) return;
      withdrawn = true;
      dialog.destroy();
    };
    const dialog = modal.confirm({
      title,
      content,
      className: APP_CONFIRM,
      okText: okText || t(danger ? "ui.confirm.danger" : "ui.confirm.ok"),
      cancelText: cancelText || t("ui.confirm.cancel"),
      // Only the person presses it: the 协作助手 is refused by this mark.
      okButtonProps: {
        danger,
        disabled: okDisabled,
        "data-assist-person": "true",
      } as ButtonProps,
      autoFocusButton: "cancel",
      afterClose: () => {
        dialogOpen.current = false;
        signal?.removeEventListener("abort", withdraw);
        afterClose?.(withdrawn);
      },
      onCancel: () => {
        answered = true;
      },
      onOk: async () => {
        // A press that came as the window was being taken back is none.
        if (withdrawn) return;
        answered = true;
        dialog.update({ className: APP_CONFIRM });
        try {
          await fn();
          markModelListsStale(qc);
          await qc.invalidateQueries(notImages);
          notification.destroy(feedbackKey.current);
        } catch (e) {
          notification.error({
            key: feedbackKey.current,
            message: t("ui.action.failed"),
            description: errorText(e),
            duration: 0,
          });
          answered = false;
          dialog.update({
            className: `${APP_CONFIRM} ${APP_CONFIRM_FAILED}`,
          });
          if (signal?.aborted) withdraw();
          throw e;
        }
      },
    });
    signal?.addEventListener("abort", withdraw, { once: true });
    return true;
  }
  return { run, busy, confirm };
}
// An image can be cancelled until its result has come back (downloading is kept).
const cancelableStates = ["queued", "submitting", "running", "blocked"];
export function CancelTaskButton({
  task,
  size,
}: {
  task: Task;
  size?: "small";
}) {
  const actions = useActions();
  if (!cancelableStates.includes(task.status)) return null;
  const sent = task.status === "submitting" || task.status === "running";
  return (
    <Button
      size={size}
      danger
      onClick={() =>
        actions.confirm(
          t("ui.cancelTask.title"),
          t(sent ? "ui.cancelTask.sent" : "ui.cancelTask.unsent"),
          () => call("CancelTask", task.id),
          true,
          t("ui.cancelTask.button"),
          t("ui.cancelTask.keep"),
        )
      }
    >
      {t("ui.cancelTask.button")}
    </Button>
  );
}
export function SecretInput(props: ComponentProps<typeof Input>) {
  const [show, setShow] = useState(false);
  return (
    <Input
      {...props}
      type={show ? "text" : "password"}
      suffix={
        <Button
          type="text"
          size="small"
          aria-label={t(show ? "ui.secret.hide" : "ui.secret.show")}
          aria-pressed={show}
          icon={
            show ? (
              <EyeInvisibleOutlined aria-hidden="true" />
            ) : (
              <EyeOutlined aria-hidden="true" />
            )
          }
          onClick={() => setShow((v) => !v)}
        />
      }
    />
  );
}
export function useImageDownloads() {
  const actions = useActions();
  const { notification } = AntApp.useApp();
  /** `name`: what the save dialog offers instead of the file's own name, without its extension. */
  async function downloadAsset(id: string, name?: string) {
    await actions.run(async () => {
      const asset = await call<Asset>("GetExportAsset", id);
      const file = asset.path.split("/").pop() ?? "";
      const path = await call<string>(
        "ChooseExportPath",
        name ? name + (/\.[^.]+$/.exec(file)?.[0] ?? "") : file,
      );
      if (!path) return;
      await call("ExportAssetToPath", id, path);
      notification.success({ message: t("ui.download.saved") });
    });
  }
  // One ZIP of originals: ask where, let the service write it, say how many.
  async function downloadZip(
    name: string,
    write: (path: string) => Promise<number>,
    savedKey: "ui.download.zipSaved" | "ui.download.recentSaved",
  ) {
    await actions.run(async () => {
      const path = await call<string>("ChooseExportPath", name);
      if (!path) return;
      const count = await write(path);
      notification.success({ message: t(savedKey, { count }) });
    });
  }
  function downloadBatch(id: string) {
    return downloadZip(
      `ImageWorkbench-${id.slice(0, 8)}.zip`,
      (path) => call<number>("ExportBatchToPath", id, path),
      "ui.download.zipSaved",
    );
  }
  // Every finished image of this run (最近生成) in one ZIP, named by date and
  // time so a second download the same day does not reuse the name.
  function downloadRecent() {
    const now = new Date();
    const two = (n: number) => String(n).padStart(2, "0");
    const stamp =
      [now.getFullYear(), now.getMonth() + 1, now.getDate()]
        .map(two)
        .join("-") +
      "-" +
      two(now.getHours()) +
      two(now.getMinutes());
    return downloadZip(
      `ImageWorkbench-${stamp}.zip`,
      (path) => call<number>("ExportRecentToPath", path),
      "ui.download.recentSaved",
    );
  }
  return { downloadAsset, downloadBatch, downloadRecent, busy: actions.busy };
}
export function DataState({
  query,
  children,
  empty = false,
  emptyText,
  action,
}: {
  query: { isPending: boolean; error: unknown; refetch: () => unknown };
  children: ReactNode;
  empty?: boolean;
  emptyText?: string;
  action?: ReactNode;
}) {
  if (query.isPending)
    return (
      <div className="state-panel">
        <Spin tip={t("ui.data.loading")} />
      </div>
    );
  if (query.error)
    return (
      <Alert
        type="error"
        showIcon
        message={t("ui.data.failed")}
        description={errorText(query.error)}
        action={
          <Button onClick={() => query.refetch()}>{t("ui.data.retry")}</Button>
        }
      />
    );
  if (empty)
    return (
      <div className="state-panel">
        <Empty description={emptyText ?? t("ui.data.empty")}>{action}</Empty>
      </div>
    );
  return children;
}
export function Header({
  title,
  sub,
  action,
}: {
  title: string;
  sub: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        <p>{sub}</p>
      </div>
      {action}
    </div>
  );
}
export function Status({ state, task }: { state: string; task?: Task }) {
  const color =
    state === "succeeded"
      ? "success"
      : ["failed", "download_failed"].includes(state)
        ? "error"
        : state === "unknown"
          ? "warning"
          : ["submitting", "downloading"].includes(state)
            ? "processing"
            : "default";
  const phaseKey =
    state === "submitting"
      ? (
          {
            preparing: "ui.phase.preparing",
            connecting: "ui.phase.connecting",
            connected: "ui.phase.connected",
            waiting: "ui.phase.waiting",
            receiving: "ui.phase.receiving",
          } as Record<string, MessageKey>
        )[task?.diagnostic?.stage || ""]
      : undefined;
  const phase = phaseKey && t(phaseKey);
  const waitingForSample = state === "queued" && task?.samplePending;
  const rewording = state === "queued" && task?.rewording;
  // An automatic re-generation is held (unsent) until its image service answers a free check.
  const waitingForService = state === "queued" && !!task?.autoRetryOf;
  return (
    <Tag color={color}>
      {rewording
        ? task?.rewordFor === "mood"
          ? t("ui.status.rewordMood")
          : t("ui.status.reword")
        : waitingForSample
          ? t("ui.status.waitSample")
          : waitingForService
            ? t("ui.status.waitService")
            : phase || stateNames[state] || state}
    </Tag>
  );
}
export function TaskTiming({ task }: { task: Task }) {
  const active = ["submitting", "running", "downloading"].includes(task.status);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, task.id]);
  const d = task.diagnostic;
  const start = Date.parse(d?.startedAt || task.createdAt);
  const end = active ? now : Date.parse(task.updatedAt || task.createdAt);
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  const route = <TaskRoute task={task} />;
  // A result that could not be saved waits for its automatic re-download.
  const retryAt = Date.parse(task.downloadRetryAt || "");
  if (task.status === "downloading" && retryAt > now)
    return (
      <div className="task-timing">
        <small>
          {t("ui.timing.retryDownload", {
            seconds: Math.ceil((retryAt - now) / 1000),
          })}
        </small>
        {route}
      </div>
    );
  if (task.status === "queued" || !Number.isFinite(seconds))
    return task.autoRetryOf || task.routedFrom || task.policyRetryOf ? (
      <div className="task-timing">{route}</div>
    ) : null;
  const span = durationText;
  // Since 0.3.12 the download runs in its own pool after generation, so the
  // card shows both phases; older tasks only have the total time.
  const downloadStart = Date.parse(d?.downloadStartedAt || "");
  let label = t(active ? "ui.timing.waited" : "ui.timing.took", {
    time: span(seconds),
  });
  if (Number.isFinite(downloadStart)) {
    const generated = Math.max(
      0,
      Math.floor((d?.elapsedMS || downloadStart - start) / 1000),
    );
    const downloading = task.status === "downloading";
    const fetched = Math.max(
      0,
      Math.floor(
        (downloading
          ? now - downloadStart
          : d?.downloadMS || end - downloadStart) / 1000,
      ),
    );
    label = t(downloading ? "ui.timing.downloading" : "ui.timing.downloaded", {
      generated: span(generated),
      fetched: span(fetched),
    });
  }
  return (
    <div className="task-timing">
      <small>{label}</small>
      {route}
      {active && seconds >= 120 && (
        <p>
          {t(
            task.status === "downloading"
              ? "ui.timing.slowDownload"
              : "ui.timing.slowService",
          )}
        </p>
      )}
    </div>
  );
}
// Which gateway produced the image when it was moved or re-generated automatically.
function TaskRoute({ task }: { task: Task }) {
  const lineNames = useLineNames();
  const name = task.connection?.name
    ? hostedLineName(task.connection)
    : t("ui.route.backup");
  if (task.policyRetryOf)
    return (
      <small className="task-route">
        {t(
          task.rewording
            ? "ui.route.policyRewording"
            : task.policyStep === 2
              ? "ui.route.policyReworded"
              : "ui.route.policyResent",
        )}
      </small>
    );
  if (task.autoRetryOf)
    return (
      <small className="task-route">
        {t(
          task.status === "queued"
            ? "ui.route.autoRetryWaiting"
            : "ui.route.autoRetried",
          { name },
        )}
      </small>
    );
  if (task.routedFrom)
    return (
      <small className="task-route" title={task.routeReason}>
        {t("ui.route.moved", {
          from: lineNames(task.routedFromName || ""),
          to: name,
        })}
      </small>
    );
  return null;
}
// Why the relay refused an image before generating it. Before 0.5.5 an empty
// account was reported as an invalid key; its original message still says so.
const balanceWords =
  /insufficient[ _-]?(balance|quota|credit|funds)|quota[ _-]?(exhausted|exceeded)|\bbalance\b|\bquota\b|credits?\b|payment required|billing|余额|额度|欠费|充值/i;
export function rejectionOf(task: Task): "balance" | "auth" | "" {
  if (task.status !== "failed" || !task.error) return "";
  // The backend names the refusal (0.8.0); the text checks below are for tasks
  // a version before 0.8.0 saved, in Chinese.
  if (task.refusal) return task.refusal === "policy" ? "" : task.refusal;
  if (
    task.error.startsWith("图片服务账户余额不足") ||
    // Tasks saved before 0.7.24 use the old wording.
    task.error.startsWith("中转站账户余额不足") ||
    (task.error.startsWith("API Key 无效") && balanceWords.test(task.error))
  )
    return "balance";
  return task.error.startsWith("API Key 无效") ? "auth" : "";
}
const policyRefused = "生图模型的内容审核拒绝了这张图";
// An image the app already sent again by itself keeps only a short note instead
// of a warning: an unknown result (since 0.6.27) or a content refusal (0.6.28).
export function autoHandledNote(task: Task) {
  if (task.status === "unknown" && task.autoRetriedAs)
    return t("ui.note.unknownRetried");
  if (task.status === "failed" && task.policyRetriedAs)
    return t("ui.note.policyResent");
  return "";
}
// A failure sentence from the backend carries its technical cause in full-width
// brackets (an address, a Go network error). On a result card the sentence is
// what the user reads; the cause folds away under it.
const technicalCause = /（[^（）]*[\x21-\x7e]{12,}[^（）]*）/;
export function TaskErrorText({ error }: { error: string }) {
  const plain = error.replace(technicalCause, "");
  if (plain === error || !plain.trim())
    return <p className="error-text">{error}</p>;
  return (
    <div className="error-text">
      <p>{plain}</p>
      <details className="task-error-details">
        <summary>{t("ui.error.details")}</summary>
        <p>{error}</p>
      </details>
    </div>
  );
}
export function TaskFailureAlert({ task }: { task: Task }) {
  if (!task.error) return null;
  const note = autoHandledNote(task);
  if (note)
    return (
      <p className="hint" title={task.error}>
        {note}
      </p>
    );
  let key: MessageKey = "ui.failure.default";
  if (
    task.status === "failed" &&
    (task.refusal === "policy" || task.error.startsWith(policyRefused))
  ) {
    key = "ui.failure.policy";
  } else if (task.status === "download_failed") {
    key =
      (task.autoDownloads || 0) > 0
        ? "ui.failure.downloadRetried"
        : "ui.failure.download";
  } else if (task.status === "unknown") {
    key = task.autoRetryOf ? "ui.failure.unknownAuto" : "ui.failure.unknown";
  } else if (task.status === "blocked") {
    key = "ui.failure.blocked";
  } else if (rejectionOf(task) === "balance") {
    key = "ui.failure.balance";
  } else if (rejectionOf(task) === "auth") {
    key = "ui.failure.auth";
  }
  const message = t(key);
  return (
    <Alert
      type="warning"
      showIcon
      message={message}
      description={
        <details className="task-error-details">
          <summary>{t("ui.error.details")}</summary>
          <p>{task.error}</p>
        </details>
      }
    />
  );
}
// The asset ids that appeared while this page was open: the images that have
// just arrived, as opposed to the ones that were already there. `scope` is
// whatever the list belongs to (a run, a page); a new scope starts over. With
// `quiet` the ids are only noted as seen (older images a list has just loaded).
export function useArrivals(
  scope: string,
  ids: string[] | undefined,
  quiet = false,
) {
  const state = useRef({
    scope,
    seen: null as Set<string> | null,
    fresh: new Set<string>(),
  });
  if (state.current.scope !== scope)
    state.current = { scope, seen: null, fresh: new Set() };
  const s = state.current;
  if (ids) {
    if (!s.seen) s.seen = new Set(ids);
    else
      for (const id of ids)
        if (!s.seen.has(id)) {
          s.seen.add(id);
          if (!quiet) s.fresh.add(id);
        }
  }
  return s.fresh;
}
// True while the app is doing something for this image right now: sending,
// waiting for the image service, saving the result, or rewriting the prompt.
// Waiting in line, for a retry or for the service to come back is not.
export function taskWorking(task: Task) {
  if (task.status === "queued") return !!task.rewording;
  if (task.status === "downloading")
    return !(Date.parse(task.downloadRetryAt || "") > Date.now());
  return ["submitting", "running"].includes(task.status);
}
/** The three sizes the backend serves a saved image in (internal/core/media.go):
 *  thumb 320px PNG, preview 1024px JPEG made on first use, full the original. */
export type MediaSize = "thumb" | "preview" | "full";
/** Bump together with previewVersion in internal/core/media.go whenever the
 *  preview tier changes (size, quality, look): the version is part of the
 *  address, so images cached under the old tier are fetched again. */
const PREVIEW_VERSION = 1;
/** The address of a saved image; the browser loads and caches it by itself. */
export function mediaURL(id: string, size: MediaSize) {
  const tier = size === "preview" ? `&v=${PREVIEW_VERSION}` : "";
  return `/media/${encodeURIComponent(id)}?size=${size}${tier}`;
}
// An image that fails to load is asked for once more after a moment (the
// request can fail while the app is busy, e.g. during a restore); a second
// failure shows the error with a button to try again. The extra parameter keeps
// the browser from replaying the failed response; the server ignores it.
const IMAGE_RETRY_DELAY = 1200;
function useImageRetry(src: string, fail: () => void) {
  const [attempt, setAttempt] = useState(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return {
    url: attempt === 0 ? src : `${src}&retry=${attempt}`,
    // Called when the image fails: retry quietly the first time.
    failed: () => {
      if (attempt > 0) return fail();
      timer.current = window.setTimeout(() => setAttempt(1), IMAGE_RETRY_DELAY);
    },
    // The customer asks again.
    retry: () => setAttempt((n) => n + 1),
  };
}
function ImageError({ onRetry }: { onRetry: () => void }) {
  return (
    <span className="image-error">
      {t("ui.image.unreadable")}
      <Button
        type="link"
        size="small"
        className="image-retry"
        onClick={onRetry}
      >
        {t("ui.image.retry")}
      </Button>
    </span>
  );
}
// Addresses already loaded in this session. A saved image never changes, so one
// shown before is simply there when its page is opened again, without the
// loading state and the fade-in.
const loadedImages = new Set<string>();
export function AssetImage({
  id,
  thumbnail = true,
  size,
  arrived = false,
}: {
  id: string;
  // Small contexts show the thumbnail, larger ones the 1024px preview. Pass
  // `size` for anything else.
  thumbnail?: boolean;
  size?: MediaSize;
  // This image has just been generated: it is revealed once, like a light
  // coming on. Images that were already there appear without animation.
  arrived?: boolean;
}) {
  const src = mediaURL(id, size ?? (thumbnail ? "thumb" : "preview"));
  // Another address is another image: start over with it.
  return <LoadedImage key={src} src={src} arrived={arrived} />;
}
function LoadedImage({ src, arrived }: { src: string; arrived: boolean }) {
  const [state, setState] = useState<"loading" | "ready" | "error">(
    loadedImages.has(src) ? "ready" : "loading",
  );
  // Only an image the user actually waited for fades in.
  const waited = useRef(state === "loading");
  const { url, failed, retry } = useImageRetry(src, () => setState("error"));
  const ready = () => {
    loadedImages.add(src);
    setState("ready");
  };
  // An image the browser had in its cache may be complete before React listens.
  const ref = (img: HTMLImageElement | null) => {
    if (img?.complete && img.naturalWidth > 0 && state === "loading") ready();
  };
  return (
    <div className="image-frame">
      {state === "loading" && <Spin />}
      {state === "error" ? (
        <ImageError
          onRetry={() => {
            setState("loading");
            retry();
          }}
        />
      ) : (
        <img
          ref={ref}
          src={url}
          alt={t("ui.image.alt")}
          decoding="async"
          loading="lazy"
          onLoad={ready}
          onError={failed}
          className={
            state === "loading"
              ? "image-loading"
              : arrived
                ? "image-arrived"
                : waited.current
                  ? "image-waited"
                  : undefined
          }
        />
      )}
    </div>
  );
}
// One asset in a picker: a small thumbnail beside its name. Hovering the thumbnail
// shows the image larger; the original is read only then.
export function AssetOption({ id, name }: { id: string; name: string }) {
  const [preview, setPreview] = useState(false);
  // Anchored to the whole row, so the preview opens beside the list, not over it.
  return (
    <Popover
      open={preview}
      trigger={[]}
      placement="right"
      align={{ offset: [32, 0] }}
      zIndex={1100}
      destroyOnHidden
      content={
        <div className="asset-option-preview">
          <AssetImage id={id} thumbnail={false} />
        </div>
      }
    >
      <div className="asset-option">
        <span
          className="asset-option-thumb"
          onMouseEnter={() => setPreview(true)}
          onMouseLeave={() => setPreview(false)}
        >
          <AssetImage id={id} />
        </span>
        <span className="asset-option-name">{name}</span>
      </div>
    </Popover>
  );
}
// Runs a state change that rearranges the page as a view transition, so an
// element that is in both layouts moves to its new place instead of jumping.
// With "reduce motion" on, or where the runtime has no view transitions, the
// change simply happens.
export function withViewTransition(update: () => void) {
  const doc = document as Document & {
    startViewTransition?: (callback: () => void) => unknown;
  };
  if (
    !doc.startViewTransition ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    update();
    return;
  }
  doc.startViewTransition(() => flushSync(update));
}
export type ViewerItem = {
  assetID: string;
  label: string;
  /** The picture's own name, when `label` is shared by several. */
  alt?: string;
  /** Said with the size line: which of them is shown. */
  position?: string;
};

// The original, loaded by address while a spinner shows; it stays out of sight
// (not removed, or it would never load) until it is complete.
function ViewerImage({
  id,
  alt,
  title,
  onClick,
  onSize,
}: {
  id: string;
  alt: string;
  title: string;
  onClick: () => void;
  /** The real pixel size of the original, once it has loaded. */
  onSize: (width: number, height: number) => void;
}) {
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const { url, failed, retry } = useImageRetry(mediaURL(id, "full"), () =>
    setState("error"),
  );
  return (
    <>
      {state === "loading" && <Spin />}
      {state === "error" ? (
        <ImageError
          onRetry={() => {
            setState("loading");
            retry();
          }}
        />
      ) : (
        <img
          src={url}
          alt={alt}
          title={title}
          hidden={state === "loading"}
          decoding="async"
          onLoad={(e) => {
            setState("ready");
            onSize(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight);
          }}
          onError={failed}
          onClick={onClick}
        />
      )}
    </>
  );
}

// Large view of one original image with previous/next navigation (buttons and
// arrow keys). Clicking the image toggles fit-to-window and actual size.
export function ImageViewer({
  items,
  index,
  onIndex,
  onClose,
  actions,
  sizeText,
  getContainer,
  afterClose,
  from,
}: {
  items: ViewerItem[];
  index: number | null;
  onIndex: (index: number) => void;
  onClose: () => void;
  actions?: (item: ViewerItem) => ReactNode;
  /** When given, the original's pixel size is stated under it. */
  sizeText?: (width: number, height: number) => string;
  getContainer?: () => HTMLElement;
  /** After the window has gone (focus back to what opened it). */
  afterClose?: () => void;
  /** The point of the page it grows out of (else where the press was). */
  from?: { x: number; y: number };
}) {
  const open = index !== null && index >= 0 && index < items.length;
  const item = open ? items[index] : undefined;
  const [actual, setActual] = useState(false);
  useEffect(() => setActual(false), [item?.assetID]);
  const [size, setSize] = useState({ id: "", w: 0, h: 0 });
  // The line under the picture is filled once, so it is not read out twice: when
  // the size is known, or after a wait if the picture does not load.
  const [waited, setWaited] = useState("");
  useEffect(() => {
    const id = item?.assetID;
    if (!id) return;
    const timer = window.setTimeout(() => setWaited(id), 2000);
    return () => {
      window.clearTimeout(timer);
      setWaited("");
    };
  }, [item?.assetID]);
  const measured = !!item && size.id === item.assetID && size.w > 0;
  // Previous / next going grey at an end would drop the keyboard out of the
  // window: it moves to the other one.
  const prev = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (index === 0 && at === prev.current) next.current?.focus();
    else if (index === items.length - 1 && at === next.current)
      prev.current?.focus();
  }, [index, items.length]);
  // At actual size the picture's area scrolls. With the keyboard in it and more
  // picture to the sides, ← → are its own; otherwise they still change picture.
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      const area = stage.current;
      if (
        actual &&
        area?.contains(document.activeElement) &&
        area.scrollWidth > area.clientWidth
      )
        return;
      if (e.key === "ArrowLeft" && index! > 0) onIndex(index! - 1);
      if (e.key === "ArrowRight" && index! < items.length - 1)
        onIndex(index! + 1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, actual, index, items.length, onIndex]);
  return (
    <Modal
      title={
        item
          ? t("ui.viewer.title", {
              label: item.label,
              n: index! + 1,
              total: items.length,
            })
          : ""
      }
      open={open}
      onCancel={onClose}
      width="min(1200px, 94vw)"
      centered
      destroyOnHidden
      getContainer={getContainer}
      afterClose={afterClose}
      mousePosition={from}
      footer={
        item && (
          <div className="viewer-footer">
            <Space wrap>
              {/* Nothing to move between when there is one image. */}
              {items.length > 1 && (
                <>
                  <Button
                    ref={prev}
                    disabled={index === 0}
                    onClick={() => onIndex(index! - 1)}
                  >
                    {t("ui.viewer.prev")}
                  </Button>
                  <Button
                    ref={next}
                    disabled={index === items.length - 1}
                    onClick={() => onIndex(index! + 1)}
                  >
                    {t("ui.viewer.next")}
                  </Button>
                </>
              )}
              <Button
                className="viewer-actual"
                aria-pressed={actual}
                onClick={() => setActual((v) => !v)}
              >
                {t("ui.viewer.actualSize")}
              </Button>
            </Space>
            <Space wrap className="viewer-actions">
              {actions?.(item)}
            </Space>
          </div>
        )
      }
      className="image-viewer-modal"
    >
      <div
        ref={stage}
        className={actual ? "image-viewer actual" : "image-viewer"}
        // Out of the Tab order when it does not scroll, but still able to keep
        // the keyboard if it had it.
        tabIndex={actual ? 0 : -1}
        role={actual ? "region" : undefined}
        aria-label={actual ? t("ui.viewer.scroll") : undefined}
      >
        {item && (
          <ViewerImage
            key={item.assetID}
            id={item.assetID}
            alt={item.alt || item.label || t("ui.viewer.image")}
            title={t(actual ? "ui.viewer.fit" : "ui.viewer.actual")}
            onClick={() => setActual((v) => !v)}
            onSize={(w, h) => setSize({ id: item.assetID, w, h })}
          />
        )}
      </div>
      {sizeText && (
        // The line keeps its place while the next picture loads.
        <p className="hint viewer-size" role="status">
          {(measured || waited === item?.assetID
            ? [item?.position, measured ? sizeText(size.w, size.h) : ""]
                .filter(Boolean)
                .join(" · ")
            : "") || "\u00a0"}
        </p>
      )}
      <p className="hint">
        {t(items.length > 1 ? "ui.viewer.hintMany" : "ui.viewer.hint")}
      </p>
    </Modal>
  );
}
/** A span of seconds as "42 秒" or "3 分 5 秒" in the interface language. */
export function durationText(seconds: number) {
  return seconds >= 60
    ? t("ui.duration.minutes", { m: Math.floor(seconds / 60), s: seconds % 60 })
    : t("ui.duration.seconds", { s: seconds });
}

/** Date and time with the year, for dates that matter beyond this year (expiry). */
export function dateTime(value: string) {
  return formatDateTime(value);
}

/** Month, day and time in the interface language. */
export function time(value: string) {
  return formatTime(value);
}
