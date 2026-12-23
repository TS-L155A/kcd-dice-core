import { canBankScore, dispatch, getActivePlayer, getHighestScore } from './engine.js';
import { defaultRng } from './rng.js';
import {
  calculateExactRollStats,
  getValidSelectionOptions,
  type ValidSelectionOption,
} from './scoring.js';
import {
  DICE_PER_PLAYER,
  GameError,
  type BotDifficulty,
  type DieDefinition,
  type DieInstance,
  type DispatchResult,
  type GameAction,
  type GameEvent,
  type GameState,
  type Rng,
} from './types.js';

function getRemainingDiceDefinitions(
  turnDice: readonly DieInstance[],
  selectedDieIds: readonly string[],
): readonly DieDefinition[] {
  const selectedSet = new Set(selectedDieIds);
  const remaining: DieDefinition[] = [];
  for (const die of turnDice) {
    if (die.status === 'rolled' && !selectedSet.has(die.id)) {
      remaining.push(die.definition);
    }
  }
  // Hot dice: if all 6 dice are held, next roll uses all 6 dice.
  if (remaining.length === 0) {
    return turnDice.map((d) => d.definition);
  }
  return remaining;
}

function getBestAllInOption(options: readonly ValidSelectionOption[]): ValidSelectionOption {
  let best = options[0]!;
  for (let i = 1; i < options.length; i += 1) {
    const candidate = options[i]!;
    if (
      candidate.breakdown.totalPoints > best.breakdown.totalPoints ||
      (candidate.breakdown.totalPoints === best.breakdown.totalPoints &&
        candidate.dieIds.length > best.dieIds.length)
    ) {
      best = candidate;
    }
  }
  return best;
}

function getOpponentMaxScore(state: GameState, playerId: string): number {
  let max = 0;
  for (const p of state.players) {
    if (!p.forfeited && p.id !== playerId && p.totalScore > max) {
      max = p.totalScore;
    }
  }
  return max;
}

function chooseEasyAction(state: GameState, options: readonly ValidSelectionOption[]): GameAction {
  const player = getActivePlayer(state);
  const best = getBestAllInOption(options);
  const totalTurnScore = state.turn.turnScore + best.breakdown.totalPoints;
  const canBank = canBankScore(state.config, player, totalTurnScore);
  const remaining = getRemainingDiceDefinitions(state.turn.dice, best.dieIds);
  const isHotDice =
    state.turn.dice.filter((d) => d.status === 'rolled').length === best.dieIds.length;

  if (!canBank) {
    return { type: 'KEEP_AND_ROLL', selectedDieIds: best.dieIds };
  }

  // In the final round, only bank when this turn can beat the current leader.
  if (state.finalRound) {
    const scoreToBeat = getHighestScore(state.players);
    if (player.totalScore + totalTurnScore <= scoreToBeat) {
      return { type: 'KEEP_AND_ROLL', selectedDieIds: best.dieIds };
    }
    return { type: 'KEEP_AND_BANK', selectedDieIds: best.dieIds };
  }

  // Outside the final round, stop as soon as the target is reached.
  if (player.totalScore + totalTurnScore >= state.config.targetScore) {
    return { type: 'KEEP_AND_BANK', selectedDieIds: best.dieIds };
  }

  if (isHotDice) {
    return totalTurnScore >= 400
      ? { type: 'KEEP_AND_BANK', selectedDieIds: best.dieIds }
      : { type: 'KEEP_AND_ROLL', selectedDieIds: best.dieIds };
  }

  if (totalTurnScore >= 300 || remaining.length <= 3) {
    return { type: 'KEEP_AND_BANK', selectedDieIds: best.dieIds };
  }

  return { type: 'KEEP_AND_ROLL', selectedDieIds: best.dieIds };
}

function pickMediumRollOption(
  state: GameState,
  options: readonly ValidSelectionOption[],
): { readonly option: ValidSelectionOption; readonly remainingCount: number; readonly isHotDice: boolean } {
  const rolledCount = state.turn.dice.filter((d) => d.status === 'rolled').length;

  let bestOption = options[0]!;
  let bestHeuristic = -Infinity;
  let bestRemaining = DICE_PER_PLAYER;
  let bestHot = false;

  for (const option of options) {
    const isHot = option.dieIds.length === rolledCount;
    const remainingCount = isHot ? DICE_PER_PLAYER : rolledCount - option.dieIds.length;
    const pts = option.breakdown.totalPoints;

    // Bonus for leaving more dice in the cup (avoids eagerly eating lone 5s at 50 pts).
    // Standard dice make each extra die in hand roughly worth ~70-100 pts of flexibility.
    const diePreservationBonus = isHot ? 320 : remainingCount * 85;
    const heuristic = pts + diePreservationBonus;

    if (
      heuristic > bestHeuristic ||
      (heuristic === bestHeuristic && pts > bestOption.breakdown.totalPoints)
    ) {
      bestHeuristic = heuristic;
      bestOption = option;
      bestRemaining = remainingCount;
      bestHot = isHot;
    }
  }

  return { option: bestOption, remainingCount: bestRemaining, isHotDice: bestHot };
}

function chooseMediumAction(
  state: GameState,
  options: readonly ValidSelectionOption[],
): GameAction {
  const player = getActivePlayer(state);
  const allIn = getBestAllInOption(options);
  const allInTotal = state.turn.turnScore + allIn.breakdown.totalPoints;
  const opponentMax = getOpponentMaxScore(state, player.id);

  // Always lock in a winning bank if eligible and not behind in final round.
  if (
    canBankScore(state.config, player, allInTotal) &&
    player.totalScore + allInTotal >= state.config.targetScore
  ) {
    if (!state.finalRound || player.totalScore + allInTotal > opponentMax) {
      return { type: 'KEEP_AND_BANK', selectedDieIds: allIn.dieIds };
    }
  }

  // In final round, if we cannot overtake the leader by banking, keep rolling smartly.
  if (state.finalRound && player.totalScore + allInTotal <= opponentMax) {
    const rollPick = pickMediumRollOption(state, options);
    return { type: 'KEEP_AND_ROLL', selectedDieIds: rollPick.option.dieIds };
  }

  const rollPick = pickMediumRollOption(state, options);
  const canBankAllIn = canBankScore(state.config, player, allInTotal);

  if (!canBankAllIn) {
    return { type: 'KEEP_AND_ROLL', selectedDieIds: rollPick.option.dieIds };
  }

  // Thresholds scaled by remaining dice count and how far behind we are.
  const deficit = Math.max(0, opponentMax - player.totalScore);
  const aggressionBonus = deficit >= 500 ? 150 : 0;

  let bankThreshold: number;
  if (rollPick.isHotDice) {
    bankThreshold = 900 + aggressionBonus;
  } else if (rollPick.remainingCount >= 5) {
    bankThreshold = 1000 + aggressionBonus;
  } else if (rollPick.remainingCount === 4) {
    bankThreshold = 650 + aggressionBonus;
  } else if (rollPick.remainingCount === 3) {
    bankThreshold = 400 + aggressionBonus;
  } else if (rollPick.remainingCount === 2) {
    bankThreshold = 250 + Math.floor(aggressionBonus / 2);
  } else {
    bankThreshold = 150;
  }

  if (allInTotal >= bankThreshold) {
    return { type: 'KEEP_AND_BANK', selectedDieIds: allIn.dieIds };
  }

  return { type: 'KEEP_AND_ROLL', selectedDieIds: rollPick.option.dieIds };
}

function chooseHardAction(state: GameState, options: readonly ValidSelectionOption[]): GameAction {
  const player = getActivePlayer(state);
  const allIn = getBestAllInOption(options);
  const allInTotal = state.turn.turnScore + allIn.breakdown.totalPoints;
  const opponentMax = getOpponentMaxScore(state, player.id);

  // If in final round, check whether banking all-in actually beats the leader.
  if (state.finalRound) {
    if (
      canBankScore(state.config, player, allInTotal) &&
      player.totalScore + allInTotal > opponentMax
    ) {
      return { type: 'KEEP_AND_BANK', selectedDieIds: allIn.dieIds };
    }
  } else if (
    canBankScore(state.config, player, allInTotal) &&
    player.totalScore + allInTotal >= state.config.targetScore &&
    player.totalScore + allInTotal >= opponentMax + 350
  ) {
    // Bank immediately if we cross the target with a comfortable lead.
    return { type: 'KEEP_AND_BANK', selectedDieIds: allIn.dieIds };
  }

  // Evaluate exact expected value for every valid selection using actual die probabilities.
  const scoreDiff = player.totalScore - opponentMax;
  const opponentCloseToWin = opponentMax >= state.config.targetScore - 400;
  // Slightly more aggressive when behind or when opponent is close to target; conservative when ahead.
  let riskMultiplier = 1.0;
  if (state.finalRound) {
    riskMultiplier = 1.6;
  } else if (opponentCloseToWin && scoreDiff < 0) {
    riskMultiplier = 1.25;
  } else if (scoreDiff >= 600) {
    riskMultiplier = 0.88;
  } else if (scoreDiff <= -600) {
    riskMultiplier = 1.15;
  }

  let bestRollOption = allIn;
  let bestRollEV = -Infinity;

  for (const option of options) {
    const turnTotalAfterKeep = state.turn.turnScore + option.breakdown.totalPoints;
    const remainingDice = getRemainingDiceDefinitions(state.turn.dice, option.dieIds);
    const stats = calculateExactRollStats(remainingDice);

    // Hot-dice bonus captures the extra upside of chaining another full 6-die roll.
    const hotDiceContinuationBonus = stats.hotDiceProbability * 220;
    // expectedBestScore and hotDiceProbability are already probability-weighted.
    // Apply bust risk only to the points currently exposed on the table.
    const futureGain = (stats.expectedBestScore + hotDiceContinuationBonus) * riskMultiplier;
    const evRoll = (1 - stats.bustProbability) * turnTotalAfterKeep + futureGain;

    if (
      evRoll > bestRollEV ||
      (evRoll === bestRollEV &&
        option.breakdown.totalPoints > bestRollOption.breakdown.totalPoints)
    ) {
      bestRollEV = evRoll;
      bestRollOption = option;
    }
  }

  // Must roll if below minimum bank threshold or behind in final round.
  if (!canBankScore(state.config, player, allInTotal)) {
    return { type: 'KEEP_AND_ROLL', selectedDieIds: bestRollOption.dieIds };
  }
  if (state.finalRound && player.totalScore + allInTotal <= opponentMax) {
    return { type: 'KEEP_AND_ROLL', selectedDieIds: bestRollOption.dieIds };
  }

  if (bestRollEV > allInTotal) {
    return { type: 'KEEP_AND_ROLL', selectedDieIds: bestRollOption.dieIds };
  }

  return { type: 'KEEP_AND_BANK', selectedDieIds: allIn.dieIds };
}

/**
 * Chooses the next legal action for the currently active bot player.
 */
export function chooseBotAction(state: GameState, difficultyOverride?: BotDifficulty): GameAction {
  if (state.status === 'finished') {
    throw new GameError('INVALID_STATE', 'Cannot choose bot action on a finished game.');
  }
  if (state.status === 'awaiting_roll') {
    return { type: 'ROLL_DICE' };
  }

  const player = getActivePlayer(state);
  const difficulty = difficultyOverride ?? player.botDifficulty ?? 'medium';
  const options = getValidSelectionOptions(state.turn.dice);
  if (options.length === 0) {
    throw new GameError('INVALID_STATE', 'No valid scoring options available in awaiting_decision.');
  }

  switch (difficulty) {
    case 'easy':
      return chooseEasyAction(state, options);
    case 'medium':
      return chooseMediumAction(state, options);
    case 'hard':
      return chooseHardAction(state, options);
  }
}

/**
 * Plays a full turn for the active bot player until the turn ends (bank/bust) or the game finishes.
 */
export function playBotTurn(
  state: GameState,
  rng: Rng = defaultRng,
  options?: { readonly difficultyOverride?: BotDifficulty; readonly maxSteps?: number },
): DispatchResult {
  const maxSteps = options?.maxSteps ?? 100;
  const startingTurnNumber = state.turn.turnNumber;
  let current = state;
  const collectedEvents: GameEvent[] = [];

  for (let step = 0; step < maxSteps; step += 1) {
    if (current.status === 'finished' || current.turn.turnNumber !== startingTurnNumber) {
      return { state: current, events: collectedEvents };
    }
    const action = chooseBotAction(current, options?.difficultyOverride);
    const result = dispatch(current, action, getActivePlayer(current).id, rng);
    current = result.state;
    collectedEvents.push(...result.events);
  }

  throw new GameError(
    'INVALID_STATE',
    `Bot turn exceeded safety limit of ${maxSteps} steps.`,
  );
}

/**
 * Simulates an entire game to completion when all players are controlled by bots.
 */
export function simulateBotGame(
  initialState: GameState,
  rng: Rng = defaultRng,
  maxSteps = 2000,
): DispatchResult {
  let current = initialState;
  const collectedEvents: GameEvent[] = [];

  for (let step = 0; step < maxSteps; step += 1) {
    if (current.status === 'finished') {
      return { state: current, events: collectedEvents };
    }
    const action = chooseBotAction(current);
    const result = dispatch(current, action, getActivePlayer(current).id, rng);
    current = result.state;
    collectedEvents.push(...result.events);
  }

  throw new GameError(
    'INVALID_STATE',
    `Bot simulation exceeded safety limit of ${maxSteps} steps.`,
  );
}
