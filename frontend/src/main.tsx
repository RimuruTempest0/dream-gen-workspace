import React, { useEffect, useMemo, useRef } from "react";
import ReactDOM from "react-dom/client";
import { ConfigProvider, App as AntApp } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createHashRouter, RouterProvider } from "react-router-dom";
import { installTokens, useAntdTheme } from "./tokens";
import { loadAppearance, useAppearance } from "./appearance";
import { LanguageProvider, loadLanguage, type LanguageInfo } from "./i18n";
import App from "./App";
import { markModelListsStale, notImages } from "./ui";
import "./styles.css";
import { installDropGuard } from "./canvas/fileDrop";
installTokens();
installDropGuard(window);
// A data router (not <HashRouter>), so a page can stop a navigation with
// useBlocker: the canvas editor does while it has unsaved changes.
const router = createHashRouter([{ path: "*", element: <App /> }]);
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true } },
});
function Themed({ info }: { info: LanguageInfo }) {
  const base = useAntdTheme(useAppearance().mode);
  // Text the backend wrote in the interface language (summaries, the licence
  // state) is fetched again in the new one; saved images are not.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    markModelListsStale(client);
    void client.invalidateQueries(notImages);
  }, [info.code]);
  const theme = useMemo(
    () => ({ ...base, token: { ...base.token, fontFamily: info.font } }),
    [base, info],
  );
  return (
    <ConfigProvider
      button={{ autoInsertSpace: false }}
      locale={info.antd}
      theme={theme}
    >
      <AntApp>
        {/* Not keyed on the language: a switch re-renders the page in the new
            language and keeps what is on it (typed text, open dialogs). */}
        <RouterProvider router={router} />
      </AntApp>
    </ConfigProvider>
  );
}
Promise.all([loadLanguage(), loadAppearance()]).then(([initial]) =>
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <QueryClientProvider client={client}>
        <LanguageProvider initial={initial}>
          {(_, info) => <Themed info={info} />}
        </LanguageProvider>
      </QueryClientProvider>
    </React.StrictMode>,
  ),
);
