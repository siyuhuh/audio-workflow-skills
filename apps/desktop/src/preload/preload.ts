import { contextBridge, ipcRenderer } from "electron";
import type {
  AccountSite,
  ArtistSongs,
  AudioWorkflowApi,
  JobFailedEvent,
  JobLog,
  JobOptions,
  JobProgressStage,
  RecordingCalibrationRequest,
  RecordingPackage,
  RecordingSaveResult,
  RenameRecordingRequest,
  SaveRecordingTakeRequest,
  UpdateRecordingMixRequest,
  UrlMetadataPreview,
  UserSettings,
  UvrDetectionResult,
  YoutubeSearchResult
} from "../shared/types.js";
import type { JobEvent } from "../shared/job-events.js";

const api: AudioWorkflowApi = {
  selectInput: () => ipcRenderer.invoke("dialog:select-input"),
  selectOutputDir: () => ipcRenderer.invoke("dialog:select-output-dir"),
  selectFolder: () => ipcRenderer.invoke("dialog:select-folder") as Promise<string | null>,
  previewCommand: (options: JobOptions) => ipcRenderer.invoke("job:preview-command", options),
  runJob: (jobId: string, options: JobOptions) => ipcRenderer.invoke("job:run", jobId, options),
  cancelJob: (jobId: string) => ipcRenderer.invoke("job:cancel", jobId),
  openPath: (targetPath: string) => ipcRenderer.invoke("shell:open-path", targetPath),
  openExternalUrl: (url: string) => ipcRenderer.invoke("shell:open-external-url", url),
  readTextFile: (targetPath: string) => ipcRenderer.invoke("file:read-text", targetPath),
  writeTextFile: (targetPath: string, content: string) => ipcRenderer.invoke("file:write-text", targetPath, content),
  getMediaUrl: (targetPath: string) => ipcRenderer.invoke("file:media-url", targetPath),
  listHistory: () => ipcRenderer.invoke("history:list"),
  removeHistory: (historyId: string) => ipcRenderer.invoke("history:remove", historyId),
  saveRecordingTake: (request: SaveRecordingTakeRequest) =>
    ipcRenderer.invoke("recording:save-take", request) as Promise<RecordingSaveResult>,
  calibrateRecording: (request: RecordingCalibrationRequest) =>
    ipcRenderer.invoke("recording:calibrate", request) as Promise<RecordingPackage>,
  updateRecordingMix: (request: UpdateRecordingMixRequest) =>
    ipcRenderer.invoke("recording:update-mix", request) as Promise<RecordingPackage>,
  renameRecording: (request: RenameRecordingRequest) =>
    ipcRenderer.invoke("recording:rename", request) as Promise<RecordingPackage>,
  deleteRecording: (recordingPackageId: string) =>
    ipcRenderer.invoke("recording:delete", recordingPackageId) as Promise<RecordingPackage[]>,
  listRecordings: (sourceSongPackageId?: string) =>
    ipcRenderer.invoke("recording:list", sourceSongPackageId) as Promise<RecordingPackage[]>,
  getRecordingMediaUrl: (targetPath: string) =>
    ipcRenderer.invoke("recording:media-url", targetPath) as Promise<string>,
  openRecordingRoot: () => ipcRenderer.invoke("recording:open-root") as Promise<void>,
  onJobLog: (callback: (log: JobLog) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, log: JobLog) => callback(log);
    ipcRenderer.on("job:log", listener);
    return () => ipcRenderer.removeListener("job:log", listener);
  },
  onJobProgress: (callback: (event: JobProgressStage) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: JobProgressStage) => callback(payload);
    ipcRenderer.on("job:progress", listener);
    return () => ipcRenderer.removeListener("job:progress", listener);
  },
  onJobFailed: (callback: (event: JobFailedEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: JobFailedEvent) => callback(payload);
    ipcRenderer.on("job:failed", listener);
    return () => ipcRenderer.removeListener("job:failed", listener);
  },
  onJobEvent: (callback: (event: JobEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: JobEvent) => callback(payload);
    ipcRenderer.on("job:event", listener);
    return () => ipcRenderer.removeListener("job:event", listener);
  },
  youtubeSearch: (query, opts) =>
    ipcRenderer.invoke("youtube:search", query, opts?.appendKaraoke ?? false) as Promise<YoutubeSearchResult[]>,
  bilibiliSearch: (query, opts) =>
    ipcRenderer.invoke("bilibili:search", query, opts?.appendKaraoke ?? false) as Promise<YoutubeSearchResult[]>,
  prefetchUrlMetadata: (input: string) =>
    ipcRenderer.invoke("metadata:prefetch", input) as Promise<UrlMetadataPreview | null>,
  resolveStreamUrl: (input: string, mediaId?: string) =>
    ipcRenderer.invoke("stream:resolve", input, mediaId) as Promise<string | null>,
  mediaSearch: (query, opts) =>
    ipcRenderer.invoke("media:search", query, opts?.appendKaraoke ?? false, opts?.page ?? 1) as Promise<YoutubeSearchResult[]>,
  artistSongs: (query) => ipcRenderer.invoke("artist:songs", query) as Promise<ArtistSongs | null>,
  tvLinkStatus: () => ipcRenderer.invoke("tv:link"),
  mvLyrics: (mediaId: string) => ipcRenderer.invoke("tv:mv-lyrics", mediaId),
  voicePauses: (originalPath: string, backingPath: string) => ipcRenderer.invoke("lyrics:voice-pauses", originalPath, backingPath),
  lyricsModels: () => ipcRenderer.invoke("lyrics-models:list"),
  chooseLyricsModel: (name) => ipcRenderer.invoke("lyrics-models:choose", name),
  cancelLyricsModelDownload: (name) => ipcRenderer.invoke("lyrics-models:cancel", name),
  storageStatus: () => ipcRenderer.invoke("storage:status"),
  setMvCacheLimit: (megabytes) => ipcRenderer.invoke("storage:mv-limit", megabytes),
  clearTvCache: () => ipcRenderer.invoke("storage:clear-tv-cache"),
  youtubeSignInStatus: () => ipcRenderer.invoke("youtube:status"),
  signInToYoutube: () => ipcRenderer.invoke("youtube:sign-in"),
  signOutOfYoutube: () => ipcRenderer.invoke("youtube:sign-out"),
  cancelYoutubeSignIn: () => ipcRenderer.invoke("youtube:cancel-sign-in"),
  bilibiliSignInStatus: () => ipcRenderer.invoke("bilibili:status"),
  signInToBilibili: () => ipcRenderer.invoke("bilibili:sign-in"),
  signOutOfBilibili: () => ipcRenderer.invoke("bilibili:sign-out"),
  browserProfiles: () => ipcRenderer.invoke("browser-profiles:list"),
  useBrowserProfile: (site: AccountSite, browser: string, dir: string) => ipcRenderer.invoke("browser-profiles:use", site, browser, dir),
  signInInBrowserProfile: (site: AccountSite) => ipcRenderer.invoke("browser-profiles:sign-in", site),
  cancelBrowserProfileSignIn: (site: AccountSite) => ipcRenderer.invoke("browser-profiles:cancel", site),
  readBrowserProfileAgain: (site: AccountSite) => ipcRenderer.invoke("browser-profiles:read-again", site),
  openFullDiskAccess: () => ipcRenderer.invoke("privacy:full-disk-access"),
  setupReach: () => ipcRenderer.invoke("setup:reach"),
  setupYoutubeCheck: () => ipcRenderer.invoke("setup:youtube-check"),
  setupModelHost: () => ipcRenderer.invoke("setup:model-host"),
  setOpenAtLogin: (on) => ipcRenderer.invoke("app:open-at-login", on) as Promise<boolean | null>,
  getRoomStatus: () => ipcRenderer.invoke("room:status"),
  enqueueRoomSong: (input, title, requestedBy, historyId) => ipcRenderer.invoke("room:enqueue", input, title, requestedBy, historyId),
  moveRoomQueueItem: (itemId, toIndex) => ipcRenderer.invoke("room:move-item", itemId, toIndex),
  retryRoomQueueItem: (itemId) => ipcRenderer.invoke("room:retry-item", itemId),
  singRoomQueueItem: (itemId) => ipcRenderer.invoke("room:sing-item", itemId),
  startRoomQueueItem: (itemId) => ipcRenderer.invoke("room:start-item", itemId),
  finishRoomQueueItem: (itemId, status, resultHistoryId, error) => ipcRenderer.invoke("room:finish-item", itemId, status, resultHistoryId, error),
  removeRoomQueueItem: (itemId) => ipcRenderer.invoke("room:remove-item", itemId),
  clearRoomQueue: () => ipcRenderer.invoke("room:clear"),
  getSystemLocale: () => ipcRenderer.invoke("app:get-locale") as Promise<string>,
  getSettings: () => ipcRenderer.invoke("settings:get") as Promise<UserSettings>,
  setSettings: (patch: Partial<UserSettings>) => ipcRenderer.invoke("settings:set", patch) as Promise<UserSettings>,
  detectUvr: () => ipcRenderer.invoke("audio:detect-uvr") as Promise<UvrDetectionResult>
};

contextBridge.exposeInMainWorld("audioWorkflow", api);
