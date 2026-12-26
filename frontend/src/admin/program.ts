// What the ledger knows of the program a hosted customer holds. A licence file
// with video lines is refused by a program older than HostedSource.videoSince,
// so the customer page looks at it before one is sent.
import type { Customer } from "./types";

type Delivered = Pick<Customer, "deliveries">;

// Three-part version numbers, compared part by part: 0.9.19 is above 0.9.4.
export function versionBelow(a: string, b: string) {
  return a.localeCompare(b, "en", { numeric: true }) < 0;
}

/** The newest program in a package made for this customer; "" = none yet. */
export function recordedProgram(c: Delivered) {
  return c.deliveries.reduce(
    (newest, d) =>
      !newest || versionBelow(newest, d.version) ? d.version : newest,
    "",
  );
}

/** The recorded program when it is older than since, else "". The customer may
 * have updated it since: it is what was delivered, not what runs. */
export function olderRecordedProgram(c: Delivered, since: string) {
  const recorded = recordedProgram(c);
  return recorded && versionBelow(recorded, since) ? recorded : "";
}
