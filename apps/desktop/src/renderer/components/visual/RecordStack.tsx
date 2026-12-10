import { useReducer, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { coverInitials } from "../../lib/coverInitials";
import { inkOn, knownTint, sampleTint } from "../../lib/coverTint";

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
 * its top, and scrolling carries each record through eye level. Pointed at, a record slides out and
 * its whole picture unrolls below its edge, in front of the pile. Nothing here runs per frame: the
 * page's scroller holds the perspective and the browser does the rest.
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

  const enter = canEnter ? item.onEnter : undefined;

  return (
    <article className="stackRecord" role="listitem" data-loaded={loaded} data-disabled={!canEnter} style={colours}>
      <div className="stackRecordBody">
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
            onClick={item.onEnter}
            aria-label={`${t("package:enterKaraoke")}: ${title}`}
            title={title}
          >
            {title}
          </button>
          {note ? <span className="stackRecordNote">{note}</span> : null}
          <span className="stackRecordKeys">
            <button type="button" onClick={item.onReview}>
              {t("library:editPackage")}
            </button>
            <button type="button" onClick={item.onDelete}>
              {t("common:actions.remove")}
            </button>
          </span>
        </div>
        {/* The whole picture, unrolled in front of the pile while the record is pointed at. */}
        {loaded ? (
          <div className="stackRecordSheet" aria-hidden="true">
            {picture(false)}
          </div>
        ) : null}
      </div>
    </article>
  );
}
