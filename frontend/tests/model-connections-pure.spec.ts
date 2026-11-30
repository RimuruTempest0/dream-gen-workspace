import { test, expect } from "@playwright/test";
import {
  DEFAULT_MODEL_TAB,
  MODEL_CONNECTION_TABS,
  resolveVideoTabMode,
} from "../src/modelConnections";

test("MODEL_CONNECTION_TABS defines llm, image, video order and defaults to llm", () => {
  expect(MODEL_CONNECTION_TABS).toEqual(["llm", "image", "video"]);
  expect(DEFAULT_MODEL_TAB).toBe("llm");
});

test("resolveVideoTabMode returns editable, readonly, or unavailable based on customer and hasVideoLines", () => {
  expect(resolveVideoTabMode(false, false)).toBe("editable");
  expect(resolveVideoTabMode(false, true)).toBe("editable");
  expect(resolveVideoTabMode(true, true)).toBe("readonly");
  expect(resolveVideoTabMode(true, false)).toBe("unavailable");
});
