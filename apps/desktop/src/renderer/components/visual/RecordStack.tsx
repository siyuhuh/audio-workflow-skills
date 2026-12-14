import { useReducer, useState, type CSSProperties, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { coverInitials } from "../../lib/coverInitials";
import { inkOn, knownTint, sampleTint } from "../../lib/coverTint";
import { openRecord } from "../../lib/recordZoom";
import { Icon } from "../ui/Icon";

export interface RecordStackItem {
  id: string;
  title: string;
  /** The picture from the song's video page. */
  coverUrl: string | null;
  canEnter: boolean;
  /** What is unusual about the song, or empty. */
  note: string;
  onEnter: () => void;
  onReview: () => void;
  onDelete: () => void;
}

/**
 * The library as a pile of records seen in real perspective. Every record lies flat: its cover is
 * printed on the top and on the underside, and its title on the front edge, in the cover's colour.
 * The eye is at a fixed height of the page, so a record above it shows its underside, one below it
 * its top, and scrolling carries each record through eye level. Pointed at, a record is drawn out
 * of the pile, tipped towards you, with light on its cover and its shadow on the record below.
 * Nothing here runs per frame: the page's scroller holds the perspective and the browser does the rest.
 */
export function RecordStack({ items }: { items: RecordStackItem[] }) {
  return (
    <div className="recordStack" role="list">
      {items.map((item) => (
        <StackRecord key={item.id} item={item} />
      ))}
    </div>
  );
}

function StackRecord({ item }: { item: RecordStackItem }) {
  const { t } = useTranslation();
  const { title, coverUrl, canEnter, note } = item;
  // Kept by address, not as a flag an effect resets: a cover from the cache has loaded before any effect runs.
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [, repaint] = useReducer((count: number) => count + 1, 0);
  const failed = Boolean(coverUrl) && failedUrl === coverUrl;
  const loaded = Boolean(coverUrl) && loadedUrl === coverUrl;
  const tint = coverUrl && !failed ? knownTint(coverUrl) : null;
  const colours = tint ? ({ "--spine": tint, "--spine-ink": inkOn(tint) } as CSSProperties) : undefined;

  const pictureLoaded = (image: HTMLImageElement) => {
    if (!coverUrl) {
      return;
    }
    setLoadedUrl(coverUrl);
    if (!knownTint(coverUrl) && sampleTint(image, coverUrl)) {
      repaint();
    }
  };

  const picture = (readsColour: boolean) =>
    coverUrl && !failed ? (
      <img
        src={coverUrl}
        alt=""
        crossOrigin="anonymous"
        decoding="async"
        draggable={false}
        ref={
          readsColour
            ? (image) => {
                if (image?.complete && image.naturalWidth > 0 && loadedUrl !== coverUrl) {
                  pictureLoaded(image);
                }
              }
            : undefined
        }
        onLoad={readsColour ? (event) => pictureLoaded(event.currentTarget) : undefined}
        onError={readsColour ? () => setFailedUrl(coverUrl) : undefined}
      />
    ) : null;

  // The cover that was pressed opens to fill the window on the way into the Room; a press on the
  // title opens the cover on top.
  const enter = canEnter
    ? (event: MouseEvent<HTMLElement>) => {
        const record = event.currentTarget.closest(".stackRecord");
        const face = event.currentTarget.classList.contains("stackRecordUnder")
          ? event.currentTarget
          : (record?.querySelector(".stackRecordTop") ?? null);
        openRecord(face, item.onEnter);
      }
    : undefined;

  return (
    <article className="stackRecord" role="listitem" data-loaded={loaded} data-disabled={!canEnter} style={colours}>
      <div className="stackRecordBody">
        <div className="stackRecordShadow" aria-hidden="true" />
        <div className="stackRecordTop" aria-hidden="true" onClick={enter}>
          <span className="stackRecordInitials">{coverInitials(title)}</span>
          {picture(true)}
        </div>
        <div className="stackRecordUnder" aria-hidden="true" onClick={enter}>
          <span className="stackRecordInitials">{coverInitials(title)}</span>
          {picture(false)}
        </div>
        <div className="stackRecordSpine">
          <button
            type="button"
            className="stackRecordName"
            disabled={!canEnter}
            onClick={enter}
            aria-label={`${t("package:enterKaraoke")}: ${title}`}
            title={title}
          >
            {title}
          </button>
          {note ? <span className="stackRecordNote">{note}</span> : null}
          <span className="stackRecordKeys">
            <button type="button" onClick={item.onReview} aria-label={t("library:editPackage")} title={t("library:editPackage")}>
              <Icon name="sliders" />
            </button>
            <button type="button" onClick={item.onDelete} aria-label={t("common:actions.remove")} title={t("common:actions.remove")}>
              <Icon name="trash" />
            </button>
          </span>
        </div>
      </div>
    </article>
  );
}
