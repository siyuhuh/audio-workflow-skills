import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// The value rules of the app's slider (src/renderer/lib/sliderValue.ts).
// Usage: node scripts/test-slider.mjs
const source = ts.transpileModule(readFileSync(new URL("../src/renderer/lib/sliderValue.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
const { snapSliderValue, sliderRatio } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

// On the step grid, without float noise.
assert.equal(snapSliderValue(0.3000000004, 0, 1, 0.02), 0.3);
assert.equal(snapSliderValue(0.1 + 0.2, 0, 1, 0.05), 0.3);
assert.equal(snapSliderValue(0.51, 0, 1, 0.02), 0.52);
assert.equal(snapSliderValue(1.27, 0, 1.5, 0.05), 1.25);
// Clamped at both ends.
assert.equal(snapSliderValue(-3, 0, 1, 0.02), 0);
assert.equal(snapSliderValue(7, 0, 1.5, 0.05), 1.5);
// A grid counted from a negative min (the recording alignment, ±500 ms in 10 ms).
assert.equal(snapSliderValue(-123, -500, 500, 10), -120);
assert.equal(snapSliderValue(4, -500, 500, 10), 0);
// A step that does not divide the range never passes max.
assert.equal(snapSliderValue(0.99, 0, 1, 0.3), 0.9);
assert.equal(snapSliderValue(1, 0, 1, 0.3), 0.9);
// No step: only clamped.
assert.equal(snapSliderValue(0.123, 0, 1, 0), 0.123);

assert.equal(sliderRatio(0.75, 0, 1.5), 0.5);
assert.equal(sliderRatio(0, -500, 500), 0.5);
assert.equal(sliderRatio(9, 0, 1), 1);
assert.equal(sliderRatio(1, 1, 1), 0);

console.log("slider: ok");
