export type Suit = 'spades' | 'hearts' | 'diamonds' | 'clubs';

export type Rank =
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | 'T'
  | 'J'
  | 'Q'
  | 'K'
  | 'A';

export interface Card {
  rank: Rank;
  suit: Suit;
}

export type GameVariant = 'standard' | 'short_deck';

export type TableMode = 'tournament' | 'cash';

export type AiDifficulty = 'casual' | 'regular' | 'shark';

export type BotStyle =
  | 'tight-aggressive'
  | 'loose-aggressive'
  | 'calling-station'
  | 'nit'
  | 'balanced'
  | 'aggressive'
  | 'loose-passive';

export type PlayerStatus = 'active' | 'folded' | 'all_in' | 'sitting_out' | 'busted';

export type GamePhase = 'waiting' | 'preflop' | 'flop' | 'turn' | 'river' | 'showdown';

export type ActionType = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'all_in';

export interface PlayerActionInput {
  type: ActionType;
  /**
   * For 'bet' and 'raise', target total bet on the current betting street
   * (e.g., "bet to 40" or "raise to 80"). Ignored for 'fold', 'check', 'call', 'all_in'.
   */
  amount?: number;
}

export interface LegalActions {
  canFold: boolean;
  canCheck: boolean;
  canCall: boolean;
  callAmount: number;
  canBet: boolean;
  minBet: number;
  maxBet: number;
  canRaise: boolean;
  minRaiseTo: number;
  maxRaiseTo: number;
  canAllIn: boolean;
  allInAmount: number;
  allowedActions: ActionType[];
}

export interface PlayerState {
  id: string;
  name: string;
  seatIndex: number;
  isBot: boolean;
  botStyle?: BotStyle;
  stack: number;
  currentBet: number;
  totalCommitted: number;
  status: PlayerStatus;
  /**
   * Null when hidden (pre-deal, folded, or redacted in a peer snapshot).
   */
  holeCards: [Card, Card] | null;
  /**
   * Number of hole cards held by this player in the current hand (0 or 2),
   * allowing UI to render hidden card backs when holeCards is redacted to null.
   */
  holeCardCount: number;
  hasActedThisRound: boolean;
  /**
   * Tracks whether this player is allowed to re-raise on the current street
   * (false if they already acted and only an incomplete all-in raise occurred after).
   */
  canReopenBetting: boolean;
  isDealer: boolean;
  isSmallBlind: boolean;
  isBigBlind: boolean;
  rebuyCount: number;
  squidCount: number;
}

export interface Pot {
  id: string;
  amount: number;
  eligiblePlayerIds: string[];
  isMain: boolean;
}

export interface ShowdownHandResult {
  playerId: string;
  holeCards: [Card, Card];
  handName: string;
  handDescription: string;
  bestFiveCards: Card[];
}

export interface PotPayout {
  potId: string;
  potAmount: number;
  winnerIds: string[];
  payouts: Record<string, number>;
}

export interface ShowdownResult {
  endedByFold: boolean;
  handResults: ShowdownHandResult[];
  potPayouts: PotPayout[];
  totalPayouts: Record<string, number>;
}

export interface TableConfig {
  variant: GameVariant;
  mode: TableMode;
  /** Allowed range: 5 to 9 seats for 'standard', 3 to 9 seats for 'short_deck' */
  maxPlayers: number;
  smallBlind: number;
  bigBlind: number;
  /** Initial Level 1 small blind used for deterministic blind escalation */
  baseSmallBlind: number;
  /** Initial Level 1 big blind used for deterministic blind escalation */
  baseBigBlind: number;
  startingStack: number;
  rebuyAmount: number;
  /** Number of hands per blind level in 'tournament' mode (0 disables escalation) */
  blindIntervalHands: number;
  /** Enables Squid Game (Stand-Up) side-game scoring & penalty settlement */
  squidGameEnabled: boolean;
  /** Enables Run It Twice on all-in runouts with >= 2 contenders */
  runItTwiceEnabled: boolean;
  /** AI difficulty tier ('casual' | 'regular' | 'shark'); defaults to 'shark' when omitted */
  aiDifficulty?: AiDifficulty;
}

export interface SquidSettlement {
  round: number;
  loserId: string;
  loserName: string;
  penaltyPerWinner: number;
  payouts: Record<string, number>;
  totalPaid: number;
}

export interface LastActionRecord {
  playerId: string;
  type: ActionType;
  amount: number;
  street: GamePhase;
}

/**
 * Rolling public-action summary for a single player in one hand.
 * Contains strictly public betting actions (never hidden cards).
 */
export interface PlayerHandObservation {
  handNumber: number;
  vpip: boolean;
  pfr: boolean;
  preflopShove: boolean;
  postflopShove: boolean;
  overbet: boolean;
  aggressionActions: number;
  passiveActions: number;
}

/**
 * Public action record within the current hand for in-hand line reading.
 */
export interface HandActionRecord {
  playerId: string;
  street: GamePhase;
  type: ActionType;
  amount: number;
  potBefore: number;
  wasOverbet: boolean;
  wasShove: boolean;
}

export interface RunItTwicePrompt {
  eligiblePlayerIds: string[];
  votes: Record<string, 1 | 2>;
  resolvedRuns?: 1 | 2;
}

export interface GameState {
  handNumber: number;
  phase: GamePhase;
  config: TableConfig;
  players: PlayerState[];
  dealerSeatIndex: number;
  smallBlindSeatIndex: number | null;
  bigBlindSeatIndex: number | null;
  activePlayerId: string | null;
  communityCards: Card[];
  /** Authoritative remaining deck; always stripped in sanitized snapshots. */
  deck: Card[];
  pots: Pot[];
  currentHighestBet: number;
  minRaiseIncrement: number;
  lastFullBet: number;
  lastAggressorId: string | null;
  lastAction: LastActionRecord | null;
  showdownResult: ShowdownResult | null;
  /** 1-based blind level (starts at 1; escalates every blindIntervalHands in tournament mode) */
  blindLevel: number;
  /**
   * Hands remaining in the current blind level (1..blindIntervalHands) in 'tournament' mode
   * when blindIntervalHands > 0; null in 'cash' mode or when escalation is disabled.
   */
  handsUntilNextBlind: number | null;
  /** Sole surviving player ID when a tournament concludes, otherwise null */
  tournamentWinnerId: string | null;
  /** 1-based Squid Game round counter */
  squidRound: number;
  /** Populated on the hand where a Squid Game round settles; cleared on next hand */
  lastSquidSettlement: SquidSettlement | null;
  /** Player IDs who voluntarily revealed hole cards after a fold-win */
  revealedPlayerIds: string[];
  /** Community cards peeked via Rabbit Hunt after a fold-win */
  rabbitCards: Card[];
  /** Full 5-card Board 2 when Run It Twice is triggered; null otherwise */
  secondBoard: Card[] | null;
  /** Board 2 showdown & payouts when Run It Twice is triggered; null otherwise */
  secondShowdownResult: ShowdownResult | null;
  /** Pending or resolved Run It Twice consent state during an all-in runout; null otherwise */
  runItTwicePrompt: RunItTwicePrompt | null;
  /** Rolling buffer of public-action observations per player (up to 20 recent hands) for Host-local AI opponent modeling */
  playerHistory?: Record<string, PlayerHandObservation[]>;
  /** Public action sequence in the current hand for Host-local in-hand line reading */
  handActions?: HandActionRecord[];
}

/**
 * Redacted state safe to transmit from Host to a specific peer.
 * Never includes remaining deck cards, Host-local AI profiling state, or unauthorized opponents' hole cards.
 */
export type SanitizedGameState = Omit<GameState, 'deck' | 'playerHistory' | 'handActions'>;

export interface SeatSetupInput {
  id: string;
  name: string;
  seatIndex?: number;
  isBot?: boolean;
  botStyle?: BotStyle;
  stack?: number;
}

export interface CreateTableOptions {
  config?: Partial<TableConfig>;
  players?: SeatSetupInput[];
  fillBots?: boolean;
  botPrefix?: string;
}

export type Rng = () => number;
