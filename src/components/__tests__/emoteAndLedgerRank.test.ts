import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerState, SanitizedGameState } from '../../engine/types';
import { DEFAULT_LOCALE, setLocale } from '../../i18n';
import * as tableStore from '../../store/useTableStore';
import {
  formatLedgerSummary,
  sortLedgerEntries,
  type ActiveEmote,
  type LedgerEntry,
} from '../../store/useTableStore';
import { ActionBar, computeEmotePopoverPosition } from '../ActionBar';
import { PlayerList } from '../PlayerList';
import { StatsRecordsSheet } from '../StatsRecordsSheet';
import * as choreography from '../useTableChoreography';
import type { TableChoreographyState } from '../useTableChoreography';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  useLayoutEffect: () => {},
}));

function makePlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    id: 'p0',
    name: 'Hero',
    seatIndex: 0,
    isBot: false,
    stack: 5000,
    currentBet: 0,
    totalCommitted: 0,
    status: 'active',
    holeCards: null,
    holeCardCount: 2,
    hasActedThisRound: false,
    canReopenBetting: true,
    isDealer: false,
    isSmallBlind: false,
    isBigBlind: false,
    rebuyCount: 0,
    squidCount: 0,
    ...overrides,
  };
}

function makeChoreography(): TableChoreographyState {
  return {
    dealtHoleKeys: new Set(),
    isDealingHoleCards: false,
    communitySlots: ['faceup', 'faceup', 'faceup', 'faceup', 'faceup'],
    secondCommunitySlots: ['faceup', 'faceup', 'faceup', 'faceup', 'faceup'],
    riverSettled: false,
    secondRiverSettled: false,
    deckActive: false,
    newlyEliminatedIds: new Set(),
    eliminationBanner: null,
    localEliminatedVignette: false,
    settlementRevealed: true,
    board1WinnerRevealed: true,
    board2WinnerRevealed: true,
    squidSnapshot: null,
    potAwardKey: null,
    potAwardTargets: [],
    potAwarded: false,
  };
}

function makeState(players: PlayerState[]): SanitizedGameState {
  return {
    config: {
      variant: 'standard',
      mode: 'cash',
      maxPlayers: 6,
      smallBlind: 10,
      bigBlind: 20,
      baseSmallBlind: 10,
      baseBigBlind: 20,
      startingStack: 5000,
      rebuyAmount: 5000,
      blindIntervalHands: 0,
      squidGameEnabled: false,
      runItTwiceEnabled: false,
    },
    handNumber: 1,
    phase: 'flop',
    dealerSeatIndex: 0,
    smallBlindSeatIndex: 1,
    bigBlindSeatIndex: 0,
    activePlayerId: 'p0',
    players,
    communityCards: [],
    secondBoard: null,
    pots: [{ id: 'main', amount: 40, eligiblePlayerIds: players.map((p) => p.id), isMain: true }],
    currentHighestBet: 20,
    minRaiseIncrement: 20,
    lastFullBet: 20,
    lastAggressorId: null,
    lastAction: null,
    showdownResult: null,
    secondShowdownResult: null,
    blindLevel: 1,
    handsUntilNextBlind: null,
    tournamentWinnerId: null,
    squidRound: 1,
    lastSquidSettlement: null,
    revealedPlayerIds: [],
    rabbitCards: [],
    runItTwicePrompt: null,
  };
}

function renderPlayerListWithEmotes(
  players: PlayerState[],
  activeEmotes: Record<string, ActiveEmote>
): string {
  const initialStore = tableStore.useTableStore.getState();
  const hooks = [
    vi.spyOn(choreography, 'useTableChoreography').mockReturnValue(makeChoreography()),
    vi.spyOn(tableStore, 'useTableStore').mockImplementation((select) =>
      select({
        ...initialStore,
        mode: 'host',
        localPlayerId: 'p0',
        gameState: makeState(players),
        activeEmotes,
      })
    ),
  ];
  try {
    return renderToStaticMarkup(React.createElement(PlayerList));
  } finally {
    hooks.forEach((h) => h.mockRestore());
  }
}

describe('P2P Emote Bubble placement & z-index', () => {
  beforeEach(() => {
    setLocale(DEFAULT_LOCALE, { persist: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setLocale(DEFAULT_LOCALE, { persist: false });
  });

  it('floats Hero emote cleanly above Hero pill (and clears active bet chip) with z-40 and pointer-events-none', () => {
    const expiresAt = Date.now() + 3000;
    const htmlNoBet = renderPlayerListWithEmotes(
      [
        makePlayer({ id: 'p0', name: 'Hero', seatIndex: 0, currentBet: 0 }),
        makePlayer({ id: 'p1', name: 'Alice', seatIndex: 1 }),
      ],
      { p0: { emoteId: 'nice', expiresAt } }
    );

    expect(htmlNoBet).toContain(
      'data-testid="emote-bubble" data-player-id="p0" data-seat-role="hero" data-placement="above" data-align="center"'
    );
    expect(htmlNoBet).toContain('pointer-events-none absolute z-40 bottom-full mb-2 left-1/2 -translate-x-1/2');
    // Hero seat wrapper lifts to z-40 while emote is active
    expect(htmlNoBet).toContain('absolute bottom-1 left-1/2 z-40 -translate-x-1/2');
    // Emote bubble renders AFTER Hero's name pill in DOM order so it is never painted underneath
    const heroNameIdx = htmlNoBet.indexOf('>Hero<');
    const heroEmoteIdx = htmlNoBet.indexOf('data-player-id="p0" data-seat-role="hero"');
    expect(heroNameIdx).toBeGreaterThan(-1);
    expect(heroEmoteIdx).toBeGreaterThan(heroNameIdx);

    // When Hero has an active bet chip (-top-6), Hero emote floats higher (mb-8) to avoid colliding with the bet chip
    const htmlWithBet = renderPlayerListWithEmotes(
      [
        makePlayer({ id: 'p0', name: 'Hero', seatIndex: 0, currentBet: 120 }),
        makePlayer({ id: 'p1', name: 'Alice', seatIndex: 1 }),
      ],
      { p0: { emoteId: 'fire', expiresAt } }
    );
    expect(htmlWithBet).toContain(
      'data-testid="emote-bubble" data-player-id="p0" data-seat-role="hero" data-placement="above-bet" data-align="center"'
    );
    expect(htmlWithBet).toContain('pointer-events-none absolute z-40 bottom-full mb-8 left-1/2 -translate-x-1/2');
  });

  it('places top-row opponent emotes below seat pill and side/edge opponent emotes inward without clipping', () => {
    const expiresAt = Date.now() + 3000;
    // 5 opponents -> idx 0: left=14,top=68 (above,left); idx 2: left=50,top=8 (below,center); idx 4: left=86,top=68 (above,right)
    const players = [
      makePlayer({ id: 'p0', name: 'Hero', seatIndex: 0 }),
      makePlayer({ id: 'p1', name: 'Opp1', seatIndex: 1 }),
      makePlayer({ id: 'p2', name: 'Opp2', seatIndex: 2 }),
      makePlayer({ id: 'p3', name: 'Opp3', seatIndex: 3 }),
      makePlayer({ id: 'p4', name: 'Opp4', seatIndex: 4 }),
      makePlayer({ id: 'p5', name: 'Opp5', seatIndex: 5 }),
    ];

    const html = renderPlayerListWithEmotes(players, {
      p1: { emoteId: 'nice', expiresAt },
      p3: { emoteId: 'bluff', expiresAt },
      p5: { emoteId: 'cool', expiresAt },
    });

    // Left-edge lower opponent (left: 14, top: 68) -> above, left-aligned inward
    expect(html).toContain(
      'data-testid="emote-bubble" data-player-id="p1" data-seat-role="opponent" data-placement="above" data-align="left"'
    );
    expect(html).toContain('pointer-events-none absolute z-40 bottom-full mb-2 left-0');

    // Top-center opponent (left: 50, top: 8) -> below seat pill so never clipped by top overflow-hidden
    expect(html).toContain(
      'data-testid="emote-bubble" data-player-id="p3" data-seat-role="opponent" data-placement="below" data-align="center"'
    );
    expect(html).toContain('pointer-events-none absolute z-40 top-full mt-1.5 left-1/2 -translate-x-1/2');
    expect(html).toContain('animate-emote-pop-float-down');

    // Right-edge lower opponent (left: 86, top: 68) -> above, right-aligned inward
    expect(html).toContain(
      'data-testid="emote-bubble" data-player-id="p5" data-seat-role="opponent" data-placement="above" data-align="right"'
    );
    expect(html).toContain('pointer-events-none absolute z-40 bottom-full mb-2 right-0');

    // Opponent emote bubble renders AFTER opponent name in DOM order
    expect(html.indexOf('data-player-id="p3" data-seat-role="opponent"')).toBeGreaterThan(
      html.indexOf('>Opp3<')
    );
  });

  it('does not render expired emotes and keeps seat wrapper at z-20', () => {
    const html = renderPlayerListWithEmotes(
      [
        makePlayer({ id: 'p0', name: 'Hero', seatIndex: 0 }),
        makePlayer({ id: 'p1', name: 'Alice', seatIndex: 1 }),
      ],
      { p0: { emoteId: 'nice', expiresAt: Date.now() - 100 } }
    );

    expect(html).not.toContain('data-testid="emote-bubble"');
    expect(html).toContain('absolute bottom-1 left-1/2 z-20 -translate-x-1/2');
  });

  it('renders ActionBar Emote Picker Popover above Hero seat pill stacking layer with viewport clamping', () => {
    const initialStore = tableStore.useTableStore.getState();
    const players = [
      makePlayer({ id: 'p0', name: 'Hero', seatIndex: 0 }),
      makePlayer({ id: 'p1', name: 'Alice', seatIndex: 1 }),
    ];
    const hooks = [
      vi.spyOn(choreography, 'useTableChoreography').mockReturnValue(makeChoreography()),
      vi.spyOn(tableStore, 'useTableStore').mockImplementation((select) =>
        select({
          ...initialStore,
          mode: 'host',
          localPlayerId: 'p0',
          hostOffline: false,
          gameState: makeState(players),
          activeEmotes: {},
        })
      ),
    ];

    try {
      const closedActionBarHtml = renderToStaticMarkup(React.createElement(ActionBar));
      expect(closedActionBarHtml).toContain('data-testid="action-bar"');
      expect(closedActionBarHtml).toContain('z-30');
      expect(closedActionBarHtml).not.toContain('data-testid="emote-picker-popover"');

      const openActionBarHtml = renderToStaticMarkup(
        React.createElement(ActionBar, { initialEmoteOpen: true })
      );
      const playerListHtml = renderToStaticMarkup(React.createElement(PlayerList));

      // Hero seat wrapper in PlayerList uses z-20 (or z-40 when emote active)
      expect(playerListHtml).toContain('absolute bottom-1 left-1/2 z-20 -translate-x-1/2');
      // ActionBar lifts its stacking context and Emote Picker Popover to z-[70], strictly above Hero pill
      expect(openActionBarHtml).toContain('data-testid="action-bar"');
      expect(openActionBarHtml).toContain('z-[70]');
      expect(openActionBarHtml).toContain('data-testid="emote-picker-popover"');
      expect(openActionBarHtml).toContain('role="dialog"');
    } finally {
      hooks.forEach((h) => h.mockRestore());
    }

    // Viewport clamping helper keeps 228px popover inside 360px sidepanel
    expect(computeEmotePopoverPosition({ right: 348, top: 540 }, 360, 640)).toEqual({
      left: 120,
      bottom: 108,
    });
    // Left-edge clamp when trigger is near left edge
    expect(computeEmotePopoverPosition({ right: 100, top: 540 }, 360, 640)).toEqual({
      left: 8,
      bottom: 108,
    });
    // Right-edge clamp when trigger is beyond viewport right
    expect(computeEmotePopoverPosition({ right: 390, top: 540 }, 360, 640)).toEqual({
      left: 124,
      bottom: 108,
    });
  });
});

describe('Ledger Ranking (High to Low) & Copy Summary', () => {
  beforeEach(() => {
    setLocale(DEFAULT_LOCALE, { persist: false });
  });

  afterEach(() => {
    setLocale(DEFAULT_LOCALE, { persist: false });
  });

  const sampleLedger: LedgerEntry[] = [
    { playerId: 'p1', name: 'Charlie', initialStack: 5000, totalRebuys: 0, currentStack: 4200, netPoints: -800 },
    { playerId: 'p2', name: 'Bob', initialStack: 5000, totalRebuys: 0, currentStack: 5500, netPoints: 500 },
    { playerId: 'p3', name: 'Alice', initialStack: 5000, totalRebuys: 0, currentStack: 5500, netPoints: 500 },
    { playerId: 'p4', name: 'Dave', initialStack: 5000, totalRebuys: 5000, currentStack: 10500, netPoints: 500 },
    { playerId: 'p5', name: 'Eve', initialStack: 5000, totalRebuys: 0, currentStack: 7200, netPoints: 2200 },
  ];

  it('sorts ledger high-to-low by netPoints, tie-breaking by currentStack desc then name asc without mutating input', () => {
    const originalSnapshot = sampleLedger.map((entry) => ({ ...entry }));
    const sorted = sortLedgerEntries(sampleLedger);

    expect(sorted.map((e) => e.name)).toEqual(['Eve', 'Dave', 'Alice', 'Bob', 'Charlie']);
    // Underlying array is completely unmutated
    expect(sampleLedger).toEqual(originalSnapshot);
  });

  it('renders StatsRecordsSheet ledger rows in ranked order with gold/silver/bronze top-3 badges without mutating ledgerOverride', () => {
    const input = sampleLedger.map((entry) => ({ ...entry }));
    const snapshot = sampleLedger.map((entry) => ({ ...entry }));

    const html = renderToStaticMarkup(
      React.createElement(StatsRecordsSheet, {
        onClose: () => {},
        initialTab: 'ledger',
        ledgerOverride: input,
        handLogOverride: [],
        inGame: true,
      })
    );

    // Input array untouched
    expect(input).toEqual(snapshot);

    // Verify DOM order of ranked rows
    const rowOrder = Array.from(html.matchAll(/data-testid="ledger-row" data-player-id="([^"]+)" data-rank="(\d+)"/g)).map(
      (m) => ({ playerId: m[1], rank: Number(m[2]) })
    );
    expect(rowOrder).toEqual([
      { playerId: 'p5', rank: 1 }, // Eve (+2200)
      { playerId: 'p4', rank: 2 }, // Dave (+500, stack 10500)
      { playerId: 'p3', rank: 3 }, // Alice (+500, stack 5500, 'Alice' < 'Bob')
      { playerId: 'p2', rank: 4 }, // Bob (+500, stack 5500)
      { playerId: 'p1', rank: 5 }, // Charlie (-800)
    ]);

    // Top 3 subtle gold/silver/bronze accents + rank labels
    expect(html).toContain('data-testid="ledger-rank-1"');
    expect(html).toContain('text-amber-300');
    expect(html).toContain('>#1<');
    expect(html).toContain('data-testid="ledger-rank-2"');
    expect(html).toContain('text-slate-200');
    expect(html).toContain('>#2<');
    expect(html).toContain('data-testid="ledger-rank-3"');
    expect(html).toContain('text-orange-300');
    expect(html).toContain('>#3<');
    expect(html).toContain('data-testid="ledger-rank-4"');
    expect(html).toContain('>#4<');
  });

  it('formats Copy Summary in the same ranked order (1. Name ...) in both zh-CN and en without mutating store array', () => {
    const input = sampleLedger.map((entry) => ({ ...entry }));
    const snapshot = sampleLedger.map((entry) => ({ ...entry }));

    const zhSummary = formatLedgerSummary(input);
    expect(input).toEqual(snapshot);
    const zhLines = zhSummary.split('\n');
    expect(zhLines[0]).toContain('SideHoldem');
    expect(zhLines[1]).toMatch(/^1\. Eve \|/);
    expect(zhLines[2]).toMatch(/^2\. Dave \|/);
    expect(zhLines[3]).toMatch(/^3\. Alice \|/);
    expect(zhLines[4]).toMatch(/^4\. Bob \|/);
    expect(zhLines[5]).toMatch(/^5\. Charlie \|/);

    setLocale('en', { persist: false });
    const enSummary = formatLedgerSummary(input);
    const enLines = enSummary.split('\n');
    expect(enLines[0]).toBe('SideHoldem Ledger Summary (Points)');
    expect(enLines[1]).toMatch(/^1\. Eve \| Start 5000 \| Rebuy 0 \| Stack 7200 \| Net \+2200$/);
    expect(enLines[2]).toMatch(/^2\. Dave \| Start 5000 \| Rebuy 5000 \| Stack 10500 \| Net \+500$/);
    expect(enLines[3]).toMatch(/^3\. Alice \|/);
    expect(enLines[4]).toMatch(/^4\. Bob \|/);
    expect(enLines[5]).toMatch(/^5\. Charlie \|/);
  });
});
