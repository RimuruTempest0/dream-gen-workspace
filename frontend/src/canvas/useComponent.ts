// The 成片组件 for the canvas: how it stands (asked often only while it is being
// downloaded), 下载 and 取消. One of these for the whole editor, so every card
// that shows it shows the same.
import { useCallback, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App as AntApp } from "antd";
import { useI18n } from "../i18n";
import { call } from "../api";
import { canvasErrorText } from "./errors";
import type { ComponentStatus } from "./component";

const KEY = ["film-component"];

export function useFilmComponent(announce: (text: string) => void) {
  const { t } = useI18n();
  const { notification } = AntApp.useApp();
  const client = useQueryClient();
  const query = useQuery<ComponentStatus>({
    queryKey: KEY,
    queryFn: () => call<ComponentStatus>("ComponentStatus"),
    refetchInterval: (q) => (q.state.data?.stage ? 400 : false),
  });
  const { data: status, refetch } = query;
  /** Takes an answer of the program: a look that is still out is older than it. */
  const take = useCallback(
    async (next: ComponentStatus) => {
      await client.cancelQueries({ queryKey: KEY });
      client.setQueryData(KEY, next);
      return next;
    },
    [client],
  );
  const run = useCallback(
    async (method: string) => {
      try {
        await take(await call<ComponentStatus>(method));
      } catch (e) {
        notification.error({
          message: t("ui.action.failed"),
          description: canvasErrorText(e),
        });
        void refetch();
      }
    },
    [notification, refetch, t, take],
  );
  const download = useCallback(() => void run("DownloadComponent"), [run]);
  const cancel = useCallback(() => void run("CancelComponentDownload"), [run]);
  /** Asks again (the folder may have been put back by hand). */
  const again = useCallback(() => void refetch(), [refetch]);
  /** As it stands now, not as it was last drawn. */
  const look = useCallback(
    async () => take(await call<ComponentStatus>("ComponentStatus")),
    [take],
  );

  // Said once when a download that was watched has put it in place.
  const was = useRef(status);
  useEffect(() => {
    if (was.current?.stage && status?.present) announce(t("component.ready"));
    was.current = status;
  }, [status, announce, t]);

  return { status, download, cancel, look, again };
}
