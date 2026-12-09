import type { Env } from "../../env";

export type OrderEvent =
  | "order.awaiting_payment"
  | "order.paid"
  | "order.needs_review"
  | "order.shipped"
  | "order.cancelled"
  | "order.refunded";

// Contract shared by every module that changes an order; M6 implements it.
export async function emitOrderEvent(_env: Env, _event: OrderEvent, _orderId: number): Promise<void> {}
