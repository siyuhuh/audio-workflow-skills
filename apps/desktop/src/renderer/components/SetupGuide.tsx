import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type {
  AccountSite,
  AppLocale,
  AudioWorkflowApi,
  BrowserProfiles,
  LyricsModelName,
  LyricsModelsStatus,
  MediaSearchSource,
  ModelHostCheck,
  SetupReach,
  SignInStatus,
  YoutubeCheck,
  YoutubeSignInStatus
} from "../../shared/types";
import { SUPPORTED_LOCALES } from "../i18n";
import { motionDuration, motionEase } from "../lib/motion";
import type { Translator } from "../lib/types";
import { BrandMark } from "./BrandMark";
import { BrowserProfileChoices, pickedProfile, profileKey } from "./BrowserProfileChoices";
import { SettingsChoices } from "./SettingsSection";
import { Button } from "./ui/Button";

/**
 * The setup's version, kept in `UserSettings.setupVersion` once it is gone through or skipped. Raise
 * it when the setup asks something new that everyone who went through it should see.
 */
export const SETUP_VERSION = 1;

type Step = "youtube" | "bilibili" | "lyrics" | "done";
const STEPS: readonly Step[] = ["youtube", "bilibili", "lyrics", "done"];

/** How often the lyrics models are asked again while one downloads. */
const MODELS_POLL_MS = 1000;

type SetupApi = Pick<
  AudioWorkflowApi,
  | "setupReach"
  | "setupYoutubeCheck"
  | "setupModelHost"
  | "youtubeSignInStatus"
  | "signInToYoutube"
  | "signOutOfYoutube"
  | "cancelYoutubeSignIn"
  | "bilibiliSignInStatus"
  | "signInToBilibili"
  | "signOutOfBilibili"
  | "browserProfiles"
  | "useBrowserProfile"
  | "signInInBrowserProfile"
  | "cancelBrowserProfileSignIn"
  | "readBrowserProfileAgain"
  | "openFullDiskAccess"
  | "lyricsModels"
  | "chooseLyricsModel"
  | "cancelLyricsModelDownload"
>;

/** Only the app itself can sign in, check the network and fetch models; a browser never shows the setup. */
export function setupAvailable(api: Partial<AudioWorkflowApi>): boolean {
  return Boolean(
    api.setupReach &&
      api.setupYoutubeCheck &&
      api.setupModelHost &&
      api.youtubeSignInStatus &&
      api.signInToYoutube &&
      api.bilibiliSignInStatus &&
      api.signInToBilibili &&
      api.lyricsModels &&
      api.chooseLyricsModel
  );
}

interface SetupGuideProps {
  open: boolean;
  api: SetupApi;
  searchSources: MediaSearchSource[];
  onSearchSourcesChange: (sources: MediaSearchSource[]) => void | Promise<void>;
  locale: AppLocale;
  onLocaleChange: (locale: AppLocale) => void | Promise<void>;
  /** The setup changed a setting behind the app's back (the model mirror); read the settings again. */
  onSettingsChanged: () => void;
  /** Backing tracks that keep harmonies (the slower separation model), when that model is here. */
  keepBackingVocals: boolean;
  keepBackingAvailable: boolean;
  onKeepBackingVocalsChange: (on: boolean) => void | Promise<void>;
  /** Gone through or skipped: keep that, close, and put the cursor in the search box. */
  onFinish: () => void;
  t: Translator;
}

/**
 * The first-run setup (DESIGN.md, "Before the first song"): Siyu, 2026-12-13: "作为一个商用级的东西，
 * 前面的配置一定要做好 … 先让他登录 YouTube（保证这个东西能用），然后再是 B 站，然后再是选择哪些模型".
 *
 * Four steps, each one screen with one main key: sign in to YouTube and try one video the way a
 * job asks for it; sign in to Bilibili (optional); pick the lyrics model and start its download;
 * a summary. Every step can be skipped, and the whole setup too. It looks at the network first, so
 * a Mac that cannot reach YouTube is told so and searches Bilibili only, and a Mac that cannot
 * reach Hugging Face downloads models from the mirror.
 */
export function SetupGuide({
  open,
  api,
  searchSources,
  onSearchSourcesChange,
  locale,
  onLocaleChange,
  onSettingsChanged,
  keepBackingVocals,
  keepBackingAvailable,
  onKeepBackingVocalsChange,
  onFinish,
  t
}: SetupGuideProps) {
  const reduceMotion = useReducedMotion();
  const [step, setStep] = useState<Step>("youtube");
  const [reach, setReach] = useState<SetupReach | null>(null);
  const [narrowed, setNarrowed] = useState(false);
  const [youtube, setYoutube] = useState<YoutubeSignInStatus | null>(null);
  const [youtubeClosed, setYoutubeClosed] = useState(false);
  const [check, setCheck] = useState<YoutubeCheck | "checking" | null>(null);
  const [bilibili, setBilibili] = useState<SignInStatus | null>(null);
  const [bilibiliClosed, setBilibiliClosed] = useState(false);
  const [models, setModels] = useState<LyricsModelsStatus | null>(null);
  const [picked, setPicked] = useState<LyricsModelName | null>(null);
  const [host, setHost] = useState<ModelHostCheck | "checking" | null>(null);
  // The person's own browser profiles, to sign in with one of them; per site, the one picked in the
  // list and whether the list is shown again over a profile already in use.
  const [profiles, setProfiles] = useState<BrowserProfiles | null>(null);
  const [pickedProfiles, setPickedProfile] = useState<Record<AccountSite, string | null>>({ youtube: null, bilibili: null });
  const [choosing, setChoosing] = useState<Record<AccountSite, boolean>>({ youtube: false, bilibili: false });
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const checkSeqRef = useRef(0);
  // Read inside the network answer, which can come after the sources changed.
  const sourcesRef = useRef(searchSources);
  sourcesRef.current = searchSources;

  const lookAtNetwork = useCallback(() => {
    setReach(null);
    void api
      .setupReach?.()
      .then((answer) => {
        setReach(answer);
        const sources = sourcesRef.current;
        if (!answer.youtube && answer.bilibili && sources.includes("youtube")) {
          // A search that waits for YouTube where it cannot be reached only makes people wait.
          void onSearchSourcesChange(sources.filter((source) => source !== "youtube"));
          setNarrowed(true);
        } else if (answer.youtube && !sources.includes("youtube")) {
          setNarrowed((was) => {
            if (was) void onSearchSourcesChange([...sources, "youtube"]);
            return false;
          });
        }
      })
      .catch(() => setReach({ youtube: false, bilibili: false }));
  }, [api, onSearchSourcesChange]);

  const lookAtProfiles = useCallback(() => {
    if (!api.browserProfiles) {
      setProfiles({ profiles: [], denied: false, browsers: [] });
      return;
    }
    setProfiles(null);
    void api
      .browserProfiles()
      .then(setProfiles)
      .catch(() => setProfiles({ profiles: [], denied: false, browsers: [] }));
  }, [api]);

  // A fresh look each time the setup opens.
  useEffect(() => {
    if (!open) {
      return;
    }
    setStep("youtube");
    setCheck(null);
    setHost(null);
    setPicked(null);
    setYoutubeClosed(false);
    setBilibiliClosed(false);
    setPickedProfile({ youtube: null, bilibili: null });
    setChoosing({ youtube: false, bilibili: false });
    lookAtProfiles();
    lookAtNetwork();
    void api.youtubeSignInStatus?.().then(setYoutube).catch(() => setYoutube({ signedIn: false, signingIn: false }));
    void api.bilibiliSignInStatus?.().then(setBilibili).catch(() => setBilibili({ signedIn: false, signingIn: false }));
    void api.lyricsModels?.().then(setModels).catch(() => undefined);
  }, [open, api, lookAtNetwork, lookAtProfiles]);

  // Try one video the way a job asks for it: first as things are (so the step can say whether
  // YouTube lets this Mac download without an account), and again after each sign-in.
  useEffect(() => {
    if (!open || !reach?.youtube || !youtube || youtube.signingIn || check !== null) {
      return;
    }
    setCheck("checking");
    // An answer for an account that has changed since (a sign-in that ended first) is dropped.
    const asked = ++checkSeqRef.current;
    const answer = (result: YoutubeCheck) => {
      if (asked === checkSeqRef.current) setCheck(result);
    };
    void api
      .setupYoutubeCheck?.()
      .then(answer)
      .catch(() => answer({ ok: false, reason: "unknown", detail: null, signedIn: youtube.signedIn }));
  }, [open, reach, youtube, check, api]);

  const downloading = Boolean(models?.models.some((model) => model.downloading));
  useEffect(() => {
    if (!open || !downloading) {
      return;
    }
    const timer = window.setInterval(() => {
      void api.lyricsModels?.().then(setModels).catch(() => undefined);
    }, MODELS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [open, downloading, api]);

  // The lyrics step: where models would come from, asked before anything is downloaded, because the
  // download takes the address the moment it starts.
  const needsDownload = Boolean(models?.models.some((model) => model.where === null && !model.downloading));
  useEffect(() => {
    if (!open || step !== "lyrics" || host !== null || !needsDownload) {
      return;
    }
    setHost("checking");
    void api
      .setupModelHost?.()
      .then((answer) => {
        setHost(answer);
        if (answer.host === "mirror") onSettingsChanged();
      })
      .catch(() => setHost({ host: "none", endpoint: null }));
  }, [open, step, host, needsDownload, api, onSettingsChanged]);

  useEffect(() => {
    if (open && (step === "lyrics" || step === "done")) {
      void api.lyricsModels?.().then(setModels).catch(() => undefined);
    }
  }, [open, step, api]);

  // The main key of each screen takes the focus, so Enter goes on.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => primaryRef.current?.focus({ preventScroll: true }), 60);
    return () => window.clearTimeout(timer);
  }, [open, step]);

  const signInYoutube = (fresh: boolean) => {
    // The separate sign-in takes the place of a browser profile (main forgets the profile).
    setYoutube((current) => ({ ...(current ?? { signedIn: false }), signingIn: true, profile: null }));
    setYoutubeClosed(false);
    const signIn = async () => {
      if (fresh) await api.signOutOfYoutube?.();
      return api.signInToYoutube!();
    };
    void signIn()
      .then((status) => {
        setYoutube(status);
        setYoutubeClosed(!status.signedIn);
        if (status.signedIn) {
          checkSeqRef.current += 1;
          setCheck(null);
        }
      })
      .catch(() => setYoutube({ signedIn: false, signingIn: false }));
  };

  // The sign-in runs in the person's own browser (Google refuses windows inside an app). Asked
  // again while it runs, the page opens once more, for someone who closed that window.
  const reopenYoutube = () => {
    void api.signInToYoutube?.().catch(() => undefined);
  };

  const cancelYoutube = () => {
    void api
      .cancelYoutubeSignIn?.()
      .then(setYoutube)
      .catch(() => undefined);
  };

  const setSite = (site: AccountSite, status: SignInStatus) => {
    if (site === "youtube") {
      setYoutube((current) => ({ ...status, browser: (status as YoutubeSignInStatus).browser ?? current?.browser }));
      // The try is made again with what is signed in now.
      checkSeqRef.current += 1;
      setCheck(null);
    } else {
      setBilibili(status);
    }
  };
  const siteStatus = (site: AccountSite) => (site === "youtube" ? youtube : bilibili);

  /** Signs the site in with the profile picked in the list. */
  const useProfile = (site: AccountSite) => {
    const profile = pickedProfile(profiles, pickedProfiles[site], siteStatus(site)?.profile);
    if (!profile || !api.useBrowserProfile) return;
    void api
      .useBrowserProfile(site, profile.browser, profile.dir)
      .then((status) => {
        setSite(site, status);
        setChoosing((current) => ({ ...current, [site]: false }));
      })
      .catch(() => lookAtProfiles());
  };

  /** Opens the site's sign-in in the chosen profile, in the person's browser, and waits for it there. */
  const signInInProfile = (site: AccountSite) => {
    if (!api.signInInBrowserProfile) return;
    const mark = (current: SignInStatus | null) => (current ? { ...current, signingIn: true } : current);
    if (site === "youtube") setYoutube((current) => mark(current) as YoutubeSignInStatus | null);
    else setBilibili(mark);
    void api
      .signInInBrowserProfile(site)
      .then((status) => setSite(site, status))
      .catch(() => undefined);
  };

  const stopWaiting = (site: AccountSite) => {
    void api
      .cancelBrowserProfileSignIn?.(site)
      .then((status) => setSite(site, status))
      .catch(() => undefined);
  };

  /** Reads the chosen profile again after Studio could not read its sign-in. */
  const readAgain = (site: AccountSite) => {
    void api
      .readBrowserProfileAgain?.(site)
      .then((status) => setSite(site, status))
      .catch(() => undefined);
  };

  const openPrivacy = () => {
    void api.openFullDiskAccess?.().catch(() => undefined);
  };

  /** Looks again at the profiles and what each site uses (after Full Disk Access was turned on). */
  const lookAgain = () => {
    lookAtProfiles();
    void api.youtubeSignInStatus?.().then((status) => setSite("youtube", status)).catch(() => undefined);
    void api.bilibiliSignInStatus?.().then(setBilibili).catch(() => undefined);
  };

  const signInBilibili = (fresh: boolean) => {
    setBilibili((current) => ({ ...(current ?? { signedIn: false }), signingIn: true, profile: null }));
    setBilibiliClosed(false);
    const signIn = async () => {
      if (fresh) await api.signOutOfBilibili?.();
      return api.signInToBilibili!();
    };
    void signIn()
      .then((status) => {
        setBilibili(status);
        setBilibiliClosed(!status.signedIn);
      })
      .catch(() => setBilibili({ signedIn: false, signingIn: false }));
  };

  const choose = (name: LyricsModelName) => {
    setPicked(name);
    void api
      .chooseLyricsModel?.(name)
      .then(setModels)
      .catch(() => undefined);
  };

  const cancel = (name: LyricsModelName) => {
    void api
      .cancelLyricsModelDownload?.(name)
      .then(setModels)
      .catch(() => undefined);
  };

  /** Why a YouTube try failed, other than the bot check, which each state words itself. */
  const failureWords = (failed: YoutubeCheck) =>
    failed.reason === "rate_limited"
      ? t("setup:youtube.rateLimited")
      : failed.reason === "network"
        ? t("setup:youtube.network")
        : t("setup:youtube.failed", { detail: failed.detail ?? failed.reason ?? "" });

  const go = (next: Step) => setStep(next);
  const after = (current: Step): Step => STEPS[Math.min(STEPS.indexOf(current) + 1, STEPS.length - 1)];

  const modelLabel = (name: LyricsModelName) => t(`settings:lyricsModel.models.${name}.label`);
  const recommended: LyricsModelName | null = models
    ? models.models.some((model) => model.name === "qwen3-asr")
      ? "qwen3-asr"
      : "small"
    : null;

  /** One screen: its words, a state line, and the keys (the first one filled). */
  let title = "";
  let body: string | null = null;
  let note: string | null = null;
  let state: { text: string; tone: "wait" | "ok" | "problem" | "quiet" } | null = null;
  let extra: ReactNode = null;
  let primary: { label: string; onPress: () => void; disabled?: boolean } = { label: t("setup:next"), onPress: () => go(after(step)) };
  const keys: Array<{ label: string; onPress: () => void; quiet?: boolean }> = [];

  /** YouTube's line before any account: what the try without one found. */
  const unsignedYoutube = (): typeof state =>
    youtubeClosed
      ? { text: t("setup:youtube.notSignedIn"), tone: "quiet" }
      : check === null || check === "checking"
        ? { text: t("setup:youtube.checkingUnsigned"), tone: "wait" }
        : check.ok
          ? { text: t("setup:youtube.unsignedOk"), tone: "ok" }
          : check.reason === "auth_required"
            ? { text: t("setup:youtube.unsignedBlocked"), tone: "problem" }
            : { text: failureWords(check), tone: "problem" };

  /** YouTube signed in (either way): the try with the account. */
  const signedInYoutube = () => {
    if (check === null || check === "checking") {
      state = { text: t("setup:youtube.checking"), tone: "wait" };
    } else if (check.ok) {
      state = { text: t("setup:youtube.ok"), tone: "ok" };
    } else {
      state = { text: check.reason === "auth_required" ? t("setup:youtube.authRequired") : failureWords(check), tone: "problem" };
      keys.push({ label: t("setup:youtube.retry"), onPress: () => setCheck(null) });
    }
  };

  const signedInBilibili = () => {
    state = {
      text: bilibili?.account ? t("setup:bilibili.signedIn", { name: bilibili.account }) : t("setup:bilibili.signedInNoName"),
      tone: "ok"
    };
  };

  const showChoices = (site: AccountSite, on: boolean) => setChoosing((current) => ({ ...current, [site]: on }));

  /**
   * A sign-in step with the person's own browser profiles: the profile in use and what it holds, or
   * the list to pick one from. `false` when the step shows the separate sign-in instead: one is in use
   * or under way, or there are no browser profiles here.
   */
  const profileStep = (site: AccountSite, siteName: string, separate: () => void, nextStep: Step, signedIn: () => void): boolean => {
    const status = siteStatus(site);
    const profile = status?.profile ?? null;
    const list = profiles?.profiles ?? [];
    const browserName = profile?.browserName ?? list[0]?.browserName ?? profiles?.browsers[0] ?? "Chrome";
    const skipKey = { label: t(`setup:${site}.skip`), onPress: () => go(nextStep), quiet: true };
    const separateKey = { label: t("settings:browserProfile.separate"), onPress: separate, quiet: true };
    const changeKey = { label: t("settings:browserProfile.change"), onPress: () => showChoices(site, true), quiet: true };
    const cancelKey = { label: t("settings:browserProfile.cancel"), onPress: () => showChoices(site, false), quiet: true };
    if (profile && !choosing[site]) {
      body = t(`setup:${site}.bodyProfile`);
      note = site === "youtube" ? t("setup:youtube.noteProfile") : t("settings:browserProfile.using", { browser: profile.browserName, name: profile.name });
      const words = { browser: profile.browserName, name: profile.name, site: siteName };
      if (profile.state === "signed-in") {
        signedIn();
        keys.push(changeKey);
      } else if (profile.state === "signed-out" && status?.signingIn) {
        state = { text: t("settings:browserProfile.signingIn", words), tone: "wait" };
        primary = { label: t("settings:browserProfile.reopen"), onPress: () => signInInProfile(site) };
        keys.push({ label: t("settings:browserProfile.stopWaiting"), onPress: () => stopWaiting(site), quiet: true });
      } else if (profile.state === "signed-out") {
        state = { text: t("settings:browserProfile.notSignedIn", words), tone: "quiet" };
        primary = { label: t("settings:browserProfile.signIn", words), onPress: () => signInInProfile(site) };
        keys.push(changeKey, separateKey, skipKey);
      } else if (profile.state === "unreadable") {
        state = { text: t("settings:browserProfile.unreadable", words), tone: "problem" };
        primary = { label: t("settings:browserProfile.readAgain"), onPress: () => readAgain(site) };
        keys.push(changeKey, separateKey, skipKey);
      } else if (profile.state === "denied") {
        state = { text: t("settings:browserProfile.denied", words), tone: "problem" };
        primary = { label: t("settings:browserProfile.openSettings"), onPress: openPrivacy };
        keys.push({ label: t("settings:browserProfile.recheck"), onPress: lookAgain }, separateKey, skipKey);
      } else {
        state = { text: t("settings:browserProfile.gone"), tone: "problem" };
        primary = { label: t("settings:browserProfile.change"), onPress: () => showChoices(site, true) };
        keys.push(separateKey, skipKey);
      }
      return true;
    }
    // The separate sign-in in use or under way keeps its own words.
    if (!choosing[site] && (status?.signedIn || status?.signingIn)) return false;
    if (!profiles) {
      body = t(`setup:${site}.bodyProfile`);
      state = { text: t("settings:browserProfile.finding"), tone: "wait" };
      primary = { label: t("settings:browserProfile.use"), onPress: () => undefined, disabled: true };
      return true;
    }
    if (list.length === 0 && profiles.denied) {
      body = t(`setup:${site}.bodyProfile`);
      state = { text: t("settings:browserProfile.denied", { browser: browserName }), tone: "problem" };
      primary = { label: t("settings:browserProfile.openSettings"), onPress: openPrivacy };
      keys.push({ label: t("settings:browserProfile.recheck"), onPress: lookAgain }, separateKey, choosing[site] ? cancelKey : skipKey);
      return true;
    }
    if (list.length === 0) return false;
    body = t(`setup:${site}.bodyProfile`);
    note = t(`settings:browserProfile.pickNote.${site}`);
    const chosen = pickedProfile(profiles, pickedProfiles[site], profile);
    extra = (
      <BrowserProfileChoices
        profiles={list}
        chosen={chosen}
        onPick={(item) => setPickedProfile((current) => ({ ...current, [site]: profileKey(item) }))}
        t={t}
      />
    );
    state = site === "youtube" ? unsignedYoutube() : bilibiliClosed ? { text: t("setup:bilibili.notSignedIn"), tone: "quiet" } : null;
    primary = { label: t("settings:browserProfile.use"), onPress: () => useProfile(site), disabled: !chosen };
    keys.push(separateKey, choosing[site] ? cancelKey : skipKey);
    return true;
  };

  if (step === "youtube") {
    title = t("setup:youtube.title");
    // The browser the sign-in opens in, named in the words; Chrome until the status says.
    const browser = youtube?.browser ?? "Chrome";
    if (!reach) {
      body = t("setup:youtube.body");
      state = { text: t("setup:youtube.checkingReach"), tone: "wait" };
      primary = { label: t("setup:youtube.signIn"), onPress: () => undefined, disabled: true };
    } else if (!reach.youtube) {
      body = t("setup:youtube.unreachable");
      state = narrowed ? { text: t("setup:youtube.sourcesNarrowed"), tone: "quiet" } : null;
      keys.push({ label: t("setup:youtube.recheck"), onPress: lookAtNetwork });
    } else if (profileStep("youtube", "YouTube", () => signInYoutube(false), "bilibili", signedInYoutube)) {
      // The person's own browser profile (above).
    } else if (!youtube?.signedIn) {
      body = t("setup:youtube.body");
      if (youtube && youtube.browser === null && !youtube.signingIn) {
        // No Chrome, Edge or Brave here: nothing to sign in with, so the step only says so.
        state = { text: t("setup:youtube.noBrowser"), tone: "problem" };
        primary = { label: t("setup:next"), onPress: () => go("bilibili") };
      } else {
        note = t("setup:youtube.note", { browser });
        state = youtube?.signingIn ? { text: t("setup:youtube.signingIn", { browser }), tone: "wait" } : unsignedYoutube();
        if (youtube?.signingIn) {
          primary = { label: t("setup:youtube.reopen"), onPress: reopenYoutube };
          keys.push({ label: t("setup:youtube.cancel"), onPress: cancelYoutube, quiet: true });
        } else {
          primary = { label: t("setup:youtube.signIn"), onPress: () => signInYoutube(false) };
          keys.push({ label: t("setup:youtube.skip"), onPress: () => go("bilibili"), quiet: true });
        }
      }
    } else {
      body = t("setup:youtube.body");
      note = t("setup:youtube.note", { browser });
      if (youtube.signingIn) {
        state = { text: t("setup:youtube.signingIn", { browser }), tone: "wait" };
        keys.push({ label: t("setup:youtube.reopen"), onPress: reopenYoutube });
        keys.push({ label: t("setup:youtube.cancel"), onPress: cancelYoutube, quiet: true });
      } else {
        signedInYoutube();
        keys.push({ label: t("setup:youtube.switchAccount"), onPress: () => signInYoutube(true), quiet: true });
        if (profiles && (profiles.profiles.length > 0 || profiles.denied)) {
          keys.push({ label: t("settings:browserProfile.useBrowser"), onPress: () => showChoices("youtube", true), quiet: true });
        }
      }
    }
  } else if (step === "bilibili") {
    title = t("setup:bilibili.title");
    if (!reach) {
      body = t("setup:bilibili.body");
      state = { text: t("setup:bilibili.checkingReach"), tone: "wait" };
      primary = { label: t("setup:bilibili.signIn"), onPress: () => undefined, disabled: true };
    } else if (!reach.bilibili) {
      body = t("setup:bilibili.unreachable");
      keys.push({ label: t("setup:bilibili.recheck"), onPress: lookAtNetwork });
    } else if (profileStep("bilibili", t("setup:steps.bilibili"), () => signInBilibili(false), "lyrics", signedInBilibili)) {
      // The person's own browser profile (above).
    } else if (!bilibili?.signedIn) {
      body = t("setup:bilibili.body");
      note = t("setup:bilibili.note");
      state = bilibili?.signingIn
        ? { text: t("setup:bilibili.signingIn"), tone: "wait" }
        : bilibiliClosed
          ? { text: t("setup:bilibili.notSignedIn"), tone: "quiet" }
          : null;
      primary = { label: t("setup:bilibili.signIn"), onPress: () => signInBilibili(false), disabled: Boolean(bilibili?.signingIn) };
      keys.push({ label: t("setup:bilibili.skip"), onPress: () => go("lyrics"), quiet: true });
    } else {
      body = t("setup:bilibili.body");
      note = t("setup:bilibili.note");
      if (bilibili.signingIn) {
        state = { text: t("setup:bilibili.signingIn"), tone: "wait" };
      } else {
        signedInBilibili();
      }
      keys.push({ label: t("setup:bilibili.switchAccount"), onPress: () => signInBilibili(true), quiet: true });
      if (profiles && (profiles.profiles.length > 0 || profiles.denied)) {
        keys.push({ label: t("settings:browserProfile.useBrowser"), onPress: () => showChoices("bilibili", true), quiet: true });
      }
    }
  } else if (step === "lyrics") {
    title = t("setup:lyrics.title");
    body = t("setup:lyrics.body");
    const hostWords =
      host === "checking"
        ? { text: t("setup:lyrics.hostChecking"), tone: "wait" as const }
        : host?.host === "mirror"
          ? { text: t("setup:lyrics.hostMirror"), tone: "quiet" as const }
          : host?.host === "custom"
            ? { text: t("setup:lyrics.hostCustom"), tone: "quiet" as const }
            : host?.host === "none"
              ? { text: t("setup:lyrics.hostNone"), tone: "problem" as const }
              : null;
    state = downloading ? { text: t("setup:lyrics.background"), tone: "wait" } : hostWords;
    // A model that must be fetched waits for the answer about where from, and cannot be had without one.
    const fetchBlocked = host === "checking" || host?.host === "none";
    extra = models ? (
      <div role="radiogroup" aria-label={title} className="settingsOptions setupOptions">
        {models.models.map((model) => {
          const chosen = model.name === models.chosen;
          const progress = model.downloading
            ? Math.min(99, Math.floor((model.downloading.received / Math.max(model.downloading.total, 1)) * 100))
            : null;
          const where =
            model.where === "bundled"
              ? t("settings:lyricsModel.bundled")
              : model.where === "downloaded"
                ? t("settings:lyricsModel.downloaded")
                : progress !== null
                  ? t("settings:lyricsModel.downloading", { percent: progress })
                  : t("settings:lyricsModel.download", { size: size(model.sizeMb) });
          return (
            <div key={model.name} className="settingsOptionItem">
              <button
                type="button"
                role="radio"
                aria-checked={chosen}
                disabled={progress !== null || (model.where === null && fetchBlocked)}
                className="settingsOption"
                onClick={() => choose(model.name)}
              >
                <span className="settingsOptionText">
                  <span className="settingsOptionTitle">
                    {modelLabel(model.name)}
                    {model.name === recommended ? <span className="setupTag">{t("setup:lyrics.recommended")}</span> : null}
                  </span>
                  <span className="settingsOptionNote">{t(`settings:lyricsModel.models.${model.name}.note`)}</span>
                </span>
                <span className="settingsOptionMeta">{where}</span>
              </button>
              {progress !== null ? (
                <div className="setupProgressRow">
                  <div className="settingsProgress" aria-hidden="true">
                    <span style={{ width: `${progress}%` }} />
                  </div>
                  <button type="button" className="setupKey setupKeyQuiet" onClick={() => cancel(model.name)}>
                    {t("settings:lyricsModel.cancel")}
                  </button>
                </div>
              ) : null}
              {model.error ? <p className="settingsNote">{t("settings:lyricsModel.failed", { reason: model.error })}</p> : null}
            </div>
          );
        })}
      </div>
    ) : null;
    // How backing tracks are made, beside the lyrics model: the other model a song is made with.
    if (keepBackingAvailable) {
      extra = (
        <>
          {extra}
          <div className="setupBacking">
            <p className="settingsSubLabel">{t("settings:separation.title")}</p>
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
            <p className="settingsNote">{t("settings:separation.note")}</p>
          </div>
        </>
      );
    }
  } else {
    title = t("setup:done.title");
    body = t("setup:done.body");
    const youtubeRow = !reach?.youtube
      ? t("setup:done.youtubeUnreachable")
      : !youtube?.signedIn
        ? check && check !== "checking" && !check.signedIn && !check.ok
          ? t("setup:done.youtubeOffBlocked")
          : t("setup:done.youtubeOff")
        : check && check !== "checking"
          ? check.ok
            ? t("setup:done.youtubeOk")
            : t("setup:done.youtubeProblem")
          : t("setup:done.youtubeSignedIn");
    const bilibiliRow = bilibili?.signedIn
      ? bilibili.account
        ? t("setup:done.bilibiliOn", { name: bilibili.account })
        : t("setup:done.bilibiliOnNoName")
      : t("setup:done.bilibiliOff");
    const fetching = models?.models.find((model) => model.downloading);
    const failed = picked ? models?.models.find((model) => model.name === picked && model.error && !model.downloading) : undefined;
    const lyricsRow = !models
      ? ""
      : fetching?.downloading
        ? t("setup:done.lyricsDownloading", {
            label: modelLabel(fetching.name),
            percent: Math.min(99, Math.floor((fetching.downloading.received / Math.max(fetching.downloading.total, 1)) * 100))
          })
        : failed
          ? t("setup:done.lyricsFailed", { label: modelLabel(models.chosen), wanted: modelLabel(failed.name) })
          : modelLabel(models.chosen);
    extra = (
      <dl className="setupSummary">
        <dt>{t("setup:done.rows.youtube")}</dt>
        <dd>{youtubeRow}</dd>
        <dt>{t("setup:done.rows.bilibili")}</dt>
        <dd>{bilibiliRow}</dd>
        <dt>{t("setup:done.rows.lyrics")}</dt>
        <dd>{lyricsRow}</dd>
        {keepBackingAvailable ? (
          <>
            <dt>{t("settings:separation.title")}</dt>
            <dd>{t(keepBackingVocals ? "settings:separation.keep" : "settings:separation.remove")}</dd>
          </>
        ) : null}
      </dl>
    );
    primary = { label: t("setup:done.start"), onPress: onFinish };
  }

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="setupGuide"
          className="setupGuide"
          role="dialog"
          aria-modal="true"
          aria-label={t("setup:aria")}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduceMotion ? motionDuration.instant : motionDuration.drawer, ease: motionEase }}
        >
          <header className="setupGuideHead">
            <div className="setupGuideBrand">
              <BrandMark size="sm" />
              <span>{t("setup:eyebrow")}</span>
            </div>
            <div className="setupGuideHeadKeys">
              {SUPPORTED_LOCALES.map((item) => (
                <button
                  key={item}
                  type="button"
                  className="setupKey setupKeyQuiet"
                  aria-pressed={item === locale}
                  onClick={() => void onLocaleChange(item)}
                >
                  {item === "en" ? "English" : "中文"}
                </button>
              ))}
              <button type="button" className="setupKey setupKeyQuiet" onClick={onFinish}>
                {t("setup:skipAll")}
              </button>
            </div>
          </header>

          <div className="setupGuideBody">
            <nav className="setupSteps" aria-label={t("setup:aria")}>
              {STEPS.map((item, index) => (
                <button
                  key={item}
                  type="button"
                  className="setupStep"
                  aria-current={item === step ? "step" : undefined}
                  data-past={STEPS.indexOf(step) > index}
                  onClick={() => go(item)}
                >
                  <span className="setupStepIndex">{index + 1}</span>
                  {t(`setup:steps.${item}`)}
                </button>
              ))}
            </nav>

            <AnimatePresence mode="wait" initial={false}>
              <motion.section
                key={step}
                className="setupStepBody"
                initial={{ opacity: 0, y: reduceMotion ? 0 : 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: reduceMotion ? 0 : -4 }}
                transition={{ duration: reduceMotion ? motionDuration.instant : motionDuration.panel, ease: motionEase }}
              >
                <h2 className="setupTitle">{title}</h2>
                {body ? <p className="setupText">{body}</p> : null}
                {note ? <p className="setupNote">{note}</p> : null}
                {extra}
                {state ? (
                  <p className="setupState" data-tone={state.tone} role="status">
                    <span className="setupStateMark" aria-hidden="true" />
                    {state.text}
                  </p>
                ) : null}
                <div className="setupActions">
                  <Button
                    ref={primaryRef}
                    variant="primary"
                    className="setupPrimary"
                    disabled={primary.disabled}
                    onClick={primary.onPress}
                  >
                    {primary.label}
                  </Button>
                  {keys.map((key) => (
                    <button
                      key={key.label}
                      type="button"
                      className={key.quiet ? "setupKey setupKeyQuiet" : "setupKey"}
                      onClick={key.onPress}
                    >
                      {key.label}
                    </button>
                  ))}
                </div>
              </motion.section>
            </AnimatePresence>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/** A size as people read it: 1.5 GB, 461 MB. */
function size(megabytes: number): string {
  return megabytes >= 1024 ? `${(megabytes / 1024).toFixed(1)} GB` : `${Math.round(megabytes)} MB`;
}
