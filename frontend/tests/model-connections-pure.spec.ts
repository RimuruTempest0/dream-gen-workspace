import { test, expect } from "@playwright/test";
import {
  DEFAULT_MODEL_TAB,
  MODEL_CONNECTION_TABS,
  modelTabFromSearch,
  modelTabPath,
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

test("each model tab has a link that opens Settings on it, and the link reads back", () => {
  expect(modelTabPath("llm")).toBe("/settings?tab=llm");
  expect(modelTabPath("image")).toBe("/settings?tab=image");
  expect(modelTabPath("video")).toBe("/settings?tab=video");
  for (const tab of MODEL_CONNECTION_TABS) {
    const search = modelTabPath(tab).slice(modelTabPath(tab).indexOf("?"));
    expect(modelTabFromSearch(search)).toBe(tab);
  }
});

test("a search that names no model tab opens the default one", () => {
  expect(modelTabFromSearch("")).toBe(DEFAULT_MODEL_TAB);
  expect(modelTabFromSearch("?tab=nope")).toBe(DEFAULT_MODEL_TAB);
  expect(modelTabFromSearch("?other=video")).toBe(DEFAULT_MODEL_TAB);
});
