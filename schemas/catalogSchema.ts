import { z } from "zod";

const EvidenceSchema = z.object({
  sourceUrl: z.string().url(),
  fieldPath: z.string().min(1),
});

export const MacroValueSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("value"),
    amount: z.number(),
    unit: z.string().min(1),
  }),
  z.object({
    status: z.literal("unpublished"),
    evidence: EvidenceSchema,
  }),
]);

const NutritionSchema = z.object({
  calories: MacroValueSchema,
  fat: MacroValueSchema,
  carbs: MacroValueSchema,
  protein: MacroValueSchema,
  saturated_fat: MacroValueSchema,
  cholesterol: MacroValueSchema,
  fiber: MacroValueSchema,
  sugar: MacroValueSchema,
  added_sugar: MacroValueSchema,
  sodium: MacroValueSchema,
  caffeine: MacroValueSchema,
});

export const CatalogServingSchema = z.object({
  servingKey: z.string().min(1),
  servingLabel: z.string().min(1),
  sizeOz: z.number().nullable(),
  nutrition: NutritionSchema,
});

export const CatalogRecordSchema = z.object({
  id: z.string().min(1),
  sourceId: z.string().nullable(),
  kind: z.enum(["menu_item", "ingredient"]),
  name: z.string().min(1),
  sourceUrl: z.string().url(),
  category: z.string().min(1),
  categoryUrls: z.array(z.string().url()),
  description: z.string(),
  image: z.string().url().nullable(),
  ingredients: z.array(z.string()),
  allergens: z.array(z.string()),
  servings: z.array(CatalogServingSchema),
});

export const CatalogSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: z.string().min(1),
  manifestSha256: z.string().min(1),
  menuItems: z.array(CatalogRecordSchema),
  ingredients: z.array(CatalogRecordSchema),
});
