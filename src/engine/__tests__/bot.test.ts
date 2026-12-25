import { describe, expect, it } from 'vitest';
import {
  applyAction,
  chooseBotAction,
  chooseBotRunItTwiceVote,
  computeOpponentModel,
  createTable,
  decideBotAction,
  getBotThinkingDelayMs,
  getCoachAdvice,
  getLegalActions,
  rebuyPlayer,
  startHand,
  submitRunItTwiceVote,
} from '../index';
import type { BotStyle, Card, Rng } from '../types';

function createSeededRng(seed: number): Rng {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe('Bot AI Engine', () => {
  it('returns thinking delays strictly within 600-1400ms across all styles', () => {
    const rng = createSeededRng(101);
    const styles: BotStyle[] = ['tight-aggressive', 'loose-passive', 'balanced'];
    for (const style of styles) {
      for (let i = 0; i < 30; i++) {
        const delay = getBotThinkingDelayMs(style, rng);
        expect(delay).toBeGreaterThanOrEqual(600);
        expect(delay).toBeLessThanOrEqual(1400);
      }
    }
  });

  it('produces valid legal actions for all 3 bot styles across multi-hand simulations', () => {
    const rng = createSeededRng(2026);
    let state = createTable({
      config: { maxPlayers: 6, smallBlind: 10, bigBlind: 20, startingStack: 1000, rebuyAmount: 1000 },
      players: [
        { id: 'tag-1', name: 'TAG 1', isBot: true, botStyle: 'tight-aggressive' },
        { id: 'lp-1', name: 'LP 1', isBot: true, botStyle: 'loose-passive' },
        { id: 'bal-1', name: 'BAL 1', isBot: true, botStyle: 'balanced' },
        { id: 'tag-2', name: 'TAG 2', isBot: true, botStyle: 'tight-aggressive' },
        { id: 'lp-2', name: 'LP 2', isBot: true, botStyle: 'loose-passive' },
        { id: 'bal-2', name: 'BAL 2', isBot: true, botStyle: 'balanced' },
      ],
    });

    let totalRebuys = 0;

    for (let hand = 0; hand < 12; hand++) {
      for (const p of state.players) {
        if (p.stack === 0) {
          state = rebuyPlayer(state, p.id);
          totalRebuys += state.config.rebuyAmount;
        }
      }

      state = startHand(state, rng);
      let safetySteps = 0;

      while (state.phase !== 'showdown') {
        safetySteps++;
        expect(safetySteps).toBeLessThan(200);
        const ritPrompt = state.runItTwicePrompt;
        if (ritPrompt && ritPrompt.resolvedRuns === undefined) {
          for (const id of ritPrompt.eligiblePlayerIds) {
            if (ritPrompt.votes[id] === undefined) {
              state = submitRunItTwiceVote(state, id, 1);
            }
          }
          continue;
        }
        if (!state.activePlayerId) break;

        const actorId = state.activePlayerId;
        const legal = getLegalActions(state, actorId);
        const action = chooseBotAction(state, actorId, rng);

        expect(legal.allowedActions).toContain(action.type);
        expect(() => {
          state = applyAction(state, actorId, action);
        }).not.toThrow();
      }

      expect(state.phase).toBe('showdown');
      const totalChips = state.players.reduce((sum, p) => sum + p.stack, 0);
      expect(totalChips).toBe(6000 + totalRebuys);
    }
  });

  it('never folds when check is available', () => {
    const rng = createSeededRng(88);
    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      players: [
        { id: 'b0', name: 'B0', isBot: true, botStyle: 'tight-aggressive' },
        { id: 'b1', name: 'B1', isBot: true, botStyle: 'loose-passive' },
        { id: 'b2', name: 'B2', isBot: true, botStyle: 'balanced' },
        { id: 'b3', name: 'B3', isBot: true, botStyle: 'tight-aggressive' },
        { id: 'b4', name: 'B4', isBot: true, botStyle: 'balanced' },
      ],
    });
    state = startHand(state, rng);

    // Everyone calls preflop up to BB
    while (state.phase === 'preflop' && state.activePlayerId && state.activePlayerId !== 'b2') {
      const legal = getLegalActions(state, state.activePlayerId);
      state = applyAction(
        state,
        state.activePlayerId,
        legal.canCheck ? { type: 'check' } : { type: 'call' }
      );
    }

    if (state.phase === 'preflop' && state.activePlayerId === 'b2') {
      const legal = getLegalActions(state, 'b2');
      expect(legal.canCheck).toBe(true);
      const decision = chooseBotAction(state, 'b2', rng);
      expect(decision.type).not.toBe('fold');
    }
  });

  it('plays legal actions across short_deck 3-player and 6-player multi-hand simulations', () => {
    const rng = createSeededRng(777);
    let state = createTable({
      config: {
        variant: 'short_deck',
        maxPlayers: 3,
        smallBlind: 10,
        bigBlind: 20,
        startingStack: 1000,
        rebuyAmount: 1000,
      },
      players: [
        { id: 'tag', name: 'TAG', isBot: true, botStyle: 'tight-aggressive' },
        { id: 'tricky', name: 'Tricky', isBot: true, botStyle: 'loose-passive' },
        { id: 'bal', name: 'Balanced', isBot: true, botStyle: 'balanced' },
      ],
    });

    let totalRebuys = 0;
    for (let hand = 0; hand < 10; hand++) {
      for (const p of state.players) {
        if (p.stack === 0) {
          state = rebuyPlayer(state, p.id);
          totalRebuys += state.config.rebuyAmount;
        }
      }
      state = startHand(state, rng);
      let steps = 0;
      while (state.phase !== 'showdown') {
        steps++;
        expect(steps).toBeLessThan(150);
        const ritPrompt = state.runItTwicePrompt;
        if (ritPrompt && ritPrompt.resolvedRuns === undefined) {
          for (const id of ritPrompt.eligiblePlayerIds) {
            if (ritPrompt.votes[id] === undefined) {
              state = submitRunItTwiceVote(state, id, chooseBotRunItTwiceVote(rng));
            }
          }
          continue;
        }
        if (!state.activePlayerId) break;
        const actor = state.activePlayerId;
        const legal = getLegalActions(state, actor);
        const action = decideBotAction(state, actor, rng);
        expect(legal.allowedActions).toContain(action.type);
        state = applyAction(state, actor, action);
      }
      expect(state.phase).toBe('showdown');
      expect(state.players.reduce((sum, p) => sum + p.stack, 0)).toBe(3000 + totalRebuys);
    }
  });

  it('folds weak trash facing a large bet and value-bets or raises the nuts', () => {
    const c = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });

    // Scenario A: Bot holds 7-2o on A-K-Q-J-8 board facing a full-pot bet -> must fold
    let trashState = createTable({
      config: { variant: 'standard', maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      players: [
        { id: 'hero', name: 'Hero', seatIndex: 0, stack: 1000 },
        { id: 'bot-1', name: 'Shark', seatIndex: 1, isBot: true, botStyle: 'balanced', stack: 1000 },
        { id: 'p2', name: 'P2', seatIndex: 2, stack: 1000 },
        { id: 'p3', name: 'P3', seatIndex: 3, stack: 1000 },
        { id: 'p4', name: 'P4', seatIndex: 4, stack: 1000 },
      ],
    });
    trashState = startHand(trashState, createSeededRng(11));
    trashState.players[1].holeCards = [c('7', 'clubs'), c('2', 'diamonds')];
    trashState.phase = 'river';
    trashState.communityCards = [
      c('A', 'spades'),
      c('K', 'hearts'),
      c('Q', 'diamonds'),
      c('J', 'clubs'),
      c('8', 'spades'),
    ];
    trashState.players[2].status = 'folded';
    trashState.players[3].status = 'folded';
    trashState.players[4].status = 'folded';
    trashState.players[0].currentBet = 200;
    trashState.players[0].totalCommitted = 300;
    trashState.players[0].stack = 700;
    trashState.players[0].hasActedThisRound = true;
    trashState.players[1].currentBet = 0;
    trashState.players[1].totalCommitted = 100;
    trashState.players[1].stack = 900;
    trashState.players[1].hasActedThisRound = false;
    trashState.currentHighestBet = 200;
    trashState.minRaiseIncrement = 200;
    trashState.lastFullBet = 200;
    trashState.pots = [{ id: 'main', amount: 400, eligiblePlayerIds: ['hero', 'bot-1'], isMain: true }];
    trashState.activePlayerId = 'bot-1';

    const trashDecision = decideBotAction(trashState, 'bot-1', createSeededRng(99));
    expect(trashDecision.type).toBe('fold');

    // Scenario B: Bot holds the Royal Flush on the river in short_deck facing a check -> must bet
    const nutsState = {
      ...trashState,
      config: { ...trashState.config, variant: 'short_deck' as const },
      communityCards: [
        c('A', 'spades'),
        c('K', 'spades'),
        c('Q', 'spades'),
        c('8', 'clubs'),
        c('9', 'diamonds'),
      ],
      players: trashState.players.map((p, idx) =>
        idx === 1
          ? { ...p, holeCards: [c('J', 'spades'), c('T', 'spades')] as [Card, Card] }
          : idx === 0
            ? { ...p, currentBet: 0, totalCommitted: 200, stack: 800 }
            : p
      ),
      currentHighestBet: 0,
      minRaiseIncrement: 20,
      lastFullBet: 0,
    };
    const nutsDecision = decideBotAction(nutsState, 'bot-1', createSeededRng(44));
    expect(['bet', 'all_in']).toContain(nutsDecision.type);
  });

  it('executes single decisions fast (< 50ms) without peeking at deck or opponent hole cards', () => {
    let state = createTable({
      config: { variant: 'standard', maxPlayers: 9, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      fillBots: true,
    });
    state = startHand(state, createSeededRng(33));
    // Advance to flop
    while (state.phase === 'preflop' && state.activePlayerId) {
      const legal = getLegalActions(state, state.activePlayerId);
      state = applyAction(
        state,
        state.activePlayerId,
        legal.canCheck ? { type: 'check' } : { type: 'call' }
      );
    }

    const actorId = state.activePlayerId!;
    const redactedState = {
      ...state,
      deck: [],
      players: state.players.map((p) => (p.id === actorId ? p : { ...p, holeCards: null })),
    };

    const startMs = performance.now();
    const d1 = decideBotAction(state, actorId, createSeededRng(505));
    const elapsedMs = performance.now() - startMs;
    const d2 = decideBotAction(redactedState, actorId, createSeededRng(505));

    expect(elapsedMs).toBeLessThan(50);
    expect(d1).toEqual(d2);
  });

  it('plays legal actions with chip conservation across multi-hand Squid Game simulations', () => {
    const rng = createSeededRng(424242);
    let state = createTable({
      config: {
        variant: 'standard',
        mode: 'cash',
        maxPlayers: 5,
        smallBlind: 10,
        bigBlind: 20,
        startingStack: 2000,
        rebuyAmount: 2000,
        squidGameEnabled: true,
      },
      players: [
        { id: 'b0', name: 'B0', isBot: true, botStyle: 'tight-aggressive' },
        { id: 'b1', name: 'B1', isBot: true, botStyle: 'loose-passive' },
        { id: 'b2', name: 'B2', isBot: true, botStyle: 'balanced' },
        { id: 'b3', name: 'B3', isBot: true, botStyle: 'tight-aggressive' },
        { id: 'b4', name: 'B4', isBot: true, botStyle: 'balanced' },
      ],
    });

    let totalRebuys = 0;
    for (let hand = 0; hand < 10; hand++) {
      for (const p of state.players) {
        if (p.stack === 0) {
          state = rebuyPlayer(state, p.id);
          totalRebuys += state.config.rebuyAmount;
        }
      }
      state = startHand(state, rng);
      let steps = 0;
      while (state.phase !== 'showdown') {
        steps++;
        expect(steps).toBeLessThan(200);
        const ritPrompt = state.runItTwicePrompt;
        if (ritPrompt && ritPrompt.resolvedRuns === undefined) {
          for (const id of ritPrompt.eligiblePlayerIds) {
            if (ritPrompt.votes[id] === undefined) {
              state = submitRunItTwiceVote(state, id, 1);
            }
          }
          continue;
        }
        if (!state.activePlayerId) break;
        const actorId = state.activePlayerId;
        const legal = getLegalActions(state, actorId);
        const t0 = performance.now();
        const action = decideBotAction(state, actorId, rng);
        expect(performance.now() - t0).toBeLessThan(25);
        expect(legal.allowedActions).toContain(action.type);
        state = applyAction(state, actorId, action);
      }
      expect(state.phase).toBe('showdown');
      expect(state.players.reduce((s, p) => s + p.stack, 0)).toBe(10000 + totalRebuys);
    }
  });

  it('increases calling/opening willingness when bot is a desperate zero-squid player (zeroSquidCount <= 2)', () => {
    const c = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
    // Marginal preflop hand on BTN facing an unopened pot in tight-aggressive style:
    // Q-4o has strength ~0.397, which folds normally (threshold 0.45) but opens (0.39) when desperate for a squid!
    let baseState = createTable({
      config: {
        variant: 'standard',
        mode: 'cash',
        maxPlayers: 5,
        smallBlind: 10,
        bigBlind: 20,
        startingStack: 1000,
        squidGameEnabled: false,
      },
      players: [
        { id: 'btn', name: 'BTN', seatIndex: 0, isBot: true, botStyle: 'tight-aggressive', stack: 1000 },
        { id: 'sb', name: 'SB', seatIndex: 1, isBot: true, botStyle: 'balanced', stack: 1000 },
        { id: 'bb', name: 'BB', seatIndex: 2, isBot: true, botStyle: 'balanced', stack: 1000 },
        { id: 'utg', name: 'UTG', seatIndex: 3, isBot: true, botStyle: 'balanced', stack: 1000 },
        { id: 'co', name: 'CO', seatIndex: 4, isBot: true, botStyle: 'balanced', stack: 1000 },
      ],
    });
    baseState = startHand(baseState, createSeededRng(10));
    baseState.players[0].holeCards = [c('Q', 'spades'), c('4', 'hearts')];
    baseState = applyAction(baseState, 'utg', { type: 'fold' });
    baseState = applyAction(baseState, 'co', { type: 'fold' });
    expect(baseState.activePlayerId).toBe('btn');

    const normalDecision = decideBotAction(baseState, 'btn', createSeededRng(7));
    expect(normalDecision.type).toBe('fold');

    // Enable Squid Game where 3 opponents already have squids (only btn & sb at 0 squids -> zeroSquidCount === 2)
    const squidDesperateState = {
      ...baseState,
      config: { ...baseState.config, squidGameEnabled: true },
      players: baseState.players.map((p) =>
        p.id === 'bb' || p.id === 'utg' || p.id === 'co'
          ? { ...p, squidCount: 1 }
          : { ...p, squidCount: 0 }
      ),
    };
    const squidDecision = decideBotAction(squidDesperateState, 'btn', createSeededRng(7));
    expect(squidDecision.type).toBe('raise');
  });

  it('getCoachAdvice returns legal, fast, variant-aware advice with valid equity and Chinese reasoning', () => {
    const variants = ['standard', 'short_deck'] as const;

    for (const variant of variants) {
      const rng = createSeededRng(variant === 'standard' ? 1234 : 5678);
      let state = createTable({
        config: {
          variant,
          mode: 'cash',
          maxPlayers: 5,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 1000,
        },
        players: [
          { id: 'hero', name: 'Hero', seatIndex: 0, isBot: false, stack: 1000 },
          { id: 'phil', name: 'Phil', seatIndex: 1, isBot: true, botStyle: 'balanced', stack: 1000 },
          { id: 'tom', name: 'Tom', seatIndex: 2, isBot: true, botStyle: 'loose-passive', stack: 1000 },
        ],
        fillBots: false,
      });

      for (let hand = 0; hand < 3; hand++) {
        state = startHand(state, rng);
        let steps = 0;
        while (state.phase !== 'showdown' && state.activePlayerId) {
          steps++;
          expect(steps).toBeLessThan(100);
          const actorId = state.activePlayerId;
          const legal = getLegalActions(state, actorId);

          if (actorId === 'hero') {
            const t0 = performance.now();
            const advice = getCoachAdvice(state, 'hero', rng);
            const elapsedMs = performance.now() - t0;

            expect(elapsedMs).toBeLessThan(15);
            expect(legal.allowedActions).toContain(advice.recommendedAction.type);
            expect(Number.isInteger(advice.equityPercent)).toBe(true);
            expect(advice.equityPercent).toBeGreaterThanOrEqual(0);
            expect(advice.equityPercent).toBeLessThanOrEqual(100);
            expect(advice.actionLabel.trim().length).toBeGreaterThan(0);
            expect(advice.handLabel.trim().length).toBeGreaterThan(0);
            expect(advice.reason.trim().length).toBeGreaterThan(0);
            expect(advice.actionLabel + advice.handLabel + advice.reason).not.toMatch(/[\u0024\u00A5]/);

            state = applyAction(state, 'hero', advice.recommendedAction);
          } else {
            const botAction = decideBotAction(state, actorId, rng);
            state = applyAction(state, actorId, botAction);
          }
        }
        expect(state.phase).toBe('showdown');
      }
    }
  });

  it('getCoachAdvice never peeks at opponents holeCards or state.deck (strict anti-peek)', () => {
    const rng = createSeededRng(909);
    let state = createTable({
      config: { variant: 'standard', maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      players: [
        { id: 'hero', name: 'Hero', seatIndex: 0, isBot: false, stack: 1000 },
        { id: 'opp-1', name: 'Opp 1', seatIndex: 1, isBot: true, stack: 1000 },
        { id: 'opp-2', name: 'Opp 2', seatIndex: 2, isBot: true, stack: 1000 },
      ],
      fillBots: false,
    });
    state = startHand(state, rng);

    // Advance to flop if hero is not first or after preflop call
    while (state.phase === 'preflop' && state.activePlayerId) {
      const actor = state.activePlayerId;
      const legal = getLegalActions(state, actor);
      state = applyAction(state, actor, legal.canCheck ? { type: 'check' } : { type: 'call' });
    }

    const heroId = state.activePlayerId!;
    const guardedPlayers = state.players.map((p) => {
      if (p.id === heroId) return p;
      const guarded = { ...p };
      Object.defineProperty(guarded, 'holeCards', {
        enumerable: true,
        get() {
          throw new Error(`Anti-peek violation: accessed opponent ${p.id} holeCards`);
        },
      });
      return guarded;
    });

    const guardedState = { ...state, players: guardedPlayers };
    Object.defineProperty(guardedState, 'deck', {
      enumerable: true,
      get() {
        throw new Error('Anti-peek violation: accessed state.deck');
      },
    });

    const advice = getCoachAdvice(guardedState, heroId, createSeededRng(42));
    const legal = getLegalActions(state, heroId);
    expect(legal.allowedActions).toContain(advice.recommendedAction.type);
    expect(advice.equityPercent).toBeGreaterThanOrEqual(0);
    expect(advice.equityPercent).toBeLessThanOrEqual(100);
  });

  describe('Phase 2: Multi-tier AI (casual / regular / shark) & Personas', () => {
    const c = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });

    it('strict no-cheating invariant: mutating opponent hole cards never changes AI decision under deterministic RNG', () => {
      const difficulties = ['casual', 'regular', 'shark'] as const;
      for (const aiDifficulty of difficulties) {
        let state = createTable({
          config: {
            variant: 'standard',
            mode: 'cash',
            aiDifficulty,
            maxPlayers: 6,
            smallBlind: 10,
            bigBlind: 20,
            startingStack: 2000,
          },
          fillBots: true,
        });
        state = startHand(state, createSeededRng(55));
        const preflopActor = state.activePlayerId!;

        const mutatedPreflop = {
          ...state,
          deck: [],
          players: state.players.map((p) =>
            p.id === preflopActor
              ? p
              : { ...p, holeCards: [c('A', 'spades'), c('A', 'hearts')] as [Card, Card] }
          ),
        };
        expect(decideBotAction(state, preflopActor, createSeededRng(123))).toEqual(
          decideBotAction(mutatedPreflop, preflopActor, createSeededRng(123))
        );

        // Advance to flop
        while (state.phase === 'preflop' && state.activePlayerId) {
          const legal = getLegalActions(state, state.activePlayerId);
          state = applyAction(
            state,
            state.activePlayerId,
            legal.canCheck ? { type: 'check' } : { type: 'call' }
          );
        }
        const flopActor = state.activePlayerId!;
        const mutatedFlop = {
          ...state,
          deck: [],
          players: state.players.map((p) =>
            p.id === flopActor
              ? p
              : { ...p, holeCards: [c('2', 'clubs'), c('7', 'diamonds')] as [Card, Card] }
          ),
        };
        expect(decideBotAction(state, flopActor, createSeededRng(321))).toEqual(
          decideBotAction(mutatedFlop, flopActor, createSeededRng(321))
        );
      }
    });

    it('stress-tests 300+ simulated hands across all 3 difficulties with 100% legal actions, chip conservation, and <5ms avg latency', () => {
      const difficulties = ['casual', 'regular', 'shark'] as const;
      let totalDecisions = 0;
      let totalDecisionMs = 0;

      for (const aiDifficulty of difficulties) {
        const rng = createSeededRng(aiDifficulty === 'casual' ? 1001 : aiDifficulty === 'regular' ? 2002 : 3003);
        let state = createTable({
          config: {
            variant: 'standard',
            mode: 'cash',
            aiDifficulty,
            maxPlayers: 6,
            smallBlind: 10,
            bigBlind: 20,
            startingStack: 2000,
            rebuyAmount: 2000,
          },
          fillBots: true,
        });

        let totalRebuys = 0;
        const initialChips = state.players.reduce((s, p) => s + p.stack, 0);

        for (let hand = 0; hand < 105; hand++) {
          for (const p of state.players) {
            if (p.stack === 0) {
              state = rebuyPlayer(state, p.id);
              totalRebuys += state.config.rebuyAmount;
            }
          }
          state = startHand(state, rng);
          let steps = 0;
          while (state.phase !== 'showdown') {
            steps++;
            expect(steps).toBeLessThan(200);
            const ritPrompt = state.runItTwicePrompt;
            if (ritPrompt && ritPrompt.resolvedRuns === undefined) {
              for (const id of ritPrompt.eligiblePlayerIds) {
                if (ritPrompt.votes[id] === undefined) {
                  state = submitRunItTwiceVote(state, id, 1);
                }
              }
              continue;
            }
            if (!state.activePlayerId) break;
            const actorId = state.activePlayerId;
            const legal = getLegalActions(state, actorId);
            const t0 = performance.now();
            const action = decideBotAction(state, actorId, rng);
            totalDecisionMs += performance.now() - t0;
            totalDecisions++;

            expect(legal.allowedActions).toContain(action.type);
            if (action.amount !== undefined) {
              expect(Number.isFinite(action.amount)).toBe(true);
              expect(action.amount).toBeGreaterThanOrEqual(0);
            }
            state = applyAction(state, actorId, action);
          }

          expect(state.phase).toBe('showdown');
          const sumStacks = state.players.reduce((s, p) => s + p.stack, 0);
          expect(sumStacks).toBe(initialChips + totalRebuys);
        }
      }

      const avgMs = totalDecisionMs / Math.max(1, totalDecisions);
      expect(totalDecisions).toBeGreaterThan(500);
      expect(avgMs).toBeLessThan(5);
    });

    it('exhibits preflop position awareness on Shark (folds marginal hand UTG, opens same hand on BTN)', () => {
      let base = createTable({
        config: {
          variant: 'standard',
          mode: 'cash',
          aiDifficulty: 'shark',
          maxPlayers: 6,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 2000,
        },
        players: [
          { id: 'btn', name: 'BTN', seatIndex: 0, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'sb', name: 'SB', seatIndex: 1, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'bb', name: 'BB', seatIndex: 2, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'utg', name: 'UTG', seatIndex: 3, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'mp', name: 'MP', seatIndex: 4, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'co', name: 'CO', seatIndex: 5, isBot: true, botStyle: 'balanced', stack: 2000 },
        ],
      });
      base = startHand(base, createSeededRng(10));
      // Q-9o has mid-range strength: folds UTG (~0.625 threshold) but opens BTN (~0.40 threshold)
      const marginalHand: [Card, Card] = [c('Q', 'spades'), c('9', 'hearts')];
      base.players[3].holeCards = marginalHand;
      base.players[0].holeCards = marginalHand;

      expect(base.activePlayerId).toBe('utg');
      const utgDecision = decideBotAction(base, 'utg', createSeededRng(7));
      expect(utgDecision.type).toBe('fold');

      let btnState = applyAction(base, 'utg', { type: 'fold' });
      btnState = applyAction(btnState, 'mp', { type: 'fold' });
      btnState = applyAction(btnState, 'co', { type: 'fold' });
      expect(btnState.activePlayerId).toBe('btn');

      const btnDecision = decideBotAction(btnState, 'btn', createSeededRng(7));
      expect(btnDecision.type).toBe('raise');
    });

    it('uses short-stack (<15 BB) push/fold on Shark in tournament mode', () => {
      let state = createTable({
        config: {
          variant: 'standard',
          mode: 'tournament',
          aiDifficulty: 'shark',
          maxPlayers: 5,
          smallBlind: 50,
          bigBlind: 100,
          startingStack: 1000, // 10 BB
        },
        players: [
          { id: 'btn', name: 'BTN', seatIndex: 0, isBot: true, botStyle: 'balanced', stack: 1000 },
          { id: 'sb', name: 'SB', seatIndex: 1, isBot: true, botStyle: 'balanced', stack: 1000 },
          { id: 'bb', name: 'BB', seatIndex: 2, isBot: true, botStyle: 'balanced', stack: 1000 },
          { id: 'utg', name: 'UTG', seatIndex: 3, isBot: true, botStyle: 'balanced', stack: 1000 },
          { id: 'co', name: 'CO', seatIndex: 4, isBot: true, botStyle: 'balanced', stack: 1000 },
        ],
      });
      state = startHand(state, createSeededRng(21));
      state.players[0].holeCards = [c('A', 'hearts'), c('9', 'clubs')];
      state = applyAction(state, 'utg', { type: 'fold' });
      state = applyAction(state, 'co', { type: 'fold' });
      expect(state.activePlayerId).toBe('btn');

      const action = decideBotAction(state, 'btn', createSeededRng(11));
      expect(action.type).toBe('all_in');
    });

    it('enforces pot-odds discipline on draws (calls cheap bet with nut flush draw, folds weak gutshot to huge overbet)', () => {
      let state = createTable({
        config: {
          variant: 'standard',
          mode: 'cash',
          aiDifficulty: 'shark',
          maxPlayers: 5,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 2000,
        },
        players: [
          { id: 'hero', name: 'Hero', seatIndex: 0, stack: 2000 },
          { id: 'bot', name: 'Shark', seatIndex: 1, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'p2', name: 'P2', seatIndex: 2, stack: 2000 },
          { id: 'p3', name: 'P3', seatIndex: 3, stack: 2000 },
          { id: 'p4', name: 'P4', seatIndex: 4, stack: 2000 },
        ],
      });
      state = startHand(state, createSeededRng(7));
      state.phase = 'flop';
      state.players[2].status = 'folded';
      state.players[3].status = 'folded';
      state.players[4].status = 'folded';
      state.players[0].hasActedThisRound = true;
      state.players[1].hasActedThisRound = false;
      state.activePlayerId = 'bot';

      // Case A: Nut flush draw facing tiny 15% pot bet -> must call or raise (never fold)
      const cheapDrawState = {
        ...state,
        communityCards: [c('K', 'spades'), c('8', 'spades'), c('3', 'diamonds')],
        players: state.players.map((p, idx) =>
          idx === 1
            ? { ...p, holeCards: [c('A', 'spades'), c('5', 'spades')] as [Card, Card], currentBet: 0, stack: 1800 }
            : idx === 0
              ? { ...p, currentBet: 60, stack: 1740 }
              : p
        ),
        currentHighestBet: 60,
        minRaiseIncrement: 60,
        lastFullBet: 60,
        pots: [{ id: 'main', amount: 460, eligiblePlayerIds: ['hero', 'bot'], isMain: true }],
      };
      const cheapDecision = decideBotAction(cheapDrawState, 'bot', createSeededRng(9));
      expect(['call', 'raise']).toContain(cheapDecision.type);

      // Case B: Weak gutshot on turn facing massive 2.5x pot overbet -> must fold
      const overbetGutshotState = {
        ...state,
        phase: 'turn' as const,
        communityCards: [c('A', 'hearts'), c('K', 'diamonds'), c('J', 'clubs'), c('2', 'spades')],
        players: state.players.map((p, idx) =>
          idx === 1
            ? { ...p, holeCards: [c('Q', 'clubs'), c('4', 'diamonds')] as [Card, Card], currentBet: 0, stack: 1800 }
            : idx === 0
              ? { ...p, currentBet: 1000, stack: 800 }
              : p
        ),
        currentHighestBet: 1000,
        minRaiseIncrement: 1000,
        lastFullBet: 1000,
        pots: [{ id: 'main', amount: 1400, eligiblePlayerIds: ['hero', 'bot'], isMain: true }],
      };
      const overbetDecision = decideBotAction(overbetGutshotState, 'bot', createSeededRng(9));
      expect(overbetDecision.type).toBe('fold');
    });

    it('produces measurable persona divergence between nit and loose-aggressive seats', () => {
      let base = createTable({
        config: {
          variant: 'standard',
          mode: 'cash',
          aiDifficulty: 'regular',
          maxPlayers: 5,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 2000,
        },
        players: [
          { id: 'btn', name: 'BTN', seatIndex: 0, isBot: true, botStyle: 'nit', stack: 2000 },
          { id: 'sb', name: 'SB', seatIndex: 1, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'bb', name: 'BB', seatIndex: 2, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'utg', name: 'UTG', seatIndex: 3, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'co', name: 'CO', seatIndex: 4, isBot: true, botStyle: 'balanced', stack: 2000 },
        ],
      });
      base = startHand(base, createSeededRng(15));
      base = applyAction(base, 'utg', { type: 'fold' });
      base = applyAction(base, 'co', { type: 'fold' });
      expect(base.activePlayerId).toBe('btn');

      // J-7o on BTN: Nit folds (~0.475 threshold), LAG opens (~0.345 threshold)!
      const testHand: [Card, Card] = [c('J', 'hearts'), c('7', 'clubs')];
      const nitState = {
        ...base,
        players: base.players.map((p) =>
          p.id === 'btn' ? { ...p, botStyle: 'nit' as BotStyle, holeCards: testHand } : p
        ),
      };
      const lagState = {
        ...base,
        players: base.players.map((p) =>
          p.id === 'btn' ? { ...p, botStyle: 'loose-aggressive' as BotStyle, holeCards: testHand } : p
        ),
      };

      expect(decideBotAction(nitState, 'btn', createSeededRng(5)).type).toBe('fold');
      expect(decideBotAction(lagState, 'btn', createSeededRng(5)).type).toBe('raise');
    });

    it('Anti-Shove-Spam Simulation: detects human shoving every hand across 18 hands and actively calls down instead of folding 100%', () => {
      const rng = createSeededRng(202604);
      let state = createTable({
        config: {
          variant: 'standard',
          mode: 'cash',
          aiDifficulty: 'shark',
          maxPlayers: 6,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 2000,
          rebuyAmount: 2000,
        },
        players: [{ id: 'human', name: 'ShoveSpammer', seatIndex: 0, isBot: false }],
        fillBots: true,
      });

      let handsHumanShoved = 0;
      let handsCalledByBot = 0;

      for (let hand = 0; hand < 18; hand++) {
        for (const p of state.players) {
          if (p.stack === 0) {
            state = rebuyPlayer(state, p.id);
          }
        }
        state = startHand(state, rng);
        let humanShovedThisHand = false;
        let botCalledShove = false;

        let steps = 0;
        while (state.phase !== 'showdown') {
          steps++;
          expect(steps).toBeLessThan(150);
          const ritPrompt = state.runItTwicePrompt;
          if (ritPrompt && ritPrompt.resolvedRuns === undefined) {
            for (const id of ritPrompt.eligiblePlayerIds) {
              if (ritPrompt.votes[id] === undefined) {
                state = submitRunItTwiceVote(state, id, 1);
              }
            }
            continue;
          }
          if (!state.activePlayerId) break;

          const actorId = state.activePlayerId;
          const legal = getLegalActions(state, actorId);
          if (actorId === 'human') {
            const action = legal.canAllIn
              ? { type: 'all_in' as const }
              : legal.canCall
                ? { type: 'call' as const }
                : { type: 'check' as const };
            if (action.type === 'all_in' && state.phase === 'preflop') {
              humanShovedThisHand = true;
            }
            state = applyAction(state, actorId, action);
          } else {
            const action = decideBotAction(state, actorId, rng);
            if (
              humanShovedThisHand &&
              state.phase === 'preflop' &&
              (action.type === 'call' || action.type === 'all_in')
            ) {
              botCalledShove = true;
            }
            state = applyAction(state, actorId, action);
          }
        }

        if (humanShovedThisHand) handsHumanShoved++;
        if (botCalledShove) handsCalledByBot++;
      }

      const model = computeOpponentModel(state, 'human');
      expect(model.handsObserved).toBe(18);
      expect(model.preflopShoveCount).toBeGreaterThanOrEqual(10);
      expect(model.maniacScore).toBeGreaterThanOrEqual(0.75);
      // Bots must actively call down the shove-spammer rather than letting them steal 100% of blinds
      expect(handsHumanShoved).toBeGreaterThanOrEqual(10);
      expect(handsCalledByBot).toBeGreaterThanOrEqual(3);
    });

    it('respects a tight player big all-in while snapping off a known preflop maniac with the exact same hand, and decays suspicion when villain tightens up', () => {
      let base = createTable({
        config: {
          variant: 'standard',
          mode: 'cash',
          aiDifficulty: 'shark',
          maxPlayers: 5,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 2000,
        },
        players: [
          { id: 'villain', name: 'Villain', seatIndex: 0, isBot: false, stack: 2000 },
          { id: 'sb', name: 'SB', seatIndex: 1, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'bb', name: 'BB', seatIndex: 2, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'utg', name: 'UTG', seatIndex: 3, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'co', name: 'CO', seatIndex: 4, isBot: true, botStyle: 'balanced', stack: 2000 },
        ],
      });
      base = startHand(base, createSeededRng(33));
      base = applyAction(base, 'utg', { type: 'fold' });
      base = applyAction(base, 'co', { type: 'fold' });
      // Villain shoves 100 BB from BTN
      base = applyAction(base, 'villain', { type: 'all_in' });
      base = applyAction(base, 'sb', { type: 'fold' });
      expect(base.activePlayerId).toBe('bb');

      // BB holds A-To (strength ~0.66): should fold vs proven tight player's 100BB shove,
      // but snap-call against a proven preflop shove-spammer!
      const bbHand: [Card, Card] = [c('A', 'spades'), c('T', 'hearts')];
      const tightHistory = Array.from({ length: 10 }, (_, idx) => ({
        handNumber: idx + 1,
        vpip: idx < 2,
        pfr: idx < 1,
        preflopShove: false,
        postflopShove: false,
        overbet: false,
        aggressionActions: idx < 1 ? 1 : 0,
        passiveActions: 2,
      }));
      const maniacHistory = Array.from({ length: 6 }, (_, idx) => ({
        handNumber: idx + 1,
        vpip: true,
        pfr: true,
        preflopShove: true,
        postflopShove: false,
        overbet: true,
        aggressionActions: 2,
        passiveActions: 0,
      }));

      const tightState = {
        ...base,
        players: base.players.map((p) => (p.id === 'bb' ? { ...p, holeCards: bbHand } : p)),
        playerHistory: { villain: tightHistory },
      };
      const maniacState = {
        ...base,
        players: base.players.map((p) => (p.id === 'bb' ? { ...p, holeCards: bbHand } : p)),
        playerHistory: { villain: maniacHistory },
      };

      expect(computeOpponentModel(tightState, 'villain').isTightPlayer).toBe(true);
      expect(computeOpponentModel(maniacState, 'villain').maniacScore).toBeGreaterThan(0.7);

      expect(decideBotAction(tightState, 'bb', createSeededRng(7)).type).toBe('fold');
      expect(['call', 'all_in']).toContain(
        decideBotAction(maniacState, 'bb', createSeededRng(7)).type
      );

      // Decay check: after villain tightens up for 18 quiet hands, rolling window drops old shoves
      const decayedHistory = [
        ...maniacHistory.slice(-2),
        ...Array.from({ length: 18 }, (_, idx) => ({
          handNumber: 10 + idx,
          vpip: idx % 5 === 0,
          pfr: idx % 8 === 0,
          preflopShove: false,
          postflopShove: false,
          overbet: false,
          aggressionActions: 0,
          passiveActions: 1,
        })),
      ];
      const decayedModel = computeOpponentModel(
        { ...tightState, playerHistory: { villain: decayedHistory } },
        'villain'
      );
      expect(decayedModel.maniacScore).toBeLessThan(0.25);
    });

    it('In-hand line reading: bluff-catches inconsistent passive-then-overbet dry river shove more readily than coherent wet-board barreling', () => {
      let state = createTable({
        config: {
          variant: 'standard',
          mode: 'cash',
          aiDifficulty: 'shark',
          maxPlayers: 5,
          smallBlind: 10,
          bigBlind: 20,
          startingStack: 2000,
        },
        players: [
          { id: 'villain', name: 'Villain', seatIndex: 0, isBot: false, stack: 2000 },
          { id: 'bot', name: 'Shark', seatIndex: 1, isBot: true, botStyle: 'balanced', stack: 2000 },
          { id: 'p2', name: 'P2', seatIndex: 2, isBot: true, stack: 2000 },
          { id: 'p3', name: 'P3', seatIndex: 3, isBot: true, stack: 2000 },
          { id: 'p4', name: 'P4', seatIndex: 4, isBot: true, stack: 2000 },
        ],
      });
      state = startHand(state, createSeededRng(12));
      state.phase = 'river';
      state.players[2].status = 'folded';
      state.players[3].status = 'folded';
      state.players[4].status = 'folded';
      state.players[0].hasActedThisRound = true;
      state.players[1].hasActedThisRound = false;
      state.lastAggressorId = 'villain';
      state.activePlayerId = 'bot';

      // Scenario A: Dry K-8-3-3-2 board; villain limped/checked earlier then suddenly jammed 1.8x pot on river.
      // Bot holds K-Q (top pair good kicker) -> bluff-catches!
      const inconsistentDryState = {
        ...state,
        communityCards: [
          c('K', 'clubs'),
          c('8', 'diamonds'),
          c('3', 'hearts'),
          c('3', 'spades'),
          c('2', 'clubs'),
        ],
        players: state.players.map((p, idx) =>
          idx === 1
            ? { ...p, holeCards: [c('K', 'spades'), c('Q', 'hearts')] as [Card, Card], currentBet: 0, stack: 1500 }
            : idx === 0
              ? { ...p, currentBet: 540, stack: 960 }
              : p
        ),
        currentHighestBet: 540,
        minRaiseIncrement: 540,
        lastFullBet: 540,
        pots: [{ id: 'main', amount: 840, eligiblePlayerIds: ['villain', 'bot'], isMain: true }],
        handActions: [
          { playerId: 'villain', street: 'preflop' as const, type: 'call' as const, amount: 20, potBefore: 30, wasOverbet: false, wasShove: false },
          { playerId: 'villain', street: 'flop' as const, type: 'check' as const, amount: 0, potBefore: 300, wasOverbet: false, wasShove: false },
          { playerId: 'villain', street: 'turn' as const, type: 'check' as const, amount: 0, potBefore: 300, wasOverbet: false, wasShove: false },
          { playerId: 'villain', street: 'river' as const, type: 'bet' as const, amount: 540, potBefore: 300, wasOverbet: true, wasShove: false },
        ],
      };

      // Scenario B: Scary 4-flush + 4-straight wet board; villain raised preflop and barreled flop, turn, and river coherently.
      // Bot holds K-Q (single top pair with no flush card) -> respects coherent barreling and folds!
      const coherentWetState = {
        ...state,
        communityCards: [
          c('K', 'hearts'),
          c('9', 'hearts'),
          c('8', 'hearts'),
          c('7', 'hearts'),
          c('6', 'clubs'),
        ],
        players: state.players.map((p, idx) =>
          idx === 1
            ? { ...p, holeCards: [c('K', 'spades'), c('Q', 'diamonds')] as [Card, Card], currentBet: 0, stack: 1500 }
            : idx === 0
              ? { ...p, currentBet: 540, stack: 960 }
              : p
        ),
        currentHighestBet: 540,
        minRaiseIncrement: 540,
        lastFullBet: 540,
        pots: [{ id: 'main', amount: 840, eligiblePlayerIds: ['villain', 'bot'], isMain: true }],
        handActions: [
          { playerId: 'villain', street: 'preflop' as const, type: 'raise' as const, amount: 60, potBefore: 30, wasOverbet: false, wasShove: false },
          { playerId: 'villain', street: 'flop' as const, type: 'bet' as const, amount: 80, potBefore: 140, wasOverbet: false, wasShove: false },
          { playerId: 'villain', street: 'turn' as const, type: 'bet' as const, amount: 180, potBefore: 300, wasOverbet: false, wasShove: false },
          { playerId: 'villain', street: 'river' as const, type: 'bet' as const, amount: 540, potBefore: 660, wasOverbet: false, wasShove: false },
        ],
      };

      const dryDecision = decideBotAction(inconsistentDryState, 'bot', createSeededRng(17));
      const wetDecision = decideBotAction(coherentWetState, 'bot', createSeededRng(17));

      expect(['call', 'raise', 'all_in']).toContain(dryDecision.type);
      expect(wetDecision.type).toBe('fold');
    });
  });
});
