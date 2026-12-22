import type { Rng } from './types.js';

/**
 * Deterministic 32-bit PRNG (Mulberry32) for reproducible tests, bots, and replays.
 */
export function createSeededRng(seed: number): Rng {
  let state = seed >>> 0;
  return {
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

/**
 * Default non-deterministic RNG backed by Math.random.
 */
export const defaultRng: Rng = {
  next(): number {
    return Math.random();
  },
};

/**
 * Returns a uniformly random integer in [0, maxExclusive).
 */
export function randomInt(rng: Rng, maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new RangeError(`maxExclusive must be a positive integer, got ${maxExclusive}`);
  }
  const value = rng.next();
  const clamped = value >= 1 ? 1 - Number.EPSILON : Math.max(0, value);
  return Math.floor(clamped * maxExclusive);
}
