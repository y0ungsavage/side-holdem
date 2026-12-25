import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  BLIND_LEVEL_MULTIPLIERS,
  LEGENDARY_BOT_PROFILES,
  SHORT_DECK_RANKS,
  addPlayer,
  applyAction,
  calculatePots,
  cardToCode,
  createDeck,
  createTable,
  distributePotPayout,
  evaluateBestHand,
  evaluateCardsFast,
  findWinningEvaluatedHands,
  getEliminatedCount,
  getLegalActions,
  rabbitHunt,
  rebuyPlayer,
  revealWinningCards,
  startHand,
  submitRunItTwiceVote,
} from '../index';
import type { Card, GameState, PlayerState, Rng } from '../types';
import { isProtocolMessage, sanitizeStateForPlayer } from '../../network/protocol';

function createSeededRng(seed: number): Rng {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function totalChipsOnTable(state: GameState): number {
  const stackSum = state.players.reduce((sum, p) => sum + p.stack, 0);
  const potSum = state.pots.reduce((sum, p) => sum + p.amount, 0);
  return stackSum + potSum;
}

describe('Texas Holdem Core Engine', () => {
  // CHANGED: Production deals use browser entropy, seeded tests retain their RNG.
  it('uses Web Crypto for default deals only', () => {
    const table = createTable({ players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] });
    const entropy = vi.spyOn(crypto, 'getRandomValues');
    try {
      startHand(table, createSeededRng(1));
      expect(entropy).not.toHaveBeenCalled();
      startHand(table);
      expect(entropy).toHaveBeenCalled();
    } finally {
      entropy.mockRestore();
    }
  });

  it('enforces strict 5-9 maxPlayers bounds', () => {
    expect(() => createTable({ config: { maxPlayers: 4 } })).toThrow();
    expect(() => createTable({ config: { maxPlayers: 10 } })).toThrow();
    const t5 = createTable({ config: { maxPlayers: 5 }, fillBots: true });
    const t9 = createTable({ config: { maxPlayers: 9 }, fillBots: true });
    expect(t5.players).toHaveLength(5);
    expect(t9.players).toHaveLength(9);
  });

  it('runs a complete 5-player hand lifecycle from preflop to showdown and rotates dealer/blinds', () => {
    const rng = createSeededRng(42);
    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      fillBots: true,
    });

    state = startHand(state, rng);
    expect(state.phase).toBe('preflop');
    expect(state.dealerSeatIndex).toBe(0);
    expect(state.smallBlindSeatIndex).toBe(1);
    expect(state.bigBlindSeatIndex).toBe(2);
    expect(state.activePlayerId).toBe('bot-3');
    expect(totalChipsOnTable(state)).toBe(5000);

    // Preflop: everyone calls/checks to flop
    while (state.phase === 'preflop' && state.activePlayerId) {
      const legal = getLegalActions(state, state.activePlayerId);
      state = applyAction(
        state,
        state.activePlayerId,
        legal.canCheck ? { type: 'check' } : { type: 'call' }
      );
    }
    expect(state.phase).toBe('flop');
    expect(state.communityCards).toHaveLength(3);
    expect(state.activePlayerId).toBe('bot-1'); // SB first postflop

    // Flop -> Turn -> River -> Showdown via checks and one bet/call on turn
    while (state.phase !== 'showdown' && state.activePlayerId) {
      const actorId = state.activePlayerId;
      const legal = getLegalActions(state, actorId);
      if (state.phase === 'turn' && actorId === 'bot-1' && legal.canBet) {
        state = applyAction(state, actorId, { type: 'bet', amount: 40 });
      } else {
        state = applyAction(
          state,
          actorId,
          legal.canCheck ? { type: 'check' } : { type: 'call' }
        );
      }
    }

    expect(state.phase).toBe('showdown');
    expect(state.communityCards).toHaveLength(5);
    expect(state.showdownResult).not.toBeNull();
    expect(state.showdownResult!.endedByFold).toBe(false);
    expect(state.showdownResult!.handResults).toHaveLength(5);
    expect(state.players.reduce((s, p) => s + p.stack, 0)).toBe(5000);

    // Start hand 2: dealer button rotates clockwise to seat 1
    state = startHand(state, rng);
    expect(state.handNumber).toBe(2);
    expect(state.dealerSeatIndex).toBe(1);
    expect(state.smallBlindSeatIndex).toBe(2);
    expect(state.bigBlindSeatIndex).toBe(3);
  });

  it('runs a 9-player full hand with 23 unique cards dealt and valid showdown', () => {
    const rng = createSeededRng(9001);
    let state = createTable({
      config: { maxPlayers: 9, smallBlind: 5, bigBlind: 10, startingStack: 500 },
      fillBots: true,
    });
    state = startHand(state, rng);
    expect(state.players).toHaveLength(9);

    while (state.phase !== 'showdown' && state.activePlayerId) {
      const legal = getLegalActions(state, state.activePlayerId);
      state = applyAction(
        state,
        state.activePlayerId,
        legal.canCheck ? { type: 'check' } : { type: 'call' }
      );
    }

    expect(state.phase).toBe('showdown');
    expect(state.communityCards).toHaveLength(5);
    expect(state.showdownResult!.handResults).toHaveLength(9);

    // Verify all 9*2 hole cards + 5 community cards are distinct
    const seen = new Set<string>();
    for (const c of state.communityCards) {
      seen.add(cardToCode(c));
    }
    for (const p of state.players) {
      expect(p.holeCards).toHaveLength(2);
      for (const c of p.holeCards!) {
        seen.add(cardToCode(c));
      }
    }
    expect(seen.size).toBe(23);
    expect(state.players.reduce((s, p) => s + p.stack, 0)).toBe(4500);
  });

  it('ends early on fold-to-win without revealing showdown hands', () => {
    const rng = createSeededRng(7);
    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      fillBots: true,
    });
    state = startHand(state, rng);

    // UTG raises to 60, everyone else folds
    const raiser = state.activePlayerId!;
    state = applyAction(state, raiser, { type: 'raise', amount: 60 });
    while (state.phase !== 'showdown' && state.activePlayerId) {
      state = applyAction(state, state.activePlayerId, { type: 'fold' });
    }

    expect(state.phase).toBe('showdown');
    expect(state.showdownResult!.endedByFold).toBe(true);
    expect(state.showdownResult!.handResults).toEqual([]);
    expect(state.showdownResult!.totalPayouts[raiser]).toBe(90); // 60 + 10 SB + 20 BB
    expect(state.players.find((p) => p.id === raiser)!.stack).toBe(1030);
    expect(state.players.reduce((s, p) => s + p.stack, 0)).toBe(5000);
  });

  it('computes multi-way all-in side pots and awards main/side pots to respective winners', () => {
    // Construct deterministic 4-player all-in scenario at showdown
    const makeCard = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      players: [
        { id: 'p0', name: 'P0', seatIndex: 0, stack: 100 }, // All-in 100, best hand (Quad Aces)
        { id: 'p1', name: 'P1', seatIndex: 1, stack: 300 }, // All-in 300, 2nd best (Flush)
        { id: 'p2', name: 'P2', seatIndex: 2, stack: 600 }, // All-in 600, 3rd best (Two Pair)
        { id: 'p3', name: 'P3', seatIndex: 3, stack: 600 }, // Calls 600, worst hand (High Card)
        { id: 'p4', name: 'P4', seatIndex: 4, stack: 1000 }, // Folds preflop after posting/calling? Let's test via real actions!
      ],
    });

    state = startHand(state, createSeededRng(12));
    // Overwrite dealt hole cards + remaining deck deterministically right after startHand
    // Seat 0 = Dealer, Seat 1 = SB (10), Seat 2 = BB (20), Seat 3 = UTG, Seat 4 = CO
    const board: Card[] = [
      makeCard('A', 'spades'),
      makeCard('A', 'hearts'),
      makeCard('K', 'clubs'),
      makeCard('7', 'clubs'),
      makeCard('2', 'clubs'),
    ];
    state.deck = [...board];
    state.players[0].holeCards = [makeCard('A', 'diamonds'), makeCard('A', 'clubs')]; // Quads!
    state.players[1].holeCards = [makeCard('Q', 'clubs'), makeCard('J', 'clubs')]; // Flush (Kc Qc Jc 7c 2c)!
    state.players[2].holeCards = [makeCard('K', 'spades'), makeCard('2', 'spades')]; // Two pair A & K
    state.players[3].holeCards = [makeCard('9', 'hearts'), makeCard('4', 'diamonds')]; // One pair (Aces on board)
    state.players[4].holeCards = [makeCard('3', 'hearts'), makeCard('5', 'diamonds')];

    // P3 (UTG) goes all-in 600
    expect(state.activePlayerId).toBe('p3');
    state = applyAction(state, 'p3', { type: 'all_in' });
    // P4 (CO) folds
    expect(state.activePlayerId).toBe('p4');
    state = applyAction(state, 'p4', { type: 'fold' });
    // P0 (D) goes all-in 100
    expect(state.activePlayerId).toBe('p0');
    state = applyAction(state, 'p0', { type: 'all_in' });
    // P1 (SB) goes all-in 300
    expect(state.activePlayerId).toBe('p1');
    state = applyAction(state, 'p1', { type: 'all_in' });
    // P2 (BB) goes all-in 600
    expect(state.activePlayerId).toBe('p2');
    state = applyAction(state, 'p2', { type: 'all_in' });

    expect(state.phase).toBe('showdown');
    // Pots:
    // Main pot: 100 * 4 = 400 (p0, p1, p2, p3) -> won by p0 (400)
    // Side pot 1: (300 - 100) * 3 = 600 (p1, p2, p3) -> won by p1 (600)
    // Side pot 2: (600 - 300) * 2 = 600 (p2, p3) -> won by p2 (600)
    expect(state.pots).toHaveLength(3);
    expect(state.pots[0]).toEqual({
      id: 'main',
      amount: 400,
      eligiblePlayerIds: ['p0', 'p1', 'p2', 'p3'],
      isMain: true,
    });
    expect(state.pots[1]).toEqual({
      id: 'side-1',
      amount: 600,
      eligiblePlayerIds: ['p1', 'p2', 'p3'],
      isMain: false,
    });
    expect(state.pots[2]).toEqual({
      id: 'side-2',
      amount: 600,
      eligiblePlayerIds: ['p2', 'p3'],
      isMain: false,
    });

    expect(state.showdownResult!.totalPayouts).toEqual({
      p0: 400,
      p1: 600,
      p2: 600,
    });
    expect(state.players.find((p) => p.id === 'p3')!.status).toBe('busted');
    expect(state.players.reduce((s, p) => s + p.stack, 0)).toBe(2600);
  });

  it('splits ties evenly and awards odd chip clockwise from dealer', () => {
    const players: PlayerState[] = [
      {
        id: 'd',
        name: 'Dealer',
        seatIndex: 0,
        isBot: false,
        stack: 0,
        currentBet: 0,
        totalCommitted: 50,
        status: 'all_in',
        holeCards: null,
        holeCardCount: 2,
        hasActedThisRound: true,
        canReopenBetting: true,
        isDealer: true,
        isSmallBlind: false,
        isBigBlind: false,
        rebuyCount: 0,
        squidCount: 0,
      },
      {
        id: 'sb',
        name: 'SB',
        seatIndex: 1,
        isBot: false,
        stack: 0,
        currentBet: 0,
        totalCommitted: 51,
        status: 'all_in',
        holeCards: null,
        holeCardCount: 2,
        hasActedThisRound: true,
        canReopenBetting: true,
        isDealer: false,
        isSmallBlind: true,
        isBigBlind: false,
        rebuyCount: 0,
        squidCount: 0,
      },
    ];
    const pots = calculatePots(players);
    expect(pots[0].amount).toBe(100);
    // Odd pot of 101 split between seat 0 (dealer) and seat 1 (SB, left of dealer):
    const payouts = distributePotPayout(101, ['d', 'sb'], players, 0, 5);
    expect(payouts).toEqual({ sb: 51, d: 50 });
  });

  it('splits an even pot cleanly at showdown when two contenders tie with the board straight', () => {
    const makeCard = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 200 },
      players: [
        { id: 'p0', name: 'P0', seatIndex: 0, stack: 200 },
        { id: 'p1', name: 'P1', seatIndex: 1, stack: 200 },
        { id: 'p2', name: 'P2', seatIndex: 2, stack: 200 },
        { id: 'p3', name: 'P3', seatIndex: 3, stack: 200 },
        { id: 'p4', name: 'P4', seatIndex: 4, stack: 200 },
      ],
    });
    state = startHand(state, createSeededRng(22));
    // Broadway straight on board: A-K-Q-J-T rainbow
    state.deck = [
      makeCard('A', 'spades'),
      makeCard('K', 'hearts'),
      makeCard('Q', 'diamonds'),
      makeCard('J', 'clubs'),
      makeCard('T', 'spades'),
    ];
    state.players[0].holeCards = [makeCard('2', 'clubs'), makeCard('3', 'diamonds')];
    state.players[1].holeCards = [makeCard('4', 'hearts'), makeCard('5', 'clubs')];
    state.players[2].holeCards = [makeCard('6', 'spades'), makeCard('7', 'hearts')];
    state.players[3].holeCards = [makeCard('8', 'clubs'), makeCard('9', 'diamonds')];
    state.players[4].holeCards = [makeCard('2', 'hearts'), makeCard('4', 'diamonds')];

    // p3 folds, p4 folds, p0 all-in 200, p1 calls 200, p2 folds (20 BB dead money)
    state = applyAction(state, 'p3', { type: 'fold' });
    state = applyAction(state, 'p4', { type: 'fold' });
    state = applyAction(state, 'p0', { type: 'all_in' });
    state = applyAction(state, 'p1', { type: 'call' });
    state = applyAction(state, 'p2', { type: 'fold' });

    expect(state.phase).toBe('showdown');
    expect(state.pots[0].amount).toBe(420);
    expect(state.showdownResult!.totalPayouts).toEqual({ p0: 210, p1: 210 });
    expect(state.players.find((p) => p.id === 'p0')!.stack).toBe(210);
    expect(state.players.find((p) => p.id === 'p1')!.stack).toBe(210);
    expect(state.players.reduce((s, p) => s + p.stack, 0)).toBe(1000);
  });

  it('supports rebuy between hands for busted players and prevents invalid rebuys', () => {
    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 100, rebuyAmount: 500 },
      players: [
        { id: 'hero', name: 'Hero', seatIndex: 0, stack: 100 },
        { id: 'villain', name: 'Villain', seatIndex: 1, stack: 1000 },
      ],
      fillBots: true,
    });

    // Cannot rebuy while stack > 0
    expect(() => rebuyPlayer(state, 'hero')).toThrow();

    state = startHand(state, createSeededRng(3));
    // Hero goes all-in preflop and folds/loses or force bust scenario
    const makeCard = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
    state.deck = [
      makeCard('K', 'spades'),
      makeCard('Q', 'hearts'),
      makeCard('J', 'diamonds'),
      makeCard('8', 'clubs'),
      makeCard('4', 'spades'),
    ];
    state.players[0].holeCards = [makeCard('2', 'clubs'), makeCard('7', 'diamonds')]; // 7-2 offsuit
    state.players[1].holeCards = [makeCard('A', 'spades'), makeCard('A', 'hearts')]; // Pocket Aces

    // Play hand so hero goes all-in and villain calls, bots fold
    while (state.phase !== 'showdown' && state.activePlayerId) {
      const id = state.activePlayerId;
      if (id === 'hero') {
        state = applyAction(state, id, { type: 'all_in' });
      } else if (id === 'villain') {
        const legal = getLegalActions(state, id);
        state = applyAction(
          state,
          id,
          legal.canCheck ? { type: 'check' } : { type: 'call' }
        );
      } else {
        state = applyAction(state, id, { type: 'fold' });
      }
    }

    const bustedHero = state.players.find((p) => p.id === 'hero')!;
    expect(bustedHero.stack).toBe(0);
    expect(bustedHero.status).toBe('busted');

    // Rebuy hero for configured rebuyAmount (500)
    state = rebuyPlayer(state, 'hero');
    const reboughtHero = state.players.find((p) => p.id === 'hero')!;
    expect(reboughtHero.stack).toBe(500);
    expect(reboughtHero.status).toBe('active');
    expect(reboughtHero.rebuyCount).toBe(1);

    // Can start next hand with rebought hero
    state = startHand(state, createSeededRng(4));
    expect(state.phase).toBe('preflop');
    expect(state.players.find((p) => p.id === 'hero')!.holeCards).toHaveLength(2);
  });

  it('prevents reopening betting after an incomplete all-in raise', () => {
    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      players: [
        { id: 'p0', name: 'P0', seatIndex: 0, stack: 1000 },
        { id: 'p1', name: 'P1', seatIndex: 1, stack: 1000 },
        { id: 'p2', name: 'P2', seatIndex: 2, stack: 1000 },
        { id: 'p3', name: 'P3', seatIndex: 3, stack: 1000 },
        { id: 'short', name: 'Short', seatIndex: 4, stack: 50 },
      ],
    });
    state = startHand(state, createSeededRng(55));
    // Seat 0=D, 1=SB(10), 2=BB(20), 3=UTG(p3), 4=CO(short, 50)
    // p3 raises to 40 (full min raise +20)
    expect(state.activePlayerId).toBe('p3');
    state = applyAction(state, 'p3', { type: 'raise', amount: 40 });
    // short goes all-in for 50 (+10, less than minRaiseIncrement 20!)
    expect(state.activePlayerId).toBe('short');
    state = applyAction(state, 'short', { type: 'all_in' });

    // p0, p1, p2 fold
    state = applyAction(state, 'p0', { type: 'fold' });
    state = applyAction(state, 'p1', { type: 'fold' });
    state = applyAction(state, 'p2', { type: 'fold' });

    // Now action is back on p3, who already acted at 40 before short's incomplete +10 raise.
    // p3 must be able to call 10 or fold, NOT re-raise or raise via all_in!
    expect(state.activePlayerId).toBe('p3');
    const legalP3 = getLegalActions(state, 'p3');
    expect(legalP3.canCall).toBe(true);
    expect(legalP3.callAmount).toBe(10);
    expect(legalP3.canRaise).toBe(false);
    expect(legalP3.canAllIn).toBe(false);
    expect(legalP3.allowedActions).not.toContain('all_in');
    expect(() => applyAction(state, 'p3', { type: 'all_in' })).toThrow();
  });

  it('reopens betting when cumulative short all-ins reach a full minRaiseIncrement (Poker TDA Rule 47)', () => {
    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      players: [
        { id: 'p0', name: 'P0', seatIndex: 0, stack: 1000 },
        { id: 'p1', name: 'P1', seatIndex: 1, stack: 1000 },
        { id: 'p2', name: 'P2', seatIndex: 2, stack: 1000 },
        { id: 'short1', name: 'Short1', seatIndex: 3, stack: 50 },
        { id: 'short2', name: 'Short2', seatIndex: 4, stack: 60 },
      ],
    });
    state = startHand(state, createSeededRng(56));
    // Seat 0=D, 1=SB(10), 2=BB(20), 3=UTG(short1, 50), 4=CO(short2, 60)
    // short1 calls 20, short2 calls 20, p0 raises to 40 (lastFullBet=40, minRaiseIncrement=20),
    // wait: let's have p1/p2 fold, or let's make p0 bet/raise on flop or preflop:
    // Better: put short1 at seat 4 and short2 at seat 0, and p3 at seat 3 raises to 40!
    state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      players: [
        { id: 'short2', name: 'Short2', seatIndex: 0, stack: 60 },
        { id: 'p1', name: 'P1', seatIndex: 1, stack: 1000 },
        { id: 'p2', name: 'P2', seatIndex: 2, stack: 1000 },
        { id: 'p3', name: 'P3', seatIndex: 3, stack: 1000 },
        { id: 'short1', name: 'Short1', seatIndex: 4, stack: 50 },
      ],
    });
    state = startHand(state, createSeededRng(57));

    // p3 (UTG) raises to 40 (full raise: lastFullBet=40, minRaiseIncrement=20)
    expect(state.activePlayerId).toBe('p3');
    state = applyAction(state, 'p3', { type: 'raise', amount: 40 });
    expect(state.lastFullBet).toBe(40);
    expect(state.minRaiseIncrement).toBe(20);

    // short1 (CO) goes all-in for 50 (+10, incomplete)
    expect(state.activePlayerId).toBe('short1');
    state = applyAction(state, 'short1', { type: 'all_in' });
    expect(state.currentHighestBet).toBe(50);
    expect(state.lastFullBet).toBe(40);
    expect(state.players.find((p) => p.id === 'p3')!.canReopenBetting).toBe(false);

    // short2 (BTN, has not acted yet) goes all-in for 60 (+10 more; cumulative 60 - 40 = 20 >= 20!)
    expect(state.activePlayerId).toBe('short2');
    state = applyAction(state, 'short2', { type: 'all_in' });
    expect(state.currentHighestBet).toBe(60);
    expect(state.lastFullBet).toBe(60);
    expect(state.minRaiseIncrement).toBe(20);

    // CHANGED: Keep p2 active so reopened betting rights remain legally exercisable.
    state = applyAction(state, 'p1', { type: 'fold' });
    state = applyAction(state, 'p2', { type: 'call' });

    // Action returns to p3: cumulative short all-ins (50 then 60) totaled +20 >= minRaiseIncrement,
    // so p3's betting rights MUST be reopened while an active opponent remains!
    expect(state.activePlayerId).toBe('p3');
    const legalP3 = getLegalActions(state, 'p3');
    expect(legalP3.canCall).toBe(true);
    expect(legalP3.callAmount).toBe(20);
    expect(legalP3.canRaise).toBe(true);
    expect(legalP3.minRaiseTo).toBe(80);
  });

  // CHANGED: Follow both callers back around the table after the short all-ins.
  it('reopens betting only for the caller facing a full increment from short all-ins', () => {
    let state = startHand(createTable({
      players: [
        { id: 'short2', name: 'Short 2', seatIndex: 0, stack: 40 },
        { id: 'sb', name: 'SB', seatIndex: 1 },
        { id: 'bb', name: 'BB', seatIndex: 2 },
        { id: 'original', name: 'Original caller', seatIndex: 3 },
        { id: 'short1', name: 'Short 1', seatIndex: 4, stack: 30 },
        { id: 'intervening', name: 'Intervening caller', seatIndex: 5 },
      ],
    }), createSeededRng(47));

    state = applyAction(state, 'original', { type: 'call' });
    state = applyAction(state, 'short1', { type: 'all_in' });
    state = applyAction(state, 'intervening', { type: 'call' });
    state = applyAction(state, 'short2', { type: 'all_in' });
    expect(state.currentHighestBet).toBe(40);
    expect(state.players.find((p) => p.id === 'original')).toMatchObject({
      currentBet: 20, canReopenBetting: true,
    });
    expect.soft(state.players.find((p) => p.id === 'intervening')).toMatchObject({
      currentBet: 30, canReopenBetting: false,
    });

    state = applyAction(state, 'sb', { type: 'fold' });
    state = applyAction(state, 'bb', { type: 'fold' });
    expect(getLegalActions(state, 'original')).toMatchObject({ canRaise: true, minRaiseTo: 60 });

    state = applyAction(state, 'original', { type: 'call' });
    expect.soft(getLegalActions(state, 'intervening')).toMatchObject({
      canRaise: false, canAllIn: false, callAmount: 10,
    });
    expect(() => applyAction(state, 'intervening', { type: 'all_in' })).toThrow(/Illegal action/);
  });

  it.each([
    { target: 50, increment: 20, nextMinRaise: 70 },
    { target: 60, increment: 30, nextMinRaise: 90 },
  ])('uses the increase above 30 to set the next minimum raise (%j)', ({
    target, increment, nextMinRaise,
  }) => {
    let state = startHand(createTable({
      players: [
        { id: 'btn', name: 'BTN', seatIndex: 0 },
        { id: 'sb', name: 'SB', seatIndex: 1 },
        { id: 'bb', name: 'BB', seatIndex: 2 },
        { id: 'short', name: 'Short', seatIndex: 3, stack: 30 },
        { id: 'raiser', name: 'Raiser', seatIndex: 4 },
      ],
    }), createSeededRng(49));

    state = applyAction(state, 'short', { type: 'all_in' });
    state = applyAction(state, 'raiser', { type: 'raise', amount: target });
    expect.soft(state.minRaiseIncrement).toBe(increment);
    expect(getLegalActions(state, 'btn').minRaiseTo).toBe(nextMinRaise);
  });

  it('keeps preflop bring-in at bigBlind even when BB is short all-in (stacks 100/100/5, blinds 10/20)', () => {
    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 100 },
      players: [
        { id: 'btn', name: 'BTN', seatIndex: 0, stack: 100 },
        { id: 'sb', name: 'SB', seatIndex: 1, stack: 100 },
        { id: 'bb', name: 'BB', seatIndex: 2, stack: 5 },
        { id: 'empty1', name: 'Empty1', seatIndex: 3, stack: 0 },
        { id: 'empty2', name: 'Empty2', seatIndex: 4, stack: 0 },
      ],
    });
    state = startHand(state, createSeededRng(77));

    expect(state.currentHighestBet).toBe(20);
    expect(state.minRaiseIncrement).toBe(20);
    expect(state.lastFullBet).toBe(20);
    expect(state.activePlayerId).toBe('btn');

    const legalBtn = getLegalActions(state, 'btn');
    expect(legalBtn.canCall).toBe(true);
    expect(legalBtn.callAmount).toBe(20);
    expect(legalBtn.canRaise).toBe(true);
    expect(legalBtn.minRaiseTo).toBe(40);
  });

  it('rejects fractional wagers, configs, stacks, and payouts to preserve integer chip conservation', () => {
    expect(() =>
      createTable({ config: { maxPlayers: 5, smallBlind: 10.5, bigBlind: 20 } })
    ).toThrow();
    expect(() =>
      createTable({
        config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20 },
        players: [{ id: 'p0', name: 'P0', stack: 100.5 }],
      })
    ).toThrow();
    expect(() =>
      distributePotPayout(200.5, ['a', 'b'], [
        {
          id: 'a',
          name: 'A',
          seatIndex: 0,
          isBot: false,
          stack: 0,
          currentBet: 0,
          totalCommitted: 100,
          status: 'all_in',
          holeCards: null,
          holeCardCount: 0,
          hasActedThisRound: true,
          canReopenBetting: true,
          isDealer: true,
          isSmallBlind: false,
          isBigBlind: false,
          rebuyCount: 0,
          squidCount: 0,
        },
        {
          id: 'b',
          name: 'B',
          seatIndex: 1,
          isBot: false,
          stack: 0,
          currentBet: 0,
          totalCommitted: 100,
          status: 'all_in',
          holeCards: null,
          holeCardCount: 0,
          hasActedThisRound: true,
          canReopenBetting: true,
          isDealer: false,
          isSmallBlind: true,
          isBigBlind: false,
          rebuyCount: 0,
          squidCount: 0,
        },
      ], 0, 5)
    ).toThrow();

    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 100 },
      players: [
        { id: 'p0', name: 'P0', seatIndex: 0, stack: 100 },
        { id: 'p1', name: 'P1', seatIndex: 1, stack: 100 },
      ],
    });
    state = startHand(state, createSeededRng(88));
    const actor = state.activePlayerId!;
    expect(() => applyAction(state, actor, { type: 'raise', amount: 40.25 })).toThrow();

    // Advance to flop and test fractional bet rejection
    state = applyAction(state, actor, { type: 'call' });
    state = applyAction(state, state.activePlayerId!, { type: 'check' });
    expect(state.phase).toBe('flop');
    expect(() => applyAction(state, state.activePlayerId!, { type: 'bet', amount: 20.5 })).toThrow();
    expect(totalChipsOnTable(state)).toBe(200);
    expect(Number.isSafeInteger(totalChipsOnTable(state))).toBe(true);
  });

  // CHANGED: Each entry point rejects an aggregate above the safe integer limit.
  it('rejects over-cap initial stacks and bot-filled tables', () => {
    const cap = Number.MAX_SAFE_INTEGER;
    expect.soft(() => createTable({
      players: [{ id: 'a', name: 'A', stack: cap }, { id: 'b', name: 'B', stack: cap }],
    })).toThrow(/Total table points/);
    expect(() => createTable({ config: { startingStack: cap }, fillBots: true }))
      .toThrow(/Total table points/);
  });

  it('rejects add and rebuy requests above the cap and accepts exactly the cap', () => {
    const cap = Number.MAX_SAFE_INTEGER;
    const state = createTable({
      players: [{ id: 'a', name: 'A', stack: cap - 1 }, { id: 'b', name: 'B', stack: 0 }],
    });
    expect.soft(() => addPlayer(state, { id: 'c', name: 'C', stack: 2 })).toThrow(/Total table points/);
    expect.soft(() => rebuyPlayer(state, 'b', 2)).toThrow(/Total table points/);
    expect(addPlayer(state, { id: 'c', name: 'C', stack: 1 }).players[2].stack).toBe(1);
    expect(rebuyPlayer(state, 'b', 1).players[1].stack).toBe(1);
    expect(state.players.map((p) => p.stack)).toEqual([cap - 1, 0]);
  });

  it('settles an all-in pot at the cap and releases paid commitments', () => {
    const cap = Number.MAX_SAFE_INTEGER;
    const smallerStack = Math.floor(cap / 2);
    let state = startHand(createTable({
      players: [
        { id: 'a', name: 'A', stack: cap - smallerStack },
        { id: 'b', name: 'B', stack: smallerStack },
      ],
    }), createSeededRng(90));
    state = applyAction(state, state.activePlayerId!, { type: 'all_in' });
    state = applyAction(state, state.activePlayerId!, { type: 'all_in' });
    state = submitRunItTwiceVote(state, 'a', 1);
    state = submitRunItTwiceVote(state, 'b', 1);

    expect(state.phase).toBe('showdown');
    expect(state.pots.reduce((sum, pot) => sum + pot.amount, 0)).toBe(cap);
    expect(state.players.reduce((sum, p) => sum + p.stack, 0)).toBe(cap);
    expect(state.players.every((p) => p.totalCommitted === 0)).toBe(true);
    expect(addPlayer(state, { id: 'c', name: 'C', stack: 0 }).players).toHaveLength(3);
  });

  it('allows adding a player between hands', () => {
    let state = createTable({ config: { maxPlayers: 5 } });
    state = addPlayer(state, { id: 'a', name: 'Alice' });
    state = addPlayer(state, { id: 'b', name: 'Bob' });
    expect(state.players).toHaveLength(2);
    state = startHand(state, createSeededRng(1));
    expect(() => addPlayer(state, { id: 'c', name: 'Charlie' })).toThrow();
  });

  it('maintains strict import boundary: src/engine has zero React, DOM, Chrome, or network imports', () => {
    const engineDir = path.resolve(__dirname, '..');
    const files = fs
      .readdirSync(engineDir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));

    expect(files.length).toBeGreaterThan(0);

    const forbiddenPatterns = [
      /from\s+['"]react['"]/,
      /from\s+['"]react-dom['"]/,
      /from\s+['"]zustand['"]/,
      /from\s+['"]trystero['"]/,
      /from\s+['"]lucide-react['"]/,
      /from\s+['"]\.\.\/(network|store|components)/,
      /\bwindow\b/,
      /\bdocument\b/,
      /\bchrome\./,
    ];

    for (const file of files) {
      const content = fs.readFileSync(path.join(engineDir, file), 'utf8');
      for (const pattern of forbiddenPatterns) {
        expect(content, `Forbidden dependency ${pattern} found in src/engine/${file}`).not.toMatch(
          pattern
        );
      }
    }
  });

  describe('Short Deck (6+) & Pure-TS Hand Evaluator', () => {
    const c = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });

    it('builds a 36-card deck with ranks 6..A and no 2/3/4/5 for short_deck', () => {
      expect(SHORT_DECK_RANKS).toEqual(['6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A']);
      const standardDeck = createDeck('standard');
      const shortDeck = createDeck('short_deck');
      expect(standardDeck).toHaveLength(52);
      expect(shortDeck).toHaveLength(36);
      expect(shortDeck.some((card) => ['2', '3', '4', '5'].includes(card.rank))).toBe(false);
    });

    it('enforces 3-9 maxPlayers for short_deck and 5-9 for standard', () => {
      expect(() => createTable({ config: { variant: 'short_deck', maxPlayers: 2 } })).toThrow();
      expect(() => createTable({ config: { variant: 'short_deck', maxPlayers: 10 } })).toThrow();
      const sd3 = createTable({ config: { variant: 'short_deck', maxPlayers: 3 }, fillBots: true });
      const sd9 = createTable({ config: { variant: 'short_deck', maxPlayers: 9 }, fillBots: true });
      expect(sd3.players).toHaveLength(3);
      expect(sd9.players).toHaveLength(9);
      expect(() => createTable({ config: { variant: 'standard', maxPlayers: 3 } })).toThrow();
    });

    it('recognizes A-6-7-8-9 as a valid straight in short_deck beating three of a kind and two pair', () => {
      const board = [c('6', 'spades'), c('7', 'hearts'), c('8', 'diamonds'), c('K', 'clubs'), c('K', 'spades')];
      const wheelStraight = evaluateBestHand([c('A', 'clubs'), c('9', 'hearts')], board, 'short_deck');
      const trips = evaluateBestHand([c('K', 'hearts'), c('Q', 'diamonds')], board, 'short_deck');
      const twoPair = evaluateBestHand([c('Q', 'spades'), c('Q', 'clubs')], board, 'short_deck');
      const tenHighStraight = evaluateBestHand([c('T', 'clubs'), c('9', 'spades')], board, 'short_deck');

      expect(wheelStraight.handName).toBe('Straight');
      expect(wheelStraight.score).toBeGreaterThan(trips.score);
      expect(wheelStraight.score).toBeGreaterThan(twoPair.score);
      expect(tenHighStraight.score).toBeGreaterThan(wheelStraight.score);
      expect(
        findWinningEvaluatedHands([
          { playerId: 'trips', evaluated: trips },
          { playerId: 'wheel', evaluated: wheelStraight },
        ])
      ).toEqual(['wheel']);
    });

    it('ranks Flush above Full House in short_deck and Full House above Flush in standard', () => {
      const board = [c('A', 'spades'), c('A', 'hearts'), c('K', 'spades'), c('9', 'spades'), c('7', 'diamonds')];
      const flushHole: [Card, Card] = [c('Q', 'spades'), c('J', 'spades')];
      const fullHouseHole: [Card, Card] = [c('A', 'diamonds'), c('K', 'clubs')];

      const sdFlush = evaluateBestHand(flushHole, board, 'short_deck');
      const sdFullHouse = evaluateBestHand(fullHouseHole, board, 'short_deck');
      expect(sdFlush.handName).toBe('Flush');
      expect(sdFullHouse.handName).toBe('Full House');
      expect(sdFlush.score).toBeGreaterThan(sdFullHouse.score);
      expect(
        findWinningEvaluatedHands([
          { playerId: 'fh', evaluated: sdFullHouse },
          { playerId: 'fl', evaluated: sdFlush },
        ])
      ).toEqual(['fl']);

      const stdFlush = evaluateBestHand(flushHole, board, 'standard');
      const stdFullHouse = evaluateBestHand(fullHouseHole, board, 'standard');
      expect(stdFullHouse.score).toBeGreaterThan(stdFlush.score);
      expect(
        findWinningEvaluatedHands([
          { playerId: 'fh', evaluated: stdFullHouse },
          { playerId: 'fl', evaluated: stdFlush },
        ])
      ).toEqual(['fh']);
    });

    it('matches evaluateCardsFast with evaluateBestHand across random 7-card deals in both variants', () => {
      const rng = createSeededRng(202506);
      for (const variant of ['standard', 'short_deck'] as const) {
        for (let i = 0; i < 60; i++) {
          const deck = createDeck(variant);
          // Fisher-Yates first 7
          for (let k = 0; k < 7; k++) {
            const j = k + Math.floor(rng() * (deck.length - k));
            const tmp = deck[k];
            deck[k] = deck[j];
            deck[j] = tmp;
          }
          const seven = deck.slice(0, 7);
          const fastScore = evaluateCardsFast(seven, variant);
          const best = evaluateBestHand([seven[0], seven[1]], seven.slice(2), variant);
          expect(fastScore).toBe(best.score);
        }
      }
    });

    it('runs a complete 3-player short_deck lifecycle (blinds, betting, showdown, rebuy)', () => {
      const rng = createSeededRng(606);
      let state = createTable({
        config: {
          variant: 'short_deck',
          maxPlayers: 3,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 100,
          rebuyAmount: 200,
        },
        players: [
          { id: 'p0', name: 'P0', seatIndex: 0, stack: 100 },
          { id: 'p1', name: 'P1', seatIndex: 1, stack: 100 },
          { id: 'p2', name: 'P2', seatIndex: 2, stack: 100 },
        ],
      });

      state = startHand(state, rng);
      expect(state.phase).toBe('preflop');
      expect(state.dealerSeatIndex).toBe(0);
      expect(state.smallBlindSeatIndex).toBe(1);
      expect(state.bigBlindSeatIndex).toBe(2);
      expect(state.activePlayerId).toBe('p0');
      expect(state.deck).toHaveLength(36 - 6);

      // Force p0 to bust against p1 on showdown
      state.deck = [
        c('A', 'spades'),
        c('K', 'spades'),
        c('Q', 'spades'),
        c('7', 'clubs'),
        c('8', 'diamonds'),
      ];
      state.players[0].holeCards = [c('6', 'hearts'), c('7', 'diamonds')];
      state.players[1].holeCards = [c('J', 'spades'), c('T', 'spades')]; // Royal Flush!
      state.players[2].holeCards = [c('A', 'hearts'), c('A', 'clubs')];

      state = applyAction(state, 'p0', { type: 'all_in' });
      state = applyAction(state, 'p1', { type: 'call' });
      state = applyAction(state, 'p2', { type: 'fold' });

      expect(state.phase).toBe('showdown');
      expect(state.showdownResult!.handResults.find((h) => h.playerId === 'p1')?.handName).toBe(
        'Royal Flush'
      );
      expect(state.players.find((p) => p.id === 'p0')?.status).toBe('busted');
      expect(state.players.reduce((s, p) => s + p.stack, 0)).toBe(300);

      state = rebuyPlayer(state, 'p0');
      expect(state.players.find((p) => p.id === 'p0')?.stack).toBe(200);
      state = startHand(state, rng);
      expect(state.handNumber).toBe(2);
      expect(state.dealerSeatIndex).toBe(1);
    });
  });

  describe('Tournament Mode, Blind Escalation & Legendary Pro Bots', () => {
    it('assigns 8 unique legendary poker pro names and styles on a 9-player table by default', () => {
      const table = createTable({
        config: { maxPlayers: 9, mode: 'tournament', startingStack: 5000 },
        players: [{ id: 'hero', name: 'Hero', seatIndex: 0, isBot: false }],
        fillBots: true,
      });

      expect(table.players).toHaveLength(9);
      const bots = table.players.filter((p) => p.isBot);
      expect(bots).toHaveLength(8);

      const expectedNames = LEGENDARY_BOT_PROFILES.map((p) => p.name);
      expect(bots.map((b) => b.name)).toEqual(expectedNames);
      expect(new Set(bots.map((b) => b.name)).size).toBe(8);
      for (let i = 0; i < bots.length; i++) {
        expect(bots[i].botStyle).toBe(LEGENDARY_BOT_PROFILES[i].style);
      }

      // Skips a pro name already claimed by a human seat and preserves explicit botPrefix compatibility
      const collisionTable = createTable({
        config: { maxPlayers: 5 },
        players: [{ id: 'hero', name: 'Phil Ivey', seatIndex: 0, isBot: false }],
        fillBots: true,
      });
      const collisionBotNames = collisionTable.players.filter((p) => p.isBot).map((p) => p.name);
      expect(collisionBotNames).not.toContain('Phil Ivey');
      expect(new Set(collisionBotNames).size).toBe(4);

      const prefixed = createTable({
        config: { maxPlayers: 5 },
        fillBots: true,
        botPrefix: 'CustomBot',
      });
      expect(prefixed.players.map((p) => p.name)).toEqual([
        'CustomBot 1',
        'CustomBot 2',
        'CustomBot 3',
        'CustomBot 4',
        'CustomBot 5',
      ]);
    });

    it('escalates blinds deterministically every 10 hands in tournament mode (Lv.1 -> Lv.2 -> Lv.3 -> Lv.4)', () => {
      const rng = createSeededRng(202612);
      let state = createTable({
        config: {
          mode: 'tournament',
          maxPlayers: 5,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 50000,
          blindIntervalHands: 10,
        },
        fillBots: true,
      });

      expect(BLIND_LEVEL_MULTIPLIERS.slice(0, 4)).toEqual([1, 2, 3, 5]);
      expect(state.blindLevel).toBe(1);
      expect(state.handsUntilNextBlind).toBe(10);

      for (let hand = 1; hand <= 31; hand++) {
        state = startHand(state, rng);
        expect(state.handNumber).toBe(hand);

        if (hand <= 10) {
          expect(state.blindLevel).toBe(1);
          expect(state.config.smallBlind).toBe(10);
          expect(state.config.bigBlind).toBe(20);
          expect(state.handsUntilNextBlind).toBe(10 - (hand - 1));
        } else if (hand <= 20) {
          expect(state.blindLevel).toBe(2);
          expect(state.config.smallBlind).toBe(20);
          expect(state.config.bigBlind).toBe(40);
          expect(state.handsUntilNextBlind).toBe(10 - ((hand - 1) % 10));
        } else if (hand <= 30) {
          expect(state.blindLevel).toBe(3);
          expect(state.config.smallBlind).toBe(30);
          expect(state.config.bigBlind).toBe(60);
          expect(state.handsUntilNextBlind).toBe(10 - ((hand - 1) % 10));
        } else {
          expect(state.blindLevel).toBe(4);
          expect(state.config.smallBlind).toBe(50);
          expect(state.config.bigBlind).toBe(100);
          expect(state.handsUntilNextBlind).toBe(10);
        }

        // Verify big blind actually posted the escalated big blind
        const bb = state.players.find((p) => p.isBigBlind)!;
        expect(bb.currentBet).toBe(state.config.bigBlind);

        // Quick fold to settle hand cleanly without busting players
        while (state.phase !== 'showdown' && state.activePlayerId) {
          state = applyAction(state, state.activePlayerId, { type: 'fold' });
        }
      }
    });

    it('enforces tournament freezeout: rejects rebuy, detects sole survivor winner, and blocks further hands', () => {
      const c = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
      let state = createTable({
        config: {
          variant: 'short_deck',
          mode: 'tournament',
          maxPlayers: 3,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 100,
          rebuyAmount: 100,
        },
        players: [
          { id: 'p0', name: 'Hero', seatIndex: 0, stack: 100 },
          { id: 'p1', name: 'Phil Ivey', seatIndex: 1, stack: 100 },
          { id: 'p2', name: 'Tom Dwan', seatIndex: 2, stack: 100 },
        ],
      });

      state = startHand(state, createSeededRng(701));
      state.deck = [
        c('A', 'spades'),
        c('K', 'spades'),
        c('Q', 'spades'),
        c('7', 'clubs'),
        c('8', 'diamonds'),
      ];
      state.players[0].holeCards = [c('J', 'spades'), c('T', 'spades')]; // Royal Flush!
      state.players[1].holeCards = [c('6', 'hearts'), c('7', 'diamonds')];
      state.players[2].holeCards = [c('9', 'hearts'), c('8', 'clubs')];

      // Everyone all-in on hand 1 -> p0 eliminates both p1 and p2
      state = applyAction(state, 'p0', { type: 'all_in' });
      state = applyAction(state, 'p1', { type: 'call' });
      state = applyAction(state, 'p2', { type: 'call' });

      expect(state.phase).toBe('showdown');
      expect(getEliminatedCount(state)).toBe(2);
      expect(state.tournamentWinnerId).toBe('p0');

      // Freezeout rejects rebuy in tournament mode
      expect(() => rebuyPlayer(state, 'p1')).toThrow(/tournament/i);

      // Concluded tournament blocks starting another hand
      expect(() => startHand(state, createSeededRng(702))).toThrow(/concluded/i);
    });

    it('caps blinds atomically near MAX_TOTAL_TABLE_POINTS without inverting smallBlind > bigBlind at Lv.4', () => {
      const rng = createSeededRng(4242);
      const table = createTable({
        config: {
          variant: 'short_deck',
          mode: 'tournament',
          maxPlayers: 3,
          smallBlind: 1_500_000_000_000_000,
          bigBlind: 2_000_000_000_000_000,
          startingStack: 3_000_000_000_000_000,
          blindIntervalHands: 10,
        },
        fillBots: true,
      });

      // Jump directly to hand 31 (Lv.4, multiplier = 5):
      // rawSmall = 7.5e15 (safe int), rawBig = 1e16 (> MAX_SAFE_INTEGER)
      const lv4State = startHand({ ...table, handNumber: 30 }, rng);

      expect(lv4State.handNumber).toBe(31);
      expect(lv4State.blindLevel).toBe(4);
      expect(Number.isSafeInteger(lv4State.config.smallBlind)).toBe(true);
      expect(Number.isSafeInteger(lv4State.config.bigBlind)).toBe(true);
      expect(lv4State.config.smallBlind).toBeGreaterThan(0);
      expect(lv4State.config.bigBlind).toBeGreaterThanOrEqual(lv4State.config.smallBlind);
      expect(lv4State.config.bigBlind).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);

      const snapshot = sanitizeStateForPlayer(lv4State, lv4State.players[0].id);
      expect(
        isProtocolMessage({
          type: 'STATE_SNAPSHOT',
          viewerPlayerId: lv4State.players[0].id,
          state: snapshot,
          sentAt: 100,
        })
      ).toBe(true);
    });

    it('maintains play-money compliance with zero currency symbols in engine, network, and store', () => {
      const srcRoot = path.resolve(__dirname, '../..');
      for (const dir of ['engine', 'network', 'store']) {
        const dirPath = path.join(srcRoot, dir);
        const files = fs
          .readdirSync(dirPath)
          .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
        for (const file of files) {
          const content = fs.readFileSync(path.join(dirPath, file), 'utf8');
          const withoutTemplateExpr = content.replace(/\$\{/g, '');
          expect(withoutTemplateExpr, `Currency symbol in ${dir}/${file}`).not.toMatch(/[$¥]/);
        }
      }
    });
  });

  describe('Squid Game (Stand-Up) Mode', () => {
    it('awards squids to main-pot winners, settles 2*BB when 1 zero-squid player remains, conserves chips, and resets for next round', () => {
      const rng = createSeededRng(404);
      let state = createTable({
        config: {
          variant: 'short_deck',
          mode: 'cash',
          maxPlayers: 3,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 1000,
          squidGameEnabled: true,
        },
        players: [
          { id: 'p0', name: 'Alice', seatIndex: 0, stack: 1000 },
          { id: 'p1', name: 'Bob', seatIndex: 1, stack: 1000 },
          { id: 'p2', name: 'Carol', seatIndex: 2, stack: 1000 },
        ],
      });

      expect(state.squidRound).toBe(1);
      expect(state.lastSquidSettlement).toBeNull();
      expect(state.players.every((p) => p.squidCount === 0)).toBe(true);

      // Hand 1: Everyone folds to p0 (BTN) after p0 raises -> p0 earns 1 squid
      state = startHand(state, rng);
      expect(state.activePlayerId).toBe('p0');
      state = applyAction(state, 'p0', { type: 'raise', amount: 60 });
      state = applyAction(state, 'p1', { type: 'fold' });
      state = applyAction(state, 'p2', { type: 'fold' });

      expect(state.phase).toBe('showdown');
      expect(state.players.find((p) => p.id === 'p0')!.squidCount).toBe(1);
      expect(state.players.find((p) => p.id === 'p1')!.squidCount).toBe(0);
      expect(state.players.find((p) => p.id === 'p2')!.squidCount).toBe(0);
      expect(state.lastSquidSettlement).toBeNull();
      expect(state.squidRound).toBe(1);

      // Hand 2: p1 (now BTN) raises, p2 folds, p0 folds -> p1 earns 1 squid; p2 is sole 0-squid loser!
      state = startHand(state, rng);
      expect(state.lastSquidSettlement).toBeNull();
      expect(state.activePlayerId).toBe('p1');
      const p0StackBefore = state.players.find((p) => p.id === 'p0')!.stack;
      const p1StackBefore = state.players.find((p) => p.id === 'p1')!.stack;
      const p2StackBefore = state.players.find((p) => p.id === 'p2')!.stack;
      // In Hand 2: p1 is dealer/BTN, p2 is SB(10), p0 is BB(20)
      expect(p0StackBefore + p1StackBefore + p2StackBefore + 30).toBe(3000);

      state = applyAction(state, 'p1', { type: 'raise', amount: 60 });
      state = applyAction(state, 'p2', { type: 'fold' });
      state = applyAction(state, 'p0', { type: 'fold' });

      expect(state.phase).toBe('showdown');
      // p1 won 30 dead blinds (net +30), then squid settlement: p2 pays 2*20=40 each to p0 and p1 (80 total)
      expect(state.lastSquidSettlement).toEqual({
        round: 1,
        loserId: 'p2',
        loserName: 'Carol',
        penaltyPerWinner: 40,
        payouts: { p0: 40, p1: 40 },
        totalPaid: 80,
      });
      expect(state.squidRound).toBe(2);
      expect(state.players.every((p) => p.squidCount === 0)).toBe(true);
      expect(state.players.find((p) => p.id === 'p0')!.stack).toBe(p0StackBefore + 40);
      expect(state.players.find((p) => p.id === 'p1')!.stack).toBe(p1StackBefore + 30 + 40);
      expect(state.players.find((p) => p.id === 'p2')!.stack).toBe(p2StackBefore - 80);
      expect(state.players.reduce((s, p) => s + p.stack, 0)).toBe(3000);

      // Hand 3 clears lastSquidSettlement
      state = startHand(state, rng);
      expect(state.lastSquidSettlement).toBeNull();
      expect(state.squidRound).toBe(2);
    });

    it('settles short-stack squid loser with exact clockwise odd-chip conservation and marks busted', () => {
      const c = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
      let state = createTable({
        config: {
          variant: 'standard',
          mode: 'cash',
          maxPlayers: 5,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 1000,
          squidGameEnabled: true,
        },
        players: [
          { id: 'p0', name: 'P0', seatIndex: 0, stack: 1000 },
          { id: 'p1', name: 'P1', seatIndex: 1, stack: 1000 },
          { id: 'p2', name: 'P2', seatIndex: 2, stack: 1000 },
          { id: 'p3', name: 'P3', seatIndex: 3, stack: 1000 },
          { id: 'loser', name: 'ShortLoser', seatIndex: 4, stack: 25 },
        ],
      });

      // Pre-seed 3 players with squids, leaving p3 and loser at 0 squids
      state.players[0].squidCount = 1;
      state.players[1].squidCount = 1;
      state.players[2].squidCount = 1;

      state = startHand(state, createSeededRng(99));
      // Seat 0=D, Seat 1=SB(10), Seat 2=BB(20), Seat 3=UTG(p3), Seat 4=CO(loser)
      // Give p3 Royal Flush so p3 wins main pot and becomes the 4th safe player, leaving loser (25 chips) to pay 4 winners!
      state.deck = [
        c('A', 'spades'),
        c('K', 'spades'),
        c('Q', 'spades'),
        c('2', 'clubs'),
        c('3', 'diamonds'),
      ];
      state.players[3].holeCards = [c('J', 'spades'), c('T', 'spades')];
      state.players[1].holeCards = [c('4', 'hearts'), c('5', 'clubs')];
      state.players[2].holeCards = [c('6', 'hearts'), c('7', 'clubs')];

      // p3 raises, loser folds (keeps 25 chips), p0 folds, p1 folds, p2 folds -> p3 wins by fold!
      state = applyAction(state, 'p3', { type: 'raise', amount: 60 });
      state = applyAction(state, 'loser', { type: 'fold' });
      state = applyAction(state, 'p0', { type: 'fold' });
      state = applyAction(state, 'p1', { type: 'fold' });
      state = applyAction(state, 'p2', { type: 'fold' });

      expect(state.phase).toBe('showdown');
      // 25 chips distributed to 4 safe players clockwise from dealer (seat 0):
      // Order left of seat 0: p1 (seat 1) -> 7, p2 (seat 2) -> 6, p3 (seat 3) -> 6, p0 (seat 0) -> 6
      expect(state.lastSquidSettlement).toEqual({
        round: 1,
        loserId: 'loser',
        loserName: 'ShortLoser',
        penaltyPerWinner: 40,
        payouts: {
          p1: 7,
          p2: 6,
          p3: 6,
          p0: 6,
        },
        totalPaid: 25,
      });
      const bustedLoser = state.players.find((p) => p.id === 'loser')!;
      expect(bustedLoser.stack).toBe(0);
      expect(bustedLoser.status).toBe('busted');
      expect(state.players.reduce((s, p) => s + p.stack, 0)).toBe(4025);
      expect(state.squidRound).toBe(2);
      expect(state.players.every((p) => p.squidCount === 0)).toBe(true);
    });

    it('immediately declares tournamentWinnerId when squid penalty busts the final opponent in tournament mode', () => {
      let state = createTable({
        config: {
          variant: 'short_deck',
          mode: 'tournament',
          maxPlayers: 3,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 1000,
          squidGameEnabled: true,
        },
        players: [
          { id: 'p0', name: 'Hero', seatIndex: 0, stack: 1000 },
          { id: 'p1', name: 'Shorty', seatIndex: 1, stack: 40 },
          { id: 'p2', name: 'Busted', seatIndex: 2, stack: 0 },
        ],
      });

      state = startHand(state, createSeededRng(501));
      // Heads-up between p0 (D/SB=10) and p1 (BB=20, remaining stack 20)
      // p0 raises, p1 folds -> p0 wins pot (p0 gets 1 squid), p1 still has 20 chips left before squid settlement.
      // Penalty per winner is 2*20 = 40 > p1's 20 chips -> squid settlement busts p1!
      state = applyAction(state, 'p0', { type: 'raise', amount: 40 });
      state = applyAction(state, 'p1', { type: 'fold' });

      expect(state.phase).toBe('showdown');
      expect(state.lastSquidSettlement).toEqual({
        round: 1,
        loserId: 'p1',
        loserName: 'Shorty',
        penaltyPerWinner: 40,
        payouts: { p0: 20 },
        totalPaid: 20,
      });
      expect(state.players.find((p) => p.id === 'p1')!.stack).toBe(0);
      expect(state.players.find((p) => p.id === 'p1')!.status).toBe('busted');
      expect(state.players.find((p) => p.id === 'p0')!.stack).toBe(1040);
      expect(state.tournamentWinnerId).toBe('p0');
    });

    it('resets squid round cleanly when the last zero-squid player busts during the hand itself', () => {
      const c = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
      let state = createTable({
        config: {
          variant: 'short_deck',
          mode: 'cash',
          maxPlayers: 4,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 1000,
          squidGameEnabled: true,
        },
        players: [
          { id: 'p0', name: 'P0', seatIndex: 0, stack: 1000 },
          { id: 'p1', name: 'P1', seatIndex: 1, stack: 1000 },
          { id: 'p2', name: 'P2', seatIndex: 2, stack: 500 },
          { id: 'p3', name: 'P3', seatIndex: 3, stack: 60 },
        ],
      });

      state.players[0].squidCount = 1;
      state.players[1].squidCount = 1;

      state = startHand(state, createSeededRng(612));
      state.deck = [
        c('A', 'spades'),
        c('K', 'spades'),
        c('Q', 'spades'),
        c('7', 'clubs'),
        c('8', 'diamonds'),
      ];
      state.players[2].holeCards = [c('J', 'spades'), c('T', 'spades')]; // Royal Flush
      state.players[3].holeCards = [c('6', 'hearts'), c('7', 'diamonds')];

      // p3 (UTG, 60) goes all-in, p0 folds, p1 folds, p2 (BB) calls -> p2 wins, p3 busts
      state = applyAction(state, 'p3', { type: 'all_in' });
      state = applyAction(state, 'p0', { type: 'fold' });
      state = applyAction(state, 'p1', { type: 'fold' });
      state = applyAction(state, 'p2', { type: 'call' });

      expect(state.phase).toBe('showdown');
      expect(state.players.find((p) => p.id === 'p3')!.status).toBe('busted');
      expect(state.lastSquidSettlement).toBeNull();
      expect(state.squidRound).toBe(2);
      expect(state.players.every((p) => p.squidCount === 0)).toBe(true);
    });
  });

  describe('V6 PokerNow Suite: Show/Muck, Rabbit Hunt, and Run It Twice', () => {
    it('supports revealWinningCards only for fold-win pot winners and resets on next hand', () => {
      let state = createTable({
        config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
        fillBots: true,
      });
      state = startHand(state, createSeededRng(701));

      // Mid-hand reveal is rejected
      const raiser = state.activePlayerId!;
      expect(() => revealWinningCards(state, raiser)).toThrow(/fold-win/i);

      state = applyAction(state, raiser, { type: 'raise', amount: 60 });
      while (state.phase !== 'showdown' && state.activePlayerId) {
        state = applyAction(state, state.activePlayerId, { type: 'fold' });
      }

      expect(state.phase).toBe('showdown');
      expect(state.showdownResult?.endedByFold).toBe(true);

      // Non-winner cannot reveal
      const loser = state.players.find((p) => p.id !== raiser)!;
      expect(() => revealWinningCards(state, loser.id)).toThrow(/did not win/i);

      // Winner reveals idempotently
      const revealed = revealWinningCards(state, raiser);
      expect(revealed.revealedPlayerIds).toEqual([raiser]);
      expect(revealWinningCards(revealed, raiser)).toBe(revealed);

      // Next hand clears revealedPlayerIds
      const nextHand = startHand(revealed, createSeededRng(702));
      expect(nextHand.revealedPlayerIds).toEqual([]);
    });

    it('peeks exact remaining community cards via rabbitHunt on fold-win without altering communityCards', () => {
      let state = createTable({
        config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
        fillBots: true,
      });
      state = startHand(state, createSeededRng(801));

      // Mid-hand rejected
      expect(() => rabbitHunt(state)).toThrow(/fold-win/i);

      // Fold preflop (0 community cards -> peeks 5)
      const preflopRaiser = state.activePlayerId!;
      state = applyAction(state, preflopRaiser, { type: 'raise', amount: 60 });
      while (state.phase !== 'showdown' && state.activePlayerId) {
        state = applyAction(state, state.activePlayerId, { type: 'fold' });
      }
      expect(state.communityCards).toHaveLength(0);
      const expectedFive = state.deck.slice(0, 5);
      const huntedPreflop = rabbitHunt(state);
      expect(huntedPreflop.rabbitCards).toEqual(expectedFive);
      expect(huntedPreflop.communityCards).toEqual([]);
      expect(huntedPreflop.deck).toEqual(state.deck);
      expect(rabbitHunt(huntedPreflop)).toBe(huntedPreflop);

      // Next hand clears rabbitCards; test flop fold (3 community cards -> peeks 2)
      state = startHand(huntedPreflop, createSeededRng(802));
      expect(state.rabbitCards).toEqual([]);
      while (state.phase === 'preflop' && state.activePlayerId) {
        const legal = getLegalActions(state, state.activePlayerId);
        state = applyAction(
          state,
          state.activePlayerId,
          legal.canCheck ? { type: 'check' } : { type: 'call' }
        );
      }
      expect(state.phase).toBe('flop');
      expect(state.communityCards).toHaveLength(3);
      const flopBettor = state.activePlayerId!;
      state = applyAction(state, flopBettor, { type: 'bet', amount: 40 });
      while (state.phase !== 'showdown' && state.activePlayerId) {
        state = applyAction(state, state.activePlayerId, { type: 'fold' });
      }
      const expectedTwo = state.deck.slice(0, 2);
      const huntedFlop = rabbitHunt(state);
      expect(huntedFlop.rabbitCards).toEqual(expectedTwo);
      expect(huntedFlop.communityCards).toHaveLength(3);
    });

    it('runs two boards with odd-chip conservation in Standard and Short Deck 6+ with Squid Game', () => {
      const c = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });

      // 1. Standard Holdem odd pot (101 chips: p0 all-in 45 + p1 calls 45 + SB dead 10? Wait: p0=50, p1=51? Let's make pot=101)
      let std = createTable({
        config: {
          variant: 'standard',
          mode: 'cash',
          maxPlayers: 5,
          smallBlind: 1,
          bigBlind: 2,
          startingStack: 100,
          runItTwiceEnabled: true,
        },
        players: [
          { id: 'p0', name: 'P0', seatIndex: 0, stack: 50 },
          { id: 'p1', name: 'P1', seatIndex: 1, stack: 100 }, // SB=1
          { id: 'p2', name: 'P2', seatIndex: 2, stack: 100 }, // BB=2
          { id: 'p3', name: 'P3', seatIndex: 3, stack: 100 }, // UTG
          { id: 'p4', name: 'P4', seatIndex: 4, stack: 100 }, // CO
        ],
      });
      std = startHand(std, createSeededRng(901));
      // p0 has AA, p3 has KK.
      // Board 1: K on turn -> p3 wins Board 1 (51 chips); Board 2: clean -> p0 wins Board 2 (50 chips)!
      std.players[0].holeCards = [c('A', 'spades'), c('A', 'hearts')];
      std.players[3].holeCards = [c('K', 'spades'), c('K', 'hearts')];
      const board1Cards = [
        c('2', 'clubs'),
        c('7', 'diamonds'),
        c('9', 'hearts'),
        c('K', 'diamonds'),
        c('4', 'clubs'),
      ];
      const board2Cards = [
        c('3', 'clubs'),
        c('8', 'diamonds'),
        c('J', 'hearts'),
        c('Q', 'clubs'),
        c('5', 'spades'),
      ];
      std.deck = [...board1Cards, ...board2Cards, c('6', 'spades')];

      // p3 raises to 50, p4 folds, p0 calls all-in 50, p1 (SB=1) folds -> dead 1, p2 (BB=2) folds -> dead 2 => pot = 50+50+1+2 = 103 (odd!)
      std = applyAction(std, 'p3', { type: 'raise', amount: 50 });
      std = applyAction(std, 'p4', { type: 'fold' });
      std = applyAction(std, 'p0', { type: 'all_in' });
      std = applyAction(std, 'p1', { type: 'fold' });
      std = applyAction(std, 'p2', { type: 'fold' });
      expect(std.runItTwicePrompt?.eligiblePlayerIds).toEqual(['p0', 'p3']);
      std = submitRunItTwiceVote(std, 'p0', 2);
      std = submitRunItTwiceVote(std, 'p3', 2);

      expect(std.phase).toBe('showdown');
      expect(std.communityCards).toEqual(board1Cards);
      expect(std.secondBoard).toEqual(board2Cards);
      expect(std.showdownResult?.totalPayouts).toEqual({ p3: 52 }); // ceil(103/2) = 52
      expect(std.secondShowdownResult?.totalPayouts).toEqual({ p0: 51 }); // floor(103/2) = 51
      expect(std.players.reduce((sum, p) => sum + p.stack, 0)).toBe(450);

      // Next hand clears secondBoard & secondShowdownResult
      const nextStd = startHand(std, createSeededRng(902));
      expect(nextStd.secondBoard).toBeNull();
      expect(nextStd.secondShowdownResult).toBeNull();

      // 2. Short Deck 6+ on flop all-in + Squid Game (different winners across Board 1 & Board 2 each get +1 squid)
      let sd = createTable({
        config: {
          variant: 'short_deck',
          mode: 'cash',
          maxPlayers: 3,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 100,
          squidGameEnabled: true,
          runItTwiceEnabled: true,
        },
        players: [
          { id: 's0', name: 'S0', seatIndex: 0, stack: 100 },
          { id: 's1', name: 'S1', seatIndex: 1, stack: 100 },
          { id: 's2', name: 'S2', seatIndex: 2, stack: 100 },
        ],
      });
      sd = startHand(sd, createSeededRng(903));
      sd.players[0].holeCards = [c('A', 'spades'), c('A', 'hearts')];
      sd.players[1].holeCards = [c('K', 'spades'), c('K', 'hearts')];
      const flop = [c('6', 'clubs'), c('8', 'diamonds'), c('T', 'hearts')];
      const b1TurnRiver = [c('K', 'diamonds'), c('7', 'clubs')]; // s1 hits trip Kings
      const b2TurnRiver = [c('9', 'spades'), c('J', 'clubs')]; // s0 holds AA
      sd.deck = [...flop, ...b1TurnRiver, ...b2TurnRiver];

      // Preflop: s0 (D) calls 20, s1 (SB) calls 20, s2 (BB) checks
      sd = applyAction(sd, 's0', { type: 'call' });
      sd = applyAction(sd, 's1', { type: 'call' });
      sd = applyAction(sd, 's2', { type: 'check' });
      expect(sd.phase).toBe('flop');

      // Flop: s1 all-in 80, s2 folds, s0 calls 80 (pot = 220)
      sd = applyAction(sd, 's1', { type: 'all_in' });
      sd = applyAction(sd, 's2', { type: 'fold' });
      sd = applyAction(sd, 's0', { type: 'call' });
      sd = submitRunItTwiceVote(sd, 's0', 2);
      sd = submitRunItTwiceVote(sd, 's1', 2);

      expect(sd.phase).toBe('showdown');
      expect(sd.communityCards).toEqual([...flop, ...b1TurnRiver]);
      expect(sd.secondBoard).toEqual([...flop, ...b2TurnRiver]);
      expect(sd.showdownResult?.totalPayouts).toEqual({ s1: 110 });
      expect(sd.secondShowdownResult?.totalPayouts).toEqual({ s0: 110 });
      expect(sd.players.reduce((sum, p) => sum + p.stack, 0)).toBe(300);
      // Squid Game: s0 and s1 each won a main pot -> each earns +1 squid, s2 loses squid settlement immediately!
      expect(sd.lastSquidSettlement).toMatchObject({
        round: 1,
        loserId: 's2',
        totalPaid: 80,
      });
    });

    it('enforces unanimous Run It Twice consent rules across preflop/flop/turn/river and AI-vs-AI', () => {
      const setupHeadsUp = (seed: number) => {
        const table = createTable({
          config: { variant: 'short_deck', mode: 'cash', maxPlayers: 3, smallBlind: 10, bigBlind: 20, startingStack: 100 },
          players: [
            { id: 'h', name: 'Human', seatIndex: 0, isBot: false, stack: 100 },
            { id: 'b1', name: 'Bot1', seatIndex: 1, isBot: true, stack: 100 },
            { id: 'b2', name: 'Bot2', seatIndex: 2, isBot: true, stack: 100 },
          ],
        });
        return startHand(table, createSeededRng(seed));
      };

      // 1. Human votes 2 + AI votes 1 -> runs once (resolvedRuns === 1, secondBoard === null)
      let s1 = setupHeadsUp(910);
      s1 = applyAction(s1, 'h', { type: 'all_in' });
      s1 = applyAction(s1, 'b1', { type: 'fold' });
      s1 = applyAction(s1, 'b2', { type: 'call' });
      expect(s1.phase).toBe('preflop');
      expect(s1.runItTwicePrompt).toEqual({
        eligiblePlayerIds: ['h', 'b2'],
        votes: {},
      });
      s1 = submitRunItTwiceVote(s1, 'h', 2);
      expect(s1.phase).toBe('preflop'); // waits for b2
      s1 = submitRunItTwiceVote(s1, 'b2', 1);
      expect(s1.phase).toBe('showdown');
      expect(s1.runItTwicePrompt?.resolvedRuns).toBe(1);
      expect(s1.secondBoard).toBeNull();

      // 2. AI-vs-AI with one 1 -> runs once; AI-vs-AI all 2 -> runs twice
      let s2 = setupHeadsUp(911);
      s2 = applyAction(s2, 'h', { type: 'fold' });
      s2 = applyAction(s2, 'b1', { type: 'all_in' });
      s2 = applyAction(s2, 'b2', { type: 'call' });
      expect(s2.runItTwicePrompt?.eligiblePlayerIds).toEqual(['b1', 'b2']);
      const s2Once = submitRunItTwiceVote(submitRunItTwiceVote(s2, 'b1', 2), 'b2', 1);
      expect(s2Once.phase).toBe('showdown');
      expect(s2Once.runItTwicePrompt?.resolvedRuns).toBe(1);
      expect(s2Once.secondBoard).toBeNull();

      const s2Twice = submitRunItTwiceVote(submitRunItTwiceVote(s2, 'b1', 2), 'b2', 2);
      expect(s2Twice.phase).toBe('showdown');
      expect(s2Twice.runItTwicePrompt?.resolvedRuns).toBe(2);
      expect(s2Twice.secondBoard).toHaveLength(5);

      // 3. Turn all-in triggers prompt; River all-in (board.length === 5) skips prompt
      let sTurn = setupHeadsUp(912);
      sTurn = applyAction(sTurn, 'h', { type: 'call' });
      sTurn = applyAction(sTurn, 'b1', { type: 'call' });
      sTurn = applyAction(sTurn, 'b2', { type: 'check' });
      // Flop
      sTurn = applyAction(sTurn, 'b1', { type: 'check' });
      sTurn = applyAction(sTurn, 'b2', { type: 'check' });
      sTurn = applyAction(sTurn, 'h', { type: 'check' });
      expect(sTurn.phase).toBe('turn');
      expect(sTurn.communityCards).toHaveLength(4);
      const sTurnAllIn = applyAction(
        applyAction(applyAction(sTurn, 'b1', { type: 'all_in' }), 'b2', { type: 'fold' }),
        'h',
        { type: 'call' }
      );
      expect(sTurnAllIn.phase).toBe('turn');
      expect(sTurnAllIn.runItTwicePrompt?.eligiblePlayerIds).toEqual(['h', 'b1']);

      // Continue to River and go all-in on River -> skips prompt
      let sRiver = applyAction(sTurn, 'b1', { type: 'check' });
      sRiver = applyAction(sRiver, 'b2', { type: 'check' });
      sRiver = applyAction(sRiver, 'h', { type: 'check' });
      expect(sRiver.phase).toBe('river');
      expect(sRiver.communityCards).toHaveLength(5);
      sRiver = applyAction(sRiver, 'b1', { type: 'all_in' });
      sRiver = applyAction(sRiver, 'b2', { type: 'fold' });
      sRiver = applyAction(sRiver, 'h', { type: 'call' });
      expect(sRiver.phase).toBe('showdown');
      expect(sRiver.runItTwicePrompt).toBeNull();
      expect(sRiver.secondBoard).toBeNull();
    });
  });
});
