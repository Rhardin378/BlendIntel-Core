import { readMenuItem } from "./menu-item.js";

/** Smoothie-family products go through the shared structured reader. */
export function readSmoothie(page, item) {
  return readMenuItem(page, item, { family: "smoothie" });
}
