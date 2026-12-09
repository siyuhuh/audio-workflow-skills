// The search ranking lives in shared code: Studio's main process ranks for the phone page with it too.
export {
  SHORT_CLIP_MAX_SEC,
  durationSecondsOf,
  mergeMediaSearchResults,
  parseDurationLabel,
  rankMediaSearchResults
} from "../../shared/mediaSearch";


export type CaptureInputKind = "url" | "local" | "search";

export function isHttpInput(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** Prepend https:// for bare YouTube / Bilibili watch hosts. */
export function normalizeCaptureInput(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (/^(www\.)?(youtube\.com|youtu\.be|m\.youtube\.com|music\.youtube\.com)([/?#]|$)/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  if (/^(www\.)?(bilibili\.com|b23\.tv|m\.bilibili\.com)([/?#]|$)/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export function looksLikeLocalMediaPath(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.startsWith("file://")) {
    return true;
  }
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return true;
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("~/")) {
    return true;
  }
  return /\.(mp3|wav|m4a|flac|aac|ogg|opus|aiff|mp4|mkv|webm|mov|m4v|avi)$/i.test(trimmed);
}

/**
 * Plain text or an invalid-looking URL become a media search query.
 * Valid http(s) links and local paths stay in capture/process mode.
 */
export function classifyCaptureInput(value: string): CaptureInputKind {
  const trimmed = value.trim();
  if (!trimmed) {
    return "search";
  }
  const normalized = normalizeCaptureInput(trimmed);
  if (isHttpInput(normalized)) {
    return "url";
  }
  if (looksLikeLocalMediaPath(trimmed)) {
    return "local";
  }
  return "search";
}
