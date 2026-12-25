import { RANKS, SUITS } from '../engine/deck'; // CHANGED
import type {
  ActionType,
  AiDifficulty,
  BotStyle,
  GamePhase,
  GameState,
  GameVariant,
  PlayerActionInput,
  PlayerState,
  PlayerStatus,
  SanitizedGameState,
  ShowdownResult,
  TableConfig,
  TableMode,
} from '../engine/types';

export const ROOM_NAMESPACE_PREFIX = 'side-holdem-v1-' as const;

export const EMOTE_IDS = ['nice', 'fire', 'sweat', 'bluff', 'clap', 'cool'] as const;
export type EmoteId = (typeof EMOTE_IDS)[number];

export interface JoinRequestMessage {
  type: 'JOIN_REQUEST';
  playerId: string;
  playerName: string;
  preferredSeat?: number;
}

export interface PlayerActionMessage {
  type: 'PLAYER_ACTION';
  expectedSequence?: number; // CHANGED: Older guests omit this field.
  playerId: string;
  handNumber: number;
  action: PlayerActionInput;
}

export interface RebuyRequestMessage {
  type: 'REBUY_REQUEST';
  expectedSequence?: number; // CHANGED: Older guests omit this field.
  playerId: string;
}

export interface StartHandMessage {
  type: 'START_HAND';
  expectedSequence?: number; // CHANGED: Older guests omit this field.
  requestedBy?: string;
}

export interface ShowCardsRequestMessage {
  type: 'SHOW_CARDS_REQUEST';
  expectedSequence?: number; // CHANGED: Older guests omit this field.
  playerId: string;
}

export interface RabbitHuntRequestMessage {
  type: 'RABBIT_HUNT_REQUEST';
  expectedSequence?: number; // CHANGED: Older guests omit this field.
  playerId: string;
}

export interface RunItTwiceVoteMessage {
  type: 'RUN_IT_TWICE_VOTE';
  playerId: string;
  handNumber: number;
  runs: 1 | 2;
}

export interface TableEmoteMessage {
  type: 'TABLE_EMOTE';
  playerId: string;
  emoteId: EmoteId;
  timestamp: number;
}

export interface StateSnapshotMessage {
  type: 'STATE_SNAPSHOT';
  viewerPlayerId: string;
  state: SanitizedGameState;
  sentAt: number;
  turnRemainingMs?: number; // CHANGED: Relative to the host send time.
  ritDeadlineAt?: number; // CHANGED: Host-clock deadline for a pending RIT vote.
  sequence?: number; // CHANGED: Increases across every snapshot in a host room.
}

// CHANGED: Sample the host's remaining RIT time on a guest-initiated round trip.
export interface RitTimingRequestMessage {
  type: 'RIT_TIMING_REQUEST';
  requestId: number;
  handNumber: number;
  ritDeadlineAt: number;
}

export interface RitTimingReplyMessage {
  type: 'RIT_TIMING_REPLY';
  requestId: number;
  remainingMs: number;
}

export type RoomNoticeLevel = 'info' | 'warning' | 'error';

export interface RoomNoticeMessage {
  type: 'ROOM_NOTICE';
  level: RoomNoticeLevel;
  code: string;
  message: string;
  timestamp: number;
}

export type ProtocolMessage =
  | JoinRequestMessage
  | PlayerActionMessage
  | RebuyRequestMessage
  | StartHandMessage
  | ShowCardsRequestMessage
  | RabbitHuntRequestMessage
  | RunItTwiceVoteMessage
  | RitTimingRequestMessage // CHANGED
  | RitTimingReplyMessage // CHANGED
  | TableEmoteMessage
  | StateSnapshotMessage
  | RoomNoticeMessage;


/**
 * Converts a user-facing room code into a deterministic Trystero room namespace.
 */
export function toRoomNamespace(code: string): string {
  const normalized = code.trim().toUpperCase();
  if (!normalized) {
    throw new Error('Room code cannot be empty');
  }
  return `${ROOM_NAMESPACE_PREFIX}${normalized}`;
}

function cloneVisiblePlayer(player: PlayerState, revealHoleCards: boolean): PlayerState {
  // Strip Host-only botStyle on the wire for backward compatibility with older Guests and persona anti-peek.
  const { botStyle: _botStyle, ...publicPlayer } = player;
  return {
    ...publicPlayer,
    holeCards:
      revealHoleCards && player.holeCards
        ? [{ ...player.holeCards[0] }, { ...player.holeCards[1] }]
        : null,
  };
}

function sanitizeShowdownResult(
  result: ShowdownResult | null,
  players: readonly PlayerState[],
  isTrueShowdown: boolean
): ShowdownResult | null {
  if (!result) return null;
  return {
    endedByFold: result.endedByFold,
    handResults: isTrueShowdown
      ? result.handResults
          .filter((hr) => {
            const p = players.find((pl) => pl.id === hr.playerId);
            return p !== undefined && p.status !== 'folded';
          })
          .map((hr) => ({
            ...hr,
            holeCards: [{ ...hr.holeCards[0] }, { ...hr.holeCards[1] }] as [
              typeof hr.holeCards[0],
              typeof hr.holeCards[1],
            ],
            bestFiveCards: hr.bestFiveCards.map((c) => ({ ...c })),
          }))
      : [],
    potPayouts: result.potPayouts.map((pp) => ({
      ...pp,
      winnerIds: [...pp.winnerIds],
      payouts: { ...pp.payouts },
    })),
    totalPayouts: { ...result.totalPayouts },
  };
}

/**
 * Anti-peek snapshot sanitizer:
 * - Strips the remaining deck so future community cards cannot be inspected.
 * - Always includes viewerPlayerId's own hole cards.
 * - Before showdown (or when a hand ends by fold), redacts all other players' hole cards to null,
 *   unless a fold-win winner voluntarily revealed via revealedPlayerIds.
 * - At showdown (when not ended by fold), reveals hole cards ONLY for non-folded contenders.
 */
export function sanitizeStateForPlayer(
  state: GameState,
  viewerPlayerId: string
): SanitizedGameState {
  // CHANGED: Explicit public fields keep future host-only state off the wire.

  const isTrueShowdown =
    state.phase === 'showdown' &&
    state.showdownResult !== null &&
    !state.showdownResult.endedByFold;

  const showdownContenderIds = new Set<string>(
    isTrueShowdown && state.showdownResult
      ? state.showdownResult.handResults.map((hr) => hr.playerId)
      : []
  );
  const revealedIds = new Set<string>(state.revealedPlayerIds);

  const players = state.players.map((player) => {
    const isSelf = player.id === viewerPlayerId;
    const isShowdownContender =
      isTrueShowdown &&
      player.status !== 'folded' &&
      showdownContenderIds.has(player.id);
    const isVoluntarilyRevealed = state.phase === 'showdown' && state.showdownResult?.endedByFold === true &&
      revealedIds.has(player.id) && state.showdownResult.totalPayouts[player.id] > 0; // CHANGED

    return cloneVisiblePlayer(player, isSelf || isShowdownContender || isVoluntarilyRevealed);
  });

  const showdownResult = sanitizeShowdownResult(state.showdownResult, state.players, isTrueShowdown);
  const secondShowdownResult = sanitizeShowdownResult(
    state.secondShowdownResult,
    state.players,
    isTrueShowdown
  );

  return {
    handNumber: state.handNumber,
    phase: state.phase,
    dealerSeatIndex: state.dealerSeatIndex,
    smallBlindSeatIndex: state.smallBlindSeatIndex,
    bigBlindSeatIndex: state.bigBlindSeatIndex,
    activePlayerId: state.activePlayerId,
    currentHighestBet: state.currentHighestBet,
    minRaiseIncrement: state.minRaiseIncrement,
    lastFullBet: state.lastFullBet,
    lastAggressorId: state.lastAggressorId,
    blindLevel: state.blindLevel,
    handsUntilNextBlind: state.handsUntilNextBlind,
    tournamentWinnerId: state.tournamentWinnerId,
    squidRound: state.squidRound,
    config: { ...state.config },
    players,
    communityCards: state.communityCards.map((c) => ({ ...c })),
    pots: state.pots.map((pot) => ({
      ...pot,
      eligiblePlayerIds: [...pot.eligiblePlayerIds],
    })),
    lastAction: state.lastAction ? { ...state.lastAction } : null,
    showdownResult,
    lastSquidSettlement: state.lastSquidSettlement
      ? {
          ...state.lastSquidSettlement,
          payouts: { ...state.lastSquidSettlement.payouts },
        }
      : null,
    revealedPlayerIds: [...state.revealedPlayerIds],
    rabbitCards: state.rabbitCards.map((c) => ({ ...c })),
    secondBoard: state.secondBoard ? state.secondBoard.map((c) => ({ ...c })) : null,
    secondShowdownResult,
    runItTwicePrompt: state.runItTwicePrompt
      ? {
          eligiblePlayerIds: [...state.runItTwicePrompt.eligiblePlayerIds],
          votes: { ...state.runItTwicePrompt.votes },
          ...(state.runItTwicePrompt.resolvedRuns !== undefined
            ? { resolvedRuns: state.runItTwicePrompt.resolvedRuns }
            : {}),
        }
      : null,
  };
}

const VALID_ACTION_TYPES = new Set<ActionType>([
  'fold',
  'check',
  'call',
  'bet',
  'raise',
  'all_in',
]);

const VALID_NOTICE_LEVELS = new Set<RoomNoticeLevel>(['info', 'warning', 'error']);
const VALID_EMOTE_IDS = new Set<EmoteId>(EMOTE_IDS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

// CHANGED: Validate the complete wire shape before the transport dispatches snapshots.
const VALID_PHASES = new Set<GamePhase>(['waiting', 'preflop', 'flop', 'turn', 'river', 'showdown']);
const VALID_PLAYER_STATUSES = new Set<PlayerStatus>(['active', 'folded', 'all_in', 'sitting_out', 'busted']);
const VALID_BOT_STYLES = new Set<BotStyle>([
  'tight-aggressive',
  'loose-aggressive',
  'calling-station',
  'nit',
  'balanced',
  'aggressive',
  'loose-passive',
]);
const VALID_AI_DIFFICULTIES = new Set<AiDifficulty>(['casual', 'regular', 'shark']);
const VALID_VARIANTS = new Set<GameVariant>(['standard', 'short_deck']);
const VALID_TABLE_MODES = new Set<TableMode>(['tournament', 'cash']);

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return isNonNegativeSafeInteger(value) && value > 0;
}

function isSeatIndex(value: unknown, maxPlayers: number): boolean {
  return isNonNegativeSafeInteger(value) && value < maxPlayers;
}

function isNullablePlayerId(value: unknown): boolean {
  return value === null || typeof value === 'string';
}

function isCard(value: unknown): boolean {
  return isRecord(value) && RANKS.some((rank) => rank === value.rank) && SUITS.some((suit) => suit === value.suit);
}

function isHoleCardPair(value: unknown): boolean {
  return Array.isArray(value) && value.length === 2 && isCard(value[0]) && isCard(value[1]);
}

function isTableConfig(value: unknown): value is TableConfig {
  if (!isRecord(value)) return false;
  if (!VALID_VARIANTS.has(value.variant as GameVariant)) return false;
  if (!VALID_TABLE_MODES.has(value.mode as TableMode)) return false;
  const minPlayers = value.variant === 'short_deck' ? 3 : 5;
  return (
    isNonNegativeSafeInteger(value.maxPlayers) &&
    value.maxPlayers >= minPlayers &&
    value.maxPlayers <= 9 &&
    isNonNegativeSafeInteger(value.smallBlind) &&
    value.smallBlind > 0 &&
    isNonNegativeSafeInteger(value.bigBlind) &&
    value.bigBlind >= value.smallBlind &&
    isNonNegativeSafeInteger(value.baseSmallBlind) &&
    value.baseSmallBlind > 0 &&
    isNonNegativeSafeInteger(value.baseBigBlind) &&
    value.baseBigBlind >= value.baseSmallBlind &&
    isNonNegativeSafeInteger(value.startingStack) &&
    value.startingStack > 0 &&
    isNonNegativeSafeInteger(value.rebuyAmount) &&
    value.rebuyAmount > 0 &&
    isNonNegativeSafeInteger(value.blindIntervalHands) &&
    typeof value.squidGameEnabled === 'boolean' &&
    typeof value.runItTwiceEnabled === 'boolean' &&
    (value.aiDifficulty === undefined || VALID_AI_DIFFICULTIES.has(value.aiDifficulty as AiDifficulty))
  );
}

function isPlayerState(value: unknown, maxPlayers: number): boolean {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    isSeatIndex(value.seatIndex, maxPlayers) &&
    typeof value.isBot === 'boolean' &&
    (value.botStyle === undefined || VALID_BOT_STYLES.has(value.botStyle as BotStyle)) &&
    isNonNegativeSafeInteger(value.stack) &&
    isNonNegativeSafeInteger(value.currentBet) &&
    isNonNegativeSafeInteger(value.totalCommitted) &&
    VALID_PLAYER_STATUSES.has(value.status as PlayerStatus) &&
    (value.holeCardCount === 0 || value.holeCardCount === 2) &&
    (value.holeCards === null || (value.holeCardCount === 2 && isHoleCardPair(value.holeCards))) &&
    typeof value.hasActedThisRound === 'boolean' &&
    typeof value.canReopenBetting === 'boolean' &&
    typeof value.isDealer === 'boolean' &&
    typeof value.isSmallBlind === 'boolean' &&
    typeof value.isBigBlind === 'boolean' &&
    isNonNegativeSafeInteger(value.rebuyCount) &&
    isNonNegativeSafeInteger(value.squidCount)
  );
}

function isPlayerIdList(value: unknown): boolean {
  return Array.isArray(value) && value.every((id) => typeof id === 'string');
}

function isPot(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    isNonNegativeSafeInteger(value.amount) &&
    isPlayerIdList(value.eligiblePlayerIds) &&
    typeof value.isMain === 'boolean'
  );
}

function isLastAction(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.playerId === 'string' &&
    VALID_ACTION_TYPES.has(value.type as ActionType) &&
    isNonNegativeSafeInteger(value.amount) &&
    VALID_PHASES.has(value.street as GamePhase)
  );
}

function isPayoutMap(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every(isNonNegativeSafeInteger);
}

function isSquidSettlement(value: unknown): boolean {
  return (
    isRecord(value) &&
    isPositiveSafeInteger(value.round) &&
    isNonEmptyString(value.loserId) &&
    isNonEmptyString(value.loserName) &&
    isNonNegativeSafeInteger(value.penaltyPerWinner) &&
    isPayoutMap(value.payouts) &&
    isNonNegativeSafeInteger(value.totalPaid)
  );
}

function isShowdownResult(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.endedByFold === 'boolean' &&
    Array.isArray(value.handResults) &&
    value.handResults.every((hand: unknown) =>
      isRecord(hand) &&
      typeof hand.playerId === 'string' &&
      isHoleCardPair(hand.holeCards) &&
      typeof hand.handName === 'string' &&
      typeof hand.handDescription === 'string' &&
      Array.isArray(hand.bestFiveCards) && hand.bestFiveCards.length === 5 && hand.bestFiveCards.every(isCard)
    ) &&
    Array.isArray(value.potPayouts) &&
    value.potPayouts.every((payout: unknown) =>
      isRecord(payout) &&
      typeof payout.potId === 'string' &&
      isNonNegativeSafeInteger(payout.potAmount) &&
      isPlayerIdList(payout.winnerIds) &&
      isPayoutMap(payout.payouts)
    ) &&
    isPayoutMap(value.totalPayouts)
  );
}

function isRunItTwicePrompt(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!isPlayerIdList(value.eligiblePlayerIds) || !isRecord(value.votes)) return false;
  const votesValid = Object.entries(value.votes).every(
    ([id, runs]) => isNonEmptyString(id) && (runs === 1 || runs === 2)
  );
  if (!votesValid) return false;
  return (
    value.resolvedRuns === undefined ||
    value.resolvedRuns === 1 ||
    value.resolvedRuns === 2
  );
}

function isSanitizedGameState(value: unknown): value is SanitizedGameState {
  if (
    !isRecord(value) ||
    'deck' in value ||
    'playerHistory' in value ||
    'handActions' in value ||
    !isTableConfig(value.config)
  ) {
    return false;
  }
  const { maxPlayers } = value.config;
  return (
    isNonNegativeSafeInteger(value.handNumber) &&
    VALID_PHASES.has(value.phase as GamePhase) &&
    Array.isArray(value.players) && value.players.length <= maxPlayers &&
    value.players.every((player) => isPlayerState(player, maxPlayers)) &&
    isSeatIndex(value.dealerSeatIndex, maxPlayers) &&
    (value.smallBlindSeatIndex === null || isSeatIndex(value.smallBlindSeatIndex, maxPlayers)) &&
    (value.bigBlindSeatIndex === null || isSeatIndex(value.bigBlindSeatIndex, maxPlayers)) &&
    isNullablePlayerId(value.activePlayerId) &&
    Array.isArray(value.communityCards) && value.communityCards.length <= 5 &&
    value.communityCards.every(isCard) &&
    Array.isArray(value.pots) && value.pots.every(isPot) &&
    isNonNegativeSafeInteger(value.currentHighestBet) &&
    isNonNegativeSafeInteger(value.minRaiseIncrement) &&
    isNonNegativeSafeInteger(value.lastFullBet) &&
    isNullablePlayerId(value.lastAggressorId) &&
    (value.lastAction === null || isLastAction(value.lastAction)) &&
    (value.showdownResult === null || isShowdownResult(value.showdownResult)) &&
    isNonNegativeSafeInteger(value.blindLevel) &&
    value.blindLevel > 0 &&
    (value.handsUntilNextBlind === null ||
      (isNonNegativeSafeInteger(value.handsUntilNextBlind) && value.handsUntilNextBlind > 0)) &&
    (value.tournamentWinnerId === null || isNonEmptyString(value.tournamentWinnerId)) &&
    isPositiveSafeInteger(value.squidRound) &&
    (value.lastSquidSettlement === null || isSquidSettlement(value.lastSquidSettlement)) &&
    isPlayerIdList(value.revealedPlayerIds) &&
    Array.isArray(value.rabbitCards) && value.rabbitCards.length <= 5 && value.rabbitCards.every(isCard) &&
    (value.secondBoard === null ||
      (Array.isArray(value.secondBoard) && value.secondBoard.length === 5 && value.secondBoard.every(isCard))) &&
    (value.secondShowdownResult === null || isShowdownResult(value.secondShowdownResult)) &&
    (value.runItTwicePrompt === null || isRunItTwicePrompt(value.runItTwicePrompt))
  );
}

// CHANGED: Validate relationships only after checking the complete snapshot shape.
function hasValidSeatsAndCards(state: SanitizedGameState, viewer: string): boolean {
  const { players, showdownResult: result } = state;
  if (new Set(players.map(p => p.id)).size !== players.length ||
    new Set(players.map(p => p.seatIndex)).size !== players.length) return false;
  if (state.phase !== 'showdown' && (result || state.secondShowdownResult)) return false;
  return players.every(p => {
    if (!p.id.trim() || p.id in Object.prototype) return false;
    if (!p.holeCards || p.id === viewer) return true;
    if (!result || p.status === 'folded') return false;
    return result.endedByFold
      ? state.revealedPlayerIds.includes(p.id) && result.totalPayouts[p.id] > 0
      : result.handResults.some(hand => hand.playerId === p.id);
  });
}

export function isProtocolMessage(value: unknown): value is ProtocolMessage {
  if (!isRecord(value) || typeof value.type !== 'string') return false;

  if (value.expectedSequence !== undefined && !isPositiveSafeInteger(value.expectedSequence)) return false; // CHANGED
  switch (value.type) {
    case 'JOIN_REQUEST':
      return (
        isNonEmptyString(value.playerId) && !(value.playerId.trim() in Object.prototype) && // CHANGED
        typeof value.playerName === 'string' &&
        (value.preferredSeat === undefined ||
          (typeof value.preferredSeat === 'number' &&
            Number.isSafeInteger(value.preferredSeat) &&
            value.preferredSeat >= 0 &&
            value.preferredSeat < 9))
      );

    case 'PLAYER_ACTION':
      return (
        isNonEmptyString(value.playerId) &&
        typeof value.handNumber === 'number' &&
        Number.isSafeInteger(value.handNumber) &&
        value.handNumber >= 0 &&
        isRecord(value.action) &&
        typeof value.action.type === 'string' &&
        VALID_ACTION_TYPES.has(value.action.type as ActionType) &&
        (value.action.amount === undefined ||
          (typeof value.action.amount === 'number' &&
            Number.isSafeInteger(value.action.amount) &&
            value.action.amount >= 0))
      );

    case 'REBUY_REQUEST':
      return isNonEmptyString(value.playerId);

    case 'START_HAND':
      return value.requestedBy === undefined || typeof value.requestedBy === 'string';

    case 'SHOW_CARDS_REQUEST':
      return isNonEmptyString(value.playerId);

    case 'RABBIT_HUNT_REQUEST':
      return isNonEmptyString(value.playerId);

    case 'RUN_IT_TWICE_VOTE':
      return (
        isNonEmptyString(value.playerId) &&
        typeof value.handNumber === 'number' &&
        Number.isSafeInteger(value.handNumber) &&
        value.handNumber >= 0 &&
        (value.runs === 1 || value.runs === 2)
      );

    case 'RIT_TIMING_REQUEST': // CHANGED
      return (
        isPositiveSafeInteger(value.requestId) &&
        isNonNegativeSafeInteger(value.handNumber) &&
        isNonNegativeSafeInteger(value.ritDeadlineAt)
      );

    case 'RIT_TIMING_REPLY': // CHANGED
      return isPositiveSafeInteger(value.requestId) && isNonNegativeSafeInteger(value.remainingMs);

    case 'TABLE_EMOTE':
      return (
        isNonEmptyString(value.playerId) &&
        typeof value.emoteId === 'string' &&
        VALID_EMOTE_IDS.has(value.emoteId as EmoteId) &&
        typeof value.timestamp === 'number' &&
        Number.isFinite(value.timestamp)
      );

    case 'STATE_SNAPSHOT':
      return (
        isNonEmptyString(value.viewerPlayerId) &&
        isSanitizedGameState(value.state) && // CHANGED
        hasValidSeatsAndCards(value.state, value.viewerPlayerId) && // CHANGED
        typeof value.sentAt === 'number' &&
        Number.isFinite(value.sentAt) &&
        (value.turnRemainingMs === undefined || isNonNegativeSafeInteger(value.turnRemainingMs)) && // CHANGED
        (value.sequence === undefined || isPositiveSafeInteger(value.sequence)) && // CHANGED
        (value.ritDeadlineAt === undefined || // CHANGED
          (typeof value.ritDeadlineAt === 'number' &&
            Number.isSafeInteger(value.ritDeadlineAt) &&
            value.ritDeadlineAt >= 0 &&
            Number.isSafeInteger(value.sentAt) &&
            value.sentAt >= 0))
      );

    case 'ROOM_NOTICE':
      return (
        typeof value.level === 'string' &&
        VALID_NOTICE_LEVELS.has(value.level as RoomNoticeLevel) &&
        typeof value.code === 'string' &&
        typeof value.message === 'string' &&
        typeof value.timestamp === 'number' &&
        Number.isFinite(value.timestamp)
      );

    default:
      return false;
  }
}
