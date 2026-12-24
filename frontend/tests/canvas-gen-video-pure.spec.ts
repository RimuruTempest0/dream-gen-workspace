import { expect, test } from "@playwright/test";
import type { ClipState } from "../src/api";
import { cardState } from "../src/canvas/genVideoState";

/** The text table is not read: a sentence is its key and what goes into it. */
const say = ((key: string, params?: object) =>
  params ? `${key}${JSON.stringify(params)}` : key) as unknown as Parameters<
  typeof cardState
>[1];
const read = (s: Partial<ClipState>) =>
  cardState(
    { requestID: "r", state: "failed", watching: false, resends: 0, ...s },
    say,
  );

test("an unknown result stays unknown when the resend does not go through", () => {
  // The resend was refused, or the program closed before it went out. Both say
  // nothing was charged, about the resend only.
  for (const why of ["refused (400)", "not sent: the program closed"]) {
    const state = read({ resends: 1, error: why, lastUnknown: "no reply" });
    expect(state.state).toBe("unknown");
    expect(state.mayBeCharged).toBe(true);
    expect(state.error).toBe(
      `genVideo.resendFailed${JSON.stringify({ first: "no reply", why })}`,
    );
  }
});

test("a request that only failed is failed, and nothing is said to be charged", () => {
  const state = read({ error: "refused (400)" });
  expect(state).toMatchObject({ state: "failed", error: "refused (400)" });
  expect(state.mayBeCharged).toBeUndefined();
  expect(state.recover).toBeUndefined();
});

test("while a resend or a lost attempt is still asked about, the card waits", () => {
  const state = read({
    watching: true,
    resends: 1,
    error: "refused (400)",
    lastUnknown: "too long",
  });
  expect(state.state).toBe("waiting");
  expect(state.stage).toBe('genVideo.stage.resent{"n":1}');
});

test("a download that failed: free to fetch again, and said while another attempt is asked about", () => {
  const over = read({
    stage: "downloadFailed",
    error: "HTTP 404",
    resends: 1,
    lastUnknown: "too long",
  });
  expect(over).toMatchObject({ state: "failed", error: "HTTP 404" });
  expect(over.recover?.label).toBe("genVideo.recover.label");

  const still = read({
    stage: "downloadFailed",
    watching: true,
    resends: 1,
    lastUnknown: "too long",
  });
  expect(still.state).toBe("waiting");
  expect(still.stage).toBe("genVideo.stage.unsaved");
});

test("an unknown result and a finished video are said as they are", () => {
  expect(read({ state: "unknown", error: "no reply" })).toMatchObject({
    state: "unknown",
    mayBeCharged: true,
    error: "no reply",
  });
  expect(
    read({ state: "done", clipID: "c1", clipIDs: ["c1", "c2"] }),
  ).toMatchObject({ state: "done", results: ["c1", "c2"] });
});
