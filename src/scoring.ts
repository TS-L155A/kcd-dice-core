import {
  DIE_FACES,
  type AssignedScoreBreakdown,
  type AssignedScoringCombination,
  type DieDefinition,
  type DieFace,
  type DieInstance,
  type ScoreBreakdown,
  type ScoringCombination,
} from './types.js';

type CountsTuple = readonly [number, number, number, number, number, number, number];

function buildCounts(values: readonly DieFace[]): number[] {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (const v of values) {
    counts[v]! += 1;
  }
  return counts;
}

function countsKey(counts: readonly number[]): string {
  return `${counts[1]},${counts[2]},${counts[3]},${counts[4]},${counts[5]},${counts[6]}`;
}

function ofAKindPoints(face: DieFace, count: number): number {
  const base = face === 1 ? 1000 : face * 100;
  return base * (1 << (count - 3));
}

function isEmpty(counts: readonly number[]): boolean {
  return (
    counts[1] === 0 &&
    counts[2] === 0 &&
    counts[3] === 0 &&
    counts[4] === 0 &&
    counts[5] === 0 &&
    counts[6] === 0
  );
}

const scoreMemo = new Map<string, ScoreBreakdown | null>();

/**
 * Exact solver returning the highest-scoring partition of `counts` where EVERY die is scored,
 * or null if no valid partition exists (i.e., contains dead/non-scoring dice).
 */
function solveExactCounts(counts: readonly number[]): ScoreBreakdown | null {
  if (isEmpty(counts)) {
    return { totalPoints: 0, combinations: [] };
  }

  const key = countsKey(counts);
  const cached = scoreMemo.get(key);
  if (cached !== undefined) {
    return cached;
  }

  let best: ScoreBreakdown | null = null;

  const tryCandidate = (combo: ScoringCombination, nextCounts: number[]) => {
    const rest = solveExactCounts(nextCounts);
    if (!rest) {
      return;
    }
    const candidatePoints = combo.points + rest.totalPoints;
    if (!best || candidatePoints > best.totalPoints) {
      best = {
        totalPoints: candidatePoints,
        combinations: [combo, ...rest.combinations],
      };
    }
  };

  // Full straight: 1-2-3-4-5-6 -> 1500
  if (
    counts[1]! >= 1 &&
    counts[2]! >= 1 &&
    counts[3]! >= 1 &&
    counts[4]! >= 1 &&
    counts[5]! >= 1 &&
    counts[6]! >= 1
  ) {
    const next = [...counts];
    for (const f of DIE_FACES) {
      next[f]! -= 1;
    }
    tryCandidate(
      {
        type: 'straight_1_6',
        count: 6,
        values: [1, 2, 3, 4, 5, 6],
        points: 1500,
      },
      next,
    );
  }

  // Small straight: 1-2-3-4-5 -> 500
  if (
    counts[1]! >= 1 &&
    counts[2]! >= 1 &&
    counts[3]! >= 1 &&
    counts[4]! >= 1 &&
    counts[5]! >= 1
  ) {
    const next = [...counts];
    for (const f of [1, 2, 3, 4, 5] as const) {
      next[f]! -= 1;
    }
    tryCandidate(
      {
        type: 'straight_1_5',
        count: 5,
        values: [1, 2, 3, 4, 5],
        points: 500,
      },
      next,
    );
  }

  // High straight: 2-3-4-5-6 -> 750
  if (
    counts[2]! >= 1 &&
    counts[3]! >= 1 &&
    counts[4]! >= 1 &&
    counts[5]! >= 1 &&
    counts[6]! >= 1
  ) {
    const next = [...counts];
    for (const f of [2, 3, 4, 5, 6] as const) {
      next[f]! -= 1;
    }
    tryCandidate(
      {
        type: 'straight_2_6',
        count: 5,
        values: [2, 3, 4, 5, 6],
        points: 750,
      },
      next,
    );
  }

  // Sets of 3, 4, 5, 6 of a kind
  for (const face of DIE_FACES) {
    const available = counts[face]!;
    for (let n = 3; n <= available; n += 1) {
      const next = [...counts];
      next[face]! -= n;
      tryCandidate(
        {
          type: 'of_a_kind',
          face,
          count: n,
          values: Array.from({ length: n }, () => face),
          points: ofAKindPoints(face, n),
        },
        next,
      );
    }
  }

  // Single 1 -> 100
  if (counts[1]! >= 1) {
    const next = [...counts];
    next[1]! -= 1;
    tryCandidate(
      {
        type: 'single_one',
        face: 1,
        count: 1,
        values: [1],
        points: 100,
      },
      next,
    );
  }

  // Single 5 -> 50
  if (counts[5]! >= 1) {
    const next = [...counts];
    next[5]! -= 1;
    tryCandidate(
      {
        type: 'single_five',
        face: 5,
        count: 1,
        values: [5],
        points: 50,
      },
      next,
    );
  }

  scoreMemo.set(key, best);
  return best;
}

/**
 * Scores an exact selection of dice values.
 * Returns null if the selection is empty or contains any die that does not participate in a scoring combination.
 */
export function scoreSelection(values: readonly DieFace[]): ScoreBreakdown | null {
  if (values.length === 0) {
    return null;
  }
  const counts = buildCounts(values);
  return solveExactCounts(counts);
}

/**
 * Returns true if the given roll contains at least one scoring die/combination.
 */
export function hasScoringCombination(values: readonly DieFace[]): boolean {
  if (values.length === 0) {
    return false;
  }
  const counts = buildCounts(values);
  if (counts[1]! >= 1 || counts[5]! >= 1) {
    return true;
  }
  for (const face of [2, 3, 4, 6] as const) {
    if (counts[face]! >= 3) {
      return true;
    }
  }
  return false;
}

/**
 * Finds the best scoring subset (maximizing points, breaking ties by keeping more dice)
 * from a roll of dice values. Returns null if the roll is a bust.
 */
export function bestScoringSubset(values: readonly DieFace[]): {
  readonly values: readonly DieFace[];
  readonly breakdown: ScoreBreakdown;
} | null {
  const counts = buildCounts(values);
  let best: { values: DieFace[]; breakdown: ScoreBreakdown } | null = null;

  const walk = (faceIndex: number, chosenCounts: number[]) => {
    if (faceIndex > 6) {
      const totalChosen =
        chosenCounts[1]! +
        chosenCounts[2]! +
        chosenCounts[3]! +
        chosenCounts[4]! +
        chosenCounts[5]! +
        chosenCounts[6]!;
      if (totalChosen === 0) {
        return;
      }
      const breakdown = solveExactCounts(chosenCounts);
      if (!breakdown) {
        return;
      }
      if (
        !best ||
        breakdown.totalPoints > best.breakdown.totalPoints ||
        (breakdown.totalPoints === best.breakdown.totalPoints &&
          totalChosen > best.values.length)
      ) {
        const subsetValues: DieFace[] = [];
        for (const f of DIE_FACES) {
          for (let i = 0; i < chosenCounts[f]!; i += 1) {
            subsetValues.push(f);
          }
        }
        best = { values: subsetValues, breakdown };
      }
      return;
    }

    const maxCount = counts[faceIndex]!;
    for (let c = 0; c <= maxCount; c += 1) {
      chosenCounts[faceIndex] = c;
      walk(faceIndex + 1, chosenCounts);
    }
  };

  walk(1, [0, 0, 0, 0, 0, 0, 0]);
  return best;
}

export interface ValidSelectionOption {
  readonly dieIds: readonly string[];
  readonly values: readonly DieFace[];
  readonly breakdown: AssignedScoreBreakdown;
}

/**
 * Assigns concrete die IDs to each combination in a ScoreBreakdown.
 */
export function assignCombinationDieIds(
  selectedDice: readonly { readonly id: string; readonly value: DieFace }[],
  breakdown: ScoreBreakdown,
): AssignedScoreBreakdown {
  const availableByFace = new Map<DieFace, string[]>();
  for (const face of DIE_FACES) {
    availableByFace.set(face, []);
  }
  for (const die of selectedDice) {
    availableByFace.get(die.value)!.push(die.id);
  }

  const combinations: AssignedScoringCombination[] = breakdown.combinations.map((combo) => {
    const dieIds: string[] = [];
    for (const face of combo.values) {
      const bucket = availableByFace.get(face)!;
      const id = bucket.shift();
      if (!id) {
        throw new Error(`Failed to assign die id for face ${face}`);
      }
      dieIds.push(id);
    }
    return {
      ...combo,
      dieIds,
    };
  });

  return {
    totalPoints: breakdown.totalPoints,
    combinations,
  };
}

/**
 * Returns all valid scoring selections from the currently rolled dice,
 * deduplicated by face-count multiset (so identical faces don't explode combinations).
 */
export function getValidSelectionOptions(
  rolledDice: readonly DieInstance[],
): readonly ValidSelectionOption[] {
  const active = rolledDice
    .filter((d): d is DieInstance & { value: DieFace } => d.status === 'rolled' && d.value !== null)
    .map((d) => ({ id: d.id, value: d.value }));

  if (active.length === 0) {
    return [];
  }

  const byFace = new Map<DieFace, string[]>();
  for (const face of DIE_FACES) {
    byFace.set(face, []);
  }
  for (const die of active) {
    byFace.get(die.value)!.push(die.id);
  }

  const options: ValidSelectionOption[] = [];

  const walk = (faceIndex: number, chosenCounts: number[]) => {
    if (faceIndex > 6) {
      const totalChosen =
        chosenCounts[1]! +
        chosenCounts[2]! +
        chosenCounts[3]! +
        chosenCounts[4]! +
        chosenCounts[5]! +
        chosenCounts[6]!;
      if (totalChosen === 0) {
        return;
      }

      const breakdown = solveExactCounts(chosenCounts);
      if (!breakdown) {
        return;
      }

      const selectedDice: { id: string; value: DieFace }[] = [];
      const values: DieFace[] = [];
      for (const f of DIE_FACES) {
        const ids = byFace.get(f)!;
        for (let i = 0; i < chosenCounts[f]!; i += 1) {
          selectedDice.push({ id: ids[i]!, value: f });
          values.push(f);
        }
      }

      options.push({
        dieIds: selectedDice.map((d) => d.id),
        values,
        breakdown: assignCombinationDieIds(selectedDice, breakdown),
      });
      return;
    }

    const maxCount = byFace.get(faceIndex as DieFace)!.length;
    for (let c = 0; c <= maxCount; c += 1) {
      chosenCounts[faceIndex] = c;
      walk(faceIndex + 1, chosenCounts);
    }
  };

  walk(1, [0, 0, 0, 0, 0, 0, 0]);
  return options;
}

/**
 * Exact probability of rolling a bust (zero scoring combinations) with the given dice,
 * taking each die's individual face probabilities into account.
 */
export function calculateBustProbability(dice: readonly DieDefinition[]): number {
  if (dice.length === 0) {
    return 0;
  }

  // Only non-scoring faces (2, 3, 4, 6) with count <= 2 can appear in a bust roll.
  // State encoding: c2 * 27 + c3 * 9 + c4 * 3 + c6 (81 states total).
  let dp = new Float64Array(81);
  dp[0] = 1;

  for (const die of dice) {
    const next = new Float64Array(81);
    const p2 = die.probabilities[2];
    const p3 = die.probabilities[3];
    const p4 = die.probabilities[4];
    const p6 = die.probabilities[6];

    for (let s = 0; s < 81; s += 1) {
      const prob = dp[s]!;
      if (prob === 0) {
        continue;
      }
      const c2 = Math.floor(s / 27);
      const c3 = Math.floor((s % 27) / 9);
      const c4 = Math.floor((s % 9) / 3);
      const c6 = s % 3;

      if (c2 < 2 && p2 > 0) {
        next[s + 27] = next[s + 27]! + prob * p2;
      }
      if (c3 < 2 && p3 > 0) {
        next[s + 9] = next[s + 9]! + prob * p3;
      }
      if (c4 < 2 && p4 > 0) {
        next[s + 3] = next[s + 3]! + prob * p4;
      }
      if (c6 < 2 && p6 > 0) {
        next[s + 1] = next[s + 1]! + prob * p6;
      }
    }

    dp = next;
  }

  let bustProb = 0;
  for (let s = 0; s < 81; s += 1) {
    bustProb += dp[s]!;
  }
  return Math.min(1, Math.max(0, bustProb));
}

export interface ExactRollStats {
  readonly bustProbability: number;
  readonly hotDiceProbability: number;
  /** Expected value of the highest-scoring subset of the roll (0 on bust). */
  readonly expectedBestScore: number;
}

const rollStatsCache = new Map<string, ExactRollStats>();

function diceSetSignature(dice: readonly DieDefinition[]): string {
  return dice
    .map(
      (d) =>
        `${d.probabilities[1]},${d.probabilities[2]},${d.probabilities[3]},${d.probabilities[4]},${d.probabilities[5]},${d.probabilities[6]}`,
    )
    .sort()
    .join('|');
}

/**
 * Computes exact roll statistics (bust odds, hot-dice odds, expected best score)
 * for any set of up to 6 (potentially weighted) dice using exact DP over count multisets.
 */
export function calculateExactRollStats(dice: readonly DieDefinition[]): ExactRollStats {
  if (dice.length === 0) {
    return {
      bustProbability: 0,
      hotDiceProbability: 0,
      expectedBestScore: 0,
    };
  }

  const cacheKey = diceSetSignature(dice);
  const cached = rollStatsCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  let dist = new Map<string, { counts: CountsTuple; prob: number }>();
  dist.set('0,0,0,0,0,0', { counts: [0, 0, 0, 0, 0, 0, 0], prob: 1 });

  for (const die of dice) {
    const next = new Map<string, { counts: CountsTuple; prob: number }>();
    for (const entry of dist.values()) {
      for (const face of DIE_FACES) {
        const p = die.probabilities[face];
        if (p === 0) {
          continue;
        }
        const nextCounts = [...entry.counts] as [
          number,
          number,
          number,
          number,
          number,
          number,
          number,
        ];
        nextCounts[face] += 1;
        const key = countsKey(nextCounts);
        const existing = next.get(key);
        if (existing) {
          existing.prob += entry.prob * p;
        } else {
          next.set(key, { counts: nextCounts, prob: entry.prob * p });
        }
      }
    }
    dist = next;
  }

  let bustProbability = 0;
  let hotDiceProbability = 0;
  let expectedBestScore = 0;

  for (const { counts, prob } of dist.values()) {
    const values: DieFace[] = [];
    for (const face of DIE_FACES) {
      for (let i = 0; i < counts[face]!; i += 1) {
        values.push(face);
      }
    }
    const best = bestScoringSubset(values);
    if (!best) {
      bustProbability += prob;
      continue;
    }
    expectedBestScore += prob * best.breakdown.totalPoints;
    if (best.values.length === dice.length) {
      hotDiceProbability += prob;
    }
  }

  const stats: ExactRollStats = {
    bustProbability: Math.min(1, Math.max(0, bustProbability)),
    hotDiceProbability: Math.min(1, Math.max(0, hotDiceProbability)),
    expectedBestScore,
  };
  rollStatsCache.set(cacheKey, stats);
  return stats;
}
