import type { JobEvent } from "./job-events.js";
import type { VoicePauses } from "./voicePauses.js";

/** Failure payload broadcast on the `job:failed` IPC channel. */
export type JobFailedEvent = Extract<JobEvent, { kind: "failed" }>;

export type SubtitleSource = "auto" | "platform" | "local";

export type WorkflowMode = "karaoke" | "subtitle";

export type OutputFormat = "lrc" | "srt" | "vtt" | "txt" | "json" | "ass";

export type GeneratedAssetType = "subtitle" | "media" | "stem" | "other";

export type GeneratedAssetRole = "subtitle" | "original" | "backing" | "vocal" | "preview" | "transcribe" | "other";

export interface JobOptions {
  input: string;
  workflowMode: WorkflowMode;
  outputDir: string;
  subtitleSource: SubtitleSource;
  localFallback: boolean;
  separate: boolean;
  /** Remove the lead voice only, so harmonies stay in the backing track. Slower. */
  keepBackingVocals?: boolean;
  saveAudio: boolean;
  keepPlatformSubs: boolean;
  /** Convert Traditional Chinese cue text to Simplified Chinese before writing outputs. */
  simplifiedChinese: boolean;
  model: string;
  language: string;
  subLangs: string;
  browser: string;
  cookies: string;
  formats: OutputFormat[];
}

export interface CommandPreview {
  command: string;
  args: string[];
  display: string;
}

export interface JobLog {
  jobId: string;
  stream: "stdout" | "stderr";
  chunk: string;
}

export interface GeneratedAsset {
  path: string;
  name: string;
  extension: string;
  type: GeneratedAssetType;
  role?: GeneratedAssetRole;
  exists: boolean;
}

export interface PlaybackBundle {
  localAudioPath: string | null;
  localVideoPath: string | null;
  videoPreviewPath: string | null;
  sourceUrl: string | null;
  controllable: boolean;
  unavailableReason: string | null;
}

export interface SavedJobHistory {
  id: string;
  /** Partial audio remains playable; the failed job still requires retry. */
  preparationStatus?: "complete" | "audio_only";
  title?: string;
  input: string;
  workflowMode: WorkflowMode;
  createdAt: string;
  outputDir: string;
  generatedFiles: string[];
  assets: GeneratedAsset[];
  sourceUrl: string | null;
  primarySubtitle: string | null;
  primaryMedia: string | null;
  playbackBundle: PlaybackBundle;
}

export type PackageType = "songPackage" | "recordingPackage";

export type RecordingTakeStatus = "recording" | "complete" | "failed";

export type RecordingExportFormat = "wav" | "m4a" | "mp3";

export interface RecordingTake {
  id: string;
  recordingPackageId: string;
  sourceSongPackageId: string;
  createdAt: string;
  updatedAt: string;
  title: string;
  /** Absolute path to the raw vocal take file. */
  path: string;
  /** Browser-provided MIME type, e.g. `audio/webm` or `audio/wav`. */
  mimeType: string;
  duration: number | null;
  deviceId?: string | null;
  deviceLabel?: string | null;
  status: RecordingTakeStatus;
}

export interface RecordingMixSettings {
  activeTakeId: string | null;
  /**
   * 0..2 gain on the recorded vocal take. Since `vocalLevelDb` exists it is on top of that lift, so
   * 1 is the take as loud against the music as a song's voice; before, it was on the take as it was.
   */
  vocalGain: number;
  /** 0..2 gain applied to backing/original music track. */
  musicGain: number;
  /** 0..1, the Room's reverb on the voice; absent in mixes made before it existed (no reverb). */
  reverb?: number;
  /**
   * How much the take was raised (or lowered) to meet the music before `vocalGain`, measured from
   * both files' loudness. Present on every mix made since; absent means the old, unlevelled mix.
   */
  vocalLevelDb?: number;
  /**
   * Signed vocal alignment correction in milliseconds.
   * Positive values advance a late vocal; negative values delay an early vocal.
   */
  vocalOffsetMs?: number;
  /** Prefer backing stem when present; otherwise fall back to original track. */
  preferBackingTrack: boolean;
  exportFormat: RecordingExportFormat;
}

export interface RecordingExport {
  id: string;
  recordingPackageId: string;
  takeId: string;
  createdAt: string;
  path: string;
  format: RecordingExportFormat;
  duration: number | null;
}

export interface RecordingPackage {
  id: string;
  packageType: "recordingPackage";
  sourceSongPackageId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  outputDir: string;
  takes: RecordingTake[];
  mix: RecordingMixSettings;
  exports: RecordingExport[];
}

export interface SaveRecordingTakeRequest {
  sourceSongPackageId: string;
  /** Renderer-resolved display title for legacy packages whose stored title is only a source key. */
  sourceTitle?: string;
  /** Encoded microphone capture from MediaRecorder. */
  data: Uint8Array;
  mimeType: string;
  duration: number;
  deviceId?: string | null;
  deviceLabel?: string | null;
  vocalGain: number;
  musicGain: number;
  /** 0..1, the Room's reverb on the voice in the mix. */
  reverb?: number;
  /** Signed alignment correction; positive values advance the vocal. */
  vocalOffsetMs?: number;
  preferBackingTrack: boolean;
  exportFormat: RecordingExportFormat;
}

export interface RecordingCalibrationRequest {
  recordingPackageId: string;
  /** Signed alignment correction; positive values advance the vocal. */
  vocalOffsetMs: number;
}

export interface UpdateRecordingMixRequest {
  recordingPackageId: string;
  vocalGain: number;
  musicGain: number;
  /** 0..1, the Room's reverb on the voice in the mix. */
  reverb?: number;
  /** Signed alignment correction; positive values advance the vocal. */
  vocalOffsetMs: number;
  preferBackingTrack: boolean;
  exportFormat: RecordingExportFormat;
}

export interface RenameRecordingRequest {
  recordingPackageId: string;
  title: string;
}

export interface RecordingSaveResult {
  recordingPackage: RecordingPackage;
  take: RecordingTake;
  mixExport: RecordingExport | null;
  warning: string | null;
}

export interface SongPackageReference {
  id: string;
  packageType: "songPackage";
  title: string;
  historyEntry: SavedJobHistory;
}

export interface JobResult {
  jobId: string;
  exitCode: number | null;
  signal: string | null;
  outputDir: string;
  generatedFiles: string[];
  assets: GeneratedAsset[];
  sourceUrl: string | null;
  primarySubtitle: string | null;
  primaryMedia: string | null;
  playbackBundle: PlaybackBundle;
  historyEntry: SavedJobHistory | null;
  /** Why the job failed, as `errorReason.ts` reads its log; null for a job that succeeded. */
  errorReason?: import("./job-events.js").JobErrorReason | null;
}

/** A video site the search asks. */
export type MediaSearchSource = "youtube" | "bilibili";
export const MEDIA_SEARCH_SOURCES: readonly MediaSearchSource[] = ["youtube", "bilibili"];

/** An artist's songs from the song catalogue, shown above the video results when the search text is an artist's name. */
/** What Settings shows about VocalFlow TV and about Studio staying available for it. */
export interface TvLinkStatus {
  /** The TV's song server is set up on this computer (it answers, or its LaunchAgent exists). */
  installed: boolean;
  /** A LaunchAgent starts the song server at login and keeps it running. */
  startsByItself: boolean;
  /** The song server answers right now. */
  server: boolean;
  /** The TV asked the song server for something within the last 45 s. */
  tv: boolean;
  /** Seconds since the TV was last heard; `null` when not since the song server started. */
  tvSeenSecondsAgo: number | null;
  /** The address phones open to request songs. */
  remoteUrl: string | null;
  /** Studio opens at login. `null` where that cannot be set (a development run, a browser). */
  openAtLogin: boolean | null;
}

/** A number of files and what they weigh; `limitMb` is the most they may weigh together, where there is a limit. */
export interface StorageUse {
  bytes: number;
  files: number;
  limitMb: number | null;
}

/** What Settings shows about space on this computer. */
export interface StorageStatus {
  /** The default output folder, everything below it included. */
  library: StorageUse;
  /** MVs the TV song server saved to play again; `null` where that server does not answer. */
  mvCache: StorageUse | null;
  /** H.264 copies the TV song server made of videos the TV cannot decode; `null` as above. */
  copies: StorageUse | null;
  /** What is left on the disk the library is on. */
  freeBytes: number | null;
}

/**
 * Models Studio recognises lyrics with: two Whisper models, smallest and fastest first, and
 * Qwen3-ASR, which writes the words more accurately (Apple silicon only) and takes its times from Whisper small.
 */
export type LyricsModelName = "small" | "medium" | "qwen3-asr";

/** One recognition model as Settings shows it. */
export interface LyricsModelStatus {
  name: LyricsModelName;
  /** What the model weighs on disk, in megabytes (powers of 1024). */
  sizeMb: number;
  /** `bundled` inside the app, `downloaded` into its cache, `null` when it is not on this computer. */
  where: "bundled" | "downloaded" | null;
  /** A download under way: bytes so far and the size it should reach. */
  downloading: { received: number; total: number } | null;
  /** Why the last download of this model stopped, when it failed. */
  error: string | null;
}

/** The sites whose downloads can go out signed in. */
export type AccountSite = "youtube" | "bilibili";

/** One profile of the person's own Chrome (or Edge, Brave, Chromium), as its profile menu shows it. */
export interface BrowserProfile {
  /** `chrome`, `edge`, `brave` or `chromium`. */
  browser: string;
  browserName: string;
  /** The profile's folder name (`Default`, `Profile 1`), which the browser is told to open. */
  dir: string;
  /** The name the person gave the profile. */
  name: string;
  /** The Google account the profile is signed in to in the browser, when it is. */
  account: string | null;
  /** The profile the browser used last (only one, in the first browser that has profiles). */
  lastUsed: boolean;
}

export interface BrowserProfiles {
  profiles: BrowserProfile[];
  /**
   * The system would not let Studio read a browser's profiles (macOS 27 guards the browsers' folders
   * until Studio is allowed under Privacy & Security → Full Disk Access).
   */
  denied: boolean;
  /** The Chromium browsers installed here, by name. */
  browsers: string[];
}

/** The browser profile a site's downloads sign in with, and whether it holds the site's sign-in now. */
export interface ProfileSignIn {
  browser: string;
  browserName: string;
  dir: string;
  name: string;
  account: string | null;
  /**
   * `denied`: the system will not let Studio read it; `gone`: the profile or its browser is no longer
   * here; `unreadable`: it holds the sign-in, but Studio could not read it (macOS's keychain said no
   * to the browser's key, or nobody answered its question).
   */
  state: "signed-in" | "signed-out" | "denied" | "gone" | "unreadable";
}

/** Whether a site's downloads go out signed in (Settings → the site's account, the first-run setup, or the "Sign in" key of a failed song). */
export interface SignInStatus {
  signedIn: boolean;
  /** A sign-in is under way (Studio's window, or a page opened in the person's browser profile). */
  signingIn: boolean;
  /** The account's name where the site says it (Bilibili does; YouTube's is not asked for). */
  account?: string | null;
  /**
   * The person's own browser profile the site signs in with, when one was chosen; `signedIn` then
   * follows that profile. `null` or absent: the separate sign-in, if any.
   */
  profile?: ProfileSignIn | null;
}

export interface YoutubeSignInStatus extends SignInStatus {
  /**
   * The browser the sign-in opens in (Google refuses windows inside an app, so it is the person's
   * own Chrome, Edge, Brave or Chromium), or `null` when this computer has none of them.
   */
  browser?: string | null;
}

/** What the first-run setup found about this computer's way out to the sites Studio uses. */
export interface SetupReach {
  youtube: boolean;
  bilibili: boolean;
}

/**
 * A real try at what a YouTube song needs, with the account if one is signed in: `ok`, or why not
 * (`rate_limited`, `auth_required`, `network`, `unknown` as in `errorReason.ts`).
 */
export interface YoutubeCheck {
  ok: boolean;
  reason: string | null;
  /** The last line yt-dlp said, for the unknown case. */
  detail: string | null;
  signedIn: boolean;
}

/** Where recognition models come from on this computer. */
export interface ModelHostCheck {
  /** `huggingface`, the mirror (set in this check when Hugging Face itself does not answer), or none. */
  host: "huggingface" | "mirror" | "custom" | "none";
  endpoint: string | null;
}

/** The recognition models that can run on this computer and which one new songs use. */
export interface LyricsModelsStatus {
  chosen: LyricsModelName;
  models: LyricsModelStatus[];
}

export interface ArtistSongs {
  artist: string;
  songs: string[];
}

/** One row from `yt-dlp` YouTube search (`ytsearchN:`), aligned with PiKaraoke-style discovery. */
/** A version of a song other than the recording people know, read from a video's title. */
export type SongVersion = "live" | "cover" | "remix" | "instrumental";

export interface YoutubeSearchResult {
  videoId: string;
  title: string;
  url: string;
  channel: string;
  durationLabel: string;
  /** Duration in seconds when known; used to prefer clips under 15 minutes. */
  durationSec?: number | null;
  platform?: "youtube" | "bilibili";
  thumbnailUrl?: string;
  /** Set by the ranking when the title names a live, cover, remix or backing-only version. */
  version?: SongVersion;
}

/**
 * Lightweight metadata snapshot returned by `prefetchUrlMetadata`. Used to
 * render an inline preview card under the capture input so the user sees the
 * resolved title / duration / uploader before they click Run.
 */
export interface UrlMetadataPreview {
  /** Canonical source URL (e.g. https://www.youtube.com/watch?v=...). */
  sourceUrl: string;
  /** Inferred origin for badge display. */
  origin: "youtube" | "bilibili" | "url";
  title: string | null;
  uploader: string | null;
  durationSec: number | null;
  /** Original thumbnail URL from yt-dlp. Renderer fetches directly. */
  thumbnailUrl: string | null;
  /** ISO timestamp when this entry was cached. */
  fetchedAt: string;
}

/**
 * The room's request list (已点). A new song is `queued`, then `running` while it is made, then `ready`;
 * a song from the library is `ready` at once. The song being sung is `playing` and leaves the list when
 * the next one starts. `complete` is what older Studios wrote for a made song; it is no longer a request.
 */
export type RoomQueueItemStatus = "queued" | "running" | "ready" | "playing" | "complete" | "failed" | "canceled";

/** `requestedBy` of a song queued on Studio itself (Home), not from a phone. */
export const STUDIO_REQUESTER = "Studio";

export interface RoomQueueItem {
  id: string;
  input: string;
  title: string;
  requestedBy: string;
  createdAt: string;
  status: RoomQueueItemStatus;
  resultHistoryId?: string | null;
  error?: string | null;
}

export interface RoomStatus {
  token: string;
  remoteUrl: string;
  localUrl: string;
  queue: RoomQueueItem[];
  nowPlaying: RoomQueueItem | null;
}

export type AppLocale = "en" | "zh";

export type ThemeMode = "system" | "light" | "dark";

/** Four full studio palettes (settings “color theme”). Legacy green/lime/mint/teal map to these. */
export type AccentColor = "sage" | "slate" | "ink" | "clay";

/** How Home shows the library: a pile of flat records, or a row of picture discs. */
export type HomeLook = "pile" | "discs";

export const HOME_LOOKS: readonly HomeLook[] = ["pile", "discs"];

export function normalizeHomeLook(value: unknown): HomeLook {
  return value === "discs" ? "discs" : "pile";
}

export interface UserSettings {
  locale: AppLocale | null;
  themeMode: ThemeMode;
  accentColor: AccentColor;
  /**
   * Optional HuggingFace Hub token. When set, the main process injects it as
   * `HF_TOKEN` + `HUGGING_FACE_HUB_TOKEN` into the CLI subprocess env so
   * audio-separator (and any other tool that reads from HF Hub) downloads
   * models with authenticated rate limits instead of getting throttled or
   * 429'd. `null` keeps the existing anonymous behaviour.
   */
  hfToken: string | null;
  /**
   * Optional HuggingFace Hub endpoint. Injected as `HF_ENDPOINT` so every
   * HuggingFace client library routes its downloads through the chosen
   * host. Critical for users behind networks where `huggingface.co` is
   * unreachable — set it to a mirror such as `https://hf-mirror.com` to
   * keep the desktop app fully functional without a VPN. `null` keeps
   * the default `huggingface.co` host.
   */
  hfEndpoint: string | null;
  /**
   * Optional absolute path to a folder containing pre-downloaded vocal
   * separator model files (`.onnx` / `.pth` / `.ckpt`). When set, the main
   * process passes it to `audio-separator --model_file_dir <dir>` so the
   * CLI reuses local models instead of re-downloading from HuggingFace —
   * especially useful for users who already have an Ultimate Vocal
   * Remover (UVR) install and want the desktop app to share the same
   * model pool. `null` keeps audio-separator's default cache directory.
   */
  separatorModelDir: string | null;
  /**
   * The video sites a search asks, at least one. A first start picks Bilibili alone where the
   * system's region is mainland China (YouTube cannot be reached there without help) and both
   * elsewhere.
   */
  searchSources: MediaSearchSource[];
  homeLook: HomeLook;
  /**
   * After the words of a song were recognised from its audio, ask a public catalogue of synced
   * lyrics (LRCLIB) for the song by name and artist and use its lyrics when they fit the recording.
   * The catalogue learns the song's name; nothing else leaves the computer for this.
   */
  lyricsCatalogue: boolean;
  /**
   * Make backing tracks with the model that removes the lead voice only, so harmonies and backing
   * vocals stay in (`bs_roformer_karaoke_anvuew.ckpt`, bundled). Much slower. Off by default; every
   * new song follows it, also those asked for from a phone (Siyu, 2026-12-14: "那个带和声识别的模型
   * 可以选择吗 设置里好像没有"). Before, a checkbox under Advanced on the Add page.
   */
  keepBackingVocals: boolean;
  /**
   * The model new songs' lyrics are recognised with; `qwen3-asr` by default (2026-12-11). A model
   * that is not on this computer, or cannot run on it, is never fetched by a job: the job uses the
   * bundled one, and Settings offers the download.
   */
  lyricsModel: LyricsModelName;
  /**
   * The first-run setup (YouTube, Bilibili, lyrics recognition) has been gone through or skipped:
   * the version of the setup, 0 for never. A newer setup with something new to ask raises it.
   */
  setupVersion: number;
}

export interface JobProgressStage {
  jobId: string;
  /** Logical pipeline stage produced by the CLI. */
  name: string;
  /** 0..1 fraction; -1 when unknown. */
  progress: number;
  /** Optional human-readable status message. */
  message?: string;
  /** Optional ETA in seconds; null when unknown. */
  etaSec?: number | null;
  /** Whether the stage has finished (success or failure). */
  done?: boolean;
  /** Whether the stage failed. */
  failed?: boolean;
}

export interface AudioWorkflowApi {
  selectInput: () => Promise<string | null>;
  selectOutputDir: () => Promise<string | null>;
  /**
   * Generic folder picker used by Settings (e.g. "choose UVR models
   * folder"). Returns the absolute path or `null` when the user cancels.
   */
  selectFolder?: () => Promise<string | null>;
  previewCommand: (options: JobOptions) => Promise<CommandPreview>;
  runJob: (jobId: string, options: JobOptions) => Promise<JobResult>;
  cancelJob: (jobId: string) => Promise<boolean>;
  openPath: (targetPath: string) => Promise<void>;
  openExternalUrl: (url: string) => Promise<void>;
  readTextFile: (targetPath: string) => Promise<string>;
  writeTextFile: (targetPath: string, content: string) => Promise<void>;
  getMediaUrl: (targetPath: string) => Promise<string>;
  listHistory: () => Promise<SavedJobHistory[]>;
  removeHistory: (historyId: string) => Promise<SavedJobHistory[]>;
  /** Persist a microphone take, convert it to WAV, and render a music mix when possible. */
  saveRecordingTake?: (request: SaveRecordingTakeRequest) => Promise<RecordingSaveResult>;
  /** Re-render a saved recording mix with a new signed vocal alignment correction. */
  calibrateRecording?: (request: RecordingCalibrationRequest) => Promise<RecordingPackage>;
  /** Re-render a saved take with non-destructive mix and export settings. */
  updateRecordingMix?: (request: UpdateRecordingMixRequest) => Promise<RecordingPackage>;
  /** Rename a saved recording without changing its files on disk. */
  renameRecording?: (request: RenameRecordingRequest) => Promise<RecordingPackage>;
  /** Permanently remove one recording package and its generated files. */
  deleteRecording?: (recordingPackageId: string) => Promise<RecordingPackage[]>;
  /** Return persisted recording packages, optionally filtered to one source song package. */
  listRecordings?: (sourceSongPackageId?: string) => Promise<RecordingPackage[]>;
  /** Return a secure app-local media URL for a persisted recording file. */
  getRecordingMediaUrl?: (targetPath: string) => Promise<string>;
  /** Reveal the top-level VocalFlow recordings folder in Finder. */
  openRecordingRoot?: () => Promise<void>;
  onJobLog: (callback: (log: JobLog) => void) => () => void;
  /** Subscribe to structured pipeline progress events from the CLI. */
  onJobProgress?: (callback: (event: JobProgressStage) => void) => () => void;
  /**
   * Subscribe to terminal failure events. Emitted alongside the existing
   * `runJob` Promise resolution so renderers can surface localized error copy
   * and recovery actions without parsing raw stderr.
   */
  onJobFailed?: (callback: (event: JobFailedEvent) => void) => () => void;
  /**
   * Subscribe to the unified job event stream (`queued | stage | log |
   * succeeded | failed`). Prefer this over `onJobProgress` / `onJobFailed`
   * for new code; the granular channels remain for backward compatibility.
   */
  onJobEvent?: (callback: (event: JobEvent) => void) => () => void;
  /**
   * Pre-fetch metadata (title / duration / uploader / thumbnail URL) for a
   * YouTube or Bilibili link without downloading the media. Returns `null`
   * when the input isn't a URL, when the URL can't be reached, or when the
   * upstream takes longer than the timeout. Safe to call on every keystroke
   * in the renderer — the main process applies an LRU cache + dedupes
   * concurrent requests for the same URL.
   */
  prefetchUrlMetadata?: (input: string) => Promise<UrlMetadataPreview | null>;
  /**
   * Resolve a media page URL into a direct stream URL playable by a
   * `<video>` element (yt-dlp `-g`, progressive mp4 preferred). Returns
   * `null` when resolution fails. Stream URLs expire; resolve at playback
   * time and do not persist.
   */
  resolveStreamUrl?: (input: string, mediaId?: string) => Promise<string | null>;
  youtubeSearch: (query: string, opts?: { appendKaraoke?: boolean }) => Promise<YoutubeSearchResult[]>;
  bilibiliSearch: (query: string, opts?: { appendKaraoke?: boolean }) => Promise<YoutubeSearchResult[]>;
  /** The search sources chosen in Settings, joined and ranked. `page` 2 and up bring the next results. */
  mediaSearch: (query: string, opts?: { appendKaraoke?: boolean; page?: number }) => Promise<YoutubeSearchResult[]>;
  /** The songs of the artist the text names, or `null` when it is not an artist's name. */
  artistSongs: (query: string) => Promise<ArtistSongs | null>;
  /** The TV song server and the TV, as seen from this computer. */
  tvLinkStatus: () => Promise<TvLinkStatus>;
  /**
   * Whether a song's MV shows its own lyrics, as the TV song server judged it from some of its
   * pictures; `null` when it cannot tell (no song server on this computer, no MV, not checked yet).
   */
  mvLyrics?: (mediaId: string) => Promise<boolean | null>;
  /** Where the song has no singing, from its original and backing track (`shared/voicePauses.ts`); null when it cannot be measured. */
  voicePauses?: (originalPath: string, backingPath: string) => Promise<VoicePauses | null>;
  /** What the library and the TV song server's caches weigh, and what is left on the disk. */
  storageStatus: () => Promise<StorageStatus>;
  /** How much room saved MVs may take, in megabytes; 0 keeps none. Only in the app itself. */
  setMvCacheLimit?: (megabytes: number) => Promise<StorageStatus>;
  /** Deletes the saved MVs and the H.264 copies. Only in the app itself. */
  clearTvCache?: () => Promise<StorageStatus>;
  /** The recognition models: which are on this computer, which is chosen, downloads under way. */
  lyricsModels?: () => Promise<LyricsModelsStatus>;
  /** Choose the model new songs are recognised with; one not on this computer is downloaded first, then chosen. */
  chooseLyricsModel?: (name: LyricsModelName) => Promise<LyricsModelsStatus>;
  /** Stops a download under way; what came so far is kept for the next try. */
  cancelLyricsModelDownload?: (name: LyricsModelName) => Promise<LyricsModelsStatus>;
  /** Whether YouTube downloads go out signed in. Only in the app itself. */
  youtubeSignInStatus?: () => Promise<YoutubeSignInStatus>;
  /**
   * Opens Google's sign-in for YouTube in the person's own browser and settles once the account is
   * kept, the browser is quit or the sign-in is canceled. Asked again meanwhile, opens the page again.
   */
  signInToYoutube?: () => Promise<YoutubeSignInStatus>;
  /** Stops a YouTube sign-in under way and closes the browser window it opened. */
  cancelYoutubeSignIn?: () => Promise<YoutubeSignInStatus>;
  /** Forgets the YouTube account on this computer. */
  signOutOfYoutube?: () => Promise<YoutubeSignInStatus>;
  /** Whether Bilibili downloads go out signed in, and as whom. Only in the app itself. */
  bilibiliSignInStatus?: () => Promise<SignInStatus>;
  /** Opens the Bilibili sign-in window (QR code or password) and settles when it closes. */
  signInToBilibili?: () => Promise<SignInStatus>;
  /** Forgets the Bilibili account on this computer. */
  signOutOfBilibili?: () => Promise<SignInStatus>;
  /** The person's own browser profiles, to sign in to a site with one of them. */
  browserProfiles?: () => Promise<BrowserProfiles>;
  /** Signs the site's downloads in with this profile of the person's browser (the separate sign-in is kept as it is). */
  useBrowserProfile?: (site: AccountSite, browser: string, dir: string) => Promise<SignInStatus>;
  /**
   * Opens the site's sign-in in the chosen profile, in the person's running browser, and settles once
   * the profile holds the sign-in, or it is canceled or 15 minutes pass. Asked again, opens the page again.
   */
  signInInBrowserProfile?: (site: AccountSite) => Promise<SignInStatus>;
  cancelBrowserProfileSignIn?: (site: AccountSite) => Promise<SignInStatus>;
  /** Reads the chosen profile again after Studio could not (macOS may ask about the browser's key again). */
  readBrowserProfileAgain?: (site: AccountSite) => Promise<SignInStatus>;
  /** Opens Privacy & Security → Full Disk Access in the system's settings (macOS). */
  openFullDiskAccess?: () => Promise<void>;
  /** First-run setup: can this computer reach YouTube and Bilibili. Only in the app itself. */
  setupReach?: () => Promise<SetupReach>;
  /** First-run setup: asks YouTube for one video the way a job does, signed in if possible. */
  setupYoutubeCheck?: () => Promise<YoutubeCheck>;
  /** First-run setup: whether models can be fetched, switching to the mirror when only it answers. */
  setupModelHost?: () => Promise<ModelHostCheck>;
  /** Open Studio at login or stop doing so; answers the state afterwards. Only in the installed app. */
  setOpenAtLogin?: (on: boolean) => Promise<boolean | null>;
  getRoomStatus: () => Promise<RoomStatus>;
  /** `historyId` puts a song from the library on the list, ready to sing. */
  enqueueRoomSong: (input: string, title: string, requestedBy: string, historyId?: string) => Promise<RoomStatus>;
  moveRoomQueueItem: (itemId: string, toIndex: number) => Promise<RoomStatus>;
  retryRoomQueueItem: (itemId: string) => Promise<RoomStatus>;
  /** Marks a request as the song being sung (or none); the one sung before leaves the list. */
  singRoomQueueItem: (itemId: string | null) => Promise<RoomStatus>;
  startRoomQueueItem: (itemId: string) => Promise<RoomStatus>;
  finishRoomQueueItem: (itemId: string, status: RoomQueueItemStatus, resultHistoryId?: string | null, error?: string | null) => Promise<RoomStatus>;
  removeRoomQueueItem: (itemId: string) => Promise<RoomStatus>;
  clearRoomQueue: () => Promise<RoomStatus>;
  /** Returns the Electron app locale (`en-US`, `zh-CN`, etc). */
  getSystemLocale?: () => Promise<string>;
  /** Read persisted user settings (locale, future: theme). */
  getSettings?: () => Promise<UserSettings>;
  /** Persist a partial settings update; returns the merged settings. */
  setSettings?: (patch: Partial<UserSettings>) => Promise<UserSettings>;
  /**
   * Re-run Ultimate Vocal Remover (UVR) detection. When UVR is
   * installed, the main process materialises a flat shadow folder of
   * its weight files so `audio-separator --model_file_dir` can consume
   * them directly, and (when the user hasn't picked their own folder)
   * sets `separatorModelDir` to that shadow folder. Safe to call
   * repeatedly; idempotent.
   */
  detectUvr?: () => Promise<UvrDetectionResult>;
}

/**
 * Renderer-facing result of `audio:detect-uvr`. Mirrors the main
 * process `UvrDetectionPayload` so the renderer can render an
 * "auto-linked from UVR" badge and surface a one-shot info notification
 * on first launch.
 */
export interface UvrDetectionResult {
  /** Absolute path to the detected UVR `models/` root, or `null`. */
  uvrRoot: string | null;
  /** Absolute path to the flat shadow folder we manage, or `null`. */
  linkedDir: string | null;
  /** Number of model files now reachable via the flat shadow folder. */
  modelCount: number;
  /** Files newly linked during this detection call. */
  newlyLinked: number;
  /** Whether this call updated `userSettings.separatorModelDir`. */
  appliedToSettings: boolean;
  /** Path the desktop app currently passes to `--separator-model-dir`. */
  currentSeparatorModelDir: string | null;
  /** Best-available model the CLI will pass to `--separator-model`. */
  preferredModel: string | null;
  /** Whether the "keep backing vocals" model is installed. */
  keepBackingAvailable: boolean;
}
