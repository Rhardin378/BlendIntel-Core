import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import puppeteer from "puppeteer";
import { parsePageProps } from "./discovery-model.js";
import {
  PARSER_VERSION,
  assertResumeAllowed,
  buildCatalog,
  buildCoverage,
  emptyCheckpoint,
  hashManifestSource,
  isPublishable,
  scrapeCatalog,
} from "./scrape-model.js";

const TIMEOUT = 15_000;

function usage() {
  return "Usage: npm run catalog:scrape -- <manifest.json> [--resume] [--rerun] [--no-sandbox]";
}

async function writeJson(path, value) {
  const temporary = `${path}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporary, path);
}

async function snapshot(page) {
  return page.evaluate(() => ({
    raw: document.getElementById("__NEXT_DATA__")?.textContent ?? "",
    sizeTabs: [...document.querySelectorAll('button[class*="sizeButton"]')].map((button) => ({
      label: button.textContent,
      pressed: button.getAttribute("aria-pressed") === "true",
    })),
    activeFactsServing: [...document.querySelectorAll('[class*="factsValue"]')]
      .map((node) => node.textContent?.trim() ?? "")
      .find((value) => /\d+\s*(?:fl\s*)?oz/i.test(value))
      ?? [...document.querySelectorAll('[class*="factsValue"]')]
        .map((node) => node.textContent?.trim() ?? "")
        .find((value) => /\d/.test(value))
      ?? null,
  }));
}

async function loadProduct(page, url) {
  try {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: TIMEOUT });
    if (!response?.ok()) throw new Error(`HTTP ${response?.status() ?? "unknown"}`);
    const view = await snapshot(page);
    return {
      url: page.url(),
      props: parsePageProps(view.raw, url),
      sizeTabs: view.sizeTabs,
      activeFactsServing: view.activeFactsServing,
    };
  } catch (error) {
    throw new Error(`${url}: ${error.message}`, { cause: error });
  }
}

function failedIds(coverage) {
  return coverage.records.filter((row) => row.status === "failed");
}

function unattemptedIds(coverage) {
  return coverage.records.filter((row) => row.status === "unattempted");
}

function printReview(coverage, reportPath) {
  const failed = failedIds(coverage);
  const unattempted = unattemptedIds(coverage);
  console.log(`Coverage: ${coverage.totals.validated} validated, ${coverage.totals.failed} failed, ${coverage.totals.unattempted} unattempted → ${reportPath}`);
  if (failed.length) {
    console.log("Failed IDs:");
    for (const row of failed) {
      console.log(`- ${row.id} (${row.sourceUrl}) ${row.stage ?? "extract"}: ${row.reason}`);
    }
  }
  if (unattempted.length) {
    console.log(`Unattempted IDs: ${unattempted.map((row) => row.id).join(", ")}`);
  }
  if (failed.length || unattempted.length) {
    console.log("Open the source URL, then fix the parser or hand the ID and coverage report to the coding agent.");
    console.log(`Resume the same manifest with: npm run catalog:scrape -- ${process.argv[2]} --resume`);
  }
}

async function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const flags = new Set(args.filter((arg) => arg.startsWith("--")));
  const positionals = args.filter((arg) => !arg.startsWith("--"));
  const allowed = new Set(["--resume", "--rerun", "--no-sandbox"]);
  if (positionals.length !== 1 || [...flags].some((flag) => !allowed.has(flag))) {
    throw new Error(usage());
  }
  const manifestPath = resolve(positionals[0]);
  const source = await readFile(manifestPath, "utf8");
  const manifestSha256 = hashManifestSource(source);
  const manifest = JSON.parse(source);
  const directory = dirname(manifestPath);
  const checkpointPath = resolve(directory, "checkpoint.json");
  const coveragePath = resolve(directory, "coverage.json");
  const catalogPath = resolve(directory, "catalog.json");
  const resume = flags.has("--resume") || flags.has("--rerun");
  const rerun = flags.has("--rerun");

  let checkpoint;
  try {
    checkpoint = JSON.parse(await readFile(checkpointPath, "utf8"));
    assertResumeAllowed(checkpoint, { manifestSha256, parserVersion: PARSER_VERSION });
    if (!resume && checkpoint.status !== "complete") {
      throw new Error(`Checkpoint exists at ${checkpointPath}. Pass --resume to continue this manifest.`);
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (resume) throw new Error(`No checkpoint to resume at ${checkpointPath}`);
    checkpoint = emptyCheckpoint({ manifest, manifestSha256 });
  }

  const browser = await puppeteer.launch({
    headless: "shell",
    timeout: TIMEOUT,
    args: flags.has("--no-sandbox") ? ["--no-sandbox", "--disable-setuid-sandbox"] : [],
  });
  let result;
  try {
    const page = await browser.newPage();
    result = await scrapeCatalog({
      manifest,
      checkpoint,
      resume,
      rerun,
      loadPage: (url) => loadProduct(page, url),
      onProgress: async (next) => {
        await mkdir(directory, { recursive: true });
        await writeJson(checkpointPath, next);
      },
    });
  } finally {
    await browser.close();
  }

  const coverage = buildCoverage(result.checkpoint, manifest);
  await writeJson(coveragePath, coverage);
  printReview(coverage, coveragePath);
  if (result.stopped) {
    console.log(`Stopped: ${result.checkpoint.stopReason}`);
    process.exitCode = 1;
    return;
  }
  if (!isPublishable(coverage)) {
    console.log("Partial checkpoint is for review only, not for sync or embedding.");
    process.exitCode = 1;
    return;
  }
  const catalog = buildCatalog(result.checkpoint, manifest, {
    generatedAt: new Date().toISOString(),
  });
  await writeJson(catalogPath, catalog);
  console.log(`Catalog: ${catalog.menuItems.length} menu items, ${catalog.ingredients.length} ingredients → ${catalogPath}`);
  console.log(`Manifest SHA-256: ${manifestSha256.slice(0, 12)}… parser ${PARSER_VERSION}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
