import { useEffect, useLayoutEffect, useRef } from "react";
import { App as AntApp, Radio, Tooltip } from "antd";
import { t } from "./i18n";
import {
  setAppearance,
  useAppearance,
  type AppearancePref,
} from "./appearance";
import { motion, type Mode } from "./tokens";
import {
  blend,
  ease,
  leanState,
  markShape,
  moonRadius,
  restState,
  terminator,
  transition,
  type MarkState,
} from "./themeMarkShape";

// 0.8.3: the mark in the top-left corner is the 明 / 暗 switch. 暗 is a moon, a
// thin lit crescent on the dark wall; 明 is a sun, a smaller ink disc with
// eight rays (0.9.22; the shapes and their timing are in themeMarkShape.ts). A
// switch turns one into the other over --motion-phase while the colours change
// over --motion-layout; hovering leans it a little towards where a click would
// take it. It is still otherwise. With reduced motion it changes at once.
//
// The movement is drawn frame by frame: while the colours change, the
// .theme-switching class takes every other CSS transition away (rail.css).
const phaseMs = parseFloat(motion.phase);
const hoverMs = parseFloat(motion.instant);
const settleMs = parseFloat(motion.base);
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

// Desktop QA only (a program built for it has ResetDesktopQA): a spec holds the
// mark at one moment of a change to look at it.
type ThemeMarkQA = {
  freeze(from: Mode, to: Mode, progress: number): void;
  release(): void;
};

export function ThemeMark() {
  const { pref, mode } = useAppearance();
  const { message } = AntApp.useApp();
  const lit = useRef<SVGPathElement>(null);
  const shade = useRef<SVGPathElement>(null);
  const ring = useRef<SVGCircleElement>(null);
  const rays = useRef<SVGGElement>(null);
  // Where the mark is, which a change in mid-movement starts from.
  const now = useRef(restState(mode));
  const frame = useRef(0);
  // A change of mode is under way: the pointer coming or going leaves it be.
  const switching = useRef(false);
  const held = useRef(false);

  const paint = (s: MarkState) => {
    const shape = markShape(s);
    lit.current?.setAttribute("d", shape.lit);
    shade.current?.setAttribute("d", shape.shade);
    ring.current?.setAttribute("r", String(shape.radius));
    shape.rays.forEach((ray, k) => {
      const line = rays.current?.children[k];
      if (!line) return;
      line.setAttribute("visibility", ray ? "visible" : "hidden");
      if (ray)
        for (const [name, value] of Object.entries(ray))
          line.setAttribute(name, String(value));
    });
  };
  const draw = (s: MarkState) => {
    now.current = s;
    if (!held.current) paint(s);
  };
  // `at` gives the mark for a share, 0 to 1, of the time `ms`.
  const move = (at: (k: number) => MarkState, ms: number) => {
    cancelAnimationFrame(frame.current);
    const end = () => {
      draw(at(1));
      switching.current = false;
    };
    if (reducedMotion.matches) return end();
    const start = performance.now();
    const step = (time: number) => {
      // A frame's time can be a little before the moment it was asked for.
      const k = Math.max(0, (time - start) / ms);
      if (k >= 1) return end();
      draw(at(k));
      frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  };

  useLayoutEffect(() => paint(now.current), []);
  // Any change of mode (a click, the settings page, Windows) moves the mark.
  const shown = useRef(mode);
  useLayoutEffect(() => {
    if (shown.current === mode) return;
    shown.current = mode;
    switching.current = true;
    const from = now.current;
    move((k) => transition(from, mode, k), phaseMs);
  }, [mode]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  useEffect(() => {
    if (!window.go?.main?.App?.ResetDesktopQA) return;
    const win = window as unknown as { __themeMarkQA?: ThemeMarkQA };
    win.__themeMarkQA = {
      freeze(from, to, progress) {
        held.current = true;
        paint(transition(from, to, progress));
      },
      release() {
        held.current = false;
        paint(now.current);
      },
    };
    return () => {
      delete win.__themeMarkQA;
    };
  }, []);

  const lean = (to: MarkState, ms: number) => {
    if (switching.current) return;
    const from = now.current;
    move((k) => blend(from, to, ease(k)), ms);
  };
  const next: Mode = mode === "dark" ? "light" : "dark";
  const label = t(
    next === "light" ? "shell.appearance.toLight" : "shell.appearance.toDark",
  );
  const toggle = () =>
    setAppearance(next).catch((e) =>
      message.error(
        `${t("shell.appearance.failed")}: ${e instanceof Error ? e.message : e}`,
      ),
    );
  return (
    <Tooltip
      placement="right"
      title={
        <>
          {label}
          {pref === "system" && (
            <span className="rail-mark-note">
              {t("shell.appearance.following")}
            </span>
          )}
        </>
      }
    >
      <button
        type="button"
        className="rail-mark"
        aria-label={label}
        onClick={toggle}
        onPointerEnter={() => lean(leanState(mode), hoverMs)}
        onPointerLeave={() => lean(restState(mode), settleMs)}
      >
        <svg viewBox="0 0 28 28" aria-hidden="true">
          <path ref={shade} className="rail-mark-shade" />
          <path ref={lit} className="rail-mark-lit" />
          <circle ref={ring} cx="14" cy="14" />
          <g ref={rays}>
            {restState(mode).rays.map((_, k) => (
              <line key={k} className="rail-mark-ray" />
            ))}
          </g>
        </svg>
      </button>
    </Tooltip>
  );
}

/**
 * Appearance item of the 使用偏好 block of the settings page: the way back to
 * following Windows (no panel of its own, its heading one level below the
 * block's).
 */
export function AppearancePanel() {
  const { pref, mode } = useAppearance();
  const { message } = AntApp.useApp();
  const choose = (next: AppearancePref) => {
    if (next === pref) return;
    setAppearance(next).catch((e) =>
      message.error(
        `${t("shell.appearance.failed")}: ${e instanceof Error ? e.message : e}`,
      ),
    );
  };
  return (
    <div className="prefs-item appearance-panel">
      <div className="panel-heading">
        <h3 id="appearance-heading">
          <span className="anticon" aria-hidden="true">
            <svg viewBox="0 0 28 28" width="1em" height="1em">
              <circle
                cx="14"
                cy="14"
                r={moonRadius}
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
              />
              <path
                d={`M14 1.5A${moonRadius} ${moonRadius} 0 0 ${mode === "dark" ? 1 : 0} 14 26.5${terminator(0, moonRadius)}`}
                fill="currentColor"
              />
            </svg>
          </span>{" "}
          {t("shell.appearance.label")}
        </h3>
      </div>
      <div role="radiogroup" aria-labelledby="appearance-heading">
        <Radio.Group
          optionType="button"
          value={pref}
          onChange={(e) => choose(e.target.value as AppearancePref)}
          options={(["system", "light", "dark"] as const).map((v) => ({
            value: v,
            label: t(`shell.appearance.${v}`),
          }))}
        />
      </div>
      <p className="hint">{t("shell.appearance.hint")}</p>
    </div>
  );
}
