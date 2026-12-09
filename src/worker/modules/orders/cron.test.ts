import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { makeOrder, seedShop } from "../checkout/fixtures";
import { runOrderCron } from "./cron";

const ctx = { waitUntil() {} };
const past = () => Date.now() - 1000;
const future = () => Date.now() + 864e5;
const stock = async (id: number) => (await env.DB.prepare("SELECT stock FROM variants WHERE id = ?").bind(id).first<{ stock: number | null }>())!.stock;
const status = async (id: number) => (await env.DB.prepare("SELECT status FROM orders WHERE id = ?").bind(id).first<{ status: string }>())!.status;

beforeEach(async () => {
  await seedShop();
  await env.DB.prepare("UPDATE variants SET stock = 3 WHERE id = 1").run();
});

describe("runOrderCron", () => {
  it("cancels expired awaiting_payment orders and restores their stock", async () => {
    const o = await makeOrder({ expiresAt: past(), lines: [{ variantId: 1, qty: 2 }] });
    await runOrderCron(env, ctx);
    expect(await status(o.id)).toBe("cancelled");
    expect(await stock(1)).toBe(5);
  });

  it("leaves unexpired and paid orders alone", async () => {
    const fresh = await makeOrder({ expiresAt: future(), lines: [{ variantId: 1, qty: 1 }] });
    const paid = await makeOrder({ status: "paid", expiresAt: past(), lines: [{ variantId: 1, qty: 1 }] });
    await runOrderCron(env, ctx);
    expect(await status(fresh.id)).toBe("awaiting_payment");
    expect(await status(paid.id)).toBe("paid");
    expect(await stock(1)).toBe(3);
  });

  it("cancels an expired order that never reserved stock without touching stock", async () => {
    const o = await makeOrder({ reserved: false, expiresAt: past(), lines: [{ variantId: 1, qty: 2 }] });
    await runOrderCron(env, ctx);
    expect(await status(o.id)).toBe("cancelled");
    expect(await stock(1)).toBe(3);
  });

  it("processes at most 50 orders per run", async () => {
    for (let i = 0; i < 52; i++) await makeOrder({ expiresAt: past() });
    await runOrderCron(env, ctx);
    const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE status = 'cancelled'").first<{ n: number }>())!;
    expect(n).toBe(50);
  });
});
