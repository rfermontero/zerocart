import { getSetting } from "../../lib/settings";

export type Hours = { open: string; close: string; tz: string };

const MAX_DELAY_SECONDS = 12 * 3600; // Queues' maximum delaySeconds
const DAY = 1440;

const mod = (n: number, m: number) => ((n % m) + m) % m;
const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

function minutesOfDay(date: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const part = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return part("hour") * 60 + part("minute");
}

export function isOpen(date: Date, hours: Hours): boolean {
  const now = minutesOfDay(date, hours.tz);
  const open = toMinutes(hours.open);
  const close = toMinutes(hours.close);
  if (open === close) return true;
  return open < close ? now >= open && now < close : now >= open || now < close;
}

// Seconds until the next opening, capped at Queues' 12 h delay; 0 when open.
// shortcut: a longer closure runs early at the cap, add re-enqueue on delivery if that matters.
export function secondsUntilOpen(date: Date, hours: Hours): number {
  if (isOpen(date, hours)) return 0;
  const open = toMinutes(hours.open);
  const minuteStart = date.getTime() - mod(date.getTime(), 60_000);
  const target = minuteStart + mod(open - minutesOfDay(date, hours.tz), DAY) * 60_000;
  // A DST change between now and opening moves the wall clock by an hour: correct the target.
  const drift = mod(open - minutesOfDay(new Date(target), hours.tz) + DAY / 2, DAY) - DAY / 2;
  const seconds = Math.ceil((target + drift * 60_000 - date.getTime()) / 1000);
  return Math.min(seconds, MAX_DELAY_SECONDS);
}

// Epoch ms of the next opening. The 12 h cap above only makes it early: the cron captures while the shop is open,
// so a capture_at before the real opening is never acted on ahead of time.
export const nextOpening = (date: Date, hours: Hours): number => date.getTime() + secondsUntilOpen(date, hours) * 1000;

// 0 when no window is set or it cannot be evaluated: sending now beats losing the notification.
export async function secondsUntilStoreOpens(db: D1Database): Promise<number> {
  try {
    const hours = await getSetting<Hours | null>(db, "hours", null);
    return hours ? secondsUntilOpen(new Date(), hours) : 0;
  } catch (err) {
    console.error("opening hours cannot be evaluated, sending now", err);
    return 0;
  }
}
