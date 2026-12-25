export type DieFace = 1 | 2 | 3 | 4 | 5 | 6;

export const DIE_FACES: readonly DieFace[] = [1, 2, 3, 4, 5, 6] as const;

export const DICE_PER_PLAYER = 6;

export type FaceProbabilities = Readonly<Record<DieFace, number>>;

export interface DieDefinition {
  readonly id: string;
  readonly name: string;
  readonly probabilities: FaceProbabilities;
  /** Extension point for future special/weighted/joker dice without changing core loop. */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type DieStatus = 'in_cup' | 'rolled' | 'held';

export interface DieInstance {
  readonly id: string;
  readonly definition: DieDefinition;
  readonly value: DieFace | null;
  readonly status: DieStatus;
}

export type PlayerKind = 'human' | 'bot';

export type BotDifficulty = 'easy' | 'medium' | 'hard';

export interface PlayerInput {
  readonly id: string;
  readonly name: string;
  readonly kind: PlayerKind;
  readonly botDifficulty?: BotDifficulty;
  /** Optional custom set of 6 dice; defaults to 6 standard fair dice. */
  readonly diceSet?: readonly DieDefinition[];
}

export interface PlayerState {
  readonly id: string;
  readonly name: string;
  readonly kind: PlayerKind;
  readonly botDifficulty?: BotDifficulty;
  readonly diceSet: readonly DieDefinition[];
  readonly totalScore: number;
  readonly hasBankedOnce: boolean;
  readonly forfeited: boolean;
}

export type MinBankScoreMode = 'every_turn' | 'opening_only';

export interface GameConfig {
  readonly targetScore: number;
  readonly minBankScore: number;
  readonly minBankScoreMode: MinBankScoreMode;
  readonly allowFinalRound: boolean;
}

export const DEFAULT_GAME_CONFIG: GameConfig = {
  targetScore: 2000,
  minBankScore: 150,
  minBankScoreMode: 'every_turn',
  allowFinalRound: true,
};

export type CombinationType =
  | 'single_one'
  | 'single_five'
  | 'of_a_kind'
  | 'straight_1_5'
  | 'straight_2_6'
  | 'straight_1_6';

export interface ScoringCombination {
  readonly type: CombinationType;
  readonly face?: DieFace;
  readonly count: number;
  readonly values: readonly DieFace[];
  readonly points: number;
}

export interface AssignedScoringCombination extends ScoringCombination {
  readonly dieIds: readonly string[];
}

export interface ScoreBreakdown {
  readonly totalPoints: number;
  readonly combinations: readonly ScoringCombination[];
}

export interface AssignedScoreBreakdown {
  readonly totalPoints: number;
  readonly combinations: readonly AssignedScoringCombination[];
}

export type GameStatus = 'awaiting_roll' | 'awaiting_decision' | 'finished';

export interface TurnState {
  readonly turnNumber: number;
  readonly playerId: string;
  /** Points locked in from previous rolls during this turn (not yet banked into totalScore). */
  readonly turnScore: number;
  /** Number of rolls performed so far in this turn. */
  readonly rollNumber: number;
  /** True when the player just held all 6 dice and gets a fresh roll of 6 ("hot dice"). */
  readonly isHotDice: boolean;
  /** Current state of the active player's 6 dice. */
  readonly dice: readonly DieInstance[];
}

export interface FinalRoundState {
  readonly triggeredByPlayerId: string;
  /** Queue of player IDs who still get one final turn. */
  readonly remainingPlayerIds: readonly string[];
}

export type FinishReason = 'score_target' | 'forfeit' | 'draw';

export type GameEvent =
  | {
      readonly type: 'game_started';
      readonly turnNumber: number;
      readonly startingPlayerId: string;
      readonly playerOrder: readonly string[];
      readonly targetScore: number;
      readonly minBankScore: number;
      readonly allowFinalRound: boolean;
    }
  | {
      readonly type: 'dice_rolled';
      readonly turnNumber: number;
      readonly playerId: string;
      readonly rollNumber: number;
      readonly wasHotDice: boolean;
      readonly rolledDice: readonly { readonly id: string; readonly value: DieFace }[];
    }
  | {
      readonly type: 'turn_busted';
      readonly turnNumber: number;
      readonly playerId: string;
      readonly lostPoints: number;
      readonly rolledDice: readonly { readonly id: string; readonly value: DieFace }[];
    }
  | {
      readonly type: 'dice_kept';
      readonly turnNumber: number;
      readonly playerId: string;
      readonly keptDieIds: readonly string[];
      readonly keptValues: readonly DieFace[];
      readonly points: number;
      readonly combinations: readonly AssignedScoringCombination[];
      readonly turnScoreAfter: number;
      readonly remainingDiceCount: number;
      readonly hotDiceTriggered: boolean;
    }
  | {
      readonly type: 'points_banked';
      readonly turnNumber: number;
      readonly playerId: string;
      readonly bankedPoints: number;
      readonly totalScoreAfter: number;
    }
  | {
      readonly type: 'final_round_started';
      readonly turnNumber: number;
      readonly triggeredByPlayerId: string;
      readonly scoreToBeat: number;
      readonly remainingPlayerIds: readonly string[];
    }
  | {
      readonly type: 'turn_started';
      readonly turnNumber: number;
      readonly playerId: string;
      readonly isFinalTurn: boolean;
    }
  | {
      readonly type: 'turn_skipped';
      readonly turnNumber: number;
      readonly playerId: string;
      readonly lostPoints: number;
    }
  | {
      readonly type: 'player_forfeited';
      readonly turnNumber: number;
      readonly playerId: string;
    }
  | {
      readonly type: 'game_finished';
      readonly turnNumber: number;
      readonly reason: FinishReason;
      readonly winnerId: string | null;
      readonly winnerIds: readonly string[];
      readonly isDraw: boolean;
      readonly finalScores: readonly { readonly playerId: string; readonly score: number }[];
    };

export interface GameState {
  readonly id: string;
  readonly status: GameStatus;
  readonly config: GameConfig;
  readonly players: readonly PlayerState[];
  readonly activePlayerIndex: number;
  readonly turn: TurnState;
  readonly finalRound: FinalRoundState | null;
  readonly winnerId: string | null;
  readonly winnerIds: readonly string[];
  readonly isDraw: boolean;
  readonly finishReason: FinishReason | null;
  /** Events retained from the five most recent turns; persist DispatchResult.events separately for full history. */
  readonly events: readonly GameEvent[];
}

export type GameAction =
  | { readonly type: 'ROLL_DICE' }
  | { readonly type: 'KEEP_AND_ROLL'; readonly selectedDieIds: readonly string[] }
  | { readonly type: 'KEEP_AND_BANK'; readonly selectedDieIds: readonly string[] }
  | { readonly type: 'FORFEIT' }
  | { readonly type: 'SKIP_TURN' };

export interface DispatchResult {
  readonly state: GameState;
  readonly events: readonly GameEvent[];
}

export interface Rng {
  /** Returns a floating point number in [0, 1). */
  next(): number;
}

export type GameErrorCode =
  | 'INVALID_CONFIG'
  | 'INVALID_PLAYERS'
  | 'INVALID_STATE'
  | 'INVALID_SELECTION'
  | 'BELOW_MIN_BANK_SCORE'
  | 'UNKNOWN_PLAYER'
  | 'PLAYER_ALREADY_FORFEITED'
  | 'UNAUTHORIZED_ACTION';

export class GameError extends Error {
  public readonly code: GameErrorCode;

  constructor(code: GameErrorCode, message: string) {
    super(message);
    this.name = 'GameError';
    this.code = code;
  }
}

export interface CreateGameOptions {
  readonly id?: string;
  readonly players: readonly PlayerInput[];
  readonly config?: Partial<GameConfig>;
  /** Optional explicit starting player index; otherwise decided by coin flip via RNG. */
  readonly startingPlayerIndex?: number;
}
