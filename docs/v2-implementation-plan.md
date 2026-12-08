# BlendIntel v2 — Implementation Plan

**Goal:** Refactor BlendIntel into a multi-tool nutrition & recommendation system: Supabase Postgres ledger, deterministic macro math, intent router, golden eval suite, fast mobile counter UI.

**Timebox:** 6–10 hours for the first implementation pass. Full catalog coverage is a release gate, not a timebox shortcut.

**Workflow:** Build and review from Cursor mobile against cloud staging; run the scraper and refresh jobs remotely.

**Start here:** [Implementation tickets](v2-implementation-tickets.md). Start with **V2-01** (inventory and tests); keep `/search` on v1 until the catalog, eval, and preview gates pass.

---

## Locked decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Data store | **Supabase Postgres + pgvector** | Corporate-shaped SoR; remote-only (no local Postgres) |
| Catalog | **Fresh scrape + fresh embeddings for all publicly listed menu items and ingredients** | Live discovery, not v1 fixture counts, defines coverage |
| Modifiers | **Small set of verified deltas** | Ingredient serving nutrition does not establish a swap or removal delta |
| Servings | **Preserve each published serving** | Includes 12/20/32/44 oz where listed, and non-oz bowl and Power Eats servings |
| Pinecone | **Drop from v2 hot path** | Simplify ops; semantic via pgvector |
| LLM role | **Embeddings for soft ranking; no generative call required for cutover** | Server routes and calls the tools; structured cards render deterministic numbers |
| Agents | **Intent router + tools** (not agent swarm) | Latency + auditability |
| Floor workflow | Cloud Supabase + checked-in SQL + remote refresh workflow | No desktop database or scraper required |

---

## Audit summary (v1 → v2)

### Keep (reuse)

| Asset | Path | Use in v2 |
|-------|------|-----------|
| Existing scrapers | [`scrapers/smoothies.js`](../scrapers/smoothies.js), [`scrapers/SmoothieBowls.js`](../scrapers/SmoothieBowls.js), [`scrapers/ingredients.js`](../scrapers/ingredients.js) | Reuse detail extraction; add live discovery and Power Eats extraction |
| Existing JSON | [`data/scrapedData/`](../data/scrapedData/) | Historical comparison fixtures, not the fresh catalog or proof of a modifier delta |
| Zod shapes | [`schemas/smoothieSchema.ts`](../schemas/smoothieSchema.ts) | Validate scrape → DB rows |
| Macro UI | [`NutritionGrid.tsx`](../src/app/search/components/shared/NutritionGrid.tsx), [`ResultCard.tsx`](../src/app/search/components/results/ResultCard.tsx), [`TopRecommendation.tsx`](../src/app/search/components/results/TopRecommendation.tsx) | Counter cards (+ sugar) |
| Types seed | [`menuItem.ts`](../src/app/types/menuItem.ts) | Extend for modifiers / breakdown |
| Search shell | [`SearchContext.tsx`](../src/contexts/SearchContext.tsx), layout components | Wire to new `/api/recommend` |
| OpenAI embed helper | [`libs/openai.ts`](../libs/openai.ts) | Query + document embeddings for pgvector |

### Refactor

| Asset | Change |
|-------|--------|
| [`nutritionSearchRerank/route.ts`](../src/app/api/nutritionSearchRerank/route.ts) | Move the UI to the new router + tools after preview sign-off; retain v1 for rollback |
| [`embed.js`](../scripts/embed.js) / upload scripts | Become Supabase sync + embed upsert |
| Upload sanitize logic | Move into typed DB writers; persist each serving in `menu_item_servings` |

### Deprecate after cutover

| Asset | Why |
|-------|-----|
| Pinecone as a dependency for the v2 path | No credentials required to run v2; keep the v1 endpoints and client through rollout |
| [`/api/nutritionSearch`](../src/app/api/nutritionSearch/route.ts) | Superseded for the main UI by the recommend API |
| Treating baked scrape as only nutrition story | Keep scrapes as **base** rows; modifiers live in curated table |

### Explicit non-goals (timebox)

- Full Playwright scrape of live customization panels  
- Perfect milk remove/swap without SK official feed  
- Store-specific menus and verified customization for every item (all public menu items are still scraped, embedded, and eligible for base lookup)
- Local Docker Postgres  
- True multi-agent swarm / LangGraph  

---

## Architecture (target)

```mermaid
flowchart TD
  User[MobileCounterUI] --> API["POST /api/recommend"]
  API --> Router[IntentRouter]
  Router -->|A_exact| SQL[DeterministicSQLTool]
  Router -->|B_goal| Hybrid[FilterThenRankEligibleServings]
  Hybrid --> SQL
  Router -->|C_customize| Calc[BasePlusDeltaMath]
  SQL --> DB[(SupabasePostgres)]
  Calc --> DB
  Hybrid --> Vec[pgvectorEmbeddings]
  Vec --> DB
  SQL --> Cards[StructuredMacroCards]
  Calc --> Cards
  Cards --> User
```

**Invariant:** Every calorie/protein/carb/fat/sugar on screen comes from SQL/TS. Missing nutrition stays unavailable. Ingredient vectors are searchable separately and never compete with menu items in recommendations.

---

## Sprint 1 — Schema & deterministic scraper + hash sync

**First-pass budget:** 4.5h. Inventory the live source first; report extraction gaps before committing to a cutover date.

### Create

| Path | Purpose |
|------|---------|
| `supabase/migrations/001_init.sql` | Catalog tables, constraints, and `vector` extension |
| `scrapers/discover.js`, `scrapers/scrape-catalog.js` | Live inventory, extraction, and coverage reports |
| `scripts/sync-menu.ts` | Load reviewed snapshot → hash → upsert changed rows only |
| `scripts/embed-pgvector.ts` | Embed every active menu item and every listed ingredient into `embeddings` |
| `libs/db.ts` | Supabase JS client (service role for sync; anon/server for API) |
| `.env.example` | `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `OPENAI_API_KEY` |

### Modify

| Path | Change |
|------|--------|
| [`package.json`](../package.json) | Add Puppeteer, Vitest, `@supabase/supabase-js`, `tsx`; expose test, sync, and embed commands |
| [`scrapers/`](../scrapers/) | Reuse smoothie, bowl, and ingredient extraction; add Power Eats and shared menu detail handling; write staging artifacts |
| [`schemas/`](../schemas/) | Reuse source schemas; validate canonical records with published servings and explicit missing values |

### Schema (normalized)

```text
menu_items(id, source_url, name, category, description, ingredients, allergens,
           active, payload_hash)

menu_item_servings(id, menu_item_id FK, serving_key, serving_label, size_oz nullable,
                   calories, protein_g, carbs_g, fat_g, sugar_g, fiber_g, ...)

ingredients(id, source_url, name, serving_label, nutrition, allergens, active, payload_hash)

modifiers(id, name, kind, menu_item_serving_id FK, verified_source,
          delta_calories, delta_protein_g, delta_carbs_g, delta_fat_g, delta_sugar_g,
          payload_hash)

embeddings(id, menu_item_id nullable FK, ingredient_id nullable FK,
           embedding vector(512), model, content_hash)
```

Each vector belongs to exactly one item or ingredient. Use exact cosine search at this catalog size; no approximate vector index for the first release.

### Hash sync

- Hash canonical source-backed payloads; upsert one item and its servings transactionally only when changed. Report `inserted / updated / unchanged`.
- Hash the embedding input and model configuration separately. On the first v2 run, embed all active records; reruns only fill missing or stale vectors. Report coverage by entity type.

### Edge cases

- Deduplicate by stable source identity, not display name or array position.
- Distinguish legitimately unpublished macros from extraction errors; retain the record in both the audit and catalog when confirmed unpublished.
- Verify that nutrition came from the selected size panel; investigate identical values without assuming they're wrong.
- A partial scrape must not deactivate prior items or qualify for publication.

### Definition of Done

- [ ] `001_init.sql` applied on cloud Supabase  
- [ ] Reviewed live manifest reconciles all menu and ingredient IDs without unresolved extraction failures
- [ ] `npm run sync:menu` imports menu items, servings, and ingredients idempotently
- [ ] `npm run embed:db` produces a current vector for every active item and ingredient
- [ ] No Pinecone required for sync path  
- [ ] README snippet: env vars + “run SQL once in dashboard”

---

## Sprint 2 — Intent router & deterministic SQL/TS tools

**First-pass budget:** 2.5h

### Create

| Path | Purpose |
|------|---------|
| `src/app/api/recommend/route.ts` | Single entry: validate → route → invoke typed server-side tools |
| `libs/agents/router.ts` | Deterministic classification → `exact` \| `goal` \| `customize`, or clarify |
| `libs/agents/tools/sqlLookup.ts` | Exact name/size → row macros |
| `libs/agents/tools/goalFilter.ts` | SQL filters (kcal max, protein min, allergen/ingredient exclusions) |
| `libs/agents/tools/semanticSearch.ts` | Embed soft preferences → rank eligible menu item IDs in pgvector |
| `libs/agents/tools/customize.ts` | Load base size + apply `libs/macros.ts` deltas; return breakdown |
| `src/app/types/recommend.ts` | Request/response: intent, candidates, `macroBreakdown`, `modifierDiffs` |
| `libs/macros.ts`, `supabase/seed/modifiers_curated.json` | Pure signed-delta arithmetic and source-verified modifier records |

Leave the v1 route and UI in place until Sprint 4.

### Tool contracts

- **A — Exact:** Parse item and serving → `menu_item_servings`, no model call.
- **B — Goal:** Apply hard limits and ingredient exclusions to eligible servings in SQL, then rank those IDs by soft similarity before taking top K.
- **C — Customize:** Base macros + sum of modifier deltas; response includes `lines: [{label, delta_*}]` and `total_*`.

### Edge cases

- Omitted size → state the 32 oz default where offered; an explicit unavailable size never silently falls back
- Conflicting constraints (impossible) → empty set + explicit reason (no hallucinated drink)  
- Unknown modifier slug → error tool result, don’t invent delta  
- Router misfile → tools still return structured errors; eval catches

### Definition of Done

- [ ] `/api/recommend` returns structured macros for A/B/C  
- [ ] Unit tests on `libs/macros.ts` (pure) pass  
- [ ] Numeric fields come exclusively from source data and deterministic code
- [ ] Goal queries filter in SQL before semantic ranking and limiting
- [ ] Exact lookup makes no model calls; measure latency on preview

---

## Sprint 3 — Golden dataset & automated eval suite

**First-pass budget:** 1.5h

### Create

| Path | Purpose |
|------|---------|
| `evals/golden-dataset.json` | 25 counter queries |
| `evals/recommend.eval.test.ts` | In-process Vitest suite with fixed expectations and provider boundaries stubbed; separate staging smoke |

### Modify

| Path | Change |
|------|--------|
| [`package.json`](../package.json) | `vitest`, script `eval` / `test` |

### Golden set mix (25)

| Bucket | Count | Assert |
|--------|-------|--------|
| Exact calorie/protein for named + size | 8 | `total_*` matches independently checked fixture values |
| Goal constraints | 7 | All returned rows satisfy filters |
| Modifier add / swap / remove | 7 | Totals == base + curated deltas |
| Router precision | 3 | Expected intent label |

### Edge cases in golden

- “No banana” exclusion  
- Under 400 kcal + 40g+ protein  
- Enhancer add on 32oz  
- Sweetener remove (negative delta)  
- Impossible filter → zero results OK  

### Definition of Done

- [ ] `npm run eval` runs 25 cases  
- [ ] Macro equality tests use deterministic tools only  
- [ ] Failures print expected vs actual + query id  
- [ ] Doc note: add golden case when fixing a floor bug (FDE loop)

---

## Sprint 4 — Mobile counter UI polish & Vercel deploy check

**First-pass budget:** 1.5h

### Create / modify

| Path | Purpose |
|------|---------|
| Extend [`NutritionGrid.tsx`](../src/app/search/components/shared/NutritionGrid.tsx) | Display calories, protein, carbs, fat, and sugar |
| `src/app/search/components/shared/ModifierDiff.tsx` | Show `+/-` macro lines for verified customizations |
| [`SearchPageContent.tsx`](../src/app/search/SearchPageContent.tsx), [`SearchContext.tsx`](../src/contexts/SearchContext.tsx) | Keep input thumb-friendly and linkable; wire to `/api/recommend` |
| [`EmptyState.tsx`](../src/app/search/components/states/EmptyState.tsx) | Counter-style chips (exact / goal / customize examples) |
| `.github/workflows/catalog-refresh.yml`, [`README.md`](../README.md) | Remote refresh, staging environment, preview, and rollback |

### Edge cases

- Keep structured cards first; no generated explanation required.
- Offline or failed lookup: show a clear, user-facing error, never internal tool details or fake numbers.

### Definition of Done

- [ ] Mobile viewport: query → macro card visible without hunting  
- [ ] Modifier diffs visible for intent C  
- [ ] Vercel preview builds with Supabase env  
- [ ] Phone smoke covers smoothie + non-smoothie lookups, goal filtering, and supported/unsupported customizations
- [ ] Catalog coverage and eval gates pass; v2 preview works without Pinecone credentials before cutover

---

## Mobile / FDE workflow (cross-cutting)

| Activity | Where |
|----------|--------|
| Apply checked-in SQL migrations | Hosted Supabase SQL editor |
| Day-to-day code | Cursor mobile against remote preview/dev |
| Scrape / sync / embed | Remote workflow; review coverage before publishing |
| `npm run eval` | After any router/macro change |
| Demo | Vercel preview on phone |

**Resume-ready outcomes (after ship):** deterministic macro ledger, intent-routed tools, golden eval, mobile counter UX—not “added Supabase.”

---

## Suggested hour box

| Sprint | Hours |
|--------|-------|
| 1 Live inventory + scrape + schema + sync + embed | 4.5 |
| 2 Router + tools + verified deltas | 2.5 |
| 3 Golden eval | 1.5 |
| 4 Mobile UI + remote workflow + preview smoke | 1.5 |
| **Total** | **10h first-pass target** |

If catalog discovery reveals new layouts or gaps that exceed the first-pass budget, ship reviewable tickets and keep v1 live. Don't reduce the coverage definition to meet the clock.

---

## Out of order / defer

- Spanish / bilingual  
- Voice / Whisper  
- Redis cache  
- Official SK nutrition API replacement for scrape (pitch slide only until available)

---

## Next step after plan approval

Start with [V2-01: Inventory the live menu and establish the test harness](v2-implementation-tickets.md#v2-01--inventory-the-live-menu-and-establish-the-test-harness). Review that inventory before certifying a full scrape or embedding run.
