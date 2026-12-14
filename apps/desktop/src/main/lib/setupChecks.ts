import { net } from "electron";
import { spawn } from "node:child_process";
import type { ModelHostCheck, SetupReach, YoutubeCheck } from "../../shared/types.js";
import { classifyError } from "./errorReason.js";

/**
 * The first-run setup's looks at this computer's way out: can it reach YouTube, Bilibili and the
 * model host, and does a YouTube video come through the way a job asks for it.
 *
 * Reachability goes through Chromium's network stack (`net.fetch`), which uses the system's proxy
 * settings as the Python tools on macOS do (urllib reads them too); Node's own fetch would not, and
 * would call YouTube unreachable on a Mac whose way to it is a proxy. Any HTTP answer counts as
 * reachable: the question is the path, not the page.
 */
const REACH_TIMEOUT_MS = 6000;

export const REACH_URLS = {
  youtube: "https://www.youtube.com/generate_204",
  bilibili: "https://api.bilibili.com/x/web-interface/nav",
  huggingface: "https://huggingface.co/api/models/Systran/faster-whisper-small",
  mirror: "https://hf-mirror.com/api/models/Systran/faster-whisper-small"
} as const;

/** The mirror the setup turns to when Hugging Face does not answer; Settings → Advanced offers the same one. */
export const HF_MIRROR = "https://hf-mirror.com";

/**
 * One public video that has stayed up since 2005 and is 19 s long ("Me at the zoo"), so the check
 * says something about this computer and the account, not about a label or a region.
 */
export const YOUTUBE_CHECK_URL = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
const YOUTUBE_CHECK_TIMEOUT_MS = 60_000;

export async function reachable(url: string, timeoutMs = REACH_TIMEOUT_MS): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await net.fetch(url, { method: "HEAD", signal: controller.signal, cache: "no-store" });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function setupReach(): Promise<SetupReach> {
  const [youtube, bilibili] = await Promise.all([reachable(REACH_URLS.youtube), reachable(REACH_URLS.bilibili)]);
  return { youtube, bilibili };
}

/**
 * Where models come from: the address set under Advanced when there is one; otherwise Hugging Face,
 * and when only the mirror answers, the mirror, which is then kept as the setting (`useMirror`), so
 * the download that follows and every later one go there. Nothing is changed when both answer or
 * neither does.
 */
export async function modelHost(
  current: string | null,
  useMirror: (endpoint: string) => void,
  reach: (url: string) => Promise<boolean> = reachable
): Promise<ModelHostCheck> {
  const custom = current?.trim().replace(/\/+$/, "");
  if (custom) {
    const answers = await reach(`${custom}/api/models/Systran/faster-whisper-small`);
    return { host: answers ? (custom === HF_MIRROR ? "mirror" : "custom") : "none", endpoint: custom };
  }
  if (await reach(REACH_URLS.huggingface)) {
    return { host: "huggingface", endpoint: null };
  }
  if (await reach(REACH_URLS.mirror)) {
    useMirror(HF_MIRROR);
    return { host: "mirror", endpoint: HF_MIRROR };
  }
  return { host: "none", endpoint: null };
}

/**
 * Asks YouTube for one video's audio the way a job does (yt-dlp with the bundled Node for YouTube's
 * challenges), with the signed-in account's cookies when there are any, and downloads nothing.
 * `rate_limited` and `auth_required` (YouTube's bot check) are the two answers that matter; they
 * are read from yt-dlp's last words by the same rules as a failed song.
 */
export function youtubeCheck(input: {
  python: { command: string; argsPrefix: string[] };
  runtimeArgs: string[];
  env: NodeJS.ProcessEnv;
  cookies: string | null;
}): Promise<YoutubeCheck> {
  const signedIn = Boolean(input.cookies);
  return new Promise((resolve) => {
    const args = [
      ...input.python.argsPrefix,
      "-m",
      "yt_dlp",
      ...input.runtimeArgs,
      "--no-playlist",
      "--socket-timeout",
      "15",
      "--simulate",
      "--no-progress",
      "-f",
      "ba/b",
      ...(input.cookies ? ["--cookies", input.cookies] : []),
      YOUTUBE_CHECK_URL
    ];
    const child = spawn(input.python.command, args, {
      env: { ...input.env, PYTHONDONTWRITEBYTECODE: "1", PYTHONNOUSERSITE: "1" },
      stdio: ["ignore", "ignore", "pipe"]
    });
    let tail = "";
    let settled = false;
    const settle = (result: YoutubeCheck) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(result);
      }
    };
    const timer = setTimeout(() => {
      child.kill();
      settle({ ok: false, reason: "network", detail: "YouTube did not answer within a minute.", signedIn });
    }, YOUTUBE_CHECK_TIMEOUT_MS);
    child.stderr.on("data", (chunk: Buffer) => {
      tail = (tail + chunk.toString("utf-8")).slice(-6000);
    });
    child.on("error", (error) => settle({ ok: false, reason: "unknown", detail: error.message, signedIn }));
    child.on("close", (code) => {
      if (code === 0) {
        settle({ ok: true, reason: null, detail: null, signedIn });
        return;
      }
      settle({ ok: false, reason: youtubeCheckReason(tail), detail: lastError(tail), signedIn });
    });
  });
}

/** The reason a check failed, in the words of `errorReason.ts`, plus plain network failures. */
export function youtubeCheckReason(tail: string): string {
  const { reason } = classifyError(tail);
  if (reason !== "unknown") {
    return reason;
  }
  if (/timed out|getaddrinfo|name or service not known|nodename nor servname|connection (refused|reset)|network is unreachable|unable to connect/i.test(tail)) {
    return "network";
  }
  return "unknown";
}

function lastError(tail: string): string | null {
  const lines = tail
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const error = [...lines].reverse().find((line) => line.startsWith("ERROR:")) ?? lines.pop() ?? "";
  return error ? error.slice(0, 300) : null;
}
