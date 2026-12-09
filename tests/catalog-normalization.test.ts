import { describe, expect, it } from "vitest";
import { CatalogRecordSchema, CatalogSchema } from "../schemas/catalogSchema";
import { SmoothieSchema } from "../schemas/smoothieSchema";
import { readIngredientRecords } from "../scrapers/ingredients.js";
import { ExtractionError, readMenuItem } from "../scrapers/menu-item.js";
import { readPowerEats } from "../scrapers/power-eats.js";
import {
  assertResumeAllowed,
  buildCatalog,
  buildCoverage,
  emptyCheckpoint,
  hashManifestSource,
  isPublishable,
  scrapeCatalog,
} from "../scrapers/scrape-model.js";
import { readSmoothie } from "../scrapers/smoothies.js";
import { readBowl } from "../scrapers/SmoothieBowls.js";
import items from "./fixtures/catalog/product-pages.json";

const smoothieItem = items.items.smoothie;
const kidsItem = items.items.kids;
const bowlItem = items.items.bowl;
const foodItem = items.items.food;
const drinkItem = items.items.drink;

function macros(overrides: Record<string, unknown> = {}) {
  return {
    calories: 100,
    fat: 1,
    carbs: "2",
    protein: "3",
    saturatedFat: "0",
    sugar: "4",
    cholesterol: "0",
    addedSugar: "0",
    fiber: "1",
    sodium: "10",
    caffeine: 0,
    ...overrides,
  };
}

function productProps({
  id,
  title,
  nutritionInfo,
  allergens = null,
  ingredients = [{ title: "Kiwi" }],
  groups = [
    {
      name: "Fruit",
      slug: "fruit",
      items: [{
        databaseId: 10,
        id: 10,
        title: "Kiwi",
        slug: "kiwi",
        hasNutritionData: true,
        image: { sourceUrl: "https://cdn.smoothieking.com/kiwi.png" },
        nutrition: { ...macros({ calories: 74.76 }), servingSize: null, allergens: "" },
        nutritionBySize: [
          { servingSize: "20", calories: 74.76 },
          { servingSize: "32", calories: 111 },
          { servingSize: "40", calories: 149 },
        ],
      }],
    },
    {
      name: "Add-ons",
      slug: "add-ons",
      items: [{
        databaseId: 11,
        id: 11,
        title: "Oats",
        slug: "oats",
        hasNutritionData: false,
        nutrition: { calories: null, fat: null, carbs: null, protein: null },
        nutritionBySize: [],
      }],
    },
  ],
}: {
  id: string;
  title: string;
  nutritionInfo: unknown;
  allergens?: string | null;
  ingredients?: { title: string }[] | null;
  groups?: object[];
}) {
  return {
    smoothie: {
      id,
      title,
      excerpt: "<p>Blended fruit</p>",
      featuredImage: { node: { sourceUrl: "https://cdn.smoothieking.com/item.png" } },
      productPageFields: { tags: [{ name: "Get Fit" }] },
      menuCategories: { nodes: [{ name: "Smoothies" }] },
      nutritionInfoSmoothieEnhancer: {
        allergens,
        footnote: null,
        nutritionInfo,
        ingredients: ingredients ? { nodes: ingredients } : null,
        recommendedEnhancers: [],
      },
    },
    customizerIngredientGroups: groups,
  };
}

function pageFor(
  item: { url: string; sourceId: string; name: string },
  nutritionInfo: unknown,
  extra: { sizeTabs?: { label: string; pressed: boolean }[]; activeFactsServing?: string | null; props?: object } = {},
) {
  return {
    url: item.url,
    props: extra.props ?? productProps({ id: item.sourceId, title: item.name, nutritionInfo }),
    sizeTabs: extra.sizeTabs ?? [],
    activeFactsServing: extra.activeFactsServing ?? null,
  };
}

function manifestFor(menuItems: typeof smoothieItem[], ingredients = items.ingredients) {
  return { menuItems, ingredients };
}

describe("catalog normalization", () => {
  it("reads each structured size, not the visible tab panel", () => {
    const record = readSmoothie(pageFor(smoothieItem, [
      { servingSize: 20, ...macros({ calories: 100 }) },
      { servingSize: 32, ...macros({ calories: 200 }) },
      { servingSize: 44, ...macros({ calories: 300 }) },
    ], {
      sizeTabs: [
        { label: "20 oz", pressed: true },
        { label: "32 oz", pressed: false },
        { label: "44 oz", pressed: false },
      ],
      activeFactsServing: "20 fl oz",
    }), smoothieItem);
    expect(record.servings.map(({ servingKey, sizeOz, nutrition }) => [
      servingKey,
      sizeOz,
      nutrition.calories,
    ])).toEqual([
      ["20", 20, { status: "value", amount: 100, unit: "kcal" }],
      ["32", 32, { status: "value", amount: 200, unit: "kcal" }],
      ["44", 44, { status: "value", amount: 300, unit: "kcal" }],
    ]);
    expect(record.servings.map(({ servingLabel }) => servingLabel)).toEqual(["20 oz", "32 oz", "44 oz"]);
    expect(() => SmoothieSchema.parse(record)).toThrow();
    expect(CatalogRecordSchema.parse(record).id).toBe(smoothieItem.id);
  });

  it("keeps a kids 12 oz serving and a non-ounce food serving", () => {
    const kids = readSmoothie(pageFor(kidsItem, [{ servingSize: 12, ...macros({ calories: 170 }) }], {
      activeFactsServing: "12 fl oz",
    }), kidsItem);
    expect(kids.servings).toEqual([expect.objectContaining({ servingKey: "12", servingLabel: "12 fl oz", sizeOz: 12 })]);
    const wrap = readPowerEats(pageFor(foodItem, [{ servingSize: 1, ...macros({ calories: 410 }) }], {
      activeFactsServing: "15g",
    }), foodItem);
    expect(wrap.servings).toEqual([expect.objectContaining({ servingKey: "1", servingLabel: "1", sizeOz: null })]);
    const bowl = readBowl(pageFor(bowlItem, [{ servingSize: 20, ...macros({ calories: 630 }) }]), bowlItem);
    expect(bowl.servings).toEqual([expect.objectContaining({ servingKey: "20", servingLabel: "20", sizeOz: null })]);
  });

  it("classifies published zeros, unpublished fields, and missing panels", () => {
    const zero = readSmoothie(pageFor(smoothieItem, [{ servingSize: 20, ...macros({ caffeine: 0, addedSugar: "0" }) }]), smoothieItem);
    expect(zero.servings[0].nutrition.caffeine).toEqual({ status: "value", amount: 0, unit: "mg" });
    expect(zero.servings[0].nutrition.added_sugar).toEqual({ status: "value", amount: 0, unit: "g" });
    const lessThan = readSmoothie(pageFor(smoothieItem, [{
      servingSize: 20,
      ...macros({ fiber: "<1", cholesterol: "<5" }),
    }]), smoothieItem);
    expect(lessThan.servings[0].nutrition.fiber.status).toBe("unpublished");
    expect(lessThan.servings[0].nutrition.cholesterol.status).toBe("unpublished");
    const unpublished = readSmoothie(pageFor(smoothieItem, [{
      servingSize: 20,
      ...macros(),
      protein: null,
    }]), smoothieItem);
    expect(unpublished.servings[0].nutrition.protein).toMatchObject({
      status: "unpublished",
      evidence: {
        sourceUrl: smoothieItem.url,
        fieldPath: "smoothie.nutritionInfoSmoothieEnhancer.nutritionInfo[0].protein",
      },
    });
    const drink = readMenuItem(pageFor(drinkItem, null), drinkItem);
    expect(drink.servings).toEqual([]);
    expect(() => readSmoothie(pageFor(smoothieItem, [{ servingSize: 20, ...macros({ protein: "high" }) }]), smoothieItem))
      .toThrow(ExtractionError);
    expect(() => readSmoothie({
      url: smoothieItem.url,
      props: { searchProducts: [] },
      sizeTabs: [],
    }, smoothieItem)).toThrow(/unsupported product layout/);
  });

  it("does not invent a 40 oz menu serving from ingredient customizer sizes", () => {
    const record = readSmoothie(pageFor(smoothieItem, [
      { servingSize: 20, ...macros() },
      { servingSize: 32, ...macros() },
    ]), smoothieItem);
    expect(record.servings.map(({ servingKey }) => servingKey)).toEqual(["20", "32"]);
    const ingredients = readIngredientRecords(pageFor(smoothieItem, [{ servingSize: 20, ...macros() }]), smoothieItem);
    expect(ingredients.map(({ id, servings }) => [id, servings[0].servingKey, servings[0].sizeOz, servings[0].nutrition.calories.status]))
      .toEqual([
        ["ingredient:10", "listed", null, "value"],
        ["ingredient:11", "listed", null, "unpublished"],
      ]);
    expect(ingredients[0].servings[0].nutrition.calories).toMatchObject({ status: "value", amount: 74.76 });
  });

  it("keeps identical 20/32 values when the source published them", () => {
    const record = readSmoothie(pageFor(smoothieItem, [
      { servingSize: 20, ...macros({ calories: 220, protein: "45" }) },
      { servingSize: 32, ...macros({ calories: 220, protein: "45" }) },
    ]), smoothieItem);
    expect(record.servings.map(({ servingKey, nutrition }) => [
      servingKey,
      nutrition.calories,
      nutrition.protein,
    ])).toEqual([
      ["20", { status: "value", amount: 220, unit: "kcal" }, { status: "value", amount: 45, unit: "g" }],
      ["32", { status: "value", amount: 220, unit: "kcal" }, { status: "value", amount: 45, unit: "g" }],
    ]);
  });

  it("fails when the active tab and visible facts panel disagree", () => {
    expect(() => readSmoothie(pageFor(smoothieItem, [
      { servingSize: 20, ...macros() },
      { servingSize: 32, ...macros() },
    ], {
      sizeTabs: [
        { label: "20 oz", pressed: true },
        { label: "32 oz", pressed: false },
      ],
      activeFactsServing: "32 fl oz",
    }), smoothieItem)).toThrow(/does not match the visible facts panel/);
  });
});

describe("catalog scrape checkpoint", () => {
  const generatedAt = "2026-01-01T00:00:00.000Z";
  const source = JSON.stringify(manifestFor([smoothieItem, foodItem]));
  const manifestSha256 = hashManifestSource(source);
  const manifest = JSON.parse(source);

  function loader(
    pages: Record<string, { props: object; url: string; sizeTabs?: { label: string; pressed: boolean }[]; activeFactsServing?: string | null }>,
    failUrl?: string,
  ) {
    return async (url: string) => {
      if (failUrl && url === failUrl) throw new ExtractionError(`${url}: missing public pageProps`, {
        sourceUrl: url,
        stage: "layout",
        fatal: true,
      });
      if (!(url in pages)) throw new Error(`${url}: HTTP 503`);
      return pages[url];
    };
  }

  it("saves a failed item, keeps validated records, and resumes without refetching them", async () => {
    const berry = pageFor(smoothieItem, [{ servingSize: 20, ...macros({ calories: 100 }) }]);
    const wrap = pageFor(foodItem, [{ servingSize: 1, ...macros({ calories: 410 }) }]);
    const fetched: string[] = [];
    const first = await scrapeCatalog({
      manifest,
      checkpoint: emptyCheckpoint({ manifest, manifestSha256 }),
      loadPage: async (url) => {
        fetched.push(url);
        if (url === foodItem.url) throw new Error(`${url}: HTTP 500`);
        return berry;
      },
    });
    const coverage = buildCoverage(first.checkpoint, manifest);
    expect(coverage.records.filter((row) => row.kind === "menu_item").map(({ id, status }) => [id, status]))
      .toEqual([[smoothieItem.id, "validated"], [foodItem.id, "failed"]]);
    expect(isPublishable(coverage)).toBe(false);
    expect(first.checkpoint.records[smoothieItem.id]).toMatchObject({
      servings: [{ nutrition: { calories: { status: "value", amount: 100 } } }],
    });

    fetched.length = 0;
    const resumed = await scrapeCatalog({
      manifest,
      checkpoint: first.checkpoint,
      resume: true,
      loadPage: async (url) => {
        fetched.push(url);
        return url === foodItem.url ? wrap : berry;
      },
    });
    expect(fetched).toEqual([foodItem.url]);
    const done = buildCoverage(resumed.checkpoint, manifest);
    expect(done.totals.failed).toBe(0);
    expect(done.totals.unattempted).toBe(0);
    expect(isPublishable(done)).toBe(true);
    const catalog = CatalogSchema.parse(buildCatalog(resumed.checkpoint, manifest, { generatedAt }));
    expect(catalog.menuItems.map(({ id }) => id)).toEqual([smoothieItem.id, foodItem.id]);
    expect(catalog.ingredients.map(({ id }) => id)).toEqual(["ingredient:10", "ingredient:11"]);
  });

  it("refuses to resume against a different manifest and stops leftover IDs on a shared failure", async () => {
    expect(() => assertResumeAllowed(emptyCheckpoint({ manifest, manifestSha256 }), {
      manifestSha256: "abc",
    })).toThrow(/manifest SHA-256 does not match/);
    const stopped = await scrapeCatalog({
      manifest,
      checkpoint: emptyCheckpoint({ manifest, manifestSha256 }),
      loadPage: loader({}, smoothieItem.url),
    });
    expect(stopped.stopped).toBe(true);
    const coverage = buildCoverage(stopped.checkpoint, manifest);
    expect(coverage.records.find((row) => row.id === smoothieItem.id)?.status).toBe("unattempted");
    expect(coverage.records.find((row) => row.id === foodItem.id)?.status).toBe("unattempted");
    expect(stopped.checkpoint.stopReason).toMatch(/missing public pageProps/);
  });
});
