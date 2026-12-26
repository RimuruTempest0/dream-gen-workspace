import { useEffect } from "react";
import { App as AntApp } from "antd";
import { call } from "./api";
import { t } from "./i18n";

/**
 * Before a newer program first opens the data folder it copies the database and
 * the keys. When that failed, the program says so once: the backend hands the
 * sentence out once, and it stays on screen until it is closed.
 */
export function useUpgradeCopyNotice() {
  const { notification } = AntApp.useApp();
  useEffect(() => {
    void call<string>("TakeStartupNotice")
      .then((text) => {
        if (text)
          notification.warning({
            key: "upgrade-copy",
            message: t("shell.upgradeCopy.title"),
            description: text,
            duration: 0,
          });
      })
      .catch(() => {});
  }, []);
}
