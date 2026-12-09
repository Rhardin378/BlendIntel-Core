import { createHash } from "node:crypto";
import { readIngredientRecords } from "./ingredients.js";
import { ExtractionError, PARSER_VERSION, familyFor, readMenuItem } from "./menu-item.js";
import { readPowerEats } from "./power-eats.js";
import { readSmoothie } from "./smoothies.js";
import { readBowl } from "./SmoothieBowls.js";

export { PARSER_VERSION };

export function hashManifestSource(source) {
  return createHash("sha256").update(source).digest("hex");
}

function kindFor(id) {
  return id.startsWith("ingredient:") ? "ingredient" : "menu_item";
}

function sourceUrlFor(row) {
  return row.url ?? row.sourceUrls?.[0] ?? "";
}

function pendingStatus() {
  return { status: "unattempted", stage: null, field: null, reason: null };
}

export function emptyCheckpoint({ manifest, manifestSha256, parserVersion = PARSER_VERSION }) {
  /** @type {Record<string, { status: string, kind: string, sourceUrl: string, stage: string | null, field: string | null, reason: string | null }>} */
  const ids = {};
  for (const row of [...manifest.menuItems, ...manifest.ingredients]) {
    ids[row.id] = { ...pendingStatus(), kind: kindFor(row.id), sourceUrl: sourceUrlFor(row) };
  }
  return {
    schemaVersion: 1,
    parserVersion,
    manifestSha256,
    status: "in_progress",
    stopReason: null,
    ids,
    records: /** @type {Record<string, any>} */ ({}),
  };
}

export function assertResumeAllowed(checkpoint, { manifestSha256, parserVersion = PARSER_VERSION }) {
  if (checkpoint.manifestSha256 !== manifestSha256) {
    throw new Error("Resume refused: manifest SHA-256 does not match this run. A new manifest needs a new run.");
  }
  if (checkpoint.parserVersion !== parserVersion) {
    throw new Error("Resume refused: parser version changed. Start a new run or pass --rerun to re-extract records.");
  }
}

export function readByFamily(page, item) {
  const family = familyFor(item);
  if (family === "smoothie") return readSmoothie(page, item);
  if (family === "bowl") return readBowl(page, item);
  if (family === "food") return readPowerEats(page, item);
  return readMenuItem(page, item, { family });
}

function hasUnpublishedNutrition(record) {
  if (!record.servings?.length) return true;
  return record.servings.some((serving) =>
    Object.values(serving.nutrition).some((field) => field.status === "unpublished"));
}

export function buildCoverage(checkpoint, manifest) {
  const records = [...manifest.menuItems, ...manifest.ingredients].map((row) => {
    const state = checkpoint.ids[row.id] ?? { ...pendingStatus(), kind: kindFor(row.id), sourceUrl: sourceUrlFor(row) };
    return {
      id: row.id,
      kind: state.kind ?? kindFor(row.id),
      sourceUrl: state.sourceUrl || sourceUrlFor(row),
      status: state.status,
      stage: state.stage ?? null,
      field: state.field ?? null,
      reason: state.reason ?? null,
    };
  });
  const count = (status) => records.filter((row) => row.status === status).length;
  return {
    manifestSha256: checkpoint.manifestSha256,
    parserVersion: checkpoint.parserVersion,
    status: checkpoint.status,
    stopReason: checkpoint.stopReason,
    totals: {
      discovered: records.length,
      validated: count("validated"),
      failed: count("failed"),
      unattempted: count("unattempted"),
      unpublishedNutrition: Object.values(checkpoint.records).filter(hasUnpublishedNutrition).length,
    },
    records,
  };
}

export function isPublishable(coverage) {
  return coverage.totals.failed === 0 && coverage.totals.unattempted === 0
    && coverage.totals.validated === coverage.totals.discovered;
}

export function buildCatalog(checkpoint, manifest, { generatedAt }) {
  return {
    schemaVersion: 1,
    generatedAt,
    manifestSha256: checkpoint.manifestSha256,
    menuItems: manifest.menuItems.map((row) => checkpoint.records[row.id]).filter(Boolean),
    ingredients: manifest.ingredients.map((row) => checkpoint.records[row.id]).filter(Boolean),
  };
}

function mark(ids, id, patch) {
  ids[id] = { ...ids[id], ...patch };
}

function failurePatch(error, fallbackStage = "extract") {
  return {
    status: "failed",
    stage: error.stage ?? fallbackStage,
    field: error.field ?? null,
    reason: error.message,
    sourceUrl: error.sourceUrl ?? undefined,
  };
}

function ingestIngredients(page, product, { ids, records, wanted }) {
  const wantedById = new Map(wanted.map((row) => [row.id, row]));
  let extracted;
  try {
    extracted = readIngredientRecords(page, product);
  } catch (error) {
    if (error instanceof ExtractionError && error.fatal) throw error;
    return;
  }
  for (const record of extracted) {
    if (!wantedById.has(record.id) || ids[record.id]?.status === "validated") continue;
    records[record.id] = record;
    mark(ids, record.id, {
      status: "validated",
      stage: null,
      field: null,
      reason: null,
      sourceUrl: record.sourceUrl,
    });
  }
}

function shouldAttempt(status, { resume, rerun }) {
  if (rerun) return true;
  if (status === "validated") return false;
  if (status === "failed") return resume;
  return true;
}

/**
 * @param {{
 *   manifest: { menuItems: any[], ingredients: any[] },
 *   loadPage: (url: string, kind?: string) => Promise<{ props: object, url: string, sizeTabs?: any[], activeFactsServing?: string | null }>,
 *   checkpoint: ReturnType<typeof emptyCheckpoint>,
 *   resume?: boolean,
 *   rerun?: boolean,
 *   onProgress?: (checkpoint: ReturnType<typeof emptyCheckpoint>) => Promise<void> | void,
 * }} options
 */
export async function scrapeCatalog({
  manifest,
  loadPage,
  checkpoint,
  resume = false,
  rerun = false,
  onProgress,
}) {
  const ids = structuredClone(checkpoint.ids);
  const records = { ...checkpoint.records };
  if (rerun) {
    for (const id of Object.keys(ids)) {
      mark(ids, id, pendingStatus());
      delete records[id];
    }
  }

  const snapshot = (status, stopReason = null) => ({
    ...checkpoint,
    status,
    stopReason,
    ids,
    records,
  });

  async function progress(status = "in_progress", stopReason = null) {
    const next = snapshot(status, stopReason);
    await onProgress?.(next);
    return next;
  }

  try {
    for (const item of manifest.menuItems) {
      if (!shouldAttempt(ids[item.id]?.status, { resume, rerun })) continue;
      try {
        const page = await loadPage(item.url, "product");
        const record = readByFamily(page, item);
        records[item.id] = record;
        mark(ids, item.id, {
          status: "validated",
          stage: null,
          field: null,
          reason: null,
          sourceUrl: item.url,
        });
        ingestIngredients(page, item, { ids, records, wanted: manifest.ingredients });
      } catch (error) {
        if (error instanceof ExtractionError && error.fatal) throw error;
        mark(ids, item.id, failurePatch(error, error.stage ?? "load"));
        if (error.sourceUrl) ids[item.id].sourceUrl = error.sourceUrl;
        else ids[item.id].sourceUrl = item.url;
      }
      await progress();
    }

    for (const ingredient of manifest.ingredients) {
      if (!shouldAttempt(ids[ingredient.id]?.status, { resume, rerun })) continue;
      if (ids[ingredient.id]?.status === "validated") continue;
      for (const url of ingredient.sourceUrls ?? []) {
        try {
          const page = await loadPage(url, "product");
          ingestIngredients(page, { url, sourceId: null }, { ids, records, wanted: [ingredient] });
        } catch (error) {
          if (error instanceof ExtractionError && error.fatal) throw error;
        }
        if (ids[ingredient.id]?.status === "validated") break;
      }
      if (ids[ingredient.id]?.status !== "validated") {
        mark(ids, ingredient.id, {
          status: "failed",
          stage: "extract",
          field: null,
          reason: `${sourceUrlFor(ingredient)}: ingredient was not present on sampled source pages`,
          sourceUrl: sourceUrlFor(ingredient),
        });
      }
      await progress();
    }
  } catch (error) {
    const stopped = await progress("stopped", error.message);
    return { checkpoint: stopped, stopped: true };
  }

  const complete = await progress("complete");
  return { checkpoint: complete, stopped: false };
}
