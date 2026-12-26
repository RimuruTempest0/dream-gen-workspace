// 外部工具连接: the pure parts of “ask before each generation”. What waits is
// core.MCPPendingRequest; the core sends nothing without AnswerMCPRequest.

export type MCPPendingRequest = {
  requestID: string;
  /** New for every content shown; the answer names it. */
  rev: string;
  createdAt: string;
  /** One image of an earlier batch is to be generated again. */
  retry: boolean;
  /** That image is paused, not finished. */
  resume: boolean;
  /** An earlier attempt at it may have been paid for already. */
  mayChargeTwice: boolean;
  prompts: string[];
  countPerPrompt: number;
  images: number;
  serviceName: string;
  model: string;
  size: string;
  quality: string;
  referenceIDs: string[];
  projectName: string;
  /** null without records of this model and size. */
  secondsPerImage: number | null;
  /** Of all the images; null without price data. */
  cost: number | null;
  costUnit: string;
  usedToday: number;
  dailyLimit: number;
};

/** One request as shown; the same requestID with other content is another. */
export function pendingKey(p: MCPPendingRequest): string {
  return p.rev;
}

/**
 * Whether the dialog should come up by itself: something waits that the user has
 * not put aside (“later” or Esc). The button in the rail opens it in any case.
 */
export function wantsDialog(
  pending: readonly MCPPendingRequest[],
  putAside: ReadonlySet<string>,
): boolean {
  return pending.some((p) => !putAside.has(pendingKey(p)));
}

/**
 * The request to show: the oldest that was not put aside, so a new one is never
 * hidden behind an old one; when all were put aside, the oldest.
 */
export function shownRequest(
  pending: readonly MCPPendingRequest[],
  putAside: ReadonlySet<string>,
): MCPPendingRequest | undefined {
  return pending.find((p) => !putAside.has(pendingKey(p))) ?? pending[0];
}

/** The dialog waits this long after the last key before it takes the focus. */
export const TYPING_QUIET_MS = 1500;
/**
 * The yes and no of a request that has just appeared do nothing for this long, so
 * a double click on one never answers the next.
 */
export const ARM_MS = 700;

/** Milliseconds still to wait before the dialog may open; 0 when it may. */
export function typingWait(
  lastKeyAt: number,
  now: number,
  inTextField: boolean,
): number {
  if (!inTextField) return 0;
  return Math.max(0, lastKeyAt + TYPING_QUIET_MS - now);
}
