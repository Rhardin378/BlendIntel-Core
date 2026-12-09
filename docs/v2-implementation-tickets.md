# BlendIntel v2 — Implementation tickets

Start with **V2-01**. Each ticket is a reviewable change with a concrete artifact or test to show. The [implementation plan](v2-implementation-plan.md) defines the shared scope and architecture. Use the linked GitHub issues to track implementation and review.

**Review order:** [V2-01](https://github.com/Rhardin378/BlendIntel-Core/issues/8) → [V2-02](https://github.com/Rhardin378/BlendIntel-Core/issues/9) → [V2-03](https://github.com/Rhardin378/BlendIntel-Core/issues/10) → [V2-04](https://github.com/Rhardin378/BlendIntel-Core/issues/11) → [V2-05](https://github.com/Rhardin378/BlendIntel-Core/issues/12) → [V2-06](https://github.com/Rhardin378/BlendIntel-Core/issues/13) → [V2-07](https://github.com/Rhardin378/BlendIntel-Core/issues/14) → [V2-08](https://github.com/Rhardin378/BlendIntel-Core/issues/15) → [V2-09](https://github.com/Rhardin378/BlendIntel-Core/issues/16).

V2-03 can be reviewed while V2-02's live run is in progress. V2-07 can be developed against fixtures after V2-05's response contract is in place; complete the integration review after V2-06. Keep `/search` on v1 until the final ticket.

**Scope:** Every distinct food or drink item discoverable from the public Smoothie King menu being scraped (including smoothies, kids' items, bowls, Power Eats, and any additional category discovered), plus every entry discoverable on the public ingredient listing. The review baseline is the current site's discovered item and ingredient IDs, not old JSON counts. Store-specific availability, unlisted items, and unverified customizations are out of scope.

## Sprint 1 — Crawl, validate, sync, embed

### V2-01 · Inventory the live menu and establish the test harness
**Depends on:** None.

- Use the existing Puppeteer approach, not a second browser stack. Add `puppeteer` and a minimal Vitest runner to `package.json` / `package-lock.json`; make the scraper entry point work under the repo's ESM setup. Add `scrapers/discover.js`, `tests/fixtures/catalog/discovery.json`, and `tests/catalog-discovery.test.ts`.
- Add `.github/workflows/ci.yml` for PRs targeting `main`: run `npm ci`, `npm exec -- tsc --noEmit --incremental false`, and fixture-based `npm test`. Keep Vercel as the build/preview check. PR CI needs no provider credentials and must not run a live scrape, request embeddings, or write to Supabase; the manual refresh workflow belongs in V2-09. Keep repo-wide lint out of the required checks until the existing errors are fixed.
- Enumerate menu categories/item links and ingredient entries, including pages or expandable sections exposed by the listings. Emit `artifacts/catalog/<run-id>/manifest.json` with source URLs, category membership, stable IDs, and discovered counts. Deduplicate by canonical detail URL for menu items; use stable source IDs or anchors where exposed for ingredients. For ingredients without a stable ID, use a normalized name scoped to the listing and fail on ambiguous collisions.
- Remove API-key logging from `scripts/embed.js` and `libs/openai.js` before rerunning any embedding job. If a key has appeared in shared logs, rotate it. Keep raw crawl artifacts out of Git via `.gitignore`; commit only small fixtures.

**Review / done:** The PR shows a GitHub Actions check that passes type-checking and discovery tests without secrets, including duplicate listings and stable IDs across listing order changes. A live manifest lists each source and category with counts and a sample URL/entry, including Power Eats. An empty, unreachable, or unrecognized expected listing fails the run; it doesn't look like a menu deletion. Reviewer signs off on the discovered scope before treating any counts as complete.

### V2-02 · Scrape and normalize all menu items and ingredients
**Depends on:** V2-01.

- Adapt `scrapers/smoothies.js`, `scrapers/SmoothieBowls.js`, and `scrapers/ingredients.js`; add `scrapers/power-eats.js`, `scrapers/menu-item.js` (shared detail extraction), and `scrapers/scrape-catalog.js` (one entry point). Use the manifest to drive extraction; send newly discovered food/drink categories through the shared reader and flag unsupported layouts as extraction failures. Keep `data/scrapedData/*.json` as historical comparison fixtures, not as the fresh source.
- Reuse `schemas/{smoothieSchema,smoothieBowlSchema,powerEatsSchema,ingredientSchema}.ts`; add `schemas/catalogSchema.ts` and `tests/catalog-normalization.test.ts`. Write `artifacts/catalog/<run-id>/catalog.json` and `coverage.json`. Preserve source URL, category, ingredients/allergens as published, and each actual serving label. For size tabs, confirm the active tab and read its corresponding panel. Distinguish published zero, unpublished nutrition, and extraction failure; preserve unavailable nutrition and never synthesize numbers. Don't invent a 40 oz variant or force bowl and Power Eats servings into ounces.
- Add a human review checkpoint. Save validated records as the scraper goes. On a per-record failure, record the manifest ID, source URL, failing field or stage, and reason in `coverage.json` and continue with other records. If a shared layout or source fails and the run can't continue reliably, stop, save progress, and list the unattempted IDs separately. Print the failed IDs and report path so the reviewer can open the source page and either fix the scraper or hand the ID and report to the coding agent.
- Document how to resume against the same manifest: retry failed and unattempted IDs after the fix, keeping previously validated records for unaffected items. Rerun affected records if a shared parser changes. Record confirmed unpublished values as unavailable with source evidence; don't use that status to clear a parsing failure. A partial checkpoint is for review only, not for sync or embedding.
- Keep the checkpoint in the run folder next to the manifest and store the manifest's SHA-256 in it. Resume refuses to continue if the manifest hash doesn't match; a new manifest needs a new run.
- Classify each nutrition field from the structured page data: a value; unpublished, when the nutrition data is present but the field is empty or explicitly not provided (store the source URL and field path as evidence); or failed, when the nutrition data is missing, malformed, or can't be parsed. Failed fields block publishing; unpublished fields are stored as unavailable, never zero.

**Review / done:** Coverage reconciles each discovered ID to a validated record, an explicit failure, or an unattempted record. Publishing requires zero unresolved or unattempted IDs. A record with genuinely unpublished macros is still included and marked unavailable. Demonstrate a failed item leaving a reviewable checkpoint, then resuming successfully after a parser fix without refetching unaffected records. Fixture tests cover hidden tab panels, non-oz servings, missing fields, and real zeros. Spot-check a multi-size smoothie, a kids' item, a bowl, a Power Eats item, and an ingredient against the source. Investigate identical 20/32 values; equality alone doesn't prove a scrape bug.

### V2-03 · Add Supabase schema and hash-synced catalog import
**Depends on:** V2-01; staging verification uses V2-02's snapshot.

- Add `supabase/migrations/001_init.sql`, `libs/db.ts`, `scripts/sync-menu.ts`, `tests/catalog-sync.test.ts`, and `.env.example`. Update `package.json` / `package-lock.json` with `tsx`, `@supabase/supabase-js`, and `sync:menu`.
- Define `menu_items`, `menu_item_servings`, `ingredients`, `modifiers`, and `embeddings`. Key servings uniquely by item and source serving key. Key each embedding to exactly one menu item or ingredient with a real FK. Keep listed standalone ingredients separate from recipes and curated modifier deltas.
- Canonicalize persisted nutrition/catalog payloads before SHA-256 hashing. Upsert a changed item and its servings transactionally; skip identical rows. Compare a dry-run report to staging before writes. Do not infer removals from partial coverage; mark confirmed removals inactive only after reviewing a complete snapshot.

**Review / done:** Apply the migration on staging Supabase. Import a small fixture twice (second run: zero catalog writes); edit one item and verify only that entity changes. On the full reviewed artifact, reconcile DB counts to the manifest. Show a failed import cannot leave one item's metadata and servings out of sync. The ingestion write credential is server-side only and never needed by the phone UI.

### V2-04 · Re-embed the full catalog and verify pgvector coverage
**Depends on:** V2-02 and V2-03.

- Add `scripts/embed-pgvector.ts` and `tests/catalog-embeddings.test.ts`; reuse `libs/openai.ts`. Add `embed:db` in `package.json`. Generate a fresh 512-d `text-embedding-3-small` vector for every active menu item and every listed ingredient in the first v2 run.
- Hash the embedding input, model, dimensions, and text template version separately from the catalog payload. Batch embedding calls, persist each completed batch, and retry missing/stale IDs on rerun. Use exact cosine search in pgvector at current catalog scale.

**Review / done:** Report `expected / current / missing / stale / failed` separately for menu items and ingredients; no missing, stale, or failed IDs before cutover. Spot-check both entity kinds in pgvector. An unchanged rerun makes no embedding requests; changing embedding text re-embeds the affected entity; a failed batch leaves the run incomplete and can be retried. Pinecone doesn't participate in the new sync.

## Sprint 2 — Ship the deterministic API in slices

### V2-05 · Deliver exact lookup and the `/api/recommend` contract
**Depends on:** V2-03.

- Add `src/app/api/recommend/route.ts`, `src/app/types/recommend.ts`, `libs/agents/router.ts`, `libs/agents/tools/sqlLookup.ts`, and `tests/recommend-exact.test.ts`. Use structured responses for results, clarification, no match, and unavailable nutrition.
- Route item and serving lookups directly to SQL. Use 32 oz only as a stated default when it exists and the request omitted a size; an explicitly unavailable size must not silently fall back.

**Review / done:** Exact lookup on a smoothie, bowl, and Power Eats serving matches source-backed fixtures. Tests cover ambiguous names, an unavailable requested size, missing macros, and no LLM or embedding calls on the exact path. Demo the route in staging without changing `/search`.

### V2-06 · Add goal filtering and semantic ranking
**Depends on:** V2-04 and V2-05.

- Add `libs/agents/tools/goalFilter.ts`, `libs/agents/tools/semanticSearch.ts`, `supabase/migrations/002_catalog_search.sql`, and `tests/recommend-goal.test.ts`; extend the router and route. Have server code call the tools. Apply exact macro and published ingredient exclusions to eligible menu servings in SQL **before** limiting the ranked list, then rank eligible item IDs by similarity for soft preferences. Keep ingredient vectors in their own retrieval scope; standalone ingredients must never appear as drink or meal recommendations.

**Review / done:** Tests prove boundary conditions (`under 400` is `< 400`; `40g+` is `>= 40`), ingredient exclusion, and that an eligible item outside the unfiltered top results is still found. An embedding-provider failure falls back to deterministic ordering of eligible results without relaxing constraints. A contradictory query returns no match or clarification. Ingredient vectors are searchable separately in the staging check.

### V2-07 · Add verified modifier deltas and deterministic math
**Depends on:** V2-05; integrate after V2-06.

- Add `supabase/seed/modifiers_curated.json`, `libs/macros.ts`, `libs/agents/tools/customize.ts`, `tests/macros.test.ts`, and `tests/recommend-customize.test.ts`; extend `scripts/sync-menu.ts`, the router, and the route. Record a source and explicit item/serving applicability for every signed delta. Start with a small verified set. A listed ingredient serving alone doesn't establish the delta for a removal or swap.

**Review / done:** A supported modification shows base, signed diffs, and totals for calories, protein, carbs, fat, and sugar. Tests cover exact addition/subtraction, incompatible or repeated changes, negative totals, and an unverified swap/removal returning unsupported with no guessed result. Don't present synthetic test fixtures as live nutrition; without a verifiable delta, the corresponding positive live demo stays blocked.

## Sprint 3 — Turn review examples into a release gate

### V2-08 · Complete the 25-case golden suite
**Depends on:** V2-05, V2-06, V2-07.

- Add `evals/golden-dataset.json` and `evals/recommend.eval.test.ts`; add `npm run eval` in `package.json`. Build on the fixture-based tests in earlier tickets: 8 exact, 7 goal, 7 customize, 3 routing/ambiguity. Use independently checked expected values from versioned fixtures, not values generated by the code under test. Exercise the real routing and tool logic with fixture data and stubbed provider boundaries.
- Extend `.github/workflows/ci.yml` to run `npm run eval` as a PR check.

**Review / done:** `npm test` and all 25 golden cases pass in PR CI without paid APIs or staging credentials. Failures identify the query, expected intent/status, and mismatched numbers or constraints. Include a separate staging smoke for the real SQL/pgvector calls; do not make deterministic CI depend on a live model's ranking. A floor-reported bug gets a regression case before the fix.

## Sprint 4 — Mobile preview and cutover

### V2-09 · Wire the mobile UI, smoke-test, then switch defaults
**Depends on:** V2-04 and V2-08.

- Reuse `src/contexts/SearchContext.tsx`, `src/app/search/SearchPageContent.tsx`, `src/app/search/components/shared/NutritionGrid.tsx`, and `src/app/search/components/results/{ResultCard,TopRecommendation}.tsx`. Add `src/app/search/components/shared/ModifierDiff.tsx` and update `src/app/search/components/states/EmptyState.tsx`. Keep shared search URLs, put the serving and five macros first, and render unavailable as unavailable rather than zero. Render structured data directly; no generated explanation required for this cutover.
- Add `.github/workflows/catalog-refresh.yml` for manual remote scrape/coverage checks and a reviewed staging refresh; document the commands, Supabase setup, and rollback in `README.md`. Run sync and embed on the remote runner with staging secrets and the reviewed artifact, not from a desktop browser or Vercel request. Keep the v1 endpoints through rollout; scope Pinecone client initialization in `libs/pinecone.ts` to legacy requests so builds and v2 routes don't need its credentials.
- **Low priority, after cutover; doesn't block this ticket:** Once the manual refresh works, add a weekly `schedule` trigger to the same workflow. The scheduled run only scrapes, compares against the last approved snapshot, and uploads the manifest, coverage report, and change summary. Syncing and re-embedding stay manual after review. Reduce to every other week if weekly runs rarely find changes.

**Review / done:** In a Vercel preview from a phone, smoke-test exact lookup for a smoothie and a non-smoothie, a goal query, and supported/unsupported customizations. Verify linked searches, readable macro cards, and clear no-result/unavailable states. Record exact and goal response times without claiming an unmeasured SLA. Confirm coverage reports, all 25 evals, lint, and build pass. Show the v2 preview works without Pinecone credentials before switching the default and document redeploying the prior v1 build as rollback.
