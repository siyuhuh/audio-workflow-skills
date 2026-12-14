import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "../../lib/cn";
import { sliderRatio, snapSliderValue } from "../../lib/sliderValue";

/**
 * The app's own slider (2026-12-12, Siyu: "slider 要自己做 加到组件库"). A hairline track, the set
 * part in the text colour and a short upright bar as the handle; no browser default, no pill, no
 * round knob. It takes its colour from the text around it (`currentColor`), so the same slider
 * reads on the Room's ink and on Studio's paper. Rules in DESIGN.md ("Slider").
 *
 * Pointer: press anywhere on it to jump there and drag. Keys: arrows one step, Page Up/Down ten,
 * Home/End the ends. A double press goes back to `resetValue` when one is given.
 * With `origin` (say 0 on a −500…500 range) the fill runs from that point, not from the start.
 */
export interface SliderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
  /** Where the fill starts; defaults to `min`. */
  origin?: number;
  /** Value a double press returns to. */
  resetValue?: number;
  disabled?: boolean;
  /** What a screen reader says for the value, e.g. "50%" or "+120 ms". */
  valueText?: string;
  "aria-label"?: string;
  title?: string;
  className?: string;
}

const PAGE = 10;

export function Slider({
  value,
  min = 0,
  max = 1,
  step = 0.01,
  onChange,
  origin,
  resetValue,
  disabled = false,
  valueText,
  "aria-label": ariaLabel,
  title,
  className
}: SliderProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const at = sliderRatio(value, min, max);
  const from = sliderRatio(origin ?? min, min, max);

  function set(next: number) {
    const snapped = snapSliderValue(next, min, max, step);
    if (snapped !== value) {
      onChange(snapped);
    }
  }

  function setFromPointer(clientX: number) {
    const box = rootRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0) {
      return;
    }
    const ratio = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    set(min + ratio * (max - min));
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (disabled || event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    setFromPointer(event.clientX);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    // The capture, not the `dragging` state: a move can arrive before React has re-rendered.
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      setFromPointer(event.clientX);
    }
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled) {
      return;
    }
    const moves: Record<string, number> = {
      ArrowRight: step,
      ArrowUp: step,
      ArrowLeft: -step,
      ArrowDown: -step,
      PageUp: step * PAGE,
      PageDown: -step * PAGE
    };
    if (event.key in moves) {
      set(value + moves[event.key]);
    } else if (event.key === "Home") {
      set(min);
    } else if (event.key === "End") {
      set(max);
    } else {
      return;
    }
    event.preventDefault();
  }

  const style = {
    "--slider-at": `${at * 100}%`,
    "--slider-from": `${Math.min(at, from) * 100}%`,
    "--slider-span": `${Math.abs(at - from) * 100}%`,
    "--slider-origin": `${from * 100}%`
  } as CSSProperties;

  return (
    <div
      ref={rootRef}
      className={cn("uiSlider", className)}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={valueText}
      aria-disabled={disabled || undefined}
      title={title}
      data-disabled={disabled || undefined}
      data-dragging={dragging || undefined}
      style={style}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={() => setDragging(false)}
      onKeyDown={onKeyDown}
      onDoubleClick={() => {
        if (!disabled && resetValue !== undefined) {
          set(resetValue);
        }
      }}
    >
      <span className="uiSliderTrack" aria-hidden="true" />
      {origin !== undefined && origin > min && origin < max ? (
        <span className="uiSliderOrigin" aria-hidden="true" />
      ) : null}
      <span className="uiSliderFill" aria-hidden="true" />
      <span className="uiSliderThumb" aria-hidden="true" />
    </div>
  );
}
