import { describe, expect, it } from 'vitest';
import {
  createDieDefinition,
  createSeededRng,
  createStandardDiceSet,
  FAIR_PROBABILITIES,
  rollDie,
  STANDARD_DIE,
  type DieFace,
} from '../src/index.js';

describe('dice and rng', () => {
  it('creates a valid standard fair die and 6-die set', () => {
    expect(STANDARD_DIE.id).toBe('standard');
    expect(STANDARD_DIE.probabilities).toEqual(FAIR_PROBABILITIES);

    const set = createStandardDiceSet();
    expect(set).toHaveLength(6);
    for (const die of set) {
      expect(die).toBe(STANDARD_DIE);
    }
  });

  it('rejects invalid probability definitions', () => {
    expect(() =>
      createDieDefinition({
        id: 'bad-sum',
        name: 'Bad Sum',
        probabilities: { 1: 0.5, 2: 0.1, 3: 0.1, 4: 0.1, 5: 0.1, 6: 0.5 },
      }),
    ).toThrow(/sum to 1/i);

    expect(() =>
      createDieDefinition({
        id: 'neg',
        name: 'Negative',
        probabilities: { 1: -0.1, 2: 0.3, 3: 0.2, 4: 0.2, 5: 0.2, 6: 0.2 },
      }),
    ).toThrow(/non-negative/i);

    expect(() =>
      createDieDefinition(
        {
          id: 'zero',
          name: 'All Zero',
          probabilities: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
        },
        { normalize: true },
      ),
    ).toThrow(/positive probability/i);
  });

  it('normalizes positive weights when normalize=true and preserves metadata', () => {
    const weighted = createDieDefinition(
      {
        id: 'weighted-one',
        name: 'Weighted One',
        probabilities: { 1: 5, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 },
        metadata: { rarity: 'rare' },
      },
      { normalize: true },
    );

    expect(weighted.probabilities[1]).toBeCloseTo(0.5, 6);
    expect(weighted.probabilities[2]).toBeCloseTo(0.1, 6);
    expect(weighted.metadata).toEqual({ rarity: 'rare' });
  });

  it('produces reproducible sequences with createSeededRng', () => {
    const rngA = createSeededRng(42);
    const rngB = createSeededRng(42);
    const seqA = Array.from({ length: 20 }, () => rollDie(STANDARD_DIE, rngA));
    const seqB = Array.from({ length: 20 }, () => rollDie(STANDARD_DIE, rngB));
    expect(seqA).toEqual(seqB);
  });

  it('respects weighted die probabilities when rolling', () => {
    const alwaysOne = createDieDefinition({
      id: 'always-one',
      name: 'Always One',
      probabilities: { 1: 1, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
    });
    const rng = createSeededRng(123);
    for (let i = 0; i < 50; i += 1) {
      expect(rollDie(alwaysOne, rng)).toBe(1);
    }

    const loaded = createDieDefinition(
      {
        id: 'loaded',
        name: 'Loaded',
        probabilities: { 1: 60, 2: 5, 3: 5, 4: 5, 5: 20, 6: 5 },
      },
      { normalize: true },
    );
    const counts: Record<DieFace, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    const sampleRng = createSeededRng(999);
    const trials = 5000;
    for (let i = 0; i < trials; i += 1) {
      counts[rollDie(loaded, sampleRng)] += 1;
    }
    expect(counts[1] / trials).toBeGreaterThan(0.56);
    expect(counts[1] / trials).toBeLessThan(0.64);
    expect(counts[5] / trials).toBeGreaterThan(0.17);
    expect(counts[5] / trials).toBeLessThan(0.23);
  });
});
