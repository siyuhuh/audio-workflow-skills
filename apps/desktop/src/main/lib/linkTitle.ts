// The name a pasted link shows on the request list. Until the video's own title is known the list
// shows what the address itself says (a Bilibili BV id, a YouTube id, a b23.tv code), never the
// site's host name; then one light request asks the platform for the title: Bilibili's view API
// (the one covers use), YouTube's oEmbed, and for a b23.tv short link first its redirect. Anything
// else, or a platform that does not answer, can be handed to yt-dlp by the caller (`viaYtDlp`).
// No Electron here, so the test can load it.

export type LinkVideo =
  | { site: "bilibili"; bvid: string }
  | { site: "bilibili"; aid: string }
  | { site: "youtube"; id: string }
  | { site: "b23"; code: string };

const HEADERS = {
  Accept: "application/json, text/plain, */*",
  Referer: "https://www.bilibili.com/",
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
};
const TIMEOUT_MS = 6000;
const MAX_TITLE = 200;

function parsedUrl(input: string): URL | null {
  try {
    const url = new URL(input.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** The video a link names, read from the address alone. */
export function linkVideo(input: string): LinkVideo | null {
  const url = parsedUrl(input);
  if (!url) {
    return null;
  }
  const host = url.hostname.replace(/^(www|m)\./, "").toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);
  if (host === "youtu.be") {
    const id = parts[0] ?? "";
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? { site: "youtube", id } : null;
  }
  if (host === "youtube.com" || host.endsWith(".youtube.com")) {
    const id = url.searchParams.get("v") ?? url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/)?.[1] ?? "";
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? { site: "youtube", id } : null;
  }
  if (host === "b23.tv" || host === "bili2233.cn") {
    const code = parts[0] ?? "";
    const bvid = code.match(/^BV[0-9A-Za-z]{10}$/)?.[0];
    if (bvid) {
      return { site: "bilibili", bvid };
    }
    return /^[0-9A-Za-z]{4,16}$/.test(code) ? { site: "b23", code } : null;
  }
  if (host === "bilibili.com" || host.endsWith(".bilibili.com")) {
    const bvid = url.pathname.match(/BV[0-9A-Za-z]{10}/)?.[0] ?? url.searchParams.get("bvid")?.match(/^BV[0-9A-Za-z]{10}$/)?.[0];
    if (bvid) {
      return { site: "bilibili", bvid };
    }
    const aid = url.pathname.match(/\/video\/av(\d+)/i)?.[1];
    return aid ? { site: "bilibili", aid } : null;
  }
  return null;
}

/**
 * What the list shows before the title is known: the BV id, "YouTube <id>", "b23.tv/<code>", an
 * other site's host and path, or a file's name. Never the host alone.
 */
export function placeholderTitle(input: string): string {
  const trimmed = input.trim();
  const video = linkVideo(trimmed);
  if (video) {
    switch (video.site) {
      case "bilibili":
        return "bvid" in video ? video.bvid : `av${video.aid}`;
      case "youtube":
        return `YouTube ${video.id}`;
      case "b23":
        return `b23.tv/${video.code}`;
    }
  }
  const url = parsedUrl(trimmed);
  if (url) {
    const where = `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/$/, "")}`;
    return where.length > 60 ? `${where.slice(0, 59)}…` : where;
  }
  const name = trimmed.split(/[\\/]/).filter(Boolean).pop();
  return name || trimmed;
}

/**
 * A title that says nothing more than the link: empty, the link itself (Studio's phone page sends
 * the pasted link as its title), the placeholder, or the bare host name older Studios wrote.
 */
export function titleIsPlaceholder(title: string, input: string): boolean {
  const shown = title.trim();
  if (!shown || shown === input.trim() || shown === placeholderTitle(input)) {
    return true;
  }
  const url = parsedUrl(input);
  return url !== null && (shown === url.hostname || shown === url.hostname.replace(/^www\./, ""));
}

export interface TitleLookup {
  fetch?: typeof fetch;
  /** Asked when the platform's own answer gives no title: yt-dlp's metadata, for any site. */
  viaYtDlp?: (url: string) => Promise<string | null>;
  timeoutMs?: number;
}

function tidy(title: unknown): string | null {
  if (typeof title !== "string") {
    return null;
  }
  const one = title.replace(/\s+/g, " ").trim();
  return one ? one.slice(0, MAX_TITLE) : null;
}

async function jsonFrom(get: typeof fetch, url: string, timeoutMs: number): Promise<unknown> {
  const response = await get(url, { headers: HEADERS, signal: AbortSignal.timeout(timeoutMs) });
  return response.ok ? response.json() : null;
}

async function bilibiliTitle(get: typeof fetch, video: { bvid: string } | { aid: string }, timeoutMs: number): Promise<string | null> {
  const query = "bvid" in video ? `bvid=${video.bvid}` : `aid=${video.aid}`;
  const body = (await jsonFrom(get, `https://api.bilibili.com/x/web-interface/view?${query}`, timeoutMs)) as
    | { code?: unknown; data?: { title?: unknown } }
    | null;
  return body && body.code === 0 ? tidy(body.data?.title) : null;
}

async function youtubeTitle(get: typeof fetch, id: string, timeoutMs: number): Promise<string | null> {
  const page = encodeURIComponent(`https://www.youtube.com/watch?v=${id}`);
  const body = (await jsonFrom(get, `https://www.youtube.com/oembed?format=json&url=${page}`, timeoutMs)) as { title?: unknown } | null;
  return body ? tidy(body.title) : null;
}

/** Where a b23.tv short link leads, without loading that page. */
async function b23Target(get: typeof fetch, code: string, timeoutMs: number): Promise<string | null> {
  const response = await get(`https://b23.tv/${code}`, { headers: HEADERS, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  const location = response.headers.get("location");
  return response.status >= 300 && response.status < 400 && location ? new URL(location, "https://b23.tv/").href : null;
}

/** The video's own title, or null when nobody could say. Never throws. */
export async function fetchLinkTitle(input: string, lookup: TitleLookup = {}): Promise<string | null> {
  const get = lookup.fetch ?? fetch;
  const timeoutMs = lookup.timeoutMs ?? TIMEOUT_MS;
  const url = parsedUrl(input);
  if (!url) {
    return null;
  }
  let address = url.href;
  let found: string | null = null;
  try {
    let video = linkVideo(address);
    if (video?.site === "b23") {
      const target = await b23Target(get, video.code, timeoutMs);
      if (target) {
        address = target;
        video = linkVideo(target);
      }
    }
    if (video?.site === "bilibili") {
      found = await bilibiliTitle(get, video, timeoutMs);
    } else if (video?.site === "youtube") {
      found = await youtubeTitle(get, video.id, timeoutMs);
    }
  } catch {
    found = null;
  }
  if (found || !lookup.viaYtDlp) {
    return found;
  }
  try {
    return tidy(await lookup.viaYtDlp(address));
  } catch {
    return null;
  }
}
