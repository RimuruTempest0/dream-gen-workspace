import { test, expect } from "@playwright/test";
import {
  connectCommand,
  DAILY_RANGE,
  inRange,
  isExternal,
  mcpAddress,
  PER_REQUEST_RANGE,
  PORT_RANGE,
  REMOVE_COMMAND,
  stateView,
} from "../src/externalToolsHelpers";

test("the connect command is the one line of spec §7", () => {
  expect(connectCommand(47821, "abc123")).toBe(
    'claude mcp add --transport http --scope user image-workbench http://127.0.0.1:47821/mcp --header "Authorization: Bearer abc123"',
  );
  expect(connectCommand(50000, "t")).toContain(mcpAddress(50000));
  expect(connectCommand(47821, "abc")).not.toContain("\n");
  // The command that removes it names the same server in the same scope.
  expect(REMOVE_COMMAND).toBe("claude mcp remove --scope user image-workbench");
});

test("the ranges are those the Go core accepts", () => {
  for (const [range, min, max] of [
    [PORT_RANGE, 1024, 65535],
    [PER_REQUEST_RANGE, 1, 20],
    [DAILY_RANGE, 1, 500],
  ] as const) {
    expect(inRange(min, range)).toBe(true);
    expect(inRange(max, range)).toBe(true);
    expect(inRange(min - 1, range)).toBe(false);
    expect(inRange(max + 1, range)).toBe(false);
  }
  expect(inRange(null, PORT_RANGE)).toBe(false);
  expect(inRange(2000.5, PORT_RANGE)).toBe(false);
  expect(inRange(Number.NaN, DAILY_RANGE)).toBe(false);
});

test("each state has its words, and an unknown one never reads as fine", () => {
  expect(stateView("off")).toEqual({
    color: "default",
    label: "externalTools.state.off",
  });
  expect(stateView("running").color).toBe("success");
  expect(stateView("portInUse")).toEqual({
    color: "error",
    label: "externalTools.state.portInUse",
  });
  expect(stateView("something new")).toEqual(stateView("error"));
});

test("only origin mcp is an external tool's work", () => {
  expect(isExternal({ origin: "mcp" })).toBe(true);
  expect(isExternal({ origin: "canvas" })).toBe(false);
  expect(isExternal({})).toBe(false);
});
