import { test, expect } from "@playwright/test";
import {
  ARM_MS,
  pendingKey,
  shownRequest,
  TYPING_QUIET_MS,
  typingWait,
  wantsDialog,
  type MCPPendingRequest,
} from "../src/externalConfirmHelpers";

const request = (requestID: string, rev: string) =>
  ({ requestID, rev }) as MCPPendingRequest;

test("the dialog comes up for what was not put aside, and only for that", () => {
  const a = request("a", "1");
  const b = request("b", "2");
  const aside = new Set([pendingKey(a)]);
  expect(wantsDialog([], new Set())).toBe(false);
  expect(wantsDialog([a], new Set())).toBe(true);
  expect(wantsDialog([a], aside)).toBe(false);
  // A new one brings it back.
  expect(wantsDialog([a, b], aside)).toBe(true);
  // The same requestID asked again (after a restart) is a new question.
  expect(wantsDialog([request("a", "3")], aside)).toBe(true);
});

test("a new request is not hidden behind one that was put aside", () => {
  const a = request("a", "1");
  const b = request("b", "2");
  const c = request("c", "3");
  expect(shownRequest([a, b], new Set())).toBe(a);
  expect(shownRequest([a, b, c], new Set([pendingKey(a)]))).toBe(b);
  expect(shownRequest([a, b], new Set(["1", "2"]))).toBe(a);
  expect(shownRequest([], new Set())).toBeUndefined();
});

test("it waits while the user types in a field, and not otherwise", () => {
  expect(typingWait(1000, 1000, true)).toBe(TYPING_QUIET_MS);
  expect(typingWait(1000, 1400, true)).toBe(TYPING_QUIET_MS - 400);
  expect(typingWait(1000, 1000 + TYPING_QUIET_MS, true)).toBe(0);
  expect(typingWait(1000, 1000, false)).toBe(0);
  expect(typingWait(0, 5_000_000, true)).toBe(0);
});

test("a double click cannot reach the next request", () => {
  // Windows' default double-click time is 500 ms.
  expect(ARM_MS).toBeGreaterThan(500);
});
