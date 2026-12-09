import { readIngredients } from "./discovery-model.js";
import { ExtractionError, isPublishedNonNumeric } from "./menu-item.js";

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

function text(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function unpublished(sourceUrl, fieldPath) {
  return { status: "unpublished", evidence: { sourceUrl, fieldPath } };
}

function readListedNutrition(row, sourceUrl) {
  const path = "customizerIngredientGroups.items.nutrition";
  if (row.hasNutritionData === false || row.nutrition == null) {
    return Object.fromEntries(MACRO_FIELDS.map(([, canonical]) => [
      canonical,
      unpublished(sourceUrl, path),
    ]));
  }
  const nutrition = row.nutrition;
  if (typeof nutrition !== "object" || Array.isArray(nutrition)) {
    throw new ExtractionError(`${sourceUrl}: malformed ingredient nutrition`, {
      sourceUrl,
      stage: "nutrition",
      field: path,
    });
  }
  /** @type {Record<string, {status: string, amount?: number, unit?: string, evidence?: {sourceUrl: string, fieldPath: string}}>} */
  const result = {};
  for (const [sourceKey, canonical, unit] of MACRO_FIELDS) {
    const fieldPath = `${path}.${sourceKey}`;
    const raw = nutrition[sourceKey];
    if (raw == null || raw === "") {
      result[canonical] = unpublished(sourceUrl, fieldPath);
      continue;
    }
    if (typeof raw === "number" && Number.isFinite(raw)) {
      result[canonical] = { status: "value", amount: raw, unit };
      continue;
    }
    if (typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw))) {
      result[canonical] = { status: "value", amount: Number(raw), unit };
      continue;
    }
    if (isPublishedNonNumeric(raw)) {
      result[canonical] = unpublished(sourceUrl, fieldPath);
      continue;
    }
    throw new ExtractionError(`${sourceUrl}: malformed ingredient ${sourceKey}`, {
      sourceUrl,
      stage: "nutrition",
      field: fieldPath,
    });
  }
  return result;
}

function listedServingLabel(row) {
  const size = row.nutrition?.servingSize;
  if (size == null || size === "") return "listed";
  return String(size);
}

/**
 * Listed ingredient nutrition comes from `nutrition`, never from
 * `nutritionBySize` (those rows include a 40 oz customizer size that is not a
 * published menu serving).
 *
 * @param {{ props: object, url: string }} page
 * @param {{ url: string, sourceId?: string | null }} product
 */
export function readIngredientRecords(page, product) {
  const identities = readIngredients(page.props, product);
  const raw = [];
  for (const group of page.props.customizerIngredientGroups) {
    for (const item of group.items) raw.push(item);
  }
  if (raw.length !== identities.length) {
    throw new ExtractionError(`${product.url}: ingredient listing does not match identities`, {
      sourceUrl: product.url,
      stage: "ingredients",
    });
  }
  return identities.map((identity, index) => {
    const row = raw[index];
    const sourceUrl = identity.sourceUrls[0] ?? product.url;
    const nutrition = readListedNutrition(row, sourceUrl);
    return {
      id: identity.id,
      sourceId: identity.sourceId,
      kind: "ingredient",
      name: identity.name,
      sourceUrl,
      category: identity.groups[0]?.name || "ingredient",
      categoryUrls: identity.sourceUrls,
      description: "",
      image: text(row.image?.sourceUrl) || null,
      ingredients: [],
      allergens: text(row.nutrition?.allergens)
        .split(/,|&/)
        .map((part) => text(part))
        .filter(Boolean),
      servings: [{
        servingKey: "listed",
        servingLabel: listedServingLabel(row),
        sizeOz: null,
        nutrition,
      }],
    };
  });
}
