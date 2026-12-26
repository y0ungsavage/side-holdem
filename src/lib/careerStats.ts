import { deleteStored, readStored, writeStored } from './storage';

export const CAREER_STATS_STORAGE_KEY = 'side_holdem_career_stats_v1';
export const MAX_CAREER_HISTORY = 100;

export interface HandProfitRecord {
  id: string;
  handIndex: number;
  netDelta: number;
  cumulativeNet: number;
  won: boolean;
  potWon: number;
  bestRankCategory?: string;
  timestamp: number;
}

export interface CareerStats {
  version: 1;
  totalHands: number;
  handsWon: number;
  netProfit: number;
  biggestPotWon: number;
  bestHandRank: string | null;
  history: HandProfitRecord[];
}

export interface RecordHandInput {
  netDelta: number;
  won: boolean;
  potWon: number;
  bestRankCategory?: string | null;
  timestamp?: number;
}

export interface ChartPoint {
  index: number;
  handIndex: number;
  netDelta: number;
  cumulativeNet: number;
}

export interface ChartSeries {
  points: ChartPoint[];
  minValue: number;
  maxValue: number;
  latestNet: number;
}

const HAND_RANK_STRENGTH: Record<string, number> = {
  'High Card': 1,
  Pair: 2,
  'One Pair': 2,
  'Two Pair': 3,
  'Three of a Kind': 4,
  Straight: 5,
  Flush: 6,
  'Full House': 7,
  'Four of a Kind': 8,
  'Straight Flush': 9,
  'Royal Flush': 10,
};

export function normalizeRankCategory(rank?: string | null): string | null {
  if (!rank) return null;
  const trimmed = rank.trim();
  if (!trimmed) return null;
  if (trimmed === 'Pair') return 'One Pair';
  return HAND_RANK_STRENGTH[trimmed] ? trimmed : null;
}

export function pickBetterHandRank(current: string | null, candidate?: string | null): string | null {
  const normCurrent = normalizeRankCategory(current);
  const normCandidate = normalizeRankCategory(candidate);
  if (!normCandidate) return normCurrent;
  if (!normCurrent) return normCandidate;
  return (HAND_RANK_STRENGTH[normCandidate] ?? 0) > (HAND_RANK_STRENGTH[normCurrent] ?? 0)
    ? normCandidate
    : normCurrent;
}

export function createEmptyCareerStats(): CareerStats {
  return {
    version: 1,
    totalHands: 0,
    handsWon: 0,
    netProfit: 0,
    biggestPotWon: 0,
    bestHandRank: null,
    history: [],
  };
}

export function sanitizeCareerStats(raw: unknown): CareerStats {
  if (!raw || typeof raw !== 'object') {
    return createEmptyCareerStats();
  }
  const obj = raw as Partial<CareerStats>;
  const rawHistory = Array.isArray(obj.history) ? obj.history : [];
  const history: HandProfitRecord[] = [];

  for (const item of rawHistory.slice(-MAX_CAREER_HISTORY)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<HandProfitRecord>;
    const netDelta =
      typeof rec.netDelta === 'number' && Number.isFinite(rec.netDelta) ? rec.netDelta : 0;
    const cumulativeNet =
      typeof rec.cumulativeNet === 'number' && Number.isFinite(rec.cumulativeNet)
        ? rec.cumulativeNet
        : 0;
    const potWon =
      typeof rec.potWon === 'number' && Number.isFinite(rec.potWon) && rec.potWon > 0
        ? rec.potWon
        : 0;
    const timestamp =
      typeof rec.timestamp === 'number' && Number.isFinite(rec.timestamp) ? rec.timestamp : 0;
    const handIndex =
      typeof rec.handIndex === 'number' && Number.isFinite(rec.handIndex) && rec.handIndex > 0
        ? Math.floor(rec.handIndex)
        : history.length + 1;

    history.push({
      id: typeof rec.id === 'string' && rec.id ? rec.id : `h-${handIndex}-${timestamp}`,
      handIndex,
      netDelta,
      cumulativeNet,
      won: Boolean(rec.won),
      potWon,
      bestRankCategory: normalizeRankCategory(rec.bestRankCategory) ?? undefined,
      timestamp,
    });
  }

  const totalHands =
    typeof obj.totalHands === 'number' && Number.isFinite(obj.totalHands) && obj.totalHands >= 0
      ? Math.floor(obj.totalHands)
      : history.length;

  const handsWon =
    typeof obj.handsWon === 'number' && Number.isFinite(obj.handsWon) && obj.handsWon >= 0
      ? Math.min(totalHands, Math.floor(obj.handsWon))
      : history.filter((h) => h.won).length;

  const netProfit =
    typeof obj.netProfit === 'number' && Number.isFinite(obj.netProfit) ? obj.netProfit : 0;

  const biggestPotWon =
    typeof obj.biggestPotWon === 'number' &&
    Number.isFinite(obj.biggestPotWon) &&
    obj.biggestPotWon >= 0
      ? obj.biggestPotWon
      : 0;

  return {
    version: 1,
    totalHands,
    handsWon,
    netProfit,
    biggestPotWon,
    bestHandRank: normalizeRankCategory(obj.bestHandRank),
    history,
  };
}

export function recordCompletedHand(stats: CareerStats, input: RecordHandInput): CareerStats {
  const netDelta = Number.isFinite(input.netDelta) ? Math.round(input.netDelta) : 0;
  const potWon = Number.isFinite(input.potWon) && input.potWon > 0 ? Math.round(input.potWon) : 0;
  const totalHands = stats.totalHands + 1;
  const handsWon = stats.handsWon + (input.won ? 1 : 0);
  const netProfit = stats.netProfit + netDelta;
  const biggestPotWon = Math.max(stats.biggestPotWon, potWon);
  const normalizedRank = normalizeRankCategory(input.bestRankCategory);
  const bestHandRank = pickBetterHandRank(stats.bestHandRank, normalizedRank);
  const timestamp = input.timestamp ?? Date.now();

  const record: HandProfitRecord = {
    id: `hand-${totalHands}-${timestamp}`,
    handIndex: totalHands,
    netDelta,
    cumulativeNet: netProfit,
    won: Boolean(input.won),
    potWon,
    ...(normalizedRank ? { bestRankCategory: normalizedRank } : {}),
    timestamp,
  };

  const history = [...stats.history, record].slice(-MAX_CAREER_HISTORY);

  return {
    version: 1,
    totalHands,
    handsWon,
    netProfit,
    biggestPotWon,
    bestHandRank,
    history,
  };
}

export function buildChartSeries(history: readonly HandProfitRecord[]): ChartSeries {
  if (history.length === 0) {
    return {
      points: [],
      minValue: 0,
      maxValue: 0,
      latestNet: 0,
    };
  }

  const points: ChartPoint[] = history.map((item, idx) => ({
    index: idx,
    handIndex: item.handIndex,
    netDelta: item.netDelta,
    cumulativeNet: item.cumulativeNet,
  }));

  let minValue = 0;
  let maxValue = 0;
  for (const pt of points) {
    if (pt.cumulativeNet < minValue) minValue = pt.cumulativeNet;
    if (pt.cumulativeNet > maxValue) maxValue = pt.cumulativeNet;
  }

  return {
    points,
    minValue,
    maxValue,
    latestNet: points[points.length - 1].cumulativeNet,
  };
}

export function getWinRatePercent(stats: Pick<CareerStats, 'totalHands' | 'handsWon'>): number {
  if (stats.totalHands <= 0) return 0;
  return Math.round((stats.handsWon / stats.totalHands) * 1000) / 10;
}

export async function loadCareerStats(): Promise<CareerStats> {
  const raw = await readStored<unknown>(CAREER_STATS_STORAGE_KEY);
  return sanitizeCareerStats(raw);
}

export async function saveCareerStats(stats: CareerStats): Promise<void> {
  await writeStored(CAREER_STATS_STORAGE_KEY, stats);
}

export async function resetCareerStatsStorage(): Promise<CareerStats> {
  await deleteStored(CAREER_STATS_STORAGE_KEY);
  return createEmptyCareerStats();
}
