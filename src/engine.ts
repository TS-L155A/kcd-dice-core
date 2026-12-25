import { createDieDefinition, createStandardDiceSet, createTurnDice, rollDie } from './dice.js';
import { defaultRng, randomInt } from './rng.js';
import { assignCombinationDieIds, hasScoringCombination, scoreSelection } from './scoring.js';
import {
  DICE_PER_PLAYER,
  DEFAULT_GAME_CONFIG,
  GameError,
  type AssignedScoreBreakdown,
  type CreateGameOptions,
  type DieFace,
  type DieInstance,
  type DispatchResult,
  type FinalRoundState,
  type GameAction,
  type GameConfig,
  type GameEvent,
  type GameState,
  type PlayerState,
  type Rng,
  type TurnState,
} from './types.js';

const RECENT_TURN_WINDOW = 5;

/**
 * Keeps events from the five most recent turns in the in-memory game state.
 * DispatchResult.events remains the complete event batch for the current transition.
 */
function appendRecentTurnEvents(
  state: GameState,
  emitted: readonly GameEvent[],
): readonly GameEvent[] {
  const allEvents = [...state.events, ...emitted];
  const latestTurnNumber = Math.max(
    state.turn.turnNumber,
    ...emitted.map((event) => event.turnNumber),
  );
  const firstRetainedTurn = Math.max(1, latestTurnNumber - RECENT_TURN_WINDOW + 1);
  return allEvents.filter((event) => event.turnNumber >= firstRetainedTurn);
}

/**
 * Returns the currently active player.
 */
export function getActivePlayer(state: GameState): PlayerState {
  const player = state.players[state.activePlayerIndex];
  if (!player) {
    throw new GameError('INVALID_STATE', `Invalid activePlayerIndex: ${state.activePlayerIndex}`);
  }
  return player;
}

/**
 * Returns the minimum total turn score required for the given player to bank points right now.
 */
export function getRequiredMinBankScore(config: GameConfig, player: PlayerState): number {
  if (config.minBankScore <= 0) {
    return 0;
  }
  if (config.minBankScoreMode === 'opening_only' && player.hasBankedOnce) {
    return 0;
  }
  return config.minBankScore;
}

/**
 * Checks whether a turn total can legally be banked by the specified player.
 */
export function canBankScore(
  config: GameConfig,
  player: PlayerState,
  turnTotalScore: number,
): boolean {
  return turnTotalScore >= getRequiredMinBankScore(config, player);
}

/**
 * Returns the highest score among all non-forfeited players.
 */
export function getHighestScore(players: readonly PlayerState[]): number {
  let max = -Infinity;
  for (const player of players) {
    if (!player.forfeited && player.totalScore > max) {
      max = player.totalScore;
    }
  }
  return max === -Infinity ? 0 : max;
}

/**
 * Creates a fresh immutable GameState from player definitions and optional configuration.
 */
export function createGame(options: CreateGameOptions, rng: Rng = defaultRng): GameState {
  const config: GameConfig = {
    ...DEFAULT_GAME_CONFIG,
    ...options.config,
  };

  if (!Number.isFinite(config.targetScore) || config.targetScore <= 0) {
    throw new GameError('INVALID_CONFIG', 'targetScore must be a positive finite number.');
  }
  if (!Number.isFinite(config.minBankScore) || config.minBankScore < 0) {
    throw new GameError('INVALID_CONFIG', 'minBankScore must be a non-negative finite number.');
  }
  if (config.minBankScoreMode !== 'every_turn' && config.minBankScoreMode !== 'opening_only') {
    throw new GameError('INVALID_CONFIG', `Invalid minBankScoreMode: ${String(config.minBankScoreMode)}`);
  }

  if (options.players.length < 2) {
    throw new GameError('INVALID_PLAYERS', 'At least 2 players are required to start a game.');
  }

  const seenIds = new Set<string>();
  const players: PlayerState[] = options.players.map((p) => {
    if (!p.id.trim()) {
      throw new GameError('INVALID_PLAYERS', 'Player id must be a non-empty string.');
    }
    if (!p.name.trim()) {
      throw new GameError('INVALID_PLAYERS', `Player "${p.id}" name must be a non-empty string.`);
    }
    if (seenIds.has(p.id)) {
      throw new GameError('INVALID_PLAYERS', `Duplicate player id: "${p.id}".`);
    }
    seenIds.add(p.id);

    const diceSet = p.diceSet ?? createStandardDiceSet();
    if (!Array.isArray(diceSet) || diceSet.length !== DICE_PER_PLAYER) {
      throw new GameError(
        'INVALID_PLAYERS',
        `Player "${p.id}" must have exactly ${DICE_PER_PLAYER} dice (got ${Array.isArray(diceSet) ? diceSet.length : 'invalid set'}).`,
      );
    }
    const validatedDiceSet = diceSet.map((die, index) => {
      if (!die || typeof die !== 'object' || typeof die.id !== 'string' ||
          typeof die.name !== 'string' || !die.probabilities || typeof die.probabilities !== 'object') {
        throw new GameError('INVALID_PLAYERS', `Player "${p.id}" has an invalid die definition at index ${index}.`);
      }
      try {
        return createDieDefinition(die);
      } catch (error) {
        throw new GameError(
          'INVALID_PLAYERS',
          `Player "${p.id}" has an invalid die definition at index ${index}: ${error instanceof Error ? error.message : 'invalid definition'}`,
        );
      }
    });

    const base: PlayerState = {
      id: p.id,
      name: p.name,
      kind: p.kind,
      diceSet: validatedDiceSet,
      totalScore: 0,
      hasBankedOnce: false,
      forfeited: false,
    };

    if (p.kind === 'bot') {
      return {
        ...base,
        botDifficulty: p.botDifficulty ?? 'medium',
      };
    }

    return base;
  });

  let startingIndex: number;
  if (options.startingPlayerIndex !== undefined) {
    if (
      !Number.isInteger(options.startingPlayerIndex) ||
      options.startingPlayerIndex < 0 ||
      options.startingPlayerIndex >= players.length
    ) {
      throw new GameError(
        'INVALID_CONFIG',
        `startingPlayerIndex must be in [0, ${players.length - 1}].`,
      );
    }
    startingIndex = options.startingPlayerIndex;
  } else {
    startingIndex = randomInt(rng, players.length);
  }

  const startingPlayer = players[startingIndex]!;
  const events: GameEvent[] = [
    {
      type: 'game_started',
      turnNumber: 1,
      startingPlayerId: startingPlayer.id,
      playerOrder: players.map((p) => p.id),
      targetScore: config.targetScore,
      minBankScore: config.minBankScore,
      allowFinalRound: config.allowFinalRound,
    },
    {
      type: 'turn_started',
      turnNumber: 1,
      playerId: startingPlayer.id,
      isFinalTurn: false,
    },
  ];

  const turn: TurnState = {
    turnNumber: 1,
    playerId: startingPlayer.id,
    turnScore: 0,
    rollNumber: 0,
    isHotDice: false,
    dice: createTurnDice(startingPlayer.id, startingPlayer.diceSet),
  };

  return {
    id: options.id ?? `game-${randomInt(rng, 1_000_000_000).toString(36)}`,
    status: 'awaiting_roll',
    config,
    players,
    activePlayerIndex: startingIndex,
    turn,
    finalRound: null,
    winnerId: null,
    winnerIds: [],
    isDraw: false,
    finishReason: null,
    events,
  };
}

function validateAndScoreSelection(
  turn: TurnState,
  selectedDieIds: readonly string[],
): {
  readonly selectedDice: readonly (DieInstance & { readonly value: DieFace })[];
  readonly breakdown: AssignedScoreBreakdown;
} {
  if (selectedDieIds.length === 0) {
    throw new GameError('INVALID_SELECTION', 'You must select at least one scoring die.');
  }

  const uniqueIds = new Set<string>();
  const dieById = new Map<string, DieInstance>();
  for (const die of turn.dice) {
    dieById.set(die.id, die);
  }

  const selectedDice: (DieInstance & { value: DieFace })[] = [];
  for (const id of selectedDieIds) {
    if (uniqueIds.has(id)) {
      throw new GameError('INVALID_SELECTION', `Duplicate die id in selection: "${id}".`);
    }
    uniqueIds.add(id);

    const die = dieById.get(id);
    if (!die) {
      throw new GameError('INVALID_SELECTION', `Unknown die id: "${id}".`);
    }
    if (die.status !== 'rolled' || die.value === null) {
      throw new GameError('INVALID_SELECTION', `Die "${id}" is not available from the current roll.`);
    }
    selectedDice.push(die as DieInstance & { value: DieFace });
  }

  const values = selectedDice.map((d) => d.value);
  const rawBreakdown = scoreSelection(values);
  if (!rawBreakdown) {
    throw new GameError(
      'INVALID_SELECTION',
      `Selection [${values.join(', ')}] contains non-scoring dice.`,
    );
  }

  const breakdown = assignCombinationDieIds(
    selectedDice.map((d) => ({ id: d.id, value: d.value })),
    rawBreakdown,
  );

  return { selectedDice, breakdown };
}

function finishGameByHighestScore(
  state: GameState,
  players: readonly PlayerState[],
  emitted: GameEvent[],
  reason: 'score_target' | 'forfeit' = 'score_target',
): DispatchResult {
  const contenders = players.filter((p) => !p.forfeited);
  const highest = getHighestScore(players);
  const winners = contenders.filter((p) => p.totalScore === highest);
  const isDraw = reason !== 'forfeit' && winners.length > 1;
  const winnerIds = winners.map((p) => p.id);
  const winnerId = isDraw ? null : (winnerIds[0] ?? null);
  const finishReason = isDraw ? 'draw' : reason;

  emitted.push({
    type: 'game_finished',
    turnNumber: state.turn.turnNumber,
    reason: finishReason,
    winnerId,
    winnerIds,
    isDraw,
    finalScores: players.map((p) => ({ playerId: p.id, score: p.totalScore })),
  });

  const nextState: GameState = {
    ...state,
    status: 'finished',
    players,
    winnerId,
    winnerIds,
    isDraw,
    finishReason,
    events: appendRecentTurnEvents(state, emitted),
  };

  return { state: nextState, events: emitted };
}

function findNextActivePlayerIndex(players: readonly PlayerState[], fromIndex: number): number {
  const count = players.length;
  for (let offset = 1; offset <= count; offset += 1) {
    const idx = (fromIndex + offset) % count;
    if (!players[idx]!.forfeited) {
      return idx;
    }
  }
  return fromIndex;
}

function advanceTurn(
  state: GameState,
  players: readonly PlayerState[],
  finalRound: FinalRoundState | null,
  emitted: GameEvent[],
): DispatchResult {
  const nextTurnNumber = state.turn.turnNumber + 1;

  if (finalRound) {
    if (finalRound.remainingPlayerIds.length === 0) {
      return finishGameByHighestScore(state, players, emitted, 'score_target');
    }

    const eligibleQueue = finalRound.remainingPlayerIds.filter((id) =>
      players.some((player) => player.id === id && !player.forfeited),
    );
    if (eligibleQueue.length === 0) return finishGameByHighestScore(state, players, emitted, 'score_target');
    const [nextPlayerId, ...restQueue] = eligibleQueue;
    const nextIndex = players.findIndex((p) => p.id === nextPlayerId);
    const nextPlayer = players[nextIndex]!;
    const updatedFinalRound: FinalRoundState = {
      ...finalRound,
      remainingPlayerIds: restQueue,
    };

    emitted.push({
      type: 'turn_started',
      turnNumber: nextTurnNumber,
      playerId: nextPlayer.id,
      isFinalTurn: true,
    });

    const nextState: GameState = {
      ...state,
      status: 'awaiting_roll',
      players,
      activePlayerIndex: nextIndex,
      finalRound: updatedFinalRound,
      turn: {
        turnNumber: nextTurnNumber,
        playerId: nextPlayer.id,
        turnScore: 0,
        rollNumber: 0,
        isHotDice: false,
        dice: createTurnDice(nextPlayer.id, nextPlayer.diceSet),
      },
      events: appendRecentTurnEvents(state, emitted),
    };

    return { state: nextState, events: emitted };
  }

  const nextIndex = findNextActivePlayerIndex(players, state.activePlayerIndex);
  const nextPlayer = players[nextIndex]!;

  emitted.push({
    type: 'turn_started',
    turnNumber: nextTurnNumber,
    playerId: nextPlayer.id,
    isFinalTurn: false,
  });

  const nextState: GameState = {
    ...state,
    status: 'awaiting_roll',
    players,
    activePlayerIndex: nextIndex,
    finalRound: null,
    turn: {
      turnNumber: nextTurnNumber,
      playerId: nextPlayer.id,
      turnScore: 0,
      rollNumber: 0,
      isHotDice: false,
      dice: createTurnDice(nextPlayer.id, nextPlayer.diceSet),
    },
    events: appendRecentTurnEvents(state, emitted),
  };

  return { state: nextState, events: emitted };
}

function handleRollDice(state: GameState, rng: Rng): DispatchResult {
  if (state.status !== 'awaiting_roll') {
    throw new GameError(
      'INVALID_STATE',
      `Cannot roll dice while game status is "${state.status}".`,
    );
  }

  const wasHotDice = state.turn.isHotDice;
  const rolledDiceInfo: { id: string; value: DieFace }[] = [];
  const nextDice: DieInstance[] = state.turn.dice.map((die) => {
    if (die.status === 'in_cup') {
      const value = rollDie(die.definition, rng);
      rolledDiceInfo.push({ id: die.id, value });
      return {
        ...die,
        value,
        status: 'rolled' as const,
      };
    }
    return die;
  });

  if (rolledDiceInfo.length === 0) {
    throw new GameError('INVALID_STATE', 'No dice available in cup to roll.');
  }

  const nextRollNumber = state.turn.rollNumber + 1;
  const emitted: GameEvent[] = [
    {
      type: 'dice_rolled',
      turnNumber: state.turn.turnNumber,
      playerId: state.turn.playerId,
      rollNumber: nextRollNumber,
      wasHotDice,
      rolledDice: rolledDiceInfo,
    },
  ];

  const rolledValues = rolledDiceInfo.map((d) => d.value);
  if (!hasScoringCombination(rolledValues)) {
    emitted.push({
      type: 'turn_busted',
      turnNumber: state.turn.turnNumber,
      playerId: state.turn.playerId,
      lostPoints: state.turn.turnScore,
      rolledDice: rolledDiceInfo,
    });
    return advanceTurn(state, state.players, state.finalRound, emitted);
  }

  const nextState: GameState = {
    ...state,
    status: 'awaiting_decision',
    turn: {
      ...state.turn,
      rollNumber: nextRollNumber,
      isHotDice: false,
      dice: nextDice,
    },
    events: appendRecentTurnEvents(state, emitted),
  };

  return { state: nextState, events: emitted };
}

function handleKeepAndRoll(
  state: GameState,
  selectedDieIds: readonly string[],
): DispatchResult {
  if (state.status !== 'awaiting_decision') {
    throw new GameError(
      'INVALID_STATE',
      `Cannot keep dice while game status is "${state.status}".`,
    );
  }

  const { selectedDice, breakdown } = validateAndScoreSelection(state.turn, selectedDieIds);
  const selectedIdSet = new Set(selectedDice.map((d) => d.id));
  const turnScoreAfter = state.turn.turnScore + breakdown.totalPoints;

  let remainingDiceCount = 0;
  for (const die of state.turn.dice) {
    if (die.status === 'rolled' && !selectedIdSet.has(die.id)) {
      remainingDiceCount += 1;
    }
  }

  const hotDiceTriggered = remainingDiceCount === 0;
  const nextDice: DieInstance[] = state.turn.dice.map((die) => {
    if (hotDiceTriggered) {
      return {
        ...die,
        value: null,
        status: 'in_cup' as const,
      };
    }
    if (selectedIdSet.has(die.id)) {
      return {
        ...die,
        status: 'held' as const,
      };
    }
    if (die.status === 'rolled') {
      return {
        ...die,
        value: null,
        status: 'in_cup' as const,
      };
    }
    return die;
  });

  const emitted: GameEvent[] = [
    {
      type: 'dice_kept',
      turnNumber: state.turn.turnNumber,
      playerId: state.turn.playerId,
      keptDieIds: selectedDice.map((d) => d.id),
      keptValues: selectedDice.map((d) => d.value),
      points: breakdown.totalPoints,
      combinations: breakdown.combinations,
      turnScoreAfter,
      remainingDiceCount: hotDiceTriggered ? DICE_PER_PLAYER : remainingDiceCount,
      hotDiceTriggered,
    },
  ];

  const nextState: GameState = {
    ...state,
    status: 'awaiting_roll',
    turn: {
      ...state.turn,
      turnScore: turnScoreAfter,
      isHotDice: hotDiceTriggered,
      dice: nextDice,
    },
    events: appendRecentTurnEvents(state, emitted),
  };

  return { state: nextState, events: emitted };
}

function handleKeepAndBank(
  state: GameState,
  selectedDieIds: readonly string[],
): DispatchResult {
  if (state.status !== 'awaiting_decision') {
    throw new GameError(
      'INVALID_STATE',
      `Cannot bank points while game status is "${state.status}".`,
    );
  }

  const activePlayer = getActivePlayer(state);
  const { selectedDice, breakdown } = validateAndScoreSelection(state.turn, selectedDieIds);
  const selectedIdSet = new Set(selectedDice.map((d) => d.id));
  const bankedPoints = state.turn.turnScore + breakdown.totalPoints;

  const requiredMin = getRequiredMinBankScore(state.config, activePlayer);
  if (bankedPoints < requiredMin) {
    throw new GameError(
      'BELOW_MIN_BANK_SCORE',
      `Need at least ${requiredMin} points to bank this turn (got ${bankedPoints}).`,
    );
  }

  let remainingDiceCount = 0;
  for (const die of state.turn.dice) {
    if (die.status === 'rolled' && !selectedIdSet.has(die.id)) {
      remainingDiceCount += 1;
    }
  }
  const hotDiceTriggered = remainingDiceCount === 0;
  const totalScoreAfter = activePlayer.totalScore + bankedPoints;

  const updatedPlayers = state.players.map((p, idx) =>
    idx === state.activePlayerIndex
      ? {
          ...p,
          totalScore: totalScoreAfter,
          hasBankedOnce: true,
        }
      : p,
  );

  const emitted: GameEvent[] = [
    {
      type: 'dice_kept',
      turnNumber: state.turn.turnNumber,
      playerId: activePlayer.id,
      keptDieIds: selectedDice.map((d) => d.id),
      keptValues: selectedDice.map((d) => d.value),
      points: breakdown.totalPoints,
      combinations: breakdown.combinations,
      turnScoreAfter: bankedPoints,
      remainingDiceCount,
      hotDiceTriggered,
    },
    {
      type: 'points_banked',
      turnNumber: state.turn.turnNumber,
      playerId: activePlayer.id,
      bankedPoints,
      totalScoreAfter,
    },
  ];

  // Immediate win when final round is disabled.
  if (!state.config.allowFinalRound && totalScoreAfter >= state.config.targetScore) {
    return finishGameByHighestScore(state, updatedPlayers, emitted, 'score_target');
  }

  // Trigger final round if not already started and target is reached.
  if (!state.finalRound && totalScoreAfter >= state.config.targetScore) {
    const remainingPlayerIds: string[] = [];
    for (let offset = 1; offset < updatedPlayers.length; offset += 1) {
      const idx = (state.activePlayerIndex + offset) % updatedPlayers.length;
      const candidate = updatedPlayers[idx]!;
      if (!candidate.forfeited) {
        remainingPlayerIds.push(candidate.id);
      }
    }

    if (remainingPlayerIds.length === 0) {
      return finishGameByHighestScore(state, updatedPlayers, emitted, 'score_target');
    }

    const finalRound: FinalRoundState = {
      triggeredByPlayerId: activePlayer.id,
      remainingPlayerIds,
    };

    emitted.push({
      type: 'final_round_started',
      turnNumber: state.turn.turnNumber,
      triggeredByPlayerId: activePlayer.id,
      scoreToBeat: totalScoreAfter,
      remainingPlayerIds,
    });

    return advanceTurn(state, updatedPlayers, finalRound, emitted);
  }

  return advanceTurn(state, updatedPlayers, state.finalRound, emitted);
}

function handleSkipTurn(state: GameState, playerId: string): DispatchResult {
  if (state.status === 'finished') throw new GameError('INVALID_STATE', 'Game is already finished.');
  const activePlayer = getActivePlayer(state);
  if (activePlayer.id !== playerId || state.turn.playerId !== playerId) {
    throw new GameError('UNAUTHORIZED_ACTION', 'Only the active player turn can be skipped.');
  }
  const emitted: GameEvent[] = [{
    type: 'turn_skipped', turnNumber: state.turn.turnNumber, playerId, lostPoints: state.turn.turnScore,
  }];
  return advanceTurn(state, state.players, state.finalRound, emitted);
}

function handleForfeit(state: GameState, playerId: string): DispatchResult {
  if (state.status === 'finished') {
    throw new GameError('INVALID_STATE', 'Game is already finished.');
  }

  const playerIndex = state.players.findIndex((p) => p.id === playerId);
  if (playerIndex === -1) {
    throw new GameError('UNKNOWN_PLAYER', `Unknown player id: "${playerId}".`);
  }
  const target = state.players[playerIndex]!;
  if (target.forfeited) {
    throw new GameError('PLAYER_ALREADY_FORFEITED', `Player "${playerId}" already forfeited.`);
  }

  const updatedPlayers = state.players.map((p, idx) =>
    idx === playerIndex ? { ...p, forfeited: true } : p,
  );

  const emitted: GameEvent[] = [
    {
      type: 'player_forfeited',
      turnNumber: state.turn.turnNumber,
      playerId,
    },
  ];

  const remainingActive = updatedPlayers.filter((p) => !p.forfeited);
  if (remainingActive.length === 1) {
    return finishGameByHighestScore(state, updatedPlayers, emitted, 'forfeit');
  }

  const updatedFinalRound: FinalRoundState | null = state.finalRound
    ? {
        ...state.finalRound,
        remainingPlayerIds: state.finalRound.remainingPlayerIds.filter((id) => id !== playerId),
      }
    : null;

  if (playerIndex === state.activePlayerIndex) {
    return advanceTurn(state, updatedPlayers, updatedFinalRound, emitted);
  }

  const nextState: GameState = {
    ...state,
    players: updatedPlayers,
    finalRound: updatedFinalRound,
    events: appendRecentTurnEvents(state, emitted),
  };

  return { state: nextState, events: emitted };
}

/**
 * Pure state machine transition function: applies an action and returns the next state and new events.
 */
export function dispatch(
  state: GameState,
  action: GameAction,
  actorPlayerId: string,
  rng: Rng = defaultRng,
): DispatchResult {
  const actor = state.players.find((player) => player.id === actorPlayerId);
  if (!actor) {
    throw new GameError('UNKNOWN_PLAYER', `Unknown actor player id: "${actorPlayerId}".`);
  }
  if (actor.forfeited) {
    throw new GameError('PLAYER_ALREADY_FORFEITED', `Player "${actorPlayerId}" has forfeited.`);
  }

  if (action.type === 'FORFEIT') {
    return handleForfeit(state, actorPlayerId);
  }
  if (action.type === 'SKIP_TURN') {
    return handleSkipTurn(state, actorPlayerId);
  }

  const activePlayer = getActivePlayer(state);
  if (actorPlayerId !== activePlayer.id || state.turn.playerId !== activePlayer.id) {
    throw new GameError(
      'UNAUTHORIZED_ACTION',
      `Player "${actorPlayerId}" cannot act during player "${activePlayer.id}"'s turn.`,
    );
  }

  switch (action.type) {
    case 'ROLL_DICE':
      return handleRollDice(state, rng);
    case 'KEEP_AND_ROLL':
      return handleKeepAndRoll(state, action.selectedDieIds);
    case 'KEEP_AND_BANK':
      return handleKeepAndBank(state, action.selectedDieIds);
  }
}
