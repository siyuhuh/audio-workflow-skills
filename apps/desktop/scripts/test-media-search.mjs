import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// The search rule: songs first, other versions (live, cover, remix, backing only) after, unless asked for.
// The TV song server's copy has the same cases in apps/tv/server/test_room.py.
const load = (file) =>
  ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
const types = `data:text/javascript;base64,${Buffer.from(load("../src/shared/types.ts")).toString("base64")}`;
const source = load("../src/shared/mediaSearch.ts").replace("./types.js", types);
const { mergeMediaSearchResults, rankMediaSearchResults, songVersionOf } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const row = (url, title, durationSec) => ({ videoId: url, url, title, channel: "", durationLabel: "", durationSec });
const rows = [
  row("live", "陈奕迅《圣诞结》DUO演唱会 Live", 280),
  row("cover", "圣诞结（翻唱）", 270),
  row("mv", "陈奕迅 - 圣诞结 MV", 275),
  row("dj", "圣诞结 DJ版", 200),
  row("plain", "Olive 的圣诞结 Discover", 260),
  row("talk", "圣诞结 现场 乐评", 300)
];
const order = (found) => found.map((entry) => entry.url);

assert.deepEqual(order(rankMediaSearchResults(rows, "陈奕迅 圣诞结")), ["mv", "plain", "live", "cover", "dj", "talk"]);
// Someone who types 现场 wants the concert: it keeps its place, the others still go back.
assert.deepEqual(order(rankMediaSearchResults(rows, "圣诞结 现场")), ["live", "mv", "plain", "cover", "dj", "talk"]);
assert.deepEqual(
  rows.map((entry) => songVersionOf(entry.title)),
  ["live", "cover", undefined, "remix", undefined, "live"]
);
// The mark travels with the result; a plain one has none.
const ranked = rankMediaSearchResults(rows, "圣诞结");
assert.equal(ranked.find((entry) => entry.url === "live").version, "live");
assert.equal("version" in ranked.find((entry) => entry.url === "mv"), false);
// Words inside other words do not count.
for (const title of ["Deliver Me", "Stourbridge", "Djembe", "Recovery"]) {
  assert.equal(songVersionOf(title), undefined, title);
}
assert.equal(songVersionOf("晴天 (Live at Budokan)"), "live");
assert.equal(songVersionOf("晴天 covered by someone"), "cover");
assert.equal(songVersionOf("晴天 伴奏"), "instrumental");
// The merge takes the platforms' results turn by turn and passes the search text on.
assert.deepEqual(order(mergeMediaSearchResults([rows.slice(0, 3), rows.slice(3)], "圣诞结")), [
  "plain", "mv", "live", "dj", "cover", "talk"
]);

console.log("media search rule: ok");
