import { describe, expect, it } from 'vitest';
import {
  chooseBotAction,
  createDieDefinition,
  createGame,
  createSeededRng,
  getActivePlayer,
  dispatch as dispatchWithActor,
  playBotTurn,
  simulateBotGame,
  type DieFace,
  type GameAction,
  type Rng,
  type GameState,
} from '../src/index.js';

function dispatch(state: ReturnType<typeof createGame>, action: GameAction, rng?: Rng) {
  return dispatchWithActor(state, action, getActivePlayer(state).id, rng);
}

function createFixedFacesRng(faces: readonly DieFace[]): Rng {
  let index = 0;
  return {
    next(): number {
      const face = faces[index % faces.length]!;
      index += 1;
      return (face - 0.5) / 6;
    },
  };
}

describe('bots', () => {
  it('never tries to bank below minBankScore across all difficulties', () => {
    for (const difficulty of ['easy', 'medium', 'hard'] as const) {
      let state = createGame({
        players: [
          { id: 'b1', name: 'Bot', kind: 'bot', botDifficulty: difficulty },
          { id: 'b2', name: 'Opp', kind: 'bot', botDifficulty: 'easy' },
        ],
        config: { minBankScore: 150 },
        startingPlayerIndex: 0,
      });

      // Only a single 1 (100 < 150) is scoring
      state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 2, 2, 3, 4, 6])).state;
      const action = chooseBotAction(state);
      expect(action.type).toBe('KEEP_AND_ROLL');
    }
  });

  it('distinguishes easy vs medium/hard die selection (holding back lone 5)', () => {
    let state = createGame({
      players: [
        { id: 'b1', name: 'Bot', kind: 'bot' },
        { id: 'b2', name: 'Opp', kind: 'bot' },
      ],
      startingPlayerIndex: 0,
    });

    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 5, 2, 2, 3, 3])).state;

    const easyAction = chooseBotAction(state, 'easy');
    const mediumAction = chooseBotAction(state, 'medium');
    const hardAction = chooseBotAction(state, 'hard');

    // Easy eagerly keeps both 1 and 5
    expect(easyAction.type).toBe('KEEP_AND_ROLL');
    if (easyAction.type === 'KEEP_AND_ROLL') {
      expect(easyAction.selectedDieIds).toHaveLength(2);
    }

    // Medium and Hard keep only the 1 to roll 5 dice instead of 4
    expect(mediumAction.type).toBe('KEEP_AND_ROLL');
    if (mediumAction.type === 'KEEP_AND_ROLL') {
      expect(mediumAction.selectedDieIds).toHaveLength(1);
    }

    expect(hardAction.type).toBe('KEEP_AND_ROLL');
    if (hardAction.type === 'KEEP_AND_ROLL') {
      expect(hardAction.selectedDieIds).toHaveLength(1);
    }
  });

  it('easy bot does not bank a target-reaching score when it would still lose the final round', () => {
    let state = createGame({
      players: [
        { id: 'b1', name: 'Ptacek', kind: 'bot', botDifficulty: 'easy' },
        { id: 'b2', name: 'Opponent', kind: 'human' },
      ],
      config: { targetScore: 1000 },
      startingPlayerIndex: 0,
    });
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 1, 1, 2, 3, 4])).state;
    const finalRoundState: GameState = {
      ...state,
      players: state.players.map((player) => ({
        ...player,
        totalScore: player.id === 'b1' ? 300 : 1500,
      })),
      finalRound: { triggeredByPlayerId: 'b2', remainingPlayerIds: ['b1'] },
    };

    expect(chooseBotAction(finalRoundState, 'easy').type).toBe('KEEP_AND_ROLL');
  });

  it('hard bot adapts to weighted dice sets (pushes harder with lucky dice)', () => {
    const luckyDie = createDieDefinition(
      {
        id: 'lucky-one',
        name: 'Lucky One',
        probabilities: { 1: 0.7, 2: 0.05, 3: 0.05, 4: 0.05, 5: 0.1, 6: 0.05 },
      },
      { normalize: true },
    );

    const fairGame = dispatch(
      createGame({
        players: [
          { id: 'b1', name: 'Fair', kind: 'bot', botDifficulty: 'hard' },
          { id: 'b2', name: 'Opp', kind: 'bot', botDifficulty: 'hard' },
        ],
        startingPlayerIndex: 0,
      }),
      { type: 'ROLL_DICE' },
      createFixedFacesRng([1, 1, 1, 2, 3, 4]),
    ).state;

    // Raw CDF samples matching luckyDie probabilities so it actually rolls [1, 1, 1, 2, 3, 4].
    const luckySamples = [0.1, 0.2, 0.3, 0.72, 0.77, 0.82];
    let sampleIdx = 0;
    const luckyRng: Rng = { next: () => luckySamples[sampleIdx++] ?? 0.72 };

    const luckyGame = dispatch(
      createGame({
        players: [
          { id: 'b1', name: 'Lucky', kind: 'bot', botDifficulty: 'hard', diceSet: Array(6).fill(luckyDie) },
          { id: 'b2', name: 'Opp', kind: 'bot', botDifficulty: 'hard' },
        ],
        startingPlayerIndex: 0,
      }),
      { type: 'ROLL_DICE' },
      luckyRng,
    ).state;

    // Confirm both rolled the exact same faces [1, 1, 1, 2, 3, 4].
    expect(fairGame.turn.dice.map((d) => d.value)).toEqual([1, 1, 1, 2, 3, 4]);
    expect(luckyGame.turn.dice.map((d) => d.value)).toEqual([1, 1, 1, 2, 3, 4]);

    // With fair dice and 1000 on 3 remaining dice, hard bot should bank 1000.
    expect(chooseBotAction(fairGame, 'hard').type).toBe('KEEP_AND_BANK');
    // With 80% scoring lucky dice, hard bot correctly keeps rolling!
    expect(chooseBotAction(luckyGame, 'hard').type).toBe('KEEP_AND_ROLL');
  });

  it('plays full bot turn and completes full 2-player and 3-player simulations cleanly', () => {
    const rng = createSeededRng(2026);
    const start = createGame(
      {
        players: [
          { id: 'e', name: 'Easy', kind: 'bot', botDifficulty: 'easy' },
          { id: 'm', name: 'Medium', kind: 'bot', botDifficulty: 'medium' },
          { id: 'h', name: 'Hard', kind: 'bot', botDifficulty: 'hard' },
        ],
        config: { targetScore: 2000 },
      },
      rng,
    );

    const turnResult = playBotTurn(start, rng);
    expect(turnResult.state.turn.turnNumber).toBe(2);

    const finished = simulateBotGame(turnResult.state, rng);
    expect(finished.state.status).toBe('finished');
    expect(finished.state.events.at(-1)?.type).toBe('game_finished');
  });

  it('hard bot outperforms easy bot over a batch of simulated matches', () => {
    let hardWins = 0;
    let easyWins = 0;
    const games = 200;

    for (let i = 0; i < games; i += 1) {
      const rng = createSeededRng(1000 + i);
      const game = createGame(
        {
          players: [
            { id: 'hard', name: 'Hard', kind: 'bot', botDifficulty: 'hard' },
            { id: 'easy', name: 'Easy', kind: 'bot', botDifficulty: 'easy' },
          ],
          config: { targetScore: 2000 },
        },
        rng,
      );
      const res = simulateBotGame(game, rng);
      if (res.state.winnerId === 'hard') hardWins += 1;
      if (res.state.winnerId === 'easy') easyWins += 1;
    }

    expect(hardWins).toBeGreaterThan(easyWins);
  });
});
