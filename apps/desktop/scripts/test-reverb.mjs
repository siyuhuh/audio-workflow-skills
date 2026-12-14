import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// The Room's reverb impulse (src/shared/reverb.ts).
const source = ts.transpileModule(readFileSync(new URL("../src/shared/reverb.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
const { KTV_ROOM, reverbImpulse } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

const rate = 48000;
const [left, right] = reverbImpulse(rate);
const gap = Math.round(KTV_ROOM.preDelay * rate);
assert.equal(left.length, gap + Math.round(KTV_ROOM.seconds * rate));
assert.equal(right.length, left.length);
assert.ok(left.every(Number.isFinite) && right.every(Number.isFinite));

// Silent before the tail, then a tail that dies away.
assert.ok(left.subarray(0, gap).every((value) => value === 0), "pre-delay is silent");
const energy = (data, from, to) => data.subarray(from, to).reduce((sum, value) => sum + value * value, 0);
const tenth = Math.floor((left.length - gap) / 10);
const head = energy(left, gap, gap + tenth);
const end = energy(left, left.length - tenth, left.length);
assert.ok(end < head / 1e4, `the last tenth is far quieter (${(10 * Math.log10(end / head)).toFixed(1)} dB)`);

// Two channels of different noise, so a mono voice comes out wide; the same room every time.
let same = 0;
for (let i = gap; i < left.length; i += 1) same += left[i] * right[i];
assert.ok(Math.abs(same) < 0.2 * Math.sqrt(energy(left, gap, left.length) * energy(right, gap, right.length)), "channels differ");
assert.deepEqual(reverbImpulse(rate)[0].subarray(gap, gap + 64), left.subarray(gap, gap + 64));

// No click at the start of the tail.
assert.ok(Math.abs(left[gap]) < 1e-3 && Math.abs(right[gap]) < 1e-3);
console.log("reverb: all cases pass");
