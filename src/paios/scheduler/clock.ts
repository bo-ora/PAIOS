/** Where the scheduler reads the time (ADR-0009 §8). */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };
