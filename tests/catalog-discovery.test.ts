import { describe, expect, it } from "vitest";
import {
  collectCatalog,
  MENU_URL,
  menuUrl,
  parsePageProps,
  readListing,
  readMenuIndex,
} from "../scrapers/discovery-model.js";
import fixtures from "./fixtures/catalog/discovery.json";

type CatalogFixture = typeof fixtures;
type Cards = { href: string; title: string }[];

const generatedAt = "2026-01-01T00:00:00.000Z";
const food = menuUrl("/menu/food/");
const kids = menuUrl("/menu/smoothies/kids/");
const berryBowl = menuUrl("/menu/bowls/berry-bowl/");

function fixtureLoader(data = structuredClone(fixtures)) {
  return async (url: string, kind?: string) => {
    const path = new URL(url).pathname;
    if (url === MENU_URL) return { url, props: data.index, cards: [] as Cards };
    if (kind === "product") {
      const product = data.sections.flatMap((section) => section.products)
        .find((row) => menuUrl(row.card, menuUrl(data.sections.find((s) => s.products.includes(row))!.url)) === url);
      if (!product) throw new Error(`${url}: missing fixture product`);
      return {
        url,
        props: { smoothie: { id: product.id }, customizerIngredientGroups: data.ingredientGroups },
        cards: [] as Cards,
      };
    }
    const children = data.sections.filter((section) => section.url.startsWith(path));
    const cards = children.flatMap((section) => section.products.map((row) => ({
      href: menuUrl(row.card, menuUrl(section.url)),
      title: row.title,
    })));
    const props = children.length === 1 ? { category: children[0] } : { sections: children };
    return { url, props, cards };
  };
}

function discover(data?: CatalogFixture) {
  return collectCatalog({ loadPage: fixtureLoader(data), generatedAt });
}

describe("catalog discovery", () => {
  it("uses rendered URLs, stable IDs, and all observed category and ingredient memberships", async () => {
    const result = await discover();
    expect(result.totals).toEqual({ menuItems: 7, ingredients: 2 });
    expect(result.menuItems.find(({ sourceId }) => sourceId === "p-kids")).toMatchObject({
      id: "menu:p-kids",
      url: menuUrl("kiwi-blend/", kids),
      categoryUrls: [menuUrl("/menu/smoothies/"), menuUrl("/menu/smoothies/be-well/"), kids],
    });
    expect(result.ingredientListings).toHaveLength(4);
    expect(result.ingredientListings.every(({ missingComparedToUnion }) => !missingComparedToUnion.length)).toBe(true);
    expect(result.ingredients.find(({ id }) => id === "ingredient:10")?.groups.map(({ slug }) => slug))
      .toEqual(["add-ons", "fruit"]);
  });

  it("returns the same manifest when listings, ingredients and navigation are reordered", async () => {
    const data = structuredClone(fixtures);
    data.index.navGroups.reverse();
    data.index.navGroups.forEach(({ items }) => items?.reverse());
    data.sections.reverse().forEach(({ products }) => products.reverse());
    data.ingredientGroups.reverse().forEach(({ items }) => items.reverse());
    expect(await discover(data)).toEqual(await discover());
  });

  it("visits a newly published category and samples its ingredient listing", async () => {
    const data = structuredClone(fixtures);
    const url = "/menu/seasonal/";
    data.index.navGroups.push({ label: "Seasonal", href: url });
    data.sections.push({
      url,
      slug: "seasonal",
      products: [{ id: "p-seasonal", title: "Seasonal Bowl", slug: "new", uri: `${url}new/`, card: "new/" }],
    });
    const result = await discover(data);
    expect(result.listings).toContainEqual(expect.objectContaining({ url: menuUrl(url), count: 1 }));
    expect(result.ingredientListings).toContainEqual(expect.objectContaining({ familyUrl: menuUrl(url) }));
  });

  it("follows linked pagination and reconciles the aggregated listing count", async () => {
    const data = structuredClone(fixtures);
    data.index.featured[0].productCount = 2;
    const load = fixtureLoader(data);
    const next = new URL("?page=2", food).href;
    const result = await collectCatalog({
      generatedAt,
      loadPage: async (url: string, kind?: string) => {
        if (url === next) return {
          url,
          props: { category: { slug: "food", products: [
            { id: "p-wrap", title: "Veggie Wrap", slug: "wrap", uri: "wrap/" },
          ] } },
          cards: [{ href: "wrap/", title: "Veggie Wrap" }],
        };
        const page = await load(url, kind);
        return url === food ? { ...page, nextUrl: "?page=2" } : page;
      },
    });
    expect(result.listings.find(({ url }) => url === food)).toMatchObject({ count: 2, pages: [food, next] });
  });

  it("includes a new card after load-more and gives a missing ID a URL fallback", async () => {
    const options = readMenuIndex(fixtures.index).categories;
    const listing = options.find(({ url }) => url === food)!;
    const initial = await fixtureLoader()(food, "listing");
    const extraCards = [{ href: "wrap/", title: "Veggie Wrap" }];
    const records = readListing({ ...initial, cards: [...initial.cards, ...extraCards], extraCards }, listing, options);
    expect(records).toContainEqual({ sourceId: null, name: "Veggie Wrap", url: menuUrl("wrap/", food), categoryUrls: [food] });
  });

  it("reports ingredient differences across source samples and keeps their union", async () => {
    const load = fixtureLoader();
    const result = await collectCatalog({
      generatedAt,
      loadPage: async (url: string, kind?: string) => url === berryBowl ? {
        url,
        props: { smoothie: { id: "p-bowl" }, customizerIngredientGroups: [fixtures.ingredientGroups[0]] },
        cards: [],
      } : load(url, kind),
    });
    expect(result.totals.ingredients).toBe(2);
    expect(result.ingredientListings.find(({ url }) => url === berryBowl)?.missingComparedToUnion)
      .toEqual(["ingredient:11"]);
  });

  it("rejects a missing category, malformed payload, and a count mismatch", async () => {
    const absent = structuredClone(fixtures);
    absent.index.navGroups = absent.index.navGroups.filter(({ label }) => label !== "Food");
    absent.index.featured = absent.index.featured.filter(({ title }) => title !== "Food");
    await expect(discover(absent)).rejects.toThrow("missing expected listing");
    expect(() => parsePageProps("{", food)).toThrow(`${food}: missing or malformed __NEXT_DATA__`);
    const short = structuredClone(fixtures);
    short.index.featured[0].productCount = 2;
    await expect(discover(short)).rejects.toThrow(`${food}: published count 2 does not match discovered count 1`);
  });

  it("fails on unreachable, empty, unrecognized, or unmatched listings", async () => {
    const load = fixtureLoader();
    for (const [props, message] of [
      [{ category: { slug: "food", products: [] } }, "expected menu listing is empty"],
      [{ searchProducts: [] }, "unrecognized menu listing"],
      [{ category: { slug: "food", products: [null] } }, "malformed product record"],
      [fixtures.sections[3], "unrecognized menu listing"],
    ] as const) {
      await expect(collectCatalog({
        loadPage: async (url: string, kind?: string) => url === food ? { url, props, cards: [] } : load(url, kind),
      })).rejects.toThrow(`${food}: ${message}`);
    }
    await expect(collectCatalog({
      loadPage: async (url: string, kind?: string) => {
        if (url === food) throw new Error(`${url}: HTTP 503`);
        return load(url, kind);
      },
    })).rejects.toThrow(`${food}: HTTP 503`);
    await expect(collectCatalog({
      loadPage: async (url: string, kind?: string) => {
        const page = await load(url, kind);
        return url === food ? { ...page, cards: [] } : page;
      },
    })).rejects.toThrow(`${food}: expected one rendered detail URL`);
  });

  it("rejects conflicting product identities and ambiguous ingredient fallbacks", async () => {
    const conflict = structuredClone(fixtures);
    conflict.sections[1].products[0].id = "p-other";
    await expect(discover(conflict)).rejects.toThrow("conflicting product identities");
    const load = fixtureLoader();
    await expect(collectCatalog({
      loadPage: async (url: string, kind?: string) => url === berryBowl ? {
        url,
        props: { smoothie: { id: "p-bowl" }, customizerIngredientGroups: [{ name: "Fruit", slug: "fruit", items: [
          { title: "Ｋｉｗｉ" }, { title: "Kiwi" },
        ] }] },
        cards: [],
      } : load(url, kind),
    })).rejects.toThrow(`${berryBowl}: ambiguous ingredient fallback`);
  });

  it("keeps pagination scoped to this site and menu", () => {
    expect(menuUrl("?page=2#list", food, { keepQuery: true })).toBe(`${food}?page=2`);
    expect(() => menuUrl("https://example.com/menu/food/", food)).toThrow("unexpected menu URL");
  });
});
