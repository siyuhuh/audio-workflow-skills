import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// The first-run setup's rules (src/main/lib/setupChecks.ts), without Electron: `net` is stubbed and
// every reachability answer is given by the test.
function moduleUrl(path, replace = (text) => text) {
  const source = ts.transpileModule(replace(readFileSync(new URL(path, import.meta.url), "utf8")), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
}
const errorReasonUrl = moduleUrl("../src/main/lib/errorReason.ts");
const { HF_MIRROR, REACH_URLS, modelHost, youtubeCheckReason } = await import(
  moduleUrl("../src/main/lib/setupChecks.ts", (text) =>
    text
      .replace('import { net } from "electron";', "const net = { fetch: async () => { throw new Error('no network in the test'); } };")
      .replace('"./errorReason.js"', JSON.stringify(errorReasonUrl))
  )
);

const answering = (...hosts) => async (url) => hosts.some((host) => url.startsWith(host));
const kept = [];
const keep = (endpoint) => kept.push(endpoint);

// Hugging Face answers: nothing changes.
assert.deepEqual(await modelHost(null, keep, answering("https://huggingface.co")), { host: "huggingface", endpoint: null });
assert.deepEqual(kept, []);
// Only the mirror answers: the mirror is kept as the setting, so the download goes there.
assert.deepEqual(await modelHost(null, keep, answering(HF_MIRROR)), { host: "mirror", endpoint: HF_MIRROR });
assert.deepEqual(kept, [HF_MIRROR]);
// Neither: nothing is changed and nothing can be fetched.
assert.deepEqual(await modelHost(null, keep, answering()), { host: "none", endpoint: null });
assert.equal(kept.length, 1);
// An address set by hand is asked, never replaced.
assert.deepEqual(await modelHost("https://models.example/", keep, answering("https://models.example")), {
  host: "custom",
  endpoint: "https://models.example"
});
assert.deepEqual(await modelHost("https://models.example", keep, answering("https://huggingface.co")), {
  host: "none",
  endpoint: "https://models.example"
});
assert.deepEqual(await modelHost(HF_MIRROR, keep, answering(HF_MIRROR)), { host: "mirror", endpoint: HF_MIRROR });
assert.equal(kept.length, 1, "a set address is never overwritten");
assert.ok(REACH_URLS.mirror.startsWith(HF_MIRROR));

// Why a YouTube try failed, by the rules a failed song is read with.
for (const [tail, reason] of [
  ["ERROR: [youtube] jNQXAC9IVRw: Sign in to confirm you’re not a bot. Use --cookies-from-browser", "auth_required"],
  ["WARNING: HTTP Error 429: Too Many Requests\nERROR: [youtube] x: Sign in to confirm you’re not a bot.", "rate_limited"],
  ["ERROR: [youtube] x: Unable to download API page: <urlopen error [Errno 8] nodename nor servname provided, or not known>", "network"],
  ["ERROR: Unable to download webpage: The read operation timed out", "network"],
  ["ERROR: [youtube] x: Video unavailable", "unknown"]
]) {
  assert.equal(youtubeCheckReason(tail), reason, tail);
}

// Every setup text exists in both languages, with the same keys.
const flat = (value, prefix = "") =>
  Object.entries(value).flatMap(([key, item]) => (typeof item === "object" ? flat(item, `${prefix}${key}.`) : [`${prefix}${key}`]));
const zh = JSON.parse(readFileSync(new URL("../src/renderer/i18n/locales/zh/setup.json", import.meta.url)));
const en = JSON.parse(readFileSync(new URL("../src/renderer/i18n/locales/en/setup.json", import.meta.url)));
assert.deepEqual(flat(zh).sort(), flat(en).sort());
for (const locale of ["zh", "en"]) {
  const settings = JSON.parse(readFileSync(new URL(`../src/renderer/i18n/locales/${locale}/settings.json`, import.meta.url)));
  assert.ok(settings.bilibiliAccount.signedInAs.includes("{{name}}") && settings.setupAgain.action);
}

console.log("setup checks: ok");
