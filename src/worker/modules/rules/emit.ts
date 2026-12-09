import type { Env } from "../../env";

export type OrderEvent =
  | "order.awaiting_payment"
  | "order.paid"
  | "order.needs_review"
  | "order.shipped"
  | "order.cancelled"
  | "order.refunded";

export async function emitOrderEvent(
  _env: Env,
  _ctx: Pick<ExecutionContext, "waitUntil">,
  _event: OrderEvent,
  _orderId: number,
): Promise<void> {}
