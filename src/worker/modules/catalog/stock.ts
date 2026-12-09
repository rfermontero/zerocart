// Stock units one checkout takes from one variant: a simple line takes its own variant, a bundle line its own
// variant (if tracked) and each component × quantity per bundle × ordered quantity.
export type Part = { id: number; qty: number };

// Components of a bundle as checkout needs them. `qty` is per bundle, not per order.
export type Component = { bundle: number; id: number; qty: number; name: string; options: string; status: string; kind: string };

// The lowest limit among the tracked sources; null when none is tracked.
export function available(...limits: (number | null)[]): number | null {
  const known = limits.filter((x): x is number => x !== null);
  return known.length ? Math.min(...known) : null;
}

export async function availability(db: D1Database, ids: number[]): Promise<Map<number, number | null>> {
  const { results } = await db
    .prepare(
      `SELECT v.id, v.stock,
         (SELECT MIN(CASE WHEN cp.status <> 'active' THEN 0 WHEN c.stock IS NULL THEN NULL ELSE c.stock / bi.quantity END)
          FROM bundle_items bi JOIN variants c ON c.id = bi.component_variant_id JOIN products cp ON cp.id = c.product_id
          WHERE bi.bundle_variant_id = v.id) AS parts
       FROM variants v JOIN products p ON p.id = v.product_id
       WHERE p.status = 'active' AND v.id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(ids))
    .all<{ id: number; stock: number | null; parts: number | null }>();
  return new Map(results.map((r) => [r.id, available(r.stock, r.parts)]));
}

export async function componentsOf(db: D1Database, bundleIds: number[]): Promise<Map<number, Component[]>> {
  const { results } = await db
    .prepare(
      `SELECT bi.bundle_variant_id AS bundle, c.id, bi.quantity AS qty, p.name, c.options, p.status, p.kind
       FROM bundle_items bi JOIN variants c ON c.id = bi.component_variant_id JOIN products p ON p.id = c.product_id
       WHERE bi.bundle_variant_id IN (SELECT value FROM json_each(?)) ORDER BY bi.component_variant_id`,
    )
    .bind(JSON.stringify(bundleIds))
    .all<Component>();
  const byBundle = new Map<number, Component[]>();
  for (const c of results) byBundle.set(c.bundle, [...(byBundle.get(c.bundle) ?? []), c]);
  return byBundle;
}

// One statement for all parts: variants.stock CHECK (stock >= 0) fails the whole batch when any part is short.
export function decrementStock(db: D1Database, parts: Part[]): D1PreparedStatement {
  const json = JSON.stringify(parts);
  return db
    .prepare(
      `UPDATE variants SET stock = stock - (SELECT SUM(json_extract(j.value, '$.qty')) FROM json_each(?) j WHERE json_extract(j.value, '$.id') = variants.id)
       WHERE stock IS NOT NULL AND id IN (SELECT json_extract(j.value, '$.id') FROM json_each(?) j)`,
    )
    .bind(json, json);
}

// Tracked variants whose stock does not cover the parts requested for them.
export async function shortVariants(db: D1Database, parts: Part[]): Promise<number[]> {
  const json = JSON.stringify(parts);
  const { results } = await db
    .prepare(
      `SELECT v.id FROM variants v
       WHERE v.stock IS NOT NULL AND v.id IN (SELECT json_extract(j.value, '$.id') FROM json_each(?) j)
         AND v.stock < (SELECT SUM(json_extract(j.value, '$.qty')) FROM json_each(?) j WHERE json_extract(j.value, '$.id') = v.id)`,
    )
    .bind(json, json)
    .all<{ id: number }>();
  return results.map((r) => r.id);
}
