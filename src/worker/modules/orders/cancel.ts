import type { Env } from "../../env";
import { emitOrderEvent } from "../rules/emit";

// One batch: restore reserved stock only while the order is still cancellable, then flip its status.
export async function cancelOrder(env: Env, ctx: Pick<ExecutionContext, "waitUntil">, orderId: number, from: string[]): Promise<boolean> {
  const marks = from.map(() => "?").join(",");
  const [, update] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE variants SET stock = stock + (SELECT quantity FROM order_items WHERE order_id = ? AND variant_id = variants.id)
       WHERE stock IS NOT NULL AND id IN (SELECT variant_id FROM order_items WHERE order_id = ?)
         AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND stock_reserved = 1 AND status IN (${marks}))`,
    ).bind(orderId, orderId, orderId, ...from),
    env.DB.prepare(`UPDATE orders SET status = 'cancelled', stock_reserved = 0 WHERE id = ? AND status IN (${marks})`).bind(orderId, ...from),
  ]);
  if (update.meta.changes === 0) return false;
  await emitOrderEvent(env, ctx, "order.cancelled", orderId);
  return true;
}
