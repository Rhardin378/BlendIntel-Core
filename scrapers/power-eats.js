import { readMenuItem } from "./menu-item.js";

/** Food / Power Eats products use the shared reader and preserve non-ounce servings. */
export function readPowerEats(page, item) {
  return readMenuItem(page, item, { family: "food" });
}
