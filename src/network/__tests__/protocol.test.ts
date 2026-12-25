import { describe, expect, it } from 'vitest';
import { applyAction, createTable, getLegalActions, rabbitHunt, revealWinningCards, startHand } from '../../engine';
import type { Card, Rng } from '../../engine/types';
import {
  EMOTE_IDS,
  isProtocolMessage,
  sanitizeStateForPlayer,
  toRoomNamespace,
} from '../protocol';

function createSeededRng(seed: number): Rng {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe('P2P Protocol & Anti-Peek Sanitizer', () => {
  it('builds deterministic room namespaces and rejects empty codes', () => {
    expect(toRoomNamespace('ab12cd')).toBe('side-holdem-v1-AB12CD');
    expect(toRoomNamespace('  xyz9  ')).toBe('side-holdem-v1-XYZ9');
    expect(() => toRoomNamespace('   ')).toThrow();
  });

  // CHANGED: Treat duplicated seats and misdirected private cards as invalid frames.
  it('rejects ambiguous identities, foreign hole cards and invalid command versions', () => {
    const hand = startHand(createTable({ fillBots: true }), createSeededRng(22));
    const [viewer, other] = hand.players;
    const privateHand = { ...hand, rngSeed: 'private', revealedPlayerIds: [other.id] };
    const state = sanitizeStateForPlayer(privateHand, viewer.id);
    expect(state).not.toHaveProperty('rngSeed');
    expect(state.players[1].holeCards).toBeNull();
    const message = { type: 'STATE_SNAPSHOT', viewerPlayerId: viewer.id, state, sentAt: 100 };
    expect(isProtocolMessage(message)).toBe(true);
    for (const change of [{ id: viewer.id }, { seatIndex: viewer.seatIndex }, { holeCards: other.holeCards }]) {
      const players = state.players.map((player) => player.id === other.id ? { ...player, ...change } : player);
      expect.soft(isProtocolMessage({ ...message, state: { ...state, players } })).toBe(false);
    }
    expect(isProtocolMessage({ type: 'START_HAND', expectedSequence: -1 })).toBe(false);
  });

  it('validates protocol message shapes with isProtocolMessage', () => {
    expect(
      isProtocolMessage({
        type: 'JOIN_REQUEST',
        playerId: 'p1',
        playerName: 'Alice',
      })
    ).toBe(true);
    expect(
      isProtocolMessage({
        type: 'ROOM_NOTICE',
        level: 'info',
        code: 'JOINED',
        message: 'Joined table',
        timestamp: 123,
      })
    ).toBe(true);
    expect(isProtocolMessage({ type: 'UNKNOWN_MSG' })).toBe(false);
    expect(isProtocolMessage(null)).toBe(false);
  });

  it('rejects malformed payload shapes across all protocol message types', () => {
    // Malformed JOIN_REQUEST cases
    expect(isProtocolMessage({ type: 'JOIN_REQUEST', playerId: 'p1' })).toBe(false);
    expect(isProtocolMessage({ type: 'JOIN_REQUEST', playerId: 'p1', playerName: 123 })).toBe(false);
    expect(isProtocolMessage({ type: 'JOIN_REQUEST', playerId: '   ', playerName: 'Alice' })).toBe(false);
    expect(
      isProtocolMessage({ type: 'JOIN_REQUEST', playerId: 'p1', playerName: 'Alice', preferredSeat: -1 })
    ).toBe(false);
    expect(
      isProtocolMessage({ type: 'JOIN_REQUEST', playerId: 'p1', playerName: 'Alice', preferredSeat: 1.5 })
    ).toBe(false);
    expect(
      isProtocolMessage({ type: 'JOIN_REQUEST', playerId: 'p1', playerName: 'Alice', preferredSeat: 9 })
    ).toBe(false);
    expect(
      isProtocolMessage({ type: 'JOIN_REQUEST', playerId: 'p1', playerName: 'Alice', preferredSeat: 2 })
    ).toBe(true);

    // Malformed PLAYER_ACTION cases
    expect(
      isProtocolMessage({
        type: 'PLAYER_ACTION',
        playerId: 'p1',
        handNumber: 1.5,
        action: { type: 'fold' },
      })
    ).toBe(false);
    expect(
      isProtocolMessage({
        type: 'PLAYER_ACTION',
        playerId: 'p1',
        handNumber: 1,
        action: { type: 'raise', amount: 40.25 },
      })
    ).toBe(false);
    expect(
      isProtocolMessage({
        type: 'PLAYER_ACTION',
        playerId: 'p1',
        handNumber: 1,
        action: { type: 'invalid_action' },
      })
    ).toBe(false);
    expect(
      isProtocolMessage({
        type: 'PLAYER_ACTION',
        playerId: 'p1',
        handNumber: 1,
        action: { type: 'raise', amount: 40 },
      })
    ).toBe(true);

    // Malformed REBUY_REQUEST / START_HAND / STATE_SNAPSHOT / ROOM_NOTICE
    expect(isProtocolMessage({ type: 'REBUY_REQUEST', playerId: '' })).toBe(false);
    expect(isProtocolMessage({ type: 'START_HAND', requestedBy: 42 })).toBe(false);
    expect(
      isProtocolMessage({ type: 'STATE_SNAPSHOT', viewerPlayerId: 'p1', state: null, sentAt: 100 })
    ).toBe(false);
    expect(
      isProtocolMessage({
        type: 'STATE_SNAPSHOT',
        viewerPlayerId: 'p1',
        state: {},
        sentAt: Number.NaN,
      })
    ).toBe(false);
    expect(
      isProtocolMessage({
        type: 'ROOM_NOTICE',
        level: 'debug',
        code: 'C',
        message: 'M',
        timestamp: 100,
      })
    ).toBe(false);
  });

  // CHANGED: Mutate valid snapshots to exercise nested validation.
  it('rejects malformed state snapshots even when their message envelope is valid', () => {
    const table = createTable({ fillBots: true });
    const state = sanitizeStateForPlayer(startHand(table, createSeededRng(22)), 'bot-0');
    const message = { type: 'STATE_SNAPSHOT', viewerPlayerId: 'bot-0', sentAt: 100 };
    const player = state.players[0];
    const card = { rank: 'A', suit: 'hearts' };
    const pot = { id: 'main', amount: 30, eligiblePlayerIds: [player.id], isMain: true };

    expect(isProtocolMessage({ ...message, state })).toBe(true);
    // CHANGED: Legacy snapshots can omit timing. Senders must use integer clock values when present.
    expect(isProtocolMessage({ ...message, state, ritDeadlineAt: 10_100 })).toBe(true);
    for (const ritDeadlineAt of [-1, Infinity, NaN, 100.5, '10100', null]) {
      expect(isProtocolMessage({ ...message, state, ritDeadlineAt })).toBe(false);
    }
    expect(isProtocolMessage({ ...message, sentAt: 1.5, state, ritDeadlineAt: 10_100 })).toBe(false);
    expect(isProtocolMessage({ ...message, state, sequence: 1 })).toBe(true); // CHANGED
    for (const sequence of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1']) {
      expect(isProtocolMessage({ ...message, state, sequence })).toBe(false);
    }
    expect(isProtocolMessage({ ...message, state: sanitizeStateForPlayer(table, 'bot-0') })).toBe(true);
    const invalidStates = {
      'empty state': {},
      'negative hand number': { ...state, handNumber: -1 },
      'unknown phase': { ...state, phase: 'between' },
      'unsafe config': { ...state, config: { ...state.config, rebuyAmount: Number.MAX_SAFE_INTEGER + 1 } },
      'invalid blinds': { ...state, config: { ...state.config, bigBlind: 5 } },
      'invalid player ID': { ...state, players: [{ ...player, id: 0 }] },
      'invalid player status': { ...state, players: [{ ...player, status: 'unknown' }] },
      'fractional stack': { ...state, players: [{ ...player, stack: 10.5 }] },
      'invalid action flag': { ...state, players: [{ ...player, canReopenBetting: 'yes' }] },
      'invalid hole card': { ...state, players: [{ ...player, holeCards: [card, { ...card, suit: 'invalid' }] }] },
      'too many community cards': { ...state, communityCards: Array(6).fill(card) },
      'invalid community card': { ...state, communityCards: [{ ...card, rank: '1' }] },
      'unsafe pot amount': { ...state, pots: [{ ...pot, amount: Number.MAX_SAFE_INTEGER + 1 }] },
      'invalid pot eligibility': { ...state, pots: [{ ...pot, eligiblePlayerIds: [null] }] },
      'negative highest bet': { ...state, currentHighestBet: -1 },
      'fractional raise increment': { ...state, minRaiseIncrement: 10.5 },
      'invalid active player ID': { ...state, activePlayerId: 1 },
      'invalid last action': { ...state, lastAction: { playerId: player.id, type: 'call', amount: null } },
      'invalid showdown result': { ...state, showdownResult: { endedByFold: true, handResults: null } },
      'deck property': { ...state, deck: undefined },
      'invalid variant': { ...state, config: { ...state.config, variant: 'omaha' } },
      'too few seats for standard': { ...state, config: { ...state.config, variant: 'standard', maxPlayers: 3 } },
      'too few seats for short_deck': { ...state, config: { ...state.config, variant: 'short_deck', maxPlayers: 2 } },
    };
    for (const [reason, invalidState] of Object.entries(invalidStates)) {
      expect.soft(isProtocolMessage({ ...message, state: invalidState }), reason).toBe(false);
    }

    const shortDeckTable = createTable({
      config: { variant: 'short_deck', maxPlayers: 3 },
      fillBots: true,
    });
    const shortDeckState = sanitizeStateForPlayer(
      startHand(shortDeckTable, createSeededRng(23)),
      'bot-0'
    );
    expect(isProtocolMessage({ ...message, state: shortDeckState })).toBe(true);

    // Tournament and cash snapshot validation
    const tourneyTable = createTable({
      config: { mode: 'tournament', maxPlayers: 5, blindIntervalHands: 10 },
      fillBots: true,
    });
    const tourneyState = sanitizeStateForPlayer(
      startHand(tourneyTable, createSeededRng(24)),
      'bot-0'
    );
    expect(isProtocolMessage({ ...message, state: tourneyState })).toBe(true);

    const invalidTourneyStates = {
      'invalid mode': { ...tourneyState, config: { ...tourneyState.config, mode: 'sit_and_go' } },
      'negative blindIntervalHands': {
        ...tourneyState,
        config: { ...tourneyState.config, blindIntervalHands: -1 },
      },
      'zero baseSmallBlind': {
        ...tourneyState,
        config: { ...tourneyState.config, baseSmallBlind: 0 },
      },
      'baseBigBlind < baseSmallBlind': {
        ...tourneyState,
        config: { ...tourneyState.config, baseSmallBlind: 20, baseBigBlind: 10 },
      },
      'zero blindLevel': { ...tourneyState, blindLevel: 0 },
      'zero handsUntilNextBlind': { ...tourneyState, handsUntilNextBlind: 0 },
      'empty tournamentWinnerId': { ...tourneyState, tournamentWinnerId: '   ' },
      'numeric tournamentWinnerId': { ...tourneyState, tournamentWinnerId: 123 },
    };
    for (const [reason, invalidState] of Object.entries(invalidTourneyStates)) {
      expect.soft(isProtocolMessage({ ...message, state: invalidState }), reason).toBe(false);
    }

    // Squid Game snapshot validation (both null and populated lastSquidSettlement)
    const squidTable = createTable({
      config: { variant: 'short_deck', maxPlayers: 3, squidGameEnabled: true },
      fillBots: true,
    });
    const squidHand = startHand(squidTable, createSeededRng(25));
    const squidNullSnapshot = sanitizeStateForPlayer(squidHand, 'bot-0');
    expect(isProtocolMessage({ ...message, state: squidNullSnapshot })).toBe(true);

    const populatedSettlementState = {
      ...squidNullSnapshot,
      squidRound: 2,
      lastSquidSettlement: {
        round: 1,
        loserId: 'bot-2',
        loserName: 'Daniel Negreanu',
        penaltyPerWinner: 40,
        payouts: { 'bot-0': 40, 'bot-1': 40 },
        totalPaid: 80,
      },
    };
    expect(isProtocolMessage({ ...message, state: populatedSettlementState })).toBe(true);

    const invalidSquidStates = {
      'non-boolean squidGameEnabled': {
        ...squidNullSnapshot,
        config: { ...squidNullSnapshot.config, squidGameEnabled: 'yes' },
      },
      'negative player squidCount': {
        ...squidNullSnapshot,
        players: [
          { ...squidNullSnapshot.players[0], squidCount: -1 },
          ...squidNullSnapshot.players.slice(1),
        ],
      },
      'fractional player squidCount': {
        ...squidNullSnapshot,
        players: [
          { ...squidNullSnapshot.players[0], squidCount: 1.5 },
          ...squidNullSnapshot.players.slice(1),
        ],
      },
      'zero squidRound': { ...squidNullSnapshot, squidRound: 0 },
      'zero settlement round': {
        ...populatedSettlementState,
        lastSquidSettlement: { ...populatedSettlementState.lastSquidSettlement, round: 0 },
      },
      'empty settlement loserName': {
        ...populatedSettlementState,
        lastSquidSettlement: { ...populatedSettlementState.lastSquidSettlement, loserName: '  ' },
      },
      'negative settlement payout': {
        ...populatedSettlementState,
        lastSquidSettlement: {
          ...populatedSettlementState.lastSquidSettlement,
          payouts: { 'bot-0': -10 },
        },
      },
      'fractional settlement totalPaid': {
        ...populatedSettlementState,
        lastSquidSettlement: { ...populatedSettlementState.lastSquidSettlement, totalPaid: 40.5 },
      },
    };
    for (const [reason, invalidState] of Object.entries(invalidSquidStates)) {
      expect.soft(isProtocolMessage({ ...message, state: invalidState }), reason).toBe(false);
    }
  });

  // CHANGED: Timing probes accept only correlated, nonnegative integer wire values.
  it('validates RIT timing requests and replies', () => {
    const request = { type: 'RIT_TIMING_REQUEST', requestId: 1, handNumber: 1, ritDeadlineAt: 10_100 };
    const reply = { type: 'RIT_TIMING_REPLY', requestId: 1, remainingMs: 8_000 };
    expect(isProtocolMessage(request)).toBe(true);
    expect(isProtocolMessage(reply)).toBe(true);
    expect(isProtocolMessage({ ...request, requestId: 0 })).toBe(false);
    expect(isProtocolMessage({ ...request, handNumber: -1 })).toBe(false);
    expect(isProtocolMessage({ ...request, ritDeadlineAt: '10100' })).toBe(false);
    expect(isProtocolMessage({ ...reply, requestId: undefined })).toBe(false);
    for (const remainingMs of [-1, 0.5, NaN, Infinity]) {
      expect(isProtocolMessage({ ...reply, remainingMs })).toBe(false);
    }
  });

  it('redacts opponents hole cards and deck pre-showdown while keeping viewer own cards', () => {
    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      players: [
        { id: 'p0', name: 'Alice' },
        { id: 'p1', name: 'Bob' },
        { id: 'p2', name: 'Carol' },
        { id: 'p3', name: 'Dave' },
        { id: 'p4', name: 'Eve' },
      ],
    });
    state = startHand(state, createSeededRng(99));

    const snapshotForBob = sanitizeStateForPlayer(state, 'p1');
    expect('deck' in snapshotForBob).toBe(false);

    for (const p of snapshotForBob.players) {
      expect(p.holeCardCount).toBe(2);
      if (p.id === 'p1') {
        expect(p.holeCards).toHaveLength(2);
        expect(p.holeCards).toEqual(state.players.find((orig) => orig.id === 'p1')!.holeCards);
      } else {
        expect(p.holeCards).toBeNull();
      }
    }
  });

  it('reveals only non-folded contenders at showdown (including busted all-in contenders) and hides folded hands', () => {
    const card = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 100 },
      players: [
        { id: 'p0', name: 'Alice', seatIndex: 0, stack: 100 },
        { id: 'p1', name: 'Bob', seatIndex: 1, stack: 100 },
        { id: 'p2', name: 'Carol', seatIndex: 2, stack: 100 },
        { id: 'p3', name: 'Dave', seatIndex: 3, stack: 100 },
        { id: 'p4', name: 'Eve', seatIndex: 4, stack: 100 },
      ],
    });

    state = startHand(state, createSeededRng(10));
    state.deck = [
      card('A', 'spades'),
      card('K', 'spades'),
      card('Q', 'diamonds'),
      card('7', 'clubs'),
      card('2', 'hearts'),
    ];
    state.players[0].holeCards = [card('A', 'hearts'), card('A', 'clubs')]; // Winner
    state.players[1].holeCards = [card('3', 'clubs'), card('4', 'diamonds')]; // Busted all-in contender
    state.players[2].holeCards = [card('9', 'hearts'), card('8', 'clubs')]; // Folds
    state.players[3].holeCards = [card('6', 'hearts'), card('5', 'clubs')]; // Folds
    state.players[4].holeCards = [card('T', 'hearts'), card('J', 'clubs')]; // Folds

    // p3 (UTG) folds, p4 (CO) folds, p0 (D) all-in, p1 (SB) calls all-in, p2 (BB) folds
    state = applyAction(state, 'p3', { type: 'fold' });
    state = applyAction(state, 'p4', { type: 'fold' });
    state = applyAction(state, 'p0', { type: 'all_in' });
    state = applyAction(state, 'p1', { type: 'call' });
    state = applyAction(state, 'p2', { type: 'fold' });

    expect(state.phase).toBe('showdown');
    expect(state.showdownResult!.endedByFold).toBe(false);

    // Snapshot for Carol (p2, who folded):
    // - Carol sees her own hole cards
    // - Alice (p0) and Bob (p1, even though busted!) are revealed because they reached showdown
    // - Dave (p3) and Eve (p4) folded, so their hole cards stay hidden (null)
    const snapshotForCarol = sanitizeStateForPlayer(state, 'p2');
    expect(isProtocolMessage({
      type: 'STATE_SNAPSHOT', viewerPlayerId: 'p2', state: snapshotForCarol, sentAt: 100,
    })).toBe(true); // CHANGED
    const byId = new Map(snapshotForCarol.players.map((p) => [p.id, p]));

    expect(byId.get('p0')!.holeCards).not.toBeNull();
    expect(byId.get('p1')!.holeCards).not.toBeNull();
    expect(byId.get('p1')!.status).toBe('busted');
    expect(byId.get('p2')!.holeCards).not.toBeNull(); // viewer's own folded cards
    expect(byId.get('p3')!.holeCards).toBeNull(); // opponent who folded
    expect(byId.get('p4')!.holeCards).toBeNull(); // opponent who folded
  });

  it('keeps all opponents hole cards hidden when a hand ends by fold without showdown', () => {
    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      fillBots: true,
    });
    state = startHand(state, createSeededRng(17));

    // UTG raises, everyone else folds
    const raiser = state.activePlayerId!;
    state = applyAction(state, raiser, { type: 'raise', amount: 60 });
    while (state.phase !== 'showdown' && state.activePlayerId) {
      const legal = getLegalActions(state, state.activePlayerId);
      expect(legal.canFold).toBe(true);
      state = applyAction(state, state.activePlayerId, { type: 'fold' });
    }

    expect(state.phase).toBe('showdown');
    expect(state.showdownResult!.endedByFold).toBe(true);

    const snapshotForBot0 = sanitizeStateForPlayer(state, 'bot-0');
    for (const p of snapshotForBot0.players) {
      if (p.id === 'bot-0') {
        expect(p.holeCards).not.toBeNull();
      } else {
        expect(p.holeCards).toBeNull();
      }
    }
  });

  it('validates SHOW_CARDS_REQUEST, RABBIT_HUNT_REQUEST, TABLE_EMOTE whitelist, and V6 sanitized fields', () => {
    expect(isProtocolMessage({ type: 'SHOW_CARDS_REQUEST', playerId: 'p1' })).toBe(true);
    expect(isProtocolMessage({ type: 'SHOW_CARDS_REQUEST', playerId: '  ' })).toBe(false);
    expect(isProtocolMessage({ type: 'RABBIT_HUNT_REQUEST', playerId: 'p1' })).toBe(true);
    expect(isProtocolMessage({ type: 'RABBIT_HUNT_REQUEST', playerId: '' })).toBe(false);

    for (const emoteId of EMOTE_IDS) {
      expect(
        isProtocolMessage({
          type: 'TABLE_EMOTE',
          playerId: 'p1',
          emoteId,
          timestamp: 12345,
        })
      ).toBe(true);
    }
    expect(
      isProtocolMessage({
        type: 'TABLE_EMOTE',
        playerId: 'p1',
        emoteId: 'hacked_emote',
        timestamp: 12345,
      })
    ).toBe(false);
    expect(
      isProtocolMessage({
        type: 'TABLE_EMOTE',
        playerId: 'p1',
        emoteId: 'nice',
        timestamp: Number.NaN,
      })
    ).toBe(false);

    let state = createTable({
      config: { maxPlayers: 5, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      fillBots: true,
    });
    state = startHand(state, createSeededRng(77));
    const raiser = state.activePlayerId!;
    state = applyAction(state, raiser, { type: 'raise', amount: 60 });
    while (state.phase !== 'showdown' && state.activePlayerId) {
      state = applyAction(state, state.activePlayerId, { type: 'fold' });
    }
    state = revealWinningCards(state, raiser);
    state = rabbitHunt(state);

    const observer = state.players.find((p) => p.id !== raiser)!;
    const snap = sanitizeStateForPlayer(state, observer.id);
    expect('deck' in snap).toBe(false);
    expect(snap.revealedPlayerIds).toEqual([raiser]);
    expect(snap.rabbitCards).toHaveLength(5);
    expect(snap.players.find((p) => p.id === raiser)!.holeCards).not.toBeNull();
    // Other folded opponents remain redacted
    const otherFolded = snap.players.find((p) => p.id !== raiser && p.id !== observer.id)!;
    expect(otherFolded.holeCards).toBeNull();

    expect(
      isProtocolMessage({
        type: 'STATE_SNAPSHOT',
        viewerPlayerId: observer.id,
        state: snap,
        sentAt: 500,
      })
    ).toBe(true);
    expect(
      isProtocolMessage({
        type: 'STATE_SNAPSHOT',
        viewerPlayerId: observer.id,
        state: { ...snap, revealedPlayerIds: [123] },
        sentAt: 500,
      })
    ).toBe(false);
    expect(
      isProtocolMessage({
        type: 'STATE_SNAPSHOT',
        viewerPlayerId: observer.id,
        state: { ...snap, secondBoard: [{ rank: 'A', suit: 'spades' }] },
        sentAt: 500,
      })
    ).toBe(false);
  });

  it('strips Host-local playerHistory, handActions, and botStyle on wire and validates all 7 BotStyle values', () => {
    const rng = createSeededRng(77);
    let state = createTable({
      config: { maxPlayers: 6, smallBlind: 10, bigBlind: 20, startingStack: 1000 },
      fillBots: true,
    });
    state = startHand(state, rng);
    const actor = state.activePlayerId!;
    state = applyAction(state, actor, { type: 'raise', amount: 60 });

    // Confirm authoritative state tracks Host-local profiling data and bot personas
    expect(state.playerHistory && Object.keys(state.playerHistory).length).toBeGreaterThan(0);
    expect(state.handActions && state.handActions.length).toBeGreaterThan(0);
    expect(state.players.some((p) => p.botStyle !== undefined)).toBe(true);

    const viewerId = state.players[0].id;
    const snap = sanitizeStateForPlayer(state, viewerId);

    // Host-local AI state and botStyle must never appear on the wire
    expect('playerHistory' in snap).toBe(false);
    expect('handActions' in snap).toBe(false);
    expect(snap.players.every((p) => !('botStyle' in p) && p.botStyle === undefined)).toBe(true);

    const envelope = {
      type: 'STATE_SNAPSHOT' as const,
      viewerPlayerId: viewerId,
      state: snap,
      sentAt: 600,
    };
    expect(isProtocolMessage(envelope)).toBe(true);

    // Reject snapshots leaking playerHistory or handActions onto the wire
    expect(
      isProtocolMessage({ ...envelope, state: { ...snap, playerHistory: {} } })
    ).toBe(false);
    expect(
      isProtocolMessage({ ...envelope, state: { ...snap, playerHistory: undefined } })
    ).toBe(false);
    expect(
      isProtocolMessage({ ...envelope, state: { ...snap, handActions: [] } })
    ).toBe(false);
    expect(
      isProtocolMessage({ ...envelope, state: { ...snap, handActions: undefined } })
    ).toBe(false);

    // Accept all 7 BotStyle values if received from another peer, reject invalid ones
    const allStyles = [
      'tight-aggressive',
      'loose-aggressive',
      'calling-station',
      'nit',
      'balanced',
      'aggressive',
      'loose-passive',
    ] as const;
    for (const style of allStyles) {
      const players = snap.players.map((p, idx) => (idx === 0 ? { ...p, botStyle: style } : p));
      expect(isProtocolMessage({ ...envelope, state: { ...snap, players } })).toBe(true);
    }
    const invalidStylePlayers = snap.players.map((p, idx) =>
      idx === 0 ? { ...p, botStyle: 'maniac' } : p
    );
    expect(
      isProtocolMessage({ ...envelope, state: { ...snap, players: invalidStylePlayers } })
    ).toBe(false);

    // Validate optional config.aiDifficulty
    for (const aiDifficulty of ['casual', 'regular', 'shark'] as const) {
      expect(
        isProtocolMessage({
          ...envelope,
          state: { ...snap, config: { ...snap.config, aiDifficulty } },
        })
      ).toBe(true);
    }
    expect(
      isProtocolMessage({
        ...envelope,
        state: { ...snap, config: { ...snap.config, aiDifficulty: 'godmode' } },
      })
    ).toBe(false);
  });
});
