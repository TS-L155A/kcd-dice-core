import {
  DICE_PER_PLAYER,
  DIE_FACES,
  GameError,
  type DieDefinition,
  type DieFace,
  type DieInstance,
  type FaceProbabilities,
  type Rng,
} from './types.js';

const PROBABILITY_SUM_EPSILON = 1e-6;

export const FAIR_PROBABILITIES: FaceProbabilities = Object.freeze({
  1: 1 / 6,
  2: 1 / 6,
  3: 1 / 6,
  4: 1 / 6,
  5: 1 / 6,
  6: 1 / 6,
});

/**
 * Validates and creates a normalized DieDefinition.
 * Accepts either normalized probabilities (summing to 1) or positive weights when normalize=true.
 */
export function createDieDefinition(
  input: {
    id: string;
    name: string;
    probabilities: FaceProbabilities;
    metadata?: Readonly<Record<string, unknown>>;
  },
  options?: { normalize?: boolean },
): DieDefinition {
  if (!input.id.trim()) {
    throw new GameError('INVALID_CONFIG', 'Die id must be a non-empty string.');
  }
  if (!input.name.trim()) {
    throw new GameError('INVALID_CONFIG', 'Die name must be a non-empty string.');
  }

  let sum = 0;
  for (const face of DIE_FACES) {
    const p = input.probabilities[face];
    if (typeof p !== 'number' || !Number.isFinite(p) || p < 0) {
      throw new GameError(
        'INVALID_CONFIG',
        `Die "${input.id}" probability for face ${face} must be a non-negative finite number.`,
      );
    }
    sum += p;
  }

  if (sum <= 0) {
    throw new GameError(
      'INVALID_CONFIG',
      `Die "${input.id}" must have at least one face with positive probability.`,
    );
  }

  const normalize = options?.normalize ?? false;
  if (!normalize && Math.abs(sum - 1) > PROBABILITY_SUM_EPSILON) {
    throw new GameError(
      'INVALID_CONFIG',
      `Die "${input.id}" probabilities must sum to 1 (got ${sum.toFixed(6)}).`,
    );
  }

  const normalized: FaceProbabilities = normalize
    ? Object.freeze({
        1: input.probabilities[1] / sum,
        2: input.probabilities[2] / sum,
        3: input.probabilities[3] / sum,
        4: input.probabilities[4] / sum,
        5: input.probabilities[5] / sum,
        6: input.probabilities[6] / sum,
      })
    : Object.freeze({
        1: input.probabilities[1],
        2: input.probabilities[2],
        3: input.probabilities[3],
        4: input.probabilities[4],
        5: input.probabilities[5],
        6: input.probabilities[6],
      });

  const base: DieDefinition = {
    id: input.id,
    name: input.name,
    probabilities: normalized,
  };

  if (input.metadata !== undefined) {
    return Object.freeze({ ...base, metadata: Object.freeze({ ...input.metadata }) });
  }

  return Object.freeze(base);
}

/**
 * Standard fair 6-sided die (each face has probability 1/6).
 */
export const STANDARD_DIE: DieDefinition = createDieDefinition({
  id: 'standard',
  name: 'Standard Die',
  probabilities: FAIR_PROBABILITIES,
});

/**
 * Creates a standard set of 6 fair dice.
 */
export function createStandardDiceSet(): readonly DieDefinition[] {
  return Array.from({ length: DICE_PER_PLAYER }, () => STANDARD_DIE);
}

/**
 * Rolls a single die using its face probability distribution.
 */
export function rollDie(die: DieDefinition, rng: Rng): DieFace {
  const sample = rng.next();
  const clamped = sample >= 1 ? 1 - Number.EPSILON : Math.max(0, sample);
  let cumulative = 0;

  for (const face of DIE_FACES) {
    cumulative += die.probabilities[face];
    if (clamped < cumulative) {
      return face;
    }
  }

  // Fallback for floating point rounding: return last face with positive probability.
  for (let i = DIE_FACES.length - 1; i >= 0; i -= 1) {
    const face = DIE_FACES[i]!;
    if (die.probabilities[face] > 0) {
      return face;
    }
  }

  return 6;
}

/**
 * Instantiates a player's 6 dice inside the cup for the start of a turn.
 */
export function createTurnDice(playerId: string, diceSet: readonly DieDefinition[]): readonly DieInstance[] {
  return diceSet.map((definition, index) => ({
    id: `${playerId}-d${index}`,
    definition,
    value: null,
    status: 'in_cup' as const,
  }));
}
