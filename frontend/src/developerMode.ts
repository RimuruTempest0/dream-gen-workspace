import { useQuery, useQueryClient } from "@tanstack/react-query";
import { call } from "./api";

// 0.9.9: 开发者模式. Every build and licence state has the switch (decision of
// 2026-12-02); it is off by default and kept by the Go core in the preferences.
export type DeveloperModeState = {
  on: boolean;
};

/** What the clip area shows about the prompt sent to the video model (see ClipPromptDetail in Go). */
export type ClipPromptDetail = {
  requestID: string;
  /** The status of the newest attempt ("preparing" while the prompt is not there yet). */
  status: string;
  prompt: string;
  negativePrompt: string;
  /** The language model that wrote the prompt; empty for a clip made before 0.9.9. */
  connection: string;
  model: string;
  reused: boolean;
  version: string;
  /** Made before 0.9.9: shows "旧写法". */
  legacy: boolean;
};

export const developerModeKey = ["developerMode"];

/** The saved state and the switch. `state` is undefined until the backend answers. */
export function useDeveloperMode() {
  const client = useQueryClient();
  const query = useQuery<DeveloperModeState>({
    queryKey: developerModeKey,
    queryFn: () => call<DeveloperModeState>("DeveloperMode"),
    refetchOnMount: "always",
  });
  return {
    state: query.data,
    /** The prompt panels show: the switch is on. */
    active: !!query.data?.on,
    setOn: async (on: boolean) => {
      const next = await call<DeveloperModeState>("SetDeveloperMode", on);
      client.setQueryData(developerModeKey, next);
      return next;
    },
  };
}

/** Reads the prompt record of a clip (a clip id or a request id). */
export const readClipPrompt = (id: string) =>
  call<ClipPromptDetail>("ClipPromptDetail", id);
