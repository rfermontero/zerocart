import { describe, expect, it } from "vitest";
import { parseRuleInput, renderTemplate, RuleInputError } from "./config";

const base = { event: "order.paid", action: "email", config: { to: ["orders@example.com"] } };

describe("parseRuleInput", () => {
  it("accepts an email rule and applies defaults", () => {
    expect(parseRuleInput(base)).toEqual({
      event: "order.paid",
      action: "email",
      config: { to: ["orders@example.com"] },
      respect_hours: false,
      enabled: true,
    });
  });

  it("rejects an unknown event or action", () => {
    expect(() => parseRuleInput({ ...base, event: "order.deleted" })).toThrow(RuleInputError);
    expect(() => parseRuleInput({ ...base, action: "sms" })).toThrow(RuleInputError);
  });

  it("rejects invalid recipient lists", () => {
    expect(() => parseRuleInput({ ...base, config: { to: [] } })).toThrow(RuleInputError);
    expect(() => parseRuleInput({ ...base, config: { to: ["not-an-email"] } })).toThrow(RuleInputError);
    expect(() => parseRuleInput({ ...base, config: { to: Array(11).fill("a@example.com") } })).toThrow(RuleInputError);
  });

  it("accepts only https webhook URLs and drops any secret sent by the client", () => {
    const hook = { event: "order.paid", action: "webhook", config: { url: "https://erp.example.com/hook", secret: "x" } };
    expect(parseRuleInput(hook).config).toEqual({ url: "https://erp.example.com/hook" });
    expect(() => parseRuleInput({ ...hook, config: { url: "http://erp.example.com/hook" } })).toThrow(RuleInputError);
    expect(() => parseRuleInput({ ...hook, config: { url: "not a url" } })).toThrow(RuleInputError);
  });

  it("requires subject and body templates for customer emails, without newlines in the subject", () => {
    const customer = { event: "order.shipped", action: "customer_email", config: { subject_template: "Shipped {{ order.number }}", body_template: "Tracking: {{ order.tracking }}" } };
    expect(parseRuleInput(customer).config).toEqual(customer.config);
    expect(() => parseRuleInput({ ...customer, config: { ...customer.config, subject_template: "" } })).toThrow(RuleInputError);
    expect(() => parseRuleInput({ ...customer, config: { ...customer.config, subject_template: "a\nBcc: x@y.z" } })).toThrow(RuleInputError);
  });

  it("rejects non-object bodies", () => {
    expect(() => parseRuleInput(null)).toThrow(RuleInputError);
    expect(() => parseRuleInput("order.paid")).toThrow(RuleInputError);
  });
});

describe("renderTemplate", () => {
  const order = { number: "ZC-0007", total_cents: 4250, currency: "EUR", tracking: null };

  it("fills the order placeholders and blanks the missing ones", () => {
    expect(renderTemplate("#{{ order.number }} {{order.total}} [{{ order.tracking }}] {{ order.unknown }}", order)).toBe(
      "#ZC-0007 42.50 EUR [] ",
    );
  });
});

describe("webhook host validation", () => {
  it.each([
    "https://localhost/hook",
    "https://api.localhost/hook",
    "https://127.0.0.1/hook",
    "https://10.0.0.5/hook",
    "https://0x7f.1/hook",
    "https://[::1]/hook",
    "https://[fd00::1]/hook",
  ])("rejects %s", (url) => {
    expect(() => parseRuleInput({ event: "order.paid", action: "webhook", config: { url } })).toThrow(RuleInputError);
  });
});

describe("renderTemplate line breaks", () => {
  it("replaces CR and LF in values so they cannot break a subject line", () => {
    const order = { number: "ZC-1", total_cents: 100, currency: "EUR", tracking: "A\r\nBcc: x@y.z" };
    expect(renderTemplate("{{ order.tracking }}", order)).toBe("A Bcc: x@y.z");
  });
});
