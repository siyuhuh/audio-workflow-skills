import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type {
  AccentColor,
  AppLocale,
  HomeLook,
  MediaSearchSource,
  StorageStatus,
  ThemeMode,
  TvLinkStatus,
  UvrDetectionResult,
  LyricsModelName,
  LyricsModelsStatus,
  AccountSite,
  BrowserProfiles,
  SignInStatus,
  YoutubeSignInStatus
} from "../../shared/types";
import { HOME_LOOKS, MEDIA_SEARCH_SOURCES } from "../../shared/types";
import { motionDuration, motionEase } from "../lib/motion";
import type { Translator } from "../lib/types";
import { SUPPORTED_LOCALES } from "../i18n";
import { Icon } from "./ui/Icon";
import { SettingsChoices, SettingsSection } from "./SettingsSection";
import { TvLinkSection } from "./TvLinkSection";
import { StorageSection } from "./StorageSection";
import { LyricsModelSection } from "./LyricsModelSection";
import { YoutubeAccountSection } from "./YoutubeAccountSection";

const THEME_MODES: readonly ThemeMode[] = ["system", "light", "dark"] as const;
const ACCENT_COLORS: readonly AccentColor[] = ["sage", "slate", "ink", "clay"] as const;

const HF_TOKEN_DOCS_URL = "https://huggingface.co/settings/tokens";
/**
 * Best-known mirror for users in mainland China where `huggingface.co` is
 * unreachable without a VPN. Filled into the HF endpoint field by the
 * "Use China mirror" preset button.
 */
const HF_MIRROR_CHINA = "https://hf-mirror.com";
const HF_MIRROR_DOCS_URL = "https://hf-mirror.com/";
const UVR_MODELS_DOCS_URL = "https://github.com/Anjok07/ultimatevocalremovergui#download-the-application";

/** DOM id used by `App.tsx` to scroll/focus the HF token field after a toast action. */
export const HF_TOKEN_FIELD_ID = "settings-hf-token-input";
/** DOM id used by `App.tsx` to scroll/focus the separator-model-dir field after a toast action. */
export const SEPARATOR_MODEL_DIR_FIELD_ID = "settings-separator-model-dir-input";

interface SettingsPanelProps {
  open: boolean;
  onClose: () => void;
  themeMode: ThemeMode;
  accentColor: AccentColor;
  locale: AppLocale;
  hfToken: string | null;
  hfEndpoint: string | null;
  separatorModelDir: string | null;
  homeLook: HomeLook;
  onHomeLookChange: (look: HomeLook) => void | Promise<void>;
  searchSources: MediaSearchSource[];
  /** The TV song server and the TV, asked again every few seconds while the panel is open. */
  loadTvLink: () => Promise<TvLinkStatus>;
  setOpenAtLogin?: (on: boolean) => Promise<boolean | null>;
  /** What the library and the TV's caches weigh, asked again every few seconds while the panel is open. */
  loadStorage: () => Promise<StorageStatus>;
  setMvCacheLimit?: (megabytes: number) => Promise<StorageStatus>;
  clearTvCache?: () => Promise<StorageStatus>;
  loadLyricsModels?: () => Promise<LyricsModelsStatus>;
  chooseLyricsModel?: (name: LyricsModelName) => Promise<LyricsModelsStatus>;
  cancelLyricsModelDownload?: (name: LyricsModelName) => Promise<LyricsModelsStatus>;
  loadYoutubeSignIn?: () => Promise<YoutubeSignInStatus>;
  signInToYoutube?: () => Promise<YoutubeSignInStatus>;
  signOutOfYoutube?: () => Promise<YoutubeSignInStatus>;
  cancelYoutubeSignIn?: () => Promise<YoutubeSignInStatus>;
  loadBilibiliSignIn?: () => Promise<SignInStatus>;
  signInToBilibili?: () => Promise<SignInStatus>;
  signOutOfBilibili?: () => Promise<SignInStatus>;
  /** Signing a site in with a profile of the person's own browser. */
  browserProfiles?: () => Promise<BrowserProfiles>;
  useBrowserProfile?: (site: AccountSite, browser: string, dir: string) => Promise<SignInStatus>;
  signInInBrowserProfile?: (site: AccountSite) => Promise<SignInStatus>;
  cancelBrowserProfileSignIn?: (site: AccountSite) => Promise<SignInStatus>;
  readBrowserProfileAgain?: (site: AccountSite) => Promise<SignInStatus>;
  openFullDiskAccess?: () => Promise<void>;
  /** Opens the first-run setup again (absent where the app cannot run it, as in a browser). */
  onRunSetup?: () => void;
  onSearchSourcesChange: (sources: MediaSearchSource[]) => void | Promise<void>;
  /** Whether a song's recognised lyrics are looked up in the public catalogue of synced lyrics. */
  lyricsCatalogue: boolean;
  onLyricsCatalogueChange: (on: boolean) => void | Promise<void>;
  /** Backing tracks that keep harmonies (the slower separation model). */
  keepBackingVocals: boolean;
  onKeepBackingVocalsChange: (on: boolean) => void | Promise<void>;
  uvrDetection: UvrDetectionResult | null;
  onThemeModeChange: (themeMode: ThemeMode) => void | Promise<void>;
  onAccentColorChange: (accentColor: AccentColor) => void | Promise<void>;
  onLocaleChange: (locale: AppLocale) => void | Promise<void>;
  onHfTokenChange: (token: string | null) => void | Promise<void>;
  onHfEndpointChange: (endpoint: string | null) => void | Promise<void>;
  onSeparatorModelDirChange: (dir: string | null) => void | Promise<void>;
  /** Open the OS folder picker; resolves to the chosen path or `null`. */
  onPickFolder?: () => Promise<string | null>;
  /** Re-run UVR detection and return the latest payload. */
  onRedetectUvr?: () => Promise<UvrDetectionResult | null>;
  t: Translator;
}

/**
 * Mask everything but the first 4 / last 4 chars of the token preview shown
 * in Settings. Avoids leaking the secret in screenshots / screen recordings.
 */
function previewToken(token: string | null): string {
  if (!token) {
    return "";
  }
  const trimmed = token.trim();
  if (trimmed.length <= 8) {
    return trimmed.replace(/./g, "•");
  }
  return `${trimmed.slice(0, 4)}${"•".repeat(8)}${trimmed.slice(-4)}`;
}

export function SettingsPanel({
  open,
  onClose,
  themeMode,
  accentColor,
  locale,
  hfToken,
  hfEndpoint,
  separatorModelDir,
  homeLook,
  onHomeLookChange,
  searchSources,
  onSearchSourcesChange,
  lyricsCatalogue,
  onLyricsCatalogueChange,
  keepBackingVocals,
  onKeepBackingVocalsChange,
  loadTvLink,
  setOpenAtLogin,
  loadStorage,
  setMvCacheLimit,
  clearTvCache,
  loadLyricsModels,
  chooseLyricsModel,
  cancelLyricsModelDownload,
  loadYoutubeSignIn,
  signInToYoutube,
  signOutOfYoutube,
  cancelYoutubeSignIn,
  loadBilibiliSignIn,
  signInToBilibili,
  signOutOfBilibili,
  browserProfiles,
  useBrowserProfile,
  signInInBrowserProfile,
  cancelBrowserProfileSignIn,
  readBrowserProfileAgain,
  openFullDiskAccess,
  onRunSetup,
  uvrDetection,
  onThemeModeChange,
  onAccentColorChange,
  onLocaleChange,
  onHfTokenChange,
  onHfEndpointChange,
  onSeparatorModelDirChange,
  onPickFolder,
  onRedetectUvr,
  t
}: SettingsPanelProps) {
  // Local input state lets the user type/edit without firing a save on every
  // keystroke. We sync from props when the drawer opens or when the upstream
  // value changes (e.g. external clear) and only persist on the explicit
  // Save / Clear buttons.
  const [tokenDraft, setTokenDraft] = useState(hfToken ?? "");
  const [endpointDraft, setEndpointDraft] = useState(hfEndpoint ?? "");
  const [modelDirDraft, setModelDirDraft] = useState(separatorModelDir ?? "");
  const [redetecting, setRedetecting] = useState(false);
  useEffect(() => {
    if (open) {
      setTokenDraft(hfToken ?? "");
      setEndpointDraft(hfEndpoint ?? "");
      setModelDirDraft(separatorModelDir ?? "");
    }
  }, [open, hfToken, hfEndpoint, separatorModelDir]);
  const tokenChanged = tokenDraft.trim() !== (hfToken ?? "").trim();
  const endpointChanged = endpointDraft.trim().replace(/\/+$/, "") !== (hfEndpoint ?? "").trim().replace(/\/+$/, "");
  const modelDirChanged = modelDirDraft.trim() !== (separatorModelDir ?? "").trim();
  // The separator-dir field is "auto-managed" when the path on disk matches
  // the shadow folder we materialised from a detected UVR install. Showing a
  // badge here removes the "did the app actually find UVR?" anxiety.
  const usingAutoLink =
    !!uvrDetection?.linkedDir &&
    !!separatorModelDir &&
    uvrDetection.linkedDir === separatorModelDir;

  return (
    <AnimatePresence>
      {open ? (
        <motion.aside
          key="settingsPanel"
          role="dialog"
          aria-label={t("settings:title")}
          initial={{ opacity: 0, x: 24 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 24 }}
          transition={{ duration: motionDuration.panel, ease: motionEase }}
          className="fixed inset-0 z-[60] grid grid-cols-[1fr_min(440px,94vw)]"
        >
          <div
            onClick={onClose}
            aria-hidden="true"
            className="cursor-pointer bg-black/35"
          />
          <div className="settingsPanel">
            <header className="settingsHead">
              <div>
                <p className="settingsEyebrow">{t("settings:eyebrow")}</p>
                <h2 className="settingsTitle">{t("settings:title")}</h2>
              </div>
              <button
                type="button"
                className="settingsClose"
                aria-label={t("settings:close")}
                title={t("settings:close")}
                onClick={onClose}
              >
                <Icon name="close" className="size-5" />
              </button>
            </header>

            <SettingsSection title={t("settings:appearance.title")}>
              <SettingsChoices label={t("settings:appearance.modeLabel")}>
                {THEME_MODES.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    className="settingsChoice"
                    aria-pressed={mode === themeMode}
                    onClick={() => void onThemeModeChange(mode)}
                  >
                    {t(`settings:appearance.modes.${mode}`)}
                  </button>
                ))}
              </SettingsChoices>
              <SettingsChoices label={t("settings:appearance.accentLabel")} columns={2}>
                {ACCENT_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    data-accent={color}
                    className="settingsChoice settingsChoiceStart"
                    aria-pressed={color === accentColor}
                    onClick={() => void onAccentColorChange(color)}
                  >
                    <span className="settingsSwatch" data-accent-swatch={color} aria-hidden="true" />
                    {t(`settings:appearance.accents.${color}`)}
                  </button>
                ))}
              </SettingsChoices>
              <p className="settingsSubLabel">{t("settings:appearance.homeLabel")}</p>
              <SettingsChoices label={t("settings:appearance.homeLabel")}>
                {HOME_LOOKS.map((look) => (
                  <button
                    key={look}
                    type="button"
                    className="settingsChoice"
                    aria-pressed={look === homeLook}
                    title={t(`settings:appearance.homeHints.${look}`)}
                    onClick={() => void onHomeLookChange(look)}
                  >
                    {t(`settings:appearance.homeLooks.${look}`)}
                  </button>
                ))}
              </SettingsChoices>
            </SettingsSection>

            <SettingsSection title={t("settings:language.title")}>
              <SettingsChoices label={t("common:language.label")}>
                {SUPPORTED_LOCALES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="settingsChoice"
                    aria-pressed={item === locale}
                    onClick={() => void onLocaleChange(item)}
                  >
                    {item === "en" ? t("common:language.english") : t("common:language.chinese")}
                  </button>
                ))}
              </SettingsChoices>
            </SettingsSection>

            <SettingsSection title={t("settings:searchSources.title")}>
              <SettingsChoices label={t("settings:searchSources.title")}>
                {MEDIA_SEARCH_SOURCES.map((source) => {
                  const selected = searchSources.includes(source);
                  // A search needs somewhere to look: the last source stays on.
                  const last = selected && searchSources.length === 1;
                  return (
                    <button
                      key={source}
                      type="button"
                      className="settingsChoice"
                      aria-pressed={selected}
                      disabled={last}
                      title={last ? t("settings:searchSources.keepOne") : undefined}
                      onClick={() =>
                        void onSearchSourcesChange(
                          selected ? searchSources.filter((item) => item !== source) : [...searchSources, source]
                        )
                      }
                    >
                      {source === "bilibili" ? "Bilibili" : "YouTube"}
                    </button>
                  );
                })}
              </SettingsChoices>
            </SettingsSection>

            <YoutubeAccountSection
              open={open}
              loadStatus={loadYoutubeSignIn}
              signIn={signInToYoutube}
              signOut={signOutOfYoutube}
              cancel={cancelYoutubeSignIn}
              profiles={browserProfiles}
              useProfile={useBrowserProfile ? (browser, dir) => useBrowserProfile("youtube", browser, dir) : undefined}
              signInInProfile={signInInBrowserProfile ? () => signInInBrowserProfile("youtube") : undefined}
              stopProfileSignIn={cancelBrowserProfileSignIn ? () => cancelBrowserProfileSignIn("youtube") : undefined}
              readAgain={readBrowserProfileAgain ? () => readBrowserProfileAgain("youtube") : undefined}
              openFullDiskAccess={openFullDiskAccess}
              t={t}
            />

            <YoutubeAccountSection
              site="bilibili"
              open={open}
              loadStatus={loadBilibiliSignIn}
              signIn={signInToBilibili}
              signOut={signOutOfBilibili}
              profiles={browserProfiles}
              useProfile={useBrowserProfile ? (browser, dir) => useBrowserProfile("bilibili", browser, dir) : undefined}
              signInInProfile={signInInBrowserProfile ? () => signInInBrowserProfile("bilibili") : undefined}
              stopProfileSignIn={cancelBrowserProfileSignIn ? () => cancelBrowserProfileSignIn("bilibili") : undefined}
              readAgain={readBrowserProfileAgain ? () => readBrowserProfileAgain("bilibili") : undefined}
              openFullDiskAccess={openFullDiskAccess}
              t={t}
            />

            <SettingsSection
              title={t("settings:lyricsCatalogue.title")}
              description={t("settings:lyricsCatalogue.description")}
            >
              <SettingsChoices label={t("settings:lyricsCatalogue.title")}>
                {[true, false].map((on) => (
                  <button
                    key={String(on)}
                    type="button"
                    className="settingsChoice"
                    aria-pressed={lyricsCatalogue === on}
                    onClick={() => void onLyricsCatalogueChange(on)}
                  >
                    {t(on ? "settings:lyricsCatalogue.on" : "settings:lyricsCatalogue.off")}
                  </button>
                ))}
              </SettingsChoices>
            </SettingsSection>

            <LyricsModelSection
              open={open}
              loadStatus={loadLyricsModels}
              choose={chooseLyricsModel}
              cancel={cancelLyricsModelDownload}
              t={t}
            />

            {uvrDetection?.keepBackingAvailable ? (
              <SettingsSection title={t("settings:separation.title")} description={t("settings:separation.note")}>
                <SettingsChoices label={t("settings:separation.title")}>
                  {[false, true].map((on) => (
                    <button
                      key={String(on)}
                      type="button"
                      className="settingsChoice"
                      aria-pressed={keepBackingVocals === on}
                      onClick={() => void onKeepBackingVocalsChange(on)}
                    >
                      {t(on ? "settings:separation.keep" : "settings:separation.remove")}
                    </button>
                  ))}
                </SettingsChoices>
              </SettingsSection>
            ) : null}

            <TvLinkSection open={open} loadStatus={loadTvLink} setOpenAtLogin={setOpenAtLogin} t={t} />

            <StorageSection
              open={open}
              loadStatus={loadStorage}
              setMvCacheLimit={setMvCacheLimit}
              clearTvCache={clearTvCache}
              t={t}
            />

            {/* Rarely needed (2026-10-07: "HF token, mirror and model dir go to Advanced only"), folded. */}
            <details className="settingsAdvanced">
              <summary>{t("settings:advanced.title")}</summary>
            <SettingsSection id="settings-hf-token" title={t("settings:hf.title")} description={t("settings:hf.description")}>
              <label className="settingsField" htmlFor={HF_TOKEN_FIELD_ID}>
                <span className="settingsFieldLabel">{t("settings:hf.fieldLabel")}</span>
                <input
                  id={HF_TOKEN_FIELD_ID}
                  className="settingsInput"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t("settings:hf.placeholder")}
                  value={tokenDraft}
                  onChange={(event) => setTokenDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && tokenChanged) {
                      event.preventDefault();
                      void onHfTokenChange(tokenDraft.trim() || null);
                    }
                  }}
                />
              </label>
              <p className="settingsNote">
                {hfToken ? t("settings:hf.currentToken", { preview: previewToken(hfToken) }) : t("settings:hf.notSet")}
              </p>
              <div className="settingsActions">
                <button
                  type="button"
                  className="settingsAction"
                  disabled={!tokenChanged}
                  onClick={() => void onHfTokenChange(tokenDraft.trim() || null)}
                >
                  {t("settings:hf.save")}
                </button>
                {hfToken ? (
                  <button
                    type="button"
                    className="settingsAction"
                    onClick={() => {
                      setTokenDraft("");
                      void onHfTokenChange(null);
                    }}
                  >
                    {t("settings:hf.clear")}
                  </button>
                ) : null}
                <a className="settingsAction settingsLink" href={HF_TOKEN_DOCS_URL} target="_blank" rel="noreferrer">
                  {t("settings:hf.helpLink")}
                </a>
              </div>
            </SettingsSection>

            <SettingsSection
              id="settings-hf-endpoint"
              title={t("settings:endpoint.title")}
              description={t("settings:endpoint.description")}
            >
              <label className="settingsField" htmlFor="settings-hf-endpoint-input">
                <span className="settingsFieldLabel">{t("settings:endpoint.fieldLabel")}</span>
                <input
                  id="settings-hf-endpoint-input"
                  className="settingsInput"
                  type="text"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t("settings:endpoint.placeholder")}
                  value={endpointDraft}
                  onChange={(event) => setEndpointDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && endpointChanged) {
                      event.preventDefault();
                      void onHfEndpointChange(endpointDraft.trim() || null);
                    }
                  }}
                />
              </label>
              <p className="settingsNote">
                {hfEndpoint ? t("settings:endpoint.current", { endpoint: hfEndpoint }) : t("settings:endpoint.notSet")}
              </p>
              <div className="settingsActions">
                <button
                  type="button"
                  className="settingsAction"
                  disabled={!endpointChanged}
                  onClick={() => void onHfEndpointChange(endpointDraft.trim() || null)}
                >
                  {t("settings:endpoint.save")}
                </button>
                <button
                  type="button"
                  className="settingsAction"
                  disabled={hfEndpoint === HF_MIRROR_CHINA && endpointDraft === HF_MIRROR_CHINA}
                  onClick={() => {
                    setEndpointDraft(HF_MIRROR_CHINA);
                    void onHfEndpointChange(HF_MIRROR_CHINA);
                  }}
                >
                  {t("settings:endpoint.useChinaMirror")}
                </button>
                {hfEndpoint ? (
                  <button
                    type="button"
                    className="settingsAction"
                    onClick={() => {
                      setEndpointDraft("");
                      void onHfEndpointChange(null);
                    }}
                  >
                    {t("settings:endpoint.clear")}
                  </button>
                ) : null}
                <a className="settingsAction settingsLink" href={HF_MIRROR_DOCS_URL} target="_blank" rel="noreferrer">
                  {t("settings:endpoint.helpLink")}
                </a>
              </div>
            </SettingsSection>

            <SettingsSection
              id="settings-separator-model-dir"
              title={t("settings:separator.title")}
              description={t("settings:separator.description")}
            >
              {usingAutoLink ? (
                <p className="settingsNote" title={uvrDetection?.uvrRoot ?? undefined}>
                  <span className="settingsTag">
                    {t("settings:separator.autoBadge", { count: uvrDetection?.modelCount ?? 0 })}
                  </span>
                  {t("settings:separator.autoBody", {
                    count: uvrDetection?.modelCount ?? 0,
                    model: uvrDetection?.preferredModel ?? "—"
                  })}
                </p>
              ) : null}
              <label className="settingsField" htmlFor={SEPARATOR_MODEL_DIR_FIELD_ID}>
                <span className="settingsFieldLabel">{t("settings:separator.fieldLabel")}</span>
                <input
                  id={SEPARATOR_MODEL_DIR_FIELD_ID}
                  className="settingsInput"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t("settings:separator.placeholder")}
                  value={modelDirDraft}
                  onChange={(event) => setModelDirDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && modelDirChanged) {
                      event.preventDefault();
                      void onSeparatorModelDirChange(modelDirDraft.trim() || null);
                    }
                  }}
                />
              </label>
              <p className="settingsNote">
                {separatorModelDir
                  ? t("settings:separator.current", { dir: separatorModelDir })
                  : t("settings:separator.notSet")}
              </p>
              <div className="settingsActions">
                {onPickFolder ? (
                  <button
                    type="button"
                    className="settingsAction"
                    onClick={async () => {
                      const picked = await onPickFolder();
                      if (picked) {
                        setModelDirDraft(picked);
                        void onSeparatorModelDirChange(picked);
                      }
                    }}
                  >
                    {t("settings:separator.browse")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="settingsAction"
                  disabled={!modelDirChanged}
                  onClick={() => void onSeparatorModelDirChange(modelDirDraft.trim() || null)}
                >
                  {t("settings:separator.save")}
                </button>
                {separatorModelDir ? (
                  <button
                    type="button"
                    className="settingsAction"
                    onClick={() => {
                      setModelDirDraft("");
                      void onSeparatorModelDirChange(null);
                    }}
                  >
                    {t("settings:separator.clear")}
                  </button>
                ) : null}
                {onRedetectUvr ? (
                  <button
                    type="button"
                    className="settingsAction"
                    disabled={redetecting}
                    onClick={async () => {
                      setRedetecting(true);
                      try {
                        await onRedetectUvr();
                      } finally {
                        setRedetecting(false);
                      }
                    }}
                  >
                    {redetecting ? t("settings:separator.redetecting") : t("settings:separator.redetectUvr")}
                  </button>
                ) : null}
                <a className="settingsAction settingsLink" href={UVR_MODELS_DOCS_URL} target="_blank" rel="noreferrer">
                  {t("settings:separator.helpLink")}
                </a>
              </div>
            </SettingsSection>
            </details>

            {onRunSetup ? (
              <SettingsSection title={t("settings:setupAgain.title")}>
                <div className="settingsActions">
                  <button type="button" className="settingsAction" onClick={onRunSetup}>
                    {t("settings:setupAgain.action")}
                  </button>
                </div>
              </SettingsSection>
            ) : null}
          </div>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}
