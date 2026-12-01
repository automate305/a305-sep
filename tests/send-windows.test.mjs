import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { senderHasCapacity } from "../lib/services/smtp.js";
import {
  SEND_WINDOW_HOURS_ET,
  createRunLimitBook,
  runAllowance,
  runsLeftToday,
} from "../lib/services/send-windows.js";

// Wed Dec 2, 2026 is Eastern Standard Time (UTC-5).
const EARLY = new Date("2026-12-02T14:15:00Z"); // 9:15 AM ET
const BEFORE_FIRST = new Date("2026-12-02T13:30:00Z"); // 8:30 AM ET
const MIDDLE = new Date("2026-12-02T16:15:00Z"); // 11:15 AM ET
const LAST = new Date("2026-12-02T21:15:00Z"); // 4:15 PM ET
const ELEVEN_EXACT = new Date("2026-12-02T16:00:00Z"); // 11:00 AM ET
const JUST_BEFORE_LAST = new Date("2026-12-02T20:59:00Z"); // 3:59 PM ET

function easternClock(now) {
  return new Intl.DateTimeFormat("en-US", {
    day: "2-digit",
    hour: "numeric",
    hourCycle: "h23",
    minute: "2-digit",
    month: "2-digit",
    timeZone: "America/New_York",
    year: "numeric",
  }).format(now);
}

test("fixture instants fall on the expected Eastern clocks", () => {
  assert.match(easternClock(EARLY), /12\/02\/2026, 09:15/);
  assert.match(easternClock(BEFORE_FIRST), /12\/02\/2026, 08:30/);
  assert.match(easternClock(MIDDLE), /12\/02\/2026, 11:15/);
  assert.match(easternClock(LAST), /12\/02\/2026, 16:15/);
  assert.match(easternClock(ELEVEN_EXACT), /12\/02\/2026, 11:00/);
  assert.match(easternClock(JUST_BEFORE_LAST), /12\/02\/2026, 15:59/);
  assert.deepEqual(SEND_WINDOW_HOURS_ET, [9, 11, 16]);
});

test("runs left follow the 9 AM, 11 AM, and 4 PM ET windows", () => {
  assert.equal(runsLeftToday(BEFORE_FIRST), 3);
  assert.equal(runsLeftToday(EARLY), 3);
  assert.equal(runsLeftToday(ELEVEN_EXACT), 2);
  assert.equal(runsLeftToday(MIDDLE), 2);
  assert.equal(runsLeftToday(JUST_BEFORE_LAST), 2);
  assert.equal(runsLeftToday(LAST), 1);
});

test("an early run takes one third of the remaining daily cap, rounded up", () => {
  assert.deepEqual(runAllowance({ daily_limit: 30, sends_today: 0 }, EARLY), {
    dailyLimit: 30,
    perRunCap: 10,
    remaining: 30,
    runLimit: 10,
    runsLeft: 3,
  });
  assert.deepEqual(runAllowance({ daily_limit: 5, sends_today: 0 }, EARLY), {
    dailyLimit: 5,
    perRunCap: 2,
    remaining: 5,
    runLimit: 2,
    runsLeft: 3,
  });
});

test("a middle run splits whatever is still left across the two remaining windows", () => {
  assert.deepEqual(runAllowance({ daily_limit: 30, sends_today: 10 }, MIDDLE), {
    dailyLimit: 30,
    perRunCap: 10,
    remaining: 20,
    runLimit: 20,
    runsLeft: 2,
  });
  assert.deepEqual(runAllowance({ daily_limit: 5, sends_today: 2 }, MIDDLE), {
    dailyLimit: 5,
    perRunCap: 2,
    remaining: 3,
    runLimit: 4,
    runsLeft: 2,
  });
});

test("the last run can use any remainder, up to the daily cap", () => {
  assert.deepEqual(runAllowance({ daily_limit: 30, sends_today: 20 }, LAST), {
    dailyLimit: 30,
    perRunCap: 10,
    remaining: 10,
    runLimit: 30,
    runsLeft: 1,
  });
  assert.deepEqual(runAllowance({ daily_limit: 5, sends_today: 4 }, LAST), {
    dailyLimit: 5,
    perRunCap: 1,
    remaining: 1,
    runLimit: 5,
    runsLeft: 1,
  });
});

test("a missed morning run shares the full remaining cap across the later windows", () => {
  assert.deepEqual(runAllowance({ daily_limit: 30, sends_today: 0 }, MIDDLE), {
    dailyLimit: 30,
    perRunCap: 15,
    remaining: 30,
    runLimit: 15,
    runsLeft: 2,
  });
  assert.deepEqual(runAllowance({ daily_limit: 5, sends_today: 0 }, MIDDLE), {
    dailyLimit: 5,
    perRunCap: 3,
    remaining: 5,
    runLimit: 3,
    runsLeft: 2,
  });
  assert.deepEqual(runAllowance({ daily_limit: 30, sends_today: 15 }, LAST), {
    dailyLimit: 30,
    perRunCap: 15,
    remaining: 15,
    runLimit: 30,
    runsLeft: 1,
  });
});

test("a mailbox already at its daily limit gets a zero cap", () => {
  assert.deepEqual(runAllowance({ daily_limit: 30, sends_today: 30 }, EARLY), {
    dailyLimit: 30,
    perRunCap: 0,
    remaining: 0,
    runLimit: 30,
    runsLeft: 3,
  });
  assert.deepEqual(runAllowance({ daily_limit: 5, sends_today: 5 }, LAST), {
    dailyLimit: 5,
    perRunCap: 0,
    remaining: 0,
    runLimit: 5,
    runsLeft: 1,
  });
  assert.equal(senderHasCapacity({ daily_limit: 30, sends_today: 30, run_limit: 30 }), false);
});

test("the lower of daily_limit and the ramp is the ceiling a window can use", () => {
  assert.equal(runAllowance({ daily_limit: 30, ramp_cap: 10, sends_today: 0 }, EARLY).perRunCap, 4);
  assert.equal(runAllowance({ daily_limit: 30, ramp_cap: 10, sends_today: 0 }, LAST).runLimit, 10);
});

test("a frozen run cap does not grow after sends in the same request", () => {
  const attach = createRunLimitBook(EARLY);
  const first = attach({ daily_limit: 30, email: "matt@aestheticdevicepro.com", id: "matt", sends_today: 0 });
  const later = attach({ daily_limit: 30, email: "matt@aestheticdevicepro.com", id: "matt", sends_today: 8 });

  assert.equal(first.run_limit, 10);
  assert.equal(later.run_limit, 10);
  assert.equal(senderHasCapacity({ daily_limit: 30, run_limit: 10, sends_today: 9 }), true);
  assert.equal(senderHasCapacity({ daily_limit: 30, run_limit: 10, sends_today: 10 }), false);
  assert.equal(senderHasCapacity({ daily_limit: 30, sends_today: 10 }), true);
});

test("vercel.json has three weekday send windows and leaves the other crons alone", async () => {
  const config = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8"));
  const send = config.crons.filter((cron) => cron.path === "/api/cron/daily-send").map((cron) => cron.schedule);
  const replies = config.crons.filter((cron) => cron.path === "/api/cron/daily-replies").map((cron) => cron.schedule);
  const warmup = config.crons.filter((cron) => cron.path === "/api/cron/daily-warmup").map((cron) => cron.schedule);

  assert.deepEqual(send, ["0 14 * * 1-5", "0 16 * * 1-5", "0 21 * * 1-5"]);
  assert.deepEqual(replies, ["30 12 * * *"]);
  assert.deepEqual(warmup, ["0 13 * * *"]);
});

test("the send route freezes window caps after the daily reset", async () => {
  const source = await readFile(new URL("../pages/api/send.js", import.meta.url), "utf8");

  assert.match(source, /const attachRunLimit = createRunLimitBook\(\)/);
  assert.match(source, /pickSender\(gate, item\.campaign, attachRunLimit\)/);
  assert.match(source, /attachRunLimit\(ramped\)/);
});
