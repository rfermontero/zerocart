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
    env.DB
      .prepare(
        `UPDATE variants SET stock = stock + (
           SELECT SUM(oi.quantity) FROM order_items oi JOIN orders o ON o.id = oi.order_id
           WHERE oi.variant_id = variants.id AND ${live})
         WHERE stock IS NOT NULL AND id IN (
           SELECT oi.variant_id FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${live})`,
      )
      .bind(...ids, ...from, ...ids, ...from),
    env.DB
      .prepare(`UPDATE orders SET status = 'cancelled', stock_reserved = 0 WHERE id IN (${idMarks}) AND status IN (${statusMarks}) RETURNING id`)
      .bind(...ids, ...from),
  ]);
  const cancelled = (update.results as { id: number }[]).map((r) => r.id);
  for (const id of cancelled) ctx.waitUntil(emitOrderEvent(env, ctx, "order.cancelled", id).catch(() => {}));
  return cancelled;
}
