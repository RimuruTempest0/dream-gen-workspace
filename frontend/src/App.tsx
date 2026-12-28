import { Fragment, useEffect, useState, type ReactNode } from "react";
import {
  NavLink,
  Navigate,
  Routes,
  Route,
  useLocation,
} from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { App as AntApp, Empty, Tooltip, Progress } from "antd";
import {
  AppstoreOutlined,
  BlockOutlined,
  ClockCircleOutlined,
  SettingOutlined,
  FileTextOutlined,
  LoadingOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  SlidersOutlined,
  StarOutlined,
} from "@ant-design/icons";
import type { SmartProgress } from "./agent-api";
import { call, type Summary } from "./api";
import { useData, coalesce } from "./ui";
import { useUpgradeCopyNotice } from "./upgradeCopyNotice";
import { TemplatesPage } from "./Templates";
import { SmartImages } from "./SmartImages";
import { runStepName } from "./RunSteps";
import { LicenseBadge, type LicenseStatus } from "./License";
import { ExternalConfirm } from "./ExternalConfirm";
import { UpdateBadge } from "./Updates";
import { Logs } from "./Logs";
import { GatewayMonitorPage, LLMMonitorPage } from "./Monitor";
import { Workbench } from "./pages/Workbench";
import { Tasks } from "./pages/Tasks";
import { Assets } from "./pages/Assets";
import { CanvasList } from "./pages/CanvasList";
import { CanvasEditor } from "./pages/CanvasEditor";
import {
  anyCanvasUnsaved,
  discardAllCanvases,
  flushAllCanvases,
} from "./canvas/useCanvasSaver";
import { flushChats } from "./assist/chats";
import { Settings } from "./pages/Settings";
import { appName, t, useI18n, type MessageKey } from "./i18n";
import { RailLanguageSwitch } from "./i18n/LanguageSwitch";
import { ThemeMark } from "./ThemeMark";
import {
  CANVAS_PROGRESS_KEY,
  CANVAS_PROGRESS_STATUS,
  CanvasRailIcon,
  CanvasRailTip,
  useCanvasRailProgress,
} from "./canvas/RailProgress";

// Shows the newest smart-generation run while it is unfinished: a ring filled by
// finished images, a spinner while analyzing, a dot while waiting for input.
function SmartProgressRing() {
  const q = useData<SmartProgress>(
    ["smart-progress"],
    "CurrentSmartProgress",
    [],
    3000,
  );
  const p = q.data;
  if (!p?.runID) return null;
  const label =
    p.state === "analyzing"
      ? p.step
        ? t("shell.progress.analyzingStep", { step: runStepName(p.step) })
        : t("shell.progress.analyzing")
      : p.state === "needs_input"
        ? t("shell.progress.needsInput")
        : t(
            p.state === "paused"
              ? "shell.progress.paused"
              : "shell.progress.generating",
            { done: p.done, total: p.total },
          );
  // The link keeps its plain name; this text is its description (aria-describedby).
  return (
    <Tooltip title={label} placement="right">
      <NavLink to="/" className="rail-item rail-progress">
        <span className="nav-progress-visual" aria-hidden="true">
          {p.state === "analyzing" ? (
            <LoadingOutlined spin />
          ) : p.state === "needs_input" ? (
            <span className="nav-progress-dot" />
          ) : (
            <Progress
              type="circle"
              size={18}
              strokeWidth={14}
              showInfo={false}
              percent={p.total ? Math.round((p.done / p.total) * 100) : 0}
              status={p.state === "paused" ? "exception" : "active"}
            />
          )}
        </span>
        <span className="rail-label" id="smart-progress-status">
          {label}
        </span>
      </NavLink>
    </Tooltip>
  );
}
// The four system pages share one entry in the rail and this row of tabs.
// Labels are text keys: t() runs at render, in the current language.
const systemTabs: readonly (readonly [string, MessageKey])[] = [
  ["/settings", "shell.system.connections"],
  ["/monitor/gateways", "shell.system.gateways"],
  ["/monitor/llm", "shell.system.llm"],
  ["/logs", "shell.system.logs"],
];
function SystemTabs() {
  return (
    <nav className="system-tabs" aria-label={t("shell.nav.system")}>
      {systemTabs.map(([path, label]) => (
        <NavLink key={path} to={path} end>
          {t(label)}
        </NavLink>
      ))}
    </nav>
  );
}
// Three groups: make, keep, run. A null entry draws the divider between groups.
type RailLink = readonly [string, MessageKey, ReactNode];
const links: readonly (RailLink | null)[] = [
  ["/", "shell.nav.create", <StarOutlined aria-hidden="true" />],
  ["/pro", "shell.nav.pro", <SlidersOutlined aria-hidden="true" />],
  ["/canvas", "shell.nav.canvas", <BlockOutlined aria-hidden="true" />],
  [
    "/templates",
    "shell.nav.templates",
    <FileTextOutlined aria-hidden="true" />,
  ],
  null,
  ["/tasks", "shell.nav.tasks", <ClockCircleOutlined aria-hidden="true" />],
  ["/assets", "shell.nav.assets", <AppstoreOutlined aria-hidden="true" />],
  null,
  ["/settings", "shell.nav.system", <SettingOutlined aria-hidden="true" />],
];
// /canvas/<id> (the editor) belongs to the 画布 entry of the rail.
const isCanvasPath = (path: string) => /^\/canvas(\/|$)/.test(path);
function pageName(path: string) {
  if (isCanvasPath(path)) path = "/canvas";
  const tab = systemTabs.find((s) => s[0] === path);
  if (tab) return t(tab[1]);
  return t(links.find((l) => l && l[0] === path)?.[1] || "shell.nav.create");
}
export default function App() {
  const loc = useLocation();
  const qc = useQueryClient();
  const { modal, notification } = AntApp.useApp();
  const summary = useData<Summary>(["summary"], "Dashboard", [], 4000);
  const canvasRing = useCanvasRailProgress();
  useUpgradeCopyNotice();
  // The rail stays open; the user collapses it with the button beside the
  // wordmark, and the choice is kept for the next start.
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem("rail-collapsed") === "1";
    } catch {
      return false;
    }
  });
  const toggleRail = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem("rail-collapsed", c ? "0" : "1");
      } catch {}
      return !c;
    });
  const inSystem = systemTabs.some((s) => s[0] === loc.pathname);
  // The canvas editor fills the whole area beside the rail.
  const editing = /^\/canvas\/[^/]+/.test(loc.pathname);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [loc.pathname]);
  const { lang } = useI18n();
  useEffect(() => {
    document.title = `${pageName(loc.pathname)} · ${appName()}`;
  }, [loc.pathname, lang]);
  useEffect(() => {
    const refresh = coalesce(() => {
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["assets"] });
      qc.invalidateQueries({ queryKey: ["summary"] });
      qc.invalidateQueries({ queryKey: [CANVAS_PROGRESS_KEY] });
    });
    const off = window.runtime?.EventsOn("tasks:changed", refresh);
    // "Unsaved changes, close anyway?" Resolves true when the customer chooses to
    // close without saving (what is unsaved is then given up), false otherwise.
    const askCloseUnsaved = () =>
      new Promise<boolean>((resolve) =>
        modal.confirm({
          title: t("canvas.close.title"),
          content: t("canvas.close.body"),
          okText: t("canvas.close.ok"),
          cancelText: t("canvas.close.cancel"),
          okButtonProps: { danger: true },
          autoFocusButton: "cancel",
          onOk: () => {
            discardAllCanvases();
            resolve(true);
          },
          afterClose: () => resolve(false),
        }),
      );
    // What came while that question was open is written before the program
    // goes; no timer of the program runs then, so the wait has one of its own.
    const flushChatsAfterAsking = () =>
      Promise.race([
        flushChats(),
        new Promise((r) => window.setTimeout(r, 3000)),
      ]);
    const close = window.runtime?.EventsOn("app:close-requested", () =>
      modal.confirm({
        title: t("shell.close.title"),
        // (The licence as the whole program keeps it: no video model of the
        // customer's own to look into in the hosted edition.)
        content: t(
          qc.getQueryData<LicenseStatus>(["license"])?.hosted
            ? "shell.close.contentHosted"
            : "shell.close.content",
        ),
        okText: t("shell.close.ok"),
        cancelText: t("shell.close.cancel"),
        autoFocusButton: "cancel",
        // Unsaved canvas changes go first, as when the window closes. ForceQuit
        // skips the program's own canvas check, so a save that failed, was
        // refused, or is still not done after a few seconds is asked about here.
        onOk: async () => {
          // The conversations with the 协作助手 are written on the way out; one
          // that cannot be written is not asked about.
          const saved = await Promise.race([
            Promise.all([flushAllCanvases(), flushChats()]).then(([ok]) => ok),
            new Promise<boolean>((r) =>
              window.setTimeout(() => r(false), 4000),
            ),
          ]);
          if (!saved && anyCanvasUnsaved()) {
            if (!(await askCloseUnsaved())) return;
            await flushChatsAfterAsking();
          }
          await call("ForceQuit");
        },
      }),
    );
    // The window was asked to close and the program is waiting for the canvases
    // to be saved and the conversations to be written (it closes by itself after
    // a few seconds in any case). Done: say so and it quits. A canvas not saved
    // (failed, or changed elsewhere): ask here.
    let asking = false;
    const flushCanvas = window.runtime?.EventsOn(
      "app:flush-canvas",
      async () => {
        // Closed again while the question is open: it stays, and the program is
        // told once more to keep its timer off.
        if (asking) return call("CanvasCloseHeld");
        const chats = flushChats();
        if (await flushAllCanvases()) {
          await chats;
          return call("CanvasFlushed");
        }
        asking = true;
        try {
          await call("CanvasCloseHeld");
          if (await askCloseUnsaved()) {
            await flushChatsAfterAsking();
            await call("CanvasFlushed");
          }
        } finally {
          asking = false;
        }
      },
    );
    return () => {
      off?.();
      close?.();
      flushCanvas?.();
    };
  }, []);
  return (
    <div className={collapsed ? "shell is-collapsed" : "shell"}>
      <aside className="rail">
        <div className="rail-brand">
          <ThemeMark />
          <span className="rail-wordmark">{appName()}</span>
          <Tooltip
            title={t(collapsed ? "shell.rail.expand" : "shell.rail.collapse")}
            placement="right"
          >
            <button
              type="button"
              className="rail-toggle"
              aria-label={t(
                collapsed ? "shell.rail.expand" : "shell.rail.collapse",
              )}
              aria-expanded={!collapsed}
              onClick={toggleRail}
            >
              {collapsed ? (
                <MenuUnfoldOutlined aria-hidden="true" />
              ) : (
                <MenuFoldOutlined aria-hidden="true" />
              )}
            </button>
          </Tooltip>
        </div>
        <nav aria-label={t("shell.nav.label")}>
          {links.map((l, i) =>
            l ? (
              <Fragment key={l[0]}>
                <Tooltip
                  title={
                    l[0] === "/canvas" && canvasRing.mode !== "hidden" ? (
                      <CanvasRailTip
                        progress={canvasRing}
                        name={collapsed ? t(l[1]) : undefined}
                      />
                    ) : collapsed ? (
                      t(l[1])
                    ) : undefined
                  }
                  placement="right"
                >
                  <NavLink
                    to={l[0]}
                    end={l[0] !== "/canvas"}
                    className={({ isActive }) =>
                      "rail-item" +
                      (isActive || (l[0] === "/settings" && inSystem)
                        ? " active"
                        : "")
                    }
                    aria-describedby={
                      l[0] === "/" ? "smart-progress-status" : undefined
                    }
                  >
                    {l[0] === "/canvas" ? (
                      <CanvasRailIcon progress={canvasRing} />
                    ) : (
                      l[2]
                    )}
                    <span className="rail-label">{t(l[1])}</span>
                    {l[0] === "/canvas" && canvasRing.mode !== "hidden" && (
                      // Inside the link, so a screen reader reads it with the
                      // name (the tooltip owns the link's aria-describedby).
                      <span id={CANVAS_PROGRESS_STATUS} className="sr-only">
                        {canvasRing.description}
                      </span>
                    )}
                    {l[0] === "/tasks" && !!summary.data?.active && (
                      <span className="count">{summary.data.active}</span>
                    )}
                  </NavLink>
                </Tooltip>
              </Fragment>
            ) : (
              <div key={i} className="rail-gap" />
            ),
          )}
        </nav>
        <div className="rail-foot">
          <SmartProgressRing />
          <ExternalConfirm tooltip={collapsed} />
          <LicenseBadge tooltip={collapsed} />
          <UpdateBadge tooltip={collapsed} />
          <RailLanguageSwitch tooltip={collapsed} />
          <small className="rail-version">
            {t("shell.rail.version", {
              version: summary.data?.version || "0.9.21",
            })}
          </small>
        </div>
      </aside>
      <main className="shell-main">
        <div className={editing ? "page page-bleed" : "page"}>
          {inSystem && <SystemTabs />}
          <Routes>
            <Route path="/" element={<SmartImages />} />
            <Route path="/smart" element={<Navigate to="/" replace />} />
            <Route path="/pro" element={<Workbench />} />
            <Route path="/tasks" element={<Tasks />} />
            <Route path="/assets" element={<Assets />} />
            <Route path="/canvas" element={<CanvasList />} />
            <Route path="/canvas/:id" element={<CanvasEditor />} />
            <Route path="/monitor/gateways" element={<GatewayMonitorPage />} />
            <Route path="/monitor/llm" element={<LLMMonitorPage />} />
            <Route path="/templates" element={<TemplatesPage />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/logs" element={<Logs />} />
            <Route
              path="*"
              element={
                <Empty description={t("shell.notFound")}>
                  <NavLink to="/">{t("shell.notFound.back")}</NavLink>
                </Empty>
              }
            />
          </Routes>
        </div>
      </main>
    </div>
  );
}
