import type { Env } from "../../env";
import { emitOrderEvent } from "../rules/emit";

// One batch for any number of orders: restore reserved stock, then flip the status. Both statements
// use the same guard, and the batch is a transaction, so only the orders still in `from` are touched.
export async function cancelOrders(env: Env, ctx: Pick<ExecutionContext, "waitUntil">, ids: number[], from: string[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const idMarks = ids.map(() => "?").join(",");
  const statusMarks = from.map(() => "?").join(",");
  const live = `o.id IN (${idMarks}) AND o.status IN (${statusMarks}) AND o.stock_reserved = 1`;
  const [, update] = await env.DB.batch([
    // A bundle line gives back its own variant and the components its snapshot recorded (see checkout/routes.ts).
    env.DB
      .prepare(
        `WITH live AS (
           SELECT oi.variant_id, oi.quantity, oi.options FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${live}
         ),
         returned AS (
           SELECT variant_id AS id, quantity AS qty FROM live
           UNION ALL
           SELECT json_extract(c.value, '$.variant_id'), json_extract(c.value, '$.qty') * live.quantity
           FROM live, json_each(live.options, '$.components') c WHERE c.type = 'object'
         )
         UPDATE variants SET stock = stock + (SELECT SUM(qty) FROM returned WHERE returned.id = variants.id)
         WHERE stock IS NOT NULL AND id IN (SELECT id FROM returned)`,
      )
      .bind(...ids, ...from),
    env.DB
      .prepare(`UPDATE orders SET status = 'cancelled', stock_reserved = 0 WHERE id IN (${idMarks}) AND status IN (${statusMarks}) RETURNING id`)
      .bind(...ids, ...from),
  ]);
  const cancelled = (update.results as { id: number }[]).map((r) => r.id);
  for (const id of cancelled) ctx.waitUntil(emitOrderEvent(env, ctx, "order.cancelled", id).catch(() => {}));
  return cancelled;
}
