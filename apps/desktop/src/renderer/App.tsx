import { coverImageUrl, mediaIdOf } from "./lib/coverImage";
import { type CSSProperties, type DragEvent, type RefObject, type SyntheticEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import QRCode from "qrcode";
import { useTranslation } from "react-i18next";
import type {
  AccentColor,
  AppLocale,
  AudioWorkflowApi,
  CommandPreview,
  GeneratedAsset,
  JobOptions,
  JobResult,
  OutputFormat,
  PlaybackBundle,
  RecordingSaveResult,
  RenameRecordingRequest,
  RoomQueueItem,
  RoomStatus,
  SaveRecordingTakeRequest,
  SavedJobHistory,
  ThemeMode,
  UpdateRecordingMixRequest,
  UrlMetadataPreview,
  UserSettings,
  UvrDetectionResult,
  WorkflowMode,
  YoutubeSearchResult
} from "../shared/types";
import type {
  ArtistSongs,
  HomeLook,
  JobFailedEvent,
  JobProgressStage,
  MediaSearchSource,
  StorageStatus,
  TvLinkStatus,
  YoutubeSignInStatus
} from "../shared/types";
import { MEDIA_SEARCH_SOURCES, STUDIO_REQUESTER, normalizeHomeLook } from "../shared/types";
import { requestStateText } from "./lib/requests";
import { normalizeSearchSources } from "../shared/mediaSearch";
import type { JobErrorReason } from "../shared/job-events";
import { hydrateLocaleFromHost, setAppLocale } from "./i18n";
import { motionDuration, motionEase } from "./lib/motion";
import { activeMicName, DEFAULT_REVERB, micLevelsFor, saveMicLevels } from "./lib/micLevels";
import { REVERB_LOW_CUT_HZ, REVERB_WET, reverbImpulse } from "../shared/reverb";
import {
  clientHistoryPackageKey,
  derivePackageStats,
  isPreviewVideoPath,
  isSampleHistoryEntry,
  isVideoPath,
  mediaFamilyKeyFromName,
  normalizeSourceUrlForKey,
  packageVideoPathForReview,
  reviewDisplayTitle,
  reviewMediaFamilyKey,
  sourceUrlForKey
} from "./lib/packageStats";
import type { Translator } from "./lib/types";
import {
  type Cue,
  type TimedWord,
  formatClock,
  inferTimedWords,
  parseLrcCues,
  shouldUseCompactWordSpacing,
  withLineEnds,
  withTimedWords,
  wordProgressForTime
} from "./lib/lyrics";
import type { VoicePauses } from "../shared/voicePauses";
import { StageChain, type StageProgress } from "./components/StageChain";
import { LiveJobStatus } from "./components/LiveJobStatus";
import { HeaderJobStatusPill } from "./components/HeaderJobStatusPill";
import { UrlPreviewCard, type UrlPreviewLoadState } from "./components/UrlPreviewCard";
import { useActiveJobStream } from "./lib/jobStream";
import { FloatingBottomNav, type AppNavTarget } from "./components/FloatingBottomNav";
import { LanguageSwitcher } from "./components/LanguageSwitcher";
import { NotificationToaster } from "./components/NotificationToaster";
import { useNotifications, type NotificationAction } from "./lib/notifications";
import { RoomRemoteDrawer } from "./components/RoomRemoteDrawer";
import { RoomSetlistPanel } from "./components/RoomSetlistPanel";
import { IntroSplash, shouldShowIntroSplash } from "./components/IntroSplash";
import { BrandMark } from "./components/BrandMark";
import {
  classifyCaptureInput,
  isHttpInput,
  normalizeCaptureInput,
  SHORT_CLIP_MAX_SEC
} from "./lib/captureInput";
import { SettingsPanel, HF_TOKEN_FIELD_ID, SEPARATOR_MODEL_DIR_FIELD_ID } from "./components/SettingsPanel";
import { SETUP_VERSION, SetupGuide, setupAvailable } from "./components/SetupGuide";
import { PackageBadges } from "./components/PackageBadges";
import { RecordStack, type RecordStackItem } from "./components/visual/RecordStack";
import { RecordRow } from "./components/visual/RecordRow";
import { ScriptReview } from "./components/ScriptReview";
import { FilesReview } from "./components/FilesReview";
import { KaraokeReview } from "./components/KaraokeReview";
import { type LyricEffect, type LyricFont } from "./components/KaraokeLyricLine";
import {
  type AudioInputDevice,
  type MicrophoneMonitorController
} from "./components/MicrophoneMonitorPanel";
import { LyricsReviewScene } from "./scenes/LyricsReviewScene";
import { KaraokeRoomScene } from "./scenes/KaraokeRoomScene";
import { cn } from "./lib/cn";
import { Button } from "./components/ui/Button";
import { Eyebrow } from "./components/ui/Eyebrow";
import { Field } from "./components/ui/Field";
import { Checkbox } from "./components/ui/Checkbox";
import { SegmentedControl } from "./components/ui/SegmentedControl";
import { Icon } from "./components/ui/Icon";
import { libraryMatches } from "./lib/librarySearch";

/** What is unusual about a song, for the dim words on its record's edge; empty for an ordinary one. */
function recordNote(entry: SavedJobHistory, t: (key: string) => string): string {
  if (!entry.playbackBundle.controllable) {
    return playbackSummary(entry.playbackBundle);
  }
  const hasBacking = entry.assets.some((asset) => asset.exists && asset.role === "backing");
  return [
    isSampleHistoryEntry(entry) ? t("library:tagSample") : "",
    hasBacking ? "" : t("package:badges.original"),
    entry.primarySubtitle ? "" : t("package:badges.noLyrics")
  ]
    .filter(Boolean)
    .join(" · ");
}

declare global {
  interface Window {
    audioWorkflow?: AudioWorkflowApi;
  }
}

type JobStatus = "idle" | "running" | "complete" | "failed" | "canceled";
type ReviewTab = "karaoke" | "script" | "files";
type AppScene = "workspace" | "lyrics-review" | "karaoke-room";
const SETLIST_ORDER_STORAGE_KEY = "vocalflow.setlistOrder.v2";

type TrackRole = "original" | "backing" | "vocal" | "custom";

interface JobRecord {
  id: string;
  input: string;
  status: JobStatus;
  result?: JobResult;
}

interface TrackAssets {
  original: GeneratedAsset | null;
  backing: GeneratedAsset | null;
  vocal: GeneratedAsset | null;
}

interface PlaybackController {
  mediaRef: RefObject<HTMLMediaElement | null>;
  previewRef: RefObject<HTMLVideoElement | null>;
  mediaUrl: string;
  previewUrl: string;
  /** The MV's own state: none, loading until its first picture, ready, or failed. */
  previewState: "none" | "loading" | "ready" | "failed";
  mediaStatus: string;
  previewStatus: string;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  endedCount: number;
  canControl: boolean;
  volume: number;
  muted: boolean;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  play: () => void;
  pause: () => void;
  restart: () => void;
  seek: (time: number, shouldPlay?: boolean) => void;
  onLoadedMetadata: (event: SyntheticEvent<HTMLMediaElement>) => void;
  onDurationChange: (event: SyntheticEvent<HTMLMediaElement>) => void;
  onCanPlay: (event: SyntheticEvent<HTMLMediaElement>) => void;
  onTimeUpdate: (event: SyntheticEvent<HTMLMediaElement>) => void;
  onPlay: (event: SyntheticEvent<HTMLMediaElement>) => void;
  onPause: (event: SyntheticEvent<HTMLMediaElement>) => void;
  onEnded: () => void;
  onSeeking: (event: SyntheticEvent<HTMLMediaElement>) => void;
  onSeeked: (event: SyntheticEvent<HTMLMediaElement>) => void;
  onPreviewReady: () => void;
  onPreviewError: () => void;
}

const allFormats: OutputFormat[] = ["lrc", "srt", "vtt", "txt", "json", "ass"];
const hasNativeAudioWorkflow = Boolean(window.audioWorkflow);
const httpAudioWorkflow = createHttpAudioWorkflowApi();
const audioWorkflow: AudioWorkflowApi = {
  ...httpAudioWorkflow,
  ...window.audioWorkflow,
  youtubeSearch: window.audioWorkflow?.youtubeSearch ?? httpAudioWorkflow.youtubeSearch,
  bilibiliSearch: window.audioWorkflow?.bilibiliSearch ?? httpAudioWorkflow.bilibiliSearch,
  mediaSearch: window.audioWorkflow?.mediaSearch ?? httpAudioWorkflow.mediaSearch,
  artistSongs: window.audioWorkflow?.artistSongs ?? httpAudioWorkflow.artistSongs,
  tvLinkStatus: window.audioWorkflow?.tvLinkStatus ?? httpAudioWorkflow.tvLinkStatus,
  storageStatus: window.audioWorkflow?.storageStatus ?? httpAudioWorkflow.storageStatus,
  getRoomStatus: window.audioWorkflow?.getRoomStatus ?? httpAudioWorkflow.getRoomStatus,
  enqueueRoomSong: window.audioWorkflow?.enqueueRoomSong ?? httpAudioWorkflow.enqueueRoomSong,
  startRoomQueueItem: window.audioWorkflow?.startRoomQueueItem ?? httpAudioWorkflow.startRoomQueueItem,
  finishRoomQueueItem: window.audioWorkflow?.finishRoomQueueItem ?? httpAudioWorkflow.finishRoomQueueItem,
  removeRoomQueueItem: window.audioWorkflow?.removeRoomQueueItem ?? httpAudioWorkflow.removeRoomQueueItem,
  clearRoomQueue: window.audioWorkflow?.clearRoomQueue ?? httpAudioWorkflow.clearRoomQueue,
  getSystemLocale: window.audioWorkflow?.getSystemLocale ?? httpAudioWorkflow.getSystemLocale,
  getSettings: window.audioWorkflow?.getSettings ?? httpAudioWorkflow.getSettings,
  setSettings: window.audioWorkflow?.setSettings ?? httpAudioWorkflow.setSettings
};

/** How many of an artist's songs show before "all". */
const ARTIST_SONGS_SHOWN = 24;
/** The main process stops at this page of a search. */
const SEARCH_MAX_PAGE = 5;

/**
 * Where the Add page's "keep backing vocals" checkbox kept its choice before it moved to Settings
 * (2026-12-14). Read once, carried over into Settings, then removed.
 */
const KEEP_BACKING_STORAGE_KEY = "vocalflow:keep-backing-vocals";

function takeRememberedKeepBacking(): boolean | null {
  try {
    const value = window.localStorage.getItem(KEEP_BACKING_STORAGE_KEY);
    window.localStorage.removeItem(KEEP_BACKING_STORAGE_KEY);
    return value === null ? null : value === "1";
  } catch {
    return null;
  }
}

const defaultOptions: JobOptions = {
  input: "",
  workflowMode: "karaoke",
  outputDir: "",
  subtitleSource: "auto",
  localFallback: true,
  separate: true,
  saveAudio: false,
  keepPlatformSubs: false,
  simplifiedChinese: true,
  // Empty: Studio uses the model chosen in Settings → Lyrics recognition.
  model: "",
  language: "",
  subLangs: "",
  browser: "",
  cookies: "",
  formats: ["lrc"]
};

function isAccentColor(value: unknown): value is AccentColor {
  return value === "sage" || value === "slate" || value === "ink" || value === "clay";
}

function normalizeAccentColor(value: unknown): AccentColor {
  if (isAccentColor(value)) return value;
  if (value === "green") return "sage";
  if (value === "lime") return "slate";
  if (value === "mint") return "ink";
  if (value === "teal") return "clay";
  return "ink";
}

function reasonToCamelCase(reason: JobErrorReason): string {
  return reason.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

function setupCommandForReason(reason: JobErrorReason): string {
  switch (reason) {
    case "model_missing":
      return "pip install --upgrade faster-whisper";
    case "separator_missing":
      return "pip install --upgrade 'audio-separator[cpu]'";
    case "ffmpeg_missing":
      return typeof navigator !== "undefined" && /Mac/i.test(navigator.platform)
        ? "brew install ffmpeg"
        : "Install ffmpeg from https://ffmpeg.org/download.html";
    case "ytdlp_missing":
      return "pip install --upgrade yt-dlp";
    default:
      return "";
  }
}

async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to fallback
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function createHttpAudioWorkflowApi(): AudioWorkflowApi {
  const baseUrl = "http://127.0.0.1:5175";
  const readFallbackSettings = (): UserSettings => {
    try {
      const parsed = JSON.parse(window.localStorage.getItem("vocalflow.settings") ?? "{}") as Partial<UserSettings>;
      return {
        locale: parsed.locale === "en" || parsed.locale === "zh" ? parsed.locale : null,
        themeMode: parsed.themeMode === "light" || parsed.themeMode === "dark" || parsed.themeMode === "system" ? parsed.themeMode : "light",
        accentColor: normalizeAccentColor(parsed.accentColor),
        hfToken: typeof parsed.hfToken === "string" && parsed.hfToken.trim() ? parsed.hfToken.trim() : null,
        hfEndpoint:
          typeof parsed.hfEndpoint === "string" && parsed.hfEndpoint.trim()
            ? parsed.hfEndpoint.trim().replace(/\/+$/, "")
            : null,
        separatorModelDir:
          typeof parsed.separatorModelDir === "string" && parsed.separatorModelDir.trim()
            ? parsed.separatorModelDir.trim()
            : null,
        searchSources: normalizeSearchSources(parsed.searchSources, MEDIA_SEARCH_SOURCES),
        homeLook: normalizeHomeLook(parsed.homeLook),
        lyricsCatalogue: parsed.lyricsCatalogue !== false,
        keepBackingVocals: parsed.keepBackingVocals === true,
        // A browser cannot fetch models; the page served by Studio uses Studio's own choice.
        lyricsModel: "qwen3-asr",
        // A browser never shows the first-run setup (it cannot sign in or fetch models).
        setupVersion: 0
      };
    } catch {
      return {
        locale: null,
        themeMode: "light",
        accentColor: "ink",
        hfToken: null,
        hfEndpoint: null,
        separatorModelDir: null,
        searchSources: [...MEDIA_SEARCH_SOURCES],
        homeLook: "pile",
        lyricsCatalogue: true,
        keepBackingVocals: false,
        lyricsModel: "qwen3-asr",
        setupVersion: 0
      };
    }
  };

  return {
    selectInput: async () => null,
    selectOutputDir: async () => null,
    previewCommand: (options) => postJson<CommandPreview>(baseUrl, "/api/preview-command", { options }),
    runJob: (jobId, options) => postJson<JobResult>(baseUrl, "/api/run-job", { jobId, options }),
    cancelJob: (jobId) => postJson<boolean>(baseUrl, "/api/cancel-job", { jobId }),
    openPath: async (targetPath) => {
      await postJson<{ ok: true }>(baseUrl, "/api/open-path", { targetPath });
    },
    openExternalUrl: async (url) => {
      await postJson<{ ok: true }>(baseUrl, "/api/open-external-url", { url });
    },
    readTextFile: async (targetPath) => {
      const result = await postJson<{ content: string }>(baseUrl, "/api/read-text", { targetPath });
      return result.content;
    },
    writeTextFile: async (targetPath, content) => {
      await postJson<{ ok: true }>(baseUrl, "/api/write-text", { targetPath, content });
    },
    getMediaUrl: async (targetPath) => {
      const result = await postJson<{ url: string }>(baseUrl, "/api/media-url", { targetPath });
      return result.url;
    },
    listHistory: () => getJson<SavedJobHistory[]>(baseUrl, "/api/history"),
    removeHistory: (historyId) => deleteJson<SavedJobHistory[]>(baseUrl, `/api/history/${encodeURIComponent(historyId)}`),
    onJobLog: (callback) => {
      const source = new EventSource(`${baseUrl}/api/logs`);
      source.addEventListener("log", (event) => {
        callback(JSON.parse((event as MessageEvent<string>).data));
      });
      return () => source.close();
    },
    youtubeSearch: (query, opts) =>
      postJson<YoutubeSearchResult[]>(baseUrl, "/api/youtube-search", {
        query,
        appendKaraoke: opts?.appendKaraoke ?? false
      }),
    bilibiliSearch: (query, opts) =>
      postJson<YoutubeSearchResult[]>(baseUrl, "/api/bilibili-search", {
        query,
        appendKaraoke: opts?.appendKaraoke ?? false
      }),
    mediaSearch: (query, opts) =>
      postJson<YoutubeSearchResult[]>(baseUrl, "/api/media-search", {
        query,
        appendKaraoke: opts?.appendKaraoke ?? false,
        page: opts?.page ?? 1
      }),
    artistSongs: (query) => postJson<ArtistSongs | null>(baseUrl, "/api/artist-songs", { query }),
    tvLinkStatus: () => getJson<TvLinkStatus>(baseUrl, "/api/tv-link"),
    storageStatus: () => getJson<StorageStatus>(baseUrl, "/api/storage"),
    getRoomStatus: () => getJson<RoomStatus>(baseUrl, "/api/room/status"),
    enqueueRoomSong: (input, title, requestedBy, historyId) => postJson<RoomStatus>(baseUrl, "/api/room/enqueue", { input, title, requestedBy, historyId }),
    moveRoomQueueItem: (itemId, toIndex) => postJson<RoomStatus>(baseUrl, "/api/room/move-item", { itemId, toIndex }),
    retryRoomQueueItem: (itemId) => postJson<RoomStatus>(baseUrl, "/api/room/retry-item", { itemId }),
    singRoomQueueItem: (itemId) => postJson<RoomStatus>(baseUrl, "/api/room/sing-item", { itemId }),
    startRoomQueueItem: (itemId) => postJson<RoomStatus>(baseUrl, "/api/room/start-item", { itemId }),
    finishRoomQueueItem: (itemId, status, resultHistoryId, error) =>
      postJson<RoomStatus>(baseUrl, "/api/room/finish-item", { itemId, status, resultHistoryId, error }),
    removeRoomQueueItem: (itemId) => postJson<RoomStatus>(baseUrl, "/api/room/remove-item", { itemId }),
    clearRoomQueue: () => postJson<RoomStatus>(baseUrl, "/api/room/clear", {}),
    getSystemLocale: async () => window.navigator.language || "en-US",
    getSettings: async () => readFallbackSettings(),
    setSettings: async (patch) => {
      const next = { ...readFallbackSettings(), ...patch };
      window.localStorage.setItem("vocalflow.settings", JSON.stringify(next));
      return next;
    }
  };
}

async function getJson<T>(baseUrl: string, path: string): Promise<T> {
  return requestJson<T>(`${baseUrl}${path}`);
}

async function deleteJson<T>(baseUrl: string, path: string): Promise<T> {
  return requestJson<T>(`${baseUrl}${path}`, { method: "DELETE" });
}

async function postJson<T>(baseUrl: string, path: string, body: unknown): Promise<T> {
  return requestJson<T>(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || `Request failed with status ${response.status}`);
  }
  return (await response.json()) as T;
}

export default function App() {
  const { t, i18n } = useTranslation();
  const liveJob = useActiveJobStream();
  /** How far the song being made has got (0..1), when the job says. */
  const makingProgress = liveJob && (liveJob.status === "running" || liveJob.status === "queued") && liveJob.progress >= 0 ? liveJob.progress : null;
  const currentLocale = (i18n.resolvedLanguage ?? i18n.language ?? "en") as AppLocale;
  const [themeMode, setThemeMode] = useState<ThemeMode>("light");
  const [accentColor, setAccentColor] = useState<AccentColor>("ink");
  const [systemPrefersDark, setSystemPrefersDark] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The first-run setup: opened once the settings say it was never gone through (and only in the app).
  const [setupOpen, setSetupOpen] = useState(false);
  const [hfToken, setHfToken] = useState<string | null>(null);
  const [hfEndpoint, setHfEndpoint] = useState<string | null>(null);
  const [separatorModelDir, setSeparatorModelDir] = useState<string | null>(null);
  const [uvrDetection, setUvrDetection] = useState<UvrDetectionResult | null>(null);
  // `keepBackingVocals` is not set here: a job that does not say follows Settings.
  const [options, setOptions] = useState<JobOptions>(() => ({ ...defaultOptions }));
  const [preview, setPreview] = useState<CommandPreview | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [history, setHistory] = useState<SavedJobHistory[]>([]);
  // Read by work that ends long after it started (a song made from the queue), which must see the
  // library as it is then, the new song included.
  const historyRef = useRef(history);
  historyRef.current = history;
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null);
  const [logs, setLogs] = useState("");
  const logsRef = useRef("");
  const [statusMessage, setStatusMessage] = useState<string>(() => t("common:status.ready"));
  const [appScene, setAppScene] = useState<AppScene>("workspace");
  // Read when a job ends, which may be long after it started: a job never takes the singer out of the Room.
  const appSceneRef = useRef(appScene);
  appSceneRef.current = appScene;
  const [reviewTab, setReviewTab] = useState<ReviewTab>("karaoke");
  const [trackRole, setTrackRole] = useState<TrackRole>("backing");
  const [selectedSubtitlePath, setSelectedSubtitlePath] = useState("");
  const [selectedMediaPath, setSelectedMediaPath] = useState("");
  const [scriptText, setScriptText] = useState("");
  const [wordTimingText, setWordTimingText] = useState("");
  const [scriptStatus, setScriptStatus] = useState("");
  const [lyricEffect, setLyricEffect] = useState<LyricEffect>("sweep");
  const [lyricFont, setLyricFont] = useState<LyricFont>("rounded");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [captureOptionsOpen, setCaptureOptionsOpen] = useState(false);
  const [showIntroSplash, setShowIntroSplash] = useState(() => shouldShowIntroSplash());
  const [workspaceMode, setWorkspaceMode] = useState<"home" | "karaoke">("home");
  const [setlistOrder, setSetlistOrder] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(SETLIST_ORDER_STORAGE_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  });
  const [youtubeAppendKaraoke, setYoutubeAppendKaraoke] = useState(false);
  const [youtubeResults, setYoutubeResults] = useState<YoutubeSearchResult[]>([]);
  const [youtubeSearching, setYoutubeSearching] = useState(false);
  const [youtubeError, setYoutubeError] = useState("");
  // What the list on screen is the answer to, so "more" asks for the same search again.
  const [searchedQuery, setSearchedQuery] = useState("");
  const [searchPage, setSearchPage] = useState(1);
  const [searchMore, setSearchMore] = useState<"idle" | "loading" | "done">("idle");
  const [artistBlock, setArtistBlock] = useState<ArtistSongs | null>(null);
  const [artistSongsOpen, setArtistSongsOpen] = useState(false);
  const searchSeqRef = useRef(0);
  const [searchSources, setSearchSources] = useState<MediaSearchSource[]>([...MEDIA_SEARCH_SOURCES]);
  const [lyricsCatalogue, setLyricsCatalogue] = useState(true);
  const [keepBackingVocals, setKeepBackingVocals] = useState(false);
  const [homeLook, setHomeLook] = useState<HomeLook>("pile");
  const [roomStatus, setRoomStatus] = useState<RoomStatus | null>(null);
  const [roomMessage, setRoomMessage] = useState("");
  const [roomQrDataUrl, setRoomQrDataUrl] = useState("");
  const [progressStages, setProgressStages] = useState<Map<string, StageProgress>>(() => new Map());
  const [roomDrawerOpen, setRoomDrawerOpen] = useState(false);
  const [urlPreview, setUrlPreview] = useState<UrlMetadataPreview | null>(null);
  const [urlPreviewState, setUrlPreviewState] = useState<UrlPreviewLoadState>("idle");
  const previewRequestIdRef = useRef(0);
  const captureInputRef = useRef<HTMLInputElement | null>(null);
  const handledEndedCountRef = useRef(0);
  const autoplayPackageIdRef = useRef<string | null>(null);

  const { push: pushNotification } = useNotifications();
  const tRef = useRef(t);
  tRef.current = t;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const progressStagesRef = useRef(progressStages);
  progressStagesRef.current = progressStages;
  const failedEventJobIdsRef = useRef<Set<string>>(new Set());
  const runJobRef = useRef<((overrides?: Partial<JobOptions>, mode?: RunJobMode) => Promise<JobResult | null>) | null>(null);

  const activeJob = useMemo(
    () => (activeJobId ? jobs.find((job) => job.id === activeJobId) ?? null : selectedHistoryId ? null : jobs[0] ?? null),
    [activeJobId, jobs, selectedHistoryId]
  );
  const runningJob = useMemo(() => jobs.find((job) => job.status === "running") ?? null, [jobs]);
  const selectedHistory = useMemo(
    () => history.find((entry) => entry.id === selectedHistoryId) ?? null,
    [history, selectedHistoryId]
  );
  const activeReview = selectedHistory ?? activeJob?.result?.historyEntry ?? null;
  const subtitleAssets = useMemo(() => scopeSubtitleAssetsToReview(activeReview, activeReview?.assets.filter((asset) => asset.type === "subtitle") ?? []), [activeReview]);
  const playableAssets = useMemo(
    () => activeReview?.assets.filter((asset) => (asset.type === "media" || asset.type === "stem") && asset.exists) ?? [],
    [activeReview]
  );
  const playbackAssets = useMemo(() => scopePlayableAssetsToReview(activeReview, playableAssets), [activeReview, playableAssets]);
  const trackAssets = useMemo(() => buildTrackAssets(playbackAssets), [playbackAssets]);
  const playbackBundle = useMemo(() => activeReview?.playbackBundle ?? null, [activeReview]);
  const packageVideoPath = useMemo(() => packageVideoPathForReview(activeReview), [activeReview]);
  // Online MV stage backdrop: when the package has no local video but came from a URL, the Room
  // asks for an address on entry so the muted MV can play over the song: the song server's on
  // this Mac first (an MV it saved, or its one lookup for the TV and Studio), else a stream URL
  // of Studio's own (yt-dlp -g). Addresses run out after a few hours, so this is never kept. An MV
  // that fails to play is asked for again, twice at most for one song.
  const [onlineMvUrl, setOnlineMvUrl] = useState("");
  const onlineMvSourceUrl = playbackBundle?.sourceUrl ?? null;
  const onlineMvMediaId = useMemo(() => (activeReview ? mediaIdOf(activeReview) : null), [activeReview]);
  const [onlineMvTries, setOnlineMvTries] = useState<{ source: string | null; count: number }>({ source: null, count: 0 });
  const onlineMvTry = onlineMvTries.source === onlineMvSourceUrl ? onlineMvTries.count : 0;
  useEffect(() => {
    let ignore = false;
    setOnlineMvUrl("");
    if (appScene !== "karaoke-room" || !onlineMvSourceUrl || packageVideoPath || !audioWorkflow.resolveStreamUrl) {
      return;
    }
    audioWorkflow
      .resolveStreamUrl(onlineMvSourceUrl, onlineMvMediaId ?? undefined)
      .then((url) => {
        if (!ignore && url) {
          setOnlineMvUrl(url);
        }
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, [appScene, onlineMvSourceUrl, onlineMvMediaId, packageVideoPath, onlineMvTry]);
  const previewVideoPath =
    packageVideoPath && packageVideoPath !== selectedMediaPath ? packageVideoPath : onlineMvUrl || null;
  const playbackController = usePlaybackController(selectedMediaPath, previewVideoPath, activeReview?.id ?? null);
  // An online MV that stops playing (most often its address ran out, or the song server restarted)
  // is asked for again; the song server then looks it up anew.
  const onlineMvFailed = Boolean(onlineMvUrl) && playbackController.previewState === "failed";
  useEffect(() => {
    if (onlineMvFailed && onlineMvTry < 2) {
      setOnlineMvTries({ source: onlineMvSourceUrl, count: onlineMvTry + 1 });
    }
  }, [onlineMvFailed, onlineMvTry, onlineMvSourceUrl]);
  const microphoneMonitor = useMicrophoneMonitor();
  // The song's volume and the monitor's gain follow the microphone in use (lib/micLevels.ts).
  // The effect that keeps them comes before the one that applies them: in the render where the
  // microphone changes, the levels on hand still belong to the one before, so they must not be
  // kept under the new name.
  const micName = useMemo(
    () => activeMicName(microphoneMonitor.devices, microphoneMonitor.selectedDeviceId),
    [microphoneMonitor.devices, microphoneMonitor.selectedDeviceId]
  );
  const micLevelsOwnerRef = useRef<string | null>(null);
  const { setVolume: setPlaybackVolume, volume: playbackVolume } = playbackController;
  const { setMonitorGain, monitorGain, setReverb, reverb } = microphoneMonitor;
  useEffect(() => {
    if (micName && micLevelsOwnerRef.current === micName) {
      saveMicLevels(micName, { backing: playbackVolume, monitor: monitorGain, reverb });
    }
  }, [micName, playbackVolume, monitorGain, reverb]);
  useEffect(() => {
    if (!micName || micLevelsOwnerRef.current === micName) {
      return;
    }
    micLevelsOwnerRef.current = micName;
    const levels = micLevelsFor(micName);
    setPlaybackVolume(levels.backing);
    setMonitorGain(levels.monitor);
    setReverb(levels.reverb);
  }, [micName, setPlaybackVolume, setMonitorGain, setReverb]);
  const wordTimingSubtitlePath = useMemo(() => bestWordTimingSubtitlePath(selectedSubtitlePath, subtitleAssets), [selectedSubtitlePath, subtitleAssets]);
  // Where the song has no singing (original less backing), so a line before an interlude ends where
  // the singing stops instead of sweeping on until the next line (shared/voicePauses.ts).
  const voiceTracks =
    trackAssets.original?.path && trackAssets.backing?.path ? `${trackAssets.original.path}\n${trackAssets.backing.path}` : "";
  const [measuredVoice, setMeasuredVoice] = useState<{ tracks: string; voice: VoicePauses | null }>({ tracks: "", voice: null });
  useEffect(() => {
    if (!voiceTracks || !audioWorkflow.voicePauses) {
      return;
    }
    let live = true;
    const [originalPath, backingPath] = voiceTracks.split("\n");
    audioWorkflow
      .voicePauses(originalPath, backingPath)
      .then((voice) => {
        if (live) {
          setMeasuredVoice({ tracks: voiceTracks, voice });
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [voiceTracks]);
  const voice = measuredVoice.tracks === voiceTracks ? measuredVoice.voice : null;
  const cues = useMemo(() => {
    // An LRC line gives only when it begins; its end comes from the song's pauses.
    const timed = (filePath: string, text: string) => {
      const parsed = parseSubtitleFile(filePath, text);
      return /\.lrc$/i.test(filePath) ? withLineEnds(parsed, voice) : parsed;
    };
    const primaryCues = timed(selectedSubtitlePath, scriptText);
    if (wordTimingSubtitlePath && wordTimingSubtitlePath !== selectedSubtitlePath && wordTimingText.trim()) {
      const wordTimingCues = timed(wordTimingSubtitlePath, wordTimingText);
      return wordTimingCues.length > 0 ? wordTimingCues : primaryCues;
    }
    return primaryCues;
  }, [scriptText, selectedSubtitlePath, wordTimingSubtitlePath, wordTimingText, voice]);
  const activeCueIndex = useMemo(() => findActiveCue(cues, playbackController.currentTime), [cues, playbackController.currentTime]);
  const activeCue = activeCueIndex >= 0 ? cues[activeCueIndex] : null;
  const isRunning = Boolean(runningJob);
  const autoSavesAudio = shouldAutoSaveAudio(options);
  const activeReviewTitle = activeReview ? reviewDisplayTitle(activeReview) : "";
  const stats = useMemo(() => derivePackageStats(history), [history]);
  const karaokePackages = useMemo(
    () => Array.from(stats.byKey.values()).map((group) => group.entry),
    [stats]
  );
  const orderedKaraokePackages = useMemo(() => {
    const byId = new Map(karaokePackages.map((entry) => [entry.id, entry]));
    const manuallyOrdered: SavedJobHistory[] = [];
    for (const id of setlistOrder) {
      const entry = byId.get(id);
      if (entry) {
        manuallyOrdered.push(entry);
        byId.delete(id);
      }
    }
    // Newly processed resources are not in a previously saved manual order.
    // Keep them at the front in their default newest-first order.
    const newestUnordered = karaokePackages.filter((entry) => byId.has(entry.id));
    return [...newestUnordered, ...manuallyOrdered];
  }, [karaokePackages, setlistOrder]);
  const roomSetlistItems = useMemo(
    () =>
      orderedKaraokePackages.map((entry) => ({
        entry,
        title: reviewDisplayTitle(entry),
        ready: Boolean(entry.workflowMode === "karaoke" && entry.playbackBundle.controllable)
      })),
    [orderedKaraokePackages]
  );
  // Home shows the whole library as one pile of records, newest on top.
  const karaokeGroups = useMemo(() => Array.from(stats.byKey.values()), [stats]);
  const hasLibrary = karaokeGroups.length > 0;
  /** A search has the page: its results (or its error, or the wait for them) stand in for the library. */
  const searchOnScreen = Boolean(youtubeError || youtubeSearching || youtubeResults.length > 0 || artistBlock);
  const cachedPackageForInput = useMemo(() => {
    const sourceUrl = sourceUrlForKey(options.input);
    if (!sourceUrl) {
      return null;
    }
    const key = normalizeSourceUrlForKey(sourceUrl);
    return (
      history.find((entry) => {
        if (isSampleHistoryEntry(entry)) {
          return false;
        }
        const entryUrl = entry.sourceUrl || sourceUrlForKey(entry.input);
        return entryUrl ? normalizeSourceUrlForKey(entryUrl) === key : false;
      }) ?? null
    );
  }, [history, options.input]);
  const roomQueue = roomStatus?.queue ?? [];
  const nextRoomRequest = roomQueue.find((item) => item.status === "queued") ?? null;
  // 已点: the songs asked for and not sung yet, in the order they will be sung. A song still being made
  // keeps its place; the first one that is ready goes first.
  const requests = useMemo(
    () =>
      roomQueue.filter(
        (item) => item.status === "queued" || item.status === "running" || item.status === "ready" || item.status === "failed"
      ),
    [roomQueue]
  );
  // A karaoke song's details (lyrics, backing track, folder, source) live behind the card's edit
  // button, in the review scene. Only a transcript, which has no such scene, is reviewed in place.
  const packageDetail = Boolean(activeReview && activeReview.workflowMode !== "karaoke");
  const showWorkspace = Boolean(
    workspaceMode !== "karaoke" && (activeReview || jobs.length > 0 || advancedOpen)
  );
  const effectiveTheme = themeMode === "system" ? (systemPrefersDark ? "dark" : "light") : themeMode;
  const currentNavTarget: AppNavTarget =
    appScene === "karaoke-room" || appScene === "lyrics-review" ? "karaoke" : workspaceMode;
  const canEnterActiveStage = Boolean(
    activeReview?.workflowMode === "karaoke" && activeReview.playbackBundle.controllable
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(SETLIST_ORDER_STORAGE_KEY, JSON.stringify(setlistOrder));
    } catch {
      // ignore quota / private mode failures
    }
  }, [setlistOrder]);

  useEffect(() => {
    audioWorkflow
      .listHistory()
      .then(setHistory)
      .catch((error: Error) => {
        if (hasNativeAudioWorkflow) {
          setStatusMessage(error.message);
        }
      });
  }, []);

  useEffect(() => {
    void hydrateLocaleFromHost(audioWorkflow);
  }, []);

  useEffect(() => {
    let ignore = false;
    audioWorkflow
      .getSettings?.()
      .then((settings) => {
        if (ignore) {
          return;
        }
        setThemeMode(settings?.themeMode ?? "light");
        setAccentColor(normalizeAccentColor(settings?.accentColor));
        setHfToken(settings?.hfToken ?? null);
        setHfEndpoint(settings?.hfEndpoint ?? null);
        setSeparatorModelDir(settings?.separatorModelDir ?? null);
        setSearchSources(normalizeSearchSources(settings?.searchSources, MEDIA_SEARCH_SOURCES));
        setHomeLook(normalizeHomeLook(settings?.homeLook));
        setLyricsCatalogue(settings?.lyricsCatalogue !== false);
        const carried = takeRememberedKeepBacking();
        if (carried === true && settings?.keepBackingVocals !== true) {
          setKeepBackingVocals(true);
          void audioWorkflow.setSettings?.({ keepBackingVocals: true }).catch(() => undefined);
        } else {
          setKeepBackingVocals(settings?.keepBackingVocals === true);
        }
        if (setupAvailable(audioWorkflow) && (settings?.setupVersion ?? 0) < SETUP_VERSION) {
          setSetupOpen(true);
        }
      })
      .catch(() => undefined);
    // Run UVR detection on first render so we can show the auto-link
    // badge in Settings without forcing the user to hit "Re-detect"
    // manually. Detection is cheap (filesystem-only) and idempotent.
    audioWorkflow
      .detectUvr?.()
      .then((payload) => {
        if (ignore || !payload) {
          return;
        }
        setUvrDetection(payload);
        if (payload.appliedToSettings && payload.currentSeparatorModelDir) {
          setSeparatorModelDir(payload.currentSeparatorModelDir);
        }
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    const mediaQuery = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mediaQuery) {
      setSystemPrefersDark(false);
      return;
    }
    const update = () => setSystemPrefersDark(mediaQuery.matches);
    update();
    mediaQuery.addEventListener?.("change", update);
    return () => mediaQuery.removeEventListener?.("change", update);
  }, []);

  const handleLanguageChange = useCallback(
    async (nextLocale: AppLocale) => {
      if (nextLocale === currentLocale) {
        return;
      }
      try {
        await setAppLocale(nextLocale, audioWorkflow);
      } catch {
        // Locale is best-effort; renderer keeps current language on failure.
      }
    },
    [currentLocale]
  );

  const handleThemeModeChange = useCallback(async (nextThemeMode: ThemeMode) => {
    setThemeMode(nextThemeMode);
    try {
      await audioWorkflow.setSettings?.({ themeMode: nextThemeMode });
    } catch {
      // Theme still updates for this session.
    }
  }, []);

  const handleAccentColorChange = useCallback(async (nextAccentColor: AccentColor) => {
    setAccentColor(nextAccentColor);
    try {
      await audioWorkflow.setSettings?.({ accentColor: nextAccentColor });
    } catch {
      // Accent still updates for this session.
    }
  }, []);

  const handleHfTokenChange = useCallback(async (nextToken: string | null) => {
    setHfToken(nextToken);
    try {
      await audioWorkflow.setSettings?.({ hfToken: nextToken });
    } catch {
      // Token still updates for this session.
    }
  }, []);

  const handleHfEndpointChange = useCallback(async (nextEndpoint: string | null) => {
    setHfEndpoint(nextEndpoint);
    try {
      await audioWorkflow.setSettings?.({ hfEndpoint: nextEndpoint });
    } catch {
      // Endpoint still updates for this session.
    }
  }, []);

  const handleSeparatorModelDirChange = useCallback(async (nextDir: string | null) => {
    setSeparatorModelDir(nextDir);
    try {
      await audioWorkflow.setSettings?.({ separatorModelDir: nextDir });
    } catch {
      // Dir still updates for this session.
    }
  }, []);

  const handleLyricsCatalogueChange = useCallback(async (on: boolean) => {
    setLyricsCatalogue(on);
    try {
      await audioWorkflow.setSettings?.({ lyricsCatalogue: on });
    } catch {
      // The choice still holds for this session.
    }
  }, []);

  const handleKeepBackingVocalsChange = useCallback(async (on: boolean) => {
    setKeepBackingVocals(on);
    try {
      await audioWorkflow.setSettings?.({ keepBackingVocals: on });
    } catch {
      // The choice still holds for this session.
    }
  }, []);

  const handleSearchSourcesChange = useCallback(async (next: MediaSearchSource[]) => {
    const sources = normalizeSearchSources(next, MEDIA_SEARCH_SOURCES);
    setSearchSources(sources);
    try {
      await audioWorkflow.setSettings?.({ searchSources: sources });
    } catch {
      // The choice still holds for this session.
    }
  }, []);

  /** The setup changed settings in the main process (the model mirror): take them in here too. */
  const handleSetupSettingsChanged = useCallback(() => {
    void audioWorkflow
      .getSettings?.()
      .then((settings) => {
        setHfEndpoint(settings?.hfEndpoint ?? null);
        setSearchSources(normalizeSearchSources(settings?.searchSources, MEDIA_SEARCH_SOURCES));
      })
      .catch(() => undefined);
  }, []);

  const handleHomeLookChange = useCallback(async (look: HomeLook) => {
    setHomeLook(look);
    try {
      await audioWorkflow.setSettings?.({ homeLook: look });
    } catch {
      // The choice still holds for this session.
    }
  }, []);

  const handlePickFolder = useCallback(async (): Promise<string | null> => {
    if (!audioWorkflow.selectFolder) {
      return null;
    }
    try {
      return await audioWorkflow.selectFolder();
    } catch {
      return null;
    }
  }, []);

  const handleRedetectUvr = useCallback(async (): Promise<UvrDetectionResult | null> => {
    if (!audioWorkflow.detectUvr) {
      return null;
    }
    try {
      const payload = await audioWorkflow.detectUvr();
      if (payload) {
        setUvrDetection(payload);
        if (payload.appliedToSettings && payload.currentSeparatorModelDir) {
          setSeparatorModelDir(payload.currentSeparatorModelDir);
        }
      }
      return payload;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    let ignore = false;
    const refresh = () => {
      audioWorkflow
        .getRoomStatus()
        .then((nextStatus) => {
          if (!ignore) {
            setRoomStatus(nextStatus);
          }
        })
        .catch((error: Error) => {
          if (!ignore) {
            setRoomMessage(error.message);
          }
        });
    };
    refresh();
    const interval = window.setInterval(refresh, 3000);
    return () => {
      ignore = true;
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    if (!roomStatus?.remoteUrl) {
      setRoomQrDataUrl("");
      return;
    }
    QRCode.toDataURL(roomStatus.remoteUrl, {
      color: {
        dark: "#252b22",
        light: "#eef1ea"
      },
      errorCorrectionLevel: "M",
      margin: 0,
      width: 180
    })
      .then((url) => {
        if (!ignore) {
          setRoomQrDataUrl(url);
        }
      })
      .catch(() => {
        if (!ignore) {
          setRoomQrDataUrl("");
        }
      });
    return () => {
      ignore = true;
    };
  }, [roomStatus?.remoteUrl]);

  useEffect(() => {
    const stopListening = audioWorkflow.onJobLog((log) => {
      setLogs((current) => {
        const next = current + log.chunk;
        logsRef.current = next;
        return next;
      });
    });
    return stopListening;
  }, []);

  useEffect(() => {
    const stop = audioWorkflow.onJobProgress?.((event: JobProgressStage) => {
      setProgressStages((current) => {
        const next = new Map(current);
        const existing = next.get(event.name);
        next.set(event.name, {
          name: event.name,
          progress: event.done ? 1 : event.progress,
          message: event.message ?? existing?.message,
          done: event.done ?? existing?.done ?? false,
          failed: event.failed ?? existing?.failed ?? false
        });
        return next;
      });
    });
    return () => {
      if (stop) {
        stop();
      }
    };
  }, []);

  const openSettingsToField = useCallback((fieldId: string) => {
    setSettingsOpen(true);
    // Wait for the settings drawer animation (motion-duration ~ 220ms) before
    // attempting to scroll/focus, otherwise the input is still hidden by the
    // initial transform and `scrollIntoView` does nothing.
    window.setTimeout(() => {
      const target = document.getElementById(fieldId);
      if (!target) {
        return;
      }
      // The HuggingFace and model-folder fields sit in Settings' folded "Advanced" group.
      const group = target.closest("details");
      if (group) group.open = true;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      try {
        target.focus({ preventScroll: true });
      } catch {
        target.focus();
      }
    }, 280);
  }, []);
  const openSettingsToHfToken = useCallback(
    () => openSettingsToField(HF_TOKEN_FIELD_ID),
    [openSettingsToField]
  );
  const openSettingsToSeparatorModelDir = useCallback(
    () => openSettingsToField(SEPARATOR_MODEL_DIR_FIELD_ID),
    [openSettingsToField]
  );

  useEffect(() => {
    const stop = audioWorkflow.onJobFailed?.((event: JobFailedEvent) => {
      // User-initiated cancellations are not failures from the user's POV.
      if (event.reason === "canceled") {
        return;
      }
      failedEventJobIdsRef.current.add(event.jobId);
      window.setTimeout(() => failedEventJobIdsRef.current.delete(event.jobId), 2000);

      const reasonKey = reasonToCamelCase(event.reason);
      const tNow = tRef.current;
      const title = tNow(`capture:error.${reasonKey}.title`);
      const body = tNow(`capture:error.${reasonKey}.body`);
      const actions: NotificationAction[] = [];
      for (const action of event.hint?.actions ?? []) {
        if (action.id === "waitAndRetry") {
          // Nothing to do but wait; a key that only closes the notice repeats its ×.
          continue;
        }
        actions.push({
          id: action.id,
          label: tNow(action.labelKey),
          onClick: () => {
            const tHandler = tRef.current;
            switch (action.id) {
              case "openAdvancedCookies":
                setAdvancedOpen(true);
                break;
              case "signInYoutube": {
                if (!audioWorkflow.signInToYoutube) {
                  setAdvancedOpen(true);
                  break;
                }
                const signIn = async (): Promise<YoutubeSignInStatus | null> => {
                  // Signed in with a profile of the person's own browser: sign in there, not in a
                  // separate window (which would take the profile's place).
                  const current = await audioWorkflow.youtubeSignInStatus?.().catch(() => null);
                  const profile = current?.profile;
                  if (profile && audioWorkflow.signInInBrowserProfile) {
                    const words = { browser: profile.browserName, name: profile.name };
                    if (profile.state === "denied") {
                      void audioWorkflow.openFullDiskAccess?.();
                      pushNotification({ level: "warning", title: tRef.current("capture:youtubeSignIn.profileDenied", words), ttlMs: 10000 });
                      return null;
                    }
                    if (profile.state === "signed-in") {
                      pushNotification({ level: "warning", title: tRef.current("capture:youtubeSignIn.profileBlocked", words), ttlMs: 10000 });
                      return null;
                    }
                    if (profile.state === "unreadable") {
                      // Studio could not read the profile's sign-in: read it again (macOS may ask
                      // about the browser's key once more), rather than sending them to sign in.
                      pushNotification({ level: "warning", title: tRef.current("capture:youtubeSignIn.profileUnreadable", words), ttlMs: 12000 });
                      return audioWorkflow.readBrowserProfileAgain ? audioWorkflow.readBrowserProfileAgain("youtube") : null;
                    }
                    pushNotification({ level: "info", title: tRef.current("capture:youtubeSignIn.inProfile", words), ttlMs: 8000 });
                    return audioWorkflow.signInInBrowserProfile("youtube");
                  }
                  return audioWorkflow.signInToYoutube!();
                };
                void signIn().then((status) => {
                  if (!status) {
                    return;
                  }
                  if (!status.signedIn) {
                    // No Chrome, Edge or Brave to sign in with (Google refuses Studio's own windows).
                    if (status.browser === null && !status.profile) {
                      pushNotification({ level: "warning", title: tRef.current("capture:youtubeSignIn.noBrowser"), ttlMs: 8000 });
                    }
                    return;
                  }
                  // The song in the box is the one that failed: make it again at once.
                  const again = /^https?:\/\/([\w-]+\.)*(youtube\.com|youtu\.be)\//i.test(optionsRef.current.input.trim());
                  pushNotification({
                    level: "info",
                    title: tRef.current(again ? "capture:youtubeSignIn.retrying" : "capture:youtubeSignIn.done"),
                    ttlMs: 4000
                  });
                  if (again) {
                    runJobRef.current?.();
                  }
                });
                break;
              }
              case "enableLocalFallback":
                setOptions((current) => ({ ...current, subtitleSource: "local", localFallback: true }));
                runJobRef.current?.({ subtitleSource: "local", localFallback: true });
                break;
              case "disableSeparation":
                // One-shot recovery: re-run THIS job without separation, but
                // leave the checkbox checked so the next paste defaults back
                // to "create backing" (the normal karaoke default). The disable
                // toast is for when separation flaked once, not a permanent
                // preference change).
                runJobRef.current?.({ separate: false });
                break;
              case "retry":
                runJobRef.current?.();
                break;
              case "copySetupCommand": {
                const cmd = setupCommandForReason(event.reason);
                void copyToClipboard(cmd).then((ok) => {
                  if (ok) {
                    pushNotification({
                      level: "info",
                      title: tHandler("capture:error.copySuccess.command"),
                      ttlMs: 3000
                    });
                  }
                });
                break;
              }
              case "openOutputFolder": {
                const target = optionsRef.current.outputDir || "";
                if (target) {
                  void audioWorkflow.openPath(target);
                }
                break;
              }
              case "copyLog": {
                void copyToClipboard(logsRef.current).then((ok) => {
                  if (ok) {
                    pushNotification({
                      level: "info",
                      title: tHandler("capture:error.copySuccess.log"),
                      ttlMs: 3000
                    });
                  }
                });
                break;
              }
              case "openHfTokenSettings":
                openSettingsToHfToken();
                break;
              case "openSeparatorModelDirSettings":
                openSettingsToSeparatorModelDir();
                break;
            }
          }
        });
      }
      pushNotification({
        id: `job-failed-${event.jobId}`,
        level: "error",
        title,
        body,
        actions,
        jobId: event.jobId
      });
    });
    return () => {
      if (stop) {
        stop();
      }
    };
  }, [pushNotification]);

  const warnedStageKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!liveJob || liveJob.failedStages.length === 0) {
      return;
    }
    const tNow = tRef.current;
    for (const stage of liveJob.failedStages) {
      const key = `${liveJob.jobId}:${stage}`;
      if (warnedStageKeysRef.current.has(key)) {
        continue;
      }
      warnedStageKeysRef.current.add(key);
      // Today only `separation` has an actionable mid-flight recovery; other
      // stage failures (when the CLI keeps going) reach the user via the
      // success/warning toast at job end. Extend this switch when more
      // non-fatal stages land.
      if (stage !== "separation") {
        continue;
      }
      const actions: NotificationAction[] = [
        {
          id: "disableSeparation",
          label: tNow("capture:error.action.disableSeparation"),
          onClick: () => {
            // One-shot retry without separation. Don't mutate `options` so
            // the checkbox stays in its user-chosen state for the next run.
            runJobRef.current?.({ separate: false });
          }
        },
        {
          id: "copySetupCommand",
          label: tNow("capture:error.action.copySetupCommand"),
          onClick: () => {
            const cmd = setupCommandForReason("separator_missing");
            void copyToClipboard(cmd).then((ok) => {
              if (ok) {
                pushNotification({
                  level: "info",
                  title: tRef.current("capture:error.copySuccess.command"),
                  ttlMs: 3000
                });
              }
            });
          }
        },
        {
          id: "copyLog",
          label: tNow("capture:error.action.copyLog"),
          onClick: () => {
            void copyToClipboard(logsRef.current).then((ok) => {
              if (ok) {
                pushNotification({
                  level: "info",
                  title: tRef.current("capture:error.copySuccess.log"),
                  ttlMs: 3000
                });
              }
            });
          }
        }
      ];
      pushNotification({
        id: `stage-warn-${liveJob.jobId}-${stage}`,
        level: "warning",
        title: tNow("capture:warn.separationSkipped.title"),
        body: tNow("capture:warn.separationSkipped.body"),
        actions,
        jobId: liveJob.jobId
      });
    }
  }, [liveJob, pushNotification]);

  useEffect(() => {
    let ignore = false;

    if (!options.input.trim()) {
      setPreview(null);
      return;
    }

    audioWorkflow
      .previewCommand(options)
      .then((nextPreview) => {
        if (!ignore) {
          setPreview(nextPreview);
        }
      })
      .catch((error: Error) => {
        if (!ignore) {
          setPreview(null);
          setStatusMessage(error.message);
        }
      });

    return () => {
      ignore = true;
    };
  }, [options]);

  useEffect(() => {
    const nextSubtitle = selectReviewSubtitlePath(activeReview, subtitleAssets);
    const nextRole: TrackRole = trackAssets.backing ? "backing" : trackAssets.original ? "original" : "custom";
    const nextMedia =
      nextRole === "custom"
        ? playbackBundle?.localAudioPath ?? playbackBundle?.localVideoPath ?? activeReview?.primaryMedia ?? playbackAssets[0]?.path ?? ""
        : trackAssets[nextRole]?.path ?? "";
    setSelectedSubtitlePath(nextSubtitle);
    setSelectedMediaPath(nextMedia);
    setTrackRole(nextRole);
    if (activeReview) {
      setReviewTab("karaoke");
    }
  }, [activeReview?.id, playbackAssets, playbackBundle, subtitleAssets, trackAssets]);

  useEffect(() => {
    if (trackRole === "custom") {
      return;
    }
    const asset = trackAssets[trackRole];
    if (asset) {
      setSelectedMediaPath(asset.path);
    }
  }, [trackRole, trackAssets]);

  useEffect(() => {
    let ignore = false;
    setScriptText("");
    setScriptStatus("");

    if (!selectedSubtitlePath) {
      return;
    }

    audioWorkflow
      .readTextFile(selectedSubtitlePath)
      .then((content) => {
        if (!ignore) {
          setScriptText(content);
          setScriptStatus(t("capture:script.status.loaded"));
        }
      })
      .catch((error: Error) => {
        if (!ignore) {
          setScriptStatus(error.message);
        }
      });

    return () => {
      ignore = true;
    };
  }, [selectedSubtitlePath]);

  useEffect(() => {
    let ignore = false;

    if (!wordTimingSubtitlePath || wordTimingSubtitlePath === selectedSubtitlePath) {
      setWordTimingText("");
      return () => {
        ignore = true;
      };
    }

    audioWorkflow
      .readTextFile(wordTimingSubtitlePath)
      .then((content) => {
        if (!ignore) {
          setWordTimingText(content);
        }
      })
      .catch(() => {
        if (!ignore) {
          setWordTimingText("");
        }
      });

    return () => {
      ignore = true;
    };
  }, [selectedSubtitlePath, wordTimingSubtitlePath]);

  const captureInputKind = useMemo(() => classifyCaptureInput(options.input), [options.input]);
  const captureBusy = isRunning || youtubeSearching;
  const capturePlanParts = [
    options.workflowMode === "karaoke"
      ? t("capture:flow.karaokePlan")
      : t("capture:flow.subtitlePlan"),
    options.language
      ? t("capture:flow.languageValue", { language: options.language.toUpperCase() })
      : t("capture:flow.autoLanguage")
  ];
  if (options.workflowMode === "karaoke") {
    capturePlanParts.push(
      options.separate ? t("capture:flow.withBacking") : t("capture:flow.originalOnly")
    );
  }
  const capturePlanSummary = capturePlanParts.join(" · ");
  let captureActionIcon: "folder" | "search" | "spark" | "plus" = "spark";
  let captureActionLabel = t("common:actions.addSong");
  // The box holds the song being made (or nothing) while it runs: its key stops that song. Anything
  // else typed there is searched, or queued when it is a link or a file.
  const boxShowsRunningJob = Boolean(
    runningJob && (!options.input.trim() || options.input.trim() === runningJob.input.trim())
  );
  if (cachedPackageForInput) {
    captureActionIcon = "folder";
    captureActionLabel = t("capture:cache.openExisting");
  } else if (youtubeSearching) {
    captureActionIcon = "search";
    captureActionLabel = t("common:actions.searching");
  } else if (captureInputKind === "search") {
    captureActionIcon = "search";
    captureActionLabel = t("common:actions.search");
  } else if (options.workflowMode === "karaoke") {
    captureActionIcon = "plus";
    captureActionLabel = t("capture:queue.add");
  }

  useEffect(() => {
    const trimmed = options.input.trim();
    const normalized = normalizeCaptureInput(trimmed);
    if (classifyCaptureInput(trimmed) !== "url") {
      setUrlPreview(null);
      setUrlPreviewState("idle");
      return;
    }
    if (!audioWorkflow.prefetchUrlMetadata) {
      return;
    }
    const requestId = ++previewRequestIdRef.current;
    setUrlPreviewState("loading");
    const handle = window.setTimeout(() => {
      audioWorkflow
        .prefetchUrlMetadata?.(normalized)
        .then((value) => {
          if (requestId !== previewRequestIdRef.current) {
            return;
          }
          if (value) {
            setUrlPreview(value);
            setUrlPreviewState("loaded");
          } else {
            setUrlPreview(null);
            setUrlPreviewState("error");
          }
        })
        .catch(() => {
          if (requestId !== previewRequestIdRef.current) {
            return;
          }
          setUrlPreview(null);
          setUrlPreviewState("error");
        });
    }, 350);
    return () => {
      window.clearTimeout(handle);
    };
  }, [options.input]);

  function updateOptions(update: Partial<JobOptions>) {
    setOptions((current) => ({ ...current, ...update }));
  }

  function setWorkflowMode(workflowMode: WorkflowMode) {
    updateOptions({
      workflowMode,
      localFallback: true,
      separate: workflowMode === "karaoke",
      saveAudio: false,
      formats: workflowMode === "karaoke" ? ["lrc"] : ["srt"]
    });
  }

  async function chooseInput() {
    const selected = await audioWorkflow.selectInput();
    if (selected) {
      updateOptions({ input: selected });
    }
  }

  async function chooseOutputDir() {
    const selected = await audioWorkflow.selectOutputDir();
    if (selected) {
      updateOptions({ outputDir: selected });
    }
  }

  const searchSourcesLabel = searchSources
    .map((source) => (source === "bilibili" ? t("capture:search.bilibili") : t("capture:search.youtube")))
    .join(" + ");

  async function runUnifiedMediaSearch(queryOverride?: string, opts: { keepArtist?: boolean } = {}) {
    const query = (queryOverride ?? options.input).trim();
    if (!query || classifyCaptureInput(query) !== "search") {
      return;
    }
    const seq = (searchSeqRef.current += 1);
    setYoutubeError("");
    setYoutubeSearching(true);
    setYoutubeResults([]);
    setSearchedQuery(query);
    setSearchPage(1);
    setSearchMore("idle");
    if (!opts.keepArtist) {
      // When the text is an artist's name, that artist's songs come up above the videos. The video
      // search does not wait for this and is the same search with or without it.
      setArtistBlock(null);
      setArtistSongsOpen(false);
      void audioWorkflow
        .artistSongs(query)
        .then((found) => {
          if (searchSeqRef.current === seq) {
            setArtistBlock(found);
          }
        })
        .catch(() => undefined);
    }
    try {
      const rows = await audioWorkflow.mediaSearch(query, { appendKaraoke: youtubeAppendKaraoke, page: 1 });
      if (searchSeqRef.current !== seq) {
        return;
      }
      setYoutubeResults(rows);
      if (!rows.length) {
        setYoutubeError(t("capture:search.noResults"));
      } else if (!hasLibrary) {
        // With songs the results open right under the box; only the introduction pushes them off the screen.
        window.setTimeout(() => {
          document.getElementById("mediaSearchResults")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 80);
      }
    } catch (error) {
      if (searchSeqRef.current !== seq) {
        return;
      }
      setYoutubeResults([]);
      setYoutubeError(error instanceof Error ? error.message : t("capture:search.failedBoth"));
    } finally {
      if (searchSeqRef.current === seq) {
        setYoutubeSearching(false);
      }
    }
  }

  async function loadMoreSearchResults() {
    if (!searchedQuery || searchMore !== "idle") {
      return;
    }
    const seq = searchSeqRef.current;
    const page = searchPage + 1;
    setSearchMore("loading");
    try {
      const rows = await audioWorkflow.mediaSearch(searchedQuery, { appendKaraoke: youtubeAppendKaraoke, page });
      if (searchSeqRef.current !== seq) {
        return;
      }
      const have = new Set(youtubeResults.map((row) => row.url));
      const fresh = rows.filter((row) => !have.has(row.url));
      setYoutubeResults((current) => [...current, ...fresh]);
      setSearchPage(page);
      // A page with nothing new is the end of what the platforms have for this search.
      setSearchMore(fresh.length ? "idle" : "done");
    } catch {
      if (searchSeqRef.current === seq) {
        setSearchMore("idle");
      }
    }
  }

  function searchArtistSong(artist: string, song: string) {
    const query = `${artist} ${song}`;
    updateOptions({ input: query });
    void runUnifiedMediaSearch(query, { keepArtist: true });
  }

  function submitCaptureInput() {
    if (!options.input.trim()) {
      return;
    }
    if (cachedPackageForInput) {
      openCachedInputPackage();
      return;
    }
    if (captureInputKind === "search") {
      void runUnifiedMediaSearch();
      return;
    }
    const normalized = normalizeCaptureInput(options.input);
    // A karaoke song goes on 已点 and is made in turn; the box is free for the next search at once.
    if (options.workflowMode === "karaoke") {
      if (normalized.trim() !== runningJob?.input.trim()) {
        // The preview's title when it has come; otherwise Studio shows the link's id until it knows.
        const knownTitle = urlPreviewState === "loaded" ? urlPreview?.title?.trim() ?? "" : "";
        void queueSong(normalized, knownTitle).then((queued) => {
          if (queued) {
            updateOptions({ input: "" });
          }
        });
      }
      return;
    }
    if (isRunning) {
      return;
    }
    if (normalized !== options.input.trim()) {
      updateOptions({ input: normalized });
    }
    void runJob({ input: normalized });
    window.setTimeout(() => {
      document.getElementById("captureStatus")?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
  }

  function applyYoutubeResult(row: YoutubeSearchResult, andProcess = false) {
    // A karaoke song goes on 已点 and is made in turn (or taken from the library when it is there
    // already); the results stay where they are.
    if (andProcess && options.workflowMode === "karaoke") {
      const made = libraryEntryForLink(row.url);
      if (made) {
        requestLibrarySong(made.id);
      } else {
        void queueSong(row.url, row.title);
      }
      return;
    }
    if (andProcess && isRunning) {
      return;
    }
    updateOptions({ input: row.url });
    setYoutubeError("");
    setWorkspaceMode("home");
    if (andProcess && !isRunning) {
      window.setTimeout(() => {
        void runJobRef.current?.({ input: row.url });
        window.setTimeout(() => {
          document.getElementById("captureStatus")?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 80);
      }, 0);
    } else {
      window.setTimeout(() => captureInputRef.current?.focus(), 0);
    }
  }

  function openCachedInputPackage() {
    if (!cachedPackageForInput) {
      return;
    }
    setSelectedHistoryId(cachedPackageForInput.id);
    setActiveJobId(null);
    setReviewTab("karaoke");
    setWorkspaceMode("home");
    setAppScene(cachedPackageForInput.workflowMode === "karaoke" ? "lyrics-review" : "workspace");
    setStatusMessage(t("capture:cache.openedExisting"));
  }

  function navigateHome() {
    setWorkspaceMode("home");
    setAppScene("workspace");
  }

  /** Adding a song is the box at the top of Home: go there and put the cursor in it. */
  function navigateAdd() {
    setWorkspaceMode("home");
    setAppScene("workspace");
    window.setTimeout(() => {
      captureInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      captureInputRef.current?.focus({ preventScroll: true });
    }, 0);
  }

  /** Leave a search: the results go and the library is back. */
  function clearSearch() {
    searchSeqRef.current += 1;
    setYoutubeResults([]);
    setYoutubeError("");
    setYoutubeSearching(false);
    setArtistBlock(null);
    setArtistSongsOpen(false);
    updateOptions({ input: "" });
  }

  function navigateKaraokeLobby() {
    setWorkspaceMode("karaoke");
    setAppScene("workspace");
  }

  function moveSetlistItem(historyId: string, direction: -1 | 1) {
    const ids = orderedKaraokePackages.map((entry) => entry.id);
    const index = ids.indexOf(historyId);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= ids.length) {
      return;
    }
    const next = [...ids];
    const [item] = next.splice(index, 1);
    next.splice(nextIndex, 0, item);
    setSetlistOrder(next);
  }

  function enterKaraokeStage(historyId?: string) {
    const targetId =
      historyId ??
      (selectedHistoryId && orderedKaraokePackages.some((entry) => entry.id === selectedHistoryId)
        ? selectedHistoryId
        : orderedKaraokePackages.find((entry) => entry.playbackBundle.controllable)?.id) ??
      orderedKaraokePackages[0]?.id;
    if (!targetId) {
      navigateKaraokeLobby();
      return;
    }
    const entry = history.find((item) => item.id === targetId) ?? orderedKaraokePackages.find((item) => item.id === targetId);
    if (!entry || entry.workflowMode !== "karaoke") {
      navigateKaraokeLobby();
      return;
    }
    if (!entry.playbackBundle.controllable) {
      selectHistoryEntry(entry.id);
      return;
    }
    enterKaraokeFromHistoryAndPlay(entry.id);
  }

  function handleFloatingKaraokeNav() {
    if (appScene === "karaoke-room") {
      return;
    }
    if (appScene === "lyrics-review" && canEnterActiveStage) {
      setReviewTab("karaoke");
      setAppScene("karaoke-room");
      return;
    }
    navigateKaraokeLobby();
  }

  const dockTitle = currentNavTarget === "karaoke" ? t("common:dock.karaokeTitle") : t("common:dock.homeTitle");
  const dockSubtitle =
    currentNavTarget === "karaoke"
      ? activeReviewTitle || t("common:dock.karaokeEmpty")
      : activeReviewTitle || t("common:dock.homeEmpty");
  const dockAction =
    currentNavTarget === "karaoke"
      ? roomSetlistItems.some((item) => item.ready)
        ? t("common:dock.ready")
        : t("common:dock.needsPackage")
      : currentNavTarget === "home" && cachedPackageForInput
        ? t("common:dock.cached")
        : undefined;

  const floatingNav =
    appScene === "karaoke-room" || appScene === "lyrics-review" ? (
      <FloatingBottomNav
        active={currentNavTarget}
        karaokeDisabled={false}
        contextTitle={dockTitle}
        contextSubtitle={dockSubtitle}
        contextAction={dockAction}
        onHome={navigateHome}
        onAdd={navigateAdd}
        onKaraoke={handleFloatingKaraokeNav}
        t={t}
      />
    ) : null;

  function handleHeaderNav(target: AppNavTarget) {
    if (target === "home") {
      navigateHome();
      return;
    }
    if (target === "add") {
      navigateAdd();
      return;
    }
    // Room tab opens the setlist lobby — never jump straight onto Stage from Home/Add.
    // If already singing, keep the Stage; use playlist controls to change songs.
    if (appScene === "karaoke-room") {
      return;
    }
    navigateKaraokeLobby();
  }

  const studioChromeHeader = (
    <header className="brandHeader">
      <div className="brandLogo" aria-label={t("common:appName")}>
        <span className="brandLogoLine">
          <BrandMark size="sm" />
          <span className="brandLogoStrong">Vocal</span>
          <span className="brandLogoLight">Flow</span>
        </span>
        <span className="brandLogoMeta">{t("common:home.established")}</span>
      </div>

      <div className="brandHeaderNav">
        <SegmentedControl
          variant="pill"
          value={currentNavTarget}
          options={[
            ["home", t("common:nav.home")],
            ["karaoke", t("common:nav.karaoke")]
          ]}
          onChange={handleHeaderNav}
        />
      </div>

      <div className="brandHeaderActions">
        <HeaderJobStatusPill
          job={liveJob}
          t={t}
          onActivate={() => {
            if (appScene !== "workspace") {
              navigateAdd();
            }
            window.setTimeout(() => {
              const target = document.getElementById("captureStatus");
              if (target) {
                target.scrollIntoView({ behavior: "smooth", block: "center" });
              }
            }, 0);
          }}
        />
        <button
          className="brandIconButton"
          type="button"
          onClick={() => setRoomDrawerOpen((open) => !open)}
          aria-label={t("room:drawerToggle")}
          aria-expanded={roomDrawerOpen}
          aria-controls="vocalflow-room-drawer"
        >
          <Icon name="qr" />
          {roomQueue.length > 0 || roomStatus?.nowPlaying ? (
            <span className="brandIconStatusDot" aria-label={t("room:statusDot")} />
          ) : null}
        </button>
        <button
          className="brandIconButton"
          type="button"
          onClick={() => setSettingsOpen(true)}
          aria-label={t("settings:button")}
        >
          <Icon name="settings" />
        </button>
      </div>
    </header>
  );

  const studioOverlays = (
    <>
      <RoomRemoteDrawer
        open={roomDrawerOpen}
        onClose={() => setRoomDrawerOpen(false)}
        roomStatus={roomStatus}
        roomQrDataUrl={roomQrDataUrl}
        roomMessage={roomMessage}
        roomQueue={roomQueue}
        nextRoomRequest={nextRoomRequest}
        isRunning={isRunning}
        onCopyLink={copyRemoteRoomLink}
        onProcessItem={(item) => {
          void processRoomQueueItem(item);
        }}
        onRemoveItem={removeRoomItem}
        onClearQueue={clearRoomQueue}
        t={t}
      />
      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        themeMode={themeMode}
        accentColor={accentColor}
        locale={currentLocale}
        hfToken={hfToken}
        hfEndpoint={hfEndpoint}
        separatorModelDir={separatorModelDir}
        searchSources={searchSources}
        loadTvLink={audioWorkflow.tvLinkStatus}
        setOpenAtLogin={audioWorkflow.setOpenAtLogin}
        loadStorage={audioWorkflow.storageStatus}
        setMvCacheLimit={audioWorkflow.setMvCacheLimit}
        clearTvCache={audioWorkflow.clearTvCache}
        loadYoutubeSignIn={audioWorkflow.youtubeSignInStatus}
        signInToYoutube={audioWorkflow.signInToYoutube}
        signOutOfYoutube={audioWorkflow.signOutOfYoutube}
        cancelYoutubeSignIn={audioWorkflow.cancelYoutubeSignIn}
        loadBilibiliSignIn={audioWorkflow.bilibiliSignInStatus}
        signInToBilibili={audioWorkflow.signInToBilibili}
        signOutOfBilibili={audioWorkflow.signOutOfBilibili}
        browserProfiles={audioWorkflow.browserProfiles}
        useBrowserProfile={audioWorkflow.useBrowserProfile}
        signInInBrowserProfile={audioWorkflow.signInInBrowserProfile}
        cancelBrowserProfileSignIn={audioWorkflow.cancelBrowserProfileSignIn}
        readBrowserProfileAgain={audioWorkflow.readBrowserProfileAgain}
        openFullDiskAccess={audioWorkflow.openFullDiskAccess}
        onRunSetup={
          setupAvailable(audioWorkflow)
            ? () => {
                setSettingsOpen(false);
                setSetupOpen(true);
              }
            : undefined
        }
        loadLyricsModels={audioWorkflow.lyricsModels}
        chooseLyricsModel={audioWorkflow.chooseLyricsModel}
        cancelLyricsModelDownload={audioWorkflow.cancelLyricsModelDownload}
        onSearchSourcesChange={handleSearchSourcesChange}
        lyricsCatalogue={lyricsCatalogue}
        onLyricsCatalogueChange={handleLyricsCatalogueChange}
        keepBackingVocals={keepBackingVocals}
        onKeepBackingVocalsChange={handleKeepBackingVocalsChange}
        homeLook={homeLook}
        onHomeLookChange={handleHomeLookChange}
        uvrDetection={uvrDetection}
        onThemeModeChange={handleThemeModeChange}
        onAccentColorChange={handleAccentColorChange}
        onLocaleChange={handleLanguageChange}
        onHfTokenChange={handleHfTokenChange}
        onHfEndpointChange={handleHfEndpointChange}
        onSeparatorModelDirChange={handleSeparatorModelDirChange}
        onPickFolder={handlePickFolder}
        onRedetectUvr={handleRedetectUvr}
        t={t}
      />
      <SetupGuide
        open={setupOpen && !showIntroSplash}
        api={audioWorkflow}
        searchSources={searchSources}
        onSearchSourcesChange={handleSearchSourcesChange}
        locale={currentLocale}
        onLocaleChange={handleLanguageChange}
        onSettingsChanged={handleSetupSettingsChanged}
        keepBackingVocals={keepBackingVocals}
        keepBackingAvailable={Boolean(uvrDetection?.keepBackingAvailable)}
        onKeepBackingVocalsChange={handleKeepBackingVocalsChange}
        onFinish={finishSetup}
        t={t}
      />
    </>
  );

  /** The setup was gone through or skipped: it does not open by itself again. */
  function finishSetup() {
    setSetupOpen(false);
    void audioWorkflow.setSettings?.({ setupVersion: SETUP_VERSION }).catch(() => undefined);
    if (appSceneRef.current === "workspace") {
      navigateAdd();
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    const firstFile = event.dataTransfer.files.item(0) as (File & { path?: string }) | null;
    if (firstFile?.path) {
      updateOptions({ input: firstFile.path });
      setWorkspaceMode("home");
    }
  }

  async function runJob(overrides: Partial<JobOptions> = {}, mode: RunJobMode = {}): Promise<JobResult | null> {
    const background = Boolean(mode.background);
    const jobId = crypto.randomUUID();
    const runOptions = withPackageOutputDir({ ...options, ...overrides }, jobId, overrides);
    if (!runOptions.input.trim() || isRunning) {
      return null;
    }

    const nextJob: JobRecord = {
      id: jobId,
      input: runOptions.input,
      status: "running"
    };

    // Activity column shows ONE card per distinct input. Retrying the
    // same URL/file replaces its prior `complete | failed | canceled`
    // card instead of appending — otherwise a flaky bilibili import that
    // takes 4 retries to succeed creates 4 stacked cards saying the same
    // title, which is exactly what the user complained about. We keep
    // genuinely-running jobs for *other* inputs (the IPC layer only
    // allows one in flight today, but we don't hardcode that here).
    const nextInputKey = runOptions.input.trim();
    setJobs((current) => [
      nextJob,
      ...current.filter((job) => {
        if (job.status === "running") {
          return job.input.trim() !== nextInputKey;
        }
        return job.input.trim() !== nextInputKey;
      })
    ]);
    setActiveJobId(jobId);
    // A job from the queue starts wherever the person is (singing in the Room, searching on Home)
    // and leaves the song on screen alone.
    if (!background) {
      setSelectedHistoryId(null);
      setWorkspaceMode("home");
    }
    logsRef.current = "";
    setLogs("");
    setProgressStages(new Map());
    setStatusMessage(t("common:status.running"));

    try {
      const result = await audioWorkflow.runJob(jobId, runOptions);
      const nextStatus = statusFromResult(result);
      setJobs((current) =>
        current.map((job) =>
          job.id === jobId
            ? {
                ...job,
                status: nextStatus,
                result
              }
            : job
        )
      );
      if (result.historyEntry) {
        setHistory((current) => upsertHistoryEntry(current, result.historyEntry!));
        // A finished song is shown only to someone who waited for it outside the Room; anyone else
        // keeps what they are doing and gets the notice below.
        if (!background && appSceneRef.current !== "karaoke-room") {
          setSelectedHistoryId(result.historyEntry.id);
          setWorkspaceMode("home");
          setAppScene("workspace");
          setReviewTab(result.historyEntry.workflowMode === "karaoke" ? "karaoke" : "script");
        }
      }
      const localizedFailure = nextStatus === "failed" ? localizeCliError(logsRef.current, t) : null;
      setStatusMessage(
        nextStatus === "complete"
          ? t("common:status.complete")
          : nextStatus === "canceled"
            ? t("common:status.canceled")
            : localizedFailure ?? t("common:status.failedWithCode", { code: result.exitCode ?? "?" })
      );

      if (nextStatus === "complete" && result.historyEntry && !background) {
        // Surface a success toast — and warn when an enhancement stage was
        // silently skipped (e.g. backing creation falling back to original
        // source) so the user understands why their package lacks backing.
        const skippedStages: string[] = [];
        for (const [name, stage] of progressStagesRef.current.entries()) {
          if (stage.failed) {
            skippedStages.push(t(`capture:stages.${name}`, { defaultValue: name }));
          }
        }
        const successTitle = t("capture:notify.successTitle", {
          title: reviewDisplayTitle(result.historyEntry)
        });
        const successBody =
          skippedStages.length > 0
            ? `${t("capture:notify.successBody")} · ${t("capture:notify.skippedSuffix", {
                stages: skippedStages.join(", "),
                defaultValue: `Skipped: ${skippedStages.join(", ")}`
              })}`
            : t("capture:notify.successBody");
        const actions: NotificationAction[] = [];
        const historyEntryId = result.historyEntry.id;
        if (result.historyEntry.workflowMode === "karaoke") {
          actions.push({
            id: "enterKaraoke",
            label: t("capture:notify.enterKaraokeAction"),
            onClick: () => {
              setSelectedHistoryId(historyEntryId);
              setWorkspaceMode("home");
              setReviewTab("karaoke");
              setAppScene("karaoke-room");
            }
          });
        }
        actions.push({
          id: "view",
          label: t("capture:notify.viewAction"),
          onClick: () => {
            setSelectedHistoryId(historyEntryId);
            setWorkspaceMode("home");
            setAppScene("workspace");
          }
        });
        actions.push({
          id: "addToRoom",
          label: t("capture:notify.roomAction"),
          onClick: () => {
            setSelectedHistoryId(historyEntryId);
            navigateKaraokeLobby();
          }
        });
        pushNotification({
          id: `job-succeeded-${jobId}`,
          level: skippedStages.length > 0 ? "warning" : "success",
          title: successTitle,
          body: successBody,
          actions,
          jobId
        });
      }
      return result;
    } catch (error) {
      setJobs((current) =>
        current.map((job) =>
          job.id === jobId
            ? {
                ...job,
                status: "failed"
              }
            : job
        )
      );
      const rawMessage = error instanceof Error ? error.message : "";
      setStatusMessage(localizeCliError(rawMessage, t) ?? rawMessage ?? t("common:status.failed"));

      // De-dupe against the IPC-driven failure toast: wait for the `job:failed`
      // event to land (~150 ms in practice; cap the wait at 500 ms), and only
      // push a generic fallback toast when the IPC path didn't already.
      window.setTimeout(() => {
        if (failedEventJobIdsRef.current.has(jobId)) {
          return;
        }
        const tNow = tRef.current;
        pushNotification({
          id: `job-failed-fallback-${jobId}`,
          level: "error",
          title: tNow("capture:error.unknown.title"),
          body: rawMessage || tNow("capture:error.unknown.body"),
          actions: [
            {
              id: "copyLog",
              label: tNow("capture:error.action.copyLog"),
              onClick: () => {
                void copyToClipboard(logsRef.current).then((ok) => {
                  if (ok) {
                    pushNotification({
                      level: "info",
                      title: tNow("capture:error.copySuccess.log"),
                      ttlMs: 3000
                    });
                  }
                });
              }
            }
          ],
          jobId
        });
      }, 500);
      return null;
    }
  }
  runJobRef.current = runJob;

  async function processRoomQueueItem(item: RoomQueueItem, enterAfterComplete = false): Promise<JobResult | null> {
    if (isRunning || item.status !== "queued") {
      return null;
    }
    try {
      setRoomMessage(t("capture:room.processing", { title: item.title }));
      setRoomStatus(await audioWorkflow.startRoomQueueItem(item.id));
      const result = await runJob(
        {
          input: item.input,
          workflowMode: "karaoke",
          localFallback: true,
          formats: ["lrc"]
        },
        { background: true }
      );
      const outcome = result ? statusFromResult(result) : "failed";
      const complete = outcome === "complete" && Boolean(result?.historyEntry);
      // A made song stays on the list, ready, in the place it was asked for.
      const status = await audioWorkflow.finishRoomQueueItem(
        item.id,
        complete ? "ready" : outcome === "canceled" ? "canceled" : "failed",
        result?.historyEntry?.id ?? null,
        complete || outcome === "canceled" ? null : t("capture:room.failed")
      );
      setRoomStatus(status);
      setRoomMessage(complete ? t("capture:room.processed") : t("capture:room.requestFailed"));
      const made = status.queue.find((entry) => entry.id === item.id) ?? null;
      if (complete && made) {
        if (enterAfterComplete) {
          await singRequest(made);
        } else if (awaitingRequestRef.current) {
          // The Room is waiting for the next song; it starts by itself, no notice needed.
        } else {
          const open = status.queue.filter(
            (entry) => entry.status === "queued" || entry.status === "running" || entry.status === "ready" || entry.status === "failed"
          );
          pushNotification({
            id: `request-ready-${item.id}`,
            level: "success",
            title: t("capture:queue.ready", { title: made.title }),
            body: t("capture:queue.readyPlace", { count: open.findIndex((entry) => entry.id === item.id) + 1 }),
            actions: [{ id: "sing", label: t("capture:queue.singNow"), onClick: () => void singRequest(made) }],
            ttlMs: 6000
          });
        }
      }
      return result;
    } catch (error) {
      setRoomStatus(await audioWorkflow.finishRoomQueueItem(item.id, "failed", null, error instanceof Error ? error.message : t("capture:room.failed")));
      setRoomMessage(error instanceof Error ? error.message : t("capture:room.failed"));
      return null;
    }
  }

  // Songs asked for while another is being made wait in the room queue (the same list phones add to)
  // and are made one after another. Only songs queued since Studio started go by themselves; older
  // ones still wait for a press, as an interrupted job is never restarted by itself.
  const sessionStartedAtRef = useRef(Date.now());
  const queueBusyRef = useRef(false);
  const queueTriedRef = useRef(new Set<string>());
  const [queueTick, setQueueTick] = useState(0);
  const queuedHere = useMemo(
    () =>
      roomQueue.filter(
        (item) => item.status === "queued" && (Date.parse(item.createdAt) || 0) >= sessionStartedAtRef.current - 1000
      ),
    [roomQueue]
  );
  // What each link is doing, for the keys on the search results.
  const pendingInputs = useMemo(() => {
    const pending = new Map<string, "making" | "queued" | "ready">();
    for (const item of roomQueue) {
      if (item.status === "queued" || item.status === "running" || item.status === "ready") {
        pending.set(item.input.trim(), item.status === "running" ? "making" : item.status === "ready" ? "ready" : "queued");
      }
    }
    if (runningJob) {
      pending.set(runningJob.input.trim(), "making");
    }
    return pending;
  }, [roomQueue, runningJob]);

  useEffect(() => {
    if (isRunning || queueBusyRef.current) {
      return;
    }
    // A song is started by the queue once at most, so one that cannot start never loops.
    const next = queuedHere.find((item) => !queueTriedRef.current.has(item.id));
    if (!next) {
      return;
    }
    queueTriedRef.current.add(next.id);
    queueBusyRef.current = true;
    void processRoomQueueItem(next).finally(() => {
      queueBusyRef.current = false;
      setQueueTick((tick) => tick + 1);
    });
  }, [isRunning, queuedHere, queueTick]);

  /** Puts a song on 已点: a new one (a link or a file) to be made first, or one from the library. */
  async function queueSong(input: string, title: string, historyId?: string): Promise<boolean> {
    const wanted = input.trim();
    if (!wanted) {
      return false;
    }
    try {
      const status = (await audioWorkflow.enqueueRoomSong(wanted, title, STUDIO_REQUESTER, historyId)) as RoomStatus & { alreadyQueued?: boolean };
      setRoomStatus(status);
      const open = status.queue.filter(
        (item) => item.status === "queued" || item.status === "running" || item.status === "ready" || item.status === "failed"
      );
      const mine = open.find((item) => (historyId ? item.resultHistoryId === historyId : item.input.trim() === wanted));
      const place = mine ? open.indexOf(mine) + 1 : open.length;
      // A typed link or file has no title here; the queue names it from the link or the file name.
      const shownTitle = title || mine?.title || t("capture:queue.thisSong");
      pushNotification({
        id: `queued-${wanted}`,
        level: "info",
        title: status.alreadyQueued
          ? t("capture:queue.already")
          : t("capture:queue.added", { title: shownTitle }),
        body: status.alreadyQueued ? undefined : t(historyId ? "capture:queue.positionReady" : "capture:queue.position", { count: place }),
        ttlMs: 3000
      });
      return true;
    } catch (error) {
      pushNotification({
        level: "error",
        title: t("capture:queue.failed"),
        body: error instanceof Error ? error.message : undefined
      });
      return false;
    }
  }

  // The request being sung, as far as this window knows: it leaves the list once another song plays
  // or the Room is left.
  const singingHistoryIdRef = useRef<string | null>(null);

  /** Sings a request now: the Room opens on it and it becomes the song being sung. */
  async function singRequest(item: RoomQueueItem) {
    const historyId = item.resultHistoryId;
    if (!historyId || !historyRef.current.some((entry) => entry.id === historyId)) {
      // The song it pointed at has been removed from the library since.
      await removeRoomItem(item.id);
      return;
    }
    setAwaitingRequest(false);
    singingHistoryIdRef.current = historyId;
    enterKaraokeFromHistoryAndPlay(historyId);
    try {
      setRoomStatus(await audioWorkflow.singRoomQueueItem(item.id));
    } catch {
      // The list is a convenience; the song plays either way.
    }
  }

  useEffect(() => {
    const singing = singingHistoryIdRef.current;
    if (singing === null) {
      return;
    }
    if (appScene === "karaoke-room" && activeReview?.id === singing) {
      return;
    }
    // Another song is on, or the Room was left: the request has been sung.
    singingHistoryIdRef.current = null;
    void audioWorkflow.singRoomQueueItem(null).then(setRoomStatus).catch(() => undefined);
  }, [appScene, activeReview?.id]);

  async function moveRequest(item: RoomQueueItem, toIndex: number) {
    // `toIndex` counts the list as shown (open requests); the stored list also holds sung and old ones.
    const target = requests[toIndex];
    const storedIndex = target ? roomQueue.findIndex((entry) => entry.id === target.id) : roomQueue.length;
    try {
      setRoomStatus(await audioWorkflow.moveRoomQueueItem(item.id, Math.max(0, storedIndex)));
    } catch (error) {
      setRoomMessage(error instanceof Error ? error.message : t("capture:room.failed"));
    }
  }

  async function retryRequest(item: RoomQueueItem) {
    queueTriedRef.current.delete(item.id);
    try {
      setRoomStatus(await audioWorkflow.retryRoomQueueItem(item.id));
    } catch (error) {
      setRoomMessage(error instanceof Error ? error.message : t("capture:room.failed"));
    }
  }

  async function removeRequest(item: RoomQueueItem) {
    // Taking off a song that is being made stops making it.
    if (item.status === "running" && runningJob) {
      await cancelJob();
    }
    await removeRoomItem(item.id);
  }

  /** The library's song made from this link, if there is one. */
  function libraryEntryForLink(link: string): SavedJobHistory | null {
    const sourceUrl = sourceUrlForKey(link);
    if (!sourceUrl) {
      return null;
    }
    const key = normalizeSourceUrlForKey(sourceUrl);
    return (
      historyRef.current.find((entry) => {
        if (isSampleHistoryEntry(entry) || entry.workflowMode !== "karaoke" || !entry.playbackBundle.controllable) {
          return false;
        }
        const entryUrl = entry.sourceUrl || sourceUrlForKey(entry.input);
        return entryUrl ? normalizeSourceUrlForKey(entryUrl) === key : false;
      }) ?? null
    );
  }

  function requestLibrarySong(historyId: string) {
    const entry = historyRef.current.find((item) => item.id === historyId);
    if (!entry) {
      return;
    }
    void queueSong(entry.sourceUrl || entry.input || `history:${entry.id}`, reviewDisplayTitle(entry), entry.id);
  }

  // At the end of a song whose next request is still being made, the Room waits for it.
  const [awaitingRequest, setAwaitingRequest] = useState(false);
  const awaitingRequestRef = useRef(awaitingRequest);
  awaitingRequestRef.current = awaitingRequest;
  useEffect(() => {
    if (!awaitingRequest) {
      return;
    }
    if (appScene !== "karaoke-room" || playbackController.isPlaying) {
      setAwaitingRequest(false);
      return;
    }
    const ready = requests.find((item) => item.status === "ready");
    if (ready) {
      void singRequest(ready);
      return;
    }
    if (!requests.some((item) => item.status === "queued" || item.status === "running")) {
      setAwaitingRequest(false);
    }
  }, [awaitingRequest, requests, appScene, playbackController.isPlaying]);

  /** What plays after this song: the first ready request, else the next one being made, else the library. */
  function nextInRoom(): { title: string; state: "ready" | "making" | "library"; historyId: string | null } | null {
    const ready = requests.find((item) => item.status === "ready" && item.resultHistoryId !== activeReview?.id);
    if (ready) {
      return { title: ready.title, state: "ready", historyId: ready.resultHistoryId ?? null };
    }
    const coming = requests.find((item) => item.status === "queued" || item.status === "running");
    if (coming) {
      return { title: coming.title, state: "making", historyId: null };
    }
    const next = nextLibrarySong();
    return next ? { title: reviewDisplayTitle(next), state: "library", historyId: next.id } : null;
  }

  function nextLibrarySong(): SavedJobHistory | null {
    if (!activeReview) {
      return null;
    }
    const currentIndex = orderedKaraokePackages.findIndex((entry) => entry.id === activeReview.id);
    return (currentIndex >= 0 ? orderedKaraokePackages[currentIndex + 1] : orderedKaraokePackages[0]) ?? null;
  }

  async function copyRemoteRoomLink() {
    if (!roomStatus?.remoteUrl) {
      return;
    }
    try {
      await navigator.clipboard.writeText(roomStatus.remoteUrl);
      setRoomMessage(t("room:copied"));
    } catch {
      setRoomMessage(roomStatus.remoteUrl);
    }
  }

  async function removeRoomItem(itemId: string) {
    try {
      setRoomStatus(await audioWorkflow.removeRoomQueueItem(itemId));
    } catch (error) {
      setRoomMessage(error instanceof Error ? error.message : t("capture:room.removeFailed"));
    }
  }

  async function clearRoomQueue() {
    try {
      setRoomStatus(await audioWorkflow.clearRoomQueue());
    } catch (error) {
      setRoomMessage(error instanceof Error ? error.message : t("capture:room.clearFailed"));
    }
  }

  async function cancelJob() {
    if (!runningJob) {
      return;
    }
    const canceled = await audioWorkflow.cancelJob(runningJob.id);
    if (canceled) {
      setJobs((current) => current.map((job) => (job.id === runningJob.id ? { ...job, status: "canceled" } : job)));
      setStatusMessage(t("common:status.canceled"));
    }
  }

  async function saveScript(): Promise<boolean> {
    if (!selectedSubtitlePath) {
      return false;
    }
    setScriptStatus(t("capture:script.status.saving"));
    try {
      await audioWorkflow.writeTextFile(selectedSubtitlePath, scriptText);
      setScriptStatus(t("capture:script.status.saved"));
      return true;
    } catch (error) {
      setScriptStatus(error instanceof Error ? error.message : "Save failed");
      return false;
    }
  }

  async function saveAndEnterKaraoke() {
    const saved = await saveScript();
    if (saved || !selectedSubtitlePath) {
      setAppScene("karaoke-room");
    }
  }

  async function removeHistoryEntries(historyIds: string[]) {
    const uniqueIds = [...new Set(historyIds)];
    let nextHistory = history;
    for (const historyId of uniqueIds) {
      nextHistory = await audioWorkflow.removeHistory(historyId);
    }
    setHistory(nextHistory);
    if (selectedHistoryId && uniqueIds.includes(selectedHistoryId)) {
      setSelectedHistoryId(null);
    }
  }

  function selectHistoryEntry(historyId: string) {
    const entry = history.find((item) => item.id === historyId);
    setSelectedHistoryId(historyId);
    setActiveJobId(null);
    setAppScene(entry?.workflowMode === "karaoke" ? "lyrics-review" : "workspace");
    setReviewTab("script");
  }

  function enterKaraokeFromHistory(historyId: string) {
    const entry = historyRef.current.find((item) => item.id === historyId);
    setSelectedHistoryId(historyId);
    setActiveJobId(null);
    setReviewTab("karaoke");
    setAppScene(entry?.workflowMode === "karaoke" ? "karaoke-room" : "workspace");
  }

  function enterKaraokeFromHistoryAndPlay(historyId: string) {
    autoplayPackageIdRef.current = historyId;
    enterKaraokeFromHistory(historyId);
  }

  /**
   * The next song in the Room. 已点 comes first: its first ready song. If the requests left are still
   * being made, a song that ended waits for them (the Next key goes on with the library instead).
   * With nothing asked for, the library plays on in its order.
   */
  async function playNextInRoom(fromEnd = false) {
    const ready = requests.find((item) => item.status === "ready" && item.resultHistoryId !== activeReview?.id);
    if (ready) {
      await singRequest(ready);
      return;
    }
    const coming = requests.find((item) => item.status === "queued" || item.status === "running");
    if (coming && fromEnd) {
      // A request from before Studio opened is not made by itself; it is started now.
      if (coming.status === "queued" && !isRunning && !queueBusyRef.current) {
        queueTriedRef.current.add(coming.id);
        void processRoomQueueItem(coming);
      }
      setAwaitingRequest(true);
      return;
    }
    const nextPackage = nextLibrarySong();
    if (nextPackage) {
      enterKaraokeFromHistoryAndPlay(nextPackage.id);
    }
  }

  function playPreviousInRoom() {
    if (!activeReview) {
      return;
    }
    const currentIndex = orderedKaraokePackages.findIndex((entry) => entry.id === activeReview.id);
    const previousPackage =
      currentIndex > 0
        ? orderedKaraokePackages[currentIndex - 1]
        : currentIndex === 0
          ? orderedKaraokePackages.at(-1)
          : null;
    if (previousPackage && previousPackage.id !== activeReview.id) {
      enterKaraokeFromHistoryAndPlay(previousPackage.id);
    }
  }

  function toggleFormat(format: OutputFormat) {
    const nextFormats = options.formats.includes(format)
      ? options.formats.filter((item) => item !== format)
      : [...options.formats, format];
    updateOptions({ formats: nextFormats });
  }

  function seekToCue(cue: Cue) {
    playbackController.seek(cue.start, true);
  }

  function splitActiveReview() {
    if (!activeReview || isRunning) {
      return;
    }
    const splitSource = splitSourceForReview(activeReview);
    void runJob({
      input: splitSource.input,
      workflowMode: "karaoke",
      separate: splitSource.separate,
      localFallback: true,
      saveAudio: true,
      outputDir: activeReview.outputDir,
      formats: ensureKaraokeFormats()
    });
  }

  useEffect(() => {
    if (appScene !== "karaoke-room" || playbackController.endedCount === 0) {
      return;
    }
    if (handledEndedCountRef.current === playbackController.endedCount) {
      return;
    }
    handledEndedCountRef.current = playbackController.endedCount;
    void playNextInRoom(true);
  }, [appScene, playbackController.endedCount]);

  useEffect(() => {
    if (appScene !== "karaoke-room" || !activeReview || autoplayPackageIdRef.current !== activeReview.id) {
      return;
    }
    // A new song starts stopped (nothing carries over from the last one); it is played once its file
    // has an address, or the press would land on an empty element and be lost.
    if (!playbackController.mediaUrl) {
      return;
    }
    const timer = window.setTimeout(() => {
      playbackController.play();
      autoplayPackageIdRef.current = null;
    }, 320);
    return () => window.clearTimeout(timer);
  }, [activeReview?.id, appScene, playbackController.mediaUrl]);

  if (appScene === "lyrics-review" && activeReview) {
    return (
      <>
        <IntroSplash open={showIntroSplash} onDone={() => setShowIntroSplash(false)} />
      <div className="appSceneFrame appSceneFrame--withChrome" data-theme={effectiveTheme} data-accent={accentColor}>
        {studioChromeHeader}
        <div className="studioScrollRegion">
        <LyricsReviewScene
          activeReview={activeReview}
          cues={cues}
          scriptStatus={scriptStatus}
          scriptText={scriptText}
          selectedSubtitlePath={selectedSubtitlePath}
          subtitleAssets={subtitleAssets}
          reviewTitle={reviewDisplayTitle(activeReview)}
          onBack={() => {
            setWorkspaceMode("home");
            setAppScene("workspace");
          }}
          onCueSeek={(cue) => playbackController.seek(cue.start, true)}
          onEnterKaraoke={saveAndEnterKaraoke}
          onOpenFolder={() => activeReview.outputDir && audioWorkflow.openPath(activeReview.outputDir)}
          onOpenOriginal={
            activeReview.sourceUrl ? () => audioWorkflow.openExternalUrl(activeReview.sourceUrl!) : undefined
          }
          onCreateBacking={trackAssets.backing ? undefined : splitActiveReview}
          creatingBacking={isRunning}
          onScriptChange={setScriptText}
          onSave={saveScript}
        />
        </div>
        {studioOverlays}
        {floatingNav}
        <NotificationToaster />
      </div>
      </>
    );
  }

  const upNext = appScene === "karaoke-room" ? nextInRoom() : null;

  if (appScene === "karaoke-room" && activeReview) {
    return (
      <>
        <IntroSplash open={showIntroSplash} onDone={() => setShowIntroSplash(false)} />
      <div className="appSceneFrame appSceneFrame--withChrome" data-theme="dark" data-accent={accentColor}>
        {studioChromeHeader}
        <div className="studioScrollRegion">
        <KaraokeRoomScene
          activeCue={activeCue}
          activeCueIndex={activeCueIndex}
          activeReview={activeReview}
          cues={cues}
          playbackBundle={activeReview.playbackBundle}
          playbackController={playbackController}
          requests={requests}
          makingProgress={makingProgress}
          upNext={upNext}
          awaitingTitle={
            awaitingRequest
              ? requests.find((item) => item.status === "running" || item.status === "queued")?.title ?? null
              : null
          }
          songOptions={
            orderedKaraokePackages.some((entry) => entry.id === activeReview.id)
              ? orderedKaraokePackages.map((entry) => ({ id: entry.id, title: reviewDisplayTitle(entry) }))
              : [
                  { id: activeReview.id, title: reviewDisplayTitle(activeReview) },
                  ...orderedKaraokePackages.map((entry) => ({ id: entry.id, title: reviewDisplayTitle(entry) }))
                ]
          }
          trackAssets={trackAssets}
          trackRole={trackRole}
          lyricEffect={lyricEffect}
          lyricFont={lyricFont}
          microphoneMonitor={microphoneMonitor}
          reviewTitle={reviewDisplayTitle(activeReview)}
          selectedMediaName={
            playbackAssets.find((asset) => asset.path === selectedMediaPath)?.name ??
            t("room:noLocalTrack")
          }
          selectedSubtitleName={
            selectedSubtitlePath ? fileNameFromPath(selectedSubtitlePath) : t("package:badges.noLyrics")
          }
          selectedSubtitlePath={selectedSubtitlePath}
          scriptStatus={scriptStatus}
          scriptText={scriptText}
          onBackHome={() => {
            setWorkspaceMode("home");
            setAppScene("workspace");
          }}
          onBackToLyrics={() => setAppScene("lyrics-review")}
          onLyricEffectChange={setLyricEffect}
          onLyricFontChange={setLyricFont}
          onOpenOriginalVideo={() => activeReview.sourceUrl && audioWorkflow.openExternalUrl(activeReview.sourceUrl)}
          onSingRequest={singRequest}
          onMoveRequest={moveRequest}
          onRetryRequest={retryRequest}
          onRemoveRequest={removeRequest}
          onRequestSong={requestLibrarySong}
          onSingSong={enterKaraokeFromHistoryAndPlay}
          onSkipWaiting={() => {
            setAwaitingRequest(false);
            const next = nextLibrarySong();
            if (next) {
              enterKaraokeFromHistoryAndPlay(next.id);
            }
          }}
          onPlayNext={() => {
            void playNextInRoom();
          }}
          onPlayPrevious={playPreviousInRoom}
          onScriptChange={setScriptText}
          onSaveLyrics={() => {
            void saveScript();
          }}
          onSaveRecording={(request: SaveRecordingTakeRequest): Promise<RecordingSaveResult> => {
            if (!audioWorkflow.saveRecordingTake) {
              return Promise.reject(new Error("Recording persistence is available in the installed desktop app."));
            }
            return audioWorkflow.saveRecordingTake(request);
          }}
          onUpdateRecordingMix={(request: UpdateRecordingMixRequest) => {
            if (!audioWorkflow.updateRecordingMix) {
              return Promise.reject(new Error("Recording remixing is available in the installed desktop app."));
            }
            return audioWorkflow.updateRecordingMix(request);
          }}
          onRenameRecording={(request: RenameRecordingRequest) => {
            if (!audioWorkflow.renameRecording) {
              return Promise.reject(new Error("Recording renaming is available in the installed desktop app."));
            }
            return audioWorkflow.renameRecording(request);
          }}
          onDeleteRecording={(recordingPackageId) => {
            if (!audioWorkflow.deleteRecording) {
              return Promise.reject(new Error("Recording deletion is available in the installed desktop app."));
            }
            return audioWorkflow.deleteRecording(recordingPackageId);
          }}
          onListRecordings={(sourceSongPackageId) =>
            audioWorkflow.listRecordings?.(sourceSongPackageId) ?? Promise.resolve([])
          }
          onGetRecordingMediaUrl={(targetPath) => {
            if (!audioWorkflow.getRecordingMediaUrl) {
              return Promise.reject(new Error("Recording preview is available in the installed desktop app."));
            }
            return audioWorkflow.getRecordingMediaUrl(targetPath);
          }}
          onOpenRecordingPath={(targetPath) => audioWorkflow.openPath(targetPath)}
          onOpenRecordingRoot={() => audioWorkflow.openRecordingRoot?.()}
          onSplitVocals={splitActiveReview}
          onTrackRoleChange={setTrackRole}
          isRunning={isRunning}
        />
        </div>
        {studioOverlays}
        {floatingNav}
        <NotificationToaster />
      </div>
      </>
    );
  }

  /** The library as Home draws it, whichever look is chosen. */
  const libraryRecords: RecordStackItem[] = karaokeGroups.map(({ entry, duplicateIds }) => ({
    id: entry.id,
    title: reviewDisplayTitle(entry),
    coverUrl: coverImageUrl(entry),
    canEnter: Boolean(entry.playbackBundle.controllable),
    note: recordNote(entry, t),
    // Opening a record plays it: a song no longer inherits "playing" from the one before.
    onEnter: () => enterKaraokeFromHistoryAndPlay(entry.id),
    onReview: () => selectHistoryEntry(entry.id),
    onDelete: () => removeHistoryEntries(duplicateIds)
  }));

  // What is typed in the box finds the songs already made first; Enter goes on to the video sites.
  const libraryQuery = captureInputKind === "search" ? options.input.trim() : "";
  const libraryHits = libraryQuery ? libraryMatches(libraryRecords, libraryQuery) : libraryRecords;

  return (
    <>
      <IntroSplash open={showIntroSplash} onDone={() => setShowIntroSplash(false)} />
    <motion.main
      className="appShell w-full"
      data-has-workspace={showWorkspace}
      data-has-library={hasLibrary}
      data-home-look={homeLook}
      data-workspace-mode={workspaceMode}
      data-theme={effectiveTheme}
      data-accent={accentColor}
      initial={{ opacity: showIntroSplash ? 1 : 0, y: showIntroSplash ? 0 : 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: motionDuration.base, ease: motionEase }}
    >
      {studioChromeHeader}

      {/* A file dropped anywhere on the page goes into the box at the top of Home. */}
      <div
        className="studioScrollRegion"
        onDrop={handleDrop}
        onDragOver={(event) => event.preventDefault()}
      >
      <div className="studioHeroBand">
        <div className="studioHeroInner">

        {/* Primary import flow: one decision now, expert controls on demand. */}
        {workspaceMode === "home" ? (
        <section className="importFlow" aria-label={t("capture:inputLabel")}>
          {/* The introduction is for an empty library; with songs, Home opens on the box and the songs. */}
          {hasLibrary ? null : (
            <header className="importFlowHeader">
              <Eyebrow>{t("capture:flow.kicker")}</Eyebrow>
              <h1>{t("capture:flow.title")}</h1>
              <p>{t("capture:flow.subtitle")}</p>
            </header>
          )}

          <div className="importComposer" data-busy={captureBusy ? "true" : "false"}>
            <div className="importComposerField" data-adjust={hasLibrary}>
              <span className="importComposerIcon" aria-hidden="true">
                <Icon name={captureInputKind === "search" ? "search" : "spark"} />
              </span>
              <input
                id="input"
                ref={captureInputRef}
                value={options.input}
                onChange={(event) => {
                  // An emptied box leaves the search, like the key in the results' head.
                  if (!event.target.value.trim() && searchOnScreen) {
                    clearSearch();
                    return;
                  }
                  updateOptions({ input: event.target.value });
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && searchOnScreen) {
                    event.preventDefault();
                    clearSearch();
                    return;
                  }
                  if (event.key !== "Enter" || !options.input.trim()) {
                    return;
                  }
                  event.preventDefault();
                  submitCaptureInput();
                }}
                placeholder={t("capture:inputPlaceholder")}
                className="importComposerInput"
                aria-label={t("capture:inputLabel")}
              />
              <button
                type="button"
                className="importComposerFile"
                onClick={chooseInput}
                aria-label={t("capture:selectFile")}
                title={t("capture:selectFile")}
              >
                <Icon name="folder" />
              </button>
              {hasLibrary ? (
                <button
                  type="button"
                  className="importComposerFile"
                  onClick={() => setCaptureOptionsOpen((open) => !open)}
                  aria-expanded={captureOptionsOpen}
                  aria-label={t("capture:flow.adjust")}
                  title={`${t("capture:flow.adjust")}: ${capturePlanSummary}`}
                >
                  <Icon name="sliders" />
                </button>
              ) : null}
              {boxShowsRunningJob ? (
                <button type="button" className="importComposerStop" onClick={cancelJob}>
                  <Icon name="stop" />
                  {t("common:actions.stop")}
                </button>
              ) : (
                <button
                  type="button"
                  className="importComposerSubmit"
                  onClick={submitCaptureInput}
                  disabled={!options.input.trim() || youtubeSearching}
                >
                  <Icon name={captureActionIcon} />
                  {captureActionLabel}
                </button>
              )}
            </div>

            {hasLibrary ? null : (
            <div className="importPlan">
              <div className="importPlanSummary">
                <span className="importPlanStatus" aria-hidden="true" />
                <div className="min-w-0">
                  <strong>{t("capture:flow.defaultPlan")}</strong>
                  <p>{capturePlanSummary}</p>
                </div>
              </div>
              <button
                type="button"
                className="importPlanEdit"
                onClick={() => setCaptureOptionsOpen((open) => !open)}
                aria-expanded={captureOptionsOpen}
              >
                <Icon name="sliders" />
                {t("capture:flow.adjust")}
              </button>
            </div>
            )}

            <AnimatePresence initial={false}>
              {captureOptionsOpen ? (
                <motion.div
                  className="importOptions"
                  initial={{ opacity: 0, transform: "translateY(-6px)" }}
                  animate={{ opacity: 1, transform: "translateY(0)" }}
                  exit={{ opacity: 0, transform: "translateY(-4px)" }}
                  transition={{ duration: motionDuration.fast, ease: motionEase }}
                >
                  <div className="importOptionGroup">
                    <span>{t("capture:flow.useFor")}</span>
                    <SegmentedControl
                      value={options.workflowMode}
                      options={[
                        ["karaoke", t("capture:modes.karaoke")],
                        ["subtitle", t("capture:modes.subtitle")]
                      ]}
                      onChange={setWorkflowMode}
                    />
                  </div>
                  <label className="importOptionGroup">
                    <span>{t("common:language.label")}</span>
                    <select
                      value={options.language}
                      onChange={(event) => updateOptions({ language: event.target.value })}
                    >
                      <option value="">{t("capture:languageOptions.auto")}</option>
                      <option value="en">{t("capture:languageOptions.english")}</option>
                      <option value="zh">{t("capture:languageOptions.chinese")}</option>
                      <option value="ja">{t("capture:languageOptions.japanese")}</option>
                      <option value="ko">{t("capture:languageOptions.korean")}</option>
                    </select>
                  </label>
                  {options.workflowMode === "karaoke" ? (
                    <Checkbox
                      label={t("capture:search.splitVocalsDefault")}
                      checked={options.separate}
                      onChange={(checked) => updateOptions({ separate: checked })}
                    />
                  ) : null}
                  {captureInputKind === "search" ? (
                    <Checkbox
                      label={t("capture:search.appendKaraoke")}
                      checked={youtubeAppendKaraoke}
                      onChange={setYoutubeAppendKaraoke}
                    />
                  ) : null}
                  <button
                    type="button"
                    className="importAdvancedLink"
                    onClick={() => {
                      setAdvancedOpen((open) => {
                        const next = !open;
                        if (next) {
                          window.requestAnimationFrame(() =>
                            document.getElementById("captureAdvanced")?.scrollIntoView({ behavior: "smooth", block: "start" })
                          );
                        }
                        return next;
                      });
                    }}
                    aria-expanded={advancedOpen}
                  >
                    {advancedOpen ? t("capture:advanced.hide") : t("capture:flow.advanced")}
                  </button>
                </motion.div>
              ) : null}
            </AnimatePresence>

            {captureInputKind === "search" && options.input.trim() ? (
              <p className="importHint">{t("capture:search.unifiedHint", { sources: searchSourcesLabel })}</p>
            ) : null}
            <UrlPreviewCard state={urlPreviewState} preview={urlPreview} t={t} />
            {cachedPackageForInput ? (
              <div className="importCached">
                <p>{t("capture:cache.hint", { title: reviewDisplayTitle(cachedPackageForInput) })}</p>
                <button type="button" onClick={() => void runJob()} disabled={isRunning}>
                  {t("capture:cache.redownload")}
                </button>
              </div>
            ) : null}
          </div>
        </section>
        ) : (
        <section className="roomLobbyHero" data-workspace-mode="karaoke">
          <p className="roomInstrumentNext">{t("common:room.kicker")}</p>
          <h1 className="m-0 max-w-[720px] text-[clamp(1.4rem,3vw,2.1rem)] font-semibold leading-[1.1] tracking-[-0.025em] text-foreground">
            {t("common:room.title")}
          </h1>
          <p className="m-0 mt-3 max-w-[560px] text-sm font-normal leading-relaxed text-muted-foreground">
            {t("common:room.subtitle")}
          </p>
          {roomSetlistItems.some((item) => item.ready) ? (
            <div className="mt-5 flex flex-wrap gap-2">
              <Button
                variant="primary"
                size="lg"
                onClick={() => enterKaraokeStage()}
                className="gap-2"
              >
                <Icon name="play" />
                {t("common:room.startSinging")}
              </Button>
            </div>
          ) : null}
        </section>
        )}
          </div>
        </div>

      <div className="studioDeck">
        <div className="studioDeckInner grid gap-5">
        {workspaceMode === "home" ? (
          <>
          <section id="captureStatus" aria-label={t("capture:jobStream.headerLabel")} className="grid gap-3 scroll-mt-32">
            <LiveJobStatus job={liveJob} t={t} onStop={isRunning && !boxShowsRunningJob ? () => void cancelJob() : undefined} />
            <StageChain stages={progressStages} isRunning={isRunning} t={t} />
            {requests.length ? (
              <div className="captureQueue">
                <span className="captureQueueHead">{t("room:requests.titleCount", { count: requests.length })}</span>
                <ol>
                  {requests.map((item) => (
                    <li key={item.id} data-state={item.status}>
                      <span title={item.title}>{item.title}</span>
                      <em>{requestStateText(item, makingProgress, t)}</em>
                      {item.status === "ready" ? (
                        <button type="button" className="captureQueueKey" onClick={() => void singRequest(item)}>
                          {t("room:requests.sing")}
                        </button>
                      ) : null}
                      {item.status === "failed" ? (
                        <button type="button" className="captureQueueKey" onClick={() => void retryRequest(item)}>
                          {t("room:requests.retry")}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void removeRequest(item)}
                        aria-label={t("capture:queue.remove", { title: item.title })}
                        title={t("capture:queue.remove", { title: item.title })}
                      >
                        <Icon name="trash" />
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}
          </section>

          {searchOnScreen ? (
          <div id="mediaSearchResults" className="captureResultsChassis scroll-mt-32">
            <div className="captureResultsHead">
              <div>
                <h2 className="m-0 text-sm font-semibold tracking-[-0.01em] text-foreground">
                  {t("capture:search.resultsTitle")}
                </h2>
                <p className="m-0 mt-1 text-xs font-medium text-muted-foreground">
                  {t("capture:search.resultsHint", {
                    sources: searchSourcesLabel,
                    minutes: Math.floor(SHORT_CLIP_MAX_SEC / 60)
                  })}
                </p>
              </div>
              {hasLibrary ? (
                <button type="button" className="captureKey" onClick={clearSearch}>
                  {t("capture:search.backToLibrary")}
                </button>
              ) : null}
            </div>
            {libraryQuery && libraryHits.length ? (
              <div className="captureLibraryHits">
                <span>{t("library:alreadyHave", { count: libraryHits.length })}</span>
                <ul>
                  {libraryHits.slice(0, 8).map((song) => (
                    <li key={song.id}>
                      <button type="button" disabled={!song.canEnter} onClick={song.onEnter} title={song.title}>
                        <Icon name="play" />
                        <span>{song.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {artistBlock ? (
              <div className="captureArtist">
                <div className="captureArtistHead">
                  <span>{t("capture:search.artistSongs", { artist: artistBlock.artist })}</span>
                  {artistBlock.songs.length > ARTIST_SONGS_SHOWN ? (
                    <button type="button" className="captureKey" onClick={() => setArtistSongsOpen((open) => !open)}>
                      {artistSongsOpen
                        ? t("capture:search.artistFewer")
                        : t("capture:search.artistAll", { count: artistBlock.songs.length })}
                    </button>
                  ) : null}
                </div>
                <ul className="captureArtistSongs" aria-label={t("capture:search.artistSongs", { artist: artistBlock.artist })}>
                  {(artistSongsOpen ? artistBlock.songs : artistBlock.songs.slice(0, ARTIST_SONGS_SHOWN)).map((song) => (
                    <li key={song}>
                      <button
                        type="button"
                        className="captureArtistSong"
                        aria-pressed={searchedQuery === `${artistBlock.artist} ${song}`}
                        onClick={() => searchArtistSong(artistBlock.artist, song)}
                      >
                        {song}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {youtubeError || youtubeSearching ? (
              <div className="grid gap-3 px-4 py-3">
                {youtubeError ? (
                  <p className="m-0 text-sm font-medium text-danger">{youtubeError}</p>
                ) : null}
                {youtubeSearching ? (
                  <p className="m-0 text-sm font-medium text-muted-foreground">{t("capture:search.searchingBoth", { sources: searchSourcesLabel })}</p>
                ) : null}
              </div>
            ) : null}
            {youtubeResults.length > 0 ? (
              <ul aria-label={t("capture:search.resultsTitle")} className="captureResultsList">
                {youtubeResults.map((row) => (
                  <li key={`${row.platform ?? "media"}-${row.videoId}`} className="captureResultRow">
                    <div className="captureResultThumb">
                      {searchResultThumbnail(row) ? (
                        <img
                          src={searchResultThumbnail(row)}
                          alt=""
                          loading="lazy"
                          width={160}
                          height={90}
                        />
                      ) : (
                        <span className="grid aspect-video place-items-center text-sm font-bold text-white/85">
                          {row.platform === "bilibili"
                            ? t("capture:search.bilibili")
                            : t("capture:search.youtube")}
                        </span>
                      )}
                    </div>
                    <div className="captureResultBody">
                      <div className="captureResultTitle">{row.title}</div>
                      <div className="captureResultMeta">
                        {(row.platform === "bilibili"
                          ? t("capture:search.bilibili")
                          : t("capture:search.youtube")) +
                          (row.channel ? ` · ${row.channel}` : "") +
                          ` · ${row.durationLabel || "—"}`}
                      </div>
                      <div className="captureResultActions">
                        <button
                          type="button"
                          className="captureKey captureKeyPrimary"
                          disabled={pendingInputs.has(row.url.trim()) || (options.workflowMode !== "karaoke" && isRunning)}
                          onClick={() => applyYoutubeResult(row, true)}
                        >
                          {pendingInputs.get(row.url.trim()) === "making"
                            ? t("capture:queue.making")
                            : pendingInputs.has(row.url.trim())
                              ? t("capture:queue.inQueue")
                              : options.workflowMode === "karaoke"
                                ? t("capture:queue.add")
                                : t("capture:search.addAndProcess")}
                        </button>
                        <button
                          type="button"
                          className="captureKey"
                          onClick={() => applyYoutubeResult(row, false)}
                        >
                          {t("capture:search.useThisLink")}
                        </button>
                        <button
                          type="button"
                          className="captureKey"
                          onClick={() => void audioWorkflow.openExternalUrl(row.url)}
                        >
                          {t("capture:search.openInBrowser")}
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            {youtubeResults.length > 0 && !youtubeSearching ? (
              <div className="captureResultsMore">
                {searchMore === "done" || searchPage >= SEARCH_MAX_PAGE ? (
                  <span>{t("capture:search.noMore")}</span>
                ) : (
                  <button
                    type="button"
                    className="captureKey"
                    disabled={searchMore === "loading"}
                    onClick={() => void loadMoreSearchResults()}
                  >
                    {searchMore === "loading" ? t("capture:search.loadingMore") : t("capture:search.more")}
                  </button>
                )}
              </div>
            ) : null}
          </div>
          ) : null}
          </>
        ) : (
          <section id="captureStatus" aria-label={t("capture:jobStream.headerLabel")} className="grid gap-3 scroll-mt-32">
            <LiveJobStatus job={liveJob} t={t} />
            <StageChain stages={progressStages} isRunning={isRunning} t={t} />
          </section>
        )}

        {/* While a search is on screen it has the page; the library comes back when it is left. */}
        {workspaceMode === "home" && hasLibrary && !searchOnScreen ? (
          <section className="selectionGallery" aria-label={t("library:shelfHeader")}>
            <div className="recordStackHead">
              <Eyebrow className="m-0">
                {libraryQuery ? t("library:found", { query: libraryQuery }) : t("library:shelfHeader")}
              </Eyebrow>
              <span className="tabular-nums">
                {libraryQuery ? t("library:foundCount", { count: libraryHits.length, total: libraryRecords.length }) : libraryRecords.length}
              </span>
            </div>
            {libraryQuery ? (
              <p className="libraryFindHint">
                {libraryHits.length ? t("library:findOnline") : t("library:noneHere")}
              </p>
            ) : null}
            {libraryHits.length === 0 ? null : homeLook === "discs" ? (
              <RecordRow items={libraryHits} />
            ) : (
              <RecordStack items={libraryHits} />
            )}
          </section>
        ) : null}

        {workspaceMode === "karaoke" ? (
          <RoomSetlistPanel
            items={roomSetlistItems}
            selectedId={selectedHistoryId}
            onSelect={(historyId) => {
              setSelectedHistoryId(historyId);
              setActiveJobId(null);
            }}
            onMove={moveSetlistItem}
            onStart={(historyId) => enterKaraokeStage(historyId)}
            onReview={(historyId) => selectHistoryEntry(historyId)}
            onAddSongs={navigateAdd}
          />
        ) : null}

      {showWorkspace ? (
        <section className="packageWorkspace">
          {activeReview && packageDetail ? (
            <section className="packageCurrentCard">
              <div className="packageCurrentMain">
                <Eyebrow>{t("package:current")}</Eyebrow>
                <h2>{activeReviewTitle}</h2>
                <p>{playbackSummary(activeReview.playbackBundle)}</p>
                <PackageBadges
                  playbackBundle={activeReview.playbackBundle}
                  trackAssets={trackAssets}
                />
              </div>
              <div className="packageCurrentActions">
                {activeReview.workflowMode === "karaoke" ? (
                  <>
                    <Button onClick={() => setAppScene("lyrics-review")}>
                      {t("package:openPackage")}
                    </Button>
                    <Button
                      onClick={splitActiveReview}
                      disabled={isRunning || Boolean(trackAssets.backing)}
                    >
                      {t("package:splitVocals")}
                    </Button>
                    <Button
                      variant="primary"
                      onClick={() => setAppScene("karaoke-room")}
                      disabled={
                        !activeReview.playbackBundle.controllable
                      }
                    >
                      {t("package:enterKaraoke")}
                    </Button>
                  </>
                ) : null}
                {activeReview.sourceUrl ? (
                  <Button
                    onClick={() => audioWorkflow.openExternalUrl(activeReview.sourceUrl!)}
                  >
                    {t("package:openOriginal")}
                  </Button>
                ) : null}
                <Button
                  disabled={!activeReview.outputDir}
                  onClick={() =>
                    activeReview.outputDir && audioWorkflow.openPath(activeReview.outputDir)
                  }
                >
                  {t("package:openFolder")}
                </Button>
              </div>
            </section>
          ) : null}

          {activeReview && packageDetail ? (
            <section className="packageReviewShell">
              <div className="packageReviewTabs">
                <SegmentedControl
                  value={reviewTab}
                  options={(["karaoke", "script", "files"] as ReviewTab[]).map((tab) => [
                    tab,
                    t(`package:tabs.${tab}`)
                  ])}
                  onChange={setReviewTab}
                  size="sm"
                />
              </div>

              <div className="packageReviewPanel">
                <AnimatePresence mode="wait">
                  {reviewTab === "karaoke" ? (
                    <motion.div key="karaoke" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: motionDuration.fast, ease: motionEase }}>
                      <KaraokeReview
                        activeCue={activeCue}
                        activeCueIndex={activeCueIndex}
                        cues={cues}
                        playbackBundle={activeReview.playbackBundle}
                        playbackController={playbackController}
                        playableAssets={playbackAssets}
                        selectedMediaPath={selectedMediaPath}
                        selectedSubtitlePath={selectedSubtitlePath}
                        isVideo={isVideoPath(selectedMediaPath)}
                        selectedSubtitleName={
                          selectedSubtitlePath
                            ? fileNameFromPath(selectedSubtitlePath)
                            : t("package:badges.noLyrics")
                        }
                        selectedMediaName={
                          selectedMediaPath
                            ? fileNameFromPath(selectedMediaPath)
                            : t("package:noPlayableMedia")
                        }
                        onSeek={seekToCue}
                      />
                    </motion.div>
                  ) : null}

                  {reviewTab === "script" ? (
                    <motion.div key="script" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: motionDuration.fast, ease: motionEase }}>
                      <ScriptReview
                        selectedSubtitlePath={selectedSubtitlePath}
                        subtitleAssets={subtitleAssets}
                        scriptText={scriptText}
                        scriptStatus={scriptStatus}
                        onScriptChange={setScriptText}
                        onSave={saveScript}
                      />
                    </motion.div>
                  ) : null}

                  {reviewTab === "files" ? (
                    <motion.div key="files" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: motionDuration.fast, ease: motionEase }}>
                      <FilesReview
                        assets={activeReview.assets}
                        onOpen={(path) => audioWorkflow.openPath(path)}
                      />
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
            </section>
          ) : null}

          <AnimatePresence initial={false}>
            {advancedOpen ? (
              <motion.section
                id="captureAdvanced"
                className="-m-1 grid gap-3 overflow-hidden p-1"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: motionDuration.drawer, ease: motionEase }}
              >
                <div className="grid gap-3 md:grid-cols-2">
                  <Field label={t("capture:advanced.fields.subtitleSource")}>
                    <SegmentedControl
                      value={options.subtitleSource}
                      options={[
                        ["auto", t("capture:advanced.options.auto")],
                        ["platform", t("capture:advanced.options.platform")],
                        ["local", t("capture:advanced.options.local")]
                      ]}
                      onChange={(value) =>
                        updateOptions({
                          subtitleSource: value,
                          localFallback: value !== "platform"
                        })
                      }
                    />
                  </Field>

<Field label={t("capture:advanced.fields.platformLanguages")}>
                    <input
                      value={options.subLangs}
                      onChange={(event) => updateOptions({ subLangs: event.target.value })}
                      placeholder={t("capture:advanced.placeholders.subLangs")}
                      className="min-h-10 rounded-md border border-border bg-card px-3 text-sm text-foreground placeholder:text-faint focus-visible:border-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
                    />
                  </Field>

                  <Field label={t("capture:advanced.fields.browserCookies")}>
                    <input
                      value={options.browser}
                      onChange={(event) => updateOptions({ browser: event.target.value })}
                      placeholder={t("capture:advanced.placeholders.browser")}
                      className="min-h-10 rounded-md border border-border bg-card px-3 text-sm text-foreground placeholder:text-faint focus-visible:border-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
                    />
                  </Field>

                  <Field label={t("capture:advanced.fields.cookiesFile")}>
                    <input
                      value={options.cookies}
                      onChange={(event) => updateOptions({ cookies: event.target.value })}
                      placeholder={t("capture:advanced.placeholders.cookies")}
                      className="min-h-10 rounded-md border border-border bg-card px-3 text-sm text-foreground placeholder:text-faint focus-visible:border-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
                    />
                  </Field>
                </div>

                <div className="grid gap-2 md:grid-cols-2">
                  <Checkbox
                    label={t("capture:advanced.fields.vocalSplit")}
                    checked={options.separate}
                    disabled={options.workflowMode !== "karaoke"}
                    onChange={(checked) => updateOptions({ separate: checked })}
                  />
                  <Checkbox label={t("capture:advanced.fields.keepRawVtt")} checked={options.keepPlatformSubs} onChange={(checked) => updateOptions({ keepPlatformSubs: checked })} />
                  <Checkbox
                    label={autoSavesAudio ? t("capture:advanced.fields.playableAudioAuto") : t("capture:advanced.fields.keepExtractedAudio")}
                    checked={options.saveAudio || autoSavesAudio}
                    disabled={autoSavesAudio}
                    onChange={(checked) => updateOptions({ saveAudio: checked })}
                  />
                </div>

                {options.workflowMode === "subtitle" ? (
                  <div className="flex flex-wrap gap-2" aria-label={t("capture:advanced.fields.outputFormats")}>
                    {allFormats.map((format) => (
                      <Button
                        key={format}
                        size="sm"
                        selected={options.formats.includes(format)}
                        onClick={() => toggleFormat(format)}
                      >
                        {format.toUpperCase()}
                      </Button>
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2" aria-label={t("capture:advanced.fields.outputFormats")}>
                    <Button size="sm" selected disabled>
                      LRC
                    </Button>
                  </div>
                )}

                <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
                  <Field label={t("capture:advanced.fields.outputFolder")}>
                    <input
                      id="output"
                      value={options.outputDir}
                      onChange={(event) => updateOptions({ outputDir: event.target.value })}
                      placeholder={t("capture:advanced.placeholders.outputDir")}
                      className="min-h-10 rounded-md border border-border bg-card px-3 text-sm text-foreground placeholder:text-faint focus-visible:border-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
                    />
                  </Field>
                  <Button onClick={chooseOutputDir}>
                    {t("capture:advanced.fields.choose")}
                  </Button>
                </div>

                <section className="grid gap-2 rounded-lg border border-border bg-card p-3 shadow-sm">
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="m-0 text-sm font-semibold text-foreground">{t("capture:advanced.command")}</h2>
                  </div>
                  <pre className="m-0 max-h-48 overflow-auto rounded-md border border-border bg-background p-3 font-mono text-xs leading-relaxed text-muted-foreground">
                    {preview?.display ?? t("capture:advanced.commandPlaceholder")}
                  </pre>
                </section>

                <section className="grid gap-2 rounded-lg border border-border bg-card p-3 shadow-sm">
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="m-0 text-sm font-semibold text-foreground">{t("capture:advanced.logs")}</h2>
                  </div>
                  <pre className="m-0 max-h-56 overflow-auto rounded-md border border-border bg-background p-3 font-mono text-xs leading-relaxed text-muted-foreground">
                    {logs || t("capture:advanced.logsPlaceholder")}
                  </pre>
                </section>
              </motion.section>
            ) : null}
          </AnimatePresence>
        </section>
      ) : null}
        </div>
      </div>
      </div>

      {studioOverlays}

      {floatingNav}
      <NotificationToaster />
    </motion.main>
    </>
  );
}

function usePlaybackController(mediaPath: string, previewPath: string | null, songKey: string | null): PlaybackController {
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const previewRef = useRef<HTMLVideoElement | null>(null);
  const previewSyncTimerRef = useRef<number | null>(null);
  const previewShouldPlayRef = useRef(false);
  const playIntentRef = useRef(false);
  const isPlayingRef = useRef(false);
  const lastSeekAtRef = useRef(0);
  const pendingSeekRef = useRef<{ time: number; shouldPlay: boolean } | null>(null);
  const previewSeekTokenRef = useRef(0);
  const timelineTimeRef = useRef(0);
  const [mediaUrl, setMediaUrl] = useState("");
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewState, setPreviewState] = useState<PlaybackController["previewState"]>("none");
  const [mediaStatus, setMediaStatus] = useState("");
  const [previewStatus, setPreviewStatus] = useState("");
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [endedCount, setEndedCount] = useState(0);
  const [volume, setVolumeState] = useState(1);
  const [muted, setMuted] = useState(false);
  const volumeBeforeMuteRef = useRef(1);
  const volumeRef = useRef(1);
  const mutedRef = useRef(false);

  // The place in the song and whether it plays carry over only when the same song changes track
  // (original, backing, vocal). Another song starts at 0 and waits to be played: carrying them over
  // started the next song where the last one stopped, often past its end.
  const songKeyRef = useRef(songKey);

  useEffect(() => {
    let ignore = false;
    const sameSong = songKeyRef.current === songKey;
    songKeyRef.current = songKey;
    if (!sameSong) {
      timelineTimeRef.current = 0;
      playIntentRef.current = false;
      isPlayingRef.current = false;
      setIsPlaying(false);
      setCurrentTime(0);
    }
    const carryTime = timelineTimeRef.current;
    const carryPlayIntent = playIntentRef.current;
    setMediaUrl("");
    setMediaStatus("");
    setDuration(0);
    pendingSeekRef.current = mediaPath ? { time: carryTime, shouldPlay: carryPlayIntent } : null;
    if (!mediaPath) {
      timelineTimeRef.current = 0;
      setCurrentTime(0);
      playIntentRef.current = false;
      isPlayingRef.current = false;
      setIsPlaying(false);
    }

    if (!mediaPath) {
      return;
    }

    audioWorkflow
      .getMediaUrl(mediaPath)
      .then((url) => {
        if (!ignore) {
          setMediaUrl(url);
          setCurrentTime(carryTime);
        }
      })
      .catch((error: Error) => {
        if (!ignore) {
          setMediaStatus(error.message);
        }
      });

    return () => {
      ignore = true;
    };
  }, [mediaPath, songKey]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    volumeRef.current = volume;
    mutedRef.current = muted;
    const media = mediaRef.current;
    if (media) {
      media.volume = muted ? 0 : volume;
    }
  }, [mediaUrl, muted, volume]);

  useEffect(() => {
    return () => {
      clearPendingPreviewSync();
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    setPreviewUrl("");
    setPreviewStatus("");
    setPreviewState(previewPath ? "loading" : "none");

    if (!previewPath) {
      return;
    }

    // Remote stream URLs (online MV resolved via yt-dlp -g) are playable
    // directly; only local filesystem paths need the media-token IPC.
    if (/^https?:\/\//i.test(previewPath)) {
      setPreviewUrl(previewPath);
      return;
    }

    audioWorkflow
      .getMediaUrl(previewPath)
      .then((url) => {
        if (!ignore) {
          setPreviewUrl(url);
        }
      })
      .catch((error: Error) => {
        if (!ignore) {
          setPreviewStatus(error.message);
        }
      });

    return () => {
      ignore = true;
    };
  }, [previewPath]);

  function clearPendingPreviewSync() {
    if (previewSyncTimerRef.current !== null) {
      window.clearTimeout(previewSyncTimerRef.current);
      previewSyncTimerRef.current = null;
    }
    previewShouldPlayRef.current = false;
  }

  function syncPreviewTo(time: number, shouldPlay = false) {
    const preview = previewRef.current;
    if (!preview || !Number.isFinite(time)) {
      return;
    }
    try {
      if (preview.readyState === 0) {
        preview.addEventListener("loadedmetadata", () => syncPreviewTo(time, shouldPlay), { once: true });
        return;
      }
      const resumePreview = () => {
        if (!shouldPlay || !playIntentRef.current) {
          return;
        }
        preview.muted = true;
        void preview.play().catch(() => undefined);
      };
      if (Math.abs(preview.currentTime - time) > 0.12) {
        const seekToken = previewSeekTokenRef.current + 1;
        previewSeekTokenRef.current = seekToken;
        let resumed = false;
        const resumeOnce = () => {
          if (resumed || previewSeekTokenRef.current !== seekToken) {
            return;
          }
          resumed = true;
          resumePreview();
        };
        preview.addEventListener("seeked", resumeOnce, { once: true });
        preview.currentTime = time;
        window.setTimeout(resumeOnce, 260);
      } else {
        resumePreview();
      }
    } catch {
      // Media elements can reject early seeks before metadata is ready.
    }
  }

  function schedulePreviewSync(time: number, shouldPlay = false, delay = 80) {
    if (!Number.isFinite(time)) {
      return;
    }
    previewShouldPlayRef.current = previewShouldPlayRef.current || shouldPlay;
    if (previewSyncTimerRef.current !== null) {
      window.clearTimeout(previewSyncTimerRef.current);
    }
    previewSyncTimerRef.current = window.setTimeout(() => {
      previewSyncTimerRef.current = null;
      const playAfterSync = previewShouldPlayRef.current;
      previewShouldPlayRef.current = false;
      syncPreviewTo(time, playAfterSync);
    }, delay);
  }

  function keepPreviewNear(time: number) {
    const preview = previewRef.current;
    if (!preview || !Number.isFinite(time)) {
      return;
    }
    if (preview.seeking) {
      return;
    }
    if (playIntentRef.current && preview.paused) {
      preview.muted = true;
      void preview.play().catch(() => undefined);
    }
    if (Math.abs(preview.currentTime - time) > 1.75) {
      schedulePreviewSync(time, playIntentRef.current, 120);
    }
  }

  function playPreviewFrom(time: number) {
    schedulePreviewSync(time, true, 0);
  }

  function pausePreview() {
    clearPendingPreviewSync();
    previewSeekTokenRef.current += 1;
    previewRef.current?.pause();
  }

  function play() {
    const media = mediaRef.current;
    if (!media) {
      return;
    }
    playIntentRef.current = true;
    isPlayingRef.current = true;
    setIsPlaying(true);
    void media.play().catch(() => {
      playIntentRef.current = false;
      isPlayingRef.current = false;
      setIsPlaying(false);
    });
    playPreviewFrom(media.currentTime);
  }

  function pause() {
    playIntentRef.current = false;
    isPlayingRef.current = false;
    pendingSeekRef.current = null;
    mediaRef.current?.pause();
    pausePreview();
    setIsPlaying(false);
  }

  function applyMediaSeek(media: HTMLMediaElement, time: number, shouldPlay: boolean): boolean {
    const safeTime = Math.max(0, Number.isFinite(time) ? time : 0);
    try {
      if (media.readyState === 0) {
        pendingSeekRef.current = { time: safeTime, shouldPlay };
        media.load();
        return false;
      }
      if (Math.abs(media.currentTime - safeTime) > 0.05) {
        if ("fastSeek" in media && typeof media.fastSeek === "function") {
          media.fastSeek(safeTime);
        } else {
          media.currentTime = safeTime;
        }
      }
      if (shouldPlay && media.paused) {
        void media.play().catch(() => undefined);
      }
      return true;
    } catch {
      pendingSeekRef.current = { time: safeTime, shouldPlay };
      return false;
    }
  }

  function flushPendingSeek(media: HTMLMediaElement) {
    const pending = pendingSeekRef.current;
    if (!pending) {
      return;
    }
    pendingSeekRef.current = null;
    applyMediaSeek(media, pending.time, pending.shouldPlay);
    schedulePreviewSync(pending.time, pending.shouldPlay, 0);
  }

  function seek(time: number, shouldPlay = false) {
    const safeTime = Math.max(0, Number.isFinite(time) ? time : 0);
    const media = mediaRef.current;
    const shouldResume = shouldPlay || playIntentRef.current || Boolean(media && !media.paused);
    lastSeekAtRef.current = Date.now();
    if (shouldResume) {
      playIntentRef.current = true;
      isPlayingRef.current = true;
      setIsPlaying(true);
    }
    if (media) {
      applyMediaSeek(media, safeTime, shouldResume);
    } else {
      pendingSeekRef.current = { time: safeTime, shouldPlay: shouldResume };
    }
    timelineTimeRef.current = safeTime;
    schedulePreviewSync(safeTime, shouldResume, 160);
    setCurrentTime(safeTime);
  }

  function restart() {
    seek(0, false);
  }

  function setKnownDuration(nextDuration: number) {
    if (Number.isFinite(nextDuration) && nextDuration > 0) {
      setDuration((current) => Math.max(current, nextDuration));
    }
  }

  function onLoadedMetadata(event: SyntheticEvent<HTMLMediaElement>) {
    event.currentTarget.volume = mutedRef.current ? 0 : volumeRef.current;
    setKnownDuration(event.currentTarget.duration);
    flushPendingSeek(event.currentTarget);
  }

  function onDurationChange(event: SyntheticEvent<HTMLMediaElement>) {
    setKnownDuration(event.currentTarget.duration);
  }

  function onCanPlay(event: SyntheticEvent<HTMLMediaElement>) {
    event.currentTarget.volume = mutedRef.current ? 0 : volumeRef.current;
    setKnownDuration(event.currentTarget.duration);
    flushPendingSeek(event.currentTarget);
  }

  function onTimeUpdate(event: SyntheticEvent<HTMLMediaElement>) {
    const time = event.currentTarget.currentTime;
    timelineTimeRef.current = time;
    setCurrentTime(time);
    if (!event.currentTarget.seeking) {
      keepPreviewNear(time);
    }
  }

  function onPlay(event: SyntheticEvent<HTMLMediaElement>) {
    playIntentRef.current = true;
    isPlayingRef.current = true;
    setIsPlaying(true);
    playPreviewFrom(event.currentTarget.currentTime);
  }

  function onPause(event: SyntheticEvent<HTMLMediaElement>) {
    const seekIsFresh = Date.now() - lastSeekAtRef.current < 700;
    if ((event.currentTarget.seeking || seekIsFresh) && playIntentRef.current && !event.currentTarget.ended) {
      window.setTimeout(() => {
        const media = mediaRef.current;
        if (!media || !playIntentRef.current || !media.paused) {
          return;
        }
        void media.play().catch(() => undefined);
        playPreviewFrom(media.currentTime);
      }, 80);
      return;
    }
    playIntentRef.current = false;
    isPlayingRef.current = false;
    setIsPlaying(false);
    pausePreview();
  }

  function onEnded() {
    playIntentRef.current = false;
    isPlayingRef.current = false;
    setIsPlaying(false);
    pausePreview();
    setEndedCount((count) => count + 1);
  }

  function onSeeking(event: SyntheticEvent<HTMLMediaElement>) {
    lastSeekAtRef.current = Date.now();
    timelineTimeRef.current = event.currentTarget.currentTime;
    schedulePreviewSync(event.currentTarget.currentTime, playIntentRef.current, 160);
  }

  function onSeeked(event: SyntheticEvent<HTMLMediaElement>) {
    timelineTimeRef.current = event.currentTarget.currentTime;
    const shouldResume = playIntentRef.current || !event.currentTarget.paused;
    schedulePreviewSync(event.currentTarget.currentTime, shouldResume, 0);
    if (shouldResume && event.currentTarget.paused) {
      void event.currentTarget.play().catch(() => undefined);
    }
  }

  function setVolume(next: number) {
    const clamped = Math.max(0, Math.min(1, next));
    setVolumeState(clamped);
    if (clamped > 0) {
      setMuted(false);
      volumeBeforeMuteRef.current = clamped;
    }
  }

  function toggleMute() {
    if (muted || volume <= 0) {
      const restored = volumeBeforeMuteRef.current > 0 ? volumeBeforeMuteRef.current : 1;
      setMuted(false);
      setVolumeState(restored);
      return;
    }
    volumeBeforeMuteRef.current = volume;
    setMuted(true);
  }

  return {
    mediaRef,
    previewRef,
    mediaUrl,
    previewUrl,
    previewState,
    mediaStatus,
    previewStatus,
    currentTime,
    duration,
    isPlaying,
    endedCount,
    canControl: Boolean(mediaUrl),
    volume,
    muted,
    setVolume,
    toggleMute,
    play,
    pause,
    restart,
    seek,
    onLoadedMetadata,
    onDurationChange,
    onCanPlay,
    onTimeUpdate,
    onPlay,
    onPause,
    onEnded,
    onSeeking,
    onSeeked,
    onPreviewReady: () => setPreviewState((state) => (state === "loading" ? "ready" : state)),
    onPreviewError: () => setPreviewState("failed")
  };
}


function useMicrophoneMonitor(): MicrophoneMonitorController {
  type LowLatencyTrackConstraints = MediaTrackConstraints & {
    latency?: ConstrainDouble;
  };
  type LowLatencyTrackSettings = MediaTrackSettings & {
    latency?: number;
  };
  type LowLatencySupportedConstraints = MediaTrackSupportedConstraints & {
    latency?: boolean;
  };

  const audioContextRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  // The reverb: the voice, without its lowest notes, through the room's impulse response.
  const reverbNodesRef = useRef<{ send: BiquadFilterNode; convolver: ConvolverNode; wet: GainNode } | null>(null);
  const meterTimerRef = useRef<number | null>(null);
  const selectedDeviceIdRef = useRef("");
  const monitorGainRef = useRef(0.35);
  const reverbRef = useRef(DEFAULT_REVERB);
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [isMonitoring, setIsMonitoring] = useState(false);
  const [monitorGain, setMonitorGainState] = useState(0.35);
  const [reverb, setReverbState] = useState(DEFAULT_REVERB);
  const [noiseReduction, setNoiseReduction] = useState(false);
  const [status, setStatus] = useState("Monitor off");
  const [estimatedLatencyMs, setEstimatedLatencyMs] = useState<number | null>(null);
  const [sampleRate, setSampleRate] = useState<number | null>(null);
  const [inputLevel, setInputLevel] = useState(0);
  const [isClipping, setIsClipping] = useState(false);

  const closeCurrentMonitor = useCallback(() => {
    if (meterTimerRef.current !== null) {
      window.clearInterval(meterTimerRef.current);
      meterTimerRef.current = null;
    }
    try {
      sourceRef.current?.disconnect();
      analyserRef.current?.disconnect();
      gainNodeRef.current?.disconnect();
      reverbNodesRef.current?.send.disconnect();
      reverbNodesRef.current?.convolver.disconnect();
      reverbNodesRef.current?.wet.disconnect();
    } catch {
      // Already disconnected.
    }

    streamRef.current?.getTracks().forEach((track) => track.stop());
    if (audioContextRef.current && audioContextRef.current.state !== "closed") {
      void audioContextRef.current.close();
    }

    sourceRef.current = null;
    analyserRef.current = null;
    gainNodeRef.current = null;
    reverbNodesRef.current = null;
    streamRef.current = null;
    audioContextRef.current = null;
    setEstimatedLatencyMs(null);
    setSampleRate(null);
    setInputLevel(0);
    setIsClipping(false);
  }, []);

  const refreshDevices = useCallback(() => {
    void (async () => {
      if (!navigator.mediaDevices?.enumerateDevices) {
        setDevices([]);
        setStatus("Microphone API unavailable");
        return;
      }

      try {
        const mediaDevices = await navigator.mediaDevices.enumerateDevices();
        const inputDevices = mediaDevices
          .filter((device) => device.kind === "audioinput")
          .map((device, index) => ({
            deviceId: device.deviceId,
            label: device.label || (index === 0 ? "System default input" : `Microphone ${index + 1}`)
          }));

        setDevices(inputDevices);
        if (selectedDeviceIdRef.current && !inputDevices.some((device) => device.deviceId === selectedDeviceIdRef.current)) {
          setSelectedDeviceId(inputDevices[0]?.deviceId ?? "");
        }
        if (inputDevices.length === 0) {
          setStatus("No input devices found");
        }
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Failed to list input devices");
      }
    })();
  }, []);

  const startMonitor = useCallback(async () => {
    closeCurrentMonitor();

    if (!navigator.mediaDevices?.getUserMedia) {
      setIsMonitoring(false);
      setStatus("Microphone API unavailable");
      return;
    }

    const AudioContextConstructor =
      window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextConstructor) {
      setIsMonitoring(false);
      setStatus("Audio monitor unavailable");
      return;
    }

    try {
      let audioContext: AudioContext;
      try {
        audioContext = new AudioContextConstructor({
          latencyHint: 0.003,
          sampleRate: 48_000
        });
      } catch {
        audioContext = new AudioContextConstructor({ latencyHint: "interactive" });
      }

      const supportedConstraints =
        navigator.mediaDevices.getSupportedConstraints() as LowLatencySupportedConstraints;
      const audioConstraints: LowLatencyTrackConstraints = {
        echoCancellation: noiseReduction,
        noiseSuppression: noiseReduction,
        autoGainControl: noiseReduction,
        channelCount: { ideal: 1 },
        sampleRate: { ideal: audioContext.sampleRate },
        sampleSize: { ideal: 16 }
      };
      if (supportedConstraints.latency) {
        audioConstraints.latency = { ideal: 0 };
      }
      if (selectedDeviceIdRef.current) {
        audioConstraints.deviceId = { exact: selectedDeviceIdRef.current };
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      } catch (error) {
        await audioContext.close();
        throw error;
      }
      streamRef.current = stream;
      audioContextRef.current = audioContext;
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.7;
      const gainNode = audioContext.createGain();
      gainNode.gain.value = monitorGainRef.current;
      source.connect(analyser);
      analyser.connect(gainNode);
      gainNode.connect(audioContext.destination);
      // Beside the dry voice, the reverb. Its lowest notes are left out, or the room booms.
      const send = audioContext.createBiquadFilter();
      send.type = "highpass";
      send.frequency.value = REVERB_LOW_CUT_HZ;
      const convolver = audioContext.createConvolver();
      const [left, right] = reverbImpulse(audioContext.sampleRate);
      const impulse = audioContext.createBuffer(2, left.length, audioContext.sampleRate);
      impulse.getChannelData(0).set(left);
      impulse.getChannelData(1).set(right);
      convolver.buffer = impulse;
      const wet = audioContext.createGain();
      wet.gain.value = reverbRef.current * REVERB_WET;
      analyser.connect(send);
      send.connect(convolver);
      convolver.connect(wet);
      wet.connect(audioContext.destination);
      await audioContext.resume();

      sourceRef.current = source;
      analyserRef.current = analyser;
      gainNodeRef.current = gainNode;
      reverbNodesRef.current = { send, convolver, wet };
      const meterData = new Uint8Array(analyser.fftSize);
      meterTimerRef.current = window.setInterval(() => {
        analyser.getByteTimeDomainData(meterData);
        let peak = 0;
        let squareSum = 0;
        for (const sample of meterData) {
          const centered = Math.abs((sample - 128) / 128);
          peak = Math.max(peak, centered);
          squareSum += centered * centered;
        }
        const rms = Math.sqrt(squareSum / meterData.length);
        setInputLevel(Math.min(1, Math.max(peak * 0.75, rms * 2.4)));
        setIsClipping(peak >= 0.98);
      }, 80);
      const trackSettings = stream.getAudioTracks()[0]?.getSettings() as
        | LowLatencyTrackSettings
        | undefined;
      const reportedLatencySeconds = [
        trackSettings?.latency,
        audioContext.baseLatency,
        audioContext.outputLatency
      ].reduce<number>((total, value) => {
        return total + (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
      }, 0);
      setEstimatedLatencyMs(
        reportedLatencySeconds > 0 ? reportedLatencySeconds * 1_000 : null
      );
      setSampleRate(trackSettings?.sampleRate ?? audioContext.sampleRate);
      setStatus("Low-latency microphone monitoring is active.");
      refreshDevices();
    } catch (error) {
      closeCurrentMonitor();
      setIsMonitoring(false);
      setStatus(error instanceof Error ? error.message : "Failed to start microphone monitor");
    }
  }, [closeCurrentMonitor, noiseReduction, refreshDevices]);

  const setMonitorGain = useCallback((gain: number) => {
    setMonitorGainState(Math.max(0, Math.min(1.5, gain)));
  }, []);

  const setReverb = useCallback((amount: number) => {
    setReverbState(Math.max(0, Math.min(1, amount)));
  }, []);

  useEffect(() => {
    reverbRef.current = reverb;
    const nodes = reverbNodesRef.current;
    const context = audioContextRef.current;
    if (nodes && context) {
      nodes.wet.gain.setTargetAtTime(reverb * REVERB_WET, context.currentTime, 0.03);
    }
  }, [reverb]);

  const acquireRecordingStream = useCallback(async (): Promise<MediaStream> => {
    const monitoredTrack = streamRef.current
      ?.getAudioTracks()
      .find((track) => track.readyState === "live");
    if (monitoredTrack) {
      return new MediaStream([monitoredTrack.clone()]);
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone API unavailable");
    }
    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: noiseReduction,
      noiseSuppression: noiseReduction,
      autoGainControl: noiseReduction,
      channelCount: 1,
      sampleRate: 48_000
    };
    if (selectedDeviceIdRef.current) {
      audioConstraints.deviceId = { exact: selectedDeviceIdRef.current };
    }
    return navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
  }, [noiseReduction]);

  useEffect(() => {
    selectedDeviceIdRef.current = selectedDeviceId;
  }, [selectedDeviceId]);

  useEffect(() => {
    monitorGainRef.current = monitorGain;
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = monitorGain;
    }
  }, [monitorGain]);

  useEffect(() => {
    refreshDevices();
    const mediaDevices = navigator.mediaDevices;
    mediaDevices?.addEventListener?.("devicechange", refreshDevices);
    return () => mediaDevices?.removeEventListener?.("devicechange", refreshDevices);
  }, [refreshDevices]);

  useEffect(() => {
    if (isMonitoring) {
      void startMonitor();
      return undefined;
    }

    closeCurrentMonitor();
    setStatus("Monitor off");
    return undefined;
  }, [closeCurrentMonitor, isMonitoring, noiseReduction, selectedDeviceId, startMonitor]);

  useEffect(() => {
    return () => closeCurrentMonitor();
  }, [closeCurrentMonitor]);

  return {
    devices,
    selectedDeviceId,
    isMonitoring,
    monitorGain,
    reverb,
    noiseReduction,
    status,
    estimatedLatencyMs,
    sampleRate,
    inputLevel,
    isClipping,
    setSelectedDeviceId,
    setIsMonitoring,
    setMonitorGain,
    setReverb,
    setNoiseReduction,
    refreshDevices,
    acquireRecordingStream
  };
}

function useMediaUrl(targetPath: string | null): string {
  const [url, setUrl] = useState("");

  useEffect(() => {
    let ignore = false;
    setUrl("");

    if (!targetPath) {
      return;
    }

    audioWorkflow
      .getMediaUrl(targetPath)
      .then((nextUrl) => {
        if (!ignore) {
          setUrl(nextUrl);
        }
      })
      .catch(() => {
        if (!ignore) {
          setUrl("");
        }
      });

    return () => {
      ignore = true;
    };
  }, [targetPath]);

  return url;
}





interface RunJobMode {
  /** Started by the queue, not by a press: the screen stays where it is and the song is not opened when done. */
  background?: boolean;
}

function statusFromResult(result: JobResult): JobStatus {
  if (result.signal === "SIGTERM") {
    return "canceled";
  }
  return result.exitCode === 0 ? "complete" : "failed";
}

function localizeCliError(rawText: string, t: Translator): string | null {
  const text = rawText.toLowerCase();
  if (!text.trim()) {
    return null;
  }
  if (text.includes("missing dependency: yt-dlp") || text.includes("yt-dlp was not found")) {
    return t("common:errors.ytDlp");
  }
  if (text.includes("missing dependency: ffmpeg") || text.includes("ffmpeg")) {
    return t("common:errors.ffmpeg");
  }
  if (text.includes("missing python package: faster-whisper") || text.includes("faster_whisper")) {
    return t("common:errors.whisper");
  }
  if (text.includes("missing python package: whisper-timestamped") || text.includes("whisper_timestamped")) {
    return t("common:errors.whisperTimestamped");
  }
  if (text.includes("missing dependency: audio-separator") || text.includes("audio_separator")) {
    return t("common:errors.separator");
  }
  if (text.includes("no platform subtitles found")) {
    return t("common:errors.noPlatformSubtitles");
  }
  if (text.includes("sign in") || text.includes("cookies") || text.includes("confirm you")) {
    return t("common:errors.cookies");
  }
  if (text.includes("unsupported media file") || text.includes("no supported media files")) {
    return t("common:errors.unsupportedMedia");
  }
  return null;
}

function searchResultThumbnail(row: YoutubeSearchResult): string | undefined {
  if (row.thumbnailUrl) {
    return row.thumbnailUrl;
  }
  return row.platform === "bilibili" ? undefined : `https://i.ytimg.com/vi/${row.videoId}/mqdefault.jpg`;
}

function fileNameFromPath(filePath: string): string {
  return filePath.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) ?? filePath;
}

function bestWordTimingSubtitlePath(selectedSubtitlePath: string, subtitleAssets: GeneratedAsset[]): string {
  const jsonAssets = subtitleAssets.filter((asset) => asset.exists && asset.extension.toLowerCase() === "json");
  if (jsonAssets.length === 0) {
    return "";
  }

  if (selectedSubtitlePath && selectedSubtitlePath.toLowerCase().endsWith(".json")) {
    return selectedSubtitlePath;
  }

  const selectedStem = selectedSubtitlePath ? fileStemKey(selectedSubtitlePath) : "";
  return jsonAssets.find((asset) => selectedStem && fileStemKey(asset.path) === selectedStem)?.path ?? "";
}

function fileStemKey(filePath: string): string {
  return fileNameFromPath(filePath).replace(/\.[^.]+$/, "").toLowerCase();
}

function selectReviewSubtitlePath(activeReview: SavedJobHistory | null, subtitleAssets: GeneratedAsset[]): string {
  if (!activeReview || subtitleAssets.length === 0) {
    return "";
  }

  if (activeReview.primarySubtitle && subtitleAssets.some((asset) => asset.path === activeReview.primarySubtitle && asset.exists)) {
    return activeReview.primarySubtitle;
  }

  return (
    findSubtitleByExtension(subtitleAssets, "lrc") ??
    findSubtitleByExtension(subtitleAssets, "srt") ??
    findSubtitleByExtension(subtitleAssets, "vtt") ??
    findSubtitleByExtension(subtitleAssets, "json") ??
    findSubtitleByExtension(subtitleAssets, "txt") ??
    subtitleAssets.find((asset) => asset.exists)?.path ??
    ""
  );
}

function findSubtitleByExtension(subtitleAssets: GeneratedAsset[], extension: string): string | null {
  return subtitleAssets.find((asset) => asset.exists && asset.extension.toLowerCase() === extension)?.path ?? null;
}

function upsertHistoryEntry(current: SavedJobHistory[], entry: SavedJobHistory): SavedJobHistory[] {
  const entryKey = clientHistoryPackageKey(entry);
  return [
    entry,
    ...current.filter((item) => item.id !== entry.id && (!entryKey || clientHistoryPackageKey(item) !== entryKey))
  ];
}

function ensureKaraokeFormats(): OutputFormat[] {
  return ["lrc"];
}

function playbackSummary(bundle: PlaybackBundle): string {
  if (bundle.localAudioPath && bundle.videoPreviewPath) {
    return "Local audio with synced video preview";
  }
  if (bundle.localAudioPath) {
    return "Local audio playback package";
  }
  if (bundle.localVideoPath) {
    return "Local video playback package";
  }
  return bundle.unavailableReason ?? "Playback package unavailable";
}

function parseSubtitleFile(filePath: string, text: string): Cue[] {
  const extension = filePath.split(".").pop()?.toLowerCase() ?? "";
  if (!text.trim()) {
    return [];
  }
  if (extension === "json") {
    return parseJsonCues(text);
  }
  if (extension === "lrc") {
    return parseLrcCues(text);
  }
  if (extension === "srt" || extension === "vtt" || extension === "txt") {
    return parseBlockCues(text);
  }
  return [];
}

function parseJsonCues(text: string): Cue[] {
  try {
    const payload = JSON.parse(text) as {
      metadata?: { word_timing_source?: string };
      cues?: Array<{
        start?: number;
        end?: number;
        text?: string;
        words?: Array<{
          id?: string;
          text?: string;
          word?: string;
          start?: number;
          end?: number;
          start_time?: number;
          end_time?: number;
          confidence?: number;
          probability?: number;
        }>;
      }>;
    };
    // Words spread evenly by an older pipeline are not measured times.
    const measured = payload.metadata?.word_timing_source !== "estimated";
    return (payload.cues ?? [])
      .map((cue, index) => {
        const words = normalizeTimedWords(cue.words, String(cue.text ?? ""), `json-${index}`);
        return {
          start: Number(cue.start),
          end: Number(cue.end),
          text: String(cue.text ?? "").trim(),
          words,
          measured: measured && words.length > 0
        };
      })
      .filter(isValidCue)
      .map((cue, index) => withTimedWords(cue, `json-${index}`));
  } catch {
    return [];
  }
}

function parseBlockCues(text: string): Cue[] {
  const cues: Cue[] = [];
  const normalized = text.replace(/^WEBVTT.*?(?:\r?\n){2}/s, "");
  const blocks = normalized.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const timeIndex = lines.findIndex((line) => line.includes("-->"));
    if (timeIndex < 0) {
      continue;
    }
    const match = lines[timeIndex].match(/(?<start>\d{1,2}:\d{2}(?::\d{2})?[\.,]\d{1,3})\s+-->\s+(?<end>\d{1,2}:\d{2}(?::\d{2})?[\.,]\d{1,3})/);
    if (!match?.groups) {
      continue;
    }
    const cueText = lines
      .slice(timeIndex + 1)
      .join(" ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    cues.push({
      start: timestampToSeconds(match.groups.start),
      end: timestampToSeconds(match.groups.end),
      text: cueText
    });
  }
  return cues.filter(isValidCue).map((cue, index) => withTimedWords(cue, `block-${index}`));
}

function normalizeTimedWords(rawWords: unknown, cueText: string, cueKey: string): TimedWord[] {
  if (!Array.isArray(rawWords)) {
    return [];
  }

  return rawWords
    .map<TimedWord | null>((word, index) => {
      if (!word || typeof word !== "object") {
        return null;
      }

      const rawWord = word as {
        id?: unknown;
        text?: unknown;
        word?: unknown;
        start?: unknown;
        end?: unknown;
        start_time?: unknown;
        end_time?: unknown;
        confidence?: unknown;
        probability?: unknown;
      };
      const text = String(rawWord.text ?? rawWord.word ?? "").trim();
      const start = Number(rawWord.start ?? rawWord.start_time);
      const end = Number(rawWord.end ?? rawWord.end_time);
      const confidenceValue = Number(rawWord.confidence ?? rawWord.probability);

      if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        return null;
      }

      const normalizedWord: TimedWord = {
        id: String(rawWord.id ?? `${cueKey}-${index}`),
        text,
        start,
        end,
        compact: shouldUseCompactWordSpacing(text, cueText)
      };
      if (Number.isFinite(confidenceValue)) {
        normalizedWord.confidence = confidenceValue;
      }
      return normalizedWord;
    })
    .filter((word): word is TimedWord => Boolean(word));
}

function timestampToSeconds(value: string): number {
  const normalized = value.replace(",", ".");
  const parts = normalized.split(":");
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return Number.NaN;
}

function isValidCue(cue: Cue): boolean {
  return Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start && cue.text.length > 0;
}

function findActiveCue(cues: Cue[], time: number): number {
  if (cues.length === 0) {
    return -1;
  }
  const activeIndex = cues.findIndex((cue) => time >= cue.start && time < cue.end);
  if (activeIndex >= 0) {
    return activeIndex;
  }
  for (let index = cues.length - 1; index >= 0; index -= 1) {
    if (time >= cues[index].start) {
      return index;
    }
  }
  return -1;
}

function buildTrackAssets(assets: GeneratedAsset[]): TrackAssets {
  const mediaAssets = assets.filter((asset) => asset.exists && (asset.type === "media" || asset.type === "stem") && !isPreviewVideoPath(asset.path) && asset.role !== "transcribe" && asset.role !== "vocal");
  const audioAssets = mediaAssets.filter((asset) => isAudioPath(asset.path));
  const backing = audioAssets.find((asset) => asset.role === "backing") ?? audioAssets.find((asset) => /instrumental|no[_-]?vocals?|accompaniment|karaoke/i.test(asset.name)) ?? null;
  const original =
    audioAssets.find((asset) => asset.role === "original") ??
    audioAssets.find((asset) => asset.type === "media" && !/\.transcribe\.(wav|mp3|m4a|flac)$/i.test(asset.name)) ??
    audioAssets.find((asset) => asset.type === "media") ??
    mediaAssets.find((asset) => asset.type === "media") ??
    null;

  return {
    original,
    backing,
    vocal: null
  };
}

function scopePlayableAssetsToReview(activeReview: SavedJobHistory | null, assets: GeneratedAsset[]): GeneratedAsset[] {
  const playableAssets = assets.filter((asset) => asset.exists && (asset.type === "media" || asset.type === "stem") && !isPreviewVideoPath(asset.path) && asset.role !== "transcribe" && asset.role !== "vocal");
  if (!activeReview) {
    return playableAssets;
  }

  const reviewKey = reviewMediaFamilyKey(activeReview);
  if (!reviewKey) {
    return playableAssets;
  }

  const scopedAssets = playableAssets.filter((asset) => keysReferToSameMedia(mediaFamilyKeyFromName(asset.name), reviewKey));
  return scopedAssets.length > 0 ? scopedAssets : playableAssets;
}

function scopeSubtitleAssetsToReview(activeReview: SavedJobHistory | null, assets: GeneratedAsset[]): GeneratedAsset[] {
  const subtitleAssets = assets.filter((asset) => asset.exists && asset.type === "subtitle");
  if (!activeReview) {
    return subtitleAssets;
  }

  const reviewKey = reviewMediaFamilyKey(activeReview);
  if (!reviewKey) {
    return subtitleAssets;
  }

  const scopedAssets = subtitleAssets.filter((asset) => keysReferToSameMedia(mediaFamilyKeyFromName(asset.name), reviewKey));
  return scopedAssets.length > 0 ? scopedAssets : subtitleAssets;
}

function keysReferToSameMedia(left: string, right: string): boolean {
  if (!left || !right) {
    return false;
  }
  return left === right || left.includes(right) || right.includes(left);
}

function isAudioPath(filePath: string): boolean {
  return /\.(wav|waw|mp3|m4a|flac|aac|ogg|opus|aiff|aif)$/i.test(filePath);
}

function isLikelySeparatedStemPath(filePath: string): boolean {
  const basename = filePath.split(/[\\/]/).pop() ?? filePath;
  return /(^|[_\s([.-])(vocals?|voice|acapella|instrumental|inst|no[_\s-]?vocals?|backing|karaoke)([_\s)\].-]|$)/i.test(basename);
}

function withPackageOutputDir(runOptions: JobOptions, jobId: string, overrides: Partial<JobOptions>): JobOptions {
  if (Object.prototype.hasOwnProperty.call(overrides, "outputDir")) {
    return runOptions;
  }

  const outputRoot = runOptions.outputDir.trim();
  if (!outputRoot) {
    return runOptions;
  }

  return {
    ...runOptions,
    outputDir: `${trimTrailingPathSeparator(outputRoot)}/${packageOutputFolderName(runOptions.input, jobId)}`
  };
}

function trimTrailingPathSeparator(value: string): string {
  return value.replace(/[\\/]+$/, "");
}

function packageOutputFolderName(input: string, jobId: string): string {
  const timestamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const label = sanitizeOutputFolderLabel(outputLabelFromInput(input));
  return `${label}-${timestamp}-${jobId.slice(0, 8)}`;
}

function outputLabelFromInput(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return "package";
  }

  if (isHttpInput(trimmed)) {
    try {
      const url = new URL(trimmed);
      const host = url.hostname.replace(/^www\./, "").split(".")[0] || "url";
      const id =
        url.searchParams.get("v") ??
        url.pathname.split("/").filter(Boolean).at(-1) ??
        "package";
      return `${host}-${id}`;
    } catch {
      return "url-package";
    }
  }

  const basename = trimmed.split(/[\\/]/).pop() ?? trimmed;
  return basename.replace(/\.[^.]+$/, "");
}

function sanitizeOutputFolderLabel(value: string): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*\u0000-\u001F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 72)
    .replace(/\s/g, "-");
  return cleaned || "package";
}

function isSeparatedStemAsset(asset: GeneratedAsset | undefined): boolean {
  return Boolean(asset && (asset.role === "backing" || asset.role === "vocal" || isLikelySeparatedStemPath(asset.path)));
}

function splitSourceForReview(activeReview: SavedJobHistory): { input: string; separate: boolean } {
  const originalAsset = activeReview.assets.find((asset) => asset.exists && asset.role === "original" && isAudioPath(asset.path));
  if (originalAsset) {
    return { input: originalAsset.path, separate: true };
  }

  if (activeReview.sourceUrl) {
    return { input: activeReview.sourceUrl, separate: true };
  }

  if (isHttpInput(activeReview.input)) {
    return { input: activeReview.input, separate: true };
  }

  if (activeReview.input && isAudioPath(activeReview.input) && !isLikelySeparatedStemPath(activeReview.input)) {
    return { input: activeReview.input, separate: true };
  }

  const reusableMedia = activeReview.assets.find(
    (asset) => asset.exists && asset.type === "media" && isAudioPath(asset.path) && !isSeparatedStemAsset(asset)
  );
  if (reusableMedia) {
    return { input: reusableMedia.path, separate: true };
  }

  const fallbackStem = activeReview.assets.find(
    (asset) => asset.exists && (asset.type === "media" || asset.type === "stem") && isAudioPath(asset.path)
  );
  const fallbackInput = fallbackStem?.path ?? activeReview.input;
  return { input: fallbackInput, separate: !isSeparatedStemAsset(fallbackStem) && !isLikelySeparatedStemPath(fallbackInput) };
}

function shouldAutoSaveAudio(options: JobOptions): boolean {
  if (options.workflowMode !== "karaoke") {
    return false;
  }
  return isHttpInput(options.input.trim()) || isVideoPath(options.input.trim());
}
