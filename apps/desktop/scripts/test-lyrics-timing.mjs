import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Word timing in the Room's lyrics (src/renderer/lib/lyrics.ts): enhanced LRC, where each word
// follows the time it begins, and the share of a line sung for the sweep across a Chinese line.
// Usage: node scripts/test-lyrics-timing.mjs [an enhanced .lrc file to read and summarise]
const moduleUrl = (path, replace = (text) => text) => {
  const source = ts.transpileModule(replace(readFileSync(new URL(path, import.meta.url), "utf8")), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
};
const voicePausesUrl = moduleUrl("../src/shared/voicePauses.ts");
const lyrics = await import(moduleUrl("../src/renderer/lib/lyrics.ts", (text) => text.replace('"../../shared/voicePauses"', JSON.stringify(voicePausesUrl))));

// A line with word tags and a pause, then a plain line.
const cues = lyrics.parseLrcCues("[00:01.00]<00:01.10>泣 <00:01.50><00:02.00>不<00:02.40>让<00:03.00>\n[00:05.00] 下一句\n");
assert.equal(cues.length, 2);
assert.equal(cues[0].text, "泣 不让");
assert.equal(cues[0].end, 5);
assert.equal(cues[0].measured, true);
assert.deepEqual(cues[0].words.map((word) => [word.text, word.start, word.end]), [
  ["泣", 1.1, 1.5],
  ["不", 2, 2.4],
  ["让", 2.4, 3]
]);
assert.equal(cues[1].text, "下一句");
assert.equal(cues[1].measured, undefined);
assert.equal(cues[1].words.length, 3); // spread evenly for display, as before

// A last word without an end tag ends with the line.
const open = lyrics.parseLrcCues("[00:01.00]<00:01.10>Merry <00:01.60>Christmas\n[00:04.00]x\n");
assert.deepEqual(open[0].words.map((word) => [word.text, word.start, word.end]), [["Merry", 1.1, 1.6], ["Christmas", 1.6, 4]]);

// Plain LRC is read as before.
const plain = lyrics.parseLrcCues("[00:01.00]一句\n[00:03.50]两句\n");
assert.deepEqual(plain.map((cue) => [cue.start, cue.end, cue.text, Boolean(cue.measured)]), [[1, 3.5, "一句", false], [3.5, 6, "两句", false]]);

// The sweep follows the words: nothing before the first, the whole of 泣 at its end, held through
// the pause, half of 不 halfway through it, everything after the last.
const line = lyrics.parseLrcCues("[00:01.00]<00:01.00>你<00:02.00>是<00:03.00>我<00:04.00>\n[00:10.00]x\n")[0];
assert.equal(lyrics.sungShare(line, 0.5), 0);
assert.equal(lyrics.sungShare(line, 1.5), 1 / 6);
assert.equal(lyrics.sungShare(line, 2), 1 / 3);
assert.equal(lyrics.sungShare(line, 5), 1);
const paused = cues[0];
assert.equal(lyrics.sungShare(paused, 1.7), 1 / 4); // "泣" of "泣 不让" sung, the pause holds it
assert.ok(Math.abs(lyrics.sungShare(paused, 2.2) - (2 + 0.5) / 4) < 1e-9);
// Without measured words the sweep is even over the line, as before.
assert.equal(lyrics.sungShare(plain[0], 2.25), 0.5);

// Line ends from the song's pauses (withLineEnds): a line before an interlude ends where the singing
// stops; an even line is spread over its new time; measured words keep their times within the line.
const beforeBreak = lyrics.withLineEnds(lyrics.parseLrcCues("[00:10.00]第一句\n[00:15.00]间奏前\n[00:41.00]间奏后\n"), {
  duration: 60,
  pauses: [[20, 40]]
});
assert.deepEqual(beforeBreak.map((cue) => cue.end), [15, 20.3, 53]);
assert.equal(beforeBreak[1].words.at(-1).end, 20.3);
assert.ok(lyrics.sungShare(beforeBreak[1], 21) === 1, "fully sung once the singing stops");
const measuredBreak = lyrics.withLineEnds(
  lyrics.parseLrcCues("[00:10.00]<00:10.00>你<00:12.00>是<00:19.00>\n[00:41.00]x\n"),
  { duration: 60, pauses: [[18, 40]] }
);
assert.equal(measuredBreak[0].end, 18.3);
assert.deepEqual(measuredBreak[0].words.map((word) => [word.start, word.end]), [[10, 12], [12, 18.3]]);
// Without the two tracks a line lasts at most 12 s.
assert.deepEqual(lyrics.withLineEnds(lyrics.parseLrcCues("[00:01.00]a\n[00:40.00]b\n"), null).map((cue) => cue.end), [13, 46]);

const file = process.argv[2];
if (file) {
  const read = lyrics.parseLrcCues(readFileSync(file, "utf8"));
  const timed = read.filter((cue) => cue.measured);
  console.log(`${file}: ${read.length} lines, ${timed.length} timed word by word`);
  for (const cue of timed.slice(0, 2)) {
    console.log(`  ${cue.text}: ${cue.words.map((word) => `${word.text} ${word.start.toFixed(2)}`).join("  ")}`);
  }
}
console.log("lyrics timing: ok");
