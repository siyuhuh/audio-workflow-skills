import { STUDIO_REQUESTER, type RoomQueueItem } from "../../shared/types";
import type { Translator } from "./types";

/** Where a request on 已点 stands, as one word for the person who asked. */
export function requestStateText(item: RoomQueueItem, makingProgress: number | null, t: Translator): string {
  const state =
    item.status === "ready"
      ? t("room:requests.state.ready")
      : item.status === "running"
        ? makingProgress !== null
          ? t("room:requests.state.makingPercent", { percent: Math.round(makingProgress * 100) })
          : t("room:requests.state.making")
        : item.status === "failed"
          ? t("room:requests.state.failed")
          : t("room:requests.state.waiting");
  // Songs asked for on this Mac carry no name; a phone's request says who asked.
  return item.requestedBy && item.requestedBy !== STUDIO_REQUESTER ? `${item.requestedBy} · ${state}` : state;
}
