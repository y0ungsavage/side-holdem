import { LEGENDARY_BOT_PROFILES } from './botProfiles';
import { createDeck, shuffleDeck } from './deck';
import { evaluateBestHand, findWinningEvaluatedHands, type EvaluatedHand } from './evaluator';
import { calculatePots, distributePotPayout } from './pots';
import type {
  ActionType,
  BotStyle,
  Card,
  CreateTableOptions,
  GamePhase,
  GameState,
  HandActionRecord,
  LegalActions,
  PlayerActionInput,
  PlayerHandObservation,
  PlayerState,
  Pot,
  PotPayout,
  Rng,
  SeatSetupInput,
  ShowdownHandResult,
  ShowdownResult,
  TableConfig,
} from './types';

export const BLIND_LEVEL_MULTIPLIERS = [
  1, 2, 3, 5, 7.5, 10, 15, 20, 30, 50, 75, 100, 150, 200,
] as const;

export const DEFAULT_TABLE_CONFIG: TableConfig = {
  variant: 'standard',
  mode: 'cash',
  maxPlayers: 6,
  smallBlind: 10,
  bigBlind: 20,
  baseSmallBlind: 10,
  baseBigBlind: 20,
  startingStack: 1000,
  rebuyAmount: 1000,
  blindIntervalHands: 0,
  squidGameEnabled: false,
  runItTwiceEnabled: false,
  aiDifficulty: 'shark',
};

const MAX_OPPONENT_HISTORY_HANDS = 20;

const MAX_TOTAL_TABLE_POINTS = Number.MAX_SAFE_INTEGER; // CHANGED

const DEFAULT_BOT_STYLES: readonly BotStyle[] = [
  'tight-aggressive',
  'loose-aggressive',
  'calling-station',
  'nit',
  'balanced',
  'aggressive',
];

export function getBlindMultiplier(level: number): number {
  if (!Number.isFinite(level) || level <= 1) {
    return BLIND_LEVEL_MULTIPLIERS[0];
  }
  if (level <= BLIND_LEVEL_MULTIPLIERS.length) {
    return BLIND_LEVEL_MULTIPLIERS[level - 1];
  }
  const extraLevels = level - BLIND_LEVEL_MULTIPLIERS.length;
  const lastMult = BLIND_LEVEL_MULTIPLIERS[BLIND_LEVEL_MULTIPLIERS.length - 1];
  return lastMult * Math.pow(1.5, extraLevels);
}

export function getEliminatedCount(state: Pick<GameState, 'players'>): number {
  return state.players.filter((p) => p.stack === 0 || p.status === 'busted').length;
}

function clonePlayer(p: PlayerState): PlayerState {
  return {
    ...p,
    holeCards: p.holeCards ? [{ ...p.holeCards[0] }, { ...p.holeCards[1] }] : null,
  };
}

function cloneShowdownResult(result: ShowdownResult | null): ShowdownResult | null {
  if (!result) return null;
  return {
    endedByFold: result.endedByFold,
    handResults: result.handResults.map((hr) => ({
      ...hr,
      holeCards: [{ ...hr.holeCards[0] }, { ...hr.holeCards[1] }],
      bestFiveCards: hr.bestFiveCards.map((c) => ({ ...c })),
    })),
    potPayouts: result.potPayouts.map((pp) => ({
      ...pp,
      winnerIds: [...pp.winnerIds],
      payouts: { ...pp.payouts },
    })),
    totalPayouts: { ...result.totalPayouts },
  };
}

function clonePlayerHistory(
  history?: Record<string, PlayerHandObservation[]>
): Record<string, PlayerHandObservation[]> {
  if (!history) return {};
  const copy: Record<string, PlayerHandObservation[]> = {};
  for (const [id, list] of Object.entries(history)) {
    copy[id] = list.map((obs) => ({ ...obs }));
  }
  return copy;
}

function recordHandStartObservations(
  history: Record<string, PlayerHandObservation[]>,
  playerIds: readonly string[],
  handNumber: number
): Record<string, PlayerHandObservation[]> {
  const next = clonePlayerHistory(history);
  for (const id of playerIds) {
    const existing = next[id] ?? [];
    if (existing.length > 0 && existing[existing.length - 1].handNumber === handNumber) {
      continue;
    }
    const updated = [
      ...existing,
      {
        handNumber,
        vpip: false,
        pfr: false,
        preflopShove: false,
        postflopShove: false,
        overbet: false,
        aggressionActions: 0,
        passiveActions: 0,
      },
    ];
    next[id] =
      updated.length > MAX_OPPONENT_HISTORY_HANDS
        ? updated.slice(-MAX_OPPONENT_HISTORY_HANDS)
        : updated;
  }
  return next;
}

function recordPublicActionObservation(
  state: GameState,
  playerId: string,
  street: GamePhase,
  actionType: ActionType,
  recordedAmount: number,
  addedChips: number,
  prevHighestBet: number,
  newCurrentBet: number,
  isAllInNow: boolean,
  potBefore: number
): void {
  const wasShove = actionType === 'all_in' || (isAllInNow && addedChips > 0);
  const wasAggressive =
    actionType === 'bet' ||
    actionType === 'raise' ||
    (actionType === 'all_in' && newCurrentBet > prevHighestBet);
  const wasOverbet =
    wasAggressive &&
    (addedChips >= potBefore * 1.15 ||
      (street === 'preflop' && newCurrentBet >= state.config.bigBlind * 6));

  const record: HandActionRecord = {
    playerId,
    street,
    type: actionType,
    amount: recordedAmount,
    potBefore,
    wasOverbet,
    wasShove,
  };
  state.handActions = [...(state.handActions ?? []), record];

  const history = state.playerHistory ?? {};
  const list = history[playerId] ?? [];
  let obs =
    list.length > 0 && list[list.length - 1].handNumber === state.handNumber
      ? list[list.length - 1]
      : null;
  if (!obs) {
    obs = {
      handNumber: state.handNumber,
      vpip: false,
      pfr: false,
      preflopShove: false,
      postflopShove: false,
      overbet: false,
      aggressionActions: 0,
      passiveActions: 0,
    };
    list.push(obs);
    if (list.length > MAX_OPPONENT_HISTORY_HANDS) {
      list.splice(0, list.length - MAX_OPPONENT_HISTORY_HANDS);
    }
    history[playerId] = list;
  }

  if (street === 'preflop') {
    if (
      actionType === 'call' ||
      actionType === 'bet' ||
      actionType === 'raise' ||
      actionType === 'all_in'
    ) {
      obs.vpip = true;
    }
    if (wasAggressive) {
      obs.pfr = true;
    }
    if (wasShove && newCurrentBet > prevHighestBet) {
      obs.preflopShove = true;
    }
  } else {
    if (wasShove && newCurrentBet > prevHighestBet) {
      obs.postflopShove = true;
    }
    if (wasOverbet) {
      obs.overbet = true;
    }
  }

  if (wasAggressive) {
    obs.aggressionActions += 1;
  } else if (actionType === 'call' || actionType === 'check') {
    obs.passiveActions += 1;
  }

  state.playerHistory = history;
}

function cloneState(state: GameState): GameState {
  return {
    ...state,
    config: { ...state.config },
    players: state.players.map(clonePlayer),
    communityCards: state.communityCards.map((c) => ({ ...c })),
    deck: state.deck.map((c) => ({ ...c })),
    pots: state.pots.map((pot) => ({
      ...pot,
      eligiblePlayerIds: [...pot.eligiblePlayerIds],
    })),
    lastAction: state.lastAction ? { ...state.lastAction } : null,
    showdownResult: cloneShowdownResult(state.showdownResult),
    lastSquidSettlement: state.lastSquidSettlement
      ? {
          ...state.lastSquidSettlement,
          payouts: { ...state.lastSquidSettlement.payouts },
        }
      : null,
    revealedPlayerIds: [...state.revealedPlayerIds],
    rabbitCards: state.rabbitCards.map((c) => ({ ...c })),
    secondBoard: state.secondBoard ? state.secondBoard.map((c) => ({ ...c })) : null,
    secondShowdownResult: cloneShowdownResult(state.secondShowdownResult),
    runItTwicePrompt: state.runItTwicePrompt
      ? {
          eligiblePlayerIds: [...state.runItTwicePrompt.eligiblePlayerIds],
          votes: { ...state.runItTwicePrompt.votes },
          ...(state.runItTwicePrompt.resolvedRuns !== undefined
            ? { resolvedRuns: state.runItTwicePrompt.resolvedRuns }
            : {}),
        }
      : null,
    playerHistory: clonePlayerHistory(state.playerHistory),
    handActions: (state.handActions ?? []).map((a) => ({ ...a })),
  };
}

function validateConfig(config: TableConfig): void {
  if (config.variant !== 'standard' && config.variant !== 'short_deck') {
    throw new Error(`Invalid game variant: ${String(config.variant)}`);
  }
  if (config.mode !== 'tournament' && config.mode !== 'cash') {
    throw new Error(`Invalid table mode: ${String(config.mode)}`);
  }
  const minPlayers = config.variant === 'short_deck' ? 3 : 5;
  if (
    !Number.isSafeInteger(config.maxPlayers) ||
    config.maxPlayers < minPlayers ||
    config.maxPlayers > 9
  ) {
    throw new Error(
      `maxPlayers must be an integer between ${minPlayers} and 9 for ${config.variant} (got ${config.maxPlayers})`
    );
  }
  if (!Number.isSafeInteger(config.smallBlind) || config.smallBlind <= 0) {
    throw new Error('smallBlind must be a positive safe integer');
  }
  if (!Number.isSafeInteger(config.bigBlind) || config.bigBlind < config.smallBlind) {
    throw new Error('bigBlind must be a safe integer >= smallBlind');
  }
  if (!Number.isSafeInteger(config.baseSmallBlind) || config.baseSmallBlind <= 0) {
    throw new Error('baseSmallBlind must be a positive safe integer');
  }
  if (!Number.isSafeInteger(config.baseBigBlind) || config.baseBigBlind < config.baseSmallBlind) {
    throw new Error('baseBigBlind must be a safe integer >= baseSmallBlind');
  }
  if (!Number.isSafeInteger(config.startingStack) || config.startingStack <= 0) {
    throw new Error('startingStack must be a positive safe integer');
  }
  if (!Number.isSafeInteger(config.rebuyAmount) || config.rebuyAmount <= 0) {
    throw new Error('rebuyAmount must be a positive safe integer');
  }
  if (!Number.isSafeInteger(config.blindIntervalHands) || config.blindIntervalHands < 0) {
    throw new Error('blindIntervalHands must be a non-negative safe integer');
  }
  if (typeof config.squidGameEnabled !== 'boolean') {
    throw new Error('squidGameEnabled must be a boolean');
  }
  if (typeof config.runItTwiceEnabled !== 'boolean') {
    throw new Error('runItTwiceEnabled must be a boolean');
  }
}

function createPlayerState(input: SeatSetupInput, seatIndex: number, defaultStack: number): PlayerState {
  const stack = input.stack ?? defaultStack;
  if (!Number.isSafeInteger(stack) || stack < 0) {
    throw new Error(`Invalid stack for player ${input.id}`);
  }
  return {
    id: input.id,
    name: input.name,
    seatIndex,
    isBot: Boolean(input.isBot),
    botStyle: input.isBot ? input.botStyle ?? 'balanced' : undefined,
    stack,
    currentBet: 0,
    totalCommitted: 0,
    status: stack > 0 ? 'active' : 'busted',
    holeCards: null,
    holeCardCount: 0,
    hasActedThisRound: false,
    canReopenBetting: true,
    isDealer: false,
    isSmallBlind: false,
    isBigBlind: false,
    rebuyCount: 0,
    squidCount: 0,
  };
}

// CHANGED: Reserve each amount before adding it to the table total.
function assertTablePointsWithinCap(players: readonly PlayerState[], addedPoints = 0): void {
  let remaining = MAX_TOTAL_TABLE_POINTS - addedPoints;
  for (const { stack, totalCommitted } of players) {
    if (stack > remaining || totalCommitted > remaining - stack) {
      throw new Error('Total table points cannot exceed the maximum safe integer');
    }
    remaining -= stack;
    remaining -= totalCommitted;
  }
}

/**
 * Creates a new 5-9 seat Texas Hold'em table in the 'waiting' phase.
 */
export function createTable(options: CreateTableOptions = {}): GameState {
  const mode = options.config?.mode ?? DEFAULT_TABLE_CONFIG.mode;
  const smallBlind = options.config?.smallBlind ?? DEFAULT_TABLE_CONFIG.smallBlind;
  const bigBlind = options.config?.bigBlind ?? DEFAULT_TABLE_CONFIG.bigBlind;
  const baseSmallBlind = options.config?.baseSmallBlind ?? smallBlind;
  const baseBigBlind = options.config?.baseBigBlind ?? bigBlind;
  const blindIntervalHands =
    options.config?.blindIntervalHands ?? (mode === 'tournament' ? 10 : 0);

  const config: TableConfig = {
    ...DEFAULT_TABLE_CONFIG,
    ...options.config,
    mode,
    smallBlind,
    bigBlind,
    baseSmallBlind,
    baseBigBlind,
    blindIntervalHands,
  };
  validateConfig(config);

  const usedSeats = new Set<number>();
  const usedIds = new Set<string>();
  const players: PlayerState[] = [];

  for (const input of options.players ?? []) {
    if (usedIds.has(input.id)) {
      throw new Error(`Duplicate player id: ${input.id}`);
    }
    let seatIndex = input.seatIndex;
    if (seatIndex === undefined) {
      seatIndex = 0;
      while (usedSeats.has(seatIndex) && seatIndex < config.maxPlayers) {
        seatIndex++;
      }
    }
    if (!Number.isInteger(seatIndex) || seatIndex < 0 || seatIndex >= config.maxPlayers) {
      throw new Error(`Invalid seatIndex ${seatIndex} for maxPlayers=${config.maxPlayers}`);
    }
    if (usedSeats.has(seatIndex)) {
      throw new Error(`Seat ${seatIndex} is already occupied`);
    }
    usedIds.add(input.id);
    usedSeats.add(seatIndex);
    players.push(createPlayerState(input, seatIndex, config.startingStack));
  }

  if (options.fillBots) {
    const usedNames = new Set(players.map((p) => p.name.trim().toLowerCase()));
    let botNum = 1;
    let profileIndex = 0;

    for (let seat = 0; seat < config.maxPlayers; seat++) {
      if (usedSeats.has(seat)) continue;
      let botId = `bot-${seat}`;
      while (usedIds.has(botId)) {
        botId = `bot-${seat}-${botNum++}`;
      }
      usedIds.add(botId);
      usedSeats.add(seat);

      let botName: string;
      let botStyle: BotStyle;
      if (options.botPrefix !== undefined) {
        botName = `${options.botPrefix} ${seat + 1}`;
        botStyle = DEFAULT_BOT_STYLES[seat % DEFAULT_BOT_STYLES.length];
      } else {
        let chosenProfile: { name: string; style: BotStyle } | undefined;
        while (profileIndex < LEGENDARY_BOT_PROFILES.length) {
          const candidate = LEGENDARY_BOT_PROFILES[profileIndex++];
          if (!usedNames.has(candidate.name.toLowerCase())) {
            chosenProfile = candidate;
            break;
          }
        }
        if (chosenProfile) {
          botName = chosenProfile.name;
          botStyle = chosenProfile.style;
        } else {
          botName = `Bot ${seat + 1}`;
          botStyle = DEFAULT_BOT_STYLES[seat % DEFAULT_BOT_STYLES.length];
        }
        usedNames.add(botName.toLowerCase());
      }

      players.push(
        createPlayerState(
          {
            id: botId,
            name: botName,
            seatIndex: seat,
            isBot: true,
            botStyle,
          },
          seat,
          config.startingStack
        )
      );
    }
  }

  assertTablePointsWithinCap(players); // CHANGED
  players.sort((a, b) => a.seatIndex - b.seatIndex);

  return {
    handNumber: 0,
    phase: 'waiting',
    config,
    players,
    dealerSeatIndex: players[0]?.seatIndex ?? 0,
    smallBlindSeatIndex: null,
    bigBlindSeatIndex: null,
    activePlayerId: null,
    communityCards: [],
    deck: [],
    pots: [],
    currentHighestBet: 0,
    minRaiseIncrement: config.bigBlind,
    lastFullBet: 0,
    lastAggressorId: null,
    lastAction: null,
    showdownResult: null,
    blindLevel: 1,
    handsUntilNextBlind:
      config.mode === 'tournament' && config.blindIntervalHands > 0
        ? config.blindIntervalHands
        : null,
    tournamentWinnerId: null,
    squidRound: 1,
    lastSquidSettlement: null,
    revealedPlayerIds: [],
    rabbitCards: [],
    secondBoard: null,
    secondShowdownResult: null,
    runItTwicePrompt: null,
    playerHistory: {},
    handActions: [],
  };
}

/**
 * Adds a player to an empty seat while between hands ('waiting' or 'showdown').
 */
export function addPlayer(state: GameState, input: SeatSetupInput): GameState {
  if (state.phase !== 'waiting' && state.phase !== 'showdown') {
    throw new Error('Cannot add players during an active hand');
  }
  const next = cloneState(state);
  if (next.players.some((p) => p.id === input.id)) {
    throw new Error(`Duplicate player id: ${input.id}`);
  }
  const occupied = new Set(next.players.map((p) => p.seatIndex));
  let seatIndex = input.seatIndex;
  if (seatIndex === undefined) {
    seatIndex = 0;
    while (occupied.has(seatIndex) && seatIndex < next.config.maxPlayers) {
      seatIndex++;
    }
  }
  if (!Number.isInteger(seatIndex) || seatIndex < 0 || seatIndex >= next.config.maxPlayers) {
    throw new Error(`Invalid or full seatIndex: ${seatIndex}`);
  }
  if (occupied.has(seatIndex)) {
    throw new Error(`Seat ${seatIndex} is already occupied`);
  }
  const player = createPlayerState(input, seatIndex, next.config.startingStack); // CHANGED
  assertTablePointsWithinCap(next.players, player.stack);
  next.players.push(player);
  next.players.sort((a, b) => a.seatIndex - b.seatIndex);
  return next;
}

/**
 * Rebuys chips for a busted player (stack === 0) between hands ('waiting' or 'showdown').
 * Uses play-money points only.
 */
export function rebuyPlayer(state: GameState, playerId: string, amount?: number): GameState {
  if (state.config.mode === 'tournament') {
    throw new Error('Rebuy is disabled in tournament mode');
  }
  if (state.phase !== 'waiting' && state.phase !== 'showdown') {
    throw new Error('Rebuy is only allowed between hands');
  }
  const next = cloneState(state);
  const player = next.players.find((p) => p.id === playerId);
  if (!player) {
    throw new Error(`Unknown player: ${playerId}`);
  }
  if (player.stack > 0) {
    throw new Error(`Player ${playerId} still has chips (${player.stack}) and cannot rebuy`);
  }
  const rebuyChips = amount ?? next.config.rebuyAmount;
  if (!Number.isSafeInteger(rebuyChips) || rebuyChips <= 0) {
    throw new Error('Rebuy amount must be a positive safe integer');
  }
  assertTablePointsWithinCap(next.players, rebuyChips); // CHANGED
  player.stack = rebuyChips;
  player.status = 'active';
  player.rebuyCount += 1;
  return next;
}

function findNextPlayerClockwise(
  players: readonly PlayerState[],
  fromSeat: number,
  maxPlayers: number,
  predicate: (p: PlayerState) => boolean,
  inclusive = false
): PlayerState | null {
  const bySeat = new Map<number, PlayerState>();
  for (const p of players) {
    bySeat.set(p.seatIndex, p);
  }
  const startOffset = inclusive ? 0 : 1;
  for (let offset = startOffset; offset <= maxPlayers; offset++) {
    const seat = (fromSeat + offset) % maxPlayers;
    const candidate = bySeat.get(seat);
    if (candidate && predicate(candidate)) {
      return candidate;
    }
  }
  return null;
}

function postForcedChip(player: PlayerState, requestedAmount: number): number {
  const posted = Math.min(player.stack, requestedAmount);
  player.stack -= posted;
  player.currentBet += posted;
  player.totalCommitted += posted;
  if (player.stack === 0) {
    player.status = 'all_in';
  }
  return posted;
}

function updateTournamentWinner(state: GameState): void {
  if (state.config.mode !== 'tournament') {
    state.tournamentWinnerId = null;
    return;
  }
  const survivors = state.players.filter((p) => p.stack > 0);
  state.tournamentWinnerId = survivors.length === 1 ? survivors[0].id : null;
}

export function isSquidAlivePlayer(player: Pick<PlayerState, 'stack' | 'status'>): boolean {
  return player.stack > 0 && player.status !== 'busted' && player.status !== 'sitting_out';
}

function resolveSquidGame(state: GameState): void {
  if (!state.config.squidGameEnabled || !state.showdownResult) {
    return;
  }

  // 1. Award squids to main-pot winner(s) who still have chips (deduplicated across Run It Twice boards)
  const mainPot = state.pots.find((pot) => pot.isMain) ?? state.pots[0];
  const mainWinnerIdSet = new Set<string>();
  const collectMainWinners = (result: ShowdownResult | null) => {
    if (!result) return;
    const mainPotPayout = mainPot
      ? result.potPayouts.find((pp) => pp.potId === mainPot.id) ?? result.potPayouts[0]
      : result.potPayouts[0];
    for (const id of mainPotPayout?.winnerIds ?? []) {
      mainWinnerIdSet.add(id);
    }
  };
  collectMainWinners(state.showdownResult);
  collectMainWinners(state.secondShowdownResult);

  for (const winnerId of mainWinnerIdSet) {
    const winner = state.players.find((p) => p.id === winnerId);
    if (winner && winner.stack > 0) {
      winner.squidCount += 1;
    }
  }

  // 2. Check Squid Round completion among active non-sitting-out players with chips
  const alive = state.players.filter(isSquidAlivePlayer);
  const zeroSquidPlayers = alive.filter((p) => p.squidCount === 0);
  const safePlayers = alive.filter((p) => p.squidCount > 0);

  if (zeroSquidPlayers.length === 1 && safePlayers.length >= 1) {
    const loser = zeroSquidPlayers[0];
    const halfMax = Math.floor(MAX_TOTAL_TABLE_POINTS / 2);
    const penaltyPerWinner =
      state.config.bigBlind > halfMax
        ? MAX_TOTAL_TABLE_POINTS
        : state.config.bigBlind * 2;

    const safeCount = safePlayers.length;
    const payouts: Record<string, number> = {};
    let totalPaid = 0;

    if (Math.floor(loser.stack / safeCount) >= penaltyPerWinner) {
      for (const safePlayer of safePlayers) {
        safePlayer.stack += penaltyPerWinner;
        payouts[safePlayer.id] = penaltyPerWinner;
      }
      totalPaid = penaltyPerWinner * safeCount;
      loser.stack -= totalPaid;
      if (loser.stack === 0) {
        loser.status = 'busted';
      }
    } else {
      const maxPlayers = state.config.maxPlayers;
      const orderedSafePlayers = [...safePlayers].sort((a, b) => {
        const distA =
          (a.seatIndex - state.dealerSeatIndex - 1 + maxPlayers * 2) % maxPlayers;
        const distB =
          (b.seatIndex - state.dealerSeatIndex - 1 + maxPlayers * 2) % maxPlayers;
        return distA - distB;
      });

      const available = loser.stack;
      const baseShare = Math.floor(available / safeCount);
      let remainder = available % safeCount;

      for (const safePlayer of orderedSafePlayers) {
        const extra = remainder > 0 ? 1 : 0;
        if (remainder > 0) remainder--;
        const share = baseShare + extra;
        safePlayer.stack += share;
        payouts[safePlayer.id] = share;
        totalPaid += share;
      }

      loser.stack = 0;
      loser.status = 'busted';
    }

    state.lastSquidSettlement = {
      round: state.squidRound,
      loserId: loser.id,
      loserName: loser.name,
      penaltyPerWinner,
      payouts,
      totalPaid,
    };
    state.squidRound += 1;
    for (const p of state.players) {
      p.squidCount = 0;
    }
  } else if (zeroSquidPlayers.length === 0 && safePlayers.length >= 2) {
    state.squidRound += 1;
    for (const p of state.players) {
      p.squidCount = 0;
    }
  }
}

function evaluateShowdownBoard(
  state: GameState,
  contenders: readonly PlayerState[],
  board: readonly Card[],
  potAmountForPot: (pot: Pot) => number
): ShowdownResult {
  const evaluatedByPlayer = new Map<string, EvaluatedHand>();
  const handResults: ShowdownHandResult[] = [];

  for (const player of contenders) {
    if (!player.holeCards) {
      throw new Error(`Contender ${player.id} is missing hole cards at showdown`);
    }
    const evaluated = evaluateBestHand(
      player.holeCards,
      board,
      state.config.variant ?? 'standard'
    );
    evaluatedByPlayer.set(player.id, evaluated);
    handResults.push({
      playerId: player.id,
      holeCards: [{ ...player.holeCards[0] }, { ...player.holeCards[1] }],
      handName: evaluated.handName,
      handDescription: evaluated.handDescription,
      bestFiveCards: evaluated.bestFiveCards,
    });
  }

  const potPayouts: PotPayout[] = [];
  const totalPayouts: Record<string, number> = {};

  for (const pot of state.pots) {
    const eligibleEntries = pot.eligiblePlayerIds
      .map((id) => {
        const evaluated = evaluatedByPlayer.get(id);
        return evaluated ? { playerId: id, evaluated } : null;
      })
      .filter((entry): entry is { playerId: string; evaluated: EvaluatedHand } => entry !== null);

    const potAmount = potAmountForPot(pot);
    const winnerIds = findWinningEvaluatedHands(eligibleEntries);
    const payouts = distributePotPayout(
      potAmount,
      winnerIds,
      state.players,
      state.dealerSeatIndex,
      state.config.maxPlayers
    );

    potPayouts.push({
      potId: pot.id,
      potAmount,
      winnerIds,
      payouts,
    });

    for (const [winnerId, amount] of Object.entries(payouts)) {
      totalPayouts[winnerId] = (totalPayouts[winnerId] ?? 0) + amount;
    }
  }

  return {
    endedByFold: false,
    handResults,
    potPayouts,
    totalPayouts,
  };
}

function finalizeShowdownPayouts(
  state: GameState,
  combinedPayouts: Record<string, number>
): void {
  for (const player of state.players) {
    const won = combinedPayouts[player.id] ?? 0;
    if (won > 0) {
      player.stack += won;
    }
    player.totalCommitted = 0; // CHANGED: Keep settled pot amounts in the showdown records.
    if (player.stack === 0) {
      player.status = 'busted';
    }
  }
  resolveSquidGame(state);
  updateTournamentWinner(state);
}

function resolveShowdown(state: GameState): void {
  const contenders = state.players.filter(
    (p) => p.status === 'active' || p.status === 'all_in'
  );
  state.pots = calculatePots(state.players);
  state.activePlayerId = null;
  state.phase = 'showdown';
  state.secondBoard = null;
  state.secondShowdownResult = null;

  if (contenders.length === 1) {
    const soleWinner = contenders[0];
    const potPayouts: PotPayout[] = [];
    const totalPayouts: Record<string, number> = {};

    for (const pot of state.pots) {
      potPayouts.push({
        potId: pot.id,
        potAmount: pot.amount,
        winnerIds: [soleWinner.id],
        payouts: { [soleWinner.id]: pot.amount },
      });
      totalPayouts[soleWinner.id] = (totalPayouts[soleWinner.id] ?? 0) + pot.amount;
    }

    state.showdownResult = {
      endedByFold: true,
      handResults: [],
      potPayouts,
      totalPayouts,
    };
    finalizeShowdownPayouts(state, totalPayouts);
    return;
  }

  const result = evaluateShowdownBoard(state, contenders, state.communityCards, (pot) => pot.amount);
  state.showdownResult = result;
  finalizeShowdownPayouts(state, result.totalPayouts);
}

function executeRunItTwiceRunout(
  state: GameState,
  contenders: PlayerState[],
  needed: number
): void {
  const sharedBoard = state.communityCards.map((c) => ({ ...c }));
  const board1Extra = state.deck.slice(0, needed).map((c) => ({ ...c }));
  const board2Extra = state.deck.slice(needed, needed * 2).map((c) => ({ ...c }));
  state.deck = state.deck.slice(needed * 2);

  const board1 = [...sharedBoard, ...board1Extra];
  const board2 = [...sharedBoard, ...board2Extra];

  state.pots = calculatePots(state.players);
  state.activePlayerId = null;
  state.phase = 'showdown';
  state.communityCards = board1;
  state.secondBoard = board2;

  const board1Result = evaluateShowdownBoard(
    state,
    contenders,
    board1,
    (pot) => Math.ceil(pot.amount / 2)
  );
  const board2Result = evaluateShowdownBoard(
    state,
    contenders,
    board2,
    (pot) => Math.floor(pot.amount / 2)
  );

  const combinedPayouts: Record<string, number> = {};
  for (const [id, amount] of Object.entries(board1Result.totalPayouts)) {
    combinedPayouts[id] = (combinedPayouts[id] ?? 0) + amount;
  }
  for (const [id, amount] of Object.entries(board2Result.totalPayouts)) {
    combinedPayouts[id] = (combinedPayouts[id] ?? 0) + amount;
  }

  state.showdownResult = board1Result;
  state.secondShowdownResult = board2Result;
  finalizeShowdownPayouts(state, combinedPayouts);
}

function resolveAllInRunout(state: GameState): void {
  const contenders = state.players.filter(
    (p) => p.status === 'active' || p.status === 'all_in'
  );
  const needed = 5 - state.communityCards.length;

  if (
    contenders.length >= 2 &&
    needed > 0 &&
    state.deck.length >= needed * 2
  ) {
    state.pots = calculatePots(state.players);
    state.activePlayerId = null;
    state.runItTwicePrompt = {
      eligiblePlayerIds: contenders.map((p) => p.id),
      votes: {},
    };
    return;
  }

  if (needed > 0) {
    dealCommunityCards(state, needed);
  }
  resolveShowdown(state);
}

/**
 * Records a contender's Run It Twice vote (1 or 2 runs) during an all-in runout pause.
 * Resolves to 2 runs only when all eligible contenders unanimously vote 2; any vote for 1 runs once.
 */
export function submitRunItTwiceVote(
  state: GameState,
  playerId: string,
  runs: 1 | 2
): GameState {
  const prompt = state.runItTwicePrompt;
  if (!prompt || prompt.resolvedRuns !== undefined) {
    throw new Error('No active Run It Twice vote is pending');
  }
  if (runs !== 1 && runs !== 2) {
    throw new Error(`Invalid Run It Twice vote: ${String(runs)}`);
  }
  if (!prompt.eligiblePlayerIds.includes(playerId)) {
    throw new Error(`Player ${playerId} is not eligible to vote for Run It Twice`);
  }
  if (prompt.votes[playerId] !== undefined) {
    return state;
  }

  const next = cloneState(state);
  const nextPrompt = next.runItTwicePrompt!;
  nextPrompt.votes[playerId] = runs;

  const allVoted = nextPrompt.eligiblePlayerIds.every(
    (id) => nextPrompt.votes[id] !== undefined
  );
  if (!allVoted) {
    return next;
  }

  const unanimousTwo = nextPrompt.eligiblePlayerIds.every(
    (id) => nextPrompt.votes[id] === 2
  );
  const resolvedRuns: 1 | 2 = unanimousTwo ? 2 : 1;
  nextPrompt.resolvedRuns = resolvedRuns;

  const contenders = next.players.filter(
    (p) => p.status === 'active' || p.status === 'all_in'
  );
  const needed = 5 - next.communityCards.length;

  if (resolvedRuns === 2 && contenders.length >= 2 && needed > 0 && next.deck.length >= needed * 2) {
    executeRunItTwiceRunout(next, contenders, needed);
  } else {
    if (needed > 0) {
      dealCommunityCards(next, needed);
    }
    resolveShowdown(next);
  }

  return next;
}

function dealCommunityCards(state: GameState, count: number): void {
  for (let i = 0; i < count; i++) {
    const card = state.deck.shift();
    if (!card) {
      throw new Error('Deck exhausted while dealing community cards');
    }
    state.communityCards.push(card);
  }
}

function advanceStreetOrShowdown(state: GameState): void {
  for (const p of state.players) {
    p.currentBet = 0;
    p.hasActedThisRound = false;
    p.canReopenBetting = true;
  }
  state.currentHighestBet = 0;
  state.minRaiseIncrement = state.config.bigBlind;
  state.lastFullBet = 0;
  state.lastAggressorId = null;

  const activePlayers = state.players.filter((p) => p.status === 'active');

  if (state.phase === 'river') {
    resolveShowdown(state);
    return;
  }

  // If 0 or 1 active players remain (others are all-in or folded), run out the board
  if (activePlayers.length <= 1) {
    resolveAllInRunout(state);
    return;
  }

  const nextPhaseMap: Record<'preflop' | 'flop' | 'turn', GamePhase> = {
    preflop: 'flop',
    flop: 'turn',
    turn: 'river',
  };

  if (state.phase === 'preflop') {
    dealCommunityCards(state, 3);
    state.phase = nextPhaseMap.preflop;
  } else if (state.phase === 'flop') {
    dealCommunityCards(state, 1);
    state.phase = nextPhaseMap.flop;
  } else if (state.phase === 'turn') {
    dealCommunityCards(state, 1);
    state.phase = nextPhaseMap.turn;
  }

  const firstActor = findNextPlayerClockwise(
    state.players,
    state.dealerSeatIndex,
    state.config.maxPlayers,
    (p) => p.status === 'active'
  );
  state.activePlayerId = firstActor ? firstActor.id : null;
}

/**
 * Starts a new hand, rotates dealer button, posts blinds, deals hole cards,
 * and sets the first preflop actor (or runs out to showdown if blinds leave <=1 active stack).
 */
export function startHand(state: GameState, rng?: Rng): GameState { // CHANGED: Default entropy belongs to shuffleDeck.
  if (state.tournamentWinnerId !== null) {
    throw new Error('Tournament has already concluded');
  }
  if (state.phase !== 'waiting' && state.phase !== 'showdown') {
    throw new Error(`Cannot start hand in phase "${state.phase}"`);
  }

  const next = cloneState(state);
  const nextHandNumber = next.handNumber + 1;

  if (next.config.mode === 'tournament' && next.config.blindIntervalHands > 0) {
    const level = Math.floor((nextHandNumber - 1) / next.config.blindIntervalHands) + 1;
    const mult = getBlindMultiplier(level);
    const rawSmall = next.config.baseSmallBlind * mult;
    const rawBig = next.config.baseBigBlind * mult;
    const roundedSmall = Math.round(rawSmall);
    const roundedBig = Math.round(rawBig);

    let nextSmall: number;
    let nextBig: number;
    if (
      Number.isSafeInteger(roundedSmall) &&
      Number.isSafeInteger(roundedBig) &&
      roundedSmall <= MAX_TOTAL_TABLE_POINTS &&
      roundedBig <= MAX_TOTAL_TABLE_POINTS
    ) {
      nextSmall = Math.max(1, roundedSmall);
      nextBig = Math.max(nextSmall, roundedBig);
    } else {
      nextBig = MAX_TOTAL_TABLE_POINTS;
      const proportionalSmall = Math.floor(
        (next.config.baseSmallBlind / next.config.baseBigBlind) * nextBig
      );
      nextSmall = Math.max(
        1,
        Math.min(
          nextBig,
          Number.isSafeInteger(proportionalSmall) ? proportionalSmall : nextBig
        )
      );
    }

    next.config.smallBlind = nextSmall;
    next.config.bigBlind = nextBig;
    next.blindLevel = level;
    next.handsUntilNextBlind =
      next.config.blindIntervalHands -
      ((nextHandNumber - 1) % next.config.blindIntervalHands);
  } else {
    next.blindLevel = 1;
    next.handsUntilNextBlind = null;
  }

  for (const p of next.players) {
    p.currentBet = 0;
    p.totalCommitted = 0;
    p.holeCards = null;
    p.holeCardCount = 0;
    p.hasActedThisRound = false;
    p.canReopenBetting = true;
    p.isDealer = false;
    p.isSmallBlind = false;
    p.isBigBlind = false;
    if (p.status !== 'sitting_out') {
      p.status = p.stack > 0 ? 'active' : 'busted';
    }
  }

  const eligible = next.players.filter((p) => p.status === 'active' && p.stack > 0);
  if (eligible.length < 2) {
    throw new Error('At least 2 players with chips are required to start a hand');
  }

  const isFirstHand = next.handNumber === 0;
  let dealerPlayer = findNextPlayerClockwise(
    next.players,
    next.dealerSeatIndex,
    next.config.maxPlayers,
    (p) => p.status === 'active',
    isFirstHand
  );
  if (!dealerPlayer) {
    throw new Error('Failed to select dealer');
  }

  // CHANGED: Poker TDA Rule 36-C — starting heads-up play, adjust the button so
  // no player posts the big blind twice in a row. The heads-up dealer posts the
  // small blind, so if the naive button move would give the big blind to the
  // previous hand's big blind, that player takes the button instead.
  if (eligible.length === 2 && !isFirstHand && state.bigBlindSeatIndex !== null) {
    const naiveBigBlind = findNextPlayerClockwise(
      next.players,
      dealerPlayer.seatIndex,
      next.config.maxPlayers,
      (p) => p.status === 'active'
    );
    if (naiveBigBlind && naiveBigBlind.seatIndex === state.bigBlindSeatIndex) {
      dealerPlayer = naiveBigBlind;
    }
  }

  dealerPlayer.isDealer = true;
  next.dealerSeatIndex = dealerPlayer.seatIndex;

  let sbPlayer: PlayerState;
  let bbPlayer: PlayerState;
  if (eligible.length === 2) {
    // Heads-up rule: dealer posts small blind, other player posts big blind
    sbPlayer = dealerPlayer;
    const other = findNextPlayerClockwise(
      next.players,
      dealerPlayer.seatIndex,
      next.config.maxPlayers,
      (p) => p.status === 'active'
    );
    if (!other) throw new Error('Failed to select heads-up big blind');
    bbPlayer = other;
  } else {
    const sb = findNextPlayerClockwise(
      next.players,
      dealerPlayer.seatIndex,
      next.config.maxPlayers,
      (p) => p.status === 'active'
    );
    if (!sb) throw new Error('Failed to select small blind');
    sbPlayer = sb;
    const bb = findNextPlayerClockwise(
      next.players,
      sbPlayer.seatIndex,
      next.config.maxPlayers,
      (p) => p.status === 'active'
    );
    if (!bb) throw new Error('Failed to select big blind');
    bbPlayer = bb;
  }

  sbPlayer.isSmallBlind = true;
  bbPlayer.isBigBlind = true;
  next.smallBlindSeatIndex = sbPlayer.seatIndex;
  next.bigBlindSeatIndex = bbPlayer.seatIndex;

  postForcedChip(sbPlayer, next.config.smallBlind);
  postForcedChip(bbPlayer, next.config.bigBlind);

  const deck = shuffleDeck(createDeck(next.config.variant ?? 'standard'), rng);
  // Deal 2 hole cards to each player starting clockwise from SB
  const dealOrder: PlayerState[] = [];
  let cursor = sbPlayer.seatIndex;
  for (let i = 0; i < next.config.maxPlayers; i++) {
    const p = next.players.find((pl) => pl.seatIndex === (cursor + i) % next.config.maxPlayers);
    if (p && (p.status === 'active' || p.status === 'all_in')) {
      dealOrder.push(p);
    }
  }
  const firstCards = new Map<string, Card>();
  for (const p of dealOrder) {
    firstCards.set(p.id, deck.shift()!);
  }
  for (const p of dealOrder) {
    const c1 = firstCards.get(p.id)!;
    const c2 = deck.shift()!;
    p.holeCards = [c1, c2];
    p.holeCardCount = 2;
  }

  next.handNumber += 1;
  next.phase = 'preflop';
  next.communityCards = [];
  next.deck = deck;
  next.currentHighestBet = next.config.bigBlind;
  next.minRaiseIncrement = next.config.bigBlind;
  next.lastFullBet = next.config.bigBlind;
  next.lastAggressorId = null;
  next.lastAction = null;
  next.showdownResult = null;
  next.lastSquidSettlement = null;
  next.revealedPlayerIds = [];
  next.rabbitCards = [];
  next.secondBoard = null;
  next.secondShowdownResult = null;
  next.runItTwicePrompt = null;
  next.handActions = [];
  next.playerHistory = recordHandStartObservations(
    next.playerHistory ?? {},
    dealOrder.map((p) => p.id),
    next.handNumber
  );
  next.pots = calculatePots(next.players);

  const activePlayers = next.players.filter((p) => p.status === 'active');
  const maxAllInBet = next.players
    .filter((p) => p.status === 'all_in')
    .reduce((max, p) => Math.max(max, p.currentBet), 0);
  if (
    activePlayers.length === 0 ||
    (activePlayers.length === 1 && activePlayers[0].currentBet >= maxAllInBet)
  ) {
    // Blinds put everyone (or all but one covering player) all-in -> run out board
    resolveAllInRunout(next);
    return next;
  }

  const firstActor = findNextPlayerClockwise(
    next.players,
    bbPlayer.seatIndex,
    next.config.maxPlayers,
    (p) => p.status === 'active'
  );
  next.activePlayerId = firstActor ? firstActor.id : null;

  return next;
}

/**
 * Computes legal actions and exact bet/raise bounds for the specified player.
 */
export function getLegalActions(state: GameState, playerId: string): LegalActions {
  const empty: LegalActions = {
    canFold: false,
    canCheck: false,
    canCall: false,
    callAmount: 0,
    canBet: false,
    minBet: 0,
    maxBet: 0,
    canRaise: false,
    minRaiseTo: 0,
    maxRaiseTo: 0,
    canAllIn: false,
    allInAmount: 0,
    allowedActions: [],
  };

  if (
    state.phase === 'waiting' ||
    state.phase === 'showdown' ||
    (state.runItTwicePrompt !== null && state.runItTwicePrompt.resolvedRuns === undefined) ||
    state.activePlayerId !== playerId
  ) {
    return empty;
  }

  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.status !== 'active' || player.stack <= 0) {
    return empty;
  }

  const toCall = Math.max(0, state.currentHighestBet - player.currentBet);
  const canFold = true;
  const canCheck = toCall === 0;
  const canCall = toCall > 0 && player.stack > 0;
  const callAmount = canCall ? Math.min(toCall, player.stack) : 0;

  const totalCommitAvailable = player.currentBet + player.stack;
  const canBet = state.currentHighestBet === 0 && player.stack > 0;
  const minBet = canBet ? Math.min(player.stack, state.config.bigBlind) : 0;
  const maxBet = canBet ? totalCommitAvailable : 0;

  // CHANGED: A raise needs at least one remaining opponent who can still respond.
  const hasActiveOpponent = state.players.some(
    (p) => p.id !== player.id && p.status === 'active' && p.stack > 0
  );
  const canRaise =
    state.currentHighestBet > 0 &&
    player.stack > toCall &&
    player.canReopenBetting &&
    hasActiveOpponent;
  const minRaiseTo = canRaise
    ? state.currentHighestBet + Math.min(player.stack - toCall, state.minRaiseIncrement) // CHANGED
    : 0;
  const maxRaiseTo = canRaise ? totalCommitAvailable : 0;

  const canAllIn =
    player.stack > 0 &&
    (player.stack <= toCall || (player.canReopenBetting && hasActiveOpponent)); // CHANGED: Keep exact/short all-in calls, block overcall shoves.
  const allInAmount = canAllIn ? totalCommitAvailable : 0;

  const allowedActions: ActionType[] = [];
  if (canFold) allowedActions.push('fold');
  if (canCheck) allowedActions.push('check');
  if (canCall) allowedActions.push('call');
  if (canBet) allowedActions.push('bet');
  if (canRaise) allowedActions.push('raise');
  if (canAllIn) allowedActions.push('all_in');

  return {
    canFold,
    canCheck,
    canCall,
    callAmount,
    canBet,
    minBet,
    maxBet,
    canRaise,
    minRaiseTo,
    maxRaiseTo,
    canAllIn,
    allInAmount,
    allowedActions,
  };
}

// CHANGED: Short raises preserve each player's last acted bet as the reopening threshold.
function reopenOtherActivePlayers(
  players: PlayerState[],
  actorId: string,
  fullRaise: boolean,
  newHighestBet: number,
  minRaiseIncrement: number
): void {
  for (const p of players) {
    if (p.id === actorId || p.status !== 'active') continue;
    if (fullRaise) {
      p.hasActedThisRound = false;
      p.canReopenBetting = true;
    } else if (p.hasActedThisRound) {
      p.canReopenBetting = newHighestBet - p.currentBet >= minRaiseIncrement;
    }
  }
}

// CHANGED: Only the increase over the immediately preceding bet sets the next raise size.
function applyBetOrRaiseUpdate(next: GameState, actorId: string, target: number): void {
  const previousIncrement = next.minRaiseIncrement;
  const raiseSize = target - next.currentHighestBet;

  next.currentHighestBet = target;
  if (target - next.lastFullBet >= previousIncrement) {
    next.minRaiseIncrement = Math.max(previousIncrement, raiseSize);
    next.lastFullBet = target;
  }
  next.lastAggressorId = actorId;
  reopenOtherActivePlayers(
    next.players,
    actorId,
    raiseSize >= previousIncrement,
    target,
    previousIncrement
  );
}

/**
 * Validates and applies a player action, advancing turns, streets, side pots, or showdown.
 */
export function applyAction(
  state: GameState,
  playerId: string,
  input: PlayerActionInput
): GameState {
  if (state.phase === 'waiting' || state.phase === 'showdown') {
    throw new Error(`Cannot apply action in phase "${state.phase}"`);
  }
  if (state.runItTwicePrompt !== null && state.runItTwicePrompt.resolvedRuns === undefined) {
    throw new Error('Cannot apply action while waiting for Run It Twice votes');
  }
  if (state.activePlayerId !== playerId) {
    throw new Error(`Not ${playerId}'s turn (active: ${state.activePlayerId})`);
  }

  const legal = getLegalActions(state, playerId);
  if (!legal.allowedActions.includes(input.type)) {
    throw new Error(`Illegal action "${input.type}" for player ${playerId}`);
  }

  const next = cloneState(state);
  const player = next.players.find((p) => p.id === playerId)!;
  const street = next.phase;
  const potBefore = Math.max(
    next.config.bigBlind,
    next.pots.reduce((sum, pot) => sum + pot.amount, 0)
  );
  const prevBet = player.currentBet;
  const prevHighestBetBeforeAction = next.currentHighestBet;
  let recordedAmount = 0;

  switch (input.type) {
    case 'fold': {
      player.status = 'folded';
      player.hasActedThisRound = true;
      player.canReopenBetting = false;
      break;
    }
    case 'check': {
      player.hasActedThisRound = true;
      break;
    }
    case 'call': {
      const added = Math.min(player.stack, next.currentHighestBet - player.currentBet);
      player.stack -= added;
      player.currentBet += added;
      player.totalCommitted += added;
      player.hasActedThisRound = true;
      if (player.stack === 0) {
        player.status = 'all_in';
      }
      recordedAmount = added;
      break;
    }
    case 'bet': {
      const target = input.amount;
      if (target === undefined || !Number.isSafeInteger(target)) {
        throw new Error('Bet action requires a safe integer target amount');
      }
      if (target < legal.minBet || target > legal.maxBet) {
        throw new Error(`Bet amount ${target} outside [${legal.minBet}, ${legal.maxBet}]`);
      }
      const added = target - player.currentBet;
      player.stack -= added;
      player.currentBet = target;
      player.totalCommitted += added;
      player.hasActedThisRound = true;
      if (player.stack === 0) {
        player.status = 'all_in';
      }
      applyBetOrRaiseUpdate(next, player.id, target);
      recordedAmount = target;
      break;
    }
    case 'raise': {
      const target = input.amount;
      if (target === undefined || !Number.isSafeInteger(target)) {
        throw new Error('Raise action requires a safe integer target amount');
      }
      if (target < legal.minRaiseTo || target > legal.maxRaiseTo) {
        throw new Error(`Raise amount ${target} outside [${legal.minRaiseTo}, ${legal.maxRaiseTo}]`);
      }
      const added = target - player.currentBet;

      player.stack -= added;
      player.currentBet = target;
      player.totalCommitted += added;
      player.hasActedThisRound = true;
      if (player.stack === 0) {
        player.status = 'all_in';
      }

      applyBetOrRaiseUpdate(next, player.id, target);
      recordedAmount = target;
      break;
    }
    case 'all_in': {
      const prevHighest = next.currentHighestBet;
      const added = player.stack;
      const target = player.currentBet + added;
      if (!player.canReopenBetting && target > prevHighest) {
        throw new Error(`Player ${playerId} cannot reopen betting with an all-in raise`);
      }
      player.stack = 0;
      player.currentBet = target;
      player.totalCommitted += added;
      player.status = 'all_in';
      player.hasActedThisRound = true;

      if (target > prevHighest) {
        applyBetOrRaiseUpdate(next, player.id, target);
      }
      recordedAmount = target;
      break;
    }
  }

  next.lastAction = {
    playerId,
    type: input.type,
    amount: recordedAmount,
    street,
  };
  recordPublicActionObservation(
    next,
    playerId,
    street,
    input.type,
    recordedAmount,
    Math.max(0, player.currentBet - prevBet),
    prevHighestBetBeforeAction,
    player.currentBet,
    player.status === 'all_in',
    potBefore
  );
  next.pots = calculatePots(next.players);

  const contenders = next.players.filter(
    (p) => p.status === 'active' || p.status === 'all_in'
  );
  if (contenders.length === 1) {
    resolveShowdown(next);
    return next;
  }

  const activePlayers = next.players.filter((p) => p.status === 'active');
  const nextActor = findNextPlayerClockwise(
    next.players,
    player.seatIndex,
    next.config.maxPlayers,
    (p) =>
      p.status === 'active' &&
      (!p.hasActedThisRound || p.currentBet < next.currentHighestBet)
  );

  const anotherActorStillNeedsToAct =
    nextActor !== null &&
    (activePlayers.length >= 2 || nextActor.currentBet < next.currentHighestBet);

  if (anotherActorStillNeedsToAct) {
    next.activePlayerId = nextActor.id;
    return next;
  }

  advanceStreetOrShowdown(next);
  return next;
}

/**
 * Voluntarily reveals a fold-win pot winner's hole cards during showdown (Show / Muck).
 */
export function revealWinningCards(state: GameState, playerId: string): GameState {
  if (state.phase !== 'showdown' || !state.showdownResult?.endedByFold) {
    throw new Error('Show cards is only allowed after a fold-win showdown');
  }
  const payout = state.showdownResult.totalPayouts[playerId] ?? 0;
  if (payout <= 0) {
    throw new Error(`Player ${playerId} did not win the pot and cannot reveal winning cards`);
  }
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.holeCards === null) {
    throw new Error(`Player ${playerId} has no hole cards to reveal`);
  }
  if (state.revealedPlayerIds.includes(playerId)) {
    return state;
  }
  const next = cloneState(state);
  next.revealedPlayerIds.push(playerId);
  return next;
}

/**
 * Peeks remaining community cards from the deck after a fold-win when fewer than 5 board cards were dealt.
 */
export function rabbitHunt(state: GameState): GameState {
  if (state.phase !== 'showdown' || !state.showdownResult?.endedByFold) {
    throw new Error('Rabbit hunt is only allowed after a fold-win showdown');
  }
  if (state.communityCards.length >= 5) {
    throw new Error('Cannot rabbit hunt when 5 community cards are already dealt');
  }
  if (state.rabbitCards.length > 0) {
    return state;
  }
  const needed = 5 - state.communityCards.length;
  if (state.deck.length < needed) {
    throw new Error('Not enough cards remaining in deck for rabbit hunt');
  }
  const next = cloneState(state);
  next.rabbitCards = next.deck.slice(0, needed).map((c) => ({ ...c }));
  return next;
}
