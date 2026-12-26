import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseBotAction } from '../../engine';
import { useTableStore } from '../useTableStore';

vi.mock('../../engine', async (importOriginal) => {
  const engine = await importOriginal<typeof import('../../engine')>();
  return { ...engine, chooseBotAction: vi.fn(engine.chooseBotAction) };
});

function playToShowdownByFolding(botDelayMs = 10) {
  for (let step = 0; step < 60; step++) {
    const state = useTableStore.getState().gameState!;
    if (state.phase === 'showdown') return state;
    if (state.activePlayerId === 'local-host') {
      useTableStore.getState().performAction({ type: 'fold' });
    }
    vi.advanceTimersByTime(botDelayMs + 5);
  }
  return useTableStore.getState().gameState!;
}

describe('Manual next-hand & 3x AI animation sync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useTableStore.getState().leaveTable();
    useTableStore.setState({
      localPlayerId: 'local-host',
      settings: {
        nickname: '测试玩家',
        variant: 'standard',
        mode: 'cash',
        maxPlayers: 5,
        presetId: '10-20',
        stackDepthBB: 250,
        squidGameEnabled: false,
        fillBotsInHost: true,
        runItTwiceEnabled: false,
        soundEnabled: true,
      },
    });
  });

  afterEach(() => {
    useTableStore.getState().leaveTable();
    vi.mocked(chooseBotAction).mockReset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('does NOT auto-advance after fold-out or showdown in solo mode and advances cleanly on manual startNextHand', () => {
    useTableStore.getState().startSoloGame({ botDelayMs: 10 });
    const settled = playToShowdownByFolding(10);
    expect(settled.phase).toBe('showdown');
    expect(settled.handNumber).toBe(1);

    // Must remain on hand 1 showdown after 1.5s, 3.2s, and 10s
    vi.advanceTimersByTime(1500);
    expect(useTableStore.getState().gameState?.handNumber).toBe(1);
    expect(useTableStore.getState().gameState?.phase).toBe('showdown');

    vi.advanceTimersByTime(1700);
    expect(useTableStore.getState().gameState?.handNumber).toBe(1);
    expect(useTableStore.getState().gameState?.phase).toBe('showdown');

    vi.advanceTimersByTime(10000);
    expect(useTableStore.getState().gameState?.handNumber).toBe(1);
    expect(useTableStore.getState().gameState?.phase).toBe('showdown');

    // Manual startNextHand advances cleanly to hand 2
    useTableStore.getState().startNextHand();
    expect(useTableStore.getState().gameState?.handNumber).toBe(2);
    expect(useTableStore.getState().gameState?.phase).toBe('preflop');
  });

  it('does NOT auto-advance after Run It Twice showdown in solo mode', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.mocked(chooseBotAction).mockImplementation((state, playerId) => ({
      type: playerId === state.players[1].id ? 'call' : 'fold',
    }));
    useTableStore.setState(({ settings }) => ({
      settings: { ...settings, runItTwiceEnabled: true },
    }));

    useTableStore.getState().startSoloGame({ botDelayMs: 10 });
    vi.advanceTimersByTime(20);
    expect(useTableStore.getState().gameState?.activePlayerId).toBe('local-host');
    useTableStore.getState().performAction({ type: 'all_in' });
    vi.advanceTimersByTime(20);
    expect(useTableStore.getState().gameState?.runItTwicePrompt?.eligiblePlayerIds).toHaveLength(2);
    expect(useTableStore.getState().runItTwiceDeadlineAt).toBeNull();
    // Solo mode has NO timeout even after 20s
    vi.advanceTimersByTime(20_000);
    expect(useTableStore.getState().gameState?.phase).toBe('preflop');
    useTableStore.getState().submitRunItTwiceVote(2);
    vi.advanceTimersByTime(400);

    expect(useTableStore.getState().gameState?.phase).toBe('showdown');
    expect(useTableStore.getState().gameState?.secondBoard).toHaveLength(5);
    expect(
      useTableStore.getState().notices.some((n) => n.message === '全员同意发 2 次！')
    ).toBe(true);

    vi.advanceTimersByTime(20_000);
    expect(useTableStore.getState().gameState?.handNumber).toBe(1);
    expect(useTableStore.getState().gameState?.phase).toBe('showdown');

    useTableStore.getState().startNextHand();
    expect(useTableStore.getState().gameState?.handNumber).toBe(2);
  });

  it('cleans up cleanly on leaveTable', () => {
    useTableStore.getState().startSoloGame({ botDelayMs: 10 });
    const settled = playToShowdownByFolding(10);
    expect(settled.phase).toBe('showdown');

    useTableStore.getState().leaveTable();
    expect(useTableStore.getState().mode).toBe('lobby');
    expect(useTableStore.getState().gameState).toBeNull();

    vi.advanceTimersByTime(10_000);
    expect(useTableStore.getState().gameState).toBeNull();
  });

  it('delays AI bot action during 3x initial hole-card dealing animation and skips lock under reduced motion', () => {
    useTableStore.getState().startSoloGame();
    const initial = useTableStore.getState().gameState!;
    expect(initial.handNumber).toBe(1);
    expect(initial.phase).toBe('preflop');

    // 5-handed 3x hole-card deal is 2340ms; at 1500ms no bot action should have executed yet
    vi.advanceTimersByTime(1500);
    expect(useTableStore.getState().gameState?.lastAction).toBeNull();

    // Under prefers-reduced-motion, lock is 0ms (2100ms clears the 2000ms max tiered AI delay while remaining below the 2340ms dealing lock)
    useTableStore.getState().leaveTable();
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    useTableStore.getState().startSoloGame();
    vi.advanceTimersByTime(2100);
    expect(useTableStore.getState().gameState?.lastAction).not.toBeNull();
  });
});
