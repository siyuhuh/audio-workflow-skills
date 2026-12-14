/** Pure value rules of the app's slider (components/ui/Slider.tsx); tested by scripts/test-slider.mjs. */

function decimalsOf(step: number): number {
  const text = String(step);
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : text.length - dot - 1;
}

/** Clamp to [min, max] and land on the step grid counted from min, without float noise (0.1 + 0.2). */
export function snapSliderValue(raw: number, min: number, max: number, step: number): number {
  const clamped = Math.min(max, Math.max(min, raw));
  if (!(step > 0)) {
    return clamped;
  }
  const snapped = Math.round((clamped - min) / step) * step + min;
  return Math.min(max, Math.max(min, Number(snapped.toFixed(decimalsOf(step)))));
}

/** Where a value sits along the track, 0 to 1. */
export function sliderRatio(value: number, min: number, max: number): number {
  const span = max - min;
  if (!(span > 0)) {
    return 0;
  }
  return (Math.min(max, Math.max(min, value)) - min) / span;
}
