import { it, expect } from 'vitest';
import { createTable, startHand, applyAction, getLegalActions, submitRunItTwiceVote } from '../index';
import { isProtocolMessage, sanitizeStateForPlayer } from '../../network/protocol';

// CHANGED: Exercise multi-way side pots and redaction together over deterministic deals.
it('conserves chips and validates each private view through 320 varied hands', () => {
  let seed = 1849;
  const rng = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  for (let i = 0; i < 320; i++) {
    const players = Array.from({ length: 2 + i % 8 }, (_, seat) => ({
      id: String(seat), name: String(seat), stack: 1 + Math.floor(rng() * 180),
    }));
    const chips = players.reduce((sum, p) => sum + p.stack, 0);
    const variant = i % 16 < 8 ? 'standard' : 'short_deck';
    let state = startHand(createTable({ players, config: { variant, maxPlayers: 9 } }), rng);
    for (let step = 0; step < 100; step++) {
      for (const { id } of players) {
        const view = sanitizeStateForPlayer(state, id);
        expect(isProtocolMessage({ type: 'STATE_SNAPSHOT', viewerPlayerId: id, state: view, sentAt: 1 })).toBe(true);
        if (state.phase !== 'showdown') {
          expect(view.players.every(p => p.id === id || p.holeCards === null)).toBe(true);
        }
      }
      expect(state.players.reduce((n, p) => n + p.stack + p.totalCommitted, 0)).toBe(chips);
      if (state.phase === 'showdown') break;
      if (state.runItTwicePrompt) {
        const prompt = state.runItTwicePrompt;
        const voter = prompt.eligiblePlayerIds.find(id => !prompt.votes[id])!;
        state = submitRunItTwiceVote(state, voter, i % 3 ? 2 : 1);
      } else {
        const actor = state.activePlayerId!;
        const legal = getLegalActions(state, actor);
        const type = legal.allowedActions[Math.floor(rng() * legal.allowedActions.length)];
        const amount = type === 'bet' ? legal.minBet : type === 'raise' ? legal.minRaiseTo : undefined;
        state = applyAction(state, actor, { type, amount });
      }
    }
    expect(state.phase).toBe('showdown');
  }
});
