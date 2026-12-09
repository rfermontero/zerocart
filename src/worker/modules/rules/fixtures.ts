let orders = 0;
export async function insertOrder(db: D1Database): Promise<number> {
  const { meta } = await db
    .prepare(
      "INSERT INTO orders (number, status, payment_method, email, customer_name, subtotal_cents, shipping_cents, total_cents, currency, created_at) VALUES ('ZC-" + String(++orders).padStart(4, "0") + "', 'paid', 'stripe', 'buyer@example.com', 'Ana', 1000, 0, 1000, 'EUR', 1)",
    )
    .run();
  await db
    .prepare("INSERT INTO order_items (order_id, name, options, unit_price_cents, vat_rate_bp, quantity) VALUES (?, 'Vino', '{}', 1000, 2100, 1)")
    .bind(meta.last_row_id)
    .run();
  return meta.last_row_id;
}

export async function insertRule(
  db: D1Database,
  rule: { event?: string; action?: string; config?: object; respect_hours?: number; enabled?: number } = {},
): Promise<number> {
  const { meta } = await db
    .prepare("INSERT INTO order_rules (event, action, config, respect_hours, enabled) VALUES (?, ?, ?, ?, ?)")
    .bind(
      rule.event ?? "order.paid",
      rule.action ?? "webhook",
      JSON.stringify(rule.config ?? { url: "https://erp.example.com/hook", secret: "s3cret" }),
      rule.respect_hours ?? 0,
      rule.enabled ?? 1,
    )
    .run();
  return meta.last_row_id;
}

export async function insertRun(db: D1Database, orderId: number, ruleId: number | null, status = "queued", attempts = 0): Promise<number> {
  const { meta } = await db
    .prepare("INSERT INTO action_runs (order_id, rule_id, event, status, attempts, created_at, updated_at) VALUES (?, ?, 'order.paid', ?, ?, 1, 1)")
    .bind(orderId, ruleId, status, attempts)
    .run();
  return meta.last_row_id;
}

export async function runRow(db: D1Database, id: number) {
  return db
    .prepare("SELECT status, attempts, last_error FROM action_runs WHERE id = ?")
    .bind(id)
    .first<{ status: string; attempts: number; last_error: string | null }>();
}
