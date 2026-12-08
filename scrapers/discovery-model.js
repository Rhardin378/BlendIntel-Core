export const MENU_URL = "https://www.smoothieking.com/menu/";
const SITE = new URL(MENU_URL);

function requireSource(condition, source, message) {
  if (!condition) throw new Error(`${source}: ${message}`);
}

function text(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function sourceId(value) {
  return Number.isSafeInteger(value) ? String(value) : text(value);
}

export function menuUrl(href, base = MENU_URL, { keepQuery = false } = {}) {
  requireSource(text(href), base, "missing menu URL");
  let url;
  try {
    url = new URL(href, base);
  } catch {
    throw new Error(`${base}: invalid menu URL ${href}`);
  }
  if (url.hostname === "smoothieking.com") url.hostname = SITE.hostname;
  requireSource(
    url.origin === SITE.origin && !url.username && !url.password &&
      /^\/menu(?:\/|$)/.test(url.pathname),
    base,
    `unexpected menu URL ${href}`,
  );
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
  url.hash = "";
  if (!keepQuery) url.search = "";
  return url.href;
}

function lastSegment(url) {
  return new URL(url).pathname.split("/").filter(Boolean).at(-1);
}

function byUrl(a, b) {
  return a.url.localeCompare(b.url);
}

function uniqueSorted(values) {
  return [...new Set(values)].sort();
}

export function parsePageProps(raw, source) {
  let props;
  try {
    props = JSON.parse(raw)?.props?.pageProps;
  } catch {
    throw new Error(`${source}: missing or malformed __NEXT_DATA__`);
  }
  requireSource(props && typeof props === "object" && !Array.isArray(props), source, "missing public pageProps");
  return props;
}

export function readMenuIndex(props, source = MENU_URL) {
  requireSource(Array.isArray(props.navGroups) && props.navGroups.length, source, "unrecognized menu index");
  const categories = new Map();
  const families = new Set();
  function optionalRows(rows) {
    requireSource(rows == null || Array.isArray(rows), source, "malformed category list");
    return rows ?? [];
  }
  function add(row) {
    requireSource(row && typeof row === "object", source, "malformed category entry");
    const url = menuUrl(row.href, source);
    const name = text(row.title ?? row.label);
    requireSource(name && url !== source, source, `invalid category at ${url}`);
    const count = row.productCount ?? null;
    requireSource(count === null || (Number.isSafeInteger(count) && count >= 0), source, `invalid published count for ${url}`);
    const existing = categories.get(url);
    requireSource(
      existing?.publishedCount == null || count === null || existing.publishedCount === count,
      source,
      `conflicting published counts for ${url}`,
    );
    categories.set(url, {
      url,
      name: existing?.name ?? name,
      publishedCount: existing?.publishedCount ?? count,
    });
    return url;
  }
  for (const group of props.navGroups) {
    families.add(add(group));
    for (const child of optionalRows(group.items)) add(child);
  }
  for (const row of [
    ...optionalRows(props.featured),
    ...optionalRows(props.smoothieCategories),
    ...optionalRows(props.hubSubcategorySections).flatMap((section) => optionalRows(section?.categories)),
  ]) add(row);

  // The expected families are coverage guards, not the discovery allowlist.
  for (const path of ["smoothies", "smoothies/kids", "bowls", "food", "grab-and-go", "grab-and-go/drinks", "grab-and-go/snacks", "grab-and-go/supplements"]) {
    const url = menuUrl(`${path}/`, MENU_URL);
    requireSource(categories.has(url), source, `missing expected listing ${url}`);
  }
  return { categories: [...categories.values()].sort(byUrl), families: [...families].sort() };
}

export function readListing({
  props,
  cards,
  extraCards = /** @type {{href: string, title?: string}[]} */ ([]),
  url,
}, listing, categories) {
  const sections = props.sections ?? (props.category ? [props.category] : []);
  requireSource(Array.isArray(sections) && sections.length, url, "unrecognized menu listing");
  const categoryUrls = [listing.url, ...categories
    .map((category) => category.url)
    .filter((categoryUrl) => categoryUrl.startsWith(listing.url) && categoryUrl !== listing.url)];
  const rendered = new Map(cards.map((card) => [menuUrl(card.href, url), card]));
  const urlsBySlug = new Map();
  for (const renderedUrl of rendered.keys()) {
    const slug = lastSegment(renderedUrl);
    urlsBySlug.set(slug, [...(urlsBySlug.get(slug) ?? []), renderedUrl]);
  }
  const seen = new Set();
  function membership(sectionUrl) {
    return uniqueSorted([listing.url, sectionUrl]);
  }
  const products = sections.flatMap((section) => {
    requireSource(Array.isArray(section?.products), url, "listing section has no structured products");
    const sectionUrl = categoryUrls.find((candidate) => lastSegment(candidate) === section.slug);
    requireSource(sectionUrl, url, `unrecognized listing section ${section.slug}`);
    return section.products.map((row) => {
      requireSource(row && typeof row === "object", url, "malformed product record");
      const uri = row.uri ? menuUrl(row.uri, url) : null;
      const matches = uri && rendered.has(uri)
        ? [uri]
        : urlsBySlug.get(text(row.slug) || (uri && lastSegment(uri))) ?? [];
      requireSource(matches.length === 1, url, `expected one rendered detail URL for ${row.slug ?? row.title}; found ${matches.length}`);
      const detailUrl = matches[0];
      const name = text(row.title);
      requireSource(name, url, `missing product name for ${detailUrl}`);
      seen.add(detailUrl);
      return { sourceId: sourceId(row.id) || null, name, url: detailUrl, categoryUrls: membership(sectionUrl) };
    });
  });
  const appended = new Set(extraCards.map((card) => menuUrl(card.href, url)));
  for (const [detailUrl, card] of rendered) {
    if (seen.has(detailUrl)) continue;
    requireSource(appended.has(detailUrl), url, `unmatched rendered product ${detailUrl}`);
    const name = text(card.title);
    const sectionUrl = categoryUrls.filter((candidate) => detailUrl.startsWith(candidate)).sort((a, b) => b.length - a.length)[0];
    requireSource(name && sectionUrl, url, `unrecognized appended product ${detailUrl}`);
    products.push({ sourceId: null, name, url: detailUrl, categoryUrls: membership(sectionUrl) });
  }
  requireSource(products.length, url, "expected menu listing is empty");
  return products;
}

export function readIngredients(props, product) {
  const { url } = product;
  const actualId = sourceId(props.smoothie?.id);
  requireSource(
    props.smoothie && (!product.sourceId || product.sourceId === actualId),
    url,
    "product page does not match the listed identity",
  );
  const groups = props.customizerIngredientGroups;
  requireSource(Array.isArray(groups) && groups.length, url, "missing public ingredient listing");
  const fallbackKeys = new Set();
  const ingredients = [];
  for (const group of groups) {
    const membership = { name: text(group?.name), slug: text(group?.slug) };
    requireSource(membership.name && membership.slug && Array.isArray(group.items) && group.items.length, url, "empty or unrecognized ingredient group");
    for (const row of group.items) {
      requireSource(row && typeof row === "object", url, "malformed ingredient record");
      const name = text(row.title);
      const slug = text(row.slug) || null;
      const observedId = sourceId(row.databaseId) || sourceId(row.id);
      // The product customizers are views of the same public ingredient listing.
      const fallback = name.normalize("NFKC").toLowerCase();
      requireSource(name, url, "ingredient is missing a name");
      if (!observedId) {
        requireSource(!fallbackKeys.has(fallback), url, `ambiguous ingredient fallback: ${name}`);
        fallbackKeys.add(fallback);
      }
      ingredients.push({
        id: observedId ? `ingredient:${observedId}` : `ingredient:customizer:${encodeURIComponent(fallback)}`,
        sourceId: observedId || null,
        name,
        slug,
        groups: [membership],
        sourceUrls: [url],
      });
    }
  }
  return ingredients;
}

function mergeProducts(rows) {
  const entries = new Map();
  const urlById = new Map();
  for (const row of rows) {
    const existing = entries.get(row.url);
    requireSource(
      !(row.sourceId && existing?.sourceId && existing.sourceId !== row.sourceId) &&
        !(existing && nameKey(existing) !== nameKey(row)),
      row.url,
      "conflicting product identities at the same detail URL",
    );
    if (row.sourceId) {
      requireSource(!urlById.has(row.sourceId) || urlById.get(row.sourceId) === row.url, row.url, `conflicting detail URL for product ${row.sourceId}`);
      urlById.set(row.sourceId, row.url);
    }
    const id = row.sourceId ?? existing?.sourceId ?? null;
    entries.set(row.url, {
      id: id ? `menu:${id}` : `menu:url:${row.url}`,
      sourceId: id,
      name: existing?.name ?? row.name,
      url: row.url,
      categoryUrls: uniqueSorted([...(existing?.categoryUrls ?? []), ...row.categoryUrls]),
    });
  }
  return [...entries.values()].sort(byUrl);
}

function nameKey(row) {
  return row.name.normalize("NFKC").toLowerCase();
}

function mergeIngredients(rows) {
  /** @type {Map<string, ReturnType<typeof readIngredients>[number]>} */
  const entries = new Map();
  const identifiedNames = new Set(rows.filter((row) => row.sourceId).map(nameKey));
  for (const row of rows) {
    const existing = entries.get(row.id);
    const source = row.sourceUrls[0];
    requireSource(row.sourceId || !identifiedNames.has(nameKey(row)), source, `ambiguous ingredient fallback: ${row.name}`);
    requireSource(!existing || (nameKey(existing) === nameKey(row) && (!existing.slug || !row.slug || existing.slug === row.slug)), source, `conflicting identity for ${row.id}`);
    const groups = new Map([...(existing?.groups ?? []), ...row.groups].map((group) => [`${group.slug}:${group.name}`, group]));
    entries.set(row.id, {
      ...row,
      name: existing?.name ?? row.name,
      slug: existing?.slug ?? row.slug,
      groups: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => group),
      sourceUrls: uniqueSorted([...(existing?.sourceUrls ?? []), ...row.sourceUrls]),
    });
  }
  return [...entries.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export async function collectCatalog({ loadPage, generatedAt = new Date().toISOString() }) {
  const root = await loadPage(MENU_URL);
  const { categories, families } = readMenuIndex(root.props);
  const rows = [];
  const listings = [];
  for (const listing of categories) {
    const pages = new Set();
    const products = [];
    let url = listing.url;
    while (url) {
      requireSource(!pages.has(url) && pages.size < 30, listing.url, `invalid or repeating pagination at ${url}`);
      pages.add(url);
      const snapshot = await loadPage(url, "listing");
      products.push(...readListing(snapshot, listing, categories));
      url = snapshot.nextUrl ? menuUrl(snapshot.nextUrl, snapshot.url, { keepQuery: true }) : null;
      requireSource(!url || menuUrl(url).startsWith(listing.url), listing.url, `unexpected pagination target ${url}`);
    }
    const unique = mergeProducts(products);
    requireSource(listing.publishedCount === null || unique.length === listing.publishedCount, listing.url,
      `published count ${listing.publishedCount} does not match discovered count ${unique.length}`);
    listings.push({ ...listing, pages: [...pages], count: unique.length, sampleUrls: unique.slice(0, 3).map((item) => item.url) });
    rows.push(...products);
  }
  const menuItems = mergeProducts(rows);
  const ingredientRows = [];
  const ingredientListings = [];
  const sampleByUrl = new Map();
  for (const family of families) {
    const sample = menuItems.find((item) => item.categoryUrls.includes(family));
    requireSource(sample, family, "no product available to verify the ingredient catalog");
    const props = sampleByUrl.get(sample.url) ?? (await loadPage(sample.url, "product")).props;
    sampleByUrl.set(sample.url, props);
    const ingredients = readIngredients(props, sample);
    const uniqueIds = uniqueSorted(ingredients.map(({ id }) => id));
    const groups = new Map();
    for (const row of ingredients) {
      const group = row.groups[0];
      const key = `${group.slug}:${group.name}`;
      if (!groups.has(key)) groups.set(key, { ...group, ids: new Set() });
      groups.get(key).ids.add(row.id);
    }
    ingredientRows.push(...ingredients);
    ingredientListings.push({
      familyUrl: family,
      url: sample.url,
      count: uniqueIds.length,
      groups: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
        .map(([, { name, slug, ids }]) => ({ name, slug, count: ids.size })),
      ids: uniqueIds,
    });
  }
  const ingredients = mergeIngredients(ingredientRows);
  return {
    schemaVersion: 1,
    generatedAt,
    menuUrl: MENU_URL,
    totals: { menuItems: menuItems.length, ingredients: ingredients.length },
    listings,
    ingredientListings: ingredientListings.map(({ ids, ...source }) => {
      const observed = new Set(ids);
      return { ...source, missingComparedToUnion: ingredients.filter(({ id }) => !observed.has(id)).map(({ id }) => id) };
    }),
    menuItems,
    ingredients,
  };
}
