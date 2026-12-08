import { mkdir, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";
import { collectCatalog, menuUrl, parsePageProps } from "./discovery-model.js";

const TIMEOUT = 15_000;
const PRODUCT_LINK = 'main a[class*="_productCard__"][href]';
const LOAD_MORE = /^(load|show|view)\s+more(?:\s+(?:items|products|smoothies|results))?$/i;

async function snapshot(page) {
  return page.evaluate((selector) => ({
    raw: document.getElementById("__NEXT_DATA__")?.textContent ?? "",
    cards: [...document.querySelectorAll(selector)].map((link) => ({
      href: link.href,
      title: link.querySelector("h2, h3, h4")?.textContent ||
        link.getAttribute("aria-label") || link.textContent,
    })),
    nextUrl: document.querySelector('link[rel="next"], main a[rel="next"]')?.href
      ?? [...document.querySelectorAll("main a[href]")].find((link) =>
        /^next page$/i.test(link.getAttribute("aria-label") || link.textContent.trim()),
      )?.href,
  }), PRODUCT_LINK);
}

async function loadPage(page, url, kind) {
  try {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: TIMEOUT });
    if (!response?.ok()) throw new Error(`HTTP ${response?.status() ?? "unknown"}`);
    const finalUrl = menuUrl(page.url(), url, { keepQuery: true });
    const first = await snapshot(page);
    const props = parsePageProps(first.raw, finalUrl);
    const cards = new Map(first.cards.map((card) => [card.href, card]));
    const extraCards = [];
    let nextUrl = first.nextUrl;
    if (kind === "listing") {
      for (let clicks = 0; ; clicks++) {
        const handle = (await page.evaluateHandle(({ pattern, flags }) =>
          [...document.querySelectorAll("main button")].find((button) =>
            !button.disabled && button.getAttribute("aria-disabled") !== "true" &&
            button.getClientRects().length > 0 &&
            new RegExp(pattern, flags).test((button.getAttribute("aria-label") || button.textContent).trim()),
          ) ?? null, { pattern: LOAD_MORE.source, flags: LOAD_MORE.flags })).asElement();
        if (!handle) break;
        try {
          if (clicks === 30) throw new Error("load-more limit exceeded");
          await handle.click();
          await page.waitForFunction(
            (selector, previous) => [...document.querySelectorAll(selector)].some((link) => !previous.includes(link.href)),
            { timeout: TIMEOUT },
            PRODUCT_LINK,
            [...cards.keys()],
          );
          const current = await snapshot(page);
          for (const card of current.cards) {
            if (!cards.has(card.href)) extraCards.push(card);
            cards.set(card.href, card);
          }
          nextUrl = current.nextUrl;
        } finally {
          await handle.dispose();
        }
      }
    }
    return { props, url: finalUrl, cards: [...cards.values()], extraCards, nextUrl };
  } catch (error) {
    throw new Error(`${url}: ${error.message}`, { cause: error });
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--no-sandbox")) {
    throw new Error("Usage: npm run catalog:discover [-- --no-sandbox]");
  }
  const browser = await puppeteer.launch({
    headless: "shell",
    timeout: TIMEOUT,
    args: args.includes("--no-sandbox") ? ["--no-sandbox", "--disable-setuid-sandbox"] : [],
  });
  let manifest;
  try {
    const page = await browser.newPage();
    manifest = await collectCatalog({ loadPage: (url, kind) => loadPage(page, url, kind) });
  } finally {
    await browser.close();
  }
  const runId = manifest.generatedAt.replaceAll(":", "-");
  const directory = new URL(`../artifacts/catalog/${runId}/`, import.meta.url);
  const output = new URL("manifest.json", directory);
  const temporary = new URL("manifest.tmp", directory);
  await mkdir(directory, { recursive: true });
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`);
  await rename(temporary, output);
  for (const source of manifest.listings) {
    console.log(`${source.name}: ${source.count} (${source.url}) — ${source.sampleUrls[0]}`);
  }
  for (const source of manifest.ingredientListings) {
    console.log(`Ingredients: ${source.count} (${source.url}); ${source.missingComparedToUnion.length} absent from this source`);
  }
  console.log(`Manifest: ${manifest.totals.menuItems} menu items, ${manifest.totals.ingredients} ingredients → ${fileURLToPath(output)}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
