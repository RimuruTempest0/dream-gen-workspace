import { App as AntApp, Switch } from "antd";
import { BookOutlined, CodeOutlined, SlidersOutlined } from "@ant-design/icons";
import { useDeveloperMode } from "./developerMode";
import { LanguagePanel } from "./i18n/LanguageSwitch";
import { t } from "./i18n";
import { useOnboarding } from "./onboarding";
import { AppearancePanel } from "./ThemeMark";

/**
 * 新手指引 switch. On = 手动开 (the guide shows every time an empty canvas
 * opens, the one-time tips come once more); off = 手动关 (neither shows).
 * First use shows as on until it runs out; both the automatic and the manual
 * off show as off (it reads `show`, not `mode`).
 */
function OnboardingSwitch() {
  const { state, setEnabled } = useOnboarding();
  const { message } = AntApp.useApp();
  return (
    <div className="prefs-item onboarding-panel">
      <div className="panel-heading">
        <h3 id="onboarding-heading">
          <BookOutlined aria-hidden="true" /> {t("settings.onboarding.label")}
        </h3>
        <Switch
          aria-labelledby="onboarding-heading"
          aria-describedby="onboarding-hint"
          checked={!!state?.show}
          loading={!state}
          onChange={(on) =>
            setEnabled(on).catch((e) =>
              message.error(
                `${t("settings.onboarding.failed")}: ${e instanceof Error ? e.message : e}`,
              ),
            )
          }
        />
      </div>
      <p className="hint" id="onboarding-hint">
        {t("settings.onboarding.hint")}
      </p>
    </div>
  );
}

/**
 * 开发者模式 switch (0.9.9). Only a developer build has it: the core says whether
 * it is `available`, and a customer build draws nothing.
 */
function DeveloperSwitch() {
  const { state, setOn } = useDeveloperMode();
  const { message } = AntApp.useApp();
  if (!state?.available) return null;
  return (
    <div className="prefs-item developer-panel">
      <div className="panel-heading">
        <h3 id="developer-heading">
          <CodeOutlined aria-hidden="true" /> {t("settings.developer.label")}
        </h3>
        <Switch
          aria-labelledby="developer-heading"
          aria-describedby="developer-hint"
          checked={state.on}
          onChange={(on) =>
            setOn(on).catch((e) =>
              message.error(
                `${t("settings.developer.failed")}: ${e instanceof Error ? e.message : e}`,
              ),
            )
          }
        />
      </div>
      <p className="hint" id="developer-hint">
        {t("settings.developer.hint")}
      </p>
    </div>
  );
}

/** The 使用偏好 block at the top of the settings page: language, appearance, 新手指引, 开发者模式. */
export function PreferencesPanel() {
  return (
    <section
      className="panel preferences-panel"
      aria-labelledby="preferences-title"
    >
      <div className="panel-heading">
        <h2 id="preferences-title">
          <SlidersOutlined aria-hidden="true" /> {t("settings.prefs.title")}
        </h2>
      </div>
      <LanguagePanel />
      <AppearancePanel />
      <OnboardingSwitch />
      <DeveloperSwitch />
    </section>
  );
}
