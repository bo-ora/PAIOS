import * as assert from "node:assert/strict";

import type { Clock } from "../../src/paios/scheduler/clock.js";

/** A clock that stands still until a test moves it. */
export class FakeClock implements Clock {
  #now: number;

  constructor(now: string) {
    this.#now = Date.parse(now);
  }

  now(): Date {
    return new Date(this.#now);
  }

  set(now: string): void {
    this.#now = Date.parse(now);
  }

  advance(milliseconds: number): void {
    this.#now += milliseconds;
  }
}

/** What every clock must do; `pass` lets some milliseconds go by. */
export const clockContract: {
  claim: string;
  check: (clock: Clock, pass: (milliseconds: number) => Promise<void>) => Promise<void>;
}[] = [
  {
    claim: "tells a valid time",
    check: (clock) => {
      assert.ok(!Number.isNaN(clock.now().getTime()));
      return Promise.resolve();
    },
  },
  {
    claim: "moves forward by the time that passes",
    check: async (clock, pass) => {
      const before = clock.now().getTime();
      await pass(20);
      // A timer may fire a millisecond early.
      assert.ok(clock.now().getTime() - before >= 19);
    },
  },
  {
    claim: "hands out times that nobody else can change",
    check: (clock) => {
      clock.now().setFullYear(1999);
      assert.notEqual(clock.now().getFullYear(), 1999);
      return Promise.resolve();
    },
  },
];
