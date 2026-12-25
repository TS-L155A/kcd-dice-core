import { describe, expect, it } from 'vitest';
import {
  createDieDefinition,
  createGame,
  createSeededRng,
  dispatch as dispatchWithActor,
  GameError,
  getActivePlayer,
  type DieFace,
  type GameAction,
  type GameState,
  type Rng,
} from '../src/index.js';

function dispatch(state: GameState, action: GameAction, rng?: Rng) {
  return dispatchWithActor(state, action, getActivePlayer(state).id, rng);
}

/**
 * Helper RNG that emits exact die faces in sequence (mapping face f to sample in [(f-1)/6, f/6)).
 */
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

function getRolledIdsByFace(state: GameState, targetFaces: readonly DieFace[]): string[] {
  const pool = state.turn.dice.filter((d) => d.status === 'rolled' && d.value !== null);
  const picked: string[] = [];
  const used = new Set<string>();
  for (const face of targetFaces) {
    const match = pool.find((d) => d.value === face && !used.has(d.id));
    if (!match) {
      throw new Error(`Could not find rolled die with face ${face}`);
    }
    used.add(match.id);
    picked.push(match.id);
  }
  return picked;
}

describe('engine', () => {
  it('validates players and config on createGame', () => {
    expect(() =>
      createGame({
        players: [{ id: 'p1', name: 'Only One', kind: 'human' }],
      }),
    ).toThrow(GameError);

    expect(() =>
      createGame({
        players: [
          { id: 'p1', name: 'A', kind: 'human' },
          { id: 'p1', name: 'B', kind: 'human' },
        ],
      }),
    ).toThrow(/Duplicate player id/);

    expect(() =>
      createGame({
        players: [
          { id: 'p1', name: 'A', kind: 'human' },
          { id: 'p2', name: 'B', kind: 'human' },
        ],
        config: { targetScore: 0 },
      }),
    ).toThrow(/targetScore/);
  });

  it('rejects invalid custom dice definitions in createGame', () => {
    const invalidDie = {
      id: 'weighted-bad',
      name: 'Invalid die',
      probabilities: { 1: 2, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
    };
    expect(() => createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human', diceSet: Array(6).fill(invalidDie) as never },
        { id: 'p2', name: 'Bob', kind: 'human' },
      ],
    })).toThrow(/probabilities must sum to 1/);
  });

  it('uses RNG coin flip to pick starting player deterministically', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 30; seed += 1) {
      const game = createGame(
        {
          players: [
            { id: 'p1', name: 'Alice', kind: 'human' },
            { id: 'p2', name: 'Bob', kind: 'human' },
          ],
        },
        createSeededRng(seed),
      );
      seen.add(getActivePlayer(game).id);
    }
    expect(seen).toEqual(new Set(['p1', 'p2']));
  });

  it('enforces minBankScore (150 by default) and rejects dead dice selections', () => {
    let state = createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human' },
        { id: 'p2', name: 'Bob', kind: 'human' },
      ],
      startingPlayerIndex: 0,
    });

    const roll = createFixedFacesRng([1, 2, 2, 3, 4, 6]);
    state = dispatch(state, { type: 'ROLL_DICE' }, roll).state;
    expect(state.status).toBe('awaiting_decision');

    const oneId = getRolledIdsByFace(state, [1]);
    const deadTwoId = getRolledIdsByFace(state, [2]);

    // Dead die rejected
    expect(() =>
      dispatch(state, { type: 'KEEP_AND_ROLL', selectedDieIds: [...oneId, ...deadTwoId] }),
    ).toThrow(GameError);

    // 100 < 150 minBankScore rejected
    expect(() =>
      dispatch(state, { type: 'KEEP_AND_BANK', selectedDieIds: oneId }),
    ).toThrow(/at least 150/);

    // Keeping 100 and rolling again is allowed
    const afterKeep = dispatch(state, { type: 'KEEP_AND_ROLL', selectedDieIds: oneId });
    expect(afterKeep.state.status).toBe('awaiting_roll');
    expect(afterKeep.state.turn.turnScore).toBe(100);
  });

  it('supports partial selection of a triple (taking one 1 out of 1-1-1)', () => {
    let state = createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human' },
        { id: 'p2', name: 'Bob', kind: 'human' },
      ],
      startingPlayerIndex: 0,
    });

    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 1, 1, 2, 3, 4])).state;
    const singleOne = getRolledIdsByFace(state, [1]);

    const res = dispatch(state, { type: 'KEEP_AND_ROLL', selectedDieIds: singleOne });
    expect(res.state.turn.turnScore).toBe(100);
    expect(res.state.turn.dice.filter((d) => d.status === 'in_cup')).toHaveLength(5);
    expect(res.state.turn.dice.filter((d) => d.status === 'held')).toHaveLength(1);
  });

  it('does NOT combine sets across separate rolls', () => {
    let state = createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human' },
        { id: 'p2', name: 'Bob', kind: 'human' },
      ],
      startingPlayerIndex: 0,
    });

    // Roll 1: two 5s (100 pts)
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([5, 5, 2, 3, 4, 6])).state;
    const twoFives = getRolledIdsByFace(state, [5, 5]);
    state = dispatch(state, { type: 'KEEP_AND_ROLL', selectedDieIds: twoFives }).state;
    expect(state.turn.turnScore).toBe(100);

    // Roll 2 (4 dice): another 5 -> only +50 (total 150), NOT triple 5s (500)!
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([5, 2, 3, 4])).state;
    const oneFive = getRolledIdsByFace(state, [5]);
    const banked = dispatch(state, { type: 'KEEP_AND_BANK', selectedDieIds: oneFive });

    expect(banked.state.players[0]!.totalScore).toBe(150);
    expect(banked.events.some((e) => e.type === 'points_banked' && e.bankedPoints === 150)).toBe(
      true,
    );
  });

  it('triggers hot dice when all 6 dice are scored and lets player continue or bust', () => {
    let state = createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human' },
        { id: 'p2', name: 'Bob', kind: 'human' },
      ],
      startingPlayerIndex: 0,
    });

    // Straight 1-6 (1500) -> hot dice!
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 2, 3, 4, 5, 6])).state;
    const allIds = state.turn.dice.map((d) => d.id);

    const keepHot = dispatch(state, { type: 'KEEP_AND_ROLL', selectedDieIds: allIds });
    expect(keepHot.state.turn.turnScore).toBe(1500);
    expect(keepHot.state.turn.isHotDice).toBe(true);
    expect(keepHot.state.turn.dice.every((d) => d.status === 'in_cup')).toBe(true);
    expect(keepHot.events[0]).toMatchObject({ type: 'dice_kept', hotDiceTriggered: true });

    // Next roll of 6 busts -> lose all 1500 turn points and pass turn to p2
    const afterBust = dispatch(
      keepHot.state,
      { type: 'ROLL_DICE' },
      createFixedFacesRng([2, 2, 3, 3, 4, 6]),
    );
    expect(afterBust.state.players[0]!.totalScore).toBe(0);
    expect(getActivePlayer(afterBust.state).id).toBe('p2');
    expect(afterBust.events.some((e) => e.type === 'turn_busted' && e.lostPoints === 1500)).toBe(
      true,
    );
  });

  it('plays a final round across 3 players and picks the highest scorer as winner', () => {
    let state = createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human' },
        { id: 'p2', name: 'Bob', kind: 'human' },
        { id: 'p3', name: 'Cara', kind: 'human' },
      ],
      config: { targetScore: 1000, allowFinalRound: true },
      startingPlayerIndex: 0,
    });

    // p1 rolls straight 1-6 (1500) and banks -> triggers final round for p2, p3
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 2, 3, 4, 5, 6])).state;
    const p1Res = dispatch(state, {
      type: 'KEEP_AND_BANK',
      selectedDieIds: state.turn.dice.map((d) => d.id),
    });
    state = p1Res.state;
    expect(state.status).toBe('awaiting_roll');
    expect(state.finalRound?.triggeredByPlayerId).toBe('p1');
    expect(state.finalRound?.remainingPlayerIds).toEqual(['p3']); // p2 already active!
    expect(getActivePlayer(state).id).toBe('p2');

    // p2 rolls 1,1,1,1 (2000) and banks -> takes the lead, p3 still gets a final turn!
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 1, 1, 1, 2, 3])).state;
    const p2Ones = getRolledIdsByFace(state, [1, 1, 1, 1]);
    state = dispatch(state, { type: 'KEEP_AND_BANK', selectedDieIds: p2Ones }).state;
    expect(state.status).toBe('awaiting_roll');
    expect(getActivePlayer(state).id).toBe('p3');

    // p3 busts on final turn -> game finishes, p2 wins with 2000!
    const finalRes = dispatch(
      state,
      { type: 'ROLL_DICE' },
      createFixedFacesRng([2, 2, 3, 3, 4, 6]),
    );
    expect(finalRes.state.status).toBe('finished');
    expect(finalRes.state.winnerId).toBe('p2');
    expect(finalRes.state.winnerIds).toEqual(['p2']);
    expect(finalRes.state.isDraw).toBe(false);
    expect(finalRes.state.finishReason).toBe('score_target');
  });

  it('records a draw when top scores tie after the final round', () => {
    let state = createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human' },
        { id: 'p2', name: 'Bob', kind: 'human' },
      ],
      config: { targetScore: 1000, allowFinalRound: true },
      startingPlayerIndex: 0,
    });

    // p1 scores 1500
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 2, 3, 4, 5, 6])).state;
    state = dispatch(state, {
      type: 'KEEP_AND_BANK',
      selectedDieIds: state.turn.dice.map((d) => d.id),
    }).state;

    // p2 also scores 1500 on final turn -> draw
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 2, 3, 4, 5, 6])).state;
    const end = dispatch(state, {
      type: 'KEEP_AND_BANK',
      selectedDieIds: state.turn.dice.map((d) => d.id),
    });

    expect(end.state.status).toBe('finished');
    expect(end.state.isDraw).toBe(true);
    expect(end.state.winnerId).toBeNull();
    expect(end.state.winnerIds).toEqual(['p1', 'p2']);
    expect(end.state.finishReason).toBe('draw');
  });

  it('supports immediate victory when allowFinalRound is false', () => {
    let state = createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human' },
        { id: 'p2', name: 'Bob', kind: 'human' },
      ],
      config: { targetScore: 1000, allowFinalRound: false },
      startingPlayerIndex: 0,
    });

    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 2, 3, 4, 5, 6])).state;
    const end = dispatch(state, {
      type: 'KEEP_AND_BANK',
      selectedDieIds: state.turn.dice.map((d) => d.id),
    });

    expect(end.state.status).toBe('finished');
    expect(end.state.winnerId).toBe('p1');
    expect(end.state.finishReason).toBe('score_target');
  });

  it('retains events from only the five most recent turns', () => {
    let state = createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human' },
        { id: 'p2', name: 'Bob', kind: 'human' },
      ],
      startingPlayerIndex: 0,
    });
    const noScoringFaces = createFixedFacesRng([2, 3, 4, 2, 3, 4]);

    for (let i = 0; i < 7; i += 1) {
      state = dispatch(state, { type: 'ROLL_DICE' }, noScoringFaces).state;
    }

    expect(state.turn.turnNumber).toBe(8);
    expect(state.events.length).toBeGreaterThan(0);
    expect(state.events.every((event) => event.turnNumber >= 4)).toBe(true);
  });

  it('rejects actions from a non-active or unknown player', () => {
    const state = createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human' },
        { id: 'p2', name: 'Bob', kind: 'human' },
      ],
      startingPlayerIndex: 0,
    });

    expect(() => dispatchWithActor(state, { type: 'ROLL_DICE' }, 'p2')).toThrowError(
      'cannot act during player',
    );
    expect(() => dispatchWithActor(state, { type: 'ROLL_DICE' }, 'missing')).toThrowError(
      'Unknown actor player id',
    );
  });

  it('handles forfeit in 2-player and 3-player games', () => {
    const duel = createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human' },
        { id: 'p2', name: 'Bob', kind: 'human' },
      ],
      startingPlayerIndex: 0,
    });
    const duelEnd = dispatchWithActor(duel, { type: 'FORFEIT' }, 'p1');
    expect(duelEnd.state.status).toBe('finished');
    expect(duelEnd.state.winnerId).toBe('p2');
    expect(duelEnd.state.finishReason).toBe('forfeit');

    const trio = createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human' },
        { id: 'p2', name: 'Bob', kind: 'human' },
        { id: 'p3', name: 'Cara', kind: 'human' },
      ],
      startingPlayerIndex: 0,
    });
    const afterP1Forfeit = dispatchWithActor(trio, { type: 'FORFEIT' }, 'p1').state;
    expect(afterP1Forfeit.status).toBe('awaiting_roll');
    expect(getActivePlayer(afterP1Forfeit).id).toBe('p2');
    expect(afterP1Forfeit.players[0]!.forfeited).toBe(true);
  });

  it('supports SKIP_TURN for 3 and 8 players without forfeiting the player', () => {
    for (const count of [3, 8]) {
      const players = Array.from({ length: count }, (_, index) => ({
        id: `p${index + 1}`, name: `Player ${index + 1}`, kind: 'human' as const,
      }));
      const initial = createGame({ players, startingPlayerIndex: 0 });
      const skipped = dispatchWithActor(initial, { type: 'SKIP_TURN' }, 'p1');
      expect(getActivePlayer(skipped.state).id).toBe('p2');
      expect(skipped.state.players.find((p) => p.id === 'p1')?.forfeited).toBe(false);
      expect(skipped.events).toContainEqual({ type: 'turn_skipped', turnNumber: 1, playerId: 'p1', lostPoints: 0 });
    }
  });

  it('consumes one final-round turn when a player skips in an eight-player game', () => {
    const players = Array.from({ length: 8 }, (_, index) => ({
      id: `p${index + 1}`, name: `Player ${index + 1}`, kind: 'human' as const,
    }));
    let state = createGame({ players, startingPlayerIndex: 0, config: { targetScore: 1000, allowFinalRound: true } });
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 2, 3, 4, 5, 6])).state;
    state = dispatch(state, { type: 'KEEP_AND_BANK', selectedDieIds: state.turn.dice.map((die) => die.id) }).state;
    expect(getActivePlayer(state).id).toBe('p2');
    expect(state.finalRound?.remainingPlayerIds).toHaveLength(6);
    const skipped = dispatch(state, { type: 'SKIP_TURN' });
    expect(getActivePlayer(skipped.state).id).toBe('p3');
    expect(skipped.state.finalRound?.remainingPlayerIds).toHaveLength(5);
    expect(skipped.state.players.find((p) => p.id === 'p2')?.forfeited).toBe(false);
  });

  it('removes forfeited players from the final-round queue', () => {
    const players = Array.from({ length: 8 }, (_, index) => ({
      id: `p${index + 1}`, name: `Player ${index + 1}`, kind: 'human' as const,
    }));
    let state = createGame({ players, startingPlayerIndex: 0, config: { targetScore: 1000, allowFinalRound: true } });
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 2, 3, 4, 5, 6])).state;
    state = dispatch(state, { type: 'KEEP_AND_BANK', selectedDieIds: state.turn.dice.map((die) => die.id) }).state;
    state = dispatchWithActor(state, { type: 'FORFEIT' }, 'p4').state;
    expect(state.finalRound?.remainingPlayerIds).not.toContain('p4');
    expect(getActivePlayer(state).id).toBe('p2');
  });

  it('supports opening_only minBankScoreMode', () => {
    let state = createGame({
      players: [
        { id: 'p1', name: 'Alice', kind: 'human' },
        { id: 'p2', name: 'Bob', kind: 'human' },
      ],
      config: { minBankScore: 150, minBankScoreMode: 'opening_only' },
      startingPlayerIndex: 0,
    });

    // p1 opening bank of 100 rejected
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([1, 2, 2, 3, 4, 6])).state;
    expect(() =>
      dispatch(state, { type: 'KEEP_AND_BANK', selectedDieIds: getRolledIdsByFace(state, [1]) }),
    ).toThrow(/at least 150/);

    // p1 keeps 1, rolls 5, banks 150
    state = dispatch(state, {
      type: 'KEEP_AND_ROLL',
      selectedDieIds: getRolledIdsByFace(state, [1]),
    }).state;
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([5, 2, 2, 3, 4])).state;
    state = dispatch(state, {
      type: 'KEEP_AND_BANK',
      selectedDieIds: getRolledIdsByFace(state, [5]),
    }).state;

    // p2 busts
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([2, 2, 3, 3, 4, 6])).state;
    expect(getActivePlayer(state).id).toBe('p1');

    // Now p1 can bank just 50!
    state = dispatch(state, { type: 'ROLL_DICE' }, createFixedFacesRng([5, 2, 2, 3, 4, 6])).state;
    state = dispatch(state, {
      type: 'KEEP_AND_BANK',
      selectedDieIds: getRolledIdsByFace(state, [5]),
    }).state;
    expect(state.players[0]!.totalScore).toBe(200);
  });

  it('does not mutate previous state objects and uses per-player dice sets', () => {
    const allOnes = createDieDefinition({
      id: 'all-ones',
      name: 'All Ones',
      probabilities: { 1: 1, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
    });

    const initial = createGame({
      players: [
        { id: 'p1', name: 'Weighted', kind: 'human', diceSet: Array(6).fill(allOnes) },
        { id: 'p2', name: 'Fair', kind: 'human' },
      ],
      startingPlayerIndex: 0,
    });
    const snapshot = JSON.stringify(initial);

    const res = dispatch(initial, { type: 'ROLL_DICE' }, createSeededRng(7));
    expect(JSON.stringify(initial)).toBe(snapshot);
    expect(res.state.turn.dice.every((d) => d.value === 1)).toBe(true);
  });
});
