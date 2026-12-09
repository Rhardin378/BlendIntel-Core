import { readMenuItem } from "./menu-item.js";

/** Bowl products keep the published serving; this does not invent ounce sizes. */
export function readBowl(page, item) {
  return readMenuItem(page, item, { family: "bowl" });
}
