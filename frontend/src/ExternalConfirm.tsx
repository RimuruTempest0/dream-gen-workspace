// 外部工具连接 (0.9.17): “ask before each generation”. The switch in the settings
// panel, and the dialog that shows what an external tool wants to send wherever
// the user is. Nothing is sent without a click on the generate button: the focus
// starts on “later”, and Esc is neither yes nor no.
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App as AntApp, Button, Modal, Switch, Tooltip } from "antd";
import { AuditOutlined } from "@ant-design/icons";
import { call, errorText } from "./api";
import { AssetImage, coalesce, presetQualities, presetSizes } from "./ui";
import { formatNumber, t } from "./i18n";
import {
  ARM_MS,
  pendingKey,
  shownRequest,
  typingWait,
  wantsDialog,
  type MCPPendingRequest,
} from "./externalConfirmHelpers";

// run is the panel's: a click made while another change is saved waits its turn.
export function ExternalConfirmSwitch({
  on,
  run,
}: {
  on: boolean;
  run: (fn: () => Promise<unknown>) => Promise<unknown>;
}) {
  return (
    <div className="external-confirm-setting">
      <div className="external-row">
        <Switch
          aria-labelledby="external-confirm-label"
          aria-describedby="external-confirm-hint"
          checked={on}
          onChange={(v) => run(() => call("SetMCPConfirm", v))}
        />
        <span id="external-confirm-label">{t("externalConfirm.setting")}</span>
      </div>
      <p id="external-confirm-hint" className="hint">
        {t("externalConfirm.setting.hint")}
      </p>
    </div>
  );
}

const PENDING_KEY = ["mcp-pending"];

// The program says when the list changes (tasks:changed), so nothing is polled.
function usePending() {
  const qc = useQueryClient();
  useEffect(
    () =>
      window.runtime?.EventsOn(
        "tasks:changed",
        coalesce(
          () => void qc.invalidateQueries({ queryKey: PENDING_KEY }),
          200,
        ),
      ),
    [qc],
  );
  return useQuery<MCPPendingRequest[]>({
    queryKey: PENDING_KEY,
    queryFn: () => call<MCPPendingRequest[]>("MCPPending"),
  });
}

const inTextField = () => {
  const e = document.activeElement as HTMLElement | null;
  return !!e?.matches(
    "textarea, input, [contenteditable]:not([contenteditable='false'])",
  );
};

/** Mounted once, at the foot of the rail; the dialog covers the whole window. */
export function ExternalConfirm({ tooltip }: { tooltip?: boolean }) {
  const pending = usePending().data ?? [];
  const qc = useQueryClient();
  const { notification } = AntApp.useApp();
  const [open, setOpen] = useState(false);
  const [putAside, setPutAside] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState({ key: "", text: "", count: 0 });
  // The request whose yes and no may be clicked.
  const [armed, setArmed] = useState("");
  const later = useRef<HTMLButtonElement>(null);
  const lastKeyAt = useRef(0);
  const pressed = useRef(false);

  const shown = shownRequest(pending, putAside);
  const key = shown ? pendingKey(shown) : "";
  const wanted = wantsDialog(pending, putAside);
  const empty = pending.length === 0;

  useEffect(() => {
    const typed = () => {
      lastKeyAt.current = Date.now();
    };
    const pointer = (e: Event) => {
      pressed.current = e.type === "pointerdown";
    };
    const events = ["keydown", "compositionupdate", "input"];
    const pointers = ["pointerdown", "pointerup", "pointercancel"];
    for (const e of events) window.addEventListener(e, typed, true);
    for (const e of pointers) window.addEventListener(e, pointer, true);
    return () => {
      for (const e of events) window.removeEventListener(e, typed, true);
      for (const e of pointers) window.removeEventListener(e, pointer, true);
    };
  }, []);
  // A new request opens the dialog, but not in the middle of a word or a drag.
  useEffect(() => {
    if (empty) return setOpen(false);
    if (open || !wanted) return;
    let timer: number | undefined;
    const tryOpen = () => {
      const wait = pressed.current
        ? 200
        : typingWait(lastKeyAt.current, Date.now(), inTextField());
      if (wait > 0) timer = window.setTimeout(tryOpen, wait);
      else setOpen(true);
    };
    tryOpen();
    return () => window.clearTimeout(timer);
  }, [open, wanted, empty]);
  // Each request, and each refusal of a yes, is looked at before it is answered.
  useEffect(() => {
    setArmed("");
    if (!open || !key) return;
    later.current?.focus();
    const timer = window.setTimeout(() => setArmed(key), ARM_MS);
    return () => window.clearTimeout(timer);
  }, [open, key, failure.count]);

  // What was refused then may go through later.
  const forgetFailure = () =>
    setFailure((f) => ({ key: "", text: "", count: f.count }));
  // Esc and the cross put everything aside; the button in the rail brings it back.
  function close() {
    setPutAside(new Set(pending.map(pendingKey)));
    forgetFailure();
    setOpen(false);
  }
  // “Later” is about the one on screen: the next one follows.
  function decideLater() {
    const aside = new Set(putAside).add(key);
    if (!wantsDialog(pending, aside)) return close();
    setPutAside(aside);
    forgetFailure();
  }
  function reopen() {
    setPutAside(new Set());
    setOpen(true);
  }
  async function answer(approve: boolean) {
    if (!shown || busy || armed !== key) return;
    setBusy(true);
    try {
      await call("AnswerMCPRequest", shown.requestID, shown.rev, approve);
      forgetFailure();
      notification.success({
        message: t(
          approve ? "externalConfirm.sent" : "externalConfirm.declined",
        ),
      });
    } catch (e) {
      const text = errorText(e);
      setFailure((f) => ({ key, text, count: f.count + 1 }));
      await qc.invalidateQueries({ queryKey: PENDING_KEY });
      // The request itself is gone: the dialog cannot say why, so say it here.
      const left = qc.getQueryData<MCPPendingRequest[]>(PENDING_KEY) ?? [];
      if (!left.some((p) => pendingKey(p) === key))
        notification.warning({ message: text });
    } finally {
      await qc.invalidateQueries({ queryKey: PENDING_KEY });
      void qc.invalidateQueries({ queryKey: ["mcp-settings"] });
      setBusy(false);
    }
  }

  const label = t("externalConfirm.badge", { n: pending.length });
  const ready = armed === key && !busy;
  // The dialog stays mounted while nothing waits, so that closing it gives the
  // focus back to where it was.
  return (
    <>
      {shown && (
        <Tooltip title={tooltip ? label : undefined} placement="right">
          <button
            type="button"
            className="update-badge confirm-badge"
            aria-label={label}
            aria-haspopup="dialog"
            onClick={reopen}
          >
            <AuditOutlined aria-hidden="true" />
            <span className="rail-label">{label}</span>
          </button>
        </Tooltip>
      )}
      <Modal
        className="confirm-modal"
        open={open && !!shown}
        width={640}
        centered
        maskClosable={false}
        destroyOnHidden
        title={t("externalConfirm.title")}
        onCancel={close}
        afterOpenChange={(now) => now && later.current?.focus()}
        footer={
          shown && [
            <Button key="later" ref={later} onClick={decideLater}>
              {t("externalConfirm.later")}
            </Button>,
            <Button key="no" disabled={!ready} onClick={() => answer(false)}>
              {t("externalConfirm.decline")}
            </Button>,
            <Button
              key="yes"
              type="primary"
              // No loading icon: an answer takes milliseconds, and an icon that
              // has to leave while it appears stays, unseen, and spins for ever.
              disabled={!ready}
              onClick={() => answer(true)}
            >
              {t("externalConfirm.approve", { n: shown.images })}
            </Button>,
          ]
        }
      >
        {shown && (
          <Request key={key} request={shown} waiting={pending.length} />
        )}
        {shown && failure.key === key && (
          <Alert
            className="confirm-failure"
            type="error"
            showIcon
            message={t("externalConfirm.failed")}
            description={failure.text}
          />
        )}
      </Modal>
    </>
  );
}

function Request({
  request: p,
  waiting,
}: {
  request: MCPPendingRequest;
  waiting: number;
}) {
  const named = (
    list: readonly { value: string; label: string }[],
    v: string,
  ) => list.find((x) => x.value === v)?.label ?? v;
  const facts: [string, string][] = [
    [
      t("externalConfirm.count"),
      t("externalConfirm.count.value", { n: p.images }),
    ],
    [t("externalConfirm.service"), p.serviceName],
    [t("externalConfirm.model"), p.model],
    [t("externalConfirm.size"), named(presetSizes, p.size)],
    [t("externalConfirm.quality"), named(presetQualities, p.quality)],
  ];
  if (p.projectName) facts.push([t("externalConfirm.project"), p.projectName]);
  // Under half a second rounds to 0, which says nothing.
  if (p.secondsPerImage)
    facts.push([
      t("externalConfirm.time"),
      t("externalConfirm.time.value", { n: p.secondsPerImage }),
    ]);
  if (p.cost !== null)
    facts.push([
      t("externalConfirm.cost"),
      `${formatNumber(p.cost, { maximumFractionDigits: 4 })} ${p.costUnit}`,
    ]);
  facts.push([
    t("externalConfirm.used"),
    t("externalConfirm.used.value", {
      used: p.usedToday,
      limit: p.dailyLimit,
    }),
  ]);
  return (
    <>
      {waiting > 1 && (
        <p className="confirm-waiting" role="status">
          {t("externalConfirm.waiting", { n: waiting })}
        </p>
      )}
      <p>
        {t(
          p.resume
            ? "externalConfirm.about.resume"
            : p.retry
              ? "externalConfirm.about.retry"
              : "externalConfirm.about",
        )}
      </p>
      {p.mayChargeTwice && (
        <Alert
          className="confirm-twice"
          type="warning"
          showIcon
          message={t("externalConfirm.twice")}
        />
      )}
      <dl className="confirm-facts">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {p.referenceIDs.length > 0 && (
        <>
          <h3 className="confirm-heading">{t("externalConfirm.references")}</h3>
          <ul className="confirm-references">
            {p.referenceIDs.map((id, i) => (
              <li key={i}>
                <AssetImage id={id} />
              </li>
            ))}
          </ul>
        </>
      )}
      <h3 className="confirm-heading" id="confirm-prompts-title">
        {t("externalConfirm.prompts", {
          n: p.prompts.length,
          each: p.countPerPrompt,
        })}
      </h3>
      <div
        className="confirm-prompts"
        role="region"
        aria-labelledby="confirm-prompts-title"
        tabIndex={0}
      >
        <ol>
          {p.prompts.map((prompt, i) => (
            <li key={i}>{prompt}</li>
          ))}
        </ol>
      </div>
    </>
  );
}
