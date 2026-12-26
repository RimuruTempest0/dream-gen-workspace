import { expect, test } from "@playwright/test";
import {
  olderRecordedProgram,
  recordedProgram,
  versionBelow,
} from "../src/admin/program";

// What the admin tool knows of the program a hosted customer holds: the
// versions of the packages made for them.

const delivered = (...versions: string[]) => ({
  deliveries: versions.map((version) => ({
    version,
    at: "",
    zip: "",
    sha256: "",
    vaultRevision: 1,
  })),
});

test("versions compare part by part, not as text", () => {
  expect(versionBelow("0.8.3", "0.9.4")).toBe(true);
  expect(versionBelow("0.9.4", "0.9.4")).toBe(false);
  expect(versionBelow("0.9.19", "0.9.4")).toBe(false);
  expect(versionBelow("0.10.0", "0.9.4")).toBe(false);
  expect(versionBelow("0.7.9", "0.7.34")).toBe(true);
});

test("the recorded program is the newest package made for the customer", () => {
  expect(recordedProgram(delivered())).toBe("");
  expect(recordedProgram(delivered("0.8.3"))).toBe("0.8.3");
  // An older version packaged again later does not take the newer one away.
  expect(recordedProgram(delivered("0.9.4", "0.9.20", "0.9.4"))).toBe("0.9.20");
});

test("a recorded program is named only when it is older than what is needed", () => {
  expect(olderRecordedProgram(delivered("0.8.3"), "0.9.4")).toBe("0.8.3");
  expect(olderRecordedProgram(delivered("0.8.3", "0.9.4"), "0.9.4")).toBe("");
  // Never packaged: the ledger does not know what they run.
  expect(olderRecordedProgram(delivered(), "0.9.4")).toBe("");
});
