import { afterEach, describe, expect, it } from 'vitest';
import {
  CAREER_STATS_STORAGE_KEY,
  MAX_CAREER_HISTORY,
  buildChartSeries,
  createEmptyCareerStats,
  getWinRatePercent,
  loadCareerStats,
  recordCompletedHand,
  resetCareerStatsStorage,
  sanitizeCareerStats,
  saveCareerStats,
} from '../careerStats';

const memoryStore = new Map<string, unknown>();

function installMockChromeStorage() {
  (globalThis as unknown as { chrome?: unknown }).chrome = {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: memoryStore.get(key) }),
        set: async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) {
            memoryStore.set(k, v);
          }
        },
        remove: async (key: string) => {
          memoryStore.delete(key);
        },
      },
    },
  };
}

afterEach(() => {
  memoryStore.clear();
  delete (globalThis as unknown as { chrome?: unknown }).chrome;
});

describe('careerStats module', () => {
  it('records completed hands, updates highlights, and builds SVG chart series', () => {
    let stats = createEmptyCareerStats();
    stats = recordCompletedHand(stats, {
      netDelta: 240,
      won: true,
      potWon: 440,
      bestRankCategory: 'Two Pair',
      timestamp: 1000,
    });
    stats = recordCompletedHand(stats, {
      netDelta: -100,
      won: false,
      potWon: 0,
      bestRankCategory: 'Pair',
      timestamp: 2000,
    });
    stats = recordCompletedHand(stats, {
      netDelta: 500,
      won: true,
      potWon: 900,
      bestRankCategory: 'Full House',
      timestamp: 3000,
    });

    expect(stats.totalHands).toBe(3);
    expect(stats.handsWon).toBe(2);
    expect(stats.netProfit).toBe(640);
    expect(stats.biggestPotWon).toBe(900);
    expect(stats.bestHandRank).toBe('Full House');
    expect(getWinRatePercent(stats)).toBe(66.7);

    const series = buildChartSeries(stats.history);
    expect(series.points).toHaveLength(3);
    expect(series.points.map((p) => p.cumulativeNet)).toEqual([240, 140, 640]);
    expect(series.minValue).toBe(0);
    expect(series.maxValue).toBe(640);
    expect(series.latestNet).toBe(640);
  });

  it('caps history at MAX_CAREER_HISTORY (100) and sanitizes corrupt inputs', () => {
    let stats = createEmptyCareerStats();
    for (let i = 1; i <= MAX_CAREER_HISTORY + 15; i += 1) {
      stats = recordCompletedHand(stats, {
        netDelta: i % 2 === 0 ? 50 : -20,
        won: i % 2 === 0,
        potWon: i % 2 === 0 ? 100 : 0,
        timestamp: i * 100,
      });
    }
    expect(stats.totalHands).toBe(MAX_CAREER_HISTORY + 15);
    expect(stats.history).toHaveLength(MAX_CAREER_HISTORY);
    expect(stats.history[0].handIndex).toBe(16);

    const sanitized = sanitizeCareerStats({ totalHands: -5, history: [null, { netDelta: 'bad' }] });
    expect(sanitized.totalHands).toBe(1);
    expect(sanitized.history[0].netDelta).toBe(0);
  });

  it('persists, loads, and resets career stats via chrome.storage.local', async () => {
    installMockChromeStorage();
    const updated = recordCompletedHand(createEmptyCareerStats(), {
      netDelta: 300,
      won: true,
      potWon: 500,
      bestRankCategory: 'Flush',
    });
    await saveCareerStats(updated);
    expect(memoryStore.has(CAREER_STATS_STORAGE_KEY)).toBe(true);

    const loaded = await loadCareerStats();
    expect(loaded.netProfit).toBe(300);
    expect(loaded.bestHandRank).toBe('Flush');

    const reset = await resetCareerStatsStorage();
    expect(reset.totalHands).toBe(0);
    expect(memoryStore.has(CAREER_STATS_STORAGE_KEY)).toBe(false);
  });
});
