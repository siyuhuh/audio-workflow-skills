import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// The name a pasted link shows on 已点: its id at first (never the site's host), then the video's
// title from the platform. `--live` asks Bilibili, b23.tv and YouTube for real.
const source = ts.transpileModule(readFileSync(new URL("../src/main/lib/linkTitle.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
const { fetchLinkTitle, linkVideo, placeholderTitle, titleIsPlaceholder } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

// What the address says.
const cases = [
  ["https://www.bilibili.com/video/BV1QfsN6eEBW/?trackid=web_peg", "BV1QfsN6eEBW"],
  ["https://m.bilibili.com/video/BV13E4m1d7g2?p=2", "BV13E4m1d7g2"],
  ["https://www.bilibili.com/video/av170001", "av170001"],
  ["https://b23.tv/BV13E4m1d7g2", "BV13E4m1d7g2"],
  ["https://b23.tv/aBc1234", "b23.tv/aBc1234"],
  ["https://www.youtube.com/watch?v=jNQXAC9IVRw&list=x", "YouTube jNQXAC9IVRw"],
  ["https://youtu.be/jNQXAC9IVRw?si=abc", "YouTube jNQXAC9IVRw"],
  ["https://music.youtube.com/watch?v=jNQXAC9IVRw", "YouTube jNQXAC9IVRw"],
  ["https://www.youtube.com/shorts/jNQXAC9IVRw", "YouTube jNQXAC9IVRw"],
  ["https://www.bilibili.com/", "bilibili.com"],
  ["https://example.com/a/song.mp4", "example.com/a/song.mp4"],
  ["/Users/someone/Music/哭砂.flac", "哭砂.flac"]
];
for (const [input, shown] of cases) {
  assert.equal(placeholderTitle(input), shown, input);
  assert.notEqual(placeholderTitle(input), "www.bilibili.com", input);
}
assert.equal(linkVideo("https://b23.tv/x"), null, "a code too short is not a short link");
assert.equal(linkVideo("notaurl"), null);

// A title that says no more than the link is replaced; a real one is kept.
const link = "https://www.bilibili.com/video/BV1QfsN6eEBW/?trackid=web_peg";
for (const title of ["", "  ", link, "BV1QfsN6eEBW", "www.bilibili.com", "bilibili.com"]) {
  assert.equal(titleIsPlaceholder(title, link), true, JSON.stringify(title));
}
assert.equal(titleIsPlaceholder("林忆莲《至少还有你》", link), false);

// Lookups, with made-up answers.
const asked = [];
const answer = (status, body, headers = {}) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const stub = (routes) => async (url, init = {}) => {
  asked.push(String(url));
  for (const [match, reply] of routes) {
    if (String(url).includes(match)) {
      return typeof reply === "function" ? reply(url, init) : reply;
    }
  }
  return answer(404, {});
};

asked.length = 0;
assert.equal(
  await fetchLinkTitle(link, { fetch: stub([["view?bvid=BV1QfsN6eEBW", answer(200, { code: 0, data: { title: "  至少还有你\n Hi-res " } })]]) }),
  "至少还有你 Hi-res"
);
assert.deepEqual(asked, ["https://api.bilibili.com/x/web-interface/view?bvid=BV1QfsN6eEBW"]);

// av numbers ask by aid.
assert.equal(
  await fetchLinkTitle("https://www.bilibili.com/video/av170001", { fetch: stub([["view?aid=170001", answer(200, { code: 0, data: { title: "合辑" } })]]) }),
  "合辑"
);

// A b23.tv short link: its redirect first, never the page it leads to.
asked.length = 0;
let manual = null;
assert.equal(
  await fetchLinkTitle("https://b23.tv/aBc1234", {
    fetch: stub([
      ["b23.tv/aBc1234", (_url, init) => {
        manual = init.redirect;
        return new Response(null, { status: 302, headers: { location: "https://www.bilibili.com/video/BV13E4m1d7g2?share_source=copy" } });
      }],
      ["view?bvid=BV13E4m1d7g2", answer(200, { code: 0, data: { title: "至少还有你" } })]
    ])
  }),
  "至少还有你"
);
assert.equal(manual, "manual");
assert.equal(asked.length, 2);

// YouTube through oEmbed.
asked.length = 0;
assert.equal(
  await fetchLinkTitle("https://youtu.be/jNQXAC9IVRw", { fetch: stub([["oembed", answer(200, { title: "Me at the zoo" })]]) }),
  "Me at the zoo"
);
assert.match(asked[0], /^https:\/\/www\.youtube\.com\/oembed\?format=json&url=https%3A%2F%2Fwww\.youtube\.com%2Fwatch%3Fv%3DjNQXAC9IVRw$/);

// The platform says no (a deleted video: Bilibili's code -404, oEmbed 401): yt-dlp is asked, with
// the address the short link led to; without it, nothing.
let ytdlpAsked = null;
assert.equal(
  await fetchLinkTitle("https://b23.tv/aBc1234", {
    fetch: stub([
      ["b23.tv/aBc1234", new Response(null, { status: 302, headers: { location: "https://www.bilibili.com/video/BV13E4m1d7g2" } })],
      ["view?bvid", answer(200, { code: -404, message: "啥都木有" })]
    ]),
    viaYtDlp: async (url) => {
      ytdlpAsked = url;
      return "from yt-dlp";
    }
  }),
  "from yt-dlp"
);
assert.equal(ytdlpAsked, "https://www.bilibili.com/video/BV13E4m1d7g2");
assert.equal(await fetchLinkTitle("https://youtu.be/jNQXAC9IVRw", { fetch: stub([["oembed", answer(401, null)]]) }), null);
// A network that fails or hangs gives null, never an error.
assert.equal(await fetchLinkTitle(link, { fetch: async () => { throw new TypeError("fetch failed"); } }), null);
// (AbortSignal.timeout's timer does not hold Node open; this one does, as Electron would.)
const hold = setInterval(() => {}, 1000);
assert.equal(
  await fetchLinkTitle(link, {
    timeoutMs: 50,
    fetch: (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)))
  }),
  null
);
clearInterval(hold);
// Other sites go straight to yt-dlp; a file is never looked up.
assert.equal(await fetchLinkTitle("https://example.com/v/1", { fetch: stub([]), viaYtDlp: async () => "Some video" }), "Some video");
assert.equal(await fetchLinkTitle("/Users/someone/Music/哭砂.flac", { viaYtDlp: async () => "no" }), null);

console.log("link titles: ok");

if (process.argv.includes("--live")) {
  for (const input of [
    "https://www.bilibili.com/video/BV13E4m1d7g2/?trackid=web_peg",
    "https://b23.tv/BV13E4m1d7g2",
    "https://www.bilibili.com/video/av170001",
    "https://youtu.be/jNQXAC9IVRw",
    "https://www.youtube.com/watch?v=jNQXAC9IVRw"
  ]) {
    const started = Date.now();
    const title = await fetchLinkTitle(input);
    console.log(`${placeholderTitle(input)} → ${title ?? "(none)"} (${Date.now() - started} ms)`);
    assert.ok(title, input);
  }
}
