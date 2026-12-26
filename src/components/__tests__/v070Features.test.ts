import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyAction, createTable, startHand } from '../../engine/game';
import { DEFAULT_LOCALE, setLocale } from '../../i18n';
import { createEmptyCareerStats, recordCompletedHand } from '../../lib/careerStats';
import { isProtocolMessage, sanitizeStateForPlayer } from '../../network/protocol';
import * as tableStore from '../../store/useTableStore';
import {
  ACTIVE_TABLE_STORAGE_KEY,
  BOT_ACTION_DELAY_MS,
  BOT_FOLD_DELAY_MS,
  getTieredBotActionDelayMs,
  reconcileCheckedPlayerIds,
  useTableStore,
} from '../../store/useTableStore';
import { PlayerList } from '../PlayerList';
import { StatsRecordsSheet } from '../StatsRecordsSheet';
import { TableHeader } from '../TableHeader';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  useLayoutEffect: () => {},
}));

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

beforeEach(() => {
  memoryStore.clear();
  installMockChromeStorage();
  setLocale(DEFAULT_LOCALE, { persist: false });
  useTableStore.getState().leaveTable();
});

afterEach(() => {
  vi.restoreAllMocks();
  useTableStore.getState().leaveTable();
  memoryStore.clear();
  delete (globalThis as unknown as { chrome?: unknown }).chrome;
  setLocale(DEFAULT_LOCALE, { persist: false });
});

describe('v0.7.0 Feature 1: In-game Pop-out / Dock-back & Solo Persistence', () => {
  it('renders enabled Pop-out button in Solo and visibly disabled button with P2P tooltip in Host/Guest', () => {
    const table = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20 },
      players: [{ id: 'hero', name: 'Hero', seatIndex: 0, isBot: false }],
      fillBots: true,
    });
    const sanitized = sanitizeStateForPlayer(startHand(table), 'hero');

    const baseMock = {
      roomCode: 'ABCD',
      peerCount: 2,
      gameState: sanitized,
      dealSeq: 1,
      localPlayerId: 'hero',
      settings: { soundEnabled: true },
      updateSettings: vi.fn(),
      addNotice: vi.fn(),
      flushSoloSession: vi.fn(),
      suspendSession: vi.fn(),
      resumeSoloSession: vi.fn(),
      leaveTable: vi.fn(),
    };

    // Solo mode: pop-out button enabled, Hand Rankings label visible
    const soloStore = { ...baseMock, mode: 'solo' } as unknown as tableStore.TableStoreState;
    vi.spyOn(tableStore, 'useTableStore').mockImplementation(((
      selector?: (s: tableStore.TableStoreState) => unknown
    ) => (selector ? selector(soloStore) : soloStore)) as typeof tableStore.useTableStore);

    const soloHtml = renderToStaticMarkup(React.createElement(TableHeader));
    expect(soloHtml).toContain('data-testid="header-stats-button"');
    expect(soloHtml).toContain('data-testid="header-popup-button"');
    expect(soloHtml).toContain('data-testid="header-sound-button"');
    expect(soloHtml).toContain('data-testid="header-exit-button"');
    expect(soloHtml).not.toContain('cursor-not-allowed');

    // P2P Host mode: pop-out button disabled + tooltip + compact Hand Rankings class
    const hostStore = { ...baseMock, mode: 'host' } as unknown as tableStore.TableStoreState;
    vi.spyOn(tableStore, 'useTableStore').mockImplementation(((
      selector?: (s: tableStore.TableStoreState) => unknown
    ) => (selector ? selector(hostStore) : hostStore)) as typeof tableStore.useTableStore);

    const hostHtml = renderToStaticMarkup(React.createElement(TableHeader));
    expect(hostHtml).toContain('data-testid="header-popup-button"');
    expect(hostHtml).toContain('disabled=""');
    expect(hostHtml).toContain('opacity-45');
    expect(hostHtml).toContain('cursor-not-allowed');
    expect(hostHtml).toContain('WebRTC');
    expect(hostHtml).toContain('hidden min-[390px]:inline');

    // English locale P2P tooltip
    setLocale('en', { persist: false });
    const guestStore = { ...baseMock, mode: 'guest' } as unknown as tableStore.TableStoreState;
    vi.spyOn(tableStore, 'useTableStore').mockImplementation(((
      selector?: (s: tableStore.TableStoreState) => unknown
    ) => (selector ? selector(guestStore) : guestStore)) as typeof tableStore.useTableStore);

    const guestEnHtml = renderToStaticMarkup(React.createElement(TableHeader));
    expect(guestEnHtml).toContain('disabled=""');
    expect(guestEnHtml).toContain('P2P WebRTC is bound to the current window');
  });

  it('persists Solo session across suspendSession + hydrateSession and clears on leaveTable', async () => {
    useTableStore.getState().startSoloGame({ botDelayMs: 5000 });
    const beforeState = useTableStore.getState();
    expect(beforeState.mode).toBe('solo');
    const handNumber = beforeState.gameState?.handNumber;
    const localPlayerId = beforeState.localPlayerId;

    await useTableStore.getState().flushSoloSession();
    expect(memoryStore.has(ACTIVE_TABLE_STORAGE_KEY)).toBe(true);

    // Simulate unmount handoff (suspendSession keeps persisted session intact)
    useTableStore.getState().suspendSession();
    expect(memoryStore.has(ACTIVE_TABLE_STORAGE_KEY)).toBe(true);

    // Reset in-memory store without deleting storage to simulate fresh popup mount
    useTableStore.setState({
      mode: 'lobby',
      gameState: null,
      handLog: [],
      ledger: [],
    });

    const restored = await useTableStore.getState().hydrateSession();
    expect(restored).toBe(true);
    expect(useTableStore.getState().mode).toBe('solo');
    expect(useTableStore.getState().localPlayerId).toBe(localPlayerId);
    expect(useTableStore.getState().gameState?.handNumber).toBe(handNumber);

    // Explicit leaveTable deletes persisted Solo session
    useTableStore.getState().leaveTable();
    await Promise.resolve();
    expect(memoryStore.has(ACTIVE_TABLE_STORAGE_KEY)).toBe(false);
  });

  it('does not wipe ACTIVE_TABLE_STORAGE_KEY when App unmounts while mode is lobby', async () => {
    useTableStore.getState().startSoloGame({ botDelayMs: 5000 });
    await useTableStore.getState().flushSoloSession();
    expect(memoryStore.has(ACTIVE_TABLE_STORAGE_KEY)).toBe(true);

    // Simulate pre-hydration / StrictMode double-mount while mode is still 'lobby'
    useTableStore.setState({ mode: 'lobby', gameState: null });
    const leaveSpy = vi.spyOn(useTableStore.getState(), 'leaveTable');

    // Mirror App.tsx unmount cleanup logic
    const currentMode = useTableStore.getState().mode;
    if (currentMode === 'solo') {
      useTableStore.getState().suspendSession();
    } else if (currentMode === 'host' || currentMode === 'guest') {
      useTableStore.getState().leaveTable();
    }

    expect(leaveSpy).not.toHaveBeenCalled();
    expect(memoryStore.has(ACTIVE_TABLE_STORAGE_KEY)).toBe(true);
  });

  it('resumes Solo bot turns via resumeSoloSession after suspendSession (failed pop-out/dock-back)', () => {
    vi.useFakeTimers();
    try {
      useTableStore.getState().startSoloGame({ botDelayMs: 25 });
      // Advance until a bot is active (if hero is active first, fold or call so a bot becomes active)
      if (useTableStore.getState().gameState?.activePlayerId === useTableStore.getState().localPlayerId) {
        useTableStore.getState().performAction({ type: 'call' });
      }
      const beforeActive = useTableStore.getState().gameState?.activePlayerId;
      const activePlayer = useTableStore.getState().gameState?.players.find((p) => p.id === beforeActive);
      expect(activePlayer?.isBot).toBe(true);

      // Suspend (simulates pop-out/dock-back attempt pausing timers)
      useTableStore.getState().suspendSession();
      vi.advanceTimersByTime(100);
      // While suspended, bot did not act
      expect(useTableStore.getState().gameState?.activePlayerId).toBe(beforeActive);

      // Pop-out/dock-back failed -> resumeSoloSession() re-schedules bot turns
      useTableStore.getState().resumeSoloSession();
      vi.advanceTimersByTime(100);
      const afterState = useTableStore.getState().gameState;
      expect(
        afterState?.activePlayerId !== beforeActive || afterState?.phase === 'showdown'
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hardens hydrateSession against corrupt storage and post-await mode changes', async () => {
    // 1. Corrupt authoritativeState (missing pots/revealedPlayerIds so sanitizeStateForPlayer throws)
    memoryStore.set(ACTIVE_TABLE_STORAGE_KEY, {
      version: 1,
      localPlayerId: 'hero',
      authoritativeState: {
        players: [{ id: 'hero', name: 'Hero', seatIndex: 0, isBot: false }],
        deck: [],
        communityCards: [],
        // intentionally missing pots, revealedPlayerIds, rabbitCards, config
      },
      handLog: [],
      ledger: [],
      dealSeq: 1,
    });

    const corruptResult = await useTableStore.getState().hydrateSession();
    expect(corruptResult).toBe(false);
    expect(useTableStore.getState().mode).toBe('lobby');
    expect(useTableStore.getState().gameState).toBeNull();

    // 2. Post-await mode guard: if user starts a game while storage read is in flight, hydrateSession aborts
    useTableStore.getState().startSoloGame({ botDelayMs: 5000 });
    await useTableStore.getState().flushSoloSession();
    const savedPayload = memoryStore.get(ACTIVE_TABLE_STORAGE_KEY);
    useTableStore.setState({ mode: 'lobby', gameState: null });

    let resolveGet!: (val: Record<string, unknown>) => void;
    (globalThis as unknown as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: () =>
            new Promise<Record<string, unknown>>((resolve) => {
              resolveGet = resolve;
            }),
          set: async () => {},
          remove: async () => {},
        },
      },
    };

    const hydratePromise = useTableStore.getState().hydrateSession();
    // User starts a new Solo game before storage read resolves
    useTableStore.getState().startSoloGame({ botDelayMs: 5000 });
    const freshHandSeq = useTableStore.getState().dealSeq;

    resolveGet({ [ACTIVE_TABLE_STORAGE_KEY]: savedPayload });
    const raceResult = await hydratePromise;
    expect(raceResult).toBe(false);
    expect(useTableStore.getState().dealSeq).toBe(freshHandSeq);
  });
});

describe('v0.7.0 Feature 2: Tiered AI Action Pacing', () => {
  it('enforces 1150-1250ms for fold and 1850-2000ms for non-fold actions', () => {
    expect(getTieredBotActionDelayMs('fold', () => 0)).toBe(BOT_FOLD_DELAY_MS[0]);
    expect(getTieredBotActionDelayMs('fold', () => 0.5)).toBe(1200);
    expect(getTieredBotActionDelayMs('fold', () => 1)).toBe(BOT_FOLD_DELAY_MS[1]);

    for (const actionType of ['check', 'call', 'bet', 'raise', 'all_in'] as const) {
      expect(getTieredBotActionDelayMs(actionType, () => 0)).toBe(BOT_ACTION_DELAY_MS[0]);
      expect(getTieredBotActionDelayMs(actionType, () => 1)).toBe(BOT_ACTION_DELAY_MS[1]);
    }
  });
});

describe('v0.7.0 Feature 3: Check / 过牌 Seat Badge & Wire Compatibility', () => {
  it('tracks checkedPlayerIds from lastAction transitions without adding handActions to wire state', () => {
    const table = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20 },
      players: [{ id: 'hero', name: 'Hero', seatIndex: 0, isBot: false }],
      fillBots: true,
    });
    const started = startHand(table);
    const bot = started.players.find((p) => p.isBot)!;

    const flopBase = sanitizeStateForPlayer(
      {
        ...started,
        phase: 'flop',
        lastAction: { playerId: bot.id, street: 'flop', type: 'check', amount: 0 },
      },
      'hero'
    );

    // Wire safety: handActions is never present on SanitizedGameState
    expect('handActions' in flopBase).toBe(false);
    expect(
      isProtocolMessage({
        type: 'STATE_SNAPSHOT',
        viewerPlayerId: 'hero',
        state: flopBase,
        sentAt: Date.now(),
      })
    ).toBe(true);

    const checked1 = reconcileCheckedPlayerIds([], null, flopBase);
    expect(checked1).toEqual([bot.id]);

    // Hero also checks on same street -> both shown
    const flopHeroCheck = {
      ...flopBase,
      lastAction: { playerId: 'hero', street: 'flop' as const, type: 'check' as const, amount: 0 },
    };
    const checked2 = reconcileCheckedPlayerIds(checked1, flopBase, flopHeroCheck);
    expect(checked2).toEqual([bot.id, 'hero']);

    // Bot later calls on same street -> bot removed, hero stays
    const flopBotCall = {
      ...flopHeroCheck,
      lastAction: { playerId: bot.id, street: 'flop' as const, type: 'call' as const, amount: 20 },
    };
    const checked3 = reconcileCheckedPlayerIds(checked2, flopHeroCheck, flopBotCall);
    expect(checked3).toEqual(['hero']);

    // Street advances to turn -> cleared
    const turnState = { ...flopBotCall, phase: 'turn' as const, lastAction: null };
    expect(reconcileCheckedPlayerIds(checked3, flopBotCall, turnState)).toEqual([]);
  });

  it('renders seat-check-badge on both Opponent and Hero seats in zh-CN and en', () => {
    const table = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20 },
      players: [{ id: 'hero', name: 'Hero', seatIndex: 0, isBot: false }],
      fillBots: true,
    });
    const started = startHand(table);
    const bot = started.players.find((p) => p.isBot)!;
    const sanitized = sanitizeStateForPlayer({ ...started, phase: 'flop' }, 'hero');

    const mockStoreState = {
      mode: 'solo',
      localPlayerId: 'hero',
      gameState: sanitized,
      dealSeq: 1,
      hostOffline: false,
      connectionPhase: null,
      activeEmotes: {},
      turnDeadlineAt: null,
      runItTwiceDeadlineAt: null,
      checkedPlayerIds: [bot.id, 'hero'],
      submitRunItTwiceVote: vi.fn(),
    } as unknown as tableStore.TableStoreState;

    vi.spyOn(tableStore, 'useTableStore').mockImplementation(((
      selector?: (s: tableStore.TableStoreState) => unknown
    ) => (selector ? selector(mockStoreState) : mockStoreState)) as typeof tableStore.useTableStore);

    const zhHtml = renderToStaticMarkup(React.createElement(PlayerList));
    expect(zhHtml).toContain(`data-testid="seat-check-badge" data-player-id="${bot.id}"`);
    expect(zhHtml).toContain(`data-testid="seat-check-badge" data-player-id="hero"`);
    expect(zhHtml).toContain('过牌');

    setLocale('en', { persist: false });
    const enHtml = renderToStaticMarkup(React.createElement(PlayerList));
    expect(enHtml).toContain(`data-testid="seat-check-badge" data-player-id="${bot.id}"`);
    expect(enHtml).toContain(`data-testid="seat-check-badge" data-player-id="hero"`);
    expect(enHtml).toContain('Check');
  });
});

describe('v0.7.0 Feature 4: Unified 3-Tab StatsRecordsSheet, SVG Chart & Ledger-Delta Accounting', () => {
  it('renders 3-tab StatsRecordsSheet with Session/Career toggle, SVG profit chart, and zero Orca copy', () => {
    let stats = createEmptyCareerStats();
    stats = recordCompletedHand(stats, {
      netDelta: 150,
      won: true,
      potWon: 300,
      bestRankCategory: 'Straight',
    });
    stats = recordCompletedHand(stats, {
      netDelta: -50,
      won: false,
      potWon: 0,
    });

    const html = renderToStaticMarkup(
      React.createElement(StatsRecordsSheet, {
        onClose: () => {},
        initialTab: 'stats',
        initialScope: 'session',
        sessionStatsOverride: stats,
        careerStatsOverride: stats,
        ledgerOverride: [],
        handLogOverride: [],
        inGame: true,
      })
    );

    expect(html).toContain('data-testid="stats-tab-stats"');
    expect(html).toContain('data-testid="stats-tab-ledger"');
    expect(html).toContain('data-testid="stats-tab-log"');
    expect(html).toContain('data-testid="stats-scope-session"');
    expect(html).toContain('data-testid="stats-scope-career"');
    expect(html).toContain('data-testid="profit-bankroll-svg"');
    expect(html).toContain('data-testid="stats-chart-tooltip"');
    expect(html).toContain('+100');
    expect(html).not.toMatch(/agent|orca/i);
  });

  it('records exact ledger-delta netDelta into sessionStats and careerStats when a hand settles', () => {
    vi.useFakeTimers();
    try {
      useTableStore.getState().startSoloGame({ botDelayMs: 10 });
      // Advance timers and fold hero whenever it is hero's turn until showdown
      let guard = 0;
      while (useTableStore.getState().gameState?.phase !== 'showdown' && guard < 80) {
        guard += 1;
        const s = useTableStore.getState();
        if (s.gameState?.activePlayerId === s.localPlayerId) {
          s.performAction({ type: 'fold' });
        } else {
          vi.advanceTimersByTime(50);
        }
      }

      const settled = useTableStore.getState();
      expect(settled.gameState?.phase).toBe('showdown');
      const heroLedger = settled.ledger.find((e) => e.playerId === settled.localPlayerId)!;
      expect(settled.sessionStats.totalHands).toBe(1);
      expect(settled.sessionStats.netProfit).toBe(heroLedger.netPoints);
      expect(settled.sessionStats.history).toHaveLength(1);
      expect(settled.sessionStats.history[0].netDelta).toBe(heroLedger.netPoints);
      expect(settled.careerStats.totalHands).toBe(1);
      expect(settled.careerStats.netProfit).toBe(heroLedger.netPoints);
    } finally {
      vi.useRealTimers();
    }

    // Also confirm game.ts zeroes totalCommitted at showdown (why ledger deltas are required)
    const table = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000, rebuyAmount: 1000 },
      players: [
        { id: 'hero', name: 'Hero', seatIndex: 0, isBot: false },
        { id: 'b1', name: 'B1', seatIndex: 1, isBot: true },
        { id: 'b2', name: 'B2', seatIndex: 2, isBot: true },
        { id: 'b3', name: 'B3', seatIndex: 3, isBot: true },
        { id: 'b4', name: 'B4', seatIndex: 4, isBot: true },
      ],
    });
    let g = startHand(table, () => 0.5);
    while (g.phase !== 'showdown' && g.activePlayerId) {
      g = applyAction(g, g.activePlayerId, { type: 'fold' });
    }
    expect(g.phase).toBe('showdown');
    expect(g.players.find((p) => p.id === 'hero')!.totalCommitted).toBe(0);
  });
});
