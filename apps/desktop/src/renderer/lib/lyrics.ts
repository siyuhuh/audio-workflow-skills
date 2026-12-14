import { lineEnds, type VoicePauses } from "../../shared/voicePauses";

export interface TimedWord {
  id: string;
  text: string;
  start: number;
  end: number;
  confidence?: number;
  compact?: boolean;
}

export interface Cue {
  start: number;
  end: number;
  text: string;
  words?: TimedWord[];
  /** The words carry the times they were heard at (from the lyric file), not an even spread. */
  measured?: boolean;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  if (value > 1) {
    return 1;
  }
  return value;
}

export function tokenizeLyricText(text: string): string[] {
  return [
    ...text.matchAll(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)?|[^\s]/gu
    )
  ].map((match) => match[0]);
}

function estimatedTokenWeight(token: string): number {
  if (/^[^\p{L}\p{N}]+$/u.test(token)) {
    return 0.35;
  }
  if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u.test(token)) {
    return 1;
  }
  return Math.max(0.8, Math.min(3.6, token.length / 3));
}

export function shouldUseCompactWordSpacing(token: string, cueText: string): boolean {
  return (
    !/\s/.test(cueText) ||
    /^[^\p{L}\p{N}]+$/u.test(token) ||
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u.test(token)
  );
}

export function withTimedWords(cue: Cue, cueKey: string): Cue {
  const words = cue.words?.length ? cue.words : inferTimedWords(cue, cueKey);
  return { ...cue, words };
}

export function inferTimedWords(cue: Cue, cueKey: string): TimedWord[] {
  const tokens = tokenizeLyricText(cue.text);
  const lyricTokens = tokens.length > 0 ? tokens : [cue.text.trim()].filter(Boolean);
  if (lyricTokens.length === 0) {
    return [];
  }

  const duration = Math.max(0.05, cue.end - cue.start);
  const weights = lyricTokens.map(estimatedTokenWeight);
  const totalWeight = weights.reduce((total, weight) => total + weight, 0) || lyricTokens.length;
  let cursor = cue.start;

  return lyricTokens.map((token, index) => {
    const start = index === 0 ? cue.start : cursor;
    const end =
      index === lyricTokens.length - 1
        ? cue.end
        : Math.min(cue.end, start + duration * (weights[index] / totalWeight));
    cursor = end;
    return {
      id: `${cueKey}-${index}`,
      text: token,
      start,
      end: Math.max(end, start + 0.01),
      compact: shouldUseCompactWordSpacing(token, cue.text)
    };
  });
}

// Times in an LRC line: [mm:ss.xx] begins the line, <mm:ss.xx> begins a word inside it (the
// enhanced LRC the pipeline writes since 2026-12-11; a tag with nothing after it ends a word).
const LRC_LINE_TAG = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
const LRC_WORD_TAG = /<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>/;

function lrcSeconds(minutes: string, seconds: string): number {
  return Number(minutes) * 60 + Number(seconds.replace(":", "."));
}

/** An LRC line without its time tags, and its words with their times when it has word tags. */
export function parseLrcBody(body: string): { text: string; words: Array<{ text: string; start: number; end: number | null }> } {
  const parts = body.split(new RegExp(LRC_WORD_TAG.source));
  let text = parts[0] ?? "";
  const words: Array<{ text: string; start: number; end: number | null }> = [];
  for (let index = 1; index + 2 < parts.length; index += 3) {
    const piece = parts[index + 2] ?? "";
    text += piece;
    if (!piece.trim()) {
      continue;
    }
    const end = index + 4 < parts.length ? lrcSeconds(parts[index + 3], parts[index + 4]) : null;
    words.push({ text: piece.trim(), start: lrcSeconds(parts[index], parts[index + 1]), end });
  }
  return { text: text.trim(), words };
}

/** Cues of an .lrc text; a line ends where the next begins. */
export function parseLrcCues(text: string): Cue[] {
  const cues: Cue[] = [];
  for (const line of text.split(/\r?\n/)) {
    const matches = [...line.matchAll(LRC_LINE_TAG)];
    const { text: lyric, words } = parseLrcBody(line.replace(LRC_LINE_TAG, ""));
    for (const match of matches) {
      const start = lrcSeconds(match[1], match[2]);
      cues.push({ start, end: start + 2.5, text: lyric, ...(words.length ? { words: words as TimedWord[] } : {}) });
    }
  }
  return cues
    .filter((cue) => Number.isFinite(cue.start) && cue.text.length > 0)
    .sort((a, b) => a.start - b.start)
    .map((cue, index, list) => {
      const end = list[index + 1] ? Math.max(cue.start + 0.25, list[index + 1].start) : cue.end;
      if (!cue.words) {
        return withTimedWords({ ...cue, end }, `lrc-${index}`);
      }
      const words = (cue.words as Array<{ text: string; start: number; end: number | null }>).map((word, place) => ({
        id: `lrc-${index}-${place}`,
        text: word.text,
        start: word.start,
        end: Math.max(word.end ?? end, word.start + 0.01),
        compact: shouldUseCompactWordSpacing(word.text, cue.text)
      }));
      return { ...cue, end, words, measured: true };
    });
}

/**
 * LRC lines with the ends `lineEnds` gives (where the singing stops, from the song's pauses; at most
 * 12 s without them), instead of "until the next line begins". A line whose words were spread over
 * its time is spread again over the shorter one; measured words keep their times, ending no later
 * than the line.
 */
export function withLineEnds(cues: Cue[], voice: VoicePauses | null): Cue[] {
  const ends = lineEnds(
    cues.map((cue) => cue.start),
    voice
  );
  return cues.map((cue, index) => {
    const end = ends[index];
    if (Math.abs(end - cue.end) < 0.01) {
      return cue;
    }
    if (!cue.measured) {
      return withTimedWords({ ...cue, end, words: undefined }, `lrc-${index}`);
    }
    return {
      ...cue,
      end,
      words: cue.words?.map((word) => ({ ...word, end: Math.max(word.start + 0.01, Math.min(word.end, Math.max(end, word.start + 0.01))) }))
    };
  });
}

/**
 * The share of a line's text already sung, for a sweep across the whole line: from the measured
 * words, each found in the text in order, with the word being sung filled in proportion to its
 * time; an even sweep over the line when its words were not measured or cannot be found.
 */
export function sungShare(cue: Cue, time: number): number {
  const even = clamp01((time - cue.start) / Math.max(0.01, cue.end - cue.start));
  if (!cue.measured || !cue.words?.length || !cue.text) {
    return even;
  }
  let cursor = 0;
  let sung = 0;
  for (const word of cue.words) {
    const at = cue.text.indexOf(word.text, cursor);
    if (at < 0) {
      return even;
    }
    cursor = at + word.text.length;
    if (time >= word.end) {
      sung = cursor;
    } else if (time > word.start) {
      sung = at + word.text.length * wordProgressForTime(word, time);
      break;
    } else {
      break;
    }
  }
  return clamp01(sung / cue.text.length);
}

export function wordProgressForTime(word: TimedWord, time: number): number {
  if (word.end <= word.start) {
    return time >= word.start ? 1 : 0;
  }
  return clamp01((time - word.start) / (word.end - word.start));
}

export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "00:00";
  }
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  const remainder = wholeSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}
