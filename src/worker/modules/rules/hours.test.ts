import { describe, expect, it } from "vitest";
import { isOpen, secondsUntilOpen } from "./hours";

const madrid = { open: "08:00", close: "22:00", tz: "Europe/Madrid" };

describe("isOpen", () => {
  it("is open inside the same-day window and closed outside it", () => {
    expect(isOpen(new Date("2027-01-10T12:00:00Z"), madrid)).toBe(true); // 13:00 Madrid
    expect(isOpen(new Date("2027-01-10T22:00:00Z"), madrid)).toBe(false); // 23:00 Madrid
  });

  it("handles an overnight window", () => {
    const night = { open: "22:00", close: "06:00", tz: "Europe/Madrid" };
    expect(isOpen(new Date("2027-01-10T23:00:00Z"), night)).toBe(true); // 00:00 Madrid
    expect(isOpen(new Date("2027-01-10T12:00:00Z"), night)).toBe(false); // 13:00 Madrid
  });
});

describe("secondsUntilOpen", () => {
  it("is 0 when the store is already open", () => {
    expect(secondsUntilOpen(new Date("2027-01-10T12:00:00Z"), madrid)).toBe(0);
  });

  it("waits until the next opening the same night", () => {
    // 23:00 Madrid (CET) -> 08:00 next day: 9 h
    expect(secondsUntilOpen(new Date("2027-01-10T22:00:00Z"), madrid)).toBe(9 * 3600);
  });

  it("counts an overnight window from the evening close to the next opening", () => {
    const night = { open: "22:00", close: "06:00", tz: "Europe/Madrid" };
    // 13:00 Madrid -> 22:00 Madrid: 9 h
    expect(secondsUntilOpen(new Date("2027-01-10T12:00:00Z"), night)).toBe(9 * 3600);
  });

  it("accounts for the DST jump between now and opening", () => {
    // 23:00 CET on 27 Mar 2027 -> 08:00 CEST on 28 Mar 2027 is 8 h, not 9 h
    expect(secondsUntilOpen(new Date("2027-03-27T22:00:00Z"), madrid)).toBe(8 * 3600);
  });

  it("caps the delay at Queues' 12 h maximum", () => {
    const tiny = { open: "08:00", close: "08:01", tz: "Europe/Madrid" };
    expect(secondsUntilOpen(new Date("2027-01-10T09:00:00Z"), tiny)).toBe(12 * 3600);
  });
});
