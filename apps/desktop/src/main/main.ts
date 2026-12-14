import { app, BrowserWindow, dialog, ipcMain, nativeImage, protocol, session, shell } from "electron";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir, networkInterfaces } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type {
  AccountSite,
  CommandPreview,
  GeneratedAsset,
  GeneratedAssetRole,
  JobOptions,
  JobProgressStage,
  JobResult,
  OutputFormat,
  PlaybackBundle,
  RecordingCalibrationRequest,
  RecordingExport,
  RecordingPackage,
  RecordingSaveResult,
  RecordingTake,
  RenameRecordingRequest,
  RoomQueueItem,
  RoomStatus,
  SaveRecordingTakeRequest,
  SavedJobHistory,
  UpdateRecordingMixRequest,
  UrlMetadataPreview,
  MediaSearchSource,
  TvLinkStatus,
  UserSettings,
  LyricsModelName,
  LyricsModelsStatus,
  YoutubeSearchResult
} from "../shared/types.js";
import { normalizeHomeLook } from "../shared/types.js";
import type { JobEvent } from "../shared/job-events.js";
import { classifyError } from "./lib/errorReason.js";
import { loadRoomQueue, saveRoomQueue } from "./lib/roomQueueStore.js";
import { comparableMediaId, scanDiskSongs } from "./lib/diskSongs.js";
import { coverContentType, songCover } from "./lib/songCover.js";
import { remoteRoomPage } from "./lib/remotePage.js";
import { MEDIA_SEARCH_PAGE_SIZE, mergeMediaSearchResults, normalizeSearchSources } from "../shared/mediaSearch.js";
import { reverbImpulseWav } from "../shared/reverb.js";
import { loudnessFromEbur128, MIX_SAMPLE_RATE, recordingMixFilter, vocalLiftDb } from "./lib/recordingMix.js";
import { artistSongs } from "./lib/artistSongs.js";
import { mvLyrics, songServerMv, tvLinkStatus } from "./lib/tvLink.js";
import { voicePausesFor } from "./lib/voicePauses.js";
import { clearTvCache, setMvCacheLimit, storageStatus } from "./lib/storage.js";
import {
  LYRICS_MODELS,
  bytesFetched,
  downloadSize,
  downloadedModelFolder,
  isLyricsModelName,
  isTextOnlyModel,
  lyricsModelPlace,
  removePartialDownloads,
  textModelRunsHere
} from "./lib/lyricsModels.js";
import { JobRetryStore } from "./lib/jobRetryStore.js";
import { isYoutubeUrl } from "./lib/youtubeCookies.js";
import { cancelYoutubeSignIn, signInToYoutube, signOutOfYoutube, youtubeCookieFile, youtubeSignInStatus } from "./lib/youtubeSignIn.js";
import { bilibiliCookieFile, bilibiliSignInStatus, forgetBilibiliAnswer, signInToBilibili, signOutOfBilibili } from "./lib/bilibiliSignIn.js";
import { FULL_DISK_ACCESS_SETTINGS, listBrowserProfiles } from "./lib/browserProfiles.js";
import {
  cancelProfileSignIn,
  chooseProfile,
  chosenProfile,
  forgetProfile,
  forgetProfileRead,
  profileCookieFile,
  refreshProfileRead,
  signInInProfile
} from "./lib/profileSignIn.js";
import { modelHost, setupReach, youtubeCheck } from "./lib/setupChecks.js";
import { partialPlaybackAssets } from "./lib/partialPlayback.js";
import { prefetchUrlMetadata } from "./lib/urlMetadata.js";
import { fetchLinkTitle, placeholderTitle, titleIsPlaceholder } from "./lib/linkTitle.js";
import {
  createParseState,
  mapScriptStage,
  parseRawProgressLine,
  shouldEmitRaw,
  type RawParseState
} from "./lib/jobProgressParser.js";
import {
  buildPackageManifest,
  hydrateHistoryFromManifest,
  readPackageManifest,
  writePackageManifest
} from "./lib/packageManifest.js";
import type { PackageSourceKey } from "../shared/package-manifest.js";
import {
  cleanupCorruptDownloads,
  detectUvrModelsRoot,
  keepBackingModelIn,
  pickPreferredSeparatorModel,
  syncUvrShadowFolder,
  vocalflowManagedSeparatorDir,
  type UvrDetectionPayload
} from "./lib/uvrDetect.js";
import {
  bundledSeparatorModelsDir,
  bundledWhisperModelsDir,
  seedBundledSeparator
} from "./lib/bundledModels.js";

type JobFailedEvent = Extract<JobEvent, { kind: "failed" }>;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDisplayName = "VocalFlow";
const runningJobs = new Map<string, ChildProcessByStdio<null, Readable, Readable>>();
let workflowBusy = false;
const knownFilePaths = new Set<string>();
const knownOutputDirs = new Set<string>();
const mediaUrlTokens = new Map<string, string>();
const webLogClients = new Set<ServerResponse>();
const roomEventClients = new Set<ServerResponse>();
let savedHistory: SavedJobHistory[] = [];
let hiddenSampleIds = new Set<string>();
const DEFAULT_USER_SETTINGS: UserSettings = {
  locale: null,
  themeMode: "light",
  accentColor: "ink",
  hfToken: null,
  hfEndpoint: null,
  separatorModelDir: null,
  searchSources: ["youtube", "bilibili"],
  homeLook: "pile",
  lyricsCatalogue: true,
  keepBackingVocals: false,
  // Qwen3-ASR where it runs and is on this computer; otherwise lyricsModelForJob falls back to small.
  lyricsModel: "qwen3-asr",
  setupVersion: 0
};
let userSettings: UserSettings = { ...DEFAULT_USER_SETTINGS };
let webApiServer: Server | null = null;
const roomToken = randomUUID().replaceAll("-", "").slice(0, 12);
let roomQueue: RoomQueueItem[] = [];
let roomNowPlaying: RoomQueueItem | null = null;
let roomQueueStorageError: string | null = null;

const jobProgressClients = new Set<Electron.WebContents>();

function isAccentColor(value: unknown): value is UserSettings["accentColor"] {
  return value === "sage" || value === "slate" || value === "ink" || value === "clay";
}

function normalizeAccentColor(value: unknown): UserSettings["accentColor"] {
  if (isAccentColor(value)) return value;
  if (value === "green") return "sage";
  if (value === "lime") return "slate";
  if (value === "mint") return "ink";
  if (value === "teal") return "clay";
  return "ink";
}

function desktopIconPath(): string {
  return path.join(__dirname, "../../build/icon.png");
}

interface CommandInvocation {
  command: string;
  argsPrefix: string[];
}

interface PreparedRuntime {
  env: NodeJS.ProcessEnv;
  python?: CommandInvocation;
}

interface RuntimeNeeds {
  ytDlp: boolean;
  whisper: boolean;
  separator: boolean;
  zhconv: boolean;
}

type RuntimeLog = (chunk: string) => void;

interface SamplePackageManifest {
  id: string;
  title: string;
  input?: string;
  workflowMode?: "karaoke" | "subtitle";
  sourceUrl?: string | null;
  assets?: Array<Partial<GeneratedAsset> & { path: string }>;
  primarySubtitle?: string | null;
  primaryMedia?: string | null;
}

const runtimePackageChecks = {
  ytDlp: "import yt_dlp; import yt_dlp_ejs",
  whisper: "from faster_whisper import WhisperModel",
  separator: "from audio_separator.separator import Separator",
  zhconv: "import zhconv"
};

const runtimePackages = {
  ytDlp: "yt-dlp[default]",
  whisper: "faster-whisper",
  separator: "audio-separator[cpu]",
  zhconv: "zhconv"
};

const subtitleExtensions = new Set([".srt", ".vtt", ".lrc", ".txt", ".json", ".ass"]);
const mediaExtensions = new Set([".mp3", ".wav", ".m4a", ".flac", ".aac", ".ogg", ".opus", ".aiff", ".aif", ".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"]);
const reviewExtensions = new Set([...subtitleExtensions, ...mediaExtensions]);
const mediaProtocol = "vocalflow-media";
const webApiHost = "0.0.0.0";
const webApiLocalHost = "127.0.0.1";
const webApiPort = 5175;
const webApiOrigin = `http://${webApiLocalHost}:${webApiPort}`;
const lowLatencyAudioBufferFrames = process.platform === "darwin" ? "128" : "256";
const mediaMimeTypes = new Map([
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".m4a", "audio/mp4"],
  [".flac", "audio/flac"],
  [".aac", "audio/aac"],
  [".ogg", "audio/ogg"],
  [".opus", "audio/ogg"],
  [".aiff", "audio/aiff"],
  [".aif", "audio/aiff"],
  [".mp4", "video/mp4"],
  [".mov", "video/quicktime"],
  [".mkv", "video/x-matroska"],
  [".webm", "video/webm"],
  [".avi", "video/x-msvideo"],
  [".m4v", "video/x-m4v"]
]);

// Chromium otherwise chooses a playback-oriented renderer buffer on some
// devices. This switch must be set before `ready`; macOS can reliably run the
// same 128-frame quantum used by the native VocalFlow monitor.
app.commandLine.appendSwitch("audio-buffer-size", lowLatencyAudioBufferFrames);

protocol.registerSchemesAsPrivileged([
  {
    scheme: mediaProtocol,
    privileges: {
      standard: true,
      secure: true,
      stream: true,
      supportFetchAPI: true,
      // Lets the app's own pages read the sound (key change, stage visuals). See streamMediaFile.
      corsEnabled: true
    }
  }
]);

function audioSubtitlesInvocation(runtime?: PreparedRuntime): CommandInvocation {
  const bundledScript = bundledAudioSubtitlesScript();
  if (bundledScript && runtime?.python) {
    return {
      command: runtime.python.command,
      argsPrefix: [...runtime.python.argsPrefix, bundledScript]
    };
  }

  if (bundledScript && app.isPackaged) {
    const python = pythonInvocation();
    if (!python) {
      throw new Error("VocalFlow could not find its bundled Python runtime. Reinstall the app and try again.");
    }
    return {
      command: python.command,
      argsPrefix: [...python.argsPrefix, bundledScript]
    };
  }

  const localCommand = path.join(homedir(), ".local", "bin", "audio-subtitles");
  if (existsSync(localCommand)) {
    return { command: localCommand, argsPrefix: [] };
  }

  const pathCommand = findExecutable("audio-subtitles");
  if (pathCommand) {
    return { command: pathCommand, argsPrefix: [] };
  }

  if (bundledScript) {
    const python = pythonInvocation();
    if (!python) {
      throw new Error(
        "VocalFlow includes its audio-subtitles script, but Python 3 was not found. Reinstall the app or install Python 3 and try again."
      );
    }
    return {
      command: python.command,
      argsPrefix: [...python.argsPrefix, bundledScript]
    };
  }

  throw new Error(
    "audio-subtitles was not found. Install the CLI with ./install.sh, or reinstall VocalFlow so the bundled audio-subtitles script is included."
  );
}

function createWindow(): void {
  const iconPath = desktopIconPath();
  const isMac = process.platform === "darwin";
  const window = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 980,
    minHeight: 640,
    title: appDisplayName,
    icon: iconPath,
    backgroundColor: "#0b0c10",
    ...(isMac
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 16, y: 16 }
        }
      : {
          autoHideMenuBar: true
        }),
    webPreferences: {
      preload: path.join(__dirname, "../preload/preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  const devServerUrl =
    process.env.VITE_DEV_SERVER_URL
    ?? process.argv
      .find((argument) => argument.startsWith("--dev-server-url="))
      ?.slice("--dev-server-url=".length);
  if (devServerUrl) {
    window.loadURL(devServerUrl);
    return;
  }
  window.loadFile(path.join(__dirname, "../renderer/index.html"));
}

app.whenReady().then(() => {
  app.setName(appDisplayName);
  if (process.platform === "darwin") {
    app.dock?.setIcon(nativeImage.createFromPath(desktopIconPath()));
  }
  process.env.PATH = [
    path.join(homedir(), ".local", "bin"),
    process.env.PATH ?? "",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin"
  ].join(path.delimiter);

  // The library loads after the window is up; see openOutputFolders.
  historyReady = openOutputFolders()
    .then(loadSavedHistory)
    .catch((error) => console.warn("[history] Failed to load the library:", error));
  loadUserSettings();
  try {
    roomQueue = loadRoomQueue(path.join(app.getPath("userData"), "room-queue.json"));
  } catch (error) {
    // Do not overwrite unreadable or newer-version state with an empty queue.
    roomQueueStorageError = "Saved room queue could not be read. Its file has been preserved.";
    console.warn("[room-queue] Failed to restore queue:", error);
  }
  // Requests from links that earlier Studios listed under the site's name ("www.bilibili.com") get
  // their video's title now.
  for (const item of roomQueue) {
    if (isHttpUrl(item.input) && titleIsPlaceholder(item.title, item.input)) {
      titleRoomQueueItemFromLink(item.id, item.input);
    }
  }
  // Auto-detect UVR before the renderer mounts so settings load with the
  // shadow folder already wired in. Failures are non-fatal and the
  // renderer can re-trigger detection from the Settings drawer.
  try {
    detectAndLinkUvr();
  } catch (error) {
    console.warn(
      `[separator] UVR auto-detect threw: ${error instanceof Error ? error.message : error}`
    );
  }
  registerMediaProtocol();
  registerBilibiliMediaHeaders();
  registerIpcHandlers();
  registerMediaPermissions();
  startWebApiServer();
  createWindow();

  app.on("activate", () => {
    // macOS keeps the process alive after the last window closes. The web API
    // powers browser/UI search + remote room, so bring it back if it was torn
    // down, then recreate the window.
    startWebApiServer();
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

/**
 * Whether Studio opens at login. Only the installed app can say or change it: a development run
 * would put Electron itself on the login list.
 */
function openAtLogin(): boolean | null {
  if (!app.isPackaged || (process.platform !== "darwin" && process.platform !== "win32")) {
    return null;
  }
  try {
    return app.getLoginItemSettings().openAtLogin;
  } catch {
    return null;
  }
}

async function tvLink(): Promise<TvLinkStatus> {
  return { ...(await tvLinkStatus()), openAtLogin: openAtLogin() };
}

app.on("window-all-closed", () => {
  for (const child of runningJobs.values()) {
    terminateChildProcess(child);
  }
  runningJobs.clear();

  // On macOS the app stays in the Dock; keep the web API listening so Vite UI
  // / remote room / HTTP search fallbacks don't die with "Failed to fetch".
  // Tear the server down only when the process is actually quitting.
  if (process.platform !== "darwin") {
    webApiServer?.close();
    webApiServer = null;
    app.quit();
  }
});

app.on("before-quit", () => {
  webApiServer?.close();
  webApiServer = null;
  // A model download does not outlive the app; what came so far is kept for the next try.
  for (const download of modelDownloads.values()) {
    download.canceled = true;
    download.child.kill();
  }
});

function registerMediaPermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const mediaTypes = "mediaTypes" in details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
    callback(permission === "media" && mediaTypes.includes("audio"));
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle("dialog:select-input", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openFile", "openDirectory"],
      filters: [
        { name: "Media", extensions: ["mp3", "wav", "m4a", "flac", "aac", "mp4", "mov", "mkv", "webm"] },
        { name: "All Files", extensions: ["*"] }
      ]
    });

    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  ipcMain.handle("dialog:select-output-dir", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openDirectory", "createDirectory"]
    });

    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  // Generic folder picker for Settings (e.g. UVR models folder). Distinct
  // from `select-output-dir` so we don't surface "create directory" UX
  // for read-only model folders.
  ipcMain.handle("dialog:select-folder", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openDirectory"]
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  ipcMain.handle("job:preview-command", (_event, options: JobOptions): CommandPreview => {
    return buildCommandPreview(options);
  });

  ipcMain.handle("job:run", async (event, jobId: string, options: JobOptions): Promise<JobResult> => {
    return runAudioWorkflowJob(jobId, options, (log) => event.sender.send("job:log", log));
  });

  ipcMain.handle("job:cancel", (_event, jobId: string) => {
    return cancelRunningJob(jobId);
  });

  ipcMain.handle("shell:open-path", async (_event, targetPath: string) => {
    if (!targetPath) {
      return;
    }
    await shell.openPath(targetPath);
  });

  ipcMain.handle("shell:open-external-url", async (_event, url: string) => {
    if (!isHttpUrl(url)) {
      throw new Error("Only http and https links can be opened.");
    }
    await shell.openExternal(url);
  });

  ipcMain.handle("file:read-text", async (_event, targetPath: string) => {
    const safePath = assertKnownReviewFile(targetPath, subtitleExtensions);
    return readFile(safePath, "utf-8");
  });

  ipcMain.handle("file:write-text", async (_event, targetPath: string, content: string) => {
    const safePath = assertKnownReviewFile(targetPath, subtitleExtensions);
    await writeFile(safePath, content, "utf-8");
  });

  ipcMain.handle("file:media-url", async (_event, targetPath: string) => {
    const safePath = assertKnownReviewFile(targetPath, mediaExtensions);
    return createMediaUrl(safePath);
  });

  ipcMain.handle("history:list", async () => {
    await historyReady;
    savedHistory = dedupeHistoryEntries(savedHistory.map(refreshHistoryEntry));
    writeHistoryFile();
    const history = historyWithBundledSamples();
    rebuildKnownReviewFiles(history);
    return history;
  });

  ipcMain.handle("history:remove", (_event, historyId: string) => {
    const history = removeHistoryById(historyId);
    return history;
  });

  ipcMain.handle("recording:list", (_event, sourceSongPackageId?: string) => {
    const recordings = loadRecordingIndex();
    return sourceSongPackageId
      ? recordings.filter((recording) => recording.sourceSongPackageId === sourceSongPackageId)
      : recordings;
  });

  ipcMain.handle("recording:media-url", (_event, targetPath: string) => {
    const safePath = assertKnownRecordingFile(targetPath);
    knownFilePaths.add(safePath);
    return createMediaUrl(safePath);
  });

  ipcMain.handle("recording:open-root", async () => {
    const rootDir = recordingRootDir();
    mkdirSync(rootDir, { recursive: true });
    const errorMessage = await shell.openPath(rootDir);
    if (errorMessage) {
      throw new Error(errorMessage);
    }
  });

  ipcMain.handle("recording:save-take", async (_event, request: SaveRecordingTakeRequest) => {
    return saveRecordingTake(request);
  });

  ipcMain.handle("recording:calibrate", async (_event, request: RecordingCalibrationRequest) => {
    return calibrateRecording(request);
  });

  ipcMain.handle("recording:update-mix", async (_event, request: UpdateRecordingMixRequest) => {
    return updateRecordingMix(request);
  });

  ipcMain.handle("recording:rename", (_event, request: RenameRecordingRequest) => {
    return renameRecording(request);
  });

  ipcMain.handle("recording:delete", (_event, recordingPackageId: string) => {
    return deleteRecording(recordingPackageId);
  });

  ipcMain.handle("youtube:search", (_event, query: string, appendKaraoke: boolean) => {
    return runYoutubeSearch(String(query ?? ""), Boolean(appendKaraoke));
  });

  ipcMain.handle("bilibili:search", (_event, query: string, appendKaraoke: boolean) => {
    return runBilibiliSearch(String(query ?? ""), Boolean(appendKaraoke));
  });

  ipcMain.handle("media:search", (_event, query: string, appendKaraoke: boolean, page: number) => {
    return runSourcesSearch(String(query ?? ""), Boolean(appendKaraoke), searchPage(page));
  });

  ipcMain.handle("artist:songs", (_event, query: string) => {
    return artistSongs(String(query ?? ""));
  });

  ipcMain.handle("tv:link", () => tvLink());
  ipcMain.handle("tv:mv-lyrics", (_event, mediaId: unknown) => mvLyrics(String(mediaId ?? "")));
  ipcMain.handle("lyrics:voice-pauses", async (_event, originalPath: unknown, backingPath: unknown) => {
    const files = [originalPath, backingPath].map((value) => (typeof value === "string" ? value : ""));
    if (!files.every((file) => file && mediaExtensions.has(path.extname(file).toLowerCase()) && existsSync(file))) {
      return null;
    }
    const ffmpeg = recordingFfmpegExecutable();
    return ffmpeg ? voicePausesFor(ffmpeg, files[0], files[1], path.join(app.getPath("userData"), "voice-pauses")) : null;
  });

  // With a browser profile chosen, the status reads its values (once per 10 minutes), so a profile
  // Studio cannot read says so instead of "signed in".
  const youtubeStatus = async () => {
    await refreshProfileRead(app.getPath("userData"), "youtube");
    return youtubeSignInStatus(app.getPath("userData"));
  };
  ipcMain.handle("youtube:status", () => youtubeStatus());
  // The separate sign-in, for someone who does not sign in with a profile of their own browser:
  // Google refuses windows inside an app, so it opens the person's own Chrome on a profile of
  // Studio's (youtubeSignIn.ts). Chosen, it replaces a browser profile picked before.
  ipcMain.handle("youtube:sign-in", () => {
    forgetProfile(app.getPath("userData"), "youtube");
    return signInToYoutube(app.getPath("userData"));
  });
  ipcMain.handle("youtube:cancel-sign-in", () => cancelYoutubeSignIn(app.getPath("userData")));
  ipcMain.handle("youtube:sign-out", () => signOutOfYoutube(app.getPath("userData")));

  ipcMain.handle("bilibili:status", () => bilibiliSignInStatus(app.getPath("userData")));
  ipcMain.handle("bilibili:sign-in", (event) => {
    forgetProfile(app.getPath("userData"), "bilibili");
    return signInToBilibili(app.getPath("userData"), BrowserWindow.fromWebContents(event.sender));
  });
  ipcMain.handle("bilibili:sign-out", () => signOutOfBilibili(app.getPath("userData")));

  // Signing in with a profile of the person's own browser (profileSignIn.ts).
  const accountStatus = (site: AccountSite) => (site === "youtube" ? youtubeStatus() : bilibiliSignInStatus(app.getPath("userData")));
  const accountSite = (value: unknown): AccountSite => {
    if (value !== "youtube" && value !== "bilibili") throw new Error("Unknown site.");
    return value;
  };
  ipcMain.handle("browser-profiles:list", () => listBrowserProfiles());
  ipcMain.handle("browser-profiles:use", (_event, site: unknown, browser: unknown, dir: unknown) => {
    const which = accountSite(site);
    const listed = listBrowserProfiles().profiles;
    if (!listed.some((profile) => profile.browser === browser && profile.dir === dir)) {
      throw new Error("That profile is not here.");
    }
    cancelProfileSignIn(which);
    chooseProfile(app.getPath("userData"), which, String(browser), String(dir));
    // Picked (again): read it now, and let macOS ask about the browser's key again if it was refused.
    forgetProfileRead(which, true);
    if (which === "bilibili") forgetBilibiliAnswer();
    return accountStatus(which);
  });
  ipcMain.handle("browser-profiles:sign-in", async (_event, site: unknown) => {
    const which = accountSite(site);
    await signInInProfile(app.getPath("userData"), which);
    forgetProfileRead(which);
    if (which === "bilibili") forgetBilibiliAnswer();
    return accountStatus(which);
  });
  // "Read again" after Studio could not read the profile's sign-in (the keychain said no).
  ipcMain.handle("browser-profiles:read-again", (_event, site: unknown) => {
    const which = accountSite(site);
    forgetProfileRead(which, true);
    if (which === "bilibili") forgetBilibiliAnswer();
    return accountStatus(which);
  });
  ipcMain.handle("browser-profiles:cancel", (_event, site: unknown) => {
    const which = accountSite(site);
    cancelProfileSignIn(which);
    return accountStatus(which);
  });
  ipcMain.handle("privacy:full-disk-access", async () => {
    if (process.platform === "darwin") await shell.openExternal(FULL_DISK_ACCESS_SETTINGS);
  });

  // The first-run setup's checks (SetupGuide in the renderer).
  ipcMain.handle("setup:reach", () => setupReach());
  ipcMain.handle("setup:youtube-check", async () => {
    // With a browser profile chosen, the try goes out with that profile's session, read now and
    // removed after, as a job does; otherwise with the separate sign-in's file, if any.
    const userData = app.getPath("userData");
    const fromProfile = chosenProfile(userData, "youtube") ? await profileCookieFile(userData, "youtube", "check").catch(() => null) : null;
    const cookies = chosenProfile(userData, "youtube") ? fromProfile : youtubeCookieFile(userData);
    try {
      const runtime = await prepareAudioRuntime(ytdlpSearchPlaceholderOptions(), () => {});
      if (!runtime.python) {
        return { ok: false, reason: "ytdlp_missing", detail: null, signedIn: Boolean(cookies) };
      }
      return await youtubeCheck({
        python: runtime.python,
        runtimeArgs: bundledYtdlpRuntimeArgs(runtime.python.command),
        env: runtime.env,
        cookies
      });
    } catch (error) {
      return { ok: false, reason: "unknown", detail: error instanceof Error ? error.message : String(error), signedIn: Boolean(cookies) };
    } finally {
      if (fromProfile) rmSync(fromProfile, { force: true });
    }
  });
  ipcMain.handle("setup:model-host", () =>
    modelHost(userSettings.hfEndpoint, (endpoint) => {
      userSettings = mergeUserSettings(userSettings, { hfEndpoint: endpoint });
      writeUserSettings();
    })
  );

  ipcMain.handle("lyrics-models:list", () => lyricsModelsStatus());
  ipcMain.handle("lyrics-models:choose", (_event, name: unknown) => chooseLyricsModel(name));
  ipcMain.handle("lyrics-models:cancel", (_event, name: unknown) => cancelLyricsModelDownload(name));

  ipcMain.handle("storage:status", () => storageStatus(defaultDesktopOutputRoot()));
  ipcMain.handle("storage:mv-limit", (_event, megabytes: number) => setMvCacheLimit(defaultDesktopOutputRoot(), megabytes));
  ipcMain.handle("storage:clear-tv-cache", () => clearTvCache(defaultDesktopOutputRoot()));

  ipcMain.handle("app:open-at-login", (_event, on: boolean): boolean | null => {
    if (openAtLogin() === null) {
      return null;
    }
    app.setLoginItemSettings({ openAtLogin: Boolean(on) });
    return openAtLogin();
  });

  ipcMain.handle("metadata:prefetch", (_event, input: string): Promise<UrlMetadataPreview | null> =>
    linkMetadata(String(input ?? "").trim())
  );

  // The Room's MV for a song whose package has no video: the song server's first (a saved MV, or
  // one lookup shared with the TV and the lyrics check), then a lookup of Studio's own.
  ipcMain.handle("stream:resolve", async (_event, input: string, mediaId?: unknown): Promise<string | null> => {
    const trimmed = String(input ?? "").trim();
    if (!trimmed || !isHttpUrl(trimmed)) {
      return null;
    }
    if (typeof mediaId === "string" && mediaId) {
      const kept = await songServerMv(mediaId);
      if (kept) {
        return kept;
      }
    }
    try {
      const runtime = await prepareAudioRuntime(ytdlpSearchPlaceholderOptions(), () => {});
      if (!runtime.python) {
        return null;
      }
      return await resolveDirectStreamUrl(trimmed, runtime.python, runtime.env);
    } catch {
      return null;
    }
  });

  ipcMain.handle("room:status", () => roomStatus());

  ipcMain.handle("room:enqueue", (_event, input: string, title: string, requestedBy: string, historyId?: string) => {
    return enqueueRoomSong(input, title, requestedBy, historyId);
  });

  ipcMain.handle("room:move-item", (_event, itemId: string, toIndex: number) => {
    return moveRoomQueueItem(itemId, toIndex);
  });

  ipcMain.handle("room:retry-item", (_event, itemId: string) => {
    return retryRoomQueueItem(itemId);
  });

  ipcMain.handle("room:sing-item", (_event, itemId: string | null) => {
    return singRoomQueueItem(itemId);
  });

  ipcMain.handle("room:start-item", (_event, itemId: string) => {
    return startRoomQueueItem(itemId);
  });

  ipcMain.handle("room:finish-item", (_event, itemId: string, status: RoomQueueItem["status"], resultHistoryId?: string | null, error?: string | null) => {
    return finishRoomQueueItem(itemId, status, resultHistoryId, error);
  });

  ipcMain.handle("room:remove-item", (_event, itemId: string) => {
    return removeRoomQueueItem(itemId);
  });

  ipcMain.handle("room:clear", () => clearRoomQueue());

  ipcMain.handle("app:get-locale", () => {
    try {
      return app.getLocale();
    } catch {
      return "en-US";
    }
  });

  ipcMain.handle("settings:get", () => userSettings);

  ipcMain.handle("settings:set", (_event, patch: Partial<UserSettings>): UserSettings => {
    userSettings = mergeUserSettings(userSettings, patch);
    writeUserSettings();
    return userSettings;
  });

  // Re-run UVR detection on demand so the user can hit "Re-detect" in
  // Settings after installing UVR / downloading new models without
  // restarting the desktop app.
  ipcMain.handle("audio:detect-uvr", () => detectAndLinkUvr());
}

function loadUserSettings(): void {
  try {
    if (!existsSync(userSettingsFilePath())) {
      userSettings = { ...DEFAULT_USER_SETTINGS, searchSources: defaultSearchSources() };
      return;
    }
    const raw = readFileSync(userSettingsFilePath(), "utf-8");
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    userSettings = mergeUserSettings({ ...DEFAULT_USER_SETTINGS, searchSources: defaultSearchSources() }, parsed);
    // Persist back if `mergeUserSettings` rejected any field (malformed
    // hfToken / hfEndpoint, etc.). Otherwise the bad on-disk value stays
    // forever, and a future code change that doesn't sanitize on load
    // would re-poison `userSettings`.
    const cleanedSerialized = JSON.stringify(userSettings, null, 2);
    if (JSON.stringify(parsed, null, 2) !== cleanedSerialized) {
      writeUserSettings();
    }
  } catch {
    userSettings = { ...DEFAULT_USER_SETTINGS };
  }
}

/**
 * Detect Ultimate Vocal Remover on the host, materialise a flat shadow
 * folder of its model weights, and (when the user hasn't picked their
 * own folder) point `separatorModelDir` at it. Always returns the
 * detection payload so the renderer can render an "auto-linked from
 * UVR" badge or surface a one-shot info notification on first launch.
 *
 * Safe to call repeatedly (idempotent); used both on app boot and from
 * the manual "Re-detect UVR" button in Settings.
 */
function detectAndLinkUvr(): UvrDetectionPayload {
  const targetDir = vocalflowManagedSeparatorDir(app.getPath("userData"));
  // Always prune obvious garbage (partial downloads from a killed
  // audio-separator run) before resyncing — they would otherwise still
  // be picked up as "real" model files and trigger PytorchStreamReader
  // errors at load time. Non-symlink files >= 5 MB are kept; symlinks
  // are never touched here.
  try {
    const purged = cleanupCorruptDownloads(targetDir);
    if (purged > 0) {
      console.warn(
        `[separator] Pruned ${purged} suspected partial download(s) from ${targetDir}`
      );
    }
  } catch (error) {
    console.warn(
      `[separator] Failed to prune ${targetDir}: ${error instanceof Error ? error.message : error}`
    );
  }

  // Layer 1: a system UVR install (zero-config for users who already
  // have Ultimate Vocal Remover).
  const uvrRoot = detectUvrModelsRoot();
  let linkedDir: string | null = null;
  let modelCount = 0;
  let newlyLinked = 0;
  if (uvrRoot) {
    try {
      const result = syncUvrShadowFolder(uvrRoot, targetDir);
      linkedDir = result.targetDir;
      modelCount = result.modelCount;
      newlyLinked = result.newlyLinked;
    } catch (error) {
      console.warn(
        `[separator] Failed to mirror UVR models from ${uvrRoot}: ${error instanceof Error ? error.message : error}`
      );
    }
  }

  // Layer 2: bundled fallback models from `vendor/separator-models/`,
  // populated by `apps/desktop/scripts/fetch-bundled-models.sh` before
  // `electron-builder` runs. This is what makes the desktop work
  // out-of-box for users on networks where huggingface.co is unreachable
  // AND who haven't installed UVR. When the maintainer hasn't run the
  // fetch script (typical for `pnpm dev`), the helper returns null and
  // this layer no-ops — the existing UVR-or-HF flow is preserved.
  const bundleDir = bundledSeparatorModelsDir({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  });
  if (bundleDir) {
    try {
      const seeded = seedBundledSeparator(bundleDir, targetDir);
      if (seeded > 0) {
        console.log(`[separator] Seeded ${seeded} bundled model(s) into ${targetDir}`);
        newlyLinked += seeded;
      }
    } catch (error) {
      console.warn(
        `[separator] Failed to seed bundled models from ${bundleDir}: ${error instanceof Error ? error.message : error}`
      );
    }
  }

  // Recount once after both layers ran (UVR sync may have populated
  // the count, bundled seed may have added more) so the renderer badge
  // reflects the merged total.
  if (existsSync(targetDir)) {
    try {
      modelCount = readdirSync(targetDir).filter((name) =>
        /\.(onnx|pth|ckpt)$/i.test(name)
      ).length;
      if (!linkedDir && modelCount > 0) {
        linkedDir = targetDir;
      }
    } catch {
      // Best-effort recount.
    }
  }

  let appliedToSettings = false;
  if (
    linkedDir &&
    (userSettings.separatorModelDir === null || userSettings.separatorModelDir === linkedDir)
  ) {
    if (userSettings.separatorModelDir !== linkedDir) {
      userSettings = { ...userSettings, separatorModelDir: linkedDir };
      writeUserSettings();
    }
    appliedToSettings = true;
  }

  return {
    uvrRoot,
    linkedDir,
    modelCount,
    newlyLinked,
    appliedToSettings,
    currentSeparatorModelDir: userSettings.separatorModelDir,
    preferredModel: userSettings.separatorModelDir
      ? pickPreferredSeparatorModel(userSettings.separatorModelDir)
      : null,
    keepBackingAvailable: keepBackingModelIn(userSettings.separatorModelDir) !== null
  };
}

/**
 * Resolve the writable Hugging Face cache directory used for optional models.
 * The default model is read directly from `whisper-models/`; this cache only
 * receives models the user explicitly selects later.
 */
let cachedHfHomeDir: string | null | undefined;
function ensureHfHomeDir(): string | null {
  if (cachedHfHomeDir !== undefined) {
    return cachedHfHomeDir;
  }
  const target = path.join(app.getPath("userData"), "hf-cache");
  try {
    mkdirSync(target, { recursive: true });
  } catch {
    cachedHfHomeDir = null;
    return null;
  }

  cachedHfHomeDir = target;
  return target;
}

/** Downloads of recognition models under way, by model. */
const modelDownloads = new Map<LyricsModelName, { child: ReturnType<typeof spawn>; chooseWhenDone: boolean; canceled: boolean }>();
/** Why the last download of a model stopped, when it failed; cleared by the next try. */
const modelDownloadErrors = new Map<LyricsModelName, string>();
/** Whether this computer and runtime can run Qwen3-ASR; asked once, it does not change while the app runs. */
let textModelRuns: boolean | null = null;

function textModelRunsHereNow(): boolean {
  if (textModelRuns === null) {
    const python = bundledPythonInvocation();
    textModelRuns = textModelRunsHere(python ? path.dirname(path.dirname(python.command)) : null);
  }
  return textModelRuns;
}

/** The models Settings offers on this computer: Qwen3-ASR only where it can run. */
function lyricsModelsHere(): typeof LYRICS_MODELS {
  return LYRICS_MODELS.filter((model) => !isTextOnlyModel(model.name) || textModelRunsHereNow());
}

function lyricsModelPlaceHere(name: LyricsModelName): "bundled" | "downloaded" | null {
  if (isTextOnlyModel(name) && !textModelRunsHereNow()) {
    return null;
  }
  const bundled = bundledWhisperModelsDir({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath });
  return lyricsModelPlace(name, bundled, ensureHfHomeDir());
}

/**
 * The model a job recognises lyrics with: the one the job asks for, else the one chosen in
 * Settings, as long as it is on this computer and runs here; otherwise the bundled one. A job never
 * fetches a model (the "download and use" rule): fetching is a step the person takes in Settings.
 */
function lyricsModelForJob(requested?: string): LyricsModelName {
  for (const name of [requested?.trim(), userSettings.lyricsModel]) {
    if (isLyricsModelName(name) && lyricsModelPlaceHere(name) !== null) {
      return name;
    }
  }
  return "small";
}

/**
 * What the script is given for a job's lyrics model: the Whisper model (`--model`), and for
 * Qwen3-ASR its folder (`--lyrics-text-model`), with Whisper small for the times.
 */
function lyricsModelArgs(requested?: string): { whisper: string; textModel: string | null } {
  const name = lyricsModelForJob(requested);
  if (!isTextOnlyModel(name)) {
    return { whisper: name, textModel: null };
  }
  return { whisper: "small", textModel: downloadedModelFolder(name, ensureHfHomeDir()) };
}

function lyricsModelsStatus(): LyricsModelsStatus {
  const hfHome = ensureHfHomeDir();
  return {
    chosen: lyricsModelForJob(),
    models: lyricsModelsHere().map(({ name, sizeMb }) => {
      const downloading = modelDownloads.has(name);
      const total = downloadSize(name);
      return {
        name,
        sizeMb,
        where: downloading ? null : lyricsModelPlaceHere(name),
        downloading: downloading ? { received: hfHome ? Math.min(bytesFetched(hfHome, name), total) : 0, total } : null,
        error: modelDownloadErrors.get(name) ?? null
      };
    })
  };
}

/** Chooses a model for new songs; one that is not on this computer is downloaded first and chosen when it is. */
function chooseLyricsModel(name: unknown): LyricsModelsStatus {
  if (!isLyricsModelName(name) || !lyricsModelsHere().some((model) => model.name === name)) {
    return lyricsModelsStatus();
  }
  // The last model asked for is the one chosen; a download of another one goes on without it.
  for (const [other, download] of modelDownloads) {
    download.chooseWhenDone = other === name;
  }
  if (lyricsModelPlaceHere(name) !== null) {
    userSettings = mergeUserSettings(userSettings, { lyricsModel: name });
    writeUserSettings();
  } else if (!modelDownloads.has(name)) {
    startModelDownload(name);
  }
  return lyricsModelsStatus();
}

function cancelLyricsModelDownload(name: unknown): LyricsModelsStatus {
  const download = isLyricsModelName(name) ? modelDownloads.get(name) : undefined;
  if (download) {
    download.canceled = true;
    download.child.kill();
  }
  return lyricsModelsStatus();
}

/**
 * Fetches a model into the app's Hugging Face cache with the bundled Python, the same cache a job
 * loads it from: a Whisper model through faster-whisper, Qwen3-ASR as the repository's files. The
 * mirror and token set under Advanced apply. Files already fetched are kept; a file that was half
 * way when the download stopped starts over (huggingface_hub 2.x does not resume one), and its
 * leftover is removed.
 */
function startModelDownload(name: LyricsModelName): void {
  const repo = LYRICS_MODELS.find((model) => model.name === name)?.repo;
  const python = bundledPythonInvocation() ?? pythonInvocation();
  const hfHome = ensureHfHomeDir();
  if (!repo || !python || !hfHome) {
    modelDownloadErrors.set(name, !python ? "Python was not found." : "No folder to download into.");
    return;
  }
  modelDownloadErrors.delete(name);
  removePartialDownloads(hfHome, name);
  const env: NodeJS.ProcessEnv = withHuggingFaceEnv({
    ...process.env,
    PYTHONNOUSERSITE: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    HF_HUB_DISABLE_TELEMETRY: "1",
    // Over Xet a large file stays empty until its last byte has come, so Settings would show 0%
    // for minutes; over plain HTTP it grows as it arrives (measured 2026-12-11, about 11 MB/s
    // either way). Mirrors serve plain HTTP only.
    HF_HUB_DISABLE_XET: "1"
  });
  delete env.HF_HUB_OFFLINE;
  const code = isTextOnlyModel(name)
    ? "import sys\nfrom huggingface_hub import snapshot_download\nsnapshot_download(sys.argv[1])\n"
    : "import sys\nfrom faster_whisper.utils import download_model\ndownload_model(sys.argv[1])\n";
  const child = spawn(python.command, [...python.argsPrefix, "-c", code, repo], { env, stdio: ["ignore", "ignore", "pipe"] });
  const download = { child, chooseWhenDone: true, canceled: false };
  modelDownloads.set(name, download);
  let tail = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    tail = (tail + chunk.toString("utf-8")).slice(-4000);
  });
  let ended = false;
  const end = (failure: string | null) => {
    if (ended) return;
    ended = true;
    modelDownloads.delete(name);
    removePartialDownloads(hfHome, name);
    if (lyricsModelPlaceHere(name) !== null) {
      if (download.chooseWhenDone) {
        userSettings = mergeUserSettings(userSettings, { lyricsModel: name });
        writeUserSettings();
      }
    } else if (!download.canceled) {
      const lastLine = tail.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop() ?? "";
      modelDownloadErrors.set(name, (failure ?? lastLine).slice(0, 240) || "The download stopped.");
    }
  };
  child.on("error", (error) => end(error.message));
  child.on("close", () => end(null));
}

function writeUserSettings(): void {
  try {
    mkdirSync(path.dirname(userSettingsFilePath()), { recursive: true });
    writeFileSync(userSettingsFilePath(), JSON.stringify(userSettings, null, 2), "utf-8");
  } catch (error) {
    console.warn(`[settings] Failed to persist settings: ${error instanceof Error ? error.message : error}`);
  }
}

function userSettingsFilePath(): string {
  return path.join(app.getPath("userData"), "settings.json");
}

/**
 * The sources of a first start. YouTube cannot be reached from mainland China without help, and a
 * search that waits for it is slow, so there Bilibili is asked alone until the user adds YouTube.
 */
function defaultSearchSources(): MediaSearchSource[] {
  let region = "";
  try {
    region = app.getLocaleCountryCode();
  } catch {
    region = "";
  }
  return region.toUpperCase() === "CN" ? ["bilibili"] : ["youtube", "bilibili"];
}

function mergeUserSettings(current: UserSettings, patch: Partial<UserSettings> | null | undefined): UserSettings {
  if (!patch || typeof patch !== "object") {
    return current;
  }
  const next: UserSettings = { ...current };
  if ("locale" in patch) {
    const locale = patch.locale;
    next.locale = locale === "en" || locale === "zh" || locale === null ? locale : current.locale;
  }
  if ("themeMode" in patch) {
    const themeMode = patch.themeMode;
    next.themeMode = themeMode === "system" || themeMode === "light" || themeMode === "dark" ? themeMode : current.themeMode;
  }
  if ("accentColor" in patch) {
    const accentColor = patch.accentColor;
    next.accentColor = normalizeAccentColor(accentColor ?? current.accentColor);
  }
  if ("hfToken" in patch) {
    const token = patch.hfToken;
    if (token === null) {
      next.hfToken = null;
    } else if (typeof token === "string") {
      const trimmed = token.trim();
      // HuggingFace tokens always start with `hf_` followed by 20+
      // alphanumerics. Reject anything else: it's a hard requirement of
      // the HF Hub API, and accepting a malformed value (e.g. a shell
      // command the user pasted from the "Copy setup command" toast by
      // mistake — the field is `type=password` so it isn't visible) would
      // poison every downstream subprocess via `HF_TOKEN` until the user
      // notices and clears it manually. Silent rejection keeps the field
      // empty so the user re-paste a real token.
      if (trimmed.length === 0) {
        next.hfToken = null;
      } else if (/^hf_[A-Za-z0-9_]{20,}$/.test(trimmed)) {
        next.hfToken = trimmed;
      } else {
        next.hfToken = null;
      }
    }
  }
  if ("hfEndpoint" in patch) {
    const endpoint = patch.hfEndpoint;
    if (endpoint === null) {
      next.hfEndpoint = null;
    } else if (typeof endpoint === "string") {
      const trimmed = endpoint.trim().replace(/\/+$/, "");
      // Only accept http(s) URLs; silently drop anything else so a bad
      // paste can't poison the env var (which would break every model
      // download until the user manually clears it).
      next.hfEndpoint = /^https?:\/\//i.test(trimmed) ? trimmed : null;
    }
  }
  if ("separatorModelDir" in patch) {
    const dir = patch.separatorModelDir;
    if (dir === null) {
      next.separatorModelDir = null;
    } else if (typeof dir === "string") {
      const trimmed = dir.trim();
      next.separatorModelDir = trimmed.length > 0 ? trimmed : null;
    }
  }
  if ("searchSources" in patch) {
    // An empty or unknown choice keeps the current one: a search needs somewhere to look.
    next.searchSources = normalizeSearchSources(patch.searchSources, current.searchSources);
  }
  if ("homeLook" in patch) {
    next.homeLook = normalizeHomeLook(patch.homeLook);
  }
  if ("lyricsCatalogue" in patch) {
    next.lyricsCatalogue = patch.lyricsCatalogue !== false;
  }
  if ("keepBackingVocals" in patch) {
    next.keepBackingVocals = patch.keepBackingVocals === true;
  }
  if ("lyricsModel" in patch && isLyricsModelName(patch.lyricsModel)) {
    next.lyricsModel = patch.lyricsModel;
  }
  if ("setupVersion" in patch && Number.isInteger(patch.setupVersion) && (patch.setupVersion as number) >= 0) {
    next.setupVersion = patch.setupVersion as number;
  }
  return next;
}

function broadcastJobProgress(event: JobProgressStage): void {
  for (const window of BrowserWindow.getAllWindows()) {
    try {
      if (!window.isDestroyed()) {
        window.webContents.send("job:progress", event);
      }
    } catch {
      // Ignore detached renderer windows.
    }
  }
  for (const sender of jobProgressClients) {
    try {
      if (!sender.isDestroyed()) {
        sender.send("job:progress", event);
      }
    } catch {
      // Ignore.
    }
  }
}

// Re-export so D-01 can drive structured stage events from the job runner.
export { broadcastJobProgress };

function broadcastJobFailed(event: JobFailedEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    try {
      if (!window.isDestroyed()) {
        window.webContents.send("job:failed", event);
      }
    } catch {
      // Ignore detached renderer windows.
    }
  }
}

/**
 * Unified event channel that carries the full {@link JobEvent} union
 * (queued / stage / log / succeeded / failed). Existing dedicated channels
 * (`job:progress`, `job:failed`) keep working for backward compatibility,
 * but new subscribers (notification toaster, status bar, future state
 * store) should prefer this single subscription.
 */
function broadcastJobEvent(event: JobEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    try {
      if (!window.isDestroyed()) {
        window.webContents.send("job:event", event);
      }
    } catch {
      // Ignore detached renderer windows.
    }
  }
}

function parseProgressEvent(jobId: string, rawLine: string): JobProgressStage | null {
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return null;
  }
  try {
    const value = JSON.parse(trimmed) as Record<string, unknown>;
    if (value.event !== "stage") {
      return null;
    }
    const name = typeof value.name === "string" ? value.name : null;
    const progress = typeof value.progress === "number" ? value.progress : -1;
    if (!name) {
      return null;
    }
    return {
      jobId,
      name,
      progress,
      message: typeof value.message === "string" ? value.message : undefined,
      etaSec: typeof value.etaSec === "number" ? value.etaSec : null,
      done: value.done === true,
      failed: value.failed === true
    };
  } catch {
    return null;
  }
}

/** Maximum number of stderr lines kept per job for failure classification. */
const STDERR_TAIL_MAX_LINES = 40;

async function runAudioWorkflowJob(jobId: string, options: JobOptions, emitLog: (log: { jobId: string; stream: "stdout" | "stderr"; chunk: string }) => void): Promise<JobResult> {
  if (workflowBusy) throw new Error("Another song is being prepared. Wait for it to finish or cancel it first.");
  workflowBusy = true;
  try {
    return await executeAudioWorkflowJob(jobId, options, emitLog);
  } finally {
    workflowBusy = false;
  }
}

async function executeAudioWorkflowJob(jobId: string, options: JobOptions, emitLog: (log: { jobId: string; stream: "stdout" | "stderr"; chunk: string }) => void): Promise<JobResult> {
  // The model that will really be used, so the package's manifest names it.
  const jobOptions = withDefaultDesktopOutputDir(withAutomaticLocalFallback({ ...options, model: lyricsModelForJob(options.model) }), jobId);
  const retries = new JobRetryStore(path.join(app.getPath("userData"), "job-retries.json"));
  const retry = retries.begin(jobOptions);
  jobOptions.outputDir = retry.outputDir;
  if (retry.resumed) emitLog({ jobId, stream: "stderr", chunk: "[recovery] Reusing the previous attempt directory; completed stages will be validated before reuse.\n" });
  const runtime = await prepareAudioRuntime(jobOptions, (chunk) => {
    emitLog({ jobId, stream: "stderr", chunk });
  });
  const profileCookies = await jobProfileCookies(jobOptions, jobId, (chunk) => emitLog({ jobId, stream: "stderr", chunk }));
  const forgetProfileCookies = () => {
    if (profileCookies) rmSync(profileCookies, { force: true });
  };
  const preview = buildCommandPreview(jobOptions, runtime, profileCookies);
  const startedAtMs = Date.now();

  broadcastJobEvent({
    kind: "queued",
    jobId,
    input: jobOptions.input,
    createdAt: startedAtMs,
    options: jobOptions
  });

  return new Promise((resolve, reject) => {
    const child = spawn(preview.command, preview.args, {
      env: runtime.env,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });

    runningJobs.set(jobId, child);

    let output = "";
    let stderrBuffer = "";
    const stderrTail: string[] = [];
    const parseState: RawParseState = createParseState();
    let separationComplete = false;

    const pushStderrLine = (line: string): void => {
      if (!line) {
        return;
      }
      stderrTail.push(line);
      if (stderrTail.length > STDERR_TAIL_MAX_LINES) {
        stderrTail.splice(0, stderrTail.length - STDERR_TAIL_MAX_LINES);
      }
    };

    const emitStageFromEnvelope = (event: JobProgressStage): void => {
      if (event.name === "separate" && event.done) separationComplete = !event.failed;
      const mappedStage = mapScriptStage(event.name);
      if (!mappedStage) {
        return;
      }
      if (parseState.currentScriptStage !== event.name) {
        parseState.currentScriptStage = event.name;
        parseState.ffmpeg = {};
      }
      parseState.currentStage = mappedStage;
      const progress = event.failed
        ? -1
        : event.done
          ? 1
          : event.progress >= 0
            ? Math.min(event.progress, 1)
            : -1;
      broadcastJobEvent({
        kind: "stage",
        jobId,
        stage: mappedStage,
        progress,
        etaSec: event.etaSec ?? null,
        message: event.message ?? (event.done ? `${event.name} · done` : event.name),
        failed: event.failed === true
      });
    };

    const emitStageFromRawLine = (rawLine: string): boolean => {
      const result = parseRawProgressLine(rawLine, parseState);
      if (result.type === "passthrough") {
        return false;
      }
      if (result.type === "consumed") {
        return true;
      }
      if (shouldEmitRaw(result.data, parseState, Date.now())) {
        broadcastJobEvent({
          kind: "stage",
          jobId,
          stage: result.data.stage,
          progress: result.data.progress,
          etaSec: result.data.etaSec ?? null,
          message: result.data.message
        });
      }
      return true;
    };

    const emitFailure = (exitCode: number | null, signal: NodeJS.Signals | null): JobFailedEvent["reason"] => {
      const tail = stderrTail.join("\n");
      const classified = classifyError(tail, exitCode, signal);
      const failedEvent: JobFailedEvent = {
        kind: "failed",
        jobId,
        reason: classified.reason,
        durationMs: Date.now() - startedAtMs,
        logsTail: [...stderrTail]
      };
      if (classified.hint) {
        failedEvent.hint = classified.hint;
      }
      broadcastJobFailed(failedEvent);
      broadcastJobEvent(failedEvent);
      return classified.reason;
    };

    child.stdout.on("data", (buffer: Buffer) => {
      const chunk = buffer.toString();
      output += chunk;
      emitLog({ jobId, stream: "stdout", chunk });
    });

    child.stderr.on("data", (buffer: Buffer) => {
      const chunk = buffer.toString();
      output += chunk;
      stderrBuffer += chunk;
      const newlineIndex = stderrBuffer.lastIndexOf("\n");
      if (newlineIndex < 0) {
        return;
      }
      const completeLines = stderrBuffer.slice(0, newlineIndex);
      stderrBuffer = stderrBuffer.slice(newlineIndex + 1);
      let logCarry = "";
      for (const rawLine of completeLines.split("\n")) {
        const event = parseProgressEvent(jobId, rawLine);
        if (event) {
          if (logCarry) {
            emitLog({ jobId, stream: "stderr", chunk: logCarry });
            logCarry = "";
          }
          broadcastJobProgress(event);
          emitStageFromEnvelope(event);
          continue;
        }
        if (emitStageFromRawLine(rawLine)) {
          // Raw progress line consumed; suppress noisy log forwarding so the
          // renderer's log pane doesn't drown in yt-dlp / ffmpeg lines.
          continue;
        }
        pushStderrLine(rawLine);
        logCarry += `${rawLine}\n`;
      }
      if (logCarry) {
        emitLog({ jobId, stream: "stderr", chunk: logCarry });
      }
    });

    child.on("error", (error) => {
      runningJobs.delete(jobId);
      forgetProfileCookies();
      pushStderrLine(`spawn error: ${error.message}`);
      emitFailure(null, null);
      reject(new Error(formatSpawnError(error, preview.command)));
    });

    child.on("close", (exitCode, signal) => {
      runningJobs.delete(jobId);
      forgetProfileCookies();
      if (stderrBuffer.length > 0) {
        const event = parseProgressEvent(jobId, stderrBuffer);
        if (event) {
          broadcastJobProgress(event);
          emitStageFromEnvelope(event);
        } else if (!emitStageFromRawLine(stderrBuffer)) {
          emitLog({ jobId, stream: "stderr", chunk: stderrBuffer });
          pushStderrLine(stderrBuffer);
        }
        stderrBuffer = "";
      }
      const success = exitCode === 0 && signal === null;
      if (success) {
        try { retries.complete(jobOptions); }
        catch (error) { console.warn("[recovery] Could not clear successful retry journal entry:", error); }
      }
      const rawParsed = { ...parseGeneratedOutput(output), outputDir: jobOptions.outputDir };
      const parsed = success ? simplifyKaraokeOutput(jobOptions, rawParsed, startedAtMs) : rawParsed;
      // Why it failed, for whoever asked for the job over the local API (the TV's song server
      // says it on the phones); the window gets the same reason through the failed event.
      const errorReason = success ? null : emitFailure(exitCode, signal);
      let historyEntry = success ? createSavedHistoryEntry(jobId, jobOptions, parsed, startedAtMs) : null;
      const discovered = historyEntry ? null : discoverAssets(jobOptions, parsed, startedAtMs);
      const fallbackAssets = discovered?.assets ?? [];
      if (!success) {
        const playable = partialPlaybackAssets(fallbackAssets.filter((asset) => {
          try { return statSync(asset.path).isFile() && statSync(asset.path).size > 0; }
          catch { return false; }
        }), { karaoke: jobOptions.workflowMode === "karaoke", separationComplete, exitCode, signal });
        if (playable.length) {
          historyEntry = {
            id: jobId, input: jobOptions.input.trim(), workflowMode: jobOptions.workflowMode,
            createdAt: new Date().toISOString(), outputDir: jobOptions.outputDir,
            generatedFiles: playable.map((asset) => asset.path), assets: playable,
            sourceUrl: sourceUrlForInput(jobOptions.input), primarySubtitle: null,
            primaryMedia: playable.find((asset) => asset.role === "backing")!.path,
            playbackBundle: buildPlaybackBundle(jobOptions, playable), preparationStatus: "audio_only"
          };
          registerHistoryAccess(historyEntry);
          emitLog({ jobId, stream: "stderr", chunk: "[recovery] Backing audio was saved to the library. Lyrics preparation remains incomplete; retry is still available.\n" });
        }
      }
      if (historyEntry) {
        historyEntry = saveHistoryEntry(historyEntry);
      }
      if (success && historyEntry) {
        try {
          const sourceKey = derivePackageSourceKey(historyEntry);
          const manifest = buildPackageManifest({
            packageId: historyEntry.id,
            sourceKey,
            options: jobOptions,
            historyEntry,
            startedAtMs,
            completedAtMs: Date.now()
          });
          writePackageManifest(historyEntry.outputDir, manifest);
        } catch (error) {
          // Manifest write failures must NEVER mask a successful job — the
          // renderer can still hydrate from history.json. Surface a warning
          // so the issue is visible without breaking the user-facing flow.
          const reason = error instanceof Error ? error.message : String(error);
          emitLog({ jobId, stream: "stderr", chunk: `[manifest] write failed: ${reason}\n` });
        }
        broadcastJobEvent({
          kind: "succeeded",
          jobId,
          packageId: historyEntry.id,
          durationMs: Date.now() - startedAtMs,
          historyEntry
        });
      }
      resolve({
        jobId,
        exitCode,
        signal,
        outputDir: parsed.outputDir ?? jobOptions.outputDir,
        generatedFiles: parsed.generatedFiles,
        assets: historyEntry?.assets ?? fallbackAssets,
        sourceUrl: historyEntry?.sourceUrl ?? sourceUrlForInput(jobOptions.input),
        primarySubtitle: historyEntry?.primarySubtitle ?? null,
        primaryMedia: historyEntry?.primaryMedia ?? null,
        playbackBundle: historyEntry?.playbackBundle ?? buildPlaybackBundle(jobOptions, fallbackAssets),
        historyEntry,
        errorReason
      });
    });
  });
}

function cancelRunningJob(jobId: string): boolean {
  const child = runningJobs.get(jobId);
  if (!child) {
    return false;
  }
  terminateChildProcess(child);
  runningJobs.delete(jobId);
  return true;
}

function terminateChildProcess(child: ChildProcessByStdio<null, Readable, Readable>): void {
  if (!child.pid) {
    child.kill("SIGTERM");
    return;
  }

  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    killer.on("error", () => child.kill("SIGTERM"));
    return;
  }

  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

function startWebApiServer(): void {
  if (webApiServer?.listening) {
    return;
  }
  if (webApiServer) {
    webApiServer.removeAllListeners();
    try {
      webApiServer.close();
    } catch {
      // already closed
    }
    webApiServer = null;
  }

  webApiServer = createServer((request, response) => {
    void handleWebApiRequest(request, response);
  });

  webApiServer.on("error", (error) => {
    console.warn(`[web-api] Unable to start ${webApiOrigin}: ${error.message}`);
  });

  webApiServer.listen(webApiPort, webApiHost, () => {
    console.log(`[web-api] Listening on ${webApiOrigin}; remote room ${roomStatus().remoteUrl}`);
  });
}

function primaryLanAddress(): string {
  for (const nets of Object.values(networkInterfaces())) {
    for (const net of nets ?? []) {
      if (net.family === "IPv4" && !net.internal) {
        return net.address;
      }
    }
  }
  return webApiLocalHost;
}

function roomStatus(): RoomStatus {
  const base = `http://${primaryLanAddress()}:${webApiPort}`;
  return {
    token: roomToken,
    remoteUrl: `${base}/remote?token=${encodeURIComponent(roomToken)}`,
    localUrl: `${webApiOrigin}/remote?token=${encodeURIComponent(roomToken)}`,
    queue: roomQueue,
    nowPlaying: roomNowPlaying
  };
}

function isLocalRequest(request: IncomingMessage): boolean {
  const address = request.socket.remoteAddress ?? "";
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function roomTokenFromRequest(request: IncomingMessage, url: URL, body?: { token?: string }): string {
  const header = request.headers["x-vocalflow-room-token"];
  return (
    (Array.isArray(header) ? header[0] : header) ??
    body?.token ??
    url.searchParams.get("token") ??
    ""
  );
}

function assertRoomAccess(request: IncomingMessage, url: URL, body?: { token?: string }): void {
  if (isLocalRequest(request)) {
    return;
  }
  if (roomTokenFromRequest(request, url, body) !== roomToken) {
    throw new Error("Invalid room token.");
  }
}

/** Waiting to be made, being made, or made and waiting to be sung: a request still on the list. */
function isOpenRequest(entry: RoomQueueItem): boolean {
  return entry.status === "queued" || entry.status === "running" || entry.status === "ready";
}

function enqueueRoomSong(input: string, title: string, requestedBy: string, historyId?: string | null): RoomStatus & { alreadyQueued?: boolean } {
  const safeInput = input.trim();
  if (!safeInput) {
    throw new Error("Song URL or input is required.");
  }
  // A song that is on the list (waiting, being made, or ready) is not put on it a second time; the
  // caller is told so. One that failed, or has been sung, can be asked for again.
  const wanted = normalizeSourceUrl(safeInput);
  const library = historyId?.trim() || null;
  if (roomQueue.some((entry) =>
    isOpenRequest(entry) &&
    (normalizeSourceUrl(entry.input) === wanted || (library !== null && entry.resultHistoryId === library))
  )) {
    return { ...roomStatus(), alreadyQueued: true };
  }
  // A link without a title of its own (typed on Home, pasted on the phone page, which sends the link
  // as its title) shows its id until the video's title comes.
  const untitled = !library && titleIsPlaceholder(title, safeInput);
  const safeTitle = untitled || !title.trim() ? placeholderTitle(safeInput) : title.trim();
  const itemId = randomUUID();
  commitRoomQueue([
    ...roomQueue,
    {
      id: itemId,
      input: safeInput,
      title: safeTitle,
      requestedBy: requestedBy.trim() || "Guest",
      createdAt: new Date().toISOString(),
      // A song from the library needs no making.
      status: library ? "ready" : "queued",
      resultHistoryId: library,
      error: null
    }
  ]);
  broadcastRoomStatus();
  if (untitled && isHttpUrl(safeInput)) {
    titleRoomQueueItemFromLink(itemId, safeInput);
  }
  return roomStatus();
}

function moveRoomQueueItem(itemId: string, toIndex: number): RoomStatus {
  const from = roomQueue.findIndex((entry) => entry.id === itemId);
  if (from < 0) {
    throw new Error("Queue item not found.");
  }
  const next = [...roomQueue];
  const [item] = next.splice(from, 1);
  const to = Math.max(0, Math.min(next.length, Math.floor(Number.isFinite(toIndex) ? toIndex : 0)));
  next.splice(to, 0, item);
  commitRoomQueue(next);
  broadcastRoomStatus();
  return roomStatus();
}

function retryRoomQueueItem(itemId: string): RoomStatus {
  const item = roomQueue.find((entry) => entry.id === itemId);
  if (!item) {
    throw new Error("Queue item not found.");
  }
  if (item.status !== "failed" && item.status !== "canceled") {
    return roomStatus();
  }
  // Asked again now, so Studio makes it again by itself (it starts only songs asked for since it opened).
  commitRoomQueue(roomQueue.map((entry) =>
    entry.id === itemId
      ? { ...entry, status: "queued", error: null, resultHistoryId: null, createdAt: new Date().toISOString() }
      : entry
  ));
  broadcastRoomStatus();
  return roomStatus();
}

function singRoomQueueItem(itemId: string | null): RoomStatus {
  // The song sung before leaves the list; the one asked for becomes the song being sung.
  const target = itemId ? roomQueue.find((entry) => entry.id === itemId) ?? null : null;
  commitRoomQueue(
    roomQueue
      .filter((entry) => entry.status !== "playing" || entry.id === target?.id)
      .map((entry) => (entry.id === target?.id ? { ...entry, status: "playing" as const, error: null } : entry))
  );
  roomNowPlaying = target ? roomQueue.find((entry) => entry.id === target.id) ?? null : null;
  broadcastRoomStatus();
  return roomStatus();
}

function startRoomQueueItem(itemId: string): RoomStatus {
  const item = roomQueue.find((entry) => entry.id === itemId);
  if (!item) {
    throw new Error("Queue item not found.");
  }
  commitRoomQueue(roomQueue.map((entry) => (entry.id === itemId ? { ...entry, status: "running", error: null } : entry)));
  broadcastRoomStatus();
  return roomStatus();
}

function finishRoomQueueItem(itemId: string, status: RoomQueueItem["status"], resultHistoryId?: string | null, error?: string | null): RoomStatus {
  const finishedStatus = status === "ready" || status === "complete" || status === "failed" || status === "canceled" ? status : "complete";
  commitRoomQueue(roomQueue.map((entry) =>
    entry.id === itemId
      ? {
          ...entry,
          status: finishedStatus,
          resultHistoryId: resultHistoryId ?? entry.resultHistoryId ?? null,
          error: error ?? null
        }
      : entry
  ));
  if (roomNowPlaying?.id === itemId) {
    roomNowPlaying = roomQueue.find((entry) => entry.id === itemId) ?? null;
  }
  broadcastRoomStatus();
  return roomStatus();
}

function removeRoomQueueItem(itemId: string): RoomStatus {
  commitRoomQueue(roomQueue.filter((entry) => entry.id !== itemId));
  if (roomNowPlaying?.id === itemId) {
    roomNowPlaying = null;
  }
  broadcastRoomStatus();
  return roomStatus();
}

function clearRoomQueue(): RoomStatus {
  commitRoomQueue(roomQueue.filter((entry) => entry.status === "running" || entry.status === "playing"));
  if (roomNowPlaying && !roomQueue.some((entry) => entry.id === roomNowPlaying?.id)) roomNowPlaying = null;
  broadcastRoomStatus();
  return roomStatus();
}

/** A link's metadata through yt-dlp (the Add box's preview), or null. */
async function linkMetadata(input: string): Promise<UrlMetadataPreview | null> {
  if (!input) {
    return null;
  }
  try {
    // Reuse the existing yt-dlp-only runtime stub used by media search so we
    // don't trigger whisper/separator install probes for a pure metadata
    // fetch. The placeholder URL keeps `runtimeNeeds` returning ytDlp-only
    // even when the user's pasted URL is Bilibili.
    const runtime = await prepareAudioRuntime(ytdlpSearchPlaceholderOptions(), () => {});
    if (!runtime.python) {
      return null;
    }
    return await prefetchUrlMetadata(input, {
      env: runtime.env,
      python: runtime.python
    });
  } catch {
    return null;
  }
}

/**
 * A pasted link goes on the list under what its address says (the BV id, the YouTube id); the
 * video's own title replaces that as soon as the platform tells it, unless the row was renamed or
 * has gone in the meantime.
 */
function titleRoomQueueItemFromLink(itemId: string, input: string): void {
  void fetchLinkTitle(input, { viaYtDlp: async (url) => (await linkMetadata(url))?.title ?? null }).then((title) => {
    const item = roomQueue.find((entry) => entry.id === itemId);
    if (!title || !item || !titleIsPlaceholder(item.title, item.input)) {
      return;
    }
    try {
      commitRoomQueue(roomQueue.map((entry) => (entry.id === itemId ? { ...entry, title } : entry)));
    } catch {
      return;
    }
    if (roomNowPlaying?.id === itemId) {
      roomNowPlaying = roomQueue.find((entry) => entry.id === itemId) ?? null;
    }
    broadcastRoomStatus();
  });
}

function commitRoomQueue(next: RoomQueueItem[]): void {
  if (roomQueueStorageError) throw new Error(roomQueueStorageError);
  // Persist before acknowledging the mutation to local or remote clients.
  saveRoomQueue(path.join(app.getPath("userData"), "room-queue.json"), next);
  roomQueue = next;
}

function attachRoomEventClient(request: IncomingMessage, response: ServerResponse): void {
  response.writeHead(200, {
    ...corsHeaders(),
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Content-Type": "text/event-stream"
  });
  response.write(`event: room\ndata: ${JSON.stringify(roomStatus())}\n\n`);
  roomEventClients.add(response);
  request.on("close", () => {
    roomEventClients.delete(response);
  });
}

function broadcastRoomStatus(): void {
  const payload = `event: room\ndata: ${JSON.stringify(roomStatus())}\n\n`;
  for (const client of roomEventClients) {
    client.write(payload);
  }
}

async function handleWebApiRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  setCorsHeaders(response);
  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return;
  }

  try {
    const url = new URL(request.url ?? "/", webApiOrigin);
    const pathname = url.pathname;

    if (request.method === "GET" && pathname === "/remote") {
      response.writeHead(200, {
        ...corsHeaders(),
        "Content-Type": "text/html; charset=utf-8"
      });
      response.end(remoteRoomPage);
      return;
    }

    if (request.method === "GET" && pathname === "/api/health") {
      sendJson(response, { ok: true });
      return;
    }

    if (request.method === "GET" && pathname === "/api/storage") {
      sendJson(response, await storageStatus(defaultDesktopOutputRoot()));
      return;
    }

    if (request.method === "GET" && pathname === "/api/tv-link") {
      sendJson(response, await tvLink());
      return;
    }

    if (request.method === "GET" && pathname === "/api/room/status") {
      assertRoomAccess(request, url);
      sendJson(response, roomStatus());
      return;
    }

    if (request.method === "GET" && pathname === "/api/room/events") {
      assertRoomAccess(request, url);
      attachRoomEventClient(request, response);
      return;
    }

    if (request.method === "GET" && pathname === "/api/logs") {
      attachWebLogClient(request, response);
      return;
    }

    if (request.method === "GET" && pathname === "/api/history") {
      await historyReady;
      savedHistory = dedupeHistoryEntries(savedHistory.map(refreshHistoryEntry));
      writeHistoryFile();
      const history = historyWithBundledSamples();
      rebuildKnownReviewFiles(history);
      sendJson(response, history);
      return;
    }

    if (request.method === "DELETE" && pathname.startsWith("/api/history/")) {
      const historyId = decodeURIComponent(pathname.slice("/api/history/".length));
      const history = removeHistoryById(historyId);
      sendJson(response, history);
      return;
    }

    if (request.method === "GET" && pathname.startsWith("/api/media/")) {
      const token = pathname.split("/").filter(Boolean)[2] ?? "";
      const targetPath = mediaUrlTokens.get(token);
      if (!targetPath) {
        sendText(response, 404, "Media not found.");
        return;
      }
      const safePath = assertKnownReviewFile(targetPath, mediaExtensions);
      sendHttpMediaFile(safePath, request, response);
      return;
    }

    if (request.method === "GET" && pathname === "/api/cover") {
      // A song's cover picture, by the video id; fetched once and kept in the app's data folder.
      const bytes = await songCover(path.join(app.getPath("userData"), "covers"), url.searchParams.get("id") ?? "");
      if (!bytes) {
        sendText(response, 404, "No cover.");
        return;
      }
      // Readable from any page: the picture is a public one, and the library reads its colour off it.
      response.writeHead(200, {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=604800",
        "Content-Length": String(bytes.byteLength),
        "Content-Type": coverContentType(bytes)
      });
      response.end(bytes);
      return;
    }

    if (request.method === "GET" && pathname === "/api/thumbnail") {
      await proxyThumbnail(url, response);
      return;
    }

    if (request.method !== "POST") {
      sendText(response, 404, "Not found.");
      return;
    }

    if (pathname === "/api/preview-command") {
      const { options } = await readJsonBody<{ options: JobOptions }>(request);
      sendJson(response, buildCommandPreview(options));
      return;
    }

    if (pathname === "/api/run-job") {
      const { jobId, options } = await readJsonBody<{ jobId: string; options: JobOptions }>(request);
      const result = await runAudioWorkflowJob(jobId, options, broadcastWebJobLog);
      sendJson(response, result);
      return;
    }

    if (pathname === "/api/room/enqueue") {
      const body = await readJsonBody<{ token?: string; input?: string; title?: string; requestedBy?: string; historyId?: string }>(request);
      assertRoomAccess(request, url, body);
      // A song from the library is put on the list by Studio itself, never by a phone.
      const historyId = isLocalRequest(request) && body.historyId ? String(body.historyId) : null;
      sendJson(response, enqueueRoomSong(String(body.input ?? ""), String(body.title ?? ""), String(body.requestedBy ?? ""), historyId));
      return;
    }

    if (pathname === "/api/room/move-item") {
      const body = await readJsonBody<{ token?: string; itemId?: string; toIndex?: number }>(request);
      assertRoomAccess(request, url, body);
      sendJson(response, moveRoomQueueItem(String(body.itemId ?? ""), Number(body.toIndex ?? 0)));
      return;
    }

    if (pathname === "/api/room/retry-item") {
      const body = await readJsonBody<{ token?: string; itemId?: string }>(request);
      assertRoomAccess(request, url, body);
      sendJson(response, retryRoomQueueItem(String(body.itemId ?? "")));
      return;
    }

    if (pathname === "/api/room/sing-item") {
      const body = await readJsonBody<{ token?: string; itemId?: string | null }>(request);
      if (!isLocalRequest(request)) {
        throw new Error("Only Studio itself says what is being sung.");
      }
      sendJson(response, singRoomQueueItem(body.itemId ? String(body.itemId) : null));
      return;
    }

    if (pathname === "/api/room/start-item") {
      const body = await readJsonBody<{ token?: string; itemId?: string }>(request);
      assertRoomAccess(request, url, body);
      sendJson(response, startRoomQueueItem(String(body.itemId ?? "")));
      return;
    }

    if (pathname === "/api/room/finish-item") {
      const body = await readJsonBody<{ token?: string; itemId?: string; status?: RoomQueueItem["status"]; resultHistoryId?: string | null; error?: string | null }>(request);
      assertRoomAccess(request, url, body);
      sendJson(response, finishRoomQueueItem(String(body.itemId ?? ""), body.status ?? "complete", body.resultHistoryId, body.error));
      return;
    }

    if (pathname === "/api/room/remove-item") {
      const body = await readJsonBody<{ token?: string; itemId?: string }>(request);
      assertRoomAccess(request, url, body);
      sendJson(response, removeRoomQueueItem(String(body.itemId ?? "")));
      return;
    }

    if (pathname === "/api/room/clear") {
      const body = await readJsonBody<{ token?: string }>(request);
      assertRoomAccess(request, url, body);
      sendJson(response, clearRoomQueue());
      return;
    }

    if (pathname === "/api/cancel-job") {
      const { jobId } = await readJsonBody<{ jobId: string }>(request);
      sendJson(response, cancelRunningJob(jobId));
      return;
    }

    if (pathname === "/api/open-path") {
      const { targetPath } = await readJsonBody<{ targetPath: string }>(request);
      if (targetPath) {
        await shell.openPath(targetPath);
      }
      sendJson(response, { ok: true });
      return;
    }

    if (pathname === "/api/open-external-url") {
      const { url: targetUrl } = await readJsonBody<{ url: string }>(request);
      if (!isHttpUrl(targetUrl)) {
        throw new Error("Only http and https links can be opened.");
      }
      await shell.openExternal(targetUrl);
      sendJson(response, { ok: true });
      return;
    }

    if (pathname === "/api/read-text") {
      const { targetPath } = await readJsonBody<{ targetPath: string }>(request);
      const safePath = assertKnownReviewFile(targetPath, subtitleExtensions);
      sendJson(response, { content: await readFile(safePath, "utf-8") });
      return;
    }

    if (pathname === "/api/write-text") {
      const { targetPath, content } = await readJsonBody<{ targetPath: string; content: string }>(request);
      const safePath = assertKnownReviewFile(targetPath, subtitleExtensions);
      await writeFile(safePath, content, "utf-8");
      sendJson(response, { ok: true });
      return;
    }

    if (pathname === "/api/media-url") {
      const { targetPath } = await readJsonBody<{ targetPath: string }>(request);
      const safePath = assertKnownReviewFile(targetPath, mediaExtensions);
      sendJson(response, { url: createWebMediaUrl(safePath) });
      return;
    }

    if (pathname === "/api/media-search") {
      // Both platforms at once, ranked by the rule Studio's own search uses. For the phone page.
      // `sources` lets a caller with its own choice of sites (the TV's song server) ask only those;
      // without it the sites are the ones chosen in Settings.
      const { query, appendKaraoke, page, sources } = await readJsonBody<{
        query?: string;
        appendKaraoke?: boolean;
        page?: number;
        sources?: unknown;
      }>(request);
      const q = String(query ?? "").trim();
      if (!q) {
        sendText(response, 400, "Search query is empty.");
        return;
      }
      if (q.length > MEDIA_SEARCH_MAX_QUERY_CHARS) {
        sendText(response, 400, `Search query is too long (max ${MEDIA_SEARCH_MAX_QUERY_CHARS} characters).`);
        return;
      }
      sendJson(response, await runSourcesSearch(q, Boolean(appendKaraoke), searchPage(page), sources));
      return;
    }

    if (pathname === "/api/artist-songs") {
      // The songs of the artist the text names, for a list above the search results; `null` otherwise.
      const { query } = await readJsonBody<{ query?: string }>(request);
      sendJson(response, await artistSongs(String(query ?? "")));
      return;
    }

    if (pathname === "/api/youtube-search") {
      const { query, appendKaraoke } = await readJsonBody<{ query?: string; appendKaraoke?: boolean }>(request);
      const q = String(query ?? "").trim();
      if (!q) {
        sendText(response, 400, "Search query is empty.");
        return;
      }
      if (q.length > MEDIA_SEARCH_MAX_QUERY_CHARS) {
        sendText(response, 400, `Search query is too long (max ${MEDIA_SEARCH_MAX_QUERY_CHARS} characters).`);
        return;
      }
      const results = await runYoutubeSearch(q, Boolean(appendKaraoke));
      sendJson(response, results);
      return;
    }

    if (pathname === "/api/bilibili-search") {
      const { query, appendKaraoke } = await readJsonBody<{ query?: string; appendKaraoke?: boolean }>(request);
      const q = String(query ?? "").trim();
      if (!q) {
        sendText(response, 400, "Search query is empty.");
        return;
      }
      if (q.length > MEDIA_SEARCH_MAX_QUERY_CHARS) {
        sendText(response, 400, `Search query is too long (max ${MEDIA_SEARCH_MAX_QUERY_CHARS} characters).`);
        return;
      }
      const results = await runBilibiliSearch(q, Boolean(appendKaraoke));
      sendJson(response, results);
      return;
    }

    sendText(response, 404, "Not found.");
  } catch (error) {
    sendText(response, 500, error instanceof Error ? error.message : "Unexpected server error.");
  }
}

function attachWebLogClient(request: IncomingMessage, response: ServerResponse): void {
  response.writeHead(200, {
    ...corsHeaders(),
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Content-Type": "text/event-stream"
  });
  response.write(": connected\n\n");
  webLogClients.add(response);
  request.on("close", () => {
    webLogClients.delete(response);
  });
}

function broadcastWebJobLog(log: { jobId: string; stream: "stdout" | "stderr"; chunk: string }): void {
  const payload = `event: log\ndata: ${JSON.stringify(log)}\n\n`;
  for (const client of webLogClients) {
    client.write(payload);
  }
}

function sendHttpMediaFile(filePath: string, request: IncomingMessage, response: ServerResponse): void {
  const stats = statSync(filePath);
  const fileSize = stats.size;
  const contentType = mediaMimeTypes.get(path.extname(filePath).toLowerCase()) ?? "application/octet-stream";
  const range = request.headers.range;

  if (!range) {
    response.writeHead(200, {
      ...corsHeaders(),
      "Accept-Ranges": "bytes",
      "Content-Length": String(fileSize),
      "Content-Type": contentType
    });
    createReadStream(filePath).pipe(response);
    return;
  }

  const byteRange = parseByteRange(range, fileSize);
  if (!byteRange) {
    response.writeHead(416, {
      ...corsHeaders(),
      "Content-Range": `bytes */${fileSize}`
    });
    response.end("Invalid range.");
    return;
  }

  const { start, end } = byteRange;
  response.writeHead(206, {
    ...corsHeaders(),
    "Accept-Ranges": "bytes",
    "Content-Length": String(end - start + 1),
    "Content-Range": `bytes ${start}-${end}/${fileSize}`,
    "Content-Type": contentType
  });
  createReadStream(filePath, { start, end }).pipe(response);
}

async function proxyThumbnail(url: URL, response: ServerResponse): Promise<void> {
  const target = url.searchParams.get("url") ?? "";
  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    sendText(response, 400, "Invalid thumbnail URL.");
    return;
  }

  if (parsed.protocol !== "https:" || !/(\.|^)hdslb\.com$/i.test(parsed.hostname)) {
    sendText(response, 400, "Unsupported thumbnail host.");
    return;
  }

  const upstream = await fetch(parsed, {
    headers: {
      Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      Referer: "https://www.bilibili.com/",
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    }
  });

  if (!upstream.ok) {
    sendText(response, upstream.status, "Thumbnail unavailable.");
    return;
  }

  const contentType = upstream.headers.get("content-type") ?? "image/jpeg";
  const buffer = Buffer.from(await upstream.arrayBuffer());
  response.writeHead(200, {
    ...corsHeaders(),
    "Cache-Control": "public, max-age=86400",
    "Content-Length": String(buffer.byteLength),
    "Content-Type": contentType
  });
  response.end(buffer);
}

function readJsonBody<T>(request: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf-8");
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error("Request body is too large."));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve((body ? JSON.parse(body) : {}) as T);
      } catch {
        reject(new Error("Invalid JSON request body."));
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response: ServerResponse, value: unknown): void {
  const body = JSON.stringify(value);
  response.writeHead(200, {
    ...corsHeaders(),
    "Content-Length": Buffer.byteLength(body),
    "Content-Type": "application/json; charset=utf-8"
  });
  response.end(body);
}

function sendText(response: ServerResponse, statusCode: number, message: string): void {
  response.writeHead(statusCode, {
    ...corsHeaders(),
    "Content-Type": "text/plain; charset=utf-8"
  });
  response.end(message);
}

function setCorsHeaders(response: ServerResponse): void {
  for (const [key, value] of Object.entries(corsHeaders())) {
    response.setHeader(key, value);
  }
}

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "DELETE,GET,OPTIONS,POST",
    "Access-Control-Allow-Origin": "http://127.0.0.1:5174"
  };
}

function createSavedHistoryEntry(jobId: string, options: JobOptions, parsed: Pick<JobResult, "outputDir" | "generatedFiles">, changedAfterMs?: number): SavedJobHistory {
  const discovered = discoverAssets(options, parsed, changedAfterMs);
  const entry: SavedJobHistory = {
    id: jobId,
    input: options.input.trim(),
    workflowMode: options.workflowMode,
    createdAt: new Date().toISOString(),
    outputDir: parsed.outputDir,
    generatedFiles: discovered.generatedFiles,
    assets: discovered.assets,
    sourceUrl: sourceUrlForInput(options.input),
    primarySubtitle: selectPrimarySubtitle(discovered.assets),
    primaryMedia: selectPrimaryMedia(options, discovered.assets),
    playbackBundle: buildPlaybackBundle(options, discovered.assets)
  };
  registerHistoryAccess(entry);
  return entry;
}

function registerMediaProtocol(): void {
  protocol.handle(mediaProtocol, async (request) => {
    const token = mediaTokenFromUrl(request.url);
    const targetPath = token ? mediaUrlTokens.get(token) : null;
    if (!targetPath) {
      return new Response("Media not found.", { status: 404 });
    }

    let safePath: string;
    try {
      safePath = assertKnownReviewFile(targetPath, mediaExtensions);
    } catch (error) {
      return new Response(error instanceof Error ? error.message : "Media not available.", { status: 404 });
    }

    return streamMediaFile(safePath, request);
  });
}

/**
 * Bilibili CDN rejects media requests without a site Referer (403).
 * Inject one so the muted online MV `<video>` can play resolved streams.
 */
function registerBilibiliMediaHeaders(): void {
  const filter = {
    urls: [
      "*://*.bilivideo.com/*",
      "*://*.bilivideo.cn/*",
      "*://*.akamaized.net/*",
      "*://*.hdslb.com/*"
    ]
  };
  session.defaultSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const requestHeaders = { ...details.requestHeaders };
    requestHeaders.Referer = "https://www.bilibili.com/";
    if (!requestHeaders["User-Agent"] && !requestHeaders["user-agent"]) {
      requestHeaders["User-Agent"] =
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    }
    callback({ requestHeaders });
  });
}

/**
 * Sent only with answers on the app's own media scheme, which nothing outside this app can
 * request. A media element that asks with `crossOrigin` may then hand its sound to Web Audio;
 * without this the sound goes silent there. The local HTTP API keeps its own, narrow CORS rule.
 */
const mediaReadHeaders = { "Access-Control-Allow-Origin": "*" };

function streamMediaFile(filePath: string, request: Request): Response {
  const stats = statSync(filePath);
  const fileSize = stats.size;
  const contentType = mediaMimeTypes.get(path.extname(filePath).toLowerCase()) ?? "application/octet-stream";
  const range = request.headers.get("range");

  if (!range) {
    return new Response(Readable.toWeb(createReadStream(filePath)) as ReadableStream, {
      status: 200,
      headers: {
        ...mediaReadHeaders,
        "Accept-Ranges": "bytes",
        "Content-Length": String(fileSize),
        "Content-Type": contentType
      }
    });
  }

  const byteRange = parseByteRange(range, fileSize);
  if (!byteRange) {
    return new Response("Invalid range.", { status: 416, headers: { "Content-Range": `bytes */${fileSize}` } });
  }

  const { start, end } = byteRange;

  return new Response(Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream, {
    status: 206,
    headers: {
      ...mediaReadHeaders,
      "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1),
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Content-Type": contentType
    }
  });
}

function parseByteRange(range: string, fileSize: number): { start: number; end: number } | null {
  const match = range.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || fileSize <= 0) {
    return null;
  }

  const [, startText, endText] = match;
  if (!startText && !endText) {
    return null;
  }

  if (!startText) {
    const suffixLength = Number(endText);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return null;
    }
    return {
      start: Math.max(fileSize - suffixLength, 0),
      end: fileSize - 1
    };
  }

  const start = Number(startText);
  const requestedEnd = endText ? Number(endText) : fileSize - 1;
  if (!Number.isFinite(start) || !Number.isFinite(requestedEnd) || start >= fileSize || requestedEnd < start) {
    return null;
  }

  return {
    start,
    end: Math.min(requestedEnd, fileSize - 1)
  };
}

function createMediaUrl(targetPath: string): string {
  const token = createMediaToken(targetPath);
  return `${mediaProtocol}://file/${token}/${encodeURIComponent(path.basename(targetPath))}`;
}

function createWebMediaUrl(targetPath: string): string {
  const token = createMediaToken(targetPath);
  return `${webApiOrigin}/api/media/${token}/${encodeURIComponent(path.basename(targetPath))}`;
}

function createMediaToken(targetPath: string): string {
  const token = randomUUID();
  mediaUrlTokens.set(token, targetPath);
  return token;
}

function mediaTokenFromUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== `${mediaProtocol}:` || url.hostname !== "file") {
      return null;
    }
    return url.pathname.split("/").filter(Boolean)[0] ?? null;
  } catch {
    return null;
  }
}

function discoverAssets(
  options: Pick<JobOptions, "input" | "workflowMode">,
  parsed: Pick<JobResult, "outputDir" | "generatedFiles">,
  changedAfterMs?: number
): Pick<SavedJobHistory, "generatedFiles" | "assets"> {
  const outputFiles = new Set<string>();
  for (const file of parsed.generatedFiles) {
    addSafeExistingFile(outputFiles, file);
  }

  // Package-scoped karaoke jobs should include the copied original audio even
  // when the CLI omits it from the final file list. Shared output dirs still
  // rely on the explicit list to avoid cross-song pollution.
  if ((outputFiles.size === 0 || options.workflowMode === "karaoke") && parsed.outputDir && existsSync(parsed.outputDir)) {
    for (const file of listReviewFiles(parsed.outputDir, changedAfterMs)) {
      addSafeExistingFile(outputFiles, file);
    }
  }

  const assetFiles = new Set(outputFiles);
  const input = options.input.trim();
  if (!isHttpUrl(input)) {
    addSafeExistingFile(assetFiles, input);
  }

  const assets = [...assetFiles]
    .sort((a, b) => a.localeCompare(b))
    .map((file) => classifyAsset(file))
    .filter((asset) => options.workflowMode !== "karaoke" || !isKaraokeHiddenAsset(asset));

  return {
    generatedFiles: [...outputFiles]
      .filter((file) => {
        const asset = classifyAsset(file);
        return options.workflowMode !== "karaoke" || !isKaraokeHiddenAsset(asset);
      })
      .sort((a, b) => a.localeCompare(b)),
    assets
  };
}

function simplifyKaraokeOutput(
  options: JobOptions,
  parsed: Pick<JobResult, "outputDir" | "generatedFiles">,
  changedAfterMs?: number
): Pick<JobResult, "outputDir" | "generatedFiles"> {
  if (options.workflowMode !== "karaoke" || !parsed.outputDir || !existsSync(parsed.outputDir)) {
    return parsed;
  }

  const candidates = uniquePaths([
    ...parsed.generatedFiles,
    ...listReviewFiles(parsed.outputDir, changedAfterMs)
  ]);
  const assets = candidates
    .map((file) => classifyAsset(file))
    .filter((asset) => asset.exists);
  const keep = new Set<string>();
  const keepPath = (filePath: string | null | undefined): void => {
    if (filePath) {
      keep.add(path.resolve(filePath));
    }
  };
  const keepAsset = (asset: GeneratedAsset | null | undefined): void => keepPath(asset?.path);

  keepAsset(selectKaraokeOriginalAsset(assets));
  keepAsset(assets.find((asset) => asset.role === "backing" && isAudioInput(asset.path)));
  keepPath(selectByExtension(assets, "subtitle", [".lrc"]));

  for (const asset of assets) {
    const resolved = path.resolve(asset.path);
    if (keep.has(resolved) || !isInsideDirectory(parsed.outputDir, resolved)) {
      continue;
    }
    try {
      rmSync(resolved, { force: true });
    } catch (error) {
      console.warn(`[package] Failed to remove extra karaoke output ${resolved}: ${error instanceof Error ? error.message : error}`);
    }
  }

  return {
    outputDir: parsed.outputDir,
    generatedFiles: candidates
      .filter((file) => keep.has(path.resolve(file)) && existsSync(file))
      .sort((a, b) => a.localeCompare(b))
  };
}

function selectKaraokeOriginalAsset(assets: GeneratedAsset[]): GeneratedAsset | null {
  return (
    assets.find((asset) => asset.exists && asset.role === "original" && isAudioInput(asset.path)) ??
    assets.find((asset) => asset.exists && asset.role === "original" && (asset.type === "media" || asset.type === "stem")) ??
    null
  );
}

function isKaraokeHiddenAsset(asset: GeneratedAsset): boolean {
  return asset.role === "vocal" || asset.role === "transcribe" || asset.role === "preview";
}

function isInsideDirectory(directory: string, targetPath: string): boolean {
  const relative = path.relative(path.resolve(directory), path.resolve(targetPath));
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function listReviewFiles(directory: string, changedAfterMs?: number): string[] {
  const root = path.resolve(directory);
  const results: string[] = [];
  const queue = [root];
  const minModifiedAt = changedAfterMs ? changedAfterMs - 5_000 : null;

  while (queue.length > 0 && results.length < 300) {
    const current = queue.shift();
    if (!current) {
      continue;
    }

    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      continue;
    }

    for (const entry of entries) {
      const filePath = path.join(current, entry);
      let stats;
      try {
        stats = statSync(filePath);
      } catch {
        continue;
      }
      if (stats.isDirectory()) {
        queue.push(filePath);
        continue;
      }
      if (stats.isFile() && reviewExtensions.has(path.extname(filePath).toLowerCase()) && (!minModifiedAt || stats.mtimeMs >= minModifiedAt)) {
        results.push(path.resolve(filePath));
      }
    }
  }

  return results;
}

function addSafeExistingFile(target: Set<string>, candidate: string): void {
  if (!candidate) {
    return;
  }
  const resolved = path.resolve(candidate);
  if (!reviewExtensions.has(path.extname(resolved).toLowerCase()) || !existsSync(resolved)) {
    return;
  }
  target.add(resolved);
}

function classifyAsset(filePath: string): GeneratedAsset {
  const resolved = path.resolve(filePath);
  const extension = path.extname(resolved).toLowerCase();
  const name = path.basename(resolved);
  const marker = resolved.toLowerCase();
  const isSubtitle = subtitleExtensions.has(extension);
  const isMedia = mediaExtensions.has(extension);
  const isStem =
    isMedia &&
    (marker.includes(`${path.sep}stems${path.sep}`) ||
      /(^|[^a-z])(vocals?|voice|acapella|instrumental|no[_-]?vocals?|accompaniment|karaoke)([^a-z]|$)/i.test(name));

  return {
    path: resolved,
    name,
    extension: extension.replace(/^\./, ""),
    type: isSubtitle ? "subtitle" : isStem ? "stem" : isMedia ? "media" : "other",
    role: classifyAssetRole(resolved, isSubtitle ? "subtitle" : isStem ? "stem" : isMedia ? "media" : "other"),
    exists: existsSync(resolved)
  };
}

function classifyAssetRole(filePath: string, type: GeneratedAsset["type"]): GeneratedAssetRole {
  const name = path.basename(filePath);
  if (type === "subtitle") {
    return "subtitle";
  }
  if (type !== "media" && type !== "stem") {
    return "other";
  }
  if (isPreviewVideo(filePath)) {
    return "preview";
  }
  if (/\.transcribe\.(wav|mp3|m4a|flac)$/i.test(name)) {
    return "transcribe";
  }
  if (/(^|[^a-z])(vocals?|voice|acapella)([^a-z]|$)/i.test(name)) {
    return "vocal";
  }
  if (/instrumental|no[_-]?vocals?|accompaniment|karaoke/i.test(name)) {
    return "backing";
  }
  return type === "media" ? "original" : "other";
}

function selectPrimarySubtitle(assets: GeneratedAsset[]): string | null {
  return selectByExtension(assets, "subtitle", [".lrc", ".srt", ".vtt", ".json", ".txt", ".ass"]);
}

function selectPrimaryMedia(options: Pick<JobOptions, "input" | "workflowMode">, assets: GeneratedAsset[]): string | null {
  const input = options.input.trim();
  if (!isHttpUrl(input) && mediaExtensions.has(path.extname(input).toLowerCase()) && existsSync(input)) {
    return path.resolve(input);
  }

  if (options.workflowMode === "karaoke") {
    const backingTrack = assets.find((asset) => asset.exists && asset.role === "backing");
    if (backingTrack) {
      return backingTrack.path;
    }
  }

  const playableAudio = assets.find((asset) => asset.exists && (asset.type === "media" || asset.type === "stem") && isAudioInput(asset.path) && asset.role !== "transcribe" && asset.role !== "vocal");
  if (playableAudio) {
    return playableAudio.path;
  }

  return assets.find((asset) => asset.exists && (asset.type === "media" || asset.type === "stem") && !isPreviewVideo(asset.path) && asset.role !== "transcribe" && asset.role !== "vocal")?.path ?? null;
}

function selectByExtension(assets: GeneratedAsset[], type: GeneratedAsset["type"], extensions: string[]): string | null {
  for (const extension of extensions) {
    const asset = assets.find((item) => item.exists && item.type === type && path.extname(item.path).toLowerCase() === extension);
    if (asset) {
      return asset.path;
    }
  }
  return assets.find((item) => item.exists && item.type === type)?.path ?? null;
}

function buildPlaybackBundle(context: Pick<JobOptions, "input" | "workflowMode">, assets: GeneratedAsset[]): PlaybackBundle {
  const sourceUrl = sourceUrlForInput(context.input);
  const localAudioPath = selectPlaybackAudio(context, assets);
  const localVideoPath = localAudioPath ? null : selectPlaybackVideo(assets);
  const videoPreviewPath = sourceUrl ? selectPlaybackPreview(localAudioPath ?? localVideoPath, assets) : null;
  const controllable = Boolean(localAudioPath || localVideoPath);

  return {
    localAudioPath,
    localVideoPath,
    videoPreviewPath,
    sourceUrl,
    controllable,
    unavailableReason: controllable
      ? null
      : sourceUrl
        ? "Local playback package is missing. Rerun this Karaoke job; add browser cookies if the platform blocks downloads."
        : "No local playable audio or video was found in this result."
  };
}

function selectPlaybackPreview(primaryMediaPath: string | null, assets: GeneratedAsset[]): string | null {
  const previews = assets.filter((asset) => asset.exists && asset.role === "preview" && isVideoInput(asset.path));
  if (previews.length === 0) {
    return null;
  }

  const primaryKey = primaryMediaPath ? mediaFamilyKey(primaryMediaPath) : null;
  if (primaryKey) {
    const matchingPreview = previews.find((asset) => keysReferToSameMedia(mediaFamilyKey(asset.path), primaryKey));
    if (matchingPreview) {
      return matchingPreview.path;
    }
  }

  return previews.length === 1 ? previews[0].path : null;
}

function selectPlaybackAudio(context: Pick<JobOptions, "workflowMode">, assets: GeneratedAsset[]): string | null {
  const playableAudio = assets.filter((asset) => asset.exists && (asset.type === "media" || asset.type === "stem") && isAudioInput(asset.path) && asset.role !== "transcribe" && asset.role !== "vocal");
  if (context.workflowMode === "karaoke") {
    const backing = playableAudio.find((asset) => asset.role === "backing");
    if (backing) {
      return backing.path;
    }
  }
  return (
    playableAudio.find((asset) => asset.role === "original")?.path ??
    playableAudio[0]?.path ??
    null
  );
}

function selectPlaybackVideo(assets: GeneratedAsset[]): string | null {
  return (
    assets.find((asset) => asset.exists && (asset.type === "media" || asset.type === "stem") && isVideoInput(asset.path) && asset.role !== "preview")
      ?.path ?? null
  );
}

function mediaFamilyKey(filePath: string): string {
  const withoutExtension = path.basename(filePath).replace(/\.[a-z0-9]{2,5}$/i, "");
  return withoutExtension
    .replace(/[_\s-]+model[_-].*$/i, "")
    .replace(/\.transcribe$/i, "")
    .replace(/[_\s-]*\((?:instrumental|vocals?|voice|acapella|no vocals)[^)]*\)\s*$/i, "")
    .replace(/[_\s-]+(?:instrumental|vocals?|voice|acapella|preview|transcribe|subtitle|audio|video)$/i, "")
    .replace(/\s*\[[^\]]{6,}\]\s*$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .trim();
}

function keysReferToSameMedia(left: string, right: string): boolean {
  if (!left || !right) {
    return false;
  }
  return left === right || left.includes(right) || right.includes(left);
}

function sourceUrlForInput(input: string): string | null {
  const trimmed = normalizeMediaInput(input.trim());
  return isHttpUrl(trimmed) ? trimmed : null;
}

// Settles once the library has been read from disk. Whatever lists the library waits for it.
let historyReady: Promise<void> = Promise.resolve();

/**
 * Opens every folder the library keeps songs in, off the main thread, before anything reads them.
 *
 * macOS asks the user before an app first reads Downloads, Documents, Desktop or another volume,
 * and asks again when the app's signature changes. The read waits for the answer. Loading the
 * library reads those folders synchronously, so without this the app would show no window and
 * answer nothing until the dialog was dealt with. A folder that is refused or gone is not an
 * error here: the synchronous reads that follow then fail at once and are handled where they are.
 */
async function openOutputFolders(): Promise<void> {
  const folders = new Set<string>([defaultDesktopOutputRoot()]);
  try {
    const parsed = JSON.parse(await readFile(historyFilePath(), "utf-8")) as Array<{ outputDir?: unknown }>;
    if (Array.isArray(parsed)) {
      for (const entry of parsed.slice(0, 100)) {
        if (typeof entry?.outputDir === "string" && entry.outputDir.trim()) {
          folders.add(path.resolve(entry.outputDir.trim()));
        }
      }
    }
  } catch {
    // No history yet, or an unreadable one: loadSavedHistory deals with it.
  }
  await Promise.allSettled([...folders].map((folder) => readdir(folder)));
}

function loadSavedHistory(): void {
  loadHiddenSampleIds();
  rescanDiskSongs();
  try {
    if (!existsSync(historyFilePath())) {
      savedHistory = [];
      rebuildKnownReviewFiles(historyWithBundledSamples());
      return;
    }
    const parsed = JSON.parse(readFileSync(historyFilePath(), "utf-8")) as SavedJobHistory[];
    savedHistory = Array.isArray(parsed) ? parsed.filter(isSavedHistoryEntry).slice(0, 100) : [];
    savedHistory = migrateHistoryWithManifests(savedHistory);
    rebuildKnownReviewFiles(historyWithBundledSamples());
  } catch {
    savedHistory = [];
  }
}

/**
 * One-shot read-side migration:
 *  - For each entry that has a matching `manifest.json` in its `outputDir`,
 *    lift the higher-fidelity manifest fields onto the entry.
 *  - For each entry WITHOUT a manifest, write one for the most recent
 *    `outputDir`-sharing entry so future loads can hydrate.
 *
 * Backfill is best-effort: any failure (permission, disk full, mismatched
 * `packageId` already on disk) is swallowed so a single bad row never breaks
 * history loading.
 */
function migrateHistoryWithManifests(entries: SavedJobHistory[]): SavedJobHistory[] {
  if (entries.length === 0) {
    return entries;
  }
  // Track the entry that "owns" each outputDir for backfill — the most
  // recent entry is preferred so its manifest reflects the latest run.
  const backfillOwners = new Map<string, SavedJobHistory>();

  const hydrated = entries.map((entry) => {
    if (entry.preparationStatus === "audio_only") return entry;
    const outputDir = entry.outputDir?.trim();
    if (!outputDir) {
      return entry;
    }
    const manifest = readPackageManifest(outputDir);
    if (manifest) {
      // Manifest exists — only lift if the packageId matches; otherwise
      // the manifest belongs to a sibling job that overwrote it. Either
      // way no backfill is needed for this entry.
      return manifest.packageId === entry.id
        ? hydrateHistoryFromManifest(entry, manifest)
        : entry;
    }
    if (!existsSync(outputDir) || entry.assets.length === 0) {
      return entry;
    }
    const resolvedDir = path.resolve(outputDir);
    const existingOwner = backfillOwners.get(resolvedDir);
    if (!existingOwner || Date.parse(entry.createdAt) > Date.parse(existingOwner.createdAt)) {
      backfillOwners.set(resolvedDir, entry);
    }
    return entry;
  });

  for (const entry of backfillOwners.values()) {
    try {
      const sourceKey = derivePackageSourceKey(entry);
      const manifest = buildPackageManifest({
        packageId: entry.id,
        sourceKey,
        options: {
          input: entry.input,
          workflowMode: entry.workflowMode,
          model: "",
          language: ""
        },
        historyEntry: entry,
        startedAtMs: Date.parse(entry.createdAt) || Date.now(),
        completedAtMs: Date.parse(entry.createdAt) || Date.now()
      });
      writePackageManifest(entry.outputDir, manifest);
    } catch {
      // Backfill is best-effort: writer errors are non-fatal — history
      // continues to load from `history.json` as before.
    }
  }
  return hydrated;
}

function saveHistoryEntry(entry: SavedJobHistory): SavedJobHistory {
  const entryKey = historyPackageKey(entry);
  const existing = savedHistory.find((item) => item.id === entry.id || (entryKey && historyPackageKey(item) === entryKey));
  // A failed reprocessing attempt must not downgrade an existing complete song
  // or merge incomplete new assets into its previously working lyrics.
  if (entry.preparationStatus === "audio_only" && existing && existing.preparationStatus !== "audio_only") {
    return refreshHistoryEntry(existing);
  }
  const merged = existing ? mergeHistoryEntries(existing, entry) : refreshHistoryEntry(entry);
  const mergedKey = historyPackageKey(merged);
  savedHistory = [
    merged,
    ...savedHistory.filter((item) => item.id !== merged.id && item.id !== entry.id && (!mergedKey || historyPackageKey(item) !== mergedKey))
  ].slice(0, 100);
  writeHistoryFile();
  rescanDiskSongs();
  rebuildKnownReviewFiles(historyWithBundledSamples());
  return merged;
}

function removeHistoryById(historyId: string): SavedJobHistory[] {
  // Samples and songs found in the output folder are not in history.json; removing one hides it.
  if (historyId.startsWith("sample:") || historyId.startsWith(DISK_SONG_PREFIX)) {
    hiddenSampleIds.add(historyId);
    writeHiddenSamplesFile();
  } else {
    // Removing a song leaves its files in the output folder. Hide them too, or the folder scan
    // would list the song again at once.
    const removed = savedHistory.find((entry) => entry.id === historyId);
    const mediaIds = removed ? mediaIdsCoveredBy(removed) : [];
    if (mediaIds.length > 0) {
      for (const mediaId of mediaIds) {
        hiddenSampleIds.add(`${DISK_SONG_PREFIX}${mediaId}`);
      }
      writeHiddenSamplesFile();
    }
  }

  savedHistory = savedHistory.filter((entry) => entry.id !== historyId);
  writeHistoryFile();
  const history = historyWithBundledSamples();
  rebuildKnownReviewFiles(history);
  return history;
}

const MAX_RECORDING_CAPTURE_BYTES = 512 * 1024 * 1024;

function recordingIndexFilePath(): string {
  return path.join(app.getPath("userData"), "recordings.json");
}

function recordingRootDir(): string {
  return path.join(app.getPath("music"), "VocalFlow", "Recordings");
}

function loadRecordingIndex(): RecordingPackage[] {
  try {
    if (!existsSync(recordingIndexFilePath())) {
      return [];
    }
    const parsed = JSON.parse(readFileSync(recordingIndexFilePath(), "utf-8")) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(isRecordingPackage).slice(0, 500);
  } catch {
    return [];
  }
}

function writeRecordingIndex(recordings: RecordingPackage[]): void {
  mkdirSync(path.dirname(recordingIndexFilePath()), { recursive: true });
  writeFileSync(recordingIndexFilePath(), JSON.stringify(recordings.slice(0, 500), null, 2), "utf-8");
}

function isRecordingPackage(value: unknown): value is RecordingPackage {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Partial<RecordingPackage>;
  return (
    typeof candidate.id === "string" &&
    candidate.packageType === "recordingPackage" &&
    typeof candidate.sourceSongPackageId === "string" &&
    typeof candidate.outputDir === "string" &&
    Array.isArray(candidate.takes) &&
    Array.isArray(candidate.exports)
  );
}

function assertKnownRecordingFile(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const extension = path.extname(resolved).toLowerCase();
  const isIndexed = loadRecordingIndex().some((recording) =>
    recording.takes.some((take) => path.resolve(take.path) === resolved) ||
    recording.exports.some((recordingExport) => path.resolve(recordingExport.path) === resolved)
  );
  if (!isIndexed || !mediaExtensions.has(extension)) {
    throw new Error("File is not available in the recording library.");
  }
  if (!existsSync(resolved)) {
    throw new Error("Recording file no longer exists on disk.");
  }
  return resolved;
}

function recordingCaptureBytes(data: Uint8Array): Uint8Array {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (data && typeof data === "object" && "byteLength" in data) {
    return new Uint8Array(data as ArrayBufferLike);
  }
  throw new Error("The microphone capture payload is invalid.");
}

function recordingCaptureExtension(mimeType: string): string {
  const normalized = mimeType.toLowerCase();
  if (normalized.includes("mp4") || normalized.includes("m4a")) {
    return ".m4a";
  }
  if (normalized.includes("ogg")) {
    return ".ogg";
  }
  return ".webm";
}

function recordingFfmpegExecutable(): string | null {
  const bundledDir = bundledFfmpegDir();
  if (bundledDir) {
    const candidate = path.join(bundledDir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return findExecutable(process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
}

function selectRecordingMusicPath(entry: SavedJobHistory, preferBackingTrack: boolean): string | null {
  const backing = entry.assets.find((asset) => asset.exists && asset.role === "backing" && mediaExtensions.has(path.extname(asset.path).toLowerCase()));
  const original = entry.assets.find((asset) => asset.exists && asset.role === "original" && mediaExtensions.has(path.extname(asset.path).toLowerCase()));
  const fallback = entry.playbackBundle.localAudioPath ?? entry.playbackBundle.localVideoPath;
  const ordered = preferBackingTrack ? [backing?.path, original?.path, fallback] : [original?.path, fallback, backing?.path];
  return ordered.find((candidate): candidate is string => Boolean(candidate && existsSync(candidate))) ?? null;
}

function recordingExportArguments(
  musicPath: string,
  vocalPath: string,
  outputPath: string,
  request: SaveRecordingTakeRequest,
  liftDb: number
): string[] {
  const duration = Math.max(0.1, Math.min(4 * 60 * 60, request.duration));
  const { filter, usesImpulse } = recordingMixFilter({
    vocalGain: request.vocalGain,
    musicGain: request.musicGain,
    reverb: normalizeRecordingReverb(request.reverb, 0),
    vocalOffsetMs: normalizeVocalOffsetMs(request.vocalOffsetMs),
    liftDb
  });
  const args = ["-y", "-i", musicPath, "-i", vocalPath];
  if (usesImpulse) {
    args.push("-i", reverbImpulseFile());
  }
  args.push("-filter_complex", filter, "-map", "[mix]", "-t", duration.toFixed(3));
  switch (request.exportFormat) {
    case "wav":
      args.push("-c:a", "pcm_s24le");
      break;
    case "mp3":
      args.push("-c:a", "libmp3lame", "-b:a", "256k");
      break;
    case "m4a":
    default:
      args.push("-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart");
      break;
  }
  args.push(outputPath);
  return args;
}

let reverbImpulsePath: string | null = null;

/** The Room's reverb as a WAV for ffmpeg, written once a run, so a change to the room reaches it. */
function reverbImpulseFile(): string {
  if (reverbImpulsePath && existsSync(reverbImpulsePath)) {
    return reverbImpulsePath;
  }
  const folder = path.join(app.getPath("userData"), "reverb");
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `room-${MIX_SAMPLE_RATE}.wav`);
  writeFileSync(file, reverbImpulseWav(MIX_SAMPLE_RATE));
  reverbImpulsePath = file;
  return file;
}

const loudnessByFile = new Map<string, number | null>();

/** Integrated loudness (EBU R128) of a file's first audio stream, kept per file, size and time. */
async function measuredLoudness(ffmpeg: string, filePath: string): Promise<number | null> {
  let key: string;
  try {
    const stats = statSync(filePath);
    key = `${filePath}\n${stats.size}\n${stats.mtimeMs}`;
  } catch {
    return null;
  }
  if (loudnessByFile.has(key)) {
    return loudnessByFile.get(key) ?? null;
  }
  const output = await new Promise<string>((resolve) => {
    const child = spawn(
      ffmpeg,
      ["-hide_banner", "-nostats", "-i", filePath, "-map", "0:a:0", "-af", "ebur128=framelog=quiet", "-f", "null", "-"],
      { stdio: ["ignore", "ignore", "pipe"] }
    );
    let text = "";
    child.stderr.on("data", (buffer: Buffer) => {
      text = (text + buffer.toString()).slice(-20_000);
    });
    child.on("error", () => resolve(""));
    child.on("close", () => resolve(text));
  });
  const value = loudnessFromEbur128(output);
  loudnessByFile.set(key, value);
  return value;
}

/** Mixes a take with the music; gives the lift the take got to meet the music (`vocalLevelDb`). */
async function renderRecordingMix(
  ffmpeg: string,
  musicPath: string,
  vocalPath: string,
  outputPath: string,
  request: SaveRecordingTakeRequest
): Promise<number> {
  const [takeLoudness, musicLoudness] = await Promise.all([
    measuredLoudness(ffmpeg, vocalPath),
    measuredLoudness(ffmpeg, musicPath)
  ]);
  const liftDb = vocalLiftDb(takeLoudness, musicLoudness);
  await runRuntimeCommand(
    ffmpeg,
    recordingExportArguments(musicPath, vocalPath, outputPath, request, liftDb),
    process.env,
    () => {}
  );
  return liftDb;
}

function normalizeVocalOffsetMs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }
  return Math.round(Math.max(-500, Math.min(500, value)));
}

function vocalOffsetFileToken(value: number): string {
  if (value > 0) {
    return `advance-${String(value).padStart(4, "0")}ms`;
  }
  if (value < 0) {
    return `delay-${String(Math.abs(value)).padStart(4, "0")}ms`;
  }
  return "centered";
}

async function saveRecordingTake(request: SaveRecordingTakeRequest): Promise<RecordingSaveResult> {
  const source = historyWithBundledSamples().find((entry) => entry.id === request.sourceSongPackageId);
  if (!source) {
    throw new Error("The source song package is no longer in the local library.");
  }

  const bytes = recordingCaptureBytes(request.data);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_RECORDING_CAPTURE_BYTES) {
    throw new Error("The microphone capture is empty or exceeds the 512 MB safety limit.");
  }
  if (!Number.isFinite(request.duration) || request.duration <= 0) {
    throw new Error("The microphone capture duration is invalid.");
  }

  const ffmpeg = recordingFfmpegExecutable();
  if (!ffmpeg) {
    throw new Error("VocalFlow could not find its bundled ffmpeg runtime. Reinstall the app and try again.");
  }

  const existingRecordings = loadRecordingIndex();
  const vocalOffsetMs = normalizeVocalOffsetMs(request.vocalOffsetMs);
  const sourceRecordings = existingRecordings.filter((recording) => recording.sourceSongPackageId === source.id);
  const now = new Date();
  const createdAt = now.toISOString();
  const id = randomUUID();
  const takeNumber = sourceRecordings.reduce((count, recording) => count + recording.takes.length, 0) + 1;
  const sourceTitle =
    String(request.sourceTitle ?? "").trim()
    || source.title?.trim()
    || path.basename(source.outputDir)
    || "Untitled song";
  const safeTitle = sanitizeOutputFolderLabel(sourceTitle);
  const folderStamp = createdAt.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const outputDir = path.join(recordingRootDir(), safeTitle, `${folderStamp}-${id.slice(0, 8)}`);
  const takesDir = path.join(outputDir, "takes");
  const exportsDir = path.join(outputDir, "exports");
  mkdirSync(takesDir, { recursive: true });
  mkdirSync(exportsDir, { recursive: true });

  const sourceCapturePath = path.join(takesDir, `capture-${id}${recordingCaptureExtension(request.mimeType)}`);
  const rawTakePath = path.join(takesDir, `take-${String(takeNumber).padStart(2, "0")}-vocal.wav`);
  await writeFile(sourceCapturePath, bytes);

  try {
    await runRuntimeCommand(
      ffmpeg,
      ["-y", "-i", sourceCapturePath, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-c:a", "pcm_s24le", rawTakePath],
      process.env,
      () => {}
    );
  } catch (error) {
    rmSync(outputDir, { recursive: true, force: true });
    throw new Error(`Could not convert the microphone take to WAV. ${error instanceof Error ? error.message : error}`);
  } finally {
    rmSync(sourceCapturePath, { force: true });
  }

  const recordingPackageId = `recording:${id}`;
  const take: RecordingTake = {
    id: `take:${randomUUID()}`,
    recordingPackageId,
    sourceSongPackageId: source.id,
    createdAt,
    updatedAt: createdAt,
    title: `Take ${String(takeNumber).padStart(2, "0")}`,
    path: rawTakePath,
    mimeType: "audio/wav",
    duration: request.duration,
    deviceId: request.deviceId ?? null,
    deviceLabel: request.deviceLabel ?? null,
    status: "complete"
  };

  let mixExport: RecordingExport | null = null;
  let warning: string | null = null;
  let vocalLevelDb: number | undefined;
  const musicPath = selectRecordingMusicPath(source, request.preferBackingTrack);
  if (musicPath) {
    const extension = request.exportFormat === "m4a" ? "m4a" : request.exportFormat;
    const mixPath = path.join(exportsDir, `take-${String(takeNumber).padStart(2, "0")}-mix.${extension}`);
    try {
      vocalLevelDb = await renderRecordingMix(ffmpeg, musicPath, rawTakePath, mixPath, request);
      mixExport = {
        id: `export:${randomUUID()}`,
        recordingPackageId,
        takeId: take.id,
        createdAt,
        path: mixPath,
        format: request.exportFormat,
        duration: request.duration
      };
    } catch (error) {
      warning = `The vocal WAV was saved, but the music mix could not be rendered. ${error instanceof Error ? error.message : error}`;
    }
  } else {
    warning = "The vocal WAV was saved. This song has no local backing/original track, so a music mix was not rendered.";
  }

  const recordingPackage: RecordingPackage = {
    id: recordingPackageId,
    packageType: "recordingPackage",
    sourceSongPackageId: source.id,
    title: `${sourceTitle} — ${take.title}`,
    createdAt,
    updatedAt: createdAt,
    outputDir,
    takes: [take],
    mix: {
      activeTakeId: take.id,
      vocalGain: Math.max(0, Math.min(2, request.vocalGain)),
      musicGain: Math.max(0, Math.min(2, request.musicGain)),
      reverb: normalizeRecordingReverb(request.reverb, 0),
      vocalLevelDb,
      vocalOffsetMs,
      preferBackingTrack: request.preferBackingTrack,
      exportFormat: request.exportFormat
    },
    exports: mixExport ? [mixExport] : []
  };

  writeFileSync(path.join(outputDir, "recording.json"), JSON.stringify(recordingPackage, null, 2), "utf-8");
  writeRecordingIndex([recordingPackage, ...existingRecordings]);

  const sourceManifest = readPackageManifest(source.outputDir);
  if (sourceManifest && sourceManifest.packageId === source.id) {
    writePackageManifest(source.outputDir, {
      ...sourceManifest,
      updatedAt: createdAt,
      recordings: [recordingPackage, ...(sourceManifest.recordings ?? []).filter((recording) => recording.id !== recordingPackage.id)]
    });
  }

  return { recordingPackage, take, mixExport, warning };
}

async function calibrateRecording(
  request: RecordingCalibrationRequest
): Promise<RecordingPackage> {
  const recording = loadRecordingIndex().find(
    (candidate) => candidate.id === request?.recordingPackageId
  );
  if (!recording) {
    throw new Error("The recording is no longer available.");
  }
  return updateRecordingMix({
    recordingPackageId: recording.id,
    vocalGain: recording.mix.vocalGain,
    musicGain: recording.mix.musicGain,
    reverb: recording.mix.reverb,
    vocalOffsetMs: normalizeVocalOffsetMs(request?.vocalOffsetMs),
    preferBackingTrack: recording.mix.preferBackingTrack,
    exportFormat: recording.mix.exportFormat
  });
}

function normalizeRecordingGain(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(2, value))
    : fallback;
}

function normalizeRecordingReverb(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(1, value))
    : fallback;
}

function normalizeRecordingExportFormat(value: unknown): RecordingExport["format"] {
  return value === "wav" || value === "mp3" || value === "m4a" ? value : "m4a";
}

function persistRecordingPackage(
  recordings: RecordingPackage[],
  updatedRecording: RecordingPackage,
  source: SavedJobHistory | undefined
): void {
  writeFileSync(
    path.join(updatedRecording.outputDir, "recording.json"),
    JSON.stringify(updatedRecording, null, 2),
    "utf-8"
  );
  writeRecordingIndex(recordings);

  if (!source) {
    return;
  }
  const sourceManifest = readPackageManifest(source.outputDir);
  if (sourceManifest && sourceManifest.packageId === source.id) {
    writePackageManifest(source.outputDir, {
      ...sourceManifest,
      updatedAt: updatedRecording.updatedAt,
      recordings: [
        updatedRecording,
        ...(sourceManifest.recordings ?? []).filter(
          (candidate) => candidate.id !== updatedRecording.id
        )
      ]
    });
  }
}

function isPathInside(parentPath: string, candidatePath: string): boolean {
  const relative = path.relative(path.resolve(parentPath), path.resolve(candidatePath));
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function updateRecordingMix(
  request: UpdateRecordingMixRequest
): Promise<RecordingPackage> {
  const recordings = loadRecordingIndex();
  const recordingIndex = recordings.findIndex(
    (recording) => recording.id === request?.recordingPackageId
  );
  if (recordingIndex < 0) {
    throw new Error("The recording is no longer available.");
  }

  const recording = recordings[recordingIndex];
  const take =
    recording.takes.find((candidate) => candidate.id === recording.mix.activeTakeId)
    ?? recording.takes[0];
  const recordingExport = recording.exports[0];
  const source = historyWithBundledSamples().find(
    (entry) => entry.id === recording.sourceSongPackageId
  );
  if (!take || !source) {
    throw new Error("This recording does not have the source files needed for remixing.");
  }
  if (!existsSync(take.path)) {
    throw new Error("The original vocal WAV is missing.");
  }

  const preferBackingTrack = Boolean(request?.preferBackingTrack);
  const musicPath = selectRecordingMusicPath(source, preferBackingTrack);
  if (!musicPath) {
    throw new Error("The source song no longer has a local music track.");
  }
  const ffmpeg = recordingFfmpegExecutable();
  if (!ffmpeg) {
    throw new Error("VocalFlow could not find its bundled ffmpeg runtime.");
  }

  const duration = take.duration ?? recordingExport?.duration;
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) {
    throw new Error("The recording duration is unavailable.");
  }

  const vocalGain = normalizeRecordingGain(request?.vocalGain, recording.mix.vocalGain);
  const musicGain = normalizeRecordingGain(request?.musicGain, recording.mix.musicGain);
  const reverb = normalizeRecordingReverb(request?.reverb, recording.mix.reverb ?? 0);
  const vocalOffsetMs = normalizeVocalOffsetMs(request?.vocalOffsetMs);
  const exportFormat = normalizeRecordingExportFormat(request?.exportFormat);
  const extension = exportFormat === "m4a" ? "m4a" : exportFormat;
  const updatedAt = new Date().toISOString();
  const exportStamp = updatedAt.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const exportsDir = path.join(recording.outputDir, "exports");
  mkdirSync(exportsDir, { recursive: true });
  const remixedPath = path.join(
    exportsDir,
    `mix-${exportStamp}-${vocalOffsetFileToken(vocalOffsetMs)}.${extension}`
  );
  const renderRequest: SaveRecordingTakeRequest = {
    sourceSongPackageId: recording.sourceSongPackageId,
    sourceTitle: source.title,
    data: new Uint8Array(),
    mimeType: take.mimeType,
    duration,
    deviceId: take.deviceId,
    deviceLabel: take.deviceLabel,
    vocalGain,
    musicGain,
    reverb,
    vocalOffsetMs,
    preferBackingTrack,
    exportFormat
  };

  const vocalLevelDb = await renderRecordingMix(ffmpeg, musicPath, take.path, remixedPath, renderRequest);

  const updatedExport: RecordingExport = {
    id: `export:${randomUUID()}`,
    recordingPackageId: recording.id,
    takeId: take.id,
    createdAt: updatedAt,
    path: remixedPath,
    format: exportFormat,
    duration
  };
  const updatedRecording: RecordingPackage = {
    ...recording,
    updatedAt,
    mix: {
      ...recording.mix,
      vocalGain,
      musicGain,
      reverb,
      vocalLevelDb,
      vocalOffsetMs,
      preferBackingTrack,
      exportFormat
    },
    exports: [updatedExport]
  };
  recordings[recordingIndex] = updatedRecording;
  persistRecordingPackage(recordings, updatedRecording, source);

  for (const previousExport of recording.exports) {
    if (
      previousExport.path !== remixedPath
      && isPathInside(exportsDir, previousExport.path)
      && existsSync(previousExport.path)
    ) {
      try {
        rmSync(previousExport.path, { force: true });
      } catch {
        // The new mix is already persisted; stale exports can be cleaned manually.
      }
    }
  }

  return updatedRecording;
}

function renameRecording(request: RenameRecordingRequest): RecordingPackage {
  const title = String(request?.title ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
  if (!title) {
    throw new Error("Enter a name for this recording.");
  }
  const recordings = loadRecordingIndex();
  const recordingIndex = recordings.findIndex(
    (recording) => recording.id === request?.recordingPackageId
  );
  if (recordingIndex < 0) {
    throw new Error("The recording is no longer available.");
  }

  const recording = recordings[recordingIndex];
  const updatedAt = new Date().toISOString();
  const activeTakeId = recording.mix.activeTakeId ?? recording.takes[0]?.id;
  const updatedRecording: RecordingPackage = {
    ...recording,
    title,
    updatedAt,
    takes: recording.takes.map((take) =>
      take.id === activeTakeId ? { ...take, title, updatedAt } : take
    )
  };
  recordings[recordingIndex] = updatedRecording;
  const source = historyWithBundledSamples().find(
    (entry) => entry.id === recording.sourceSongPackageId
  );
  persistRecordingPackage(recordings, updatedRecording, source);
  return updatedRecording;
}

function deleteRecording(recordingPackageId: string): RecordingPackage[] {
  const recordings = loadRecordingIndex();
  const recording = recordings.find((candidate) => candidate.id === recordingPackageId);
  if (!recording) {
    return recordings;
  }

  const rootDir = recordingRootDir();
  if (!isPathInside(rootDir, recording.outputDir)) {
    throw new Error("The recording folder is outside the managed recordings directory.");
  }
  rmSync(recording.outputDir, { recursive: true, force: true });
  const remaining = recordings.filter((candidate) => candidate.id !== recording.id);
  writeRecordingIndex(remaining);

  const source = historyWithBundledSamples().find(
    (entry) => entry.id === recording.sourceSongPackageId
  );
  if (source) {
    const sourceManifest = readPackageManifest(source.outputDir);
    if (sourceManifest && sourceManifest.packageId === source.id) {
      writePackageManifest(source.outputDir, {
        ...sourceManifest,
        updatedAt: new Date().toISOString(),
        recordings: (sourceManifest.recordings ?? []).filter(
          (candidate) => candidate.id !== recording.id
        )
      });
    }
  }
  return remaining;
}

function writeHistoryFile(): void {
  mkdirSync(path.dirname(historyFilePath()), { recursive: true });
  writeFileSync(historyFilePath(), JSON.stringify(savedHistory, null, 2), "utf-8");
}

function historyFilePath(): string {
  return path.join(app.getPath("userData"), "history.json");
}

function loadHiddenSampleIds(): void {
  try {
    if (!existsSync(hiddenSamplesFilePath())) {
      hiddenSampleIds = new Set();
      return;
    }
    const parsed = JSON.parse(readFileSync(hiddenSamplesFilePath(), "utf-8")) as string[];
    hiddenSampleIds = new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string" && (id.startsWith("sample:") || id.startsWith("disk:"))) : []);
  } catch {
    hiddenSampleIds = new Set();
  }
}

function writeHiddenSamplesFile(): void {
  mkdirSync(path.dirname(hiddenSamplesFilePath()), { recursive: true });
  writeFileSync(hiddenSamplesFilePath(), JSON.stringify([...hiddenSampleIds].sort(), null, 2), "utf-8");
}

function hiddenSamplesFilePath(): string {
  return path.join(app.getPath("userData"), "hidden-samples.json");
}

function registerHistoryAccess(entry: SavedJobHistory): void {
  if (entry.outputDir) {
    knownOutputDirs.add(path.resolve(entry.outputDir));
  }
  for (const asset of entry.assets) {
    knownFilePaths.add(path.resolve(asset.path));
  }
  for (const file of entry.generatedFiles) {
    knownFilePaths.add(path.resolve(file));
  }
}

function refreshHistoryEntry(entry: SavedJobHistory): SavedJobHistory {
  const sourceAssets = entry.assets.length > 0 ? entry.assets : discoverAssets(entry, entry).assets;
  const refreshedAssets = sourceAssets.map((asset) => {
    const refreshed = classifyAsset(asset.path);
    return {
      ...asset,
      role: asset.role ?? refreshed.role,
      exists: existsSync(asset.path)
    };
  });
  const assets = pruneHistoryAssets(entry, refreshedAssets)
    .filter((asset) => entry.workflowMode !== "karaoke" || !isKaraokeHiddenAsset(asset));
  const generatedFiles = entry.generatedFiles.filter((file) => {
    const asset = classifyAsset(file);
    return entry.workflowMode !== "karaoke" || !isKaraokeHiddenAsset(asset);
  });
  const sourceUrl = entry.sourceUrl ?? sourceUrlForInput(entry.input);
  return {
    ...entry,
    generatedFiles,
    assets,
    sourceUrl,
    primarySubtitle: selectPrimarySubtitle(assets),
    primaryMedia: selectPrimaryMedia(entry, assets),
    playbackBundle: buildPlaybackBundle(entry, assets)
  };
}

function pruneHistoryAssets(entry: SavedJobHistory, assets: GeneratedAsset[]): GeneratedAsset[] {
  if (entry.input.startsWith("sample:")) {
    return assets;
  }

  const sourceId = sourceMediaIdForEntry(entry);
  if (sourceId) {
    const matching = assets.filter((asset) => assetPathContainsMediaId(asset.path, sourceId));
    if (matching.length > 0) {
      return matching;
    }
  }

  const reviewKey = historyAssetFamilyKey(entry);
  if (!reviewKey) {
    return assets;
  }

  const matching = assets.filter((asset) => keysReferToSameMedia(mediaFamilyKey(asset.path), reviewKey));
  return matching.length > 0 ? matching : assets;
}

function sourceMediaIdForEntry(entry: Pick<SavedJobHistory, "input" | "sourceUrl">): string | null {
  const sourceUrl = entry.sourceUrl ?? sourceUrlForInput(entry.input);
  if (!sourceUrl) {
    return null;
  }
  return sourceMediaIdFromUrl(sourceUrl);
}

function sourceMediaIdFromUrl(value: string): string | null {
  try {
    const url = new URL(value);
    const hostname = url.hostname.replace(/^www\./, "").toLowerCase();
    if (hostname === "youtu.be") {
      return normalizeMediaId(url.pathname.split("/").filter(Boolean)[0] ?? "");
    }
    if (hostname.endsWith("youtube.com")) {
      return normalizeMediaId(url.searchParams.get("v") ?? url.pathname.match(/^\/(?:shorts|embed|live)\/([^/?#]+)/)?.[1] ?? "");
    }
    if (hostname.endsWith("bilibili.com") || hostname === "b23.tv") {
      return normalizeMediaId(url.pathname.match(/\/video\/([^/?#]+)/)?.[1] ?? url.pathname.split("/").filter(Boolean)[0] ?? "");
    }
  } catch {
    return null;
  }
  return null;
}

function normalizeMediaId(value: string): string | null {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  return normalized || null;
}

function assetPathContainsMediaId(filePath: string, mediaId: string): boolean {
  return normalizeMediaId(path.basename(filePath))?.includes(mediaId) ?? false;
}

function historyAssetFamilyKey(entry: Pick<SavedJobHistory, "input" | "primaryMedia" | "primarySubtitle" | "playbackBundle" | "assets">): string {
  const candidates = [
    !isHttpUrl(entry.input) ? entry.input : "",
    entry.playbackBundle.localAudioPath,
    entry.playbackBundle.localVideoPath,
    entry.primaryMedia,
    entry.primarySubtitle,
    entry.assets.find((asset) => asset.exists && asset.role === "original")?.path,
    entry.assets.find((asset) => asset.exists && (asset.type === "media" || asset.type === "stem"))?.path
  ];

  for (const candidate of candidates) {
    const key = candidate ? mediaFamilyKey(candidate) : "";
    if (key) {
      return key;
    }
  }
  return "";
}

function dedupeHistoryEntries(entries: SavedJobHistory[]): SavedJobHistory[] {
  const deduped: SavedJobHistory[] = [];

  for (const entry of entries) {
    const entryKey = historyPackageKey(entry);
    const existingIndex = deduped.findIndex((item) => item.id === entry.id || (entryKey && historyPackageKey(item) === entryKey));
    if (existingIndex === -1) {
      deduped.push(entry);
      continue;
    }
    deduped[existingIndex] = mergeHistoryEntries(deduped[existingIndex], entry);
  }

  return deduped
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    .slice(0, 100);
}

function mergeHistoryEntries(primary: SavedJobHistory, secondary: SavedJobHistory): SavedJobHistory {
  const newest = Date.parse(secondary.createdAt) >= Date.parse(primary.createdAt) ? secondary : primary;
  const oldest = newest === secondary ? primary : secondary;
  const mergedAssets = uniqueAssets([...primary.assets, ...secondary.assets]);
  const mergedInput = newest.input || oldest.input;
  const mergedSourceUrl = newest.sourceUrl ?? oldest.sourceUrl ?? sourceUrlForInput(mergedInput);
  const merged: SavedJobHistory = {
    ...newest,
    id: primary.id,
    title: newest.title ?? oldest.title,
    input: mergedInput,
    workflowMode: primary.workflowMode === "karaoke" || secondary.workflowMode === "karaoke" ? "karaoke" : newest.workflowMode,
    outputDir: newest.outputDir || oldest.outputDir,
    generatedFiles: uniquePaths([...primary.generatedFiles, ...secondary.generatedFiles]),
    assets: mergedAssets,
    sourceUrl: mergedSourceUrl,
    primarySubtitle: selectPrimarySubtitle(mergedAssets),
    primaryMedia: null,
    playbackBundle: newest.playbackBundle
  };

  merged.assets = pruneHistoryAssets(merged, mergedAssets);
  merged.generatedFiles = uniquePaths(merged.generatedFiles).filter((file) => merged.assets.some((asset) => path.resolve(asset.path) === path.resolve(file)));
  merged.primarySubtitle = selectPrimarySubtitle(merged.assets);
  merged.primaryMedia = selectPrimaryMedia(merged, merged.assets);
  merged.playbackBundle = buildPlaybackBundle(merged, merged.assets);
  registerHistoryAccess(merged);
  return merged;
}

function uniqueAssets(assets: GeneratedAsset[]): GeneratedAsset[] {
  const byPath = new Map<string, GeneratedAsset>();
  for (const asset of assets) {
    const resolved = path.resolve(asset.path);
    const refreshed = classifyAsset(resolved);
    const existing = byPath.get(resolved);
    byPath.set(resolved, {
      ...refreshed,
      ...existing,
      ...asset,
      path: resolved,
      role: asset.role ?? existing?.role ?? refreshed.role,
      exists: existsSync(resolved)
    });
  }
  return [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path));
}

function historyPackageKey(entry: Pick<SavedJobHistory, "input" | "sourceUrl" | "primaryMedia" | "primarySubtitle" | "playbackBundle" | "assets">): string {
  const sourceUrl = entry.sourceUrl ?? sourceUrlForInput(entry.input);
  if (sourceUrl) {
    return `url:${normalizeSourceUrl(sourceUrl)}`;
  }

  const input = entry.input.trim();
  if (input.startsWith("sample:")) {
    return input.toLowerCase();
  }
  if (input && !isHttpUrl(input)) {
    return `file:${path.resolve(input).toLowerCase()}`;
  }

  const mediaCandidate =
    entry.playbackBundle.localAudioPath ??
    entry.playbackBundle.localVideoPath ??
    entry.primaryMedia ??
    entry.primarySubtitle ??
    entry.assets.find((asset) => asset.exists && asset.role === "original")?.path ??
    entry.assets.find((asset) => asset.exists && (asset.type === "media" || asset.type === "stem"))?.path ??
    "";
  const mediaKey = mediaCandidate ? mediaFamilyKey(mediaCandidate) : "";
  return mediaKey ? `media:${mediaKey}` : `input:${input.toLowerCase()}`;
}

/**
 * Build a stable identity for the package manifest. Mirrors
 * {@link historyPackageKey} for URL/sample/local-file inputs but produces a
 * structured {@link PackageSourceKey} that records both the canonical key
 * and the `origin` enum the renderer can branch on for display.
 */
function derivePackageSourceKey(entry: Pick<SavedJobHistory, "input" | "sourceUrl">): PackageSourceKey {
  const rawInput = entry.input?.trim() ?? "";
  const sourceUrl = entry.sourceUrl ?? sourceUrlForInput(rawInput);

  if (sourceUrl) {
    const normalized = normalizeSourceUrl(sourceUrl);
    let origin: PackageSourceKey["origin"] = "url";
    if (normalized.startsWith("youtube:")) {
      origin = "youtube";
    } else if (normalized.startsWith("bilibili:")) {
      origin = "bilibili";
    }
    return { key: `url:${normalized}`, origin, rawInput };
  }

  if (rawInput.startsWith("sample:")) {
    return { key: rawInput.toLowerCase(), origin: "sample", rawInput };
  }

  if (rawInput && !isHttpUrl(rawInput)) {
    return { key: `file:${path.resolve(rawInput).toLowerCase()}`, origin: "local", rawInput };
  }

  return { key: `input:${rawInput.toLowerCase()}`, origin: "url", rawInput };
}

function normalizeSourceUrl(value: string): string {
  try {
    const url = new URL(value);
    const hostname = url.hostname.replace(/^www\./, "").toLowerCase();
    if (hostname === "youtu.be") {
      return `youtube:${url.pathname.split("/").filter(Boolean)[0] ?? ""}`;
    }
    if (hostname.endsWith("youtube.com")) {
      const videoId =
        url.searchParams.get("v") ??
        url.pathname.match(/^\/(?:shorts|embed|live)\/([^/?#]+)/)?.[1] ??
        "";
      return videoId ? `youtube:${videoId}` : `${hostname}${url.pathname}`;
    }
    if (hostname.endsWith("bilibili.com") || hostname === "b23.tv") {
      const biliId = url.pathname.match(/\/video\/([^/?#]+)/)?.[1] ?? url.pathname.split("/").filter(Boolean)[0] ?? "";
      return biliId ? `bilibili:${biliId.toLowerCase()}` : `${hostname}${url.pathname}`;
    }
    return `${hostname}${url.pathname.replace(/\/$/, "")}`;
  } catch {
    return value.trim().toLowerCase();
  }
}

function historyWithBundledSamples(): SavedJobHistory[] {
  return dedupeHistoryEntries([...savedHistory, ...unlistedDiskSongs(), ...loadBundledSampleHistory()]);
}

// Songs in the default output folder that no history entry covers. The folder is read when the
// history loads and again when a job ends; each call only checks the result against the history.
let diskSongHistory: SavedJobHistory[] = [];
const DISK_SONG_PREFIX = "disk:";

function rescanDiskSongs(): void {
  try {
    diskSongHistory = scanDiskSongs(defaultDesktopOutputRoot(), reviewExtensions)
      .map((song): SavedJobHistory | null => {
        const context = { input: song.sourceUrl ?? "", workflowMode: "karaoke" as const };
        const assets = song.files.map((file) => classifyAsset(file)).filter((asset) => !isKaraokeHiddenAsset(asset));
        const playbackBundle = buildPlaybackBundle(context, assets);
        if (!playbackBundle.controllable) {
          return null;
        }
        return {
          id: `${DISK_SONG_PREFIX}${song.mediaId}`,
          title: song.title,
          input: context.input,
          workflowMode: "karaoke",
          createdAt: song.createdAt,
          outputDir: song.directory,
          generatedFiles: assets.map((asset) => asset.path),
          assets,
          sourceUrl: song.sourceUrl,
          primarySubtitle: selectPrimarySubtitle(assets),
          primaryMedia: selectPrimaryMedia(context, assets),
          playbackBundle
        };
      })
      .filter((entry): entry is SavedJobHistory => Boolean(entry));
  } catch {
    diskSongHistory = [];
  }
}

function unlistedDiskSongs(): SavedJobHistory[] {
  if (diskSongHistory.length === 0) {
    return [];
  }
  const listed = new Set<string>(savedHistory.flatMap(mediaIdsCoveredBy));
  return diskSongHistory.filter((entry) => {
    const mediaId = comparableMediaId(entry.id.slice(DISK_SONG_PREFIX.length));
    return (
      !hiddenSampleIds.has(entry.id) && !hiddenSampleIds.has(`${DISK_SONG_PREFIX}${mediaId}`) && !listed.has(mediaId)
    );
  });
}

// The songs in the output folder that a history entry stands for, as comparable media ids.
function mediaIdsCoveredBy(entry: SavedJobHistory): string[] {
  const sourceId = sourceMediaIdForEntry(entry);
  if (sourceId) {
    // An entry made from a link is known by the link alone: old ones also list other songs' files
    // from the folder they once shared.
    return [comparableMediaId(sourceId)];
  }
  // A local file's entry is known by the id in its own files.
  const ids = new Set<string>();
  for (const asset of entry.assets) {
    const mediaId = path.basename(asset.path).match(/\[([A-Za-z0-9_-]{6,20})\]/)?.[1];
    if (mediaId) {
      ids.add(comparableMediaId(mediaId));
    }
  }
  return [...ids];
}

function loadBundledSampleHistory(): SavedJobHistory[] {
  const sampleRoot = samplePackagesDirectory();
  if (!existsSync(sampleRoot)) {
    return [];
  }

  return readdirSync(sampleRoot)
    .map((entry) => path.join(sampleRoot, entry))
    .filter((entryPath) => {
      try {
        return statSync(entryPath).isDirectory();
      } catch {
        return false;
      }
    })
    .map((directory) => readSamplePackage(directory))
    .filter((entry): entry is SavedJobHistory => Boolean(entry))
    .filter((entry) => !hiddenSampleIds.has(entry.id));
}

function readSamplePackage(directory: string): SavedJobHistory | null {
  const manifestPath = path.join(directory, "manifest.json");
  if (!existsSync(manifestPath)) {
    return null;
  }

  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as SamplePackageManifest;
    const assets = (manifest.assets ?? []).map((asset) => {
      const resolvedPath = path.resolve(directory, asset.path);
      const classified = classifyAsset(resolvedPath);
      return {
        ...classified,
        ...asset,
        path: resolvedPath,
        role: asset.role ?? classified.role,
        exists: existsSync(resolvedPath)
      } satisfies GeneratedAsset;
    });
    const sourceUrl = manifest.sourceUrl ?? null;
    const entry: SavedJobHistory = {
      id: `sample:${manifest.id}`,
      title: manifest.title,
      input: manifest.input ?? `sample:${manifest.id}`,
      workflowMode: manifest.workflowMode ?? "karaoke",
      createdAt: "2000-01-01T00:00:00.000Z",
      outputDir: directory,
      generatedFiles: assets.map((asset) => asset.path),
      assets,
      sourceUrl,
      primarySubtitle: resolveSampleAssetPath(directory, manifest.primarySubtitle) ?? selectPrimarySubtitle(assets),
      primaryMedia: resolveSampleAssetPath(directory, manifest.primaryMedia) ?? selectPrimaryMedia({ input: manifest.input ?? "", workflowMode: manifest.workflowMode ?? "karaoke" }, assets),
      playbackBundle: buildPlaybackBundle({ input: manifest.input ?? "", workflowMode: manifest.workflowMode ?? "karaoke" }, assets)
    };
    if (!entry.playbackBundle.controllable || !entry.primarySubtitle) {
      return null;
    }
    registerHistoryAccess(entry);
    return refreshHistoryEntry(entry);
  } catch {
    return null;
  }
}

function resolveSampleAssetPath(directory: string, value?: string | null): string | null {
  return value ? path.resolve(directory, value) : null;
}

function samplePackagesDirectory(): string {
  return app.isPackaged ? path.join(process.resourcesPath, "samples") : path.join(__dirname, "../../samples");
}

function rebuildKnownReviewFiles(entries: SavedJobHistory[] = savedHistory): void {
  knownFilePaths.clear();
  knownOutputDirs.clear();
  for (const entry of entries) {
    registerHistoryAccess(entry);
  }
}

function assertKnownReviewFile(targetPath: string, allowedExtensions: Set<string>): string {
  const resolved = path.resolve(targetPath);
  const extension = path.extname(resolved).toLowerCase();
  if (!knownFilePaths.has(resolved) || !allowedExtensions.has(extension)) {
    throw new Error("File is not available in the current review history.");
  }
  if (!existsSync(resolved)) {
    throw new Error("File no longer exists on disk.");
  }
  return resolved;
}

function isSavedHistoryEntry(value: unknown): value is SavedJobHistory {
  if (!value || typeof value !== "object") {
    return false;
  }
  const entry = value as Partial<SavedJobHistory>;
  return (
    typeof entry.id === "string" &&
    typeof entry.input === "string" &&
    typeof entry.createdAt === "string" &&
    typeof entry.outputDir === "string" &&
    Array.isArray(entry.generatedFiles) &&
    Array.isArray(entry.assets)
  );
}

function uniquePaths(values: string[]): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    if (value) {
      seen.add(path.resolve(value));
    }
  }
  return [...seen];
}

/**
 * A cookies file from the browser profile chosen for the job's site (`profileSignIn.ts`), read right
 * before the job so it carries the session the browser holds now; removed when the job ends. Only
 * when the job names no cookies or browser itself. `null` when no profile is chosen or it is not
 * signed in; the job then goes as before (the separate sign-in's file, or none).
 */
async function jobProfileCookies(options: JobOptions, jobId: string, log: RuntimeLog): Promise<string | null> {
  if (options.cookies.trim() || options.browser.trim()) return null;
  const site: AccountSite | null = isYoutubeUrl(options.input) ? "youtube" : isBilibiliUrl(options.input) ? "bilibili" : null;
  if (!site || !chosenProfile(app.getPath("userData"), site)) return null;
  try {
    const file = await profileCookieFile(app.getPath("userData"), site, `job-${jobId}`);
    log(file ? "[sign-in] Signed in with the chosen browser profile.\n" : "[sign-in] The chosen browser profile is not signed in; going without an account.\n");
    return file;
  } catch (error) {
    log(`[sign-in] Could not read the chosen browser profile: ${error instanceof Error ? error.message : String(error)}\n`);
    return null;
  }
}

function buildCommandPreview(options: JobOptions, runtime?: PreparedRuntime, profileCookies: string | null = null): CommandPreview {
  const invocation = audioSubtitlesInvocation(runtime);
  const command = invocation.command;
  const args = [...invocation.argsPrefix, ...buildAudioSubtitlesArgs(withAutomaticLocalFallback(options), profileCookies)];
  return {
    command,
    args,
    display: [quoteForDisplay(command), ...args.map(quoteForDisplay)].join(" ")
  };
}

async function prepareAudioRuntime(options: JobOptions, log: RuntimeLog): Promise<PreparedRuntime> {
  const bundledPython = bundledPythonInvocation();
  if (app.isPackaged && !bundledPython) {
    throw new Error("Bundled runtime is incomplete: Python is missing. Reinstall VocalFlow from a verified installer. No system Python installation is required.");
  }
  const pathDirs = [
    bundledPython ? path.dirname(bundledPython.command) : null,
    venvBinDir(runtimeVenvDir()),
    bundledFfmpegDir(),
    path.join(homedir(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin"
  ].filter((item): item is string => Boolean(item));
  const env = withHuggingFaceEnv(withPath(process.env, pathDirs));
  const needs = runtimeNeeds(options);

  if (!needs.ytDlp && !needs.whisper && !needs.separator && !needs.zhconv) {
    return { env };
  }

  const basePython = bundledPython ?? pythonInvocation();
  if (!basePython) {
    throw new Error(
      "VocalFlow could not find Python. Reinstall the app and try again; the installer should include a bundled Python runtime."
    );
  }

  if (app.isPackaged && bundledPython) {
    const bundledEnv = withHuggingFaceEnv(
      withPath(
        {
          ...env,
          AUDIO_SUBTITLES_PYTHON: bundledPython.command,
          PYTHONNOUSERSITE: "1",
          PYTHONDONTWRITEBYTECODE: "1",
          PIP_DISABLE_PIP_VERSION_CHECK: "1"
        },
        pathDirs
      )
    );
    const bundledMissing = await missingRuntimePackages(bundledPython.command, needs, bundledEnv);
    if (bundledMissing.length === 0) {
      log("[runtime] Using complete offline runtime bundled with VocalFlow Studio.\n");
      return { env: bundledEnv, python: bundledPython };
    }
    throw new Error(
      `Bundled runtime is incomplete: ${bundledMissing.join(", ")} failed its import check. ` +
      "Reinstall VocalFlow from a verified installer. Automatic dependency downloads are disabled for packaged apps."
    );
  }

  const venvDir = runtimeVenvDir();
  const venvPython = runtimeVenvPython(venvDir);
  mkdirSync(path.dirname(venvDir), { recursive: true });

  if (!existsSync(venvPython)) {
    log("[runtime] Preparing first-run Python environment. This can take a minute.\n");
    await runRuntimeCommand(basePython.command, [...basePython.argsPrefix, "-m", "venv", venvDir], env, log);
  }

  const venvPythonInvocation = { command: venvPython, argsPrefix: [] };
  const runtimeEnv = withHuggingFaceEnv(
    withPath(
      {
        ...env,
        AUDIO_SUBTITLES_PYTHON: venvPython,
        AUDIO_SUBTITLES_VENV: venvDir,
        PYTHONNOUSERSITE: "1",
        PYTHONDONTWRITEBYTECODE: "1",
        PIP_DISABLE_PIP_VERSION_CHECK: "1"
      },
      pathDirs
    )
  );

  try {
    await ensurePip(venvPython, runtimeEnv, log);
  } catch (error) {
    log(`[runtime] Existing Python environment is unusable; recreating it. ${error instanceof Error ? error.message : ""}\n`);
    rmSync(venvDir, { recursive: true, force: true });
    await runRuntimeCommand(basePython.command, [...basePython.argsPrefix, "-m", "venv", venvDir], env, log);
    await ensurePip(venvPython, runtimeEnv, log);
  }

  const missingPackages = await missingRuntimePackages(venvPython, needs, runtimeEnv);

  if (missingPackages.length > 0) {
    log(`[runtime] Installing ${missingPackages.join(", ")}. First run may take several minutes.\n`);
    await runRuntimeCommand(venvPython, ["-m", "pip", "install", "--upgrade", "pip", "wheel", "setuptools"], runtimeEnv, log);
    await runRuntimeCommand(venvPython, ["-m", "pip", "install", "--upgrade", ...missingPackages], runtimeEnv, log);
  }

  log("[runtime] Runtime ready.\n");
  return { env: runtimeEnv, python: venvPythonInvocation };
}

async function missingRuntimePackages(
  python: string,
  needs: RuntimeNeeds,
  env: NodeJS.ProcessEnv
): Promise<string[]> {
  const missingPackages: string[] = [];
  if (needs.ytDlp && !(await pythonCheck(python, runtimePackageChecks.ytDlp, env))) {
    missingPackages.push(runtimePackages.ytDlp);
  }
  if (needs.whisper && !(await pythonCheck(python, runtimePackageChecks.whisper, env))) {
    missingPackages.push(runtimePackages.whisper);
  }
  if (needs.separator && !(await pythonCheck(python, runtimePackageChecks.separator, env))) {
    missingPackages.push(runtimePackages.separator);
  }
  if (needs.zhconv && !(await pythonCheck(python, runtimePackageChecks.zhconv, env))) {
    missingPackages.push(runtimePackages.zhconv);
  }
  return missingPackages;
}

const YOUTUBE_SEARCH_PLACEHOLDER_URL = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
const MEDIA_SEARCH_MAX_QUERY_CHARS = 200;
const MEDIA_SEARCH_MAX_RESULTS = MEDIA_SEARCH_PAGE_SIZE;
const MEDIA_SEARCH_MAX_PAGE = 5;
const MEDIA_SEARCH_TIMEOUT_MS = 55_000;

function ytdlpSearchPlaceholderOptions(): JobOptions {
  return {
    input: YOUTUBE_SEARCH_PLACEHOLDER_URL,
    workflowMode: "subtitle",
    outputDir: "",
    subtitleSource: "platform",
    localFallback: false,
    separate: false,
    saveAudio: false,
    keepPlatformSubs: false,
    simplifiedChinese: false,
    model: "small",
    language: "",
    subLangs: "",
    browser: "",
    cookies: "",
    formats: ["srt"]
  };
}

function normalizeYoutubeWatchUrl(entry: Record<string, unknown>, fallbackId: string): string {
  const page = entry.webpage_url;
  if (typeof page === "string" && page.startsWith("http")) {
    return page;
  }
  const u = entry.url;
  if (typeof u === "string" && u.startsWith("http")) {
    return u;
  }
  if (typeof u === "string" && u.startsWith("//")) {
    return `https:${u}`;
  }
  return `https://www.youtube.com/watch?v=${fallbackId}`;
}

function normalizeBilibiliWatchUrl(entry: Record<string, unknown>, fallbackId: string): string {
  const page = entry.webpage_url;
  if (typeof page === "string" && page.startsWith("http")) {
    return page;
  }
  const u = entry.url;
  if (typeof u === "string" && u.startsWith("http")) {
    return u;
  }
  if (typeof u === "string" && u.startsWith("//")) {
    return `https:${u}`;
  }
  if (typeof u === "string" && /^BV[0-9A-Za-z]+$/i.test(u)) {
    return `https://www.bilibili.com/video/${u}`;
  }
  return `https://www.bilibili.com/video/${fallbackId}`;
}

function entryThumbnail(entry: Record<string, unknown>): string | undefined {
  const thumbnail = entry.thumbnail;
  if (typeof thumbnail !== "string") {
    return undefined;
  }
  if (thumbnail.startsWith("http")) {
    return thumbnail;
  }
  return thumbnail.startsWith("//") ? `https:${thumbnail}` : undefined;
}

function parseMediaSearchStdout(stdout: string, platform: "youtube" | "bilibili"): YoutubeSearchResult[] {
  const results: YoutubeSearchResult[] = [];
  for (const line of stdout.split("\n")) {
    if (line.trim().length < 3) {
      continue;
    }
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const idRaw = j.id;
    if (typeof idRaw !== "string" || !idRaw) {
      continue;
    }
    const title = typeof j.title === "string" ? j.title : "Untitled";
    const channel =
      (typeof j.channel === "string" && j.channel) || (typeof j.uploader === "string" && j.uploader) || "";
    let durationLabel = "";
    let durationSec: number | null = null;
    const durationRaw = j.duration;
    if (typeof durationRaw === "number" && Number.isFinite(durationRaw) && durationRaw >= 0) {
      const seconds = Math.floor(durationRaw);
      durationSec = seconds;
      durationLabel = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    }
    results.push({
      videoId: idRaw,
      title,
      url: platform === "bilibili" ? normalizeBilibiliWatchUrl(j, idRaw) : normalizeYoutubeWatchUrl(j, idRaw),
      channel,
      durationLabel,
      durationSec,
      platform,
      thumbnailUrl: entryThumbnail(j)
    });
  }
  return results;
}

function searchPage(value: unknown): number {
  const page = Math.floor(Number(value));
  return Number.isFinite(page) ? Math.min(Math.max(page, 1), MEDIA_SEARCH_MAX_PAGE) : 1;
}

/**
 * One search over the sources chosen in Settings, joined and ranked. A source that fails is left
 * out; the search fails only when every source did.
 */
async function runSourcesSearch(
  query: string,
  appendKaraoke: boolean,
  page = 1,
  asked?: unknown
): Promise<YoutubeSearchResult[]> {
  const chosen = normalizeSearchSources(userSettings.searchSources, defaultSearchSources());
  const sources = Array.isArray(asked) ? normalizeSearchSources(asked, chosen) : chosen;
  const found = await Promise.allSettled(
    sources.map((source) =>
      source === "youtube" ? runYoutubeSearch(query, appendKaraoke, page) : runBilibiliSearch(query, appendKaraoke, page)
    )
  );
  if (found.every((batch) => batch.status === "rejected")) {
    throw (found[0] as PromiseRejectedResult).reason;
  }
  return mergeMediaSearchResults(
    found.map((batch) => (batch.status === "fulfilled" ? batch.value : null)),
    query
  );
}

async function runMediaSearch(
  platform: "youtube" | "bilibili",
  query: string,
  appendKaraoke: boolean,
  page = 1
): Promise<YoutubeSearchResult[]> {
  const trimmed = query.trim().replace(/\s+/g, " ");
  if (!trimmed) {
    throw new Error("Search query is empty.");
  }
  if (trimmed.length > MEDIA_SEARCH_MAX_QUERY_CHARS) {
    throw new Error(`Search query is too long (max ${MEDIA_SEARCH_MAX_QUERY_CHARS} characters).`);
  }
  let effective = appendKaraoke ? `${trimmed} karaoke` : trimmed;
  if (effective.length > MEDIA_SEARCH_MAX_QUERY_CHARS) {
    effective = effective.slice(0, MEDIA_SEARCH_MAX_QUERY_CHARS);
  }

  const runtime = await prepareAudioRuntime(ytdlpSearchPlaceholderOptions(), () => {});
  const python = runtime.python?.command;
  if (!python) {
    throw new Error("Python runtime is not available for yt-dlp.");
  }

  const searchPrefix = platform === "bilibili" ? "bilisearch" : "ytsearch";
  // yt-dlp's search has no pages: a later page asks for everything up to it and keeps the tail.
  const searchArg = `${searchPrefix}${MEDIA_SEARCH_MAX_RESULTS * page}:${effective}`;
  const args = ["-m", "yt_dlp", ...bundledYtdlpRuntimeArgs(python), "-j", "--no-playlist", "--flat-playlist", "--socket-timeout", "20", searchArg];

  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn(python, args, {
      env: runtime.env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`${platform === "bilibili" ? "Bilibili" : "YouTube"} search timed out.`));
    }, MEDIA_SEARCH_TIMEOUT_MS);
    child.stdout.on("data", (b: Buffer) => {
      out += b.toString();
    });
    child.stderr.on("data", (b: Buffer) => {
      err += b.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(out);
        return;
      }
      reject(new Error(err.trim() || `yt-dlp ${platform} search failed (exit ${code ?? "unknown"}).`));
    });
  });

  return parseMediaSearchStdout(stdout, platform).slice(MEDIA_SEARCH_MAX_RESULTS * (page - 1));
}

async function runYoutubeSearch(query: string, appendKaraoke: boolean, page = 1): Promise<YoutubeSearchResult[]> {
  return runMediaSearch("youtube", query, appendKaraoke, page);
}

async function runBilibiliSearch(query: string, appendKaraoke: boolean, page = 1): Promise<YoutubeSearchResult[]> {
  try {
    return await runBilibiliWebSearch(query, appendKaraoke, page);
  } catch (error) {
    console.warn(`[bilibili-search] web API search failed; using yt-dlp fallback. ${error instanceof Error ? error.message : ""}`);
    return runMediaSearch("bilibili", query, appendKaraoke, page);
  }
}

async function runBilibiliWebSearch(query: string, appendKaraoke: boolean, page = 1): Promise<YoutubeSearchResult[]> {
  const trimmed = query.trim().replace(/\s+/g, " ");
  if (!trimmed) {
    throw new Error("Search query is empty.");
  }
  let effective = appendKaraoke ? `${trimmed} karaoke` : trimmed;
  if (effective.length > MEDIA_SEARCH_MAX_QUERY_CHARS) {
    effective = effective.slice(0, MEDIA_SEARCH_MAX_QUERY_CHARS);
  }

  const url = new URL("https://api.bilibili.com/x/web-interface/search/type");
  url.searchParams.set("search_type", "video");
  url.searchParams.set("keyword", effective);
  url.searchParams.set("page", String(page));
  url.searchParams.set("page_size", String(MEDIA_SEARCH_MAX_RESULTS));

  const buvid = `XY${randomUUID().replaceAll("-", "").toUpperCase()}`;
  const response = await fetch(url, {
    headers: {
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      Cookie: `buvid3=${buvid}; buvid4=${buvid}; b_nut=${Math.floor(Date.now() / 1000)};`,
      Origin: "https://search.bilibili.com",
      Referer: `https://search.bilibili.com/all?keyword=${encodeURIComponent(effective)}`,
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    }
  });

  if (!response.ok) {
    throw new Error(`Bilibili search failed with HTTP ${response.status}.`);
  }

  const payload = (await response.json()) as {
    code?: number;
    message?: string;
    data?: {
      result?: Array<{
        bvid?: string;
        aid?: number;
        title?: string;
        author?: string;
        duration?: string;
        pic?: string;
        arcurl?: string;
      }>;
    };
  };

  if (payload.code !== 0) {
    throw new Error(payload.message || "Bilibili search failed.");
  }

  return (payload.data?.result ?? [])
    .filter((item) => item.bvid || item.aid)
    .slice(0, MEDIA_SEARCH_MAX_RESULTS)
    .map((item) => {
      const videoId = item.bvid || `av${item.aid}`;
      const title = stripHtmlTags(item.title || "Untitled");
      const durationLabel = item.duration || "";
      return {
        videoId,
        title,
        url: `https://www.bilibili.com/video/${videoId}`,
        channel: item.author || "",
        durationLabel,
        durationSec: parseBilibiliDurationLabel(durationLabel),
        platform: "bilibili" as const,
        thumbnailUrl: proxiedBilibiliThumbnailUrl(normalizeMaybeProtocolRelativeUrl(item.pic))
      };
    });
}

function parseBilibiliDurationLabel(label: string): number | null {
  const parts = label
    .trim()
    .split(":")
    .map((part) => Number(part));
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    return null;
  }
  if (parts.length === 2) {
    return Math.floor(parts[0]! * 60 + parts[1]!);
  }
  return Math.floor(parts[0]! * 3600 + parts[1]! * 60 + parts[2]!);
}

function proxiedBilibiliThumbnailUrl(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  return `${webApiOrigin}/api/thumbnail?url=${encodeURIComponent(value)}`;
}

function stripHtmlTags(value: string): string {
  return value
    .replace(/<[^>]*>/g, "")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

function normalizeMaybeProtocolRelativeUrl(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  if (value.startsWith("http")) {
    return value;
  }
  return value.startsWith("//") ? `https:${value}` : undefined;
}

async function ensurePip(python: string, env: NodeJS.ProcessEnv, log: RuntimeLog): Promise<void> {
  if (await pythonCheck(python, "import pip", env)) {
    return;
  }

  log("[runtime] Python environment has no pip; installing bundled pip with ensurepip.\n");
  await runRuntimeCommand(python, ["-m", "ensurepip", "--upgrade"], env, log);

  if (!(await pythonCheck(python, "import pip", env))) {
    throw new Error("Python runtime setup failed: pip is still unavailable after ensurepip.");
  }
}

function runtimeNeeds(options: JobOptions): RuntimeNeeds {
  const input = normalizeMediaInput(options.input.trim());
  const urlInput = isHttpUrl(input);
  const bilibiliInput = isBilibiliUrl(input);
  const separatedStemInput = isLikelySeparatedStemInput(input);
  const needsLocalTranscription =
    !urlInput || options.subtitleSource === "local" || options.localFallback || bilibiliInput || options.separate;

  return {
    ytDlp: urlInput,
    whisper: needsLocalTranscription,
    separator: options.separate && !separatedStemInput,
    zhconv: options.simplifiedChinese
  };
}

/**
 * Desktop auto mode is a complete recovery strategy, not merely a caption
 * preference: try the cheap platform source first, then continue with local
 * transcription when captions are unavailable. `platform` remains the only
 * explicit opt-out so advanced users can still request a strict source.
 */
function withAutomaticLocalFallback(options: JobOptions): JobOptions {
  const input = normalizeMediaInput(options.input.trim());
  if (!isHttpUrl(input) || options.subtitleSource !== "auto" || options.localFallback) {
    return options;
  }
  return { ...options, localFallback: true };
}

function withDefaultDesktopOutputDir(options: JobOptions, jobId: string): JobOptions {
  if (options.outputDir.trim()) {
    return options;
  }
  return {
    ...options,
    outputDir: path.join(defaultDesktopOutputRoot(), packageOutputFolderName(options.input, jobId))
  };
}

function defaultDesktopOutputRoot(): string {
  return path.join(homedir(), "Downloads", "VocalFlow Studio");
}

function packageOutputFolderName(input: string, jobId: string): string {
  const timestamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const label = sanitizeOutputFolderLabel(outputLabelFromInput(input));
  return `${label}-${timestamp}-${jobId.slice(0, 8)}`;
}

function outputLabelFromInput(input: string): string {
  const trimmed = normalizeMediaInput(input.trim());
  if (!trimmed) {
    return "package";
  }

  if (isHttpUrl(trimmed)) {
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

  return path.basename(trimmed, path.extname(trimmed));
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

function normalizeMediaInput(input: string): string {
  const value = input.trim();
  if (!value) {
    return value;
  }
  if (/^(www\.)?(bilibili\.com|youtube\.com)\//i.test(value) || /^b23\.tv\//i.test(value) || /^youtu\.be\//i.test(value)) {
    return `https://${value}`;
  }
  if (/^BV[0-9A-Za-z]+$/i.test(value) || /^av\d+$/i.test(value)) {
    return `https://www.bilibili.com/video/${value}`;
  }
  return value;
}

function isLikelySeparatedStemInput(input: string): boolean {
  if (!input || isHttpUrl(input)) {
    return false;
  }
  const ext = path.extname(input).toLowerCase();
  if (!mediaExtensions.has(ext)) {
    return false;
  }
  const basename = path.basename(input, ext);
  return /(^|[_\s([.-])(vocals?|voice|acapella|instrumental|inst|no[_\s-]?vocals?|backing|karaoke)([_\s)\].-]|$)/i.test(basename);
}

function runtimeVenvDir(): string {
  return path.join(app.getPath("userData"), "runtime", "audio-subtitles-venv");
}

function runtimeVenvPython(venvDir: string): string {
  return process.platform === "win32" ? path.join(venvDir, "Scripts", "python.exe") : path.join(venvDir, "bin", "python");
}

function venvBinDir(venvDir: string): string {
  return process.platform === "win32" ? path.join(venvDir, "Scripts") : path.join(venvDir, "bin");
}

function bundledFfmpegDir(): string | null {
  const candidate = app.isPackaged
    ? path.join(process.resourcesPath, "ffmpeg-static")
    : path.resolve(__dirname, "../../node_modules/ffmpeg-static");
  return existsSync(candidate) ? candidate : null;
}

function withPath(baseEnv: NodeJS.ProcessEnv, pathDirs: string[]): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    PATH: [...pathDirs, baseEnv.PATH ?? ""].join(path.delimiter)
  };
}

/**
 * Inject the user's HuggingFace settings into the child env:
 *
 * - `HF_TOKEN` + `HUGGING_FACE_HUB_TOKEN` — when set, every downstream
 *   tool (audio-separator or faster-whisper) downloads
 *   with authenticated rate limits instead of the anonymous ~10 req/min.
 * - `HF_ENDPOINT` — when set, all `huggingface_hub` clients route through
 *   the chosen host (e.g. `https://hf-mirror.com` for mainland China).
 *
 * Existing parent-env values are preserved when the user hasn't configured
 * a setting, so `HF_TOKEN` / `HF_ENDPOINT` exported in the user's shell
 * still work.
 */
function withHuggingFaceEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...baseEnv };
  const token = userSettings.hfToken?.trim();
  if (token) {
    next.HF_TOKEN = token;
    next.HUGGING_FACE_HUB_TOKEN = token;
  }
  const endpoint = userSettings.hfEndpoint?.trim().replace(/\/+$/, "");
  if (endpoint && /^https?:\/\//i.test(endpoint)) {
    next.HF_ENDPOINT = endpoint;
  }
  // Always pin optional downloads to a writable app-managed cache.
  const hfHome = ensureHfHomeDir();
  if (hfHome) {
    next.HF_HOME = hfHome;
  }
  const bundledModels = bundledWhisperModelsDir({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  });
  if (bundledModels) {
    next.VOCALFLOW_WHISPER_MODEL_DIR = bundledModels;
  }
  return next;
}

function pythonCheck(python: string, code: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(python, ["-c", code], {
      env,
      stdio: ["ignore", "ignore", "ignore"]
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(false);
    }, 120_000);
    child.on("error", () => { clearTimeout(timer); resolve(false); });
    child.on("close", (exitCode) => { clearTimeout(timer); resolve(exitCode === 0); });
  });
}

function runRuntimeCommand(command: string, args: string[], env: NodeJS.ProcessEnv, log: RuntimeLog): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"]
    });

    let output = "";

    child.stdout.on("data", (buffer: Buffer) => {
      const chunk = buffer.toString();
      output += chunk;
      log(chunk);
    });

    child.stderr.on("data", (buffer: Buffer) => {
      const chunk = buffer.toString();
      output += chunk;
      log(chunk);
    });

    child.on("error", (error) => {
      reject(new Error(formatSpawnError(error, command)));
    });

    child.on("close", (exitCode) => {
      if (exitCode === 0) {
        resolve();
        return;
      }
      reject(new Error(`${command} exited with code ${exitCode ?? "unknown"} while preparing the runtime.\n${lastOutputLine(output)}`));
    });
  });
}

function lastOutputLine(output: string): string {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.at(-1) ?? "";
}

function bundledAudioSubtitlesScript(): string | null {
  const candidates = [
    process.env.VOCALFLOW_AUDIO_SUBTITLES_SCRIPT,
    app.isPackaged
      ? path.join(process.resourcesPath, "audio-subtitles", "scripts", "generate_subtitles.py")
      : path.resolve(__dirname, "../../../../skills/audio-subtitles/scripts/generate_subtitles.py")
  ].filter((candidate): candidate is string => Boolean(candidate));

  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function bundledPythonInvocation(): CommandInvocation | null {
  const root = app.isPackaged
    ? path.join(process.resourcesPath, "python-runtime", "python")
    : path.resolve(__dirname, "../../vendor/python-runtime/python");
  const candidates =
    process.platform === "win32"
      ? [path.join(root, "python.exe")]
      : [path.join(root, "bin", "python3"), path.join(root, "bin", "python")];
  const command = candidates.find((candidate) => existsSync(candidate));
  return command ? { command, argsPrefix: [] } : null;
}

function pythonInvocation(): CommandInvocation | null {
  const bundledPython = bundledPythonInvocation();
  if (bundledPython) {
    return bundledPython;
  }

  const configuredPython = process.env.AUDIO_SUBTITLES_PYTHON;
  if (configuredPython && existsSync(configuredPython)) {
    return { command: configuredPython, argsPrefix: [] };
  }

  const candidates: CommandInvocation[] =
    process.platform === "win32"
      ? [
          { command: "py", argsPrefix: ["-3.12"] },
          { command: "py", argsPrefix: ["-3.11"] },
          { command: "py", argsPrefix: ["-3"] },
          { command: "python", argsPrefix: [] },
          { command: "python3", argsPrefix: [] }
        ]
      : [
          { command: "python3.12", argsPrefix: [] },
          { command: "python3.11", argsPrefix: [] },
          { command: "python3.10", argsPrefix: [] },
          { command: "python3", argsPrefix: [] },
          { command: "python", argsPrefix: [] }
        ];

  for (const candidate of candidates) {
    const command = findExecutable(candidate.command);
    if (command) {
      return { command, argsPrefix: candidate.argsPrefix };
    }
  }

  return null;
}

function findExecutable(command: string): string | null {
  if (command.includes("/") || command.includes("\\")) {
    return existsSync(command) ? command : null;
  }

  const extensions = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";") : [""];
  const directories = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);

  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = path.join(directory, `${command}${extension}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

function formatSpawnError(error: Error, command: string): string {
  const code = "code" in error ? String((error as NodeJS.ErrnoException).code) : "";
  if (code === "ENOENT") {
    return `Unable to start ${command}: executable not found. Install Python 3 and the runtime dependencies from the README, then try again.`;
  }
  if (code === "EACCES") {
    return `Unable to start ${command}: permission denied. Check executable permissions and try again.`;
  }
  return error.message;
}

/**
 * Choose the local transcription engine for a given Whisper model.
 *
 * All supported models use `faster_whisper`: the CTranslate2 backend keeps
 * the release runtime smaller and provides native word timing without a
 * second Whisper implementation.
 */
function pickWordEngine(_model: string): "faster_whisper" {
  return "faster_whisper";
}

function buildAudioSubtitlesArgs(options: JobOptions, profileCookies: string | null = null): string[] {
  const input = normalizeMediaInput(options.input.trim());
  if (!input) {
    throw new Error("Input is required.");
  }

  const formats: OutputFormat[] = options.workflowMode === "karaoke" ? ["lrc"] : normalizeFormats(options.formats);
  const args: string[] = [];

  if (options.outputDir.trim()) {
    args.push("--output-dir", options.outputDir.trim());
  }

  // Keep packaged desktops compatible with both legacy runtimes (which only
  // accept `youtube`) and current runtimes (where it aliases `platform`).
  const cliSubtitleSource = options.subtitleSource === "platform" ? "youtube" : options.subtitleSource;
  args.push("--subtitle-source", cliSubtitleSource);
  const lyricsModel = lyricsModelArgs(options.model);
  const modelArg = lyricsModel.whisper;
  args.push("--model", modelArg);
  args.push("--formats", formats.join(","));
  // Desktop jobs prioritize responsiveness while preserving word timing.
  args.push("--word-engine", pickWordEngine(modelArg));

  if (options.language.trim()) {
    args.push("--language", options.language.trim());
  }
  if (options.subLangs.trim()) {
    args.push("--sub-langs", options.subLangs.trim());
  }
  if (options.browser.trim()) {
    args.push("--browser", options.browser.trim());
  }
  if (options.cookies.trim()) {
    args.push("--cookies", options.cookies.trim());
  } else if (!options.browser.trim() && profileCookies) {
    // Signed in with a profile of the person's own browser, read for this job (jobProfileCookies).
    args.push("--cookies", profileCookies);
  } else if (!options.browser.trim() && isYoutubeUrl(input)) {
    // Signed in to YouTube in Studio: the job goes out as that account. Only the job; searches
    // and previews stay signed out, so the account is used as little as possible.
    const signedIn = youtubeCookieFile(app.getPath("userData"));
    if (signedIn) {
      args.push("--cookies", signedIn);
    }
  } else if (!options.browser.trim() && isBilibiliUrl(input)) {
    // Signed in to Bilibili in Studio: videos that only signed-in viewers may watch come through too.
    const signedIn = bilibiliCookieFile(app.getPath("userData"));
    if (signedIn) {
      args.push("--cookies", signedIn);
    }
  }
  if (options.localFallback) {
    args.push("--local-fallback");
  }
  if (options.separate) {
    args.push("--separate");
    args.push("--separator-format", "MP3");
    const modelDir = userSettings.separatorModelDir?.trim();
    if (modelDir) {
      args.push("--separator-model-dir", modelDir);
      // Audio-separator's built-in default is
      // `model_bs_roformer_ep_317_sdr_12.9755.ckpt`. When `model_file_dir`
      // points at a UVR shadow folder that DOES NOT contain that file, the
      // CLI silently falls back to downloading from HF Hub — which 429s
      // for anonymous users and times out for users who can't reach
      // huggingface.co. Picking a model we KNOW is in the folder keeps
      // the offline path honest. When the folder is empty (fresh install,
      // no UVR), we fall through with no `--separator-model` so the CLI
      // applies its own default (and the user gets a one-shot HF download
      // as before, which is fine when network access is available).
      // "Keep backing vocals" names its own model. When that model is not
      // in the folder the job runs with the usual one: nothing is fetched.
      // A job that does not say (the Add page and phone requests no longer
      // do) follows Settings.
      const keepBacking = options.keepBackingVocals ?? userSettings.keepBackingVocals;
      const preferred = (keepBacking ? keepBackingModelIn(modelDir) : null) ?? pickPreferredSeparatorModel(modelDir);
      if (preferred) {
        args.push("--separator-model", preferred);
      }
    } else {
      // No UVR install and no bundled models. Without these flags
      // audio-separator falls back to its (slow on CPU) roformer default and
      // caches the download under /tmp, which is wiped on reboot — so users
      // re-download the model on every run. Pin the fast MDX-Net model and a
      // persistent cache dir instead; the CLI creates the dir itself.
      args.push("--separator-model-dir", path.join(app.getPath("userData"), "separator-models", "cache"));
      args.push("--separator-model", "UVR-MDX-NET-Inst_HQ_3.onnx");
    }
  }
  if (shouldSaveAudio(options)) {
    args.push("--save-audio");
  }
  if (shouldSaveVideoPreview(options)) {
    args.push("--save-video-preview");
  }
  if (options.keepPlatformSubs) {
    args.push("--keep-platform-subs");
  }
  if (options.simplifiedChinese) {
    args.push("--simplified-chinese");
  }
  if (options.workflowMode === "karaoke" && userSettings.lyricsCatalogue) {
    // Only reached for a song whose words were recognised from the audio; the script asks the
    // catalogue then and keeps the recognised lyrics when nothing there fits the recording.
    args.push("--lyrics-catalogue", "lrclib");
  }
  if (options.workflowMode === "karaoke" && lyricsModel.textModel) {
    // Qwen3-ASR writes the words again where neither the video's captions nor the catalogue gave
    // them, laid over Whisper's times; line timing only, so karaoke jobs alone.
    args.push("--lyrics-text-model", lyricsModel.textModel);
  }

  args.push(input);
  return args;
}

function shouldSaveAudio(options: JobOptions): boolean {
  if (options.saveAudio) {
    return true;
  }
  if (options.workflowMode !== "karaoke") {
    return false;
  }
  const input = options.input.trim();
  return isHttpUrl(input) || isVideoInput(input);
}

function shouldSaveVideoPreview(_options: JobOptions): boolean {
  return false;
}

function isPreviewVideo(filePath: string): boolean {
  return isVideoInput(filePath) && /\.preview\.(mp4|mov|mkv|webm|avi|m4v)$/i.test(path.basename(filePath));
}

function normalizeFormats(formats: OutputFormat[]): OutputFormat[] {
  const fallback: OutputFormat[] = ["srt", "vtt", "lrc", "txt", "json", "ass"];
  const allowed = new Set(fallback);
  const selected = formats.filter((format) => allowed.has(format));
  return selected.length > 0 ? selected : fallback;
}

/**
 * Resolve a media page URL (YouTube, Bilibili, ...) into a direct stream URL
 * that a `<video>` element can play. Stream URLs expire after a few hours, so
 * this is resolved at room entry and never persisted.
 *
 * Bilibili only publishes DASH (video-only + audio-only). Prefer a muted
 * ≤720p AVC video stream; combined `b[ext=mp4]` almost never exists there.
 */
function bundledYtdlpRuntimeArgs(python: string): string[] {
  const node = path.join(path.dirname(python), process.platform === "win32" ? "node.exe" : "node");
  return existsSync(node) ? ["--js-runtimes", `node:${node}`] : [];
}

function resolveDirectStreamUrl(
  url: string,
  python: { command: string; argsPrefix: string[] },
  env: NodeJS.ProcessEnv
): Promise<string | null> {
  return new Promise((resolve) => {
    const format = isBilibiliUrl(url)
      ? "bv*[height<=720][vcodec^=avc1]/bv*[height<=720][vcodec^=avc]/bv*[height<=720]/bv*"
      : "b[ext=mp4]/bv*[height<=720][ext=mp4]+ba[ext=m4a]/b";
    const args = [
      ...python.argsPrefix,
      "-m",
      "yt_dlp",
      ...bundledYtdlpRuntimeArgs(python.command),
      "--no-playlist",
      "--socket-timeout",
      "20",
      "-f",
      format,
      "-g",
      url
    ];
    const child = spawn(python.command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let settled = false;
    const settle = (value: string | null) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const timer = setTimeout(() => {
      child.kill();
      settle(null);
    }, 30_000);
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.on("error", () => {
      clearTimeout(timer);
      settle(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        settle(null);
        return;
      }
      const first = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => /^https?:\/\//i.test(line));
      settle(first ?? null);
    });
  });
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isBilibiliUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "b23.tv" || host === "bilibili.com" || host.endsWith(".bilibili.com");
  } catch {
    return false;
  }
}

function isVideoInput(value: string): boolean {
  if (isHttpUrl(value)) {
    return false;
  }
  return [".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"].includes(path.extname(value).toLowerCase());
}

function isAudioInput(value: string): boolean {
  if (isHttpUrl(value)) {
    return false;
  }
  return [".mp3", ".wav", ".m4a", ".flac", ".aac", ".ogg", ".opus", ".aiff", ".aif"].includes(path.extname(value).toLowerCase());
}

function parseGeneratedOutput(output: string): Pick<JobResult, "outputDir" | "generatedFiles"> {
  const outputDirMatch = output.match(/^Output directory:\s*(.+)$/m);
  const generatedFiles = uniquePaths(
    output
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim();
        return trimmed.match(/^\s*-\s+(.+)$/)?.[1] ?? (looksLikeGeneratedFile(trimmed) ? trimmed : null);
      })
      .filter((item): item is string => Boolean(item))
  );

  return {
    outputDir: outputDirMatch?.[1]?.trim() ?? "",
    generatedFiles
  };
}

function looksLikeGeneratedFile(value: string): boolean {
  return /\.(srt|vtt|lrc|txt|json|ass|mp3|wav|m4a|flac|aac|ogg|opus|aiff|aif|mp4|mov|mkv|webm|avi|m4v)$/i.test(value) && (path.isAbsolute(value) || value.includes(path.sep));
}

function quoteForDisplay(value: string): string {
  if (/^[A-Za-z0-9_/:=.,@%+-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}
