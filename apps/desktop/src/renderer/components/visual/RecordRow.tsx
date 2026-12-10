import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { RecordDisc } from "./RecordDisc";
import type { RecordStackItem } from "./RecordStack";

/** How far a wheel must turn before the row moves on by one disc, and how long it then rests. */
const WHEEL_STEP = 60;
const WHEEL_REST_MS = 170;

/**
 * The library as one row of picture discs seen in perspective. The disc in the middle faces you
 * and carries the song's title and keys; the others stand turned away to both sides. Scrolling
 * sideways carries each disc through the middle. Nothing here runs per frame: every disc's turn,
 * depth and light follow its own place in the scroller (a CSS view timeline).
 */
export function RecordRow({ items }: { items: RecordStackItem[] }) {
  const { t } = useTranslation();
  const rowRef = useRef<HTMLDivElement>(null);

  // A mouse wheel turns up and down; the row runs sideways. One step of the wheel is one disc.
  useEffect(() => {
    const row = rowRef.current;
    if (!row) {
      return;
    }
    let turned = 0;
    let restUntil = 0;
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) {
        return; // already sideways: the scroller takes it
      }
      event.preventDefault();
      const now = performance.now();
      if (now < restUntil) {
        return;
      }
      turned += event.deltaY;
      if (Math.abs(turned) < WHEEL_STEP) {
        return;
      }
      const records = row.querySelectorAll<HTMLElement>(".rowRecord");
      if (records.length > 1) {
        const pitch = records[1].offsetLeft - records[0].offsetLeft;
        const here = Math.round(row.scrollLeft / pitch);
        const next = Math.max(0, Math.min(records.length - 1, here + Math.sign(turned)));
        row.scrollTo({ left: next * pitch, behavior: "smooth" });
      }
      turned = 0;
      restUntil = now + WHEEL_REST_MS;
    };
    row.addEventListener("wheel", onWheel, { passive: false });
    return () => row.removeEventListener("wheel", onWheel);
  }, []);

  /** A disc at the side comes to the middle first; the one in the middle opens its song. */
  const press = (event: MouseEvent<HTMLButtonElement>, item: RecordStackItem) => {
    const row = rowRef.current;
    const record = event.currentTarget.closest<HTMLElement>(".rowRecord");
    const byKeyboard = event.detail === 0;
    if (row && record && !byKeyboard) {
      // Disc n rests in the middle when the row has scrolled n steps: no layout boxes to compare.
      const records = Array.from(row.querySelectorAll<HTMLElement>(".rowRecord"));
      const pitch = records.length > 1 ? records[1].offsetLeft - records[0].offsetLeft : 0;
      const rest = records.indexOf(record) * pitch;
      if (pitch > 0 && Math.abs(row.scrollLeft - rest) > pitch * 0.5) {
        row.scrollTo({ left: rest, behavior: "smooth" });
        return;
      }
    }
    if (item.canEnter) {
      item.onEnter();
    }
  };

  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
      return;
    }
    const discs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".rowRecordPlay"));
    const at = discs.indexOf(document.activeElement as HTMLButtonElement);
    const next = discs[at + (event.key === "ArrowRight" ? 1 : -1)];
    if (at >= 0 && next) {
      event.preventDefault();
      next.focus({ preventScroll: true });
      next.closest(".rowRecord")?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    }
  };

  return (
    <div className="recordRow" ref={rowRef} onKeyDown={step}>
      <div className="recordRowTrack" role="list">
        {items.map((item) => (
          <article key={item.id} className="rowRecord" role="listitem" data-disabled={!item.canEnter}>
            <div className="rowRecordTurn">
              <button
                type="button"
                className="rowRecordPlay"
                aria-disabled={!item.canEnter}
                onClick={(event) => press(event, item)}
                onFocus={(event) => {
                  if (event.currentTarget.matches(":focus-visible")) {
                    event.currentTarget
                      .closest(".rowRecord")
                      ?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
                  }
                }}
                aria-label={`${t("package:enterKaraoke")}: ${item.title}`}
              >
                <RecordDisc title={item.title} imageUrl={item.coverUrl} />
              </button>
            </div>
            <div className="rowRecordText">
              <strong className="rowRecordTitle" title={item.title}>
                {item.title}
              </strong>
              <div className="rowRecordLine">
                {item.note ? <span className="rowRecordNote">{item.note}</span> : null}
                <button type="button" onClick={item.onReview}>
                  {t("library:editPackage")}
                </button>
                <button type="button" data-danger="true" onClick={item.onDelete}>
                  {t("common:actions.remove")}
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
