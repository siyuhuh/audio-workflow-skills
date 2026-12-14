import {
  type PointerEvent,
  type RefObject,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { DEFAULT_REVERB } from "../lib/micLevels";
import type {
  GeneratedAsset,
  PlaybackBundle,
  RecordingExportFormat,
  RecordingPackage,
  RecordingSaveResult,
  RenameRecordingRequest,
  RoomQueueItem,
  SavedJobHistory,
  SaveRecordingTakeRequest,
  UpdateRecordingMixRequest
} from "../../shared/types";
import {
  KaraokeLyricLine,
  type LyricEffect,
  type LyricFont
} from "../components/KaraokeLyricLine";
import {
  MicrophoneMonitorPanel,
  type MicrophoneMonitorController
} from "../components/MicrophoneMonitorPanel";
import { HoverFillGroup } from "../components/ui/HoverFillGroup";
import { type StageShader, StageShaderCanvas } from "../components/visual/StageShaderCanvas";
import { StageTuner } from "../components/visual/StageTuner";
import { Icon } from "../components/ui/Icon";
import { Slider } from "../components/ui/Slider";
import { type Cue, formatClock } from "../lib/lyrics";
import { KEY_RANGE, mediaIsReadable, setPitch } from "../lib/pitchShift";
import { coverImageUrl, mediaIdOf } from "../lib/coverImage";
import { motionDuration, motionEase } from "../lib/motion";
import { cn } from "../lib/cn";
import type { Translator } from "../lib/types";
import { libraryMatches } from "../lib/librarySearch";
import { requestStateText } from "../lib/requests";

type TrackRole = "original" | "backing" | "vocal" | "custom";
type RoomTool = "recordings" | "mixer" | "style" | "queue" | "settings";

interface PlaybackController {
  mediaRef: RefObject<HTMLMediaElement | null>;
  previewRef: RefObject<HTMLVideoElement | null>;
  mediaUrl: string;
  previewUrl: string;
  previewState: PreviewState;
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

/** The MV's own state: none, loading until its first picture, ready, or failed (it then gives way to the stage). */
type PreviewState = "none" | "loading" | "ready" | "failed";

const KEY_SHIFTS_STORAGE = "vocalflow:room-key-shifts";

/** The key each song was last sung in, as semitones above the recording; songs in the original key are left out. */
function loadKeyShifts(): Record<string, number> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY_SHIFTS_STORAGE) ?? "{}");
    if (!saved || typeof saved !== "object") return {};
    return Object.fromEntries(
      Object.entries(saved).filter(
        (entry): entry is [string, number] => Number.isInteger(entry[1]) && Math.abs(entry[1] as number) <= KEY_RANGE && entry[1] !== 0
      )
    );
  } catch {
    return {};
  }
}

const QUIET_MIN_SEC = 12;
const QUIET_LEAD_SEC = 4;
const QUIET_WORTH_SEC = 3;

/**
 * Where skipping a stretch without singing lands: a few seconds before the next line, in time for
 * its count-in. Null while a line is sung, when the stretch is short, or when it is nearly over.
 * Lyrics often open with a stray line long before the singing, so the intro and the breaks share
 * this one rule. The TV app has the same rule (PlayerActivity.skipTarget).
 */
function quietSkipTarget(cues: Cue[], time: number): { to: number; intro: boolean } | null {
  const next = cues.findIndex((cue) => cue.start > time);
  if (next < 0) return null;
  const quietFrom = next > 0 ? cues[next - 1].end : 0;
  const to = cues[next].start - QUIET_LEAD_SEC;
  const worth = time >= quietFrom && cues[next].start - quietFrom >= QUIET_MIN_SEC && time < to - QUIET_WORTH_SEC;
  return worth ? { to, intro: next === 0 } : null;
}
/** The stage names the next song in the last this many seconds of one (the TV's NEXT_WARN_MS). */
const UP_NEXT_SECONDS = 20;
const COUNT_IN_GAP_SEC = 8;
const COUNT_IN_SEC = 3;

/** How many count-in dots to show: one for each second left before a line that follows a long silence. */
function countInDots(cues: Cue[], time: number): number {
  const next = cues.findIndex((cue) => cue.start > time);
  if (next < 0) return 0;
  const wait = cues[next].start - time;
  const gap = cues[next].start - (next > 0 ? cues[next - 1].end : 0);
  return gap >= COUNT_IN_GAP_SEC && wait <= COUNT_IN_SEC ? Math.ceil(wait) : 0;
}

interface TrackAssets {
  original: GeneratedAsset | null;
  backing: GeneratedAsset | null;
  vocal: GeneratedAsset | null;
}

interface SongOption {
  id: string;
  title: string;
}

interface KaraokeRoomSceneProps {
  activeCue: Cue | null;
  activeCueIndex: number;
  activeReview: SavedJobHistory;
  cues: Cue[];
  playbackBundle: PlaybackBundle;
  playbackController: PlaybackController;
  /** 已点: the songs asked for and not sung yet, in order. */
  requests: RoomQueueItem[];
  /** How far the request being made has got (0..1), when known. */
  makingProgress: number | null;
  /** What plays after this song, for the line shown near its end. */
  upNext: { title: string; state: "ready" | "making" | "library" } | null;
  /** The song ended and the next request is still being made: its title. */
  awaitingTitle: string | null;
  songOptions: SongOption[];
  trackAssets: TrackAssets;
  trackRole: TrackRole;
  lyricEffect: LyricEffect;
  lyricFont: LyricFont;
  microphoneMonitor: MicrophoneMonitorController;
  reviewTitle: string;
  selectedMediaName: string;
  selectedSubtitleName: string;
  selectedSubtitlePath: string;
  scriptStatus: string;
  scriptText: string;
  onBackHome: () => void;
  onBackToLyrics: () => void;
  onLyricEffectChange: (effect: LyricEffect) => void;
  onLyricFontChange: (font: LyricFont) => void;
  onOpenOriginalVideo: () => void;
  onSingRequest: (item: RoomQueueItem) => void | Promise<void>;
  onMoveRequest: (item: RoomQueueItem, toIndex: number) => void | Promise<void>;
  onRetryRequest: (item: RoomQueueItem) => void | Promise<void>;
  onRemoveRequest: (item: RoomQueueItem) => void | Promise<void>;
  /** Puts a library song on 已点. */
  onRequestSong: (historyId: string) => void;
  /** Sings a library song now. */
  onSingSong: (historyId: string) => void;
  /** Stops waiting for a request being made and plays the library's next song. */
  onSkipWaiting: () => void;
  onPlayNext: () => void | Promise<void>;
  onPlayPrevious: () => void | Promise<void>;
  onScriptChange: (content: string) => void;
  onSaveLyrics: () => void | Promise<void>;
  onSaveRecording: (request: SaveRecordingTakeRequest) => Promise<RecordingSaveResult>;
  onUpdateRecordingMix: (request: UpdateRecordingMixRequest) => Promise<RecordingPackage>;
  onRenameRecording: (request: RenameRecordingRequest) => Promise<RecordingPackage>;
  onDeleteRecording: (recordingPackageId: string) => Promise<RecordingPackage[]>;
  onListRecordings: (sourceSongPackageId: string) => Promise<RecordingPackage[]>;
  onGetRecordingMediaUrl: (targetPath: string) => Promise<string>;
  onOpenRecordingPath: (targetPath: string) => void | Promise<void>;
  onOpenRecordingRoot: () => void | Promise<void>;
  onSplitVocals: () => void;
  onTrackRoleChange: (role: TrackRole) => void;
  isRunning: boolean;
}

const lyricEffectOptions: LyricEffect[] = ["sweep", "outline", "neon", "impact"];
const lyricFontOptions: LyricFont[] = ["rounded", "poster", "serif", "mono"];

const lyricFontPreviewClasses: Record<LyricFont, string> = {
  rounded: "font-sans font-semibold",
  poster: "font-black uppercase tracking-wide",
  serif: "font-serif font-semibold",
  mono: "font-mono font-semibold"
};

type RecordingPhase = "idle" | "preparing" | "countdown" | "recording" | "saving" | "complete" | "error";
interface RecordingMixDraft {
  vocalGain: number;
  musicGain: number;
  reverb: number;
  vocalOffsetMs: number;
  preferBackingTrack: boolean;
  exportFormat: RecordingExportFormat;
}
const RECORDING_VOCAL_OFFSET_LIMIT_MS = 500;

/**
 * Where a recording's level sliders start. A mix made since takes are levelled against the music
 * (`vocalLevelDb`) keeps its own; an older one starts again from 1.00×, 1.00× and the default reverb,
 * because its gains were set to make up for a take that was not levelled.
 */
function recordingMixLevels(recording: RecordingPackage): { vocalGain: number; musicGain: number; reverb: number; levelled: boolean } {
  const levelled = recording.mix.vocalLevelDb !== undefined;
  return levelled
    ? { vocalGain: recording.mix.vocalGain, musicGain: recording.mix.musicGain, reverb: recording.mix.reverb ?? 0, levelled }
    : { vocalGain: 1, musicGain: 1, reverb: DEFAULT_REVERB, levelled };
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

function clampRecordingOffset(value: number): number {
  return Math.round(
    Math.max(-RECORDING_VOCAL_OFFSET_LIMIT_MS, Math.min(RECORDING_VOCAL_OFFSET_LIMIT_MS, value))
  );
}

function recordingCalibrationStorageKey(deviceId?: string | null, deviceLabel?: string | null): string {
  const deviceKey = deviceId?.trim() || deviceLabel?.trim() || "system-default";
  return `vocalflow:recording-offset:${encodeURIComponent(deviceKey)}`;
}

function loadRecordingCalibration(
  deviceId?: string | null,
  deviceLabel?: string | null
): number | null {
  try {
    const rawValue = window.localStorage.getItem(
      recordingCalibrationStorageKey(deviceId, deviceLabel)
    );
    if (rawValue === null) {
      return null;
    }
    const value = Number(rawValue);
    return Number.isFinite(value) ? clampRecordingOffset(value) : null;
  } catch {
    return null;
  }
}

function saveRecordingCalibration(
  value: number,
  deviceId?: string | null,
  deviceLabel?: string | null
): void {
  try {
    window.localStorage.setItem(
      recordingCalibrationStorageKey(deviceId, deviceLabel),
      String(clampRecordingOffset(value))
    );
  } catch {
    // Calibration still applies to this recording when local storage is unavailable.
  }
}

// Songs whose Stage lyrics the singer switched off, and songs whose lyrics the singer switched on
// again although the MV shows its own. Remembered per song package. A song in neither list shows
// its lyrics unless its MV, on screen, shows lyrics itself.
const HIDDEN_LYRICS_STORAGE_KEY = "vocalflow:room-hidden-lyrics";
const SHOWN_LYRICS_STORAGE_KEY = "vocalflow:room-shown-lyrics";
const LYRICS_CHOICE_LIMIT = 500;

function loadLyricIds(key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function saveLyricIds(key: string, ids: string[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(ids.slice(-LYRICS_CHOICE_LIMIT)));
  } catch {
    // The choice still applies for this session when local storage is unavailable.
  }
}

// What the Stage shows when the MV is not wanted or the song has none: the barcode bars or one
// of the shaders. Both choices, and the lyric colour, are the singer's own and kept across songs.
type StageStyle = "bars" | StageShader;
type LyricColor = "white" | "accent" | "sage" | "blue" | "amber";
const stageStyleOptions: StageStyle[] = ["bars", "contour", "rings", "flow"];
const lyricColorOptions: LyricColor[] = ["white", "accent", "sage", "blue", "amber"];
const STAGE_STYLE_STORAGE_KEY = "vocalflow:room-stage-style";
const STAGE_ONLY_STORAGE_KEY = "vocalflow:room-stage-only";
const LYRIC_COLOR_STORAGE_KEY = "vocalflow:room-lyric-color";

function loadChoice<T extends string>(key: string, options: readonly T[], fallback: T): T {
  try {
    const value = window.localStorage.getItem(key);
    return options.includes(value as T) ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveChoice(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The choice still applies for this session when local storage is unavailable.
  }
}

function preferredRecordingMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") {
    return undefined;
  }
  return [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4;codecs=mp4a.40.2",
    "audio/mp4"
  ].find((mimeType) => MediaRecorder.isTypeSupported(mimeType));
}

function isVideoPath(filePath: string): boolean {
  return /\.(mp4|mov|mkv|webm|avi|m4v)$/i.test(filePath);
}

function primaryTrackRole(trackRole: TrackRole, hasBacking: boolean): "original" | "backing" {
  if (trackRole === "original" || trackRole === "backing") {
    return trackRole;
  }
  return hasBacking ? "backing" : "original";
}

function translatedTrackRoleLabel(trackRole: TrackRole, t: Translator): string {
  switch (trackRole) {
    case "backing":
      return t("room:trackLabels.backingTrack");
    case "vocal":
      return t("room:trackLabels.vocalOnly");
    case "custom":
      return t("room:trackLabels.customTrack");
    default:
      return t("room:trackLabels.originalMix");
  }
}

function primaryRecordingFile(recording: RecordingPackage): string | null {
  return recording.exports[0]?.path ?? recording.takes[0]?.path ?? null;
}

function recordingDuration(recording: RecordingPackage): number | null {
  return recording.exports[0]?.duration ?? recording.takes[0]?.duration ?? null;
}

function recordingDisplayTitle(recording: RecordingPackage, songTitle: string): string {
  const title = recording.title.trim();
  if (!title || /^(?:url|sample|local):/i.test(title) || /^untitled song\b/i.test(title)) {
    const takeTitle = recording.takes[0]?.title?.trim();
    return takeTitle ? `${songTitle} — ${takeTitle}` : songTitle;
  }
  return title;
}

function formatRecordingDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

export function KaraokeRoomScene({
  activeCue,
  activeCueIndex,
  activeReview,
  cues,
  playbackBundle,
  playbackController,
  requests,
  makingProgress,
  upNext,
  awaitingTitle,
  songOptions,
  trackAssets,
  trackRole,
  lyricEffect,
  lyricFont,
  microphoneMonitor,
  reviewTitle,
  selectedMediaName,
  selectedSubtitleName,
  selectedSubtitlePath,
  scriptStatus,
  scriptText,
  onBackHome,
  onBackToLyrics,
  onLyricEffectChange,
  onLyricFontChange,
  onOpenOriginalVideo,
  onSingRequest,
  onMoveRequest,
  onRetryRequest,
  onRemoveRequest,
  onRequestSong,
  onSingSong,
  onSkipWaiting,
  onPlayNext,
  onPlayPrevious,
  onScriptChange,
  onSaveLyrics,
  onSaveRecording,
  onUpdateRecordingMix,
  onRenameRecording,
  onDeleteRecording,
  onListRecordings,
  onGetRecordingMediaUrl,
  onOpenRecordingPath,
  onOpenRecordingRoot,
  onSplitVocals,
  onTrackRoleChange,
  isRunning
}: KaraokeRoomSceneProps) {
  const { t } = useTranslation();
  const [lyricsEditorOpen, setLyricsEditorOpen] = useState(false);
  const [lyricsOffsetSec, setLyricsOffsetSec] = useState(0);
  const [openTool, setOpenTool] = useState<RoomTool | null>(null);
  const [hiddenLyricIds, setHiddenLyricIds] = useState<string[]>(() => loadLyricIds(HIDDEN_LYRICS_STORAGE_KEY));
  const [shownLyricIds, setShownLyricIds] = useState<string[]>(() => loadLyricIds(SHOWN_LYRICS_STORAGE_KEY));
  // Whether this song's MV shows its own lyrics, as the TV song server on this Mac judged it.
  const [mvLyrics, setMvLyrics] = useState<{ id: string; own: boolean | null } | null>(null);
  const [keyShifts, setKeyShifts] = useState<Record<string, number>>(loadKeyShifts);
  const [keyFailed, setKeyFailed] = useState(false);
  const keyShift = keyShifts[activeReview.id] ?? 0;
  const [stageStyle, setStageStyle] = useState<StageStyle>(() => loadChoice(STAGE_STYLE_STORAGE_KEY, stageStyleOptions, "bars"));
  const [stageOnly, setStageOnly] = useState(() => loadChoice(STAGE_ONLY_STORAGE_KEY, ["yes", "no"], "no") === "yes");
  const [lyricColor, setLyricColor] = useState<LyricColor>(() => loadChoice(LYRIC_COLOR_STORAGE_KEY, lyricColorOptions, "white"));
  const [recordingPhase, setRecordingPhase] = useState<RecordingPhase>("idle");
  const [recordingCountdown, setRecordingCountdown] = useState(3);
  const [recordingElapsed, setRecordingElapsed] = useState(0);
  const [recordingMessage, setRecordingMessage] = useState("");
  const [recordingPackages, setRecordingPackages] = useState<RecordingPackage[]>([]);
  const [recordingsLoading, setRecordingsLoading] = useState(true);
  const [recordingsError, setRecordingsError] = useState("");
  const [activeRecordingId, setActiveRecordingId] = useState<string | null>(null);
  const [activeRecordingUrl, setActiveRecordingUrl] = useState("");
  const [recordingPreviewLoadingId, setRecordingPreviewLoadingId] = useState<string | null>(null);
  const [recordingMixDrafts, setRecordingMixDrafts] = useState<Record<string, Partial<RecordingMixDraft>>>({});
  const [recordingRenameDrafts, setRecordingRenameDrafts] = useState<Record<string, string>>({});
  const [recordingWorkingId, setRecordingWorkingId] = useState<string | null>(null);
  const [recordingDeletingId, setRecordingDeletingId] = useState<string | null>(null);
  const progressRef = useRef<HTMLDivElement | null>(null);
  const toolsRef = useRef<HTMLDivElement | null>(null);
  const listRecordingsRef = useRef(onListRecordings);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const recordingStartedAtRef = useRef(0);
  const recordingGenerationRef = useRef(0);
  const recordingDeviceRef = useRef<{ deviceId: string | null; deviceLabel: string | null } | null>(null);

  const previousCue = activeCueIndex > 0 ? cues[activeCueIndex - 1] : null;
  const nextCue = activeCueIndex >= 0 ? cues[activeCueIndex + 1] : cues[0] ?? null;
  // The MV is on the page from when its address is known, and counts as shown once it has a picture;
  // until then (and when it fails) the stage stands in for it, so the Room never sits on a black screen.
  const previewOnPage = Boolean(playbackController.previewUrl) && playbackController.previewState !== "failed";
  const showVisualPreview = previewOnPage && playbackController.previewState === "ready";
  const showLocalVideo =
    !previewOnPage && playbackController.mediaUrl && isVideoPath(playbackController.mediaUrl);
  const cueDuration = cues.at(-1)?.end ?? 0;
  const progressMax = Math.max(
    playbackController.duration,
    cueDuration,
    playbackController.currentTime,
    0
  );
  const progressValue = progressMax > 0 ? Math.min(playbackController.currentTime, progressMax) : 0;
  const progressPercent = progressMax > 0 ? Math.min(100, Math.max(0, (progressValue / progressMax) * 100)) : 0;
  const hasPlayableMedia = Boolean(playbackController.canControl);
  const hasBacking = Boolean(trackAssets.backing);
  const mainTrackRole = primaryTrackRole(trackRole, hasBacking);
  const recordingLocked =
    recordingPhase === "preparing" ||
    recordingPhase === "countdown" ||
    recordingPhase === "recording" ||
    recordingPhase === "saving";
  const stageHasVideo = Boolean(showVisualPreview || showLocalVideo);
  const lyricsChoice = hiddenLyricIds.includes(activeReview.id)
    ? false
    : shownLyricIds.includes(activeReview.id)
      ? true
      : null;
  const reviewMediaId = mediaIdOf(activeReview);
  // Behind the barcode tuner: the song's video picture (the cover Home shows), dimmed.
  const stageCover = coverImageUrl(activeReview);
  const [stageCoverLoaded, setStageCoverLoaded] = useState<string | null>(null);

  useEffect(() => {
    if (!stageHasVideo || !reviewMediaId || !window.audioWorkflow?.mvLyrics) {
      return;
    }
    if (mvLyrics?.id === activeReview.id) {
      return;
    }
    let cancelled = false;
    const songId = activeReview.id;
    void window.audioWorkflow
      .mvLyrics(reviewMediaId)
      .catch(() => null)
      .then((own) => {
        if (!cancelled) {
          setMvLyrics({ id: songId, own });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeReview.id, reviewMediaId, stageHasVideo, mvLyrics?.id]);
  // A take is mixed from the files as recorded, so a recording is always sung in the original key.
  const mediaReadable = mediaIsReadable(playbackController.mediaUrl);
  const soundingKey = recordingLocked || !mediaReadable ? 0 : keyShift;
  useEffect(() => {
    const element = playbackController.mediaRef.current;
    if (!element || !mediaReadable) return;
    setPitch(element, soundingKey).then(
      () => setKeyFailed(false),
      (error) => {
        console.warn("[room] key change unavailable", error);
        setKeyFailed(true);
      }
    );
  }, [playbackController.mediaRef, playbackController.mediaUrl, mediaReadable, soundingKey]);

  function changeKey(step: number) {
    setKeyShifts((current) => {
      const next = step === 0 ? 0 : Math.max(-KEY_RANGE, Math.min(KEY_RANGE, (current[activeReview.id] ?? 0) + step));
      const { [activeReview.id]: _dropped, ...rest } = current;
      const shifts = next === 0 ? rest : { ...rest, [activeReview.id]: next };
      try {
        window.localStorage.setItem(KEY_SHIFTS_STORAGE, JSON.stringify(shifts));
      } catch {
        // Without storage the key still holds for this session.
      }
      return shifts;
    });
  }

  const quietSkip = !recordingLocked && hasPlayableMedia ? quietSkipTarget(cues, playbackController.currentTime) : null;
  const countIn = countInDots(cues, playbackController.currentTime);
  const showStageVisual = !stageHasVideo || stageOnly;
  // Two sets of words at once are hard to sing from: left alone, the lyrics give way to an MV on
  // screen that shows its own, and come back with the stage.
  const mvShowsLyrics = mvLyrics?.id === activeReview.id && mvLyrics.own === true && !showStageVisual;
  const lyricsHidden = lyricsChoice === null ? mvShowsLyrics : !lyricsChoice;

  function chooseStageVideo() {
    setStageOnly(false);
    saveChoice(STAGE_ONLY_STORAGE_KEY, "no");
  }

  function chooseStageStyle(value: StageStyle) {
    setStageStyle(value);
    saveChoice(STAGE_STYLE_STORAGE_KEY, value);
    // Without an MV there is nothing to turn away from, so the wish to see MVs is left as it was.
    if (stageHasVideo) {
      setStageOnly(true);
      saveChoice(STAGE_ONLY_STORAGE_KEY, "yes");
    }
  }

  function chooseLyricColor(value: LyricColor) {
    setLyricColor(value);
    saveChoice(LYRIC_COLOR_STORAGE_KEY, value);
  }

  const trackRoleLabel = translatedTrackRoleLabel(trackRole, t);
  const cueKey = activeCue ? `${activeCue.start}-${activeCue.end}-${activeCue.text}` : "empty-cue";
  const [libraryFilter, setLibraryFilter] = useState("");
  const shownSongs = useMemo(() => libraryMatches(songOptions, libraryFilter), [songOptions, libraryFilter]);
  const requestedSongIds = useMemo(
    () => new Set(requests.map((item) => item.resultHistoryId).filter((id): id is string => Boolean(id))),
    [requests]
  );
  const secondsLeft = Math.max(0, (playbackController.duration > 0 ? playbackController.duration : progressMax) - playbackController.currentTime);
  // Near the end of a song, the stage says what comes next, as the TV does.
  const showUpNext = Boolean(upNext && playbackController.isPlaying && secondsLeft > 0 && secondsLeft <= UP_NEXT_SECONDS);
  const toolPanelTitle =
    openTool === "recordings"
      ? t("room:recording.library")
      : openTool === "mixer"
      ? t("room:volumes.title")
      : openTool === "style"
        ? t("room:stylePanel")
        : openTool === "queue"
          ? t("room:requests.title")
          : t("room:settings");
  const toolPanelMeta =
    openTool === "recordings"
      ? t("room:recording.count", { count: recordingPackages.length })
      : openTool === "queue"
      ? t("room:requests.rule")
      : openTool === "settings"
        ? trackRoleLabel
        : null;

  const releaseRecordingStream = useCallback(() => {
    recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
    recordingStreamRef.current = null;
    mediaRecorderRef.current = null;
    recordingChunksRef.current = [];
    recordingDeviceRef.current = null;
  }, []);

  const stopAndSaveRecording = useCallback(async () => {
    if (recordingPhase === "countdown") {
      recordingGenerationRef.current += 1;
      releaseRecordingStream();
      setRecordingPhase("idle");
      setRecordingMessage("");
      return;
    }

    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === "inactive" || recordingPhase !== "recording") {
      return;
    }

    setRecordingPhase("saving");
    setRecordingMessage(t("room:recording.saving"));
    playbackController.pause();
    const duration = Math.max(0.1, (performance.now() - recordingStartedAtRef.current) / 1000);

    try {
      const blob = await new Promise<Blob>((resolve, reject) => {
        recorder.addEventListener(
          "stop",
          () => resolve(new Blob(recordingChunksRef.current, { type: recorder.mimeType || "audio/webm" })),
          { once: true }
        );
        recorder.addEventListener(
          "error",
          () => reject(new Error(t("room:recording.captureFailed"))),
          { once: true }
        );
        recorder.stop();
      });
      const data = new Uint8Array(await blob.arrayBuffer());
      const selectedDevice = microphoneMonitor.devices.find(
        (candidate) => candidate.deviceId === microphoneMonitor.selectedDeviceId
      );
      const recordingDevice = recordingDeviceRef.current ?? {
        deviceId: microphoneMonitor.selectedDeviceId || null,
        deviceLabel: selectedDevice?.label ?? null
      };
      const savedCalibration = loadRecordingCalibration(
        recordingDevice.deviceId,
        recordingDevice.deviceLabel
      );
      const vocalOffsetMs = savedCalibration ?? 0;
      const result = await onSaveRecording({
        sourceSongPackageId: activeReview.id,
        sourceTitle: reviewTitle,
        data,
        mimeType: blob.type || recorder.mimeType || "audio/webm",
        duration,
        deviceId: recordingDevice.deviceId,
        deviceLabel: recordingDevice.deviceLabel,
        // The take is levelled against the music when it is mixed, so 1.00× each is a balanced mix;
        // the Room's song volume is about the speakers, not the recording.
        vocalGain: 1,
        musicGain: playbackController.muted ? 0 : 1,
        reverb: microphoneMonitor.reverb,
        vocalOffsetMs,
        preferBackingTrack: mainTrackRole === "backing",
        exportFormat: "m4a"
      });
      setRecordingMixDrafts((current) => ({
        ...current,
        [result.recordingPackage.id]: {
          ...result.recordingPackage.mix,
          vocalOffsetMs: result.recordingPackage.mix.vocalOffsetMs ?? vocalOffsetMs
        }
      }));
      setRecordingRenameDrafts((current) => ({
        ...current,
        [result.recordingPackage.id]: result.recordingPackage.title
      }));
      setRecordingPackages((current) => [
        result.recordingPackage,
        ...current.filter((recording) => recording.id !== result.recordingPackage.id)
      ]);
      setRecordingMessage(
        result.warning ??
          (result.mixExport ? t("room:recording.savedMix") : t("room:recording.savedVocal"))
      );
      setRecordingPhase("complete");
      const filePath = primaryRecordingFile(result.recordingPackage);
      if (filePath) {
        try {
          const mediaUrl = await onGetRecordingMediaUrl(filePath);
          setActiveRecordingId(result.recordingPackage.id);
          setActiveRecordingUrl(mediaUrl);
        } catch {
          // The recording is safely persisted even if its immediate preview cannot open.
        }
      }
      playbackController.pause();
      setOpenTool("recordings");
    } catch (error) {
      setRecordingMessage(error instanceof Error ? error.message : t("room:recording.saveFailed"));
      setRecordingPhase("error");
    } finally {
      releaseRecordingStream();
    }
  }, [
    activeReview.id,
    mainTrackRole,
    microphoneMonitor.devices,
    microphoneMonitor.reverb,
    microphoneMonitor.selectedDeviceId,
    onGetRecordingMediaUrl,
    onSaveRecording,
    playbackController,
    reviewTitle,
    recordingPhase,
    releaseRecordingStream,
    t
  ]);

  const startRecording = useCallback(async () => {
    if (!hasPlayableMedia || recordingLocked) {
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setRecordingMessage(t("room:recording.unavailable"));
      setRecordingPhase("error");
      return;
    }

    const generation = recordingGenerationRef.current + 1;
    recordingGenerationRef.current = generation;
    setRecordingMessage("");
    setOpenTool(null);
    setRecordingPhase("preparing");
    setRecordingMessage(t("room:recording.preparing"));

    try {
      const stream = await microphoneMonitor.acquireRecordingStream();
      if (recordingGenerationRef.current !== generation) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const trackSettings = stream.getAudioTracks()[0]?.getSettings();
      const resolvedDeviceId =
        trackSettings?.deviceId ?? (microphoneMonitor.selectedDeviceId || null);
      const resolvedDevice = microphoneMonitor.devices.find(
        (candidate) => candidate.deviceId === resolvedDeviceId
      );
      recordingDeviceRef.current = {
        deviceId: resolvedDeviceId,
        deviceLabel: resolvedDevice?.label ?? null
      };
      const mimeType = preferredRecordingMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 192_000 })
        : new MediaRecorder(stream, { audioBitsPerSecond: 192_000 });
      recordingStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      recordingChunksRef.current = [];
      recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size > 0) {
          recordingChunksRef.current.push(event.data);
        }
      });

      playbackController.pause();
      playbackController.seek(0, false);
      setRecordingPhase("countdown");
      for (let count = 3; count >= 1; count -= 1) {
        if (recordingGenerationRef.current !== generation) {
          return;
        }
        setRecordingCountdown(count);
        await wait(900);
      }
      if (recordingGenerationRef.current !== generation) {
        return;
      }

      recorder.start(1000);
      recordingStartedAtRef.current = performance.now();
      setRecordingElapsed(0);
      setRecordingPhase("recording");
      setRecordingMessage(t("room:recording.live"));
      playbackController.seek(0, false);
      playbackController.play();
    } catch (error) {
      releaseRecordingStream();
      setRecordingMessage(error instanceof Error ? error.message : t("room:recording.captureFailed"));
      setRecordingPhase("error");
    }
  }, [
    hasPlayableMedia,
    microphoneMonitor.devices,
    microphoneMonitor.noiseReduction,
    microphoneMonitor.selectedDeviceId,
    playbackController,
    recordingLocked,
    releaseRecordingStream,
    t
  ]);

  useEffect(() => {
    listRecordingsRef.current = onListRecordings;
  }, [onListRecordings]);

  useEffect(() => {
    let cancelled = false;
    setRecordingsLoading(true);
    setRecordingsError("");
    setActiveRecordingId(null);
    setActiveRecordingUrl("");
    setRecordingMixDrafts({});
    setRecordingRenameDrafts({});
    setRecordingWorkingId(null);
    setRecordingDeletingId(null);
    void listRecordingsRef.current(activeReview.id)
      .then((recordings) => {
        if (!cancelled) {
          setRecordingPackages(recordings);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setRecordingPackages([]);
          setRecordingsError(
            error instanceof Error ? error.message : t("room:recording.loadFailed")
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setRecordingsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeReview.id, t]);

  useEffect(() => {
    if (recordingPhase !== "recording") {
      return undefined;
    }
    const timer = window.setInterval(() => {
      setRecordingElapsed(Math.max(0, (performance.now() - recordingStartedAtRef.current) / 1000));
    }, 250);
    return () => window.clearInterval(timer);
  }, [recordingPhase]);

  const endedCountRef = useRef(playbackController.endedCount);
  useEffect(() => {
    if (
      playbackController.endedCount > endedCountRef.current &&
      recordingPhase === "recording"
    ) {
      void stopAndSaveRecording();
    }
    endedCountRef.current = playbackController.endedCount;
  }, [playbackController.endedCount, recordingPhase, stopAndSaveRecording]);

  useEffect(() => {
    return () => {
      recordingGenerationRef.current += 1;
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.stop();
      }
      releaseRecordingStream();
    };
  }, [releaseRecordingStream]);

  useEffect(() => {
    if (!openTool) {
      return undefined;
    }

    function handleOutsidePointer(event: globalThis.PointerEvent) {
      if (event.target instanceof Node && !toolsRef.current?.contains(event.target)) {
        setOpenTool(null);
      }
    }

    function handleToolKeydown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpenTool(null);
      }
    }

    document.addEventListener("pointerdown", handleOutsidePointer);
    document.addEventListener("keydown", handleToolKeydown);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePointer);
      document.removeEventListener("keydown", handleToolKeydown);
    };
  }, [openTool]);

  async function toggleRecordingPreview(recording: RecordingPackage) {
    if (activeRecordingId === recording.id) {
      setActiveRecordingId(null);
      setActiveRecordingUrl("");
      return;
    }
    const filePath = primaryRecordingFile(recording);
    if (!filePath) {
      return;
    }
    setRecordingPreviewLoadingId(recording.id);
    setRecordingsError("");
    try {
      const mediaUrl = await onGetRecordingMediaUrl(filePath);
      setActiveRecordingId(recording.id);
      setActiveRecordingUrl(mediaUrl);
    } catch (error) {
      setRecordingsError(
        error instanceof Error ? error.message : t("room:recording.previewFailed")
      );
    } finally {
      setRecordingPreviewLoadingId(null);
    }
  }

  async function applyRecordingMix(recording: RecordingPackage) {
    const draft = recordingMixDrafts[recording.id] ?? {};
    const levels = recordingMixLevels(recording);
    const vocalOffsetMs = clampRecordingOffset(
      draft.vocalOffsetMs ?? recording.mix.vocalOffsetMs ?? 0
    );
    setRecordingWorkingId(recording.id);
    setRecordingsError("");
    try {
      const updatedRecording = await onUpdateRecordingMix({
        recordingPackageId: recording.id,
        vocalGain: draft.vocalGain ?? levels.vocalGain,
        musicGain: draft.musicGain ?? levels.musicGain,
        reverb: draft.reverb ?? levels.reverb,
        vocalOffsetMs,
        preferBackingTrack: draft.preferBackingTrack ?? recording.mix.preferBackingTrack,
        exportFormat: draft.exportFormat ?? recording.mix.exportFormat
      });
      setRecordingPackages((current) =>
        current.map((candidate) =>
          candidate.id === updatedRecording.id ? updatedRecording : candidate
        )
      );
      setRecordingMixDrafts((current) => ({
        ...current,
        [updatedRecording.id]: {
          ...updatedRecording.mix,
          vocalOffsetMs: updatedRecording.mix.vocalOffsetMs ?? vocalOffsetMs
        }
      }));
      const take = updatedRecording.takes.find(
        (candidate) => candidate.id === updatedRecording.mix.activeTakeId
      ) ?? updatedRecording.takes[0];
      saveRecordingCalibration(vocalOffsetMs, take?.deviceId, take?.deviceLabel);

      const filePath = primaryRecordingFile(updatedRecording);
      if (filePath) {
        const mediaUrl = await onGetRecordingMediaUrl(filePath);
        setActiveRecordingId(updatedRecording.id);
        setActiveRecordingUrl(mediaUrl);
      }
      setRecordingMessage(t("room:recording.mixUpdated"));
    } catch (error) {
      setRecordingsError(
        error instanceof Error ? error.message : t("room:recording.mixFailed")
      );
    } finally {
      setRecordingWorkingId(null);
    }
  }

  async function applyRecordingRename(recording: RecordingPackage) {
    const title = (
      recordingRenameDrafts[recording.id]
      ?? recordingDisplayTitle(recording, reviewTitle)
    ).trim();
    if (!title || title === recording.title) {
      return;
    }
    setRecordingWorkingId(recording.id);
    setRecordingsError("");
    try {
      const updatedRecording = await onRenameRecording({
        recordingPackageId: recording.id,
        title
      });
      setRecordingPackages((current) =>
        current.map((candidate) =>
          candidate.id === updatedRecording.id ? updatedRecording : candidate
        )
      );
      setRecordingRenameDrafts((current) => ({
        ...current,
        [updatedRecording.id]: updatedRecording.title
      }));
      setRecordingMessage(t("room:recording.renamed"));
    } catch (error) {
      setRecordingsError(
        error instanceof Error ? error.message : t("room:recording.renameFailed")
      );
    } finally {
      setRecordingWorkingId(null);
    }
  }

  async function removeRecording(recording: RecordingPackage) {
    const title = recordingDisplayTitle(recording, reviewTitle);
    if (!window.confirm(t("room:recording.deleteConfirm", { title }))) {
      return;
    }
    setRecordingDeletingId(recording.id);
    setRecordingsError("");
    try {
      const remaining = await onDeleteRecording(recording.id);
      setRecordingPackages(
        remaining.filter((candidate) => candidate.sourceSongPackageId === activeReview.id)
      );
      setRecordingMixDrafts((current) => {
        const next = { ...current };
        delete next[recording.id];
        return next;
      });
      setRecordingRenameDrafts((current) => {
        const next = { ...current };
        delete next[recording.id];
        return next;
      });
      if (activeRecordingId === recording.id) {
        setActiveRecordingId(null);
        setActiveRecordingUrl("");
      }
      setRecordingMessage(t("room:recording.deleted"));
    } catch (error) {
      setRecordingsError(
        error instanceof Error ? error.message : t("room:recording.deleteFailed")
      );
    } finally {
      setRecordingDeletingId(null);
    }
  }

  function seekFromProgressPointer(event: PointerEvent<HTMLDivElement>) {
    if (!hasPlayableMedia || recordingLocked || progressMax <= 0) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    playbackController.seek(ratio * progressMax, playbackController.isPlaying);
  }

  function handleProgressPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!hasPlayableMedia) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    seekFromProgressPointer(event);
  }

  function applyLyricOffset(offsetSeconds: number) {
    if (!scriptText.trim() || Math.abs(offsetSeconds) < 0.001) {
      return;
    }
    const shifted = shiftTimedText(scriptText, offsetSeconds);
    if (shifted !== scriptText) {
      setLyricsOffsetSec((current) => current + offsetSeconds);
      onScriptChange(shifted);
    }
  }

  function syncCueToPlayback(cue: Cue) {
    applyLyricOffset(playbackController.currentTime - cue.start);
  }

  function setLyricsVisible(visible: boolean) {
    const hidden = hiddenLyricIds.filter((id) => id !== activeReview.id);
    const shown = shownLyricIds.filter((id) => id !== activeReview.id);
    const nextHidden = visible ? hidden : [...hidden, activeReview.id];
    const nextShown = visible ? [...shown, activeReview.id] : shown;
    setHiddenLyricIds(nextHidden);
    setShownLyricIds(nextShown);
    saveLyricIds(HIDDEN_LYRICS_STORAGE_KEY, nextHidden);
    saveLyricIds(SHOWN_LYRICS_STORAGE_KEY, nextShown);
  }

  // The reverb key turns it off and back on at the amount it had.
  const reverbBeforeOffRef = useRef(DEFAULT_REVERB);
  function toggleReverb() {
    if (microphoneMonitor.reverb > 0) {
      reverbBeforeOffRef.current = microphoneMonitor.reverb;
      microphoneMonitor.setReverb(0);
      return;
    }
    microphoneMonitor.setReverb(reverbBeforeOffRef.current || DEFAULT_REVERB);
    if (!microphoneMonitor.isMonitoring) {
      microphoneMonitor.setIsMonitoring(true);
    }
  }

  function toggleMicrophone() {
    if (microphoneMonitor.isMonitoring) {
      microphoneMonitor.setIsMonitoring(false);
      return;
    }
    if (microphoneMonitor.monitorGain <= 0) {
      microphoneMonitor.setMonitorGain(0.35);
    }
    microphoneMonitor.setIsMonitoring(true);
  }

  return (
    <motion.main
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: motionDuration.base, ease: motionEase }}
      data-theme="dark"
      className="roomStage"
    >
      <section className="roomStageCanvas" data-lyrics-hidden={lyricsHidden}>
        {previewOnPage ? (
          <video
            ref={playbackController.previewRef}
            className="roomStageMedia"
            src={playbackController.previewUrl}
            data-ready={showVisualPreview}
            muted
            playsInline
            preload="metadata"
            onLoadedMetadata={playbackController.onLoadedMetadata}
            onDurationChange={playbackController.onDurationChange}
            onLoadedData={playbackController.onPreviewReady}
            onPlaying={playbackController.onPreviewReady}
            onError={playbackController.onPreviewError}
          />
        ) : null}

        {showLocalVideo ? (
          <video
            key={playbackController.mediaUrl}
            ref={playbackController.mediaRef as RefObject<HTMLVideoElement>}
            className="roomStageMedia"
            src={playbackController.mediaUrl}
            crossOrigin={mediaReadable ? "anonymous" : undefined}
            playsInline
            preload="auto"
            onLoadedMetadata={playbackController.onLoadedMetadata}
            onDurationChange={playbackController.onDurationChange}
            onCanPlay={playbackController.onCanPlay}
            onPlay={playbackController.onPlay}
            onPause={playbackController.onPause}
            onEnded={playbackController.onEnded}
            onSeeking={playbackController.onSeeking}
            onSeeked={playbackController.onSeeked}
            onTimeUpdate={playbackController.onTimeUpdate}
          />
        ) : null}

        {showStageVisual && stageStyle !== "bars" ? (
          <div className="roomStageFallback" data-shader={stageStyle}>
            <StageShaderCanvas
              shader={stageStyle}
              mediaRef={playbackController.mediaRef}
              isPlaying={playbackController.isPlaying}
              progress={playbackController.duration > 0 ? playbackController.currentTime / playbackController.duration : 0}
            />
          </div>
        ) : null}

        {showStageVisual && stageStyle === "bars" ? (
          <div className="roomStageFallback" data-tuner="true">
            {stageCover ? (
              <img
                key={stageCover}
                className="roomStageCover"
                src={stageCover}
                alt=""
                data-loaded={stageCoverLoaded === stageCover}
                onLoad={() => setStageCoverLoaded(stageCover)}
                onError={() => setStageCoverLoaded(null)}
              />
            ) : null}
            <StageTuner
              mediaRef={playbackController.mediaRef}
              isPlaying={playbackController.isPlaying}
              progress={playbackController.duration > 0 ? playbackController.currentTime / playbackController.duration : 0}
              searching={Boolean(awaitingTitle)}
            />
          </div>
        ) : null}

        <div className="roomStageScrim" aria-hidden="true" />

        <header className="roomStageTopbar">
          <div className="roomStageNow">
            <span>{t("room:nowSinging")}</span>
            <strong title={reviewTitle}>{reviewTitle}</strong>
            <p>{trackRoleLabel} · {selectedMediaName}</p>
          </div>
          <button
            type="button"
            className="roomStageExit"
            onClick={onBackHome}
            disabled={recordingLocked}
            aria-label={t("room:leaveStage")}
            title={t("room:leaveStage")}
          >
            <Icon name="home" />
          </button>
        </header>

        {recordingPhase === "countdown" ? (
          <div className="roomRecordingCountdown" role="status" aria-live="assertive">
            <span>{t("room:recording.getReady")}</span>
            <strong>{recordingCountdown}</strong>
            <button type="button" onClick={() => void stopAndSaveRecording()}>
              {t("room:recording.cancel")}
            </button>
          </div>
        ) : null}

        {recordingPhase === "recording" || recordingPhase === "saving" ? (
          <div className="roomRecordingLive" data-phase={recordingPhase} role="status" aria-live="polite">
            <span aria-hidden="true" />
            <strong>
              {recordingPhase === "recording"
                ? `${t("room:recording.live")} · ${formatClock(recordingElapsed)}`
                : t("room:recording.saving")}
            </strong>
          </div>
        ) : null}

        {awaitingTitle ? (
          <div className="roomWaiting" role="status" aria-live="polite">
            <span>{t("room:requests.waitingLabel")}</span>
            <strong>{awaitingTitle}</strong>
            <span>
              {makingProgress !== null
                ? t("room:requests.state.makingPercent", { percent: Math.round(makingProgress * 100) })
                : t("room:requests.waitingHint")}
            </span>
            <button type="button" onClick={onSkipWaiting}>
              {t("room:requests.skipWaiting")}
            </button>
          </div>
        ) : null}

        {showUpNext && upNext ? (
          <p className="roomUpNext" role="status">
            <span>{t("room:requests.upNext")}</span>
            <strong>{upNext.title}</strong>
            {upNext.state === "making" ? <span>{t("room:requests.state.making")}</span> : null}
          </p>
        ) : null}

        {quietSkip ? (
          <button type="button" className="roomSkipIntro" onClick={() => playbackController.seek(quietSkip.to, true)}>
            {t(quietSkip.intro ? "room:skipIntro" : "room:skipBreak")}
          </button>
        ) : null}

        {lyricsHidden ? null : (
          <div className="roomLyrics roomStageLyrics" data-effect={lyricEffect} data-font={lyricFont} data-color={lyricColor}>
            <p className="roomLyricContext">
              {countIn > 0 ? (
                <span className="roomCountIn" aria-hidden="true">
                  {Array.from({ length: countIn }, (_, index) => (
                    <i key={index} />
                  ))}
                </span>
              ) : (
                previousCue?.text ?? ""
              )}
            </p>
            <KaraokeLyricLine
              key={cueKey}
              cue={activeCue}
              currentTime={playbackController.currentTime}
              effect={lyricEffect}
            />
            <p className="roomLyricContext">{nextCue?.text ?? ""}</p>
          </div>
        )}
      </section>

      <footer className="roomControlDock">
        <div
          ref={progressRef}
          role="slider"
          aria-label={t("room:transport.position")}
          aria-valuemin={0}
          aria-valuemax={Math.round(progressMax)}
          aria-valuenow={Math.round(progressValue)}
          aria-valuetext={`${formatClock(progressValue)} / ${progressMax > 0 ? formatClock(progressMax) : "--:--"}`}
          data-disabled={!hasPlayableMedia || recordingLocked}
          className="roomProgress"
          onPointerDown={handleProgressPointerDown}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              seekFromProgressPointer(event);
            }
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId);
            }
          }}
          onKeyDown={(event) => {
            if (!hasPlayableMedia || recordingLocked || progressMax <= 0) {
              return;
            }
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              playbackController.seek(Math.max(0, progressValue - 5), playbackController.isPlaying);
            }
            if (event.key === "ArrowRight") {
              event.preventDefault();
              playbackController.seek(Math.min(progressMax, progressValue + 5), playbackController.isPlaying);
            }
          }}
          tabIndex={hasPlayableMedia && !recordingLocked ? 0 : -1}
        >
          <span className="roomProgressTrack" />
          <span className="roomProgressFill" style={{ transform: `scaleX(${progressPercent / 100})` }} />
          <span className="roomProgressThumb" style={{ left: `${progressPercent}%` }} />
        </div>

        <div className="roomControlRow">
          <div className="roomControlTrack">
            <HoverFillGroup<TrackRole>
              ariaLabel={t("room:trackRole")}
              className="grid-cols-2"
              value={mainTrackRole}
              onChange={onTrackRoleChange}
              items={[
                { value: "original", label: t("room:tracks.original"), disabled: recordingLocked || !trackAssets.original },
                { value: "backing", label: t("room:tracks.backing"), disabled: recordingLocked || !trackAssets.backing }
              ]}
            />
          </div>

          <div className="roomTransport">
            <span className="roomTransportTime">{formatClock(progressValue)}</span>
            <button
              type="button"
              disabled={!hasPlayableMedia || recordingLocked}
              onClick={() => void onPlayPrevious()}
              aria-label={t("room:transport.previous")}
              title={t("room:transport.previous")}
              className="roomTransportButton"
            >
              <Icon name="previous" />
            </button>
            <button
              type="button"
              disabled={!hasPlayableMedia || recordingLocked}
              onClick={playbackController.isPlaying ? playbackController.pause : playbackController.play}
              aria-label={playbackController.isPlaying ? t("room:transport.pause") : t("room:transport.play")}
              title={playbackController.isPlaying ? t("room:transport.pause") : t("room:transport.play")}
              className="roomTransportButton roomTransportButton--primary"
            >
              <Icon name={playbackController.isPlaying ? "pause" : "play"} />
            </button>
            <button
              type="button"
              disabled={!hasPlayableMedia || recordingLocked}
              onClick={() => void onPlayNext()}
              aria-label={t("room:transport.next")}
              title={upNext ? `${t("room:transport.next")}: ${upNext.title}` : t("room:transport.next")}
              className="roomTransportButton"
            >
              <Icon name="next" />
            </button>
            <span className="roomTransportTime">{progressMax > 0 ? formatClock(progressMax) : "--:--"}</span>
          </div>

          <div className="roomTools" ref={toolsRef}>
            <button
              type="button"
              className="roomRecordButton"
              data-phase={recordingPhase}
              disabled={
                !hasPlayableMedia ||
                recordingPhase === "preparing" ||
                recordingPhase === "saving"
              }
              onClick={() => {
                if (recordingPhase === "recording" || recordingPhase === "countdown") {
                  void stopAndSaveRecording();
                } else {
                  void startRecording();
                }
              }}
              aria-label={
                recordingPhase === "recording"
                  ? t("room:recording.stop")
                  : t("room:recording.start")
              }
              title={recordingMessage || t("room:recording.startHint")}
            >
              <span className="roomRecordGlyph" aria-hidden="true" />
              <span>
                {recordingPhase === "recording"
                  ? formatClock(recordingElapsed)
                  : recordingPhase === "preparing"
                    ? t("room:recording.preparing")
                  : recordingPhase === "saving"
                    ? t("room:recording.saving")
                    : t("room:recording.record")}
              </span>
            </button>

            <button
              type="button"
              className="roomToolTrigger"
              data-open={openTool === "recordings"}
              onClick={() => setOpenTool((current) => current === "recordings" ? null : "recordings")}
              aria-label={t("room:recording.library")}
              title={recordingMessage || t("room:recording.library")}
              aria-expanded={openTool === "recordings"}
              aria-controls="roomToolPanel"
              disabled={recordingLocked}
            >
              <Icon name="headphones" />
              {recordingPackages.length > 0 ? (
                <span className="roomToolBadge">{recordingPackages.length}</span>
              ) : null}
            </button>

            <button
              type="button"
              className="roomToolTrigger"
              data-open={openTool === "mixer"}
              onClick={() => setOpenTool((current) => current === "mixer" ? null : "mixer")}
              aria-label={t("room:volumes.title")}
              title={t("room:volumes.title")}
              aria-expanded={openTool === "mixer"}
              aria-controls="roomToolPanel"
              disabled={recordingLocked}
            >
              <Icon name={playbackController.muted ? "volumeMute" : "volume"} />
            </button>

            <button
              type="button"
              className="roomToolTrigger roomToolTrigger--text"
              data-open={openTool === "style"}
              data-lyrics-hidden={lyricsHidden}
              onClick={() => setOpenTool((current) => current === "style" ? null : "style")}
              aria-label={lyricsHidden ? `${t("room:stylePanel")} · ${t("room:lyricsVisibility.hiddenStatus")}` : t("room:stylePanel")}
              title={lyricsHidden ? `${t("room:stylePanel")} · ${t("room:lyricsVisibility.hiddenStatus")}` : t("room:stylePanel")}
              aria-expanded={openTool === "style"}
              aria-controls="roomToolPanel"
            >
              Aa
            </button>

            <button
              type="button"
              className="roomToolTrigger"
              data-open={openTool === "queue"}
              onClick={() => setOpenTool((current) => current === "queue" ? null : "queue")}
              aria-label={t("room:requests.title")}
              title={t("room:requests.title")}
              aria-expanded={openTool === "queue"}
              aria-controls="roomToolPanel"
              disabled={recordingLocked}
            >
              <Icon name="menu" />
              {requests.length > 0 ? <span className="roomToolBadge">{requests.length}</span> : null}
            </button>

            <button
              type="button"
              className="roomToolTrigger"
              data-open={openTool === "settings"}
              onClick={() => setOpenTool((current) => current === "settings" ? null : "settings")}
              aria-label={t("room:settings")}
              title={t("room:settings")}
              aria-expanded={openTool === "settings"}
              aria-controls="roomToolPanel"
              disabled={recordingLocked}
            >
              <Icon name="settings" />
            </button>

            {openTool ? (
              <div
                id="roomToolPanel"
                className="roomToolPanel"
                data-tool={openTool}
                role="dialog"
                aria-modal="false"
                aria-label={toolPanelTitle}
              >
                <header className="roomToolPanelHeader">
                  <div>
                    <strong>{toolPanelTitle}</strong>
                    {toolPanelMeta ? <span>{toolPanelMeta}</span> : null}
                  </div>
                  <button
                    type="button"
                    className="roomToolPanelClose"
                    onClick={() => setOpenTool(null)}
                    aria-label={t("common:notifications.dismiss")}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </header>

                {openTool === "recordings" ? (
                  <div className="roomRecordingLibrary">
                    <div className="roomRecordingLibraryIntro">
                      <div>
                        <strong>{t("room:recording.savedOnMac")}</strong>
                        <span>~/Music/VocalFlow/Recordings</span>
                      </div>
                      <button type="button" onClick={() => void onOpenRecordingRoot()}>
                        <Icon name="folder" />
                        {t("room:recording.openAll")}
                      </button>
                    </div>

                    {recordingsError ? (
                      <p className="roomRecordingLibraryNotice" role="alert">{recordingsError}</p>
                    ) : null}

                    {recordingsLoading ? (
                      <p className="roomRecordingLibraryNotice" aria-live="polite">
                        {t("room:recording.loading")}
                      </p>
                    ) : recordingPackages.length === 0 ? (
                      <div className="roomRecordingEmpty">
                        <span className="roomRecordGlyph" aria-hidden="true" />
                        <strong>{t("room:recording.empty")}</strong>
                        <p>{t("room:recording.emptyHint")}</p>
                      </div>
                    ) : (
                      <div className="roomRecordingList" role="list">
                        {recordingPackages.map((recording, index) => {
                          const displayTitle = recordingDisplayTitle(recording, reviewTitle);
                          const filePath = primaryRecordingFile(recording);
                          const duration = recordingDuration(recording);
                          const format = recording.exports[0]?.format ?? "wav";
                          const isPreviewOpen =
                            activeRecordingId === recording.id && Boolean(activeRecordingUrl);
                          const mixDraft = recordingMixDrafts[recording.id] ?? {};
                          const savedLevels = recordingMixLevels(recording);
                          const draftVocalGain = mixDraft.vocalGain ?? savedLevels.vocalGain;
                          const draftMusicGain = mixDraft.musicGain ?? savedLevels.musicGain;
                          const draftReverb = mixDraft.reverb ?? savedLevels.reverb;
                          const savedVocalOffsetMs = recording.mix.vocalOffsetMs ?? 0;
                          const draftVocalOffsetMs =
                            mixDraft.vocalOffsetMs ?? savedVocalOffsetMs;
                          const draftPreferBacking =
                            mixDraft.preferBackingTrack ?? recording.mix.preferBackingTrack;
                          const draftExportFormat =
                            mixDraft.exportFormat ?? recording.mix.exportFormat;
                          const renameDraft =
                            recordingRenameDrafts[recording.id] ?? displayTitle;
                          const mixChanged =
                            !recording.exports[0]
                            || !savedLevels.levelled
                            || draftVocalGain !== recording.mix.vocalGain
                            || draftMusicGain !== recording.mix.musicGain
                            || draftReverb !== (recording.mix.reverb ?? 0)
                            || draftVocalOffsetMs !== savedVocalOffsetMs
                            || draftPreferBacking !== recording.mix.preferBackingTrack
                            || draftExportFormat !== recording.mix.exportFormat;
                          const vocalOffsetLabel =
                            draftVocalOffsetMs > 0
                              ? t("room:recording.advanceVocal", {
                                  value: draftVocalOffsetMs
                                })
                              : draftVocalOffsetMs < 0
                                ? t("room:recording.delayVocal", {
                                    value: Math.abs(draftVocalOffsetMs)
                                  })
                                : t("room:recording.noOffset");
                          return (
                            <article
                              className="roomRecordingItem"
                              data-preview-open={isPreviewOpen}
                              key={recording.id}
                              role="listitem"
                              title={recording.outputDir}
                            >
                              <div className="roomRecordingItemMain">
                                <span className="roomRecordingIndex">
                                  {String(recordingPackages.length - index).padStart(2, "0")}
                                </span>
                                <div>
                                  <strong>{displayTitle}</strong>
                                  <span>
                                    <time dateTime={recording.createdAt}>
                                      {formatRecordingDate(recording.createdAt)}
                                    </time>
                                    {" · "}
                                    {duration ? formatClock(duration) : "--:--"}
                                    {" · "}
                                    {format.toUpperCase()}
                                  </span>
                                </div>
                              </div>
                              <div className="roomRecordingActions">
                                <button
                                  type="button"
                                  onClick={() => void toggleRecordingPreview(recording)}
                                  disabled={!filePath || recordingPreviewLoadingId === recording.id}
                                  aria-label={
                                    isPreviewOpen
                                      ? t("room:recording.hidePreview")
                                      : t("room:recording.preview")
                                  }
                                >
                                  <Icon name={isPreviewOpen ? "stop" : "play"} />
                                  {recordingPreviewLoadingId === recording.id
                                    ? t("room:recording.loading")
                                    : isPreviewOpen
                                      ? t("room:recording.hidePreview")
                                      : t("room:recording.preview")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => filePath && void onOpenRecordingPath(filePath)}
                                  disabled={!filePath}
                                  aria-label={t("room:recording.openFile")}
                                  title={t("room:recording.openFile")}
                                >
                                  <Icon name="music" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void onOpenRecordingPath(recording.outputDir)}
                                  aria-label={t("room:recording.openFolder")}
                                  title={t("room:recording.openFolder")}
                                >
                                  <Icon name="folder" />
                                </button>
                                <button
                                  type="button"
                                  className="roomRecordingDelete"
                                  onClick={() => void removeRecording(recording)}
                                  disabled={recordingDeletingId === recording.id}
                                  aria-label={t("room:recording.delete")}
                                  title={t("room:recording.delete")}
                                >
                                  <Icon name="trash" />
                                </button>
                              </div>
                              {isPreviewOpen ? (
                                <>
                                  <audio
                                    className="roomRecordingAudio"
                                    src={activeRecordingUrl}
                                    controls
                                    autoPlay
                                    preload="metadata"
                                  />
                                  <div className="roomRecordingReviewEditor">
                                    <div className="roomRecordingRename">
                                      <input
                                        type="text"
                                        value={renameDraft}
                                        maxLength={120}
                                        aria-label={t("room:recording.name")}
                                        onChange={(event) => {
                                          setRecordingRenameDrafts((current) => ({
                                            ...current,
                                            [recording.id]: event.currentTarget.value
                                          }));
                                        }}
                                        onKeyDown={(event) => {
                                          if (event.key === "Enter") {
                                            void applyRecordingRename(recording);
                                          }
                                        }}
                                      />
                                      <button
                                        type="button"
                                        disabled={
                                          recordingWorkingId === recording.id
                                          || !renameDraft.trim()
                                          || renameDraft.trim() === recording.title
                                        }
                                        onClick={() => void applyRecordingRename(recording)}
                                      >
                                        {t("room:recording.rename")}
                                      </button>
                                    </div>

                                    <div className="roomRecordingMixGrid">
                                      <label>
                                        <span>{t("room:recording.vocalGain")}</span>
                                        <strong>{draftVocalGain.toFixed(2)}×</strong>
                                        <Slider
                                          min={0}
                                          max={2}
                                          step={0.05}
                                          value={draftVocalGain}
                                          aria-label={t("room:recording.vocalGain")}
                                          resetValue={1}
                                          onChange={(vocalGain) => {
                                            setRecordingMixDrafts((current) => ({
                                              ...current,
                                              [recording.id]: {
                                                ...current[recording.id],
                                                vocalGain
                                              }
                                            }));
                                          }}
                                        />
                                      </label>
                                      <label>
                                        <span>{t("room:recording.musicGain")}</span>
                                        <strong>{draftMusicGain.toFixed(2)}×</strong>
                                        <Slider
                                          min={0}
                                          max={2}
                                          step={0.05}
                                          value={draftMusicGain}
                                          aria-label={t("room:recording.musicGain")}
                                          resetValue={1}
                                          onChange={(musicGain) => {
                                            setRecordingMixDrafts((current) => ({
                                              ...current,
                                              [recording.id]: {
                                                ...current[recording.id],
                                                musicGain
                                              }
                                            }));
                                          }}
                                        />
                                      </label>
                                      <label title={t("room:recording.reverbHint")}>
                                        <span>{t("room:recording.reverb")}</span>
                                        <strong>{Math.round(draftReverb * 100)}</strong>
                                        <Slider
                                          min={0}
                                          max={1}
                                          step={0.05}
                                          value={draftReverb}
                                          aria-label={t("room:recording.reverb")}
                                          onChange={(reverb) => {
                                            setRecordingMixDrafts((current) => ({
                                              ...current,
                                              [recording.id]: {
                                                ...current[recording.id],
                                                reverb
                                              }
                                            }));
                                          }}
                                        />
                                      </label>
                                    </div>

                                    <div className="roomRecordingCalibration">
                                      <div>
                                        <strong>{t("room:recording.alignment")}</strong>
                                        <span>{vocalOffsetLabel}</span>
                                      </div>
                                      <Slider
                                        min={-RECORDING_VOCAL_OFFSET_LIMIT_MS}
                                        max={RECORDING_VOCAL_OFFSET_LIMIT_MS}
                                        step={10}
                                        origin={0}
                                        resetValue={0}
                                        value={draftVocalOffsetMs}
                                        valueText={vocalOffsetLabel}
                                        onChange={(value) => {
                                          const vocalOffsetMs = clampRecordingOffset(value);
                                          setRecordingMixDrafts((current) => ({
                                            ...current,
                                            [recording.id]: {
                                              ...current[recording.id],
                                              vocalOffsetMs
                                            }
                                          }));
                                        }}
                                        aria-label={t("room:recording.alignment")}
                                      />
                                    </div>

                                    <div className="roomRecordingExportRow">
                                      <label>
                                        <span>{t("room:recording.format")}</span>
                                        <select
                                          value={draftExportFormat}
                                          onChange={(event) => {
                                            const exportFormat = event.currentTarget.value as RecordingExportFormat;
                                            setRecordingMixDrafts((current) => ({
                                              ...current,
                                              [recording.id]: {
                                                ...current[recording.id],
                                                exportFormat
                                              }
                                            }));
                                          }}
                                        >
                                          <option value="m4a">M4A</option>
                                          <option value="mp3">MP3</option>
                                          <option value="wav">WAV</option>
                                        </select>
                                      </label>
                                      <label className="roomRecordingBackingChoice">
                                        <input
                                          type="checkbox"
                                          checked={draftPreferBacking}
                                          disabled={!trackAssets.backing}
                                          onChange={(event) => {
                                            const preferBackingTrack = event.currentTarget.checked;
                                            setRecordingMixDrafts((current) => ({
                                              ...current,
                                              [recording.id]: {
                                                ...current[recording.id],
                                                preferBackingTrack
                                              }
                                            }));
                                          }}
                                        />
                                        <span>{t("room:recording.useBacking")}</span>
                                      </label>
                                    </div>

                                    <div className="roomRecordingCalibrationActions">
                                      <button
                                        type="button"
                                        disabled={draftVocalOffsetMs === 0}
                                        onClick={() => {
                                          setRecordingMixDrafts((current) => ({
                                            ...current,
                                            [recording.id]: {
                                              ...current[recording.id],
                                              vocalOffsetMs: 0
                                            }
                                          }));
                                        }}
                                      >
                                        {t("room:recording.resetAlignment")}
                                      </button>
                                      <button
                                        type="button"
                                        className="roomRecordingApplyMix"
                                        disabled={recordingWorkingId === recording.id || !mixChanged}
                                        onClick={() => void applyRecordingMix(recording)}
                                      >
                                        {recordingWorkingId === recording.id
                                          ? t("room:recording.remixing")
                                          : t("room:recording.applyMix")}
                                      </button>
                                    </div>
                                  </div>
                                </>
                              ) : null}
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : null}

                {openTool === "mixer" ? (
                  <RoomMixerPanel
                    mediaVolume={playbackController.volume}
                    mediaMuted={playbackController.muted}
                    mediaDisabled={!hasPlayableMedia}
                    onMediaVolumeChange={playbackController.setVolume}
                    onToggleMediaMute={playbackController.toggleMute}
                    keyShift={keyShift}
                    keyDisabled={!hasPlayableMedia || !mediaReadable || keyFailed || recordingLocked}
                    onKeyChange={changeKey}
                    micGain={microphoneMonitor.monitorGain}
                    micEnabled={microphoneMonitor.isMonitoring}
                    onMicGainChange={(gain) => {
                      microphoneMonitor.setMonitorGain(gain);
                      if (gain > 0 && !microphoneMonitor.isMonitoring) {
                        microphoneMonitor.setIsMonitoring(true);
                      }
                    }}
                    onToggleMic={toggleMicrophone}
                    reverb={microphoneMonitor.reverb}
                    onReverbChange={(amount) => {
                      microphoneMonitor.setReverb(amount);
                      if (amount > 0 && !microphoneMonitor.isMonitoring) {
                        microphoneMonitor.setIsMonitoring(true);
                      }
                    }}
                    onToggleReverb={toggleReverb}
                  />
                ) : null}

                {openTool === "style" ? (
                  <div className="roomStyleList">
                    <div className="roomStylePreview" data-effect={lyricEffect} data-font={lyricFont} data-color={lyricColor}>
                      <strong className={cn("stageStylePreview", lyricFontPreviewClasses[lyricFont])}>
                        {t("room:styleSample")}
                      </strong>
                    </div>
                    <div
                      className="roomStyleRow"
                      title={t(lyricsChoice === null && mvShowsLyrics ? "room:lyricsVisibility.mvOwn" : "room:lyricsVisibility.hint")}
                    >
                      <span className="roomPopoverLabel">
                        {t(lyricsChoice === null && mvShowsLyrics ? "room:lyricsVisibility.mvOwnLabel" : "room:lyricsVisibility.label")}
                      </span>
                      <div className="roomChoices" role="radiogroup" aria-label={t("room:lyricsVisibility.label")}>
                        {[true, false].map((visible) => (
                          <button
                            key={String(visible)}
                            type="button"
                            role="radio"
                            aria-checked={lyricsHidden !== visible}
                            data-selected={lyricsHidden !== visible}
                            onClick={() => {
                              if (lyricsHidden === visible) {
                                setLyricsVisible(visible);
                              }
                            }}
                          >
                            {t(visible ? "room:lyricsVisibility.show" : "room:lyricsVisibility.hide")}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="roomStyleRow">
                      <span className="roomPopoverLabel">{t("room:lyricColor.label")}</span>
                      <div className="roomChoices" role="radiogroup" aria-label={t("room:lyricColor.label")}>
                        {lyricColorOptions.map((value) => (
                          <button
                            key={value}
                            type="button"
                            role="radio"
                            aria-checked={lyricColor === value}
                            data-color={value}
                            data-selected={lyricColor === value}
                            onClick={() => chooseLyricColor(value)}
                          >
                            {t(`room:lyricColor.${value}`)}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="roomStyleRow">
                      <span className="roomPopoverLabel">{t("room:effect")}</span>
                      <div className="roomChoices" role="radiogroup" aria-label={t("room:effect")}>
                        {lyricEffectOptions.map((value) => (
                          <button
                            key={value}
                            type="button"
                            role="radio"
                            aria-checked={lyricEffect === value}
                            data-selected={lyricEffect === value}
                            onClick={() => onLyricEffectChange(value)}
                          >
                            {t(`room:effects.${value}`)}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="roomStyleRow">
                      <span className="roomPopoverLabel">{t("room:font")}</span>
                      <div className="roomChoices" role="radiogroup" aria-label={t("room:font")}>
                        {lyricFontOptions.map((value) => (
                          <button
                            key={value}
                            type="button"
                            role="radio"
                            aria-checked={lyricFont === value}
                            data-selected={lyricFont === value}
                            onClick={() => onLyricFontChange(value)}
                          >
                            {t(`room:fonts.${value}`)}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="roomStyleRow" title={t("room:stageVisual.hint")}>
                      <span className="roomPopoverLabel">{t("room:stageVisual.label")}</span>
                      <div className="roomChoices" role="radiogroup" aria-label={t("room:stageVisual.label")}>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={!showStageVisual}
                          data-selected={!showStageVisual}
                          disabled={!stageHasVideo}
                          onClick={chooseStageVideo}
                        >
                          {t("room:stageVisual.mv")}
                        </button>
                        {stageStyleOptions.map((value) => (
                          <button
                            key={value}
                            type="button"
                            role="radio"
                            aria-checked={showStageVisual && stageStyle === value}
                            data-selected={showStageVisual && stageStyle === value}
                            onClick={() => chooseStageStyle(value)}
                          >
                            {t(`room:stageVisual.${value}`)}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : null}

                {openTool === "queue" ? (
                  <div className="roomRequests">
                    <section className="roomRequestSection" aria-label={t("room:requests.title")}>
                      <p className="roomRequestNow">
                        <span>{t("room:requests.now")}</span>
                        <strong title={reviewTitle}>{reviewTitle}</strong>
                      </p>
                      {requests.length ? (
                        <ol className="roomRequestList">
                          {requests.map((item, index) => (
                            <li key={item.id} data-state={item.status}>
                              <span className="roomRequestIndex">{String(index + 1).padStart(2, "0")}</span>
                              <div className="roomRequestBody">
                                <strong title={item.title}>{item.title}</strong>
                                <span>{requestStateText(item, makingProgress, t)}</span>
                              </div>
                              <div className="roomRequestKeys">
                                {item.status === "ready" ? (
                                  <button type="button" onClick={() => void onSingRequest(item)} disabled={recordingLocked}>
                                    {t("room:requests.sing")}
                                  </button>
                                ) : null}
                                {item.status === "failed" ? (
                                  <button type="button" onClick={() => void onRetryRequest(item)}>
                                    {t("room:requests.retry")}
                                  </button>
                                ) : null}
                                {index > 0 ? (
                                  <button type="button" onClick={() => void onMoveRequest(item, 0)}>
                                    {t("room:requests.top")}
                                  </button>
                                ) : null}
                                <button type="button" onClick={() => void onRemoveRequest(item)}>
                                  {t("room:requests.remove")}
                                </button>
                              </div>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p className="roomRequestEmpty">{t("room:requests.empty")}</p>
                      )}
                    </section>

                    <section className="roomRequestSection" aria-label={t("room:requests.library")}>
                      <div className="roomLibraryHead">
                        <span>{t("room:requests.library")}</span>
                        <input
                          type="search"
                          value={libraryFilter}
                          onChange={(event) => setLibraryFilter(event.target.value)}
                          placeholder={t("room:requests.find")}
                          aria-label={t("room:requests.find")}
                        />
                      </div>
                      <ul className="roomLibraryList">
                        {shownSongs.map((entry) => (
                          <li key={entry.id} data-active={entry.id === activeReview.id}>
                            <strong title={entry.title}>{entry.title}</strong>
                            <div className="roomRequestKeys">
                              {entry.id === activeReview.id ? (
                                <span>{t("room:requests.singing")}</span>
                              ) : requestedSongIds.has(entry.id) ? (
                                <span>{t("room:requests.inList")}</span>
                              ) : (
                                <button type="button" onClick={() => onRequestSong(entry.id)}>
                                  {t("room:requests.add")}
                                </button>
                              )}
                              {entry.id === activeReview.id ? null : (
                                <button type="button" onClick={() => onSingSong(entry.id)} disabled={recordingLocked}>
                                  {t("room:requests.sing")}
                                </button>
                              )}
                            </div>
                          </li>
                        ))}
                        {shownSongs.length === 0 ? <li className="roomRequestEmpty">{t("room:requests.noMatch")}</li> : null}
                      </ul>
                    </section>
                  </div>
                ) : null}

                {openTool === "settings" ? (
                  <div className="roomSettingsStack">
                    <MicrophoneMonitorPanel monitor={microphoneMonitor} />
                    <div className="roomStageMenu">
                      <button type="button" onClick={() => { setOpenTool(null); setLyricsEditorOpen(true); }}>
                        <Icon name="lyrics" />
                        {t("room:lyricsEditor.button")}
                        <span>{selectedSubtitleName}</span>
                      </button>
                      {!hasBacking ? (
                        <button type="button" onClick={onSplitVocals} disabled={isRunning}>
                          <Icon name="music" />
                          {isRunning ? t("package:splitRunning") : t("package:splitVocals")}
                        </button>
                      ) : null}
                      <button type="button" onClick={onBackToLyrics}>
                        <Icon name="lyrics" />
                        {t("room:editLyrics")}
                      </button>
                      {activeReview.sourceUrl ? (
                        <button type="button" onClick={onOpenOriginalVideo}>
                          <Icon name="play" />
                          {t("package:openOriginal")}
                        </button>
                      ) : null}
                      <button type="button" onClick={onBackHome}>
                        <Icon name="home" />
                        {t("room:leaveStage")}
                      </button>
                    </div>
                    {!playbackController.mediaUrl ? (
                      <p className="roomSettingsNotice">
                        {playbackController.mediaStatus || playbackBundle.unavailableReason || t("room:noLocalAudio")}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        {playbackController.mediaUrl && !showLocalVideo ? (
          <audio
            key={playbackController.mediaUrl}
            ref={playbackController.mediaRef as RefObject<HTMLAudioElement>}
            src={playbackController.mediaUrl}
            crossOrigin={mediaReadable ? "anonymous" : undefined}
            preload="auto"
            className="roomHiddenMedia"
            onLoadedMetadata={playbackController.onLoadedMetadata}
            onDurationChange={playbackController.onDurationChange}
            onCanPlay={playbackController.onCanPlay}
            onPlay={playbackController.onPlay}
            onPause={playbackController.onPause}
            onEnded={playbackController.onEnded}
            onSeeking={playbackController.onSeeking}
            onSeeked={playbackController.onSeeked}
            onTimeUpdate={playbackController.onTimeUpdate}
          />
        ) : null}
      </footer>

      <AnimatePresence>
        {lyricsEditorOpen ? (
          <motion.div
            className="roomEditorBackdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: motionDuration.fast, ease: motionEase }}
            role="dialog"
            aria-modal="true"
            aria-label={t("room:lyricsEditor.title")}
          >
            <motion.section
              className="roomEditor"
              initial={{ opacity: 0, transform: "scale(0.97)" }}
              animate={{ opacity: 1, transform: "scale(1)" }}
              exit={{ opacity: 0, transform: "scale(0.98)" }}
              transition={{ duration: motionDuration.panel, ease: motionEase }}
            >
              <header className="roomEditorHeader">
                <div>
                  <strong>{t("room:lyricsEditor.title")}</strong>
                  <span>{selectedSubtitleName}</span>
                </div>
                <div className="roomEditorNudge">
                  <button type="button" onClick={() => applyLyricOffset(-0.1)} disabled={!selectedSubtitlePath}>
                    −
                  </button>
                  <span>{lyricsOffsetSec >= 0 ? "+" : ""}{lyricsOffsetSec.toFixed(2)}s</span>
                  <button type="button" onClick={() => applyLyricOffset(0.1)} disabled={!selectedSubtitlePath}>
                    +
                  </button>
                </div>
              </header>

              <div className="roomEditorHint">
                <span>{formatClock(progressValue)}</span>
                <p>{t("room:lyricsEditor.hint")}</p>
                <span>{progressMax > 0 ? formatClock(progressMax) : "--:--"}</span>
              </div>

              <div className="roomEditorBody">
                <div className="roomEditorCues">
                  {cues.length > 0 ? cues.map((cue, index) => (
                    <button
                      key={`${cue.start}-${index}`}
                      type="button"
                      onClick={() => syncCueToPlayback(cue)}
                      data-active={index === activeCueIndex}
                    >
                      <span>{formatClock(cue.start)}</span>
                      <strong>{cue.text}</strong>
                    </button>
                  )) : <p>{t("room:lyricsEditor.empty")}</p>}
                </div>
                <textarea
                  value={scriptText}
                  onChange={(event) => onScriptChange(event.target.value)}
                  spellCheck={false}
                  disabled={!selectedSubtitlePath}
                  placeholder={t("room:lyricsEditor.empty")}
                />
              </div>

              <footer className="roomEditorFooter">
                <span>{scriptStatus}</span>
                <div>
                  <button type="button" onClick={() => setLyricsEditorOpen(false)}>
                    {t("common:actions.cancel")}
                  </button>
                  <button
                    type="button"
                    className="roomEditorSave"
                    disabled={!selectedSubtitlePath}
                    onClick={() => {
                      void onSaveLyrics();
                      setLyricsEditorOpen(false);
                    }}
                  >
                    {t("common:actions.save")}
                  </button>
                </div>
              </footer>
            </motion.section>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.main>
  );
}

interface RoomMixerPanelProps {
  mediaVolume: number;
  mediaMuted: boolean;
  mediaDisabled: boolean;
  onMediaVolumeChange: (volume: number) => void;
  onToggleMediaMute: () => void;
  keyShift: number;
  keyDisabled: boolean;
  onKeyChange: (step: number) => void;
  micGain: number;
  micEnabled: boolean;
  onMicGainChange: (gain: number) => void;
  onToggleMic: () => void;
  /** Reverb on the microphone monitor, 0–1. */
  reverb: number;
  onReverbChange: (amount: number) => void;
  onToggleReverb: () => void;
}

function RoomMixerPanel({
  mediaVolume,
  mediaMuted,
  mediaDisabled,
  onMediaVolumeChange,
  onToggleMediaMute,
  keyShift,
  keyDisabled,
  onKeyChange,
  micGain,
  micEnabled,
  onMicGainChange,
  onToggleMic,
  reverb,
  onReverbChange,
  onToggleReverb
}: RoomMixerPanelProps) {
  const { t } = useTranslation();
  const mediaSilent = mediaMuted || mediaVolume <= 0;
  // The voice at 0 with reverb on is "reverb only", for a voice heard straight from the sound card.
  const micSilent = !micEnabled || (micGain <= 0 && reverb <= 0);
  const reverbSilent = !micEnabled || reverb <= 0;

  return (
    <div className="roomMixer" aria-label={t("room:volumes.title")}>
      <div className="roomMixerRow">
        <button
          type="button"
          disabled={mediaDisabled}
          onClick={onToggleMediaMute}
          aria-label={mediaSilent ? t("room:volumes.unmuteBacking") : t("room:volumes.muteBacking")}
          aria-pressed={mediaSilent}
        >
          <Icon name={mediaSilent ? "volumeMute" : "volume"} />
        </button>
        <span>{t("room:volumes.backing")}</span>
        <Slider
          min={0}
          max={1}
          step={0.02}
          value={mediaSilent ? 0 : mediaVolume}
          disabled={mediaDisabled}
          onChange={onMediaVolumeChange}
          aria-label={t("room:volumes.backing")}
          valueText={String(Math.round((mediaSilent ? 0 : mediaVolume) * 100))}
        />
        <output>{Math.round((mediaSilent ? 0 : mediaVolume) * 100)}</output>
      </div>
      <div className="roomMixerRow roomMixerRow--key">
        <button
          type="button"
          disabled={keyDisabled || keyShift === 0}
          onClick={() => onKeyChange(0)}
          aria-label={t("room:key.reset")}
          title={t("room:key.reset")}
        >
          ♮
        </button>
        <span title={t("room:key.hint")}>{t("room:key.label")}</span>
        <div className="roomKeyStepper">
          <button
            type="button"
            disabled={keyDisabled || keyShift <= -KEY_RANGE}
            onClick={() => onKeyChange(-1)}
            aria-label={t("room:key.down")}
            title={t("room:key.down")}
          >
            −
          </button>
          <strong>{keyShift === 0 ? t("room:key.original") : `${keyShift > 0 ? "+" : "−"}${Math.abs(keyShift)}`}</strong>
          <button
            type="button"
            disabled={keyDisabled || keyShift >= KEY_RANGE}
            onClick={() => onKeyChange(1)}
            aria-label={t("room:key.up")}
            title={t("room:key.up")}
          >
            +
          </button>
        </div>
        <output />
      </div>
      <div className="roomMixerRow">
        <button
          type="button"
          onClick={onToggleMic}
          aria-label={micSilent ? t("room:volumes.enableVocal") : t("room:volumes.muteVocal")}
          aria-pressed={!micSilent}
        >
          <Icon name="mic" />
        </button>
        <span>{t("room:volumes.vocal")}</span>
        <Slider
          min={0}
          max={1.5}
          step={0.05}
          value={micGain}
          onChange={onMicGainChange}
          aria-label={t("room:volumes.vocal")}
          valueText={String(Math.round(micGain * 100))}
        />
        <output>{Math.round(micGain * 100)}</output>
      </div>
      <div className="roomMixerRow">
        <button
          type="button"
          onClick={onToggleReverb}
          aria-label={reverbSilent ? t("room:volumes.reverbOn") : t("room:volumes.reverbOff")}
          aria-pressed={!reverbSilent}
        >
          <Icon name="spark" />
        </button>
        <span title={t("room:volumes.reverbHint")}>{t("room:volumes.reverb")}</span>
        <Slider
          min={0}
          max={1}
          step={0.02}
          value={reverb}
          onChange={onReverbChange}
          aria-label={t("room:volumes.reverb")}
          valueText={String(Math.round(reverb * 100))}
          title={t("room:volumes.reverbHint")}
        />
        <output>{Math.round(reverb * 100)}</output>
      </div>
    </div>
  );
}

function secondsFromTimestamp(hours: number, minutes: number, seconds: number, fraction: string): number {
  const fractionValue = fraction ? Number(`0.${fraction.padEnd(3, "0").slice(0, 3)}`) : 0;
  return hours * 3600 + minutes * 60 + seconds + fractionValue;
}

function formatTimestamp(totalSeconds: number, separator: "," | ".", fractionLength: number, hourWidth: number): string {
  const safeSeconds = Math.max(0, totalSeconds);
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = Math.floor(safeSeconds % 60);
  const fractionBase = 10 ** fractionLength;
  const fraction = Math.round((safeSeconds - Math.floor(safeSeconds)) * fractionBase);
  return `${String(hours).padStart(hourWidth, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${separator}${String(fraction).padStart(fractionLength, "0").slice(0, fractionLength)}`;
}

function formatLrcTimestamp(totalSeconds: number, minuteWidth: number, fractionLength: number): string {
  const safeSeconds = Math.max(0, totalSeconds);
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = Math.floor(safeSeconds % 60);
  const fractionBase = 10 ** fractionLength;
  const fraction = Math.round((safeSeconds - Math.floor(safeSeconds)) * fractionBase);
  return `[${String(minutes).padStart(minuteWidth, "0")}:${String(seconds).padStart(2, "0")}.${String(fraction).padStart(fractionLength, "0").slice(0, fractionLength)}]`;
}

function shiftTimedText(text: string, offsetSeconds: number): string {
  let shifted = text.replace(
    /\b(\d{1,2}):(\d{2}):(\d{2})([,.])(\d{1,3})\b/g,
    (match, hourText: string, minuteText: string, secondText: string, separator: "," | ".", fractionText: string) => {
      const nextSeconds =
        secondsFromTimestamp(Number(hourText), Number(minuteText), Number(secondText), fractionText) + offsetSeconds;
      return formatTimestamp(nextSeconds, separator, fractionText.length, hourText.length);
    }
  );

  shifted = shifted.replace(
    /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g,
    (match, minuteText: string, secondText: string, fractionText = "00") => {
      const nextSeconds = Number(minuteText) * 60 + Number(secondText) + Number(`0.${fractionText}`) + offsetSeconds;
      return formatLrcTimestamp(nextSeconds, minuteText.length, fractionText.length || 2);
    }
  );

  // The time of each word inside an LRC line (<mm:ss.xx>, enhanced LRC) moves with its line.
  shifted = shifted.replace(
    /<(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?>/g,
    (match, minuteText: string, secondText: string, fractionText = "00") => {
      const nextSeconds = Number(minuteText) * 60 + Number(secondText) + Number(`0.${fractionText}`) + offsetSeconds;
      return `<${formatLrcTimestamp(nextSeconds, minuteText.length, fractionText.length || 2).slice(1, -1)}>`;
    }
  );

  return shifted;
}
