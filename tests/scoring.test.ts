import { describe, expect, it } from 'vitest';
import {
  bestScoringSubset,
  calculateBustProbability,
  calculateExactRollStats,
  createDieDefinition,
  getValidSelectionOptions,
  hasScoringCombination,
  scoreSelection,
  STANDARD_DIE,
  type DieFace,
  type DieInstance,
} from '../src/index.js';

function bruteForceBustProbability(diceCount: number): number {
  let total = 0;
  let busts = 0;
  const current: DieFace[] = [];

  const dfs = (idx: number) => {
    if (idx === diceCount) {
      total += 1;
      if (!hasScoringCombination(current)) {
        busts += 1;
      }
      return;
    }
    for (let f = 1; f <= 6; f += 1) {
      current.push(f as DieFace);
      dfs(idx + 1);
      current.pop();
    }
  };

  dfs(0);
  return busts / total;
}

describe('scoring', () => {
  it('scores single 1s and 5s', () => {
    expect(scoreSelection([1])?.totalPoints).toBe(100);
    expect(scoreSelection([1, 1])?.totalPoints).toBe(200);
    expect(scoreSelection([5])?.totalPoints).toBe(50);
    expect(scoreSelection([5, 5])?.totalPoints).toBe(100);
    expect(scoreSelection([1, 5])?.totalPoints).toBe(150);
    expect(scoreSelection([1, 1, 5, 5])?.totalPoints).toBe(300);
  });

  it('scores three, four, five, and six of a kind with doubling multiplier', () => {
    const cases: Array<[DieFace[], number]> = [
      [[1, 1, 1], 1000],
      [[1, 1, 1, 1], 2000],
      [[1, 1, 1, 1, 1], 4000],
      [[1, 1, 1, 1, 1, 1], 8000],
      [[2, 2, 2], 200],
      [[2, 2, 2, 2], 400],
      [[2, 2, 2, 2, 2], 800],
      [[2, 2, 2, 2, 2, 2], 1600],
      [[3, 3, 3], 300],
      [[3, 3, 3, 3], 600],
      [[4, 4, 4], 400],
      [[4, 4, 4, 4, 4], 1600],
      [[5, 5, 5], 500],
      [[5, 5, 5, 5], 1000],
      [[5, 5, 5, 5, 5], 2000],
      [[5, 5, 5, 5, 5, 5], 4000],
      [[6, 6, 6], 600],
      [[6, 6, 6, 6], 1200],
      [[6, 6, 6, 6, 6], 2400],
      [[6, 6, 6, 6, 6, 6], 4800],
    ];

    for (const [dice, expected] of cases) {
      const result = scoreSelection(dice);
      expect(result).not.toBeNull();
      expect(result!.totalPoints).toBe(expected);
      expect(result!.combinations).toHaveLength(1);
      expect(result!.combinations[0]!.type).toBe('of_a_kind');
    }
  });

  it('scores straights and combinations with leftover 1s and 5s', () => {
    expect(scoreSelection([1, 2, 3, 4, 5])?.totalPoints).toBe(500);
    expect(scoreSelection([2, 3, 4, 5, 6])?.totalPoints).toBe(750);
    expect(scoreSelection([1, 2, 3, 4, 5, 6])?.totalPoints).toBe(1500);

    // Extra scoring dice alongside small/high straights
    expect(scoreSelection([1, 2, 3, 4, 5, 1])?.totalPoints).toBe(600);
    expect(scoreSelection([1, 2, 3, 4, 5, 5])?.totalPoints).toBe(550);
    expect(scoreSelection([2, 3, 4, 5, 6, 5])?.totalPoints).toBe(800);

    // Multiple sets in one roll
    expect(scoreSelection([1, 1, 1, 5, 5, 5])?.totalPoints).toBe(1500);
    expect(scoreSelection([2, 2, 2, 6, 6, 6])?.totalPoints).toBe(800);
  });

  it('rejects empty and invalid selections containing non-scoring dice', () => {
    expect(scoreSelection([])).toBeNull();
    expect(scoreSelection([2])).toBeNull();
    expect(scoreSelection([2, 2])).toBeNull();
    expect(scoreSelection([1, 2])).toBeNull();
    expect(scoreSelection([2, 3, 4, 5, 6, 6])).toBeNull();
    expect(scoreSelection([2, 2, 3, 3, 4, 4])).toBeNull(); // Three pairs not scored in KCD2
    expect(scoreSelection([2, 2, 3, 4, 6, 6])).toBeNull(); // Bust on 6 dice
  });

  it('detects bust rolls accurately', () => {
    expect(hasScoringCombination([2, 2, 3, 3, 4, 6])).toBe(false);
    expect(hasScoringCombination([2, 3, 4, 6])).toBe(false);
    expect(hasScoringCombination([2, 2, 4, 4, 6, 6])).toBe(false);
    expect(hasScoringCombination([1, 2, 2, 3, 4, 6])).toBe(true);
    expect(hasScoringCombination([5, 2, 2, 3, 4, 6])).toBe(true);
    expect(hasScoringCombination([3, 3, 3, 2, 4, 6])).toBe(true);
  });

  it('supports partial selection options (e.g. picking one 1 from triple 1s)', () => {
    const rolledDice: DieInstance[] = [1, 1, 1, 2, 3, 4].map((value, idx) => ({
      id: `d${idx}`,
      definition: STANDARD_DIE,
      value: value as DieFace,
      status: 'rolled',
    }));

    const options = getValidSelectionOptions(rolledDice);
    const pointValues = options.map((o) => o.breakdown.totalPoints).sort((a, b) => a - b);
    expect(pointValues).toEqual([100, 200, 1000]);

    const best = bestScoringSubset([1, 1, 1, 2, 3, 4]);
    expect(best?.breakdown.totalPoints).toBe(1000);
    expect(best?.values).toEqual([1, 1, 1]);
  });

  it('calculates exact bust probabilities matching brute force for 1..6 standard dice', () => {
    for (let k = 1; k <= 6; k += 1) {
      const dice = Array.from({ length: k }, () => STANDARD_DIE);
      const exactDp = calculateBustProbability(dice);
      const brute = bruteForceBustProbability(k);
      expect(exactDp).toBeCloseTo(brute, 10);

      const stats = calculateExactRollStats(dice);
      expect(stats.bustProbability).toBeCloseTo(brute, 10);
      expect(stats.hotDiceProbability).toBeGreaterThan(0);
      expect(stats.expectedBestScore).toBeGreaterThan(0);
    }
  });

  it('calculates bust probability accurately for weighted dice', () => {
    const noScoring = createDieDefinition({
      id: 'brick',
      name: 'Brick',
      probabilities: { 1: 0, 2: 0.5, 3: 0.5, 4: 0, 5: 0, 6: 0 },
    });
    expect(calculateBustProbability([noScoring, noScoring])).toBe(1);
    // 3 dice with only faces 2 and 3 (50/50): bust iff NOT all 2s and NOT all 3s => 6/8 = 0.75
    expect(calculateBustProbability([noScoring, noScoring, noScoring])).toBeCloseTo(0.75, 10);
  });
});
