import { createDeck, getRanksForVariant, rankToValue, SUITS } from './deck';
import { estimatePreflopStrength, evaluateBestHand, evaluateCardsFast } from './evaluator';
import { getLegalActions, isSquidAlivePlayer } from './game';
import type {
  AiDifficulty,
  BotStyle,
  Card,
  GameState,
  GameVariant,
  LegalActions,
  PlayerActionInput,
  PlayerState,
  Rng,
  Suit,
} from './types';

export { LEGENDARY_BOT_PROFILES } from './botProfiles';

type SeatPosition = 'early' | 'middle' | 'late' | 'sb' | 'bb';
type GranularPosition = 'utg' | 'mp' | 'co' | 'btn' | 'sb' | 'bb';

type PairTier =
  | 'overpair'
  | 'top-good'
  | 'top-weak'
  | 'second'
  | 'under-or-low'
  | 'board-only'
  | 'none';

interface DrawTextureInfo {
  hasFlushDraw: boolean;
  hasNutFlushDraw: boolean;
  hasOesd: boolean;
  hasGutshot: boolean;
  hasComboDraw: boolean;
  hasOvercards: boolean;
  hasRiverBlocker: boolean;
  isWetBoard: boolean;
  isDryBoard: boolean;
  isMonotone: boolean;
  isFourFlush: boolean;
  isPairedBoard: boolean;
  isFourStraight: boolean;
}

interface PostflopHandAnalysis {
  handName: string;
  pairTier: PairTier;
  isMonster: boolean;
  isNutted: boolean;
  isMediumShowdown: boolean;
  texture: DrawTextureInfo;
}

interface PersonaTuning {
  preflopTightness: number;
  threeBetBluffRate: number;
  cbetFreq: number;
  semiBluffFreq: number;
  riverBluffFreq: number;
  slowplayMonsterRate: number;
  callMarginOffset: number;
  sizingScale: number;
  aggressionFactor: number;
}

interface DifficultyProfile {
  preflopTightnessDelta: number;
  positionWeight: number;
  shortStackBBThreshold: number;
  threeBetScale: number;
  cbetScale: number;
  semiBluffScale: number;
  riverBluffScale: number;
  callMarginDelta: number;
  potControlWeight: number;
  textureAwareness: number;
  mcRollouts: number;
}

export const AI_DIFFICULTIES: readonly AiDifficulty[] = ['casual', 'regular', 'shark'] as const;

export function normalizeAiDifficulty(raw: unknown): AiDifficulty {
  if (raw === 'casual' || raw === 'regular' || raw === 'shark') return raw;
  return 'shark';
}

const DIFFICULTY_PROFILES: Record<AiDifficulty, DifficultyProfile> = {
  casual: {
    preflopTightnessDelta: -0.06,
    positionWeight: 0.45,
    shortStackBBThreshold: 8,
    threeBetScale: 0.4,
    cbetScale: 0.65,
    semiBluffScale: 0.35,
    riverBluffScale: 0.25,
    callMarginDelta: -0.045,
    potControlWeight: 0.3,
    textureAwareness: 0.4,
    mcRollouts: 64,
  },
  regular: {
    preflopTightnessDelta: 0,
    positionWeight: 0.85,
    shortStackBBThreshold: 12,
    threeBetScale: 0.85,
    cbetScale: 0.95,
    semiBluffScale: 0.85,
    riverBluffScale: 0.75,
    callMarginDelta: 0,
    potControlWeight: 0.75,
    textureAwareness: 0.85,
    mcRollouts: 108,
  },
  shark: {
    preflopTightnessDelta: 0.015,
    positionWeight: 1.15,
    shortStackBBThreshold: 15,
    threeBetScale: 1.15,
    cbetScale: 1.05,
    semiBluffScale: 1.1,
    riverBluffScale: 1.1,
    callMarginDelta: 0.012,
    potControlWeight: 1,
    textureAwareness: 1.15,
    mcRollouts: 144,
  },
};

const PERSONA_CONFIG: Record<BotStyle, PersonaTuning> = {
  'tight-aggressive': {
    preflopTightness: 0.035,
    threeBetBluffRate: 0.14,
    cbetFreq: 0.74,
    semiBluffFreq: 0.44,
    riverBluffFreq: 0.11,
    slowplayMonsterRate: 0.08,
    callMarginOffset: 0.02,
    sizingScale: 1.08,
    aggressionFactor: 1.1,
  },
  'loose-aggressive': {
    preflopTightness: -0.055,
    threeBetBluffRate: 0.28,
    cbetFreq: 0.8,
    semiBluffFreq: 0.62,
    riverBluffFreq: 0.22,
    slowplayMonsterRate: 0.12,
    callMarginOffset: -0.015,
    sizingScale: 1.12,
    aggressionFactor: 1.25,
  },
  'calling-station': {
    preflopTightness: -0.045,
    threeBetBluffRate: 0.05,
    cbetFreq: 0.46,
    semiBluffFreq: 0.2,
    riverBluffFreq: 0.05,
    slowplayMonsterRate: 0.34,
    callMarginOffset: -0.05,
    sizingScale: 0.9,
    aggressionFactor: 0.72,
  },
  nit: {
    preflopTightness: 0.075,
    threeBetBluffRate: 0.04,
    cbetFreq: 0.54,
    semiBluffFreq: 0.22,
    riverBluffFreq: 0.04,
    slowplayMonsterRate: 0.1,
    callMarginOffset: 0.045,
    sizingScale: 1.0,
    aggressionFactor: 0.85,
  },
  balanced: {
    preflopTightness: 0,
    threeBetBluffRate: 0.18,
    cbetFreq: 0.68,
    semiBluffFreq: 0.48,
    riverBluffFreq: 0.15,
    slowplayMonsterRate: 0.15,
    callMarginOffset: 0,
    sizingScale: 1,
    aggressionFactor: 1,
  },
  aggressive: {
    preflopTightness: -0.03,
    threeBetBluffRate: 0.24,
    cbetFreq: 0.82,
    semiBluffFreq: 0.58,
    riverBluffFreq: 0.2,
    slowplayMonsterRate: 0.06,
    callMarginOffset: 0.005,
    sizingScale: 1.15,
    aggressionFactor: 1.22,
  },
  // Backward-compatible legacy style mapped to tricky calling archetype
  'loose-passive': {
    preflopTightness: -0.035,
    threeBetBluffRate: 0.07,
    cbetFreq: 0.52,
    semiBluffFreq: 0.25,
    riverBluffFreq: 0.06,
    slowplayMonsterRate: 0.32,
    callMarginOffset: -0.035,
    sizingScale: 0.92,
    aggressionFactor: 0.78,
  },
};

interface SquidAwareness {
  desperateZeroSquid: boolean;
  safeVsDesperate: boolean;
}

function getSquidAwareness(state: GameState, player: PlayerState): SquidAwareness {
  if (!state.config.squidGameEnabled) {
    return { desperateZeroSquid: false, safeVsDesperate: false };
  }
  const alive = state.players.filter(isSquidAlivePlayer);
  const zeroSquidCount = alive.filter((p) => p.squidCount === 0).length;
  if (zeroSquidCount > 2) {
    return { desperateZeroSquid: false, safeVsDesperate: false };
  }
  if (player.squidCount === 0) {
    return { desperateZeroSquid: true, safeVsDesperate: false };
  }
  return { desperateZeroSquid: false, safeVsDesperate: true };
}

function getEffectiveTuning(
  base: PersonaTuning,
  difficulty: DifficultyProfile,
  squid: SquidAwareness
): PersonaTuning {
  const scaled: PersonaTuning = {
    preflopTightness: base.preflopTightness + difficulty.preflopTightnessDelta,
    threeBetBluffRate: Math.max(0.01, Math.min(0.42, base.threeBetBluffRate * difficulty.threeBetScale)),
    cbetFreq: Math.max(0.25, Math.min(0.9, base.cbetFreq * difficulty.cbetScale)),
    semiBluffFreq: Math.max(0.08, Math.min(0.8, base.semiBluffFreq * difficulty.semiBluffScale)),
    riverBluffFreq: Math.max(0.02, Math.min(0.32, base.riverBluffFreq * difficulty.riverBluffScale)),
    slowplayMonsterRate: base.slowplayMonsterRate,
    callMarginOffset: base.callMarginOffset + difficulty.callMarginDelta,
    sizingScale: base.sizingScale,
    aggressionFactor: base.aggressionFactor,
  };

  if (squid.desperateZeroSquid) {
    return {
      ...scaled,
      preflopTightness: scaled.preflopTightness - 0.06,
      threeBetBluffRate: Math.min(0.45, scaled.threeBetBluffRate + 0.12),
      cbetFreq: Math.min(0.92, scaled.cbetFreq + 0.14),
      semiBluffFreq: Math.min(0.85, scaled.semiBluffFreq + 0.14),
      riverBluffFreq: Math.min(0.34, scaled.riverBluffFreq + 0.08),
    };
  }
  if (squid.safeVsDesperate) {
    return {
      ...scaled,
      threeBetBluffRate: scaled.threeBetBluffRate * 0.45,
      cbetFreq: scaled.cbetFreq * 0.85,
      semiBluffFreq: scaled.semiBluffFreq * 0.75,
      riverBluffFreq: scaled.riverBluffFreq * 0.35,
    };
  }
  return scaled;
}

function clampAmount(amount: number, min: number, max: number, step: number): number {
  if (!Number.isFinite(amount)) return min;
  if (min >= max) return min;
  const safeStep = Math.max(1, step);
  const rounded = Math.round(amount / safeStep) * safeStep;
  return Math.max(min, Math.min(max, rounded));
}

function makeBetAction(
  legal: LegalActions,
  desired: number,
  step: number,
  playerStack: number
): PlayerActionInput {
  if (legal.canBet) {
    const amount = clampAmount(desired, legal.minBet, legal.maxBet, step);
    if (amount >= legal.maxBet && legal.canAllIn && playerStack <= amount * 1.15) {
      return { type: 'all_in' };
    }
    return { type: 'bet', amount };
  }
  if (legal.canAllIn) return { type: 'all_in' };
  if (legal.canCheck) return { type: 'check' };
  return { type: legal.allowedActions[0] };
}

function makeRaiseAction(
  legal: LegalActions,
  desired: number,
  step: number,
  playerStack: number,
  currentBet: number
): PlayerActionInput {
  if (legal.canRaise) {
    const amount = clampAmount(desired, legal.minRaiseTo, legal.maxRaiseTo, step);
    const totalCommit = currentBet + playerStack;
    if (
      legal.canAllIn &&
      (amount >= legal.maxRaiseTo || amount - currentBet >= playerStack * 0.72 || totalCommit <= amount)
    ) {
      return { type: 'all_in' };
    }
    return { type: 'raise', amount };
  }
  if (legal.canCall) return { type: 'call' };
  if (legal.canAllIn) return { type: 'all_in' };
  return { type: 'fold' };
}

function ensureLegalAction(action: PlayerActionInput, legal: LegalActions): PlayerActionInput {
  if (legal.allowedActions.includes(action.type)) {
    if (action.type === 'bet' && legal.canBet) {
      const amt = clampAmount(action.amount ?? legal.minBet, legal.minBet, legal.maxBet, 1);
      return { type: 'bet', amount: amt };
    }
    if (action.type === 'raise' && legal.canRaise) {
      const amt = clampAmount(action.amount ?? legal.minRaiseTo, legal.minRaiseTo, legal.maxRaiseTo, 1);
      return { type: 'raise', amount: amt };
    }
    return { type: action.type };
  }
  if (legal.canCheck) return { type: 'check' };
  if (legal.canCall) return { type: 'call' };
  if (legal.canAllIn) return { type: 'all_in' };
  if (legal.canFold) return { type: 'fold' };
  return { type: legal.allowedActions[0] };
}

/**
 * Returns a realistic bot thinking delay in milliseconds within [600, 1400].
 */
export function getBotThinkingDelayMs(style: BotStyle = 'balanced', rng: Rng = Math.random): number {
  const ranges: Record<BotStyle, [number, number]> = {
    'tight-aggressive': [600, 1100],
    'loose-aggressive': [600, 1050],
    aggressive: [600, 1050],
    balanced: [700, 1250],
    nit: [800, 1350],
    'calling-station': [750, 1350],
    'loose-passive': [800, 1400],
  };
  const [minMs, maxMs] = ranges[style] ?? ranges.balanced;
  const raw = minMs + rng() * (maxMs - minMs);
  return Math.max(600, Math.min(1400, Math.round(raw)));
}

function getGranularPosition(state: GameState, player: PlayerState): GranularPosition {
  if (player.isBigBlind) return 'bb';
  if (player.isSmallBlind) {
    const contenders = state.players.filter((p) => p.status === 'active' || p.status === 'all_in');
    return contenders.length === 2 ? 'btn' : 'sb';
  }
  if (player.isDealer) return 'btn';

  const ordered = state.players
    .filter((p) => p.status === 'active' || p.status === 'all_in')
    .sort((a, b) => {
      const da =
        (a.seatIndex - state.dealerSeatIndex - 1 + state.config.maxPlayers * 2) %
        state.config.maxPlayers;
      const db =
        (b.seatIndex - state.dealerSeatIndex - 1 + state.config.maxPlayers * 2) %
        state.config.maxPlayers;
      return da - db;
    });

  const idx = ordered.findIndex((p) => p.id === player.id);
  const n = ordered.length;
  if (idx === -1) return 'mp';
  if (idx === n - 1) return 'btn';
  if (idx === n - 2) return 'co';
  if (idx <= 2 || (n >= 7 && idx === 3)) return 'utg';
  return 'mp';
}

function toSeatPosition(pos: GranularPosition): SeatPosition {
  if (pos === 'utg') return 'early';
  if (pos === 'mp') return 'middle';
  if (pos === 'co' || pos === 'btn') return 'late';
  return pos;
}

function getEffectiveStack(state: GameState, player: PlayerState): number {
  let maxOppStack = 0;
  for (const p of state.players) {
    if (p.id === player.id) continue;
    if (p.status === 'active' || p.status === 'all_in') {
      if (p.stack > maxOppStack) {
        maxOppStack = p.stack;
      }
    }
  }
  if (maxOppStack <= 0) return player.stack;
  return Math.min(player.stack, maxOppStack);
}

function hasStraightInValues(values: ReadonlySet<number>, variant: GameVariant): boolean {
  const minRunStart = variant === 'short_deck' ? 6 : 2;
  for (let start = minRunStart; start <= 10; start++) {
    if (
      values.has(start) &&
      values.has(start + 1) &&
      values.has(start + 2) &&
      values.has(start + 3) &&
      values.has(start + 4)
    ) {
      return true;
    }
  }
  if (variant === 'short_deck') {
    return (
      values.has(14) &&
      values.has(6) &&
      values.has(7) &&
      values.has(8) &&
      values.has(9)
    );
  }
  return (
    values.has(14) &&
    values.has(2) &&
    values.has(3) &&
    values.has(4) &&
    values.has(5)
  );
}

function analyzeDrawsAndTexture(
  holeCards: readonly [Card, Card],
  communityCards: readonly Card[],
  variant: GameVariant
): DrawTextureInfo {
  const allCards = [...holeCards, ...communityCards];
  const suitCounts: Record<Suit, number> = { spades: 0, hearts: 0, diamonds: 0, clubs: 0 };
  for (const c of allCards) {
    suitCounts[c.suit]++;
  }

  let hasFlushDraw = false;
  let hasNutFlushDraw = false;
  if (communityCards.length < 5) {
    for (const suit of SUITS) {
      if (suitCounts[suit] === 4 && holeCards.some((h) => h.suit === suit)) {
        hasFlushDraw = true;
        if (holeCards.some((h) => h.suit === suit && h.rank === 'A')) {
          hasNutFlushDraw = true;
        }
      }
    }
  }

  let hasOesd = false;
  let hasGutshot = false;
  if (communityCards.length < 5) {
    const usedKeys = new Set(allCards.map((c) => `${c.rank}:${c.suit}`));
    const validRanks = getRanksForVariant(variant);
    let completingRanks = 0;

    const currentVals = new Set(allCards.map((c) => rankToValue(c.rank)));
    const hasStraightAlready = hasStraightInValues(currentVals, variant);

    if (!hasStraightAlready) {
      for (const r of validRanks) {
        const hasUnused = SUITS.some((s) => !usedKeys.has(`${r}:${s}`));
        if (!hasUnused) continue;
        const testVals = new Set(currentVals);
        testVals.add(rankToValue(r));
        if (hasStraightInValues(testVals, variant)) {
          completingRanks++;
        }
      }
      if (completingRanks >= 2) {
        hasOesd = true;
      } else if (completingRanks === 1) {
        hasGutshot = true;
      }
    }
  }

  // Board texture
  const boardSuits: Record<Suit, number> = { spades: 0, hearts: 0, diamonds: 0, clubs: 0 };
  const boardRankSet = new Set<number>();
  for (const c of communityCards) {
    boardSuits[c.suit]++;
    boardRankSet.add(rankToValue(c.rank));
  }
  const maxBoardSuit = Math.max(
    boardSuits.spades,
    boardSuits.hearts,
    boardSuits.diamonds,
    boardSuits.clubs
  );
  const isMonotone = maxBoardSuit >= 3;
  const isFourFlush = maxBoardSuit >= 4;
  const isPairedBoard = boardRankSet.size < communityCards.length;
  const boardVals = Array.from(boardRankSet).sort((a, b) => a - b);

  let closeBoardCards = 0;
  for (let i = 1; i < boardVals.length; i++) {
    if (boardVals[i] - boardVals[i - 1] <= 2) {
      closeBoardCards++;
    }
  }

  // Detect 4-to-a-straight on board (any single rank completes a straight using 4 board cards)
  let isFourStraight = false;
  if (communityCards.length >= 4 && !hasStraightInValues(boardRankSet, variant)) {
    const validRanks = getRanksForVariant(variant);
    let boardCompleters = 0;
    for (const r of validRanks) {
      const test = new Set(boardRankSet);
      test.add(rankToValue(r));
      if (hasStraightInValues(test, variant)) {
        boardCompleters++;
      }
    }
    if (boardCompleters >= 2) {
      isFourStraight = true;
    }
  }

  const maxBoardRank = boardVals.length > 0 ? boardVals[boardVals.length - 1] : 0;
  const h1Val = rankToValue(holeCards[0].rank);
  const h2Val = rankToValue(holeCards[1].rank);
  const hasOvercards =
    communityCards.length < 5 && h1Val > maxBoardRank && h2Val > maxBoardRank;

  // River blocker: holding Ace/King of a 3+ flush suit on board, or broadway blocker on straighty board
  let hasRiverBlocker = false;
  if (communityCards.length >= 5) {
    for (const suit of SUITS) {
      if (
        boardSuits[suit] >= 3 &&
        holeCards.some((h) => h.suit === suit && (h.rank === 'A' || h.rank === 'K'))
      ) {
        hasRiverBlocker = true;
        break;
      }
    }
    if (!hasRiverBlocker && isFourStraight && (h1Val >= 12 || h2Val >= 12)) {
      hasRiverBlocker = true;
    }
  }

  const isWetBoard =
    isMonotone ||
    isFourStraight ||
    (maxBoardSuit >= 2 && closeBoardCards >= 1) ||
    closeBoardCards >= 2;
  const isDryBoard = !isWetBoard && (isPairedBoard || closeBoardCards === 0);

  return {
    hasFlushDraw,
    hasNutFlushDraw,
    hasOesd,
    hasGutshot,
    hasComboDraw: hasFlushDraw && (hasOesd || hasGutshot),
    hasOvercards,
    hasRiverBlocker,
    isWetBoard,
    isDryBoard,
    isMonotone,
    isFourFlush,
    isPairedBoard,
    isFourStraight,
  };
}

function analyzePostflopHand(
  holeCards: readonly [Card, Card],
  communityCards: readonly Card[],
  variant: GameVariant
): PostflopHandAnalysis {
  const texture = analyzeDrawsAndTexture(holeCards, communityCards, variant);
  const evaluated = evaluateBestHand(holeCards, communityCards, variant);
  const handName = evaluated.handName;

  const boardVals = communityCards.map((c) => rankToValue(c.rank)).sort((a, b) => b - a);
  const maxBoardVal = boardVals[0] ?? 0;
  const secondBoardVal = boardVals[1] ?? 0;
  const h1 = rankToValue(holeCards[0].rank);
  const h2 = rankToValue(holeCards[1].rank);

  let pairTier: PairTier = 'none';
  if (handName === 'Pair') {
    if (h1 === h2) {
      if (h1 > maxBoardVal) pairTier = 'overpair';
      else if (h1 > secondBoardVal) pairTier = 'second';
      else pairTier = 'under-or-low';
    } else {
      const h1Paired = boardVals.includes(h1);
      const h2Paired = boardVals.includes(h2);
      if (h1Paired || h2Paired) {
        const pairedRank = Math.max(h1Paired ? h1 : 0, h2Paired ? h2 : 0);
        const kicker = h1Paired && !h2Paired ? h2 : h2Paired && !h1Paired ? h1 : Math.min(h1, h2);
        if (pairedRank === maxBoardVal) {
          pairTier = kicker >= 11 ? 'top-good' : 'top-weak';
        } else if (pairedRank === secondBoardVal) {
          pairTier = 'second';
        } else {
          pairTier = 'under-or-low';
        }
      } else {
        pairTier = 'board-only';
      }
    }
  }

  const isNutted =
    handName === 'Royal Flush' ||
    handName === 'Straight Flush' ||
    handName === 'Four of a Kind' ||
    (handName === 'Full House' && variant === 'standard') ||
    (handName === 'Flush' &&
      (variant === 'short_deck' ||
        (!texture.isPairedBoard &&
          holeCards.some((c) => c.rank === 'A' && c.suit === evaluated.bestFiveCards[0]?.suit))));

  const isMonster =
    isNutted ||
    handName === 'Full House' ||
    handName === 'Flush' ||
    handName === 'Straight' ||
    handName === 'Three of a Kind' ||
    (handName === 'Two Pair' && !texture.isFourFlush && !texture.isFourStraight);

  const isMediumShowdown =
    !isMonster &&
    (pairTier === 'top-weak' ||
      pairTier === 'second' ||
      (pairTier === 'top-good' && (texture.isFourFlush || texture.isFourStraight)) ||
      (handName === 'Two Pair' && (texture.isFourFlush || texture.isFourStraight)));

  return {
    handName,
    pairTier,
    isMonster,
    isNutted,
    isMediumShowdown,
    texture,
  };
}

/**
 * Fast Monte Carlo equity estimator using only public board cards and the bot's own hole cards.
 * Never accesses opponents' hole cards or state.deck.
 */
function estimateMonteCarloEquity(
  holeCards: readonly [Card, Card],
  communityCards: readonly Card[],
  numOpponents: number,
  variant: GameVariant,
  rng: Rng,
  rolloutsOverride?: number
): number {
  const fullDeck = createDeck(variant);
  const knownKeys = new Set<string>();
  knownKeys.add(`${holeCards[0].rank}:${holeCards[0].suit}`);
  knownKeys.add(`${holeCards[1].rank}:${holeCards[1].suit}`);
  for (const c of communityCards) {
    knownKeys.add(`${c.rank}:${c.suit}`);
  }

  const remaining = fullDeck.filter((c) => !knownKeys.has(`${c.rank}:${c.suit}`));
  const boardNeed = Math.max(0, 5 - communityCards.length);
  const oppCount = Math.max(
    1,
    Math.min(numOpponents, Math.floor((remaining.length - boardNeed) / 2))
  );
  const sampleCount = boardNeed + oppCount * 2;
  const rollouts = rolloutsOverride ?? (oppCount <= 2 ? 130 : 100);

  const heroHand: Card[] = [holeCards[0], holeCards[1], ...communityCards];
  const oppHand: Card[] = new Array(7);
  for (let i = 0; i < communityCards.length; i++) {
    oppHand[2 + i] = communityCards[i];
  }

  const fixedHeroScore = boardNeed === 0 ? evaluateCardsFast(heroHand, variant) : 0;

  let equitySum = 0;
  const n = remaining.length;

  for (let r = 0; r < rollouts; r++) {
    for (let i = 0; i < sampleCount; i++) {
      const j = i + Math.floor(rng() * (n - i));
      const tmp = remaining[i];
      remaining[i] = remaining[j];
      remaining[j] = tmp;
    }

    for (let b = 0; b < boardNeed; b++) {
      const bc = remaining[b];
      heroHand[2 + communityCards.length + b] = bc;
      oppHand[2 + communityCards.length + b] = bc;
    }

    const heroScore = boardNeed === 0 ? fixedHeroScore : evaluateCardsFast(heroHand, variant);

    let lost = false;
    let ties = 1;
    for (let o = 0; o < oppCount; o++) {
      const base = boardNeed + o * 2;
      oppHand[0] = remaining[base];
      oppHand[1] = remaining[base + 1];
      const oppScore = evaluateCardsFast(oppHand, variant);
      if (oppScore > heroScore) {
        lost = true;
        break;
      }
      if (oppScore === heroScore) {
        ties++;
      }
    }

    if (!lost) {
      equitySum += 1 / ties;
    }
  }

  return equitySum / rollouts;
}

export interface OpponentModelSummary {
  handsObserved: number;
  vpipCount: number;
  pfrCount: number;
  preflopShoveCount: number;
  postflopShoveCount: number;
  overbetCount: number;
  aggressionActions: number;
  passiveActions: number;
  preflopShoveRate: number;
  postflopAggroRate: number;
  maniacScore: number;
  bluffSuspicion: number;
  isTightPlayer: boolean;
}

export interface VillainLineRead {
  checkedOrLimpedEarlier: boolean;
  consistentBarreling: boolean;
  suddenOverbetShove: boolean;
  lineSuspicion: number;
}

function findActiveAggressorId(state: GameState, selfId: string): string | null {
  if (state.lastAggressorId && state.lastAggressorId !== selfId) {
    return state.lastAggressorId;
  }
  const actions = state.handActions ?? [];
  for (let i = actions.length - 1; i >= 0; i--) {
    const a = actions[i];
    if (
      a.playerId !== selfId &&
      (a.type === 'bet' || a.type === 'raise' || a.type === 'all_in')
    ) {
      return a.playerId;
    }
  }
  let highestBet = 0;
  let highestId: string | null = null;
  for (const p of state.players) {
    if (p.id === selfId || p.status === 'folded') continue;
    if (p.currentBet > highestBet) {
      highestBet = p.currentBet;
      highestId = p.id;
    }
  }
  return highestId;
}

/**
 * Pure public-action opponent modeling over a rolling buffer (up to 20 hands).
 * Never inspects hidden opponent hole cards.
 */
export function computeOpponentModel(
  state: GameState,
  villainId: string | null
): OpponentModelSummary {
  const empty: OpponentModelSummary = {
    handsObserved: 0,
    vpipCount: 0,
    pfrCount: 0,
    preflopShoveCount: 0,
    postflopShoveCount: 0,
    overbetCount: 0,
    aggressionActions: 0,
    passiveActions: 0,
    preflopShoveRate: 0,
    postflopAggroRate: 0,
    maniacScore: 0,
    bluffSuspicion: 0,
    isTightPlayer: false,
  };
  if (!villainId) return empty;
  const list = state.playerHistory?.[villainId];
  if (!list || list.length === 0) return empty;

  let vpipCount = 0;
  let pfrCount = 0;
  let preflopShoveCount = 0;
  let postflopShoveCount = 0;
  let overbetCount = 0;
  let aggressionActions = 0;
  let passiveActions = 0;

  for (const obs of list) {
    if (obs.vpip) vpipCount++;
    if (obs.pfr) pfrCount++;
    if (obs.preflopShove) preflopShoveCount++;
    if (obs.postflopShove) postflopShoveCount++;
    if (obs.overbet) overbetCount++;
    aggressionActions += obs.aggressionActions;
    passiveActions += obs.passiveActions;
  }

  const handsObserved = list.length;
  const preflopShoveRate = preflopShoveCount / handsObserved;
  const postflopAggroRate = (postflopShoveCount + overbetCount) / handsObserved;
  const vpipRate = vpipCount / handsObserved;
  const af = aggressionActions / Math.max(1, aggressionActions + passiveActions);

  // Rapidly detect preflop shove spam (>=2 shoves or >20% shove rate) and postflop overbet/shove spam
  let preflopManiac = 0;
  if (preflopShoveCount >= 2) {
    const countFactor = Math.min(1, (preflopShoveCount - 1) / 3);
    const rateFactor = Math.min(1, Math.max(0, (preflopShoveRate - 0.15) / 0.55));
    preflopManiac = Math.min(1, 0.45 * countFactor + 0.55 * rateFactor);
  } else if (preflopShoveCount === 1 && handsObserved <= 3 && vpipRate >= 0.66) {
    preflopManiac = 0.2;
  }

  let postflopManiac = 0;
  if (postflopShoveCount + overbetCount >= 2) {
    const countFactor = Math.min(1, (postflopShoveCount + overbetCount - 1) / 3);
    const rateFactor = Math.min(1, Math.max(0, (postflopAggroRate - 0.15) / 0.5));
    postflopManiac = Math.min(1, 0.45 * countFactor + 0.55 * rateFactor);
  }

  const aggroBoost = handsObserved >= 4 && af >= 0.68 && vpipRate >= 0.55 ? 0.18 : 0;
  const maniacScore = Math.max(0, Math.min(1, Math.max(preflopManiac, postflopManiac) + aggroBoost));

  const isTightPlayer =
    handsObserved >= 5 &&
    preflopShoveCount === 0 &&
    postflopShoveCount === 0 &&
    overbetCount <= 1 &&
    vpipRate <= 0.34;

  const bluffSuspicion = isTightPlayer
    ? 0
    : Math.max(0, Math.min(1, maniacScore * 0.85 + Math.max(0, postflopAggroRate - 0.2) * 0.4));

  return {
    handsObserved,
    vpipCount,
    pfrCount,
    preflopShoveCount,
    postflopShoveCount,
    overbetCount,
    aggressionActions,
    passiveActions,
    preflopShoveRate,
    postflopAggroRate,
    maniacScore,
    bluffSuspicion,
    isTightPlayer,
  };
}

/**
 * In-hand line reading: contrasts polarized/inconsistent overbet shoves after passive streets
 * against coherent multi-street value barreling on wet/draw-completing boards.
 */
export function analyzeVillainLine(
  state: GameState,
  villainId: string | null,
  texture: DrawTextureInfo
): VillainLineRead {
  const neutral: VillainLineRead = {
    checkedOrLimpedEarlier: false,
    consistentBarreling: false,
    suddenOverbetShove: false,
    lineSuspicion: 0,
  };
  if (!villainId || !state.handActions || state.handActions.length === 0) {
    return neutral;
  }

  const villainActions = state.handActions.filter((a) => a.playerId === villainId);
  if (villainActions.length === 0) return neutral;

  const currentStreet = state.phase;
  const earlierActions = villainActions.filter((a) => a.street !== currentStreet);
  const currentStreetActions = villainActions.filter((a) => a.street === currentStreet);

  const hadPassiveEarlier = earlierActions.some(
    (a) => a.type === 'check' || (a.street === 'preflop' && a.type === 'call')
  );
  const hadAggressiveEarlier = earlierActions.some(
    (a) => a.type === 'bet' || a.type === 'raise' || a.type === 'all_in'
  );

  const aggressiveStreets = new Set(
    villainActions
      .filter((a) => a.type === 'bet' || a.type === 'raise' || a.type === 'all_in')
      .map((a) => a.street)
  );
  const consistentBarreling = aggressiveStreets.size >= 2 && hadAggressiveEarlier;

  const suddenOverbetShove = currentStreetActions.some((a) => a.wasOverbet || a.wasShove);
  const checkedOrLimpedEarlier = hadPassiveEarlier && !hadAggressiveEarlier;

  let lineSuspicion = 0;
  if (suddenOverbetShove && checkedOrLimpedEarlier) {
    lineSuspicion += texture.isDryBoard ? 0.14 : texture.isWetBoard ? 0.05 : 0.09;
  } else if (suddenOverbetShove && texture.isDryBoard && !consistentBarreling) {
    lineSuspicion += 0.08;
  }

  if (consistentBarreling && (texture.isWetBoard || texture.isMonotone || texture.isFourStraight)) {
    lineSuspicion -= 0.065;
  } else if (consistentBarreling && !suddenOverbetShove) {
    lineSuspicion -= 0.03;
  }

  return {
    checkedOrLimpedEarlier,
    consistentBarreling,
    suddenOverbetShove,
    lineSuspicion: Math.max(-0.08, Math.min(0.16, lineSuspicion)),
  };
}

function decidePreflopAction(
  state: GameState,
  player: PlayerState,
  legal: LegalActions,
  tuning: PersonaTuning,
  difficulty: DifficultyProfile,
  squid: SquidAwareness,
  rng: Rng
): PlayerActionInput {
  const variant: GameVariant = state.config.variant ?? 'standard';
  const bb = state.config.bigBlind;
  const totalPot = Math.max(bb, state.pots.reduce((sum, pot) => sum + pot.amount, 0));
  const pos = getGranularPosition(state, player);
  const strength = estimatePreflopStrength(player.holeCards!, variant);
  const totalStack = player.stack + player.currentBet;
  const effectiveStack = getEffectiveStack(state, player) + player.currentBet;
  const stackBB = effectiveStack / bb;
  const toCall = legal.canCall ? legal.callAmount : 0;
  const potOdds = toCall > 0 ? toCall / (totalPot + toCall) : 0;

  const basePosBonus: Record<GranularPosition, number> = {
    utg: -0.065,
    mp: -0.015,
    co: 0.045,
    btn: 0.085,
    sb: 0.035,
    bb: 0.025,
  };
  const posBonus = basePosBonus[pos] * difficulty.positionWeight;
  const posAdjusted = Math.max(0, Math.min(1, strength + posBonus - tuning.preflopTightness));

  // Short-stack Push/Fold strategy (up to <15 BB on Shark, <12 BB Regular, <8 BB Casual)
  if (stackBB <= difficulty.shortStackBBThreshold) {
    const facingRaise = state.currentHighestBet > bb;
    if (!facingRaise) {
      const baseShoveByPos: Record<GranularPosition, number> = {
        utg: 0.62,
        mp: 0.56,
        co: 0.49,
        btn: 0.43,
        sb: 0.45,
        bb: 0.55,
      };
      // Tighter at 14 BB, wider at 5 BB
      const depthAdjust = Math.max(-0.06, Math.min(0.05, (stackBB - 10) * 0.01));
      const shoveThreshold =
        baseShoveByPos[pos] + depthAdjust + tuning.preflopTightness * 0.8 - (squid.desperateZeroSquid ? 0.04 : 0);

      if (strength >= shoveThreshold && legal.canAllIn) {
        return { type: 'all_in' };
      }
      if (legal.canCheck) return { type: 'check' };
      if (legal.canCall && (potOdds <= 0.28 || posAdjusted >= 0.44)) {
        return { type: 'call' };
      }
      return { type: 'fold' };
    } else {
      const raiseBB = state.currentHighestBet / bb;
      const callAllInThreshold = Math.min(
        0.82,
        0.56 + Math.max(0, (raiseBB - 2) * 0.022) + tuning.preflopTightness * 0.6
      );
      if (posAdjusted >= callAllInThreshold) {
        if (legal.canAllIn) return { type: 'all_in' };
        if (legal.canCall) return { type: 'call' };
      }
      if (legal.canCall && potOdds <= 0.26 && strength >= 0.47) {
        return { type: 'call' };
      }
      return legal.canCheck ? { type: 'check' } : { type: 'fold' };
    }
  }

  const facingUnopened = state.currentHighestBet <= bb;
  const facingSingleOpen = state.currentHighestBet > bb && state.currentHighestBet <= bb * 4.5;
  const aggressorId = findActiveAggressorId(state, player.id);
  const villainModel = computeOpponentModel(state, aggressorId);
  const facingShove =
    !facingUnopened &&
    (state.lastAction?.type === 'all_in' ||
      state.currentHighestBet >= Math.min(totalStack * 0.55, bb * 10));

  // 1. Facing check option in BB (limped pot)
  if (legal.canCheck) {
    if (posAdjusted >= 0.64 && legal.canRaise) {
      const limpers = Math.max(1, Math.round(totalPot / bb) - 1);
      const target = Math.round((3 + limpers * 0.85) * bb * tuning.sizingScale);
      return makeRaiseAction(legal, target, state.config.smallBlind, player.stack, player.currentBet);
    }
    return { type: 'check' };
  }

  // 2. Unopened or limped pot (facing 1 BB)
  if (facingUnopened) {
    const openByPos: Record<GranularPosition, number> = {
      utg: 0.6,
      mp: 0.52,
      co: 0.46,
      btn: 0.4,
      sb: 0.44,
      bb: 0.54,
    };
    const neutralThreshold = 0.5;
    const weightedPosThreshold =
      neutralThreshold + (openByPos[pos] - neutralThreshold) * difficulty.positionWeight;
    const openThreshold = weightedPosThreshold + tuning.preflopTightness;

    if (strength >= openThreshold && legal.canRaise) {
      const limpers = Math.max(0, Math.round((totalPot - 1.5 * bb) / bb));
      const openMult = (pos === 'sb' ? 3 : pos === 'btn' ? 2.3 : 2.5) + limpers;
      const desired = Math.round(openMult * bb * tuning.sizingScale);
      return makeRaiseAction(legal, desired, state.config.smallBlind, player.stack, player.currentBet);
    }

    const squidCallBonus = squid.desperateZeroSquid ? 0.04 : 0;

    // Complete SB with playable speculative hands when getting great odds
    if (
      pos === 'sb' &&
      legal.canCall &&
      strength >= 0.37 - tuning.callMarginOffset - squidCallBonus &&
      potOdds <= (squid.desperateZeroSquid ? 0.34 : 0.3)
    ) {
      return { type: 'call' };
    }

    // Call a limp in late/middle position with speculative hands
    if (
      legal.canCall &&
      toCall <= bb &&
      totalPot >= bb * 2.5 &&
      posAdjusted >= 0.42 - tuning.callMarginOffset - squidCallBonus
    ) {
      return { type: 'call' };
    }

    return { type: 'fold' };
  }

  // 3. Facing a single open-raise
  if (facingSingleOpen && !facingShove) {
    const value3BetThreshold = 0.77 + tuning.preflopTightness - villainModel.maniacScore * 0.06;
    const polarBluffCandidate =
      (pos === 'btn' || pos === 'co' || pos === 'bb') &&
      strength >= 0.54 &&
      strength < 0.64 &&
      rng() < tuning.threeBetBluffRate;

    if ((strength >= value3BetThreshold || polarBluffCandidate) && legal.canRaise) {
      const inPosition = pos === 'btn' || pos === 'co';
      const multiplier = inPosition ? 3 : 3.5;
      const desired = Math.round(state.currentHighestBet * multiplier * tuning.sizingScale);
      return makeRaiseAction(legal, desired, state.config.smallBlind, player.stack, player.currentBet);
    }

    const callByPos: Record<GranularPosition, number> = {
      utg: 0.6,
      mp: 0.56,
      co: 0.52,
      btn: 0.48,
      sb: 0.52,
      bb: 0.43,
    };
    // GTO MDF blind-defense discount: BB/SB defend wider vs steals so table never folds 100%
    const blindMdfDiscount = pos === 'bb' ? 0.045 : pos === 'sb' ? 0.02 : 0;
    const callThreshold =
      callByPos[pos] +
      tuning.preflopTightness +
      tuning.callMarginOffset * 0.5 -
      blindMdfDiscount -
      villainModel.maniacScore * 0.08;
    const affordable = toCall <= totalStack * 0.28;
    if (strength >= callThreshold && affordable && potOdds <= 0.42) {
      if (legal.canCall) return { type: 'call' };
      if (legal.canAllIn) return { type: 'all_in' };
    }

    return { type: 'fold' };
  }

  // 4. Facing a 3-bet+ or All-in Shove
  // Anti-shove-spam adaptation + GTO MDF floor
  const isFrequentShover =
    villainModel.preflopShoveCount >= 2 || villainModel.maniacScore >= 0.35;
  const blindMdfBoost = pos === 'bb' ? 0.04 : pos === 'sb' ? 0.02 : 0;

  if (facingShove) {
    const tightRespectPenalty = villainModel.isTightPlayer ? 0.05 : 0;
    const maniacWidening = isFrequentShover
      ? Math.min(0.26, 0.14 + villainModel.maniacScore * 0.15)
      : villainModel.maniacScore * 0.08;
    const personaDelta = tuning.preflopTightness * 0.8 + tuning.callMarginOffset * 0.6;
    const shoveCallThreshold = Math.max(
      0.46,
      Math.min(0.84, 0.76 + tightRespectPenalty + personaDelta - maniacWidening - blindMdfBoost)
    );

    if (strength >= shoveCallThreshold) {
      if (legal.canCall) return { type: 'call' };
      if (legal.canAllIn) return { type: 'all_in' };
      if (legal.canRaise) {
        return makeRaiseAction(
          legal,
          legal.maxRaiseTo,
          state.config.smallBlind,
          player.stack,
          player.currentBet
        );
      }
    }
    return { type: 'fold' };
  }

  const facingHugeRaise = state.currentHighestBet >= bb * 12;
  const fourBetThreshold =
    (facingHugeRaise ? 0.9 : 0.86) + tuning.preflopTightness - villainModel.maniacScore * 0.06;
  if (strength >= fourBetThreshold) {
    if (legal.canRaise && (!facingHugeRaise || strength >= 0.92)) {
      const desired = Math.round(state.currentHighestBet * 2.35 * tuning.sizingScale);
      return makeRaiseAction(legal, desired, state.config.smallBlind, player.stack, player.currentBet);
    }
    if (legal.canAllIn && (strength >= 0.88 || stackBB <= 35 || isFrequentShover)) {
      return { type: 'all_in' };
    }
    if (legal.canCall) return { type: 'call' };
  }

  const call3BetThreshold =
    (pos === 'btn' || pos === 'co' || pos === 'bb' ? 0.64 : 0.7) +
    tuning.preflopTightness -
    villainModel.maniacScore * 0.12 -
    blindMdfBoost;
  if (
    strength >= call3BetThreshold &&
    (potOdds <= 0.38 || isFrequentShover) &&
    (toCall <= totalStack * 0.4 || isFrequentShover)
  ) {
    if (legal.canCall) return { type: 'call' };
    if (legal.canAllIn) return { type: 'all_in' };
  }

  return { type: 'fold' };
}

function decidePostflopAction(
  state: GameState,
  player: PlayerState,
  legal: LegalActions,
  tuning: PersonaTuning,
  difficulty: DifficultyProfile,
  squid: SquidAwareness,
  rng: Rng,
  precomputedEquity?: number
): PlayerActionInput {
  const variant: GameVariant = state.config.variant ?? 'standard';
  const bb = state.config.bigBlind;
  const totalPot = Math.max(bb, state.pots.reduce((sum, pot) => sum + pot.amount, 0));
  const toCall = legal.canCall ? legal.callAmount : 0;
  const potOdds = toCall > 0 ? toCall / (totalPot + toCall) : 0;
  const effectiveStack = getEffectiveStack(state, player);
  const spr = effectiveStack / totalPot;

  const opponents = state.players.filter(
    (p) => p.id !== player.id && (p.status === 'active' || p.status === 'all_in')
  ).length;

  const equity =
    precomputedEquity ??
    estimateMonteCarloEquity(
      player.holeCards!,
      state.communityCards,
      opponents,
      variant,
      rng,
      difficulty.mcRollouts
    );

  const analysis = analyzePostflopHand(player.holeCards!, state.communityCards, variant);
  const { texture } = analysis;
  const isRiver = state.phase === 'river';
  const isFlop = state.phase === 'flop';

  const aggressorId = findActiveAggressorId(state, player.id);
  const villainModel = computeOpponentModel(state, aggressorId);
  const villainLine = analyzeVillainLine(state, aggressorId, texture);

  // Implied-odds scaled draw equity buffer on flop/turn
  let drawBonus = 0;
  if (!isRiver) {
    if (texture.hasComboDraw) drawBonus += 0.12;
    else {
      if (texture.hasFlushDraw) drawBonus += texture.hasNutFlushDraw ? 0.085 : 0.065;
      if (texture.hasOesd) drawBonus += 0.065;
      else if (texture.hasGutshot) drawBonus += 0.028;
    }
    if (texture.hasOvercards && isFlop) {
      drawBonus += 0.02;
    }
    // Deep SPR boosts implied odds slightly; very short SPR reduces them
    const impliedScale = spr >= 4 ? 1.12 : spr <= 1.2 ? 0.72 : 1;
    drawBonus *= impliedScale;
  }

  // Texture danger adjustment for non-monster hands on scary boards (monotone/4-flush/4-straight)
  let texturePenalty = 0;
  if (!analysis.isMonster) {
    if (texture.isFourFlush || texture.isFourStraight) {
      texturePenalty += 0.09 * difficulty.textureAwareness;
    } else if (texture.isMonotone && !texture.hasFlushDraw) {
      texturePenalty += 0.05 * difficulty.textureAwareness;
    }
    if (analysis.pairTier === 'board-only' || analysis.pairTier === 'under-or-low') {
      texturePenalty += 0.04 * difficulty.textureAwareness;
    }
  }

  const hasInitiative =
    state.lastAggressorId === player.id ||
    (isFlop && player.totalCommitted > bb) ||
    (state.lastAction?.playerId === player.id &&
      (state.lastAction.type === 'bet' || state.lastAction.type === 'raise'));

  // 1. Facing no bet (can check or bet)
  if (legal.canCheck) {
    // Always value-bet nutted hands on the river (never check back the nuts)
    if (isRiver && analysis.isNutted && legal.canBet) {
      if (spr <= 1.35 && legal.canAllIn) {
        return { type: 'all_in' };
      }
      const desired = Math.max(legal.minBet, totalPot * 0.72 * tuning.sizingScale);
      return makeBetAction(legal, desired, state.config.smallBlind, player.stack);
    }

    // Check-trap against known postflop maniacs/overbettors with strong made hands on dry/medium boards
    if (
      !isRiver &&
      villainModel.bluffSuspicion >= 0.35 &&
      !texture.isWetBoard &&
      (analysis.isMonster || analysis.pairTier === 'overpair' || analysis.pairTier === 'top-good') &&
      rng() < Math.min(0.65, 0.25 + villainModel.bluffSuspicion * 0.45)
    ) {
      return { type: 'check' };
    }

    // Occasional slowplay/trap with monsters on dry flop/turn only
    if (!isRiver && analysis.isMonster && equity >= 0.86 && texture.isDryBoard && rng() < tuning.slowplayMonsterRate) {
      return { type: 'check' };
    }

    // Pot control with medium showdown hands on wet/dangerous boards (higher on Regular/Shark)
    if (
      analysis.isMediumShowdown &&
      (texture.isWetBoard || isRiver) &&
      !analysis.isMonster &&
      rng() < 0.65 * difficulty.potControlWeight
    ) {
      return { type: 'check' };
    }

    // Value bet strong made hands
    const baseValueThreshold = isRiver
      ? opponents <= 1
        ? 0.56
        : 0.64
      : opponents <= 1
        ? 0.58
        : 0.65;
    const valueBetThreshold = baseValueThreshold - (squid.desperateZeroSquid ? 0.04 : 0);
    const effectiveValueEquity = Math.max(0, equity - texturePenalty * 0.6);

    if ((effectiveValueEquity >= valueBetThreshold || analysis.isMonster) && legal.canBet) {
      if (spr <= 1.25 && legal.canAllIn && (equity >= 0.72 || analysis.isMonster)) {
        return { type: 'all_in' };
      }
      const baseFraction = isRiver
        ? analysis.isMonster
          ? 0.68
          : 0.52
        : texture.isWetBoard
          ? 0.68
          : 0.48;
      const desired = Math.max(legal.minBet, totalPot * baseFraction * tuning.sizingScale);
      return makeBetAction(legal, desired, state.config.smallBlind, player.stack);
    }

    // Continuation bet with initiative on favorable textures
    if (!isRiver && hasInitiative && legal.canBet) {
      const cbetChance = texture.isDryBoard ? tuning.cbetFreq : tuning.cbetFreq * 0.68;
      if ((effectiveValueEquity >= 0.44 && !analysis.isMediumShowdown) || rng() < cbetChance) {
        const cbetFraction = texture.isDryBoard ? 0.38 : 0.58;
        const desired = Math.max(legal.minBet, totalPot * cbetFraction);
        return makeBetAction(legal, desired, state.config.smallBlind, player.stack);
      }
    }

    // Semi-bluff strong draws on flop/turn
    if (!isRiver && (texture.hasComboDraw || texture.hasFlushDraw || texture.hasOesd) && legal.canBet) {
      const drawAggBoost = texture.hasComboDraw ? 1.25 : 1;
      if (rng() < Math.min(0.9, tuning.semiBluffFreq * drawAggBoost)) {
        const desired = Math.max(legal.minBet, totalPot * 0.58 * tuning.sizingScale);
        return makeBetAction(legal, desired, state.config.smallBlind, player.stack);
      }
    }

    // Polarized river bluff: prefer blocker / air hands with zero showdown value
    if (isRiver && opponents <= 2 && equity < 0.25 && legal.canBet) {
      const blockerBoost = texture.hasRiverBlocker ? 1.45 : 0.75;
      if (rng() < Math.min(0.38, tuning.riverBluffFreq * blockerBoost)) {
        const desired = Math.max(legal.minBet, totalPot * 0.68 * tuning.sizingScale);
        return makeBetAction(legal, desired, state.config.smallBlind, player.stack);
      }
    }

    return { type: 'check' };
  }

  // 2. Facing a bet (cannot check)
  // Never fold nutted hands facing any bet
  if (analysis.isNutted) {
    if (legal.canRaise) {
      if (spr <= 1.5 && legal.canAllIn) {
        return { type: 'all_in' };
      }
      const desired =
        state.currentHighestBet +
        Math.max(state.minRaiseIncrement, (totalPot + toCall) * 0.65 * tuning.sizingScale);
      return makeRaiseAction(legal, desired, state.config.smallBlind, player.stack, player.currentBet);
    }
    if (legal.canAllIn && spr <= 1.5) return { type: 'all_in' };
    if (legal.canCall) return { type: 'call' };
  }

  const betToPotRatio = toCall / totalPot;
  const facingReRaise = player.currentBet > 0 && state.currentHighestBet > player.currentBet;
  const isGoodBluffCatcher =
    analysis.isMonster ||
    analysis.pairTier === 'overpair' ||
    analysis.pairTier === 'top-good' ||
    (analysis.pairTier === 'top-weak' && !texture.isFourFlush && !texture.isFourStraight);

  const baseRangeDiscount =
    analysis.isMonster || equity >= 0.76
      ? 0
      : facingReRaise
        ? 0.11
        : betToPotRatio >= 0.95
          ? 0.095
          : betToPotRatio >= 0.55
            ? 0.05
            : 0.02;
  const suspicionReduction =
    villainModel.bluffSuspicion * 0.09 + Math.max(0, villainLine.lineSuspicion) * 0.6;
  const respectIncrease =
    (villainModel.isTightPlayer ? 0.04 : 0) + Math.max(0, -villainLine.lineSuspicion);
  const rangeDiscount = Math.max(0, baseRangeDiscount - suspicionReduction + respectIncrease);

  const adjustedEquity = Math.max(0, equity - rangeDiscount - texturePenalty);
  // Huge overbets cut draw implied odds sharply so AI does not chase weak draws into overbets
  const scaledDrawBonus =
    betToPotRatio >= 1.2
      ? drawBonus * 0.25
      : betToPotRatio >= 0.85
        ? drawBonus * 0.65
        : drawBonus;
  const squidCallDiscount = squid.desperateZeroSquid ? 0.05 : 0;

  // Bluff-catch discount when facing a maniac or inconsistent dry-board overbet/shove
  const bluffCatchDiscount = isGoodBluffCatcher
    ? villainModel.bluffSuspicion * 0.14 + villainLine.lineSuspicion
    : Math.max(0, villainLine.lineSuspicion * 0.35);

  // GTO MDF floor: prevent over-folding strong top-tier made hands / combo draws to affordable bets
  const mdf = totalPot / (totalPot + toCall);
  const mdfDiscount =
    isGoodBluffCatcher && mdf >= 0.45 && !villainModel.isTightPlayer ? 0.035 : 0;

  const requiredEquity = Math.max(
    0.12,
    potOdds +
      0.025 +
      tuning.callMarginOffset -
      squidCallDiscount -
      bluffCatchDiscount -
      mdfDiscount
  );

  // Fold when equity + draw potential fails pot-odds threshold
  if (adjustedEquity + scaledDrawBonus < requiredEquity) {
    if (legal.canFold) return { type: 'fold' };
  }

  // Value raise strong hands (avoid min-click raise loops when already facing a re-raise)
  const valueRaiseThreshold = isRiver ? 0.8 : 0.76;
  const canValueRaise =
    legal.canRaise &&
    (!facingReRaise || analysis.isMonster || equity >= 0.86) &&
    (equity >= valueRaiseThreshold || (analysis.isMonster && equity >= 0.72));

  if (canValueRaise) {
    const slowplay =
      !isRiver &&
      equity >= 0.86 &&
      texture.isDryBoard &&
      !facingReRaise &&
      rng() < tuning.slowplayMonsterRate;
    if (!slowplay) {
      if (spr <= 1.4 && legal.canAllIn) {
        return { type: 'all_in' };
      }
      const desired =
        state.currentHighestBet +
        Math.max(state.minRaiseIncrement, (totalPot + toCall) * 0.6 * tuning.sizingScale);
      return makeRaiseAction(legal, desired, state.config.smallBlind, player.stack, player.currentBet);
    }
  }

  // Semi-bluff raise with combo/strong draws on flop/turn (never against a re-raise loop)
  if (
    !isRiver &&
    !facingReRaise &&
    (texture.hasComboDraw || texture.hasFlushDraw || texture.hasOesd) &&
    equity >= 0.34 &&
    spr >= 1.6 &&
    legal.canRaise &&
    rng() < tuning.semiBluffFreq * (texture.hasComboDraw ? 0.58 : 0.38)
  ) {
    const desired =
      state.currentHighestBet + Math.max(state.minRaiseIncrement, (totalPot + toCall) * 0.58);
    return makeRaiseAction(legal, desired, state.config.smallBlind, player.stack, player.currentBet);
  }

  if (legal.canCall) {
    return { type: 'call' };
  }
  if (legal.canAllIn && adjustedEquity + scaledDrawBonus >= requiredEquity) {
    return { type: 'all_in' };
  }
  return legal.canFold ? { type: 'fold' } : { type: legal.allowedActions[0] };
}

/**
 * Multi-tier zero-token AI decision engine ('casual' | 'regular' | 'shark') for Standard & Short Deck (6+) Hold'em.
 * Uses positional awareness, variant-aware hand strength, made-hand & board texture analysis, fast Monte Carlo equity,
 * effective-stack SPR, pot/implied odds, and distinct seat personas. Never peeks at hidden cards or state.deck.
 */
export function decideBotAction(
  state: GameState,
  botPlayerId: string,
  rng: Rng = Math.random
): PlayerActionInput {
  const legal = getLegalActions(state, botPlayerId);
  if (legal.allowedActions.length === 0) {
    throw new Error(`No legal actions available for bot ${botPlayerId}`);
  }

  const player = state.players.find((p) => p.id === botPlayerId);
  if (!player || !player.holeCards) {
    if (legal.canCheck) return { type: 'check' };
    if (legal.canFold) return { type: 'fold' };
    return { type: legal.allowedActions[0] };
  }

  const style: BotStyle = player.botStyle ?? 'balanced';
  const baseTuning = PERSONA_CONFIG[style] ?? PERSONA_CONFIG.balanced;
  const difficulty = DIFFICULTY_PROFILES[normalizeAiDifficulty(state.config.aiDifficulty)];
  const squid = getSquidAwareness(state, player);
  const tuning = getEffectiveTuning(baseTuning, difficulty, squid);

  const rawAction =
    state.communityCards.length < 3
      ? decidePreflopAction(state, player, legal, tuning, difficulty, squid, rng)
      : decidePostflopAction(state, player, legal, tuning, difficulty, squid, rng);

  return ensureLegalAction(rawAction, legal);
}

/**
 * Backwards-compatible alias for decideBotAction.
 */
export function chooseBotAction(
  state: GameState,
  botPlayerId: string,
  rng: Rng = Math.random
): PlayerActionInput {
  return decideBotAction(state, botPlayerId, rng);
}

export interface CoachAdvice {
  recommendedAction: PlayerActionInput;
  actionLabel: string;
  equityPercent: number;
  handLabel: string;
  reason: string;
}

function sanitizeCoachAction(action: PlayerActionInput, legal: LegalActions): PlayerActionInput {
  if (action.type === 'bet' && legal.canBet) {
    const raw = Math.round(action.amount ?? legal.minBet);
    return { type: 'bet', amount: Math.max(legal.minBet, Math.min(legal.maxBet, raw)) };
  }
  if (action.type === 'raise' && legal.canRaise) {
    const raw = Math.round(action.amount ?? legal.minRaiseTo);
    return { type: 'raise', amount: Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, raw)) };
  }
  return { type: action.type };
}

function formatCoachActionLabel(action: PlayerActionInput, legal: LegalActions): string {
  switch (action.type) {
    case 'fold':
      return '弃牌';
    case 'check':
      return '过牌';
    case 'call':
      return legal.callAmount > 0 ? `跟注 ${legal.callAmount}` : '跟注';
    case 'bet':
      return `下注 ${action.amount ?? legal.minBet}`;
    case 'raise':
      return `加注至 ${action.amount ?? legal.minRaiseTo}`;
    case 'all_in':
      return 'All-in';
  }
}

function classifyPreflopHandLabel(
  holeCards: readonly [Card, Card],
  strength: number
): string {
  const [c1, c2] = holeCards;
  const v1 = rankToValue(c1.rank);
  const v2 = rankToValue(c2.rank);
  const high = Math.max(v1, v2);
  const low = Math.min(v1, v2);
  const suited = c1.suit === c2.suit;
  const gap = high - low;

  if (v1 === v2) {
    if (high >= 12) return '顶级口袋对';
    if (high >= 9) return '优质口袋对';
    return '中/小口袋对';
  }
  if (strength >= 0.78) return '顶级起手牌';
  if (strength >= 0.62) return '强力起手牌';
  if (suited && gap <= 2) return '同花连牌';
  if (high === 14 && suited) return '同花 A 高牌';
  if (high === 14) return 'A 高张组合';
  if (strength >= 0.45) return '可玩起手牌';
  return '边缘弱起手牌';
}

function classifyPostflopHandLabel(
  holeCards: readonly [Card, Card],
  communityCards: readonly Card[],
  variant: GameVariant,
  texture: DrawTextureInfo
): string {
  const evaluated = evaluateBestHand(holeCards, communityCards, variant);
  const isRiver = communityCards.length >= 5;
  const drawSuffix =
    !isRiver && texture.hasFlushDraw
      ? '+同花听牌'
      : !isRiver && texture.hasOesd
        ? '+顺子听牌'
        : '';

  switch (evaluated.handName) {
    case 'Royal Flush':
      return '皇家同花顺';
    case 'Straight Flush':
      return '同花顺';
    case 'Four of a Kind':
      return '四条';
    case 'Full House':
      return '葫芦';
    case 'Flush': {
      const flushSuit = evaluated.bestFiveCards[0]?.suit;
      const hasNutAce = Boolean(
        flushSuit && holeCards.some((c) => c.rank === 'A' && c.suit === flushSuit)
      );
      return hasNutAce ? '坚果同花' : '同花';
    }
    case 'Straight':
      return '顺子';
    case 'Three of a Kind':
      return '三条';
    case 'Two Pair':
      return `两对${drawSuffix}`;
    case 'Pair': {
      const boardVals = communityCards.map((c) => rankToValue(c.rank));
      const maxBoardVal = Math.max(...boardVals);
      const h1 = rankToValue(holeCards[0].rank);
      const h2 = rankToValue(holeCards[1].rank);

      let pairLabel = '公对弱牌';
      if (h1 === h2) {
        pairLabel = h1 > maxBoardVal ? '超对' : '口袋对';
      } else {
        const h1Paired = boardVals.includes(h1);
        const h2Paired = boardVals.includes(h2);
        if (h1Paired || h2Paired) {
          const pairedHigh = Math.max(h1Paired ? h1 : 0, h2Paired ? h2 : 0);
          if (pairedHigh === maxBoardVal) {
            const kicker =
              h1Paired && !h2Paired ? h2 : h2Paired && !h1Paired ? h1 : Math.min(h1, h2);
            pairLabel = kicker >= 12 ? '顶对强踢脚' : '顶对';
          } else {
            pairLabel = '中/底对';
          }
        }
      }
      return `${pairLabel}${drawSuffix}`;
    }
    default: {
      if (!isRiver) {
        if (texture.hasFlushDraw && texture.hasOesd) return '双抽强听牌';
        if (texture.hasFlushDraw) return '同花听牌';
        if (texture.hasOesd) return '两头顺听牌';
        if (texture.hasGutshot) return '卡顺听牌';
      }
      return '高牌';
    }
  }
}

function buildPreflopCoachReason(
  action: PlayerActionInput,
  handLabel: string,
  equityPercent: number,
  toCall: number,
  position: SeatPosition
): string {
  const posZh: Record<SeatPosition, string> = {
    early: '前位',
    middle: '中位',
    late: '后位',
    sb: '小盲位',
    bb: '大盲位',
  };
  const posName = posZh[position];

  switch (action.type) {
    case 'raise':
      return `持有${handLabel}，在${posName}胜率领先（约 ${equityPercent}%），主动加注可夺取底池主动权。`;
    case 'bet':
      return `持有${handLabel}，在${posName}主动下注（胜率约 ${equityPercent}%）可筛选弱牌并建立优势。`;
    case 'all_in':
      return `持有${handLabel}且胜率约 ${equityPercent}%，结合当前筹码深度全下施压收益最高。`;
    case 'call':
      return `起手牌为${handLabel}（胜率约 ${equityPercent}%），只需跟注 ${toCall} 即可看翻牌，赔率合适。`;
    case 'check':
      return `${posName}可免费过牌看翻牌，保留${handLabel}的隐蔽性再观察牌面变化。`;
    case 'fold':
      return `${handLabel}在${posName}胜率偏低（约 ${equityPercent}%），面对入池代价建议果断弃牌止损。`;
  }
}

function buildPostflopCoachReason(
  action: PlayerActionInput,
  handLabel: string,
  equityPercent: number,
  toCall: number,
  texture: DrawTextureInfo,
  isRiver: boolean
): string {
  const hasStrongDraw = !isRiver && (texture.hasFlushDraw || texture.hasOesd);

  switch (action.type) {
    case 'all_in':
      return `当前持有${handLabel}（胜率约 ${equityPercent}%），直接全下可最大化锁定当前价值。`;
    case 'raise':
      if (hasStrongDraw && equityPercent < 55) {
        return `手握${handLabel}拥有充足补牌（胜率约 ${equityPercent}%），半诈唬加注能给对手极大压力。`;
      }
      return `当前${handLabel}牌力强劲（胜率约 ${equityPercent}%），加注能从落后牌力榨取更多价值。`;
    case 'bet':
      if (hasStrongDraw && equityPercent < 52) {
        return `手持${handLabel}具备良好听牌补牌，主动下注半诈唬可同时争取弃牌率与成牌收益。`;
      }
      if (equityPercent < 35) {
        return `牌面相对干燥且你有进攻主动权，适度下注偷池比直接放弃更具期望。`;
      }
      return `当前成牌为${handLabel}（胜率约 ${equityPercent}%），主动下注既能打价值也能保护领先优势。`;
    case 'call':
      return `持有${handLabel}胜率约 ${equityPercent}%${hasStrongDraw ? '且带强力听牌' : ''}，跟注 ${toCall} 符合底池赔率。`;
    case 'check':
      if (equityPercent >= 78 && !isRiver) {
        return `当前${handLabel}优势明显（胜率约 ${equityPercent}%），过牌控池可诱导对手后续主动下注。`;
      }
      return `无人下注时选择免费过牌（胜率约 ${equityPercent}%），稳健控制底池规模并观察后续牌面。`;
    case 'fold':
      return `${handLabel}面对重注胜率仅约 ${equityPercent}%，底池赔率不足，及时弃牌止损更划算。`;
  }
}

/**
 * Pure-TS AI Coach advisor for a human learner.
 * Reuses Shark AI logic and Monte Carlo equity estimation without ever reading
 * opponents' hole cards or state.deck.
 */
export function getCoachAdvice(
  state: GameState,
  playerId: string,
  rng: Rng = Math.random
): CoachAdvice {
  const legal = getLegalActions(state, playerId);
  if (legal.allowedActions.length === 0) {
    throw new Error(`No legal actions available for player ${playerId}`);
  }

  const player = state.players.find((p) => p.id === playerId);
  if (!player || !player.holeCards) {
    const fallbackRaw: PlayerActionInput = legal.canCheck
      ? { type: 'check' }
      : legal.canFold
        ? { type: 'fold' }
        : { type: legal.allowedActions[0] };
    const recommendedAction = sanitizeCoachAction(ensureLegalAction(fallbackRaw, legal), legal);
    return {
      recommendedAction,
      actionLabel: formatCoachActionLabel(recommendedAction, legal),
      equityPercent: 0,
      handLabel: '暂无手牌',
      reason: '当前无法读取手牌信息，建议优先稳健观望。',
    };
  }

  const variant: GameVariant = state.config.variant ?? 'standard';
  const opponents = state.players.filter(
    (p) => p.id !== player.id && (p.status === 'active' || p.status === 'all_in')
  ).length;
  const toCall = legal.canCall ? legal.callAmount : 0;
  const squid = getSquidAwareness(state, player);
  const difficulty = DIFFICULTY_PROFILES.shark;
  const tuning = getEffectiveTuning(PERSONA_CONFIG.balanced, difficulty, squid);

  if (state.communityCards.length < 3) {
    const position = toSeatPosition(getGranularPosition(state, player));
    const strength = estimatePreflopStrength(player.holeCards, variant);
    const equity = estimateMonteCarloEquity(
      player.holeCards,
      [],
      opponents,
      variant,
      rng,
      100
    );
    const equityPercent = Math.max(0, Math.min(100, Math.round(equity * 100)));
    const rawAction = decidePreflopAction(state, player, legal, tuning, difficulty, squid, rng);
    const recommendedAction = sanitizeCoachAction(ensureLegalAction(rawAction, legal), legal);
    const handLabel = classifyPreflopHandLabel(player.holeCards, strength);
    const reason = buildPreflopCoachReason(
      recommendedAction,
      handLabel,
      equityPercent,
      toCall,
      position
    );

    return {
      recommendedAction,
      actionLabel: formatCoachActionLabel(recommendedAction, legal),
      equityPercent,
      handLabel,
      reason,
    };
  }

  const equity = estimateMonteCarloEquity(
    player.holeCards,
    state.communityCards,
    opponents,
    variant,
    rng,
    140
  );
  const equityPercent = Math.max(0, Math.min(100, Math.round(equity * 100)));
  const texture = analyzeDrawsAndTexture(player.holeCards, state.communityCards, variant);
  const rawAction = decidePostflopAction(state, player, legal, tuning, difficulty, squid, rng, equity);
  const recommendedAction = sanitizeCoachAction(ensureLegalAction(rawAction, legal), legal);
  const handLabel = classifyPostflopHandLabel(
    player.holeCards,
    state.communityCards,
    variant,
    texture
  );
  const reason = buildPostflopCoachReason(
    recommendedAction,
    handLabel,
    equityPercent,
    toCall,
    texture,
    state.phase === 'river'
  );

  return {
    recommendedAction,
    actionLabel: formatCoachActionLabel(recommendedAction, legal),
    equityPercent,
    handLabel,
    reason,
  };
}

/**
 * Picks an AI contender's Run It Twice vote (~60% chance to run twice, ~40% once).
 */
export function chooseBotRunItTwiceVote(rng: Rng = Math.random): 1 | 2 {
  return rng() < 0.6 ? 2 : 1;
}
