// 外部工具连接 (0.9.17): the pure parts of the settings panel and of the
// “外部工具” tags. The settings themselves are core.MCPSettings.
import type { MessageKey } from "./i18n";

export type MCPSettings = {
  /** The user's own build; anywhere else the panel is not shown. */
  available: boolean;
  enabled: boolean;
  /** off, running, portInUse or error; error is the text for the last two. */
  state: string;
  error?: string;
  port: number;
  hasToken: boolean;
  /** Changes with the token; says nothing about it. */
  tokenRev: string;
  folders: string[];
  maxImagesPerRequest: number;
  dailyLimit: number;
  usedToday: number;
  /** Every generation waits for the user (ExternalConfirm.tsx). */
  confirm: boolean;
};

export type Range = { min: number; max: number };
// The same bounds as internal/core/mcp_settings.go, which checks them again.
export const PORT_RANGE: Range = { min: 1024, max: 65535 };
export const PER_REQUEST_RANGE: Range = { min: 1, max: 20 };
export const DAILY_RANGE: Range = { min: 1, max: 500 };

export function inRange(value: number | null, { min, max }: Range): boolean {
  return (
    value !== null && Number.isInteger(value) && value >= min && value <= max
  );
}

export function mcpAddress(port: number): string {
  return `http://127.0.0.1:${port}/mcp`;
}

/** The one PowerShell line that adds this program to Claude Code (spec §7). */
export function connectCommand(port: number, token: string): string {
  return `claude mcp add --transport http --scope user image-workbench ${mcpAddress(port)} --header "Authorization: Bearer ${token}"`;
}

/** Claude Code refuses to add a name twice: a new port or token needs this first. */
export const REMOVE_COMMAND = "claude mcp remove --scope user image-workbench";

const states: Record<
  string,
  { color: "default" | "success" | "error"; label: MessageKey }
> = {
  off: { color: "default", label: "externalTools.state.off" },
  running: { color: "success", label: "externalTools.state.running" },
  portInUse: { color: "error", label: "externalTools.state.portInUse" },
  error: { color: "error", label: "externalTools.state.error" },
};
/** An unknown state reads as a failure: never as running or switched off. */
export function stateView(state: string) {
  return states[state] ?? states.error;
}

/** A task or image an external tool asked for (Task.origin, Asset.origin). */
export function isExternal(v: { origin?: string }): boolean {
  return v.origin === "mcp";
}
