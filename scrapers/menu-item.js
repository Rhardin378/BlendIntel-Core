export const PARSER_VERSION = 1;

const MACRO_FIELDS = [
  ["calories", "calories", "kcal"],
  ["fat", "fat", "g"],
  ["carbs", "carbs", "g"],
  ["protein", "protein", "g"],
  ["saturatedFat", "saturated_fat", "g"],
  ["cholesterol", "cholesterol", "mg"],
  ["fiber", "fiber", "g"],
  ["sugar", "sugar", "g"],
  ["addedSugar", "added_sugar", "g"],
  ["sodium", "sodium", "mg"],
  ["caffeine", "caffeine", "mg"],
];

export class ExtractionError extends Error {
  /**
   * @param {string} message
   * @param {{ id?: string | null, sourceUrl: string, stage: string, field?: string | null, fatal?: boolean }} meta
   */
  constructor(message, { id = null, sourceUrl, stage, field = null, fatal = false }) {
    super(message);
    this.name = "ExtractionError";
    this.id = id;
    this.sourceUrl = sourceUrl;
    this.stage = stage;
    this.field = field;
    this.fatal = fatal;
  }
}

function text(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function sourceId(value) {
  return Number.isSafeInteger(value) ? String(value) : text(value);
}

function plain(value) {
  return text(String(value ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " "));
}

function parseOzLabel(label) {
  const match = text(label).match(/^(\d+(?:\.\d+)?)\s*(?:fl\s*)?oz$/i);
  return match ? Number(match[1]) : null;
}

/**
 * @param {{ url?: string, id?: string | null }} item
 * @param {{ url?: string }} page
 * @param {string} stage
 * @param {string} message
 * @param {{ field?: string | null, fatal?: boolean }} [extra]
 * @returns {never}
 */
function fail(page, item, stage, message, extra = {}) {
  const sourceUrl = item.url ?? page.url ?? "";
  throw new ExtractionError(`${sourceUrl}: ${message}`, {
    id: item.id ?? null,
    sourceUrl,
    stage,
    field: extra.field ?? null,
    fatal: extra.fatal ?? false,
  });
}

export function familyFor(item) {
  const paths = (item.categoryUrls ?? []).map((url) => new URL(url).pathname);
  const has = (part) => paths.some((path) => path === `/menu/${part}/` || path.startsWith(`/menu/${part}/`));
  if (has("food")) return "food";
  if (has("bowls")) return "bowl";
  if (has("grab-and-go")) return "grab-and-go";
  if (has("smoothies")) return "smoothie";
  return "other";
}

function evidence(sourceUrl, fieldPath) {
  return { sourceUrl, fieldPath };
}

function unpublished(sourceUrl, fieldPath) {
  return { status: "unpublished", evidence: evidence(sourceUrl, fieldPath) };
}

function valueAmount(amount, unit) {
  return { status: "value", amount, unit };
}

export function isPublishedNonNumeric(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  return /^<\s*\d+(?:\.\d+)?$/i.test(value) || /^(n\/?a|none|-+|—)$/i.test(value);
}

function readMacro(row, sourceKey, unit, sourceUrl, fieldPath) {
  if (!Object.prototype.hasOwnProperty.call(row, sourceKey) || row[sourceKey] == null || row[sourceKey] === "") {
    return unpublished(sourceUrl, fieldPath);
  }
  const raw = row[sourceKey];
  if (typeof raw === "number" && Number.isFinite(raw)) return valueAmount(raw, unit);
  if (typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw))) return valueAmount(Number(raw), unit);
  if (isPublishedNonNumeric(raw)) return unpublished(sourceUrl, fieldPath);
  throw Object.assign(new Error(`malformed ${sourceKey}`), { field: fieldPath });
}

function readNutritionObject(row, sourceUrl, fieldPath) {
  if (row == null || typeof row !== "object" || Array.isArray(row)) {
    throw Object.assign(new Error("malformed nutrition object"), { field: fieldPath });
  }
  /** @type {Record<string, ReturnType<typeof valueAmount> | ReturnType<typeof unpublished>>} */
  const nutrition = {};
  for (const [sourceKey, canonical, unit] of MACRO_FIELDS) {
    const path = `${fieldPath}.${sourceKey}`;
    try {
      nutrition[canonical] = readMacro(row, sourceKey, unit, sourceUrl, path);
    } catch (error) {
      throw Object.assign(error, { field: path });
    }
  }
  return nutrition;
}

function servingFromRow(row, index, sourceUrl, fieldPath, tab) {
  if (row == null || typeof row !== "object" || Array.isArray(row)) {
    throw Object.assign(new Error("malformed serving"), { field: fieldPath });
  }
  if (row.servingSize == null || row.servingSize === "") {
    throw Object.assign(new Error("serving is missing a published size"), { field: `${fieldPath}.servingSize` });
  }
  const servingKey = String(row.servingSize);
  const tabOz = tab ? parseOzLabel(tab.label) : null;
  const servingLabel = tab?.label ? text(tab.label) : servingKey;
  return {
    servingKey,
    servingLabel,
    sizeOz: tabOz,
    nutrition: readNutritionObject(row, sourceUrl, `${fieldPath}[${index}]`),
  };
}

function readSizeTabs(page, item, servings) {
  const tabs = page.sizeTabs ?? [];
  if (!tabs.length) return new Map();
  const byKey = new Map();
  const pressed = [];
  for (const tab of tabs) {
    if (!tab || typeof tab !== "object") fail(page, item, "size-tabs", "malformed size tab");
    const label = text(tab.label);
    const oz = parseOzLabel(label);
    const servingKey = oz != null ? String(oz) : label;
    if (!servingKey) fail(page, item, "size-tabs", "size tab is missing a label");
    if (!servings.has(servingKey)) {
      fail(page, item, "size-tabs", `size tab ${label} has no matching published serving`);
    }
    byKey.set(servingKey, { label, pressed: tab.pressed === true, sizeOz: oz });
    if (tab.pressed === true) pressed.push({ servingKey, label, sizeOz: oz });
  }
  if (pressed.length !== 1) fail(page, item, "size-tabs", "expected one active size tab");
  const facts = text(page.activeFactsServing);
  if (facts) {
    const factsOz = parseOzLabel(facts);
    const activeOz = pressed[0].sizeOz;
    if (factsOz != null && activeOz != null && factsOz !== activeOz) {
      fail(
        page,
        item,
        "size-tabs",
        `active size tab ${pressed[0].label} does not match the visible facts panel ${facts}`,
      );
    }
  }
  return byKey;
}

function readPublishedServings(info, page, item, fieldPath) {
  const sourceUrl = item.url;
  if (info == null) return [];
  if (!Array.isArray(info)) {
    fail(page, item, "nutrition", "malformed nutritionInfo", { field: fieldPath });
  }
  const rows = new Map();
  for (const [index, row] of info.entries()) {
    try {
      const serving = servingFromRow(row, index, sourceUrl, fieldPath, null);
      if (rows.has(serving.servingKey)) {
        fail(page, item, "nutrition", `duplicate published serving ${serving.servingKey}`, {
          field: `${fieldPath}[${index}].servingSize`,
        });
      }
      rows.set(serving.servingKey, { index, row, serving });
    } catch (error) {
      fail(page, item, "nutrition", error.message, { field: error.field ?? `${fieldPath}[${index}]` });
    }
  }
  const tabs = readSizeTabs(page, item, rows);
  const servings = [...rows.values()].map(({ index, row, serving }) => {
    const tab = tabs.get(serving.servingKey);
    try {
      return servingFromRow(row, index, sourceUrl, fieldPath, tab ?? null);
    } catch (error) {
      fail(page, item, "nutrition", error.message, { field: error.field ?? `${fieldPath}[${index}]` });
    }
  });
  if (!tabs.size && servings.length === 1) {
    const facts = text(page.activeFactsServing);
    const oz = parseOzLabel(facts);
    if (oz != null && String(oz) === servings[0].servingKey) {
      servings[0].servingLabel = facts;
      servings[0].sizeOz = oz;
    }
  }
  return servings;
}

function readRecipeNames(ingredients, page, item) {
  if (ingredients == null) return [];
  const nodes = Array.isArray(ingredients) ? ingredients : ingredients.nodes;
  if (!Array.isArray(nodes)) {
    fail(page, item, "ingredients", "malformed ingredient listing", {
      field: "smoothie.nutritionInfoSmoothieEnhancer.ingredients",
    });
  }
  return nodes.map((node, index) => {
    const name = text(node?.title ?? node?.name);
    if (!name) {
      fail(page, item, "ingredients", "ingredient is missing a name", {
        field: `smoothie.nutritionInfoSmoothieEnhancer.ingredients.nodes[${index}].title`,
      });
    }
    return name;
  });
}

function readAllergens(value) {
  const raw = text(value);
  if (!raw || /^none$/i.test(raw)) return [];
  return raw.split(/,|&/).map((part) => text(part)).filter(Boolean);
}

function readImage(smoothie) {
  const url = smoothie.featuredImage?.node?.sourceUrl
    ?? smoothie.productPageFields?.heroImages?.[0]?.sourceUrl
    ?? null;
  return text(url) || null;
}

function readCategory(smoothie, item) {
  const tag = smoothie.productPageFields?.tags?.[0]?.name;
  const menu = smoothie.menuCategories?.nodes?.[0]?.name;
  return text(tag) || text(menu) || familyFor(item);
}

/**
 * Shared product-page extraction. Nutrition comes from structured
 * `nutritionInfo` rows, not from whichever size panel is visible.
 *
 * @param {{ props: object, url: string, sizeTabs?: {label: string, pressed?: boolean}[], activeFactsServing?: string | null }} page
 * @param {{ id: string, sourceId?: string | null, name: string, url: string, categoryUrls: string[] }} item
 * @param {{ family?: string }} [options]
 */
export function readMenuItem(page, item, options = {}) {
  const props = page?.props;
  if (!props || typeof props !== "object" || Array.isArray(props)) {
    fail(page, item, "layout", "missing public pageProps", { fatal: true });
  }
  const smoothie = props.smoothie;
  if (!smoothie || typeof smoothie !== "object" || Array.isArray(smoothie)) {
    fail(page, item, "layout", "unsupported product layout");
  }
  const actualId = sourceId(smoothie.id);
  if (item.sourceId && actualId !== item.sourceId) {
    fail(page, item, "identity", "product page does not match the listed identity");
  }
  const expected = options.family;
  const family = familyFor(item);
  if (expected && expected !== "other" && family !== expected && family !== "other") {
    fail(page, item, "identity", `expected ${expected} item, found ${family}`);
  }
  const enhancer = smoothie.nutritionInfoSmoothieEnhancer;
  if (enhancer == null) {
    fail(page, item, "nutrition", "missing nutrition panel", {
      field: "smoothie.nutritionInfoSmoothieEnhancer",
    });
  }
  if (typeof enhancer !== "object" || Array.isArray(enhancer)) {
    fail(page, item, "nutrition", "malformed nutrition panel", {
      field: "smoothie.nutritionInfoSmoothieEnhancer",
    });
  }
  const servings = readPublishedServings(
    enhancer.nutritionInfo,
    page,
    item,
    "smoothie.nutritionInfoSmoothieEnhancer.nutritionInfo",
  );
  return {
    id: item.id,
    sourceId: item.sourceId ?? actualId ?? null,
    kind: "menu_item",
    name: text(smoothie.title) || item.name,
    sourceUrl: item.url,
    category: readCategory(smoothie, item),
    categoryUrls: [...item.categoryUrls],
    description: plain(smoothie.excerpt),
    image: readImage(smoothie),
    ingredients: readRecipeNames(enhancer.ingredients, page, item),
    allergens: readAllergens(enhancer.allergens),
    servings,
  };
}
