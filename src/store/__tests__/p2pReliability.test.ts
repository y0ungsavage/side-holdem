import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as engine from '../../engine'; // CHANGED
import { createTable } from '../../engine';
import { setLocale, t } from '../../i18n';
import { sanitizeStateForPlayer, type ProtocolMessage, type TrysteroRoomFactory } from '../../network';
import {
  GUEST_JOIN_RETRY_INTERVAL_MS,
  GUEST_JOIN_SLOW_NOTICE_MS,
  GUEST_JOIN_TIMEOUT_MS,
  useTableStore,
} from '../useTableStore';

interface MockPeerHarness {
  factory: TrysteroRoomFactory;
  sendMock: ReturnType<typeof vi.fn>;
  leaveMock: ReturnType<typeof vi.fn>;
  emitJoin: (peerId: string) => void;
  emitLeave: (peerId: string) => void;
  emitMsg: (data: unknown, peerId: string) => void;
}

function createHarness(): MockPeerHarness {
  let onJoin: ((peerId: string) => void) | null = null;
  let onLeave: ((peerId: string) => void) | null = null;
  let onMsg: ((data: unknown, peerId: string) => void) | null = null;
  const sendMock = vi.fn();
  const leaveMock = vi.fn();

  const factory = vi.fn<TrysteroRoomFactory>(() => ({
    makeAction: () => [
      sendMock,
      (receiver) => {
        onMsg = receiver as (data: unknown, peerId: string) => void;
      },
    ],
    onPeerJoin: (cb) => {
      onJoin = cb;
    },
    onPeerLeave: (cb) => {
      onLeave = cb;
    },
    leave: leaveMock,
  }));

  return {
    factory,
    sendMock,
    leaveMock,
    emitJoin: (peerId) => onJoin?.(peerId),
    emitLeave: (peerId) => onLeave?.(peerId),
    emitMsg: (data, peerId) => onMsg?.(data, peerId),
  };
}

function makeSnapshot(viewerPlayerId: string, handNumber = 0, stack = 5000): ProtocolMessage {
  const table = createTable({
    players: [{ id: viewerPlayerId, name: 'Guest', seatIndex: 0 }],
  });
  const state = sanitizeStateForPlayer(table, viewerPlayerId);
  return {
    type: 'STATE_SNAPSHOT',
    viewerPlayerId,
    sentAt: Date.now(),
    sequence: 1,
    state: {
      ...state,
      handNumber,
      players: state.players.map((p) => ({ ...p, stack })),
    },
  };
}

describe('P2P reliability, retries, timeout teardown, and deduplication', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useTableStore.getState().leaveTable();
    useTableStore.setState({
      localPlayerId: 'guest-p1',
      settings: {
        nickname: '访客测试',
        variant: 'standard',
        mode: 'cash',
        maxPlayers: 5,
        presetId: '10-20',
        stackDepthBB: 250,
        squidGameEnabled: false,
        fillBotsInHost: false,
        runItTwiceEnabled: false,
        soundEnabled: true,
      },
    });
  });

  afterEach(() => {
    useTableStore.getState().leaveTable();
    setLocale('zh-CN');
    vi.useRealTimers();
  });

  // CHANGED: Exercise host and guest callbacks through the wire validator.
  function hostWithGuests(...ids: string[]) {
    const h = createHarness();
    useTableStore.getState().createHostRoom({ roomCode: 'D3D9', roomFactory: h.factory });
    for (const id of ids) {
      h.emitJoin(id);
      h.emitMsg({ type: 'JOIN_REQUEST', playerId: id, playerName: id }, id);
    }
    return h;
  }

  it('keeps object prototype keys out of payout and vote maps', () => {
    hostWithGuests('constructor', '__proto__', ' toString ');
    expect(useTableStore.getState().gameState?.players).toHaveLength(1);
  });

  it('ignores duplicate join callbacks and late frames after peer departure', () => {
    const h = createHarness();
    useTableStore.getState().joinGuestRoom('D3D9', { roomFactory: h.factory });
    h.emitJoin('host');
    h.emitJoin('host');
    expect.soft(h.sendMock).toHaveBeenCalledTimes(1);
    h.emitMsg(makeSnapshot('guest-p1'), 'host');
    h.emitLeave('host');
    h.emitMsg({ ...makeSnapshot('guest-p1'), sequence: 2 }, 'host');
    expect(useTableStore.getState().hostOffline).toBe(true);
  });

  it('ignores late queue notices once seated and echoes the accepted sequence', () => {
    const h = createHarness();
    useTableStore.getState().joinGuestRoom('D3D9', { roomFactory: h.factory });
    h.emitJoin('host');
    h.emitMsg(makeSnapshot('guest-p1'), 'host');
    h.emitMsg({ type: 'ROOM_NOTICE', code: 'QUEUED_FOR_NEXT_HAND', level: 'info',
      message: 'queued', timestamp: Date.now() }, 'host');
    expect.soft(useTableStore.getState().connectionPhase).toBe('connected');
    useTableStore.getState().performAction({ type: 'check' });
    expect(h.sendMock).toHaveBeenLastCalledWith(expect.objectContaining({ expectedSequence: 1 }), 'host');
  });

  it('does not extend a human turn when another seat drops', () => {
    const h = hostWithGuests('a', 'b');
    useTableStore.getState().startNextHand();
    const { turnDeadlineAt, gameState } = useTableStore.getState();
    expect(turnDeadlineAt).toBeGreaterThan(Date.now());
    vi.advanceTimersByTime(12000);
    h.emitLeave(gameState?.activePlayerId === 'a' ? 'b' : 'a');
    expect(useTableStore.getState().turnDeadlineAt).toBe(turnDeadlineAt);
  });

  // CHANGED: A resync in the middle of a turn must not show a fresh 25 seconds.
  it('translates remaining turn time across host and guest wall clocks', () => {
    const h = hostWithGuests('a');
    useTableStore.getState().startNextHand();
    vi.advanceTimersByTime(12000);
    h.emitMsg({ type: 'JOIN_REQUEST', playerId: 'a', playerName: 'a' }, 'a');
    const snapshot = h.sendMock.mock.calls.at(-1)![0];
    expect.soft(snapshot.turnRemainingMs).toBe(13000);
    useTableStore.getState().leaveTable();
    useTableStore.setState({ localPlayerId: 'a' });
    vi.setSystemTime(Date.now() + 60000);
    const guest = createHarness();
    useTableStore.getState().joinGuestRoom('D3D9', { roomFactory: guest.factory });
    guest.emitJoin('host');
    guest.emitMsg(snapshot, 'host');
    expect(useTableStore.getState().turnDeadlineAt).toBe(Date.now() + 13000);
    guest.emitLeave('host');
    expect(useTableStore.getState().turnDeadlineAt).toBeNull();
  });

  it('rejects a replayed check when the big blind acts again on the flop', () => {
    const h = hostWithGuests('a');
    useTableStore.getState().startNextHand();
    useTableStore.getState().performAction({ type: 'call' });
    const expectedSequence = h.sendMock.mock.calls.at(-1)![0].sequence;
    const check = { type: 'PLAYER_ACTION', playerId: 'a', handNumber: 1, action: { type: 'check' }, expectedSequence };
    h.emitMsg(check, 'a');
    expect(useTableStore.getState().gameState?.phase).toBe('flop');
    h.emitMsg(check, 'a');
    expect(useTableStore.getState().gameState?.activePlayerId).toBe('a');
  });

  it('limits guest start requests to the first deal and the bound identity', () => {
    const h = hostWithGuests('a');
    h.emitMsg({ type: 'START_HAND', requestedBy: 'other' }, 'a');
    expect.soft(useTableStore.getState().gameState?.phase).toBe('waiting');
    h.emitMsg({ type: 'START_HAND', requestedBy: 'a' }, 'a');
    useTableStore.getState().performAction({ type: 'fold' });
    h.emitMsg({ type: 'START_HAND', requestedBy: 'a' }, 'a');
    expect(useTableStore.getState().gameState?.phase).toBe('showdown');
  });

  it('blocks a delayed reveal request for a previous fold win', () => {
    const h = hostWithGuests('a');
    useTableStore.getState().startNextHand();
    useTableStore.getState().performAction({ type: 'fold' });
    h.emitMsg({ type: 'SHOW_CARDS_REQUEST', playerId: 'a', expectedSequence: 1 }, 'a');
    expect(useTableStore.getState().gameState?.revealedPlayerIds).toEqual([]);
  });

  it('retries JOIN_REQUEST on peer join and interval until first valid snapshot arrives', () => {
    const harness = createHarness();
    useTableStore.getState().joinGuestRoom('R2T3', {
      roomFactory: harness.factory,
      joinTimeoutMs: 15_000,
      joinRetryIntervalMs: GUEST_JOIN_RETRY_INTERVAL_MS,
    });

    expect(useTableStore.getState().connectionPhase).toBe('connecting_relay');

    // Peer joins -> immediately transitions to waiting_for_host and sends JOIN_REQUEST
    harness.emitJoin('host-peer');
    expect(useTableStore.getState().connectionPhase).toBe('waiting_for_host');
    expect(harness.sendMock).toHaveBeenCalledTimes(1);
    expect(harness.sendMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'JOIN_REQUEST', playerId: 'guest-p1' }),
      'host-peer'
    );

    // Retry fires twice before snapshot arrives
    vi.advanceTimersByTime(GUEST_JOIN_RETRY_INTERVAL_MS * 2);
    expect(harness.sendMock).toHaveBeenCalledTimes(3);

    // Valid snapshot arrives -> transitions to connected and stops retrying
    harness.emitMsg(makeSnapshot('guest-p1', 0), 'host-peer');
    expect(useTableStore.getState().connectionPhase).toBe('connected');
    expect(useTableStore.getState().connectionError).toBeNull();

    vi.advanceTimersByTime(GUEST_JOIN_RETRY_INTERVAL_MS * 4);
    expect(harness.sendMock).toHaveBeenCalledTimes(3);
  });

  it('tears down zombie room and surfaces join_timeout error when no host peer is found', () => {
    const harness = createHarness();
    useTableStore.getState().joinGuestRoom('N0H2'.replace('0', '2'), {
      roomFactory: harness.factory,
      joinTimeoutMs: 5_000,
      joinRetryIntervalMs: 1_000,
    });

    vi.advanceTimersByTime(5_000);

    expect(harness.leaveMock).toHaveBeenCalledTimes(1);
    expect(useTableStore.getState().connectionPhase).toBe('error');
    expect(useTableStore.getState().connectionError?.code).toBe('join_timeout');
    expect(useTableStore.getState().connectionError?.canRetry).toBe(true);
    expect(useTableStore.getState().lastJoinRoomCode).toBe('N2H2');

    // No zombie sends after timeout
    vi.advanceTimersByTime(5_000);
    expect(harness.sendMock).not.toHaveBeenCalled();
  });

  it('tears down zombie room and surfaces handshake_timeout with VPN/NAT guidance when peer connected without snapshot', () => {
    const harness = createHarness();
    useTableStore.getState().joinGuestRoom('V7P8', {
      roomFactory: harness.factory,
      joinTimeoutMs: 4_000,
      joinRetryIntervalMs: 1_500,
    });

    harness.emitJoin('host-peer');
    expect(harness.sendMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(4_000);

    expect(harness.leaveMock).toHaveBeenCalledTimes(1);
    expect(useTableStore.getState().connectionPhase).toBe('error');
    const error = useTableStore.getState().connectionError;
    expect(error?.code).toBe('handshake_timeout');
    expect(error?.message).toContain('VPN');
    expect(error?.message).toContain('UDP');

    const countAtTimeout = harness.sendMock.mock.calls.length;
    vi.advanceTimersByTime(6_000);
    expect(harness.sendMock).toHaveBeenCalledTimes(countAtTimeout);
  });

  it('surfaces host_disconnected error cleanly on mid-game host disconnect', () => {
    const harness = createHarness();
    useTableStore.getState().joinGuestRoom('H4D5', {
      roomFactory: harness.factory,
    });

    harness.emitJoin('host-peer');
    harness.emitMsg(makeSnapshot('guest-p1', 1), 'host-peer');
    expect(useTableStore.getState().connectionPhase).toBe('connected');

    harness.emitLeave('host-peer');
    expect(useTableStore.getState().hostOffline).toBe(true);
    expect(useTableStore.getState().connectionPhase).toBe('disconnected');
    expect(useTableStore.getState().connectionError?.code).toBe('host_disconnected');
  });

  it('deduplicates identical per-peer STATE_SNAPSHOT payloads on host broadcasts', () => {
    const harness = createHarness();
    useTableStore.setState({ localPlayerId: 'host-p1' });
    useTableStore.getState().createHostRoom({
      roomCode: 'D3D9',
      roomFactory: harness.factory,
      botDelayMs: 10,
    });

    harness.emitJoin('peer-guest');
    harness.emitMsg(
      {
        type: 'JOIN_REQUEST',
        playerId: 'guest-p2',
        playerName: 'Guest2',
      },
      'peer-guest'
    );

    const snapshotCallsAfterJoin = harness.sendMock.mock.calls.filter(
      ([msg]) => (msg as ProtocolMessage).type === 'STATE_SNAPSHOT'
    ).length;
    expect(snapshotCallsAfterJoin).toBe(1);

    // Calling requestRebuy at full stack throws/no-ops -> no duplicate snapshot
    useTableStore.getState().requestRebuy();
    // Calling requestShowCards when not ended by fold no-ops -> no duplicate snapshot
    useTableStore.getState().requestShowCards();
    // Calling requestRabbitHunt when not ended by fold no-ops -> no duplicate snapshot
    useTableStore.getState().requestRabbitHunt();

    const snapshotCallsAfterNoOps = harness.sendMock.mock.calls.filter(
      ([msg]) => (msg as ProtocolMessage).type === 'STATE_SNAPSHOT'
    ).length;
    expect(snapshotCallsAfterNoOps).toBe(1);

    // Starting a hand actually changes state -> sends a new snapshot
    useTableStore.getState().startNextHand();
    const snapshotCallsAfterStart = harness.sendMock.mock.calls.filter(
      ([msg]) => (msg as ProtocolMessage).type === 'STATE_SNAPSHOT'
    ).length;
    expect(snapshotCallsAfterStart).toBe(2);
  });

  it('handles relay creation failure gracefully by surfacing relay_unreachable error', () => {
    const failingFactory = vi.fn<TrysteroRoomFactory>(() => {
      throw new Error('WebSocket blocked');
    });

    useTableStore.getState().joinGuestRoom('F8L9', {
      roomFactory: failingFactory,
    });

    expect(useTableStore.getState().mode).toBe('lobby');
    expect(useTableStore.getState().connectionPhase).toBe('error');
    const error = useTableStore.getState().connectionError;
    expect(error?.code).toBe('relay_unreachable');
    expect(error?.message).toContain('WebSocket blocked');
    expect(error?.canRetry).toBe(true);
  });

  it('classifies blocked signaling relays (0 open WebSockets) as relay_unreachable and clears active room', () => {
    const harness = createHarness();
    useTableStore.getState().joinGuestRoom('B2K3', {
      roomFactory: harness.factory,
      relaySocketsGetter: () => ({}),
      joinTimeoutMs: 3_000,
    });

    vi.advanceTimersByTime(3_000);

    expect(harness.leaveMock).toHaveBeenCalledTimes(1);
    expect(useTableStore.getState().mode).toBe('lobby');
    expect(useTableStore.getState().roomCode).toBeNull();
    expect(useTableStore.getState().lastJoinRoomCode).toBe('B2K3');
    expect(useTableStore.getState().connectionPhase).toBe('error');
    expect(useTableStore.getState().connectionError?.code).toBe('relay_unreachable');
  });

  it('keeps the initial snapshot deadline running after QUEUED_FOR_NEXT_HAND until a real snapshot arrives', () => {
    const harness = createHarness();
    useTableStore.getState().joinGuestRoom('Q2U3', {
      roomFactory: harness.factory,
      joinTimeoutMs: 4_000,
      joinRetryIntervalMs: 1_500,
    });

    harness.emitJoin('host-peer');
    harness.emitMsg(
      {
        type: 'ROOM_NOTICE',
        level: 'info',
        code: 'QUEUED_FOR_NEXT_HAND',
        message: '牌局进行中，本手结束后将自动入座',
        timestamp: Date.now(),
      },
      'host-peer'
    );

    expect(useTableStore.getState().connectionPhase).toBe('waiting_for_host');
    expect(useTableStore.getState().gameState).toBeNull();

    // Deadline must NOT have been cancelled by the queue notice
    vi.advanceTimersByTime(4_000);
    expect(harness.leaveMock).toHaveBeenCalledTimes(1);
    expect(useTableStore.getState().connectionPhase).toBe('error');
    expect(useTableStore.getState().connectionError?.code).toBe('handshake_timeout');
    expect(useTableStore.getState().mode).toBe('lobby');
    expect(useTableStore.getState().roomCode).toBeNull();
  });

  it('awaits pending room.leave() before creating a new room on immediate same-code retry', async () => {
    let resolveFirstLeave!: () => void;
    const firstLeavePromise = new Promise<void>((res) => {
      resolveFirstLeave = res;
    });

    let callIndex = 0;
    const roomEvents: Array<{ emitMsg: (data: unknown, peerId: string) => void }> = [];
    const factory = vi.fn<TrysteroRoomFactory>(() => {
      const idx = callIndex++;
      let onMsg: ((data: unknown, peerId: string) => void) | null = null;
      roomEvents.push({ emitMsg: (data, peerId) => onMsg?.(data, peerId) });
      return {
        makeAction: () => [
          vi.fn(),
          (receiver) => {
            onMsg = receiver as (data: unknown, peerId: string) => void;
          },
        ],
        onPeerJoin: () => {},
        onPeerLeave: () => {},
        leave: () => (idx === 0 ? firstLeavePromise : Promise.resolve()),
      };
    });

    useTableStore.getState().joinGuestRoom('R3T4', {
      roomFactory: factory,
      joinTimeoutMs: 10_000,
    });
    expect(factory).toHaveBeenCalledTimes(1);

    // Immediately retry same room code while first leave is still pending
    useTableStore.getState().joinGuestRoom('R3T4', {
      roomFactory: factory,
      joinTimeoutMs: 10_000,
    });
    // Must NOT call factory synchronously before first leave resolves
    expect(factory).toHaveBeenCalledTimes(1);

    // Stale message on departing room must be ignored
    roomEvents[0].emitMsg(makeSnapshot('guest-p1', 99), 'old-host');
    expect(useTableStore.getState().gameState).toBeNull();

    resolveFirstLeave();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(factory).toHaveBeenCalledTimes(2);
    expect(useTableStore.getState().mode).toBe('guest');
    expect(useTableStore.getState().roomCode).toBe('R3T4');
  });

  it('supports retryJoin after synchronous host room creation failure', () => {
    let attempts = 0;
    const origJoinRoom = createHarness().factory;
    useTableStore.setState({ localPlayerId: 'host-retry' });

    const failingFactory = vi.fn<TrysteroRoomFactory>(() => {
      attempts++;
      throw new Error('relay down');
    });

    useTableStore.getState().createHostRoom({
      roomCode: 'H8R9',
      roomFactory: failingFactory,
    });

    expect(useTableStore.getState().mode).toBe('lobby');
    expect(useTableStore.getState().lastJoinRoomCode).toBe('H8R9');
    expect(useTableStore.getState().lastConnectionAttempt).toBe('host');
    expect(useTableStore.getState().connectionError?.code).toBe('relay_unreachable');
    expect(attempts).toBe(1);

    // retryJoin attempts host room creation again (never silently inert)
    const beforeState = useTableStore.getState();
    expect(beforeState.lastJoinRoomCode).toBe('H8R9');
    expect(beforeState.lastConnectionAttempt).toBe('host');
    expect(origJoinRoom).not.toHaveBeenCalled();

    // Verify retryJoin routes back to createHostRoom with same code
    const createSpy = vi.spyOn(useTableStore.getState(), 'createHostRoom');
    useTableStore.getState().retryJoin();
    expect(createSpy).toHaveBeenCalledWith({ roomCode: 'H8R9' });
    createSpy.mockRestore();
  });

  it('clears snapshot dedupe cache and suppresses unhandled rejection when sendToPeer fails', async () => {
    let failNextSend = true;
    const hooks: {
      onJoin: ((peerId: string) => void) | null;
      onMsg: ((data: unknown, peerId: string) => void) | null;
    } = { onJoin: null, onMsg: null };
    const sendMock = vi.fn((): Promise<void[]> => {
      if (failNextSend) {
        return Promise.reject(new Error('datachannel closed'));
      }
      return Promise.resolve([]);
    });

    const factory = vi.fn<TrysteroRoomFactory>(() => ({
      makeAction: () => [
        sendMock,
        (receiver) => {
          hooks.onMsg = receiver as (data: unknown, peerId: string) => void;
        },
      ],
      onPeerJoin: (cb) => {
        hooks.onJoin = cb;
      },
      onPeerLeave: () => {},
      leave: () => {},
    }));

    useTableStore.setState({ localPlayerId: 'host-dedupe' });
    useTableStore.getState().createHostRoom({
      roomCode: 'S5F6',
      roomFactory: factory,
      botDelayMs: 10,
    });

    hooks.onJoin?.('peer-1');
    hooks.onMsg?.(
      {
        type: 'JOIN_REQUEST',
        playerId: 'guest-1',
        playerName: 'Guest1',
      },
      'peer-1'
    );

    expect(sendMock).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    await Promise.resolve();

    // Next send succeeds because failed send evicted the cached payload
    failNextSend = false;
    useTableStore.getState().startNextHand();
    expect(sendMock).toHaveBeenCalledTimes(2);
  });

  // CHANGED: A failed resync must allow the next identical broadcast snapshot.
  it('retries an identical snapshot after a seated guest resync send rejects', async () => {
    vi.useRealTimers();
    const harness = createHarness();
    useTableStore.setState({ localPlayerId: 'host-resync' });
    const { createHostRoom, startNextHand } = useTableStore.getState();
    createHostRoom({ roomCode: 'S5F6', roomFactory: harness.factory });
    const joinRequest: ProtocolMessage = {
      type: 'JOIN_REQUEST',
      playerId: 'guest-resync',
      playerName: 'Guest',
    };
    harness.emitJoin('peer-1');
    harness.emitMsg(joinRequest, 'peer-1');
    expect(harness.sendMock).toHaveBeenCalledTimes(1);

    // Run the normal host sync without changing the snapshot payload.
    const startHand = vi.spyOn(engine, 'startHand').mockImplementation((state) => state);
    const onUnhandledRejection = vi.fn();
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      startNextHand();
      expect(harness.sendMock).toHaveBeenCalledTimes(1);

      harness.sendMock.mockRejectedValueOnce(new Error('resync datachannel closed'));
      harness.emitMsg(joinRequest, 'peer-1');
      expect(harness.sendMock).toHaveBeenCalledTimes(2);
      const [failedSnapshot] = harness.sendMock.mock.calls[1];

      await new Promise<void>((resolve) => setImmediate(resolve));
      expect.soft(onUnhandledRejection).not.toHaveBeenCalled();

      startNextHand();
      expect(harness.sendMock).toHaveBeenCalledTimes(3);
      expect(harness.sendMock).toHaveBeenLastCalledWith({
        ...failedSnapshot,
        sentAt: expect.any(Number),
        sequence: failedSnapshot.sequence + 1,
      }, 'peer-1');
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
      startHand.mockRestore();
    }
  });

  // CHANGED: Cover rejected broadcasts from both host emotes and peer forwarding.
  it('handles rejected TABLE_EMOTE broadcasts from the host and a seated peer', async () => {
    vi.useRealTimers();
    const harness = createHarness();
    useTableStore.setState({ localPlayerId: 'host-emote' });
    const { createHostRoom, sendEmote } = useTableStore.getState();
    createHostRoom({ roomCode: 'S5F6', roomFactory: harness.factory });
    harness.emitJoin('peer-1');
    harness.emitMsg({ type: 'JOIN_REQUEST', playerId: 'guest-emote', playerName: 'Guest' }, 'peer-1');
    harness.sendMock.mockClear();
    harness.sendMock
      .mockRejectedValueOnce(new Error('host emote broadcast failed'))
      .mockRejectedValueOnce(new Error('peer emote forwarding failed'));

    const onUnhandledRejection = vi.fn();
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      sendEmote('fire');
      harness.emitMsg({
        type: 'TABLE_EMOTE', playerId: 'guest-emote', emoteId: 'clap', timestamp: Date.now(),
      }, 'peer-1');

      expect(harness.sendMock).toHaveBeenCalledTimes(2);
      expect(harness.sendMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
        type: 'TABLE_EMOTE', playerId: 'host-emote', emoteId: 'fire',
      }));
      expect(harness.sendMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
        type: 'TABLE_EMOTE', playerId: 'guest-emote', emoteId: 'clap',
      }));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(onUnhandledRejection).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('shows a non-destructive 15s slow-connection notice and allows connecting before the 30s hard timeout', () => {
    expect(GUEST_JOIN_SLOW_NOTICE_MS).toBe(15_000);
    expect(GUEST_JOIN_TIMEOUT_MS).toBe(30_000);

    const harness = createHarness();
    useTableStore.getState().joinGuestRoom('S1L2'.replace('1', '2'), {
      roomFactory: harness.factory,
    });

    // At 14.999s, no slow notice yet
    vi.advanceTimersByTime(GUEST_JOIN_SLOW_NOTICE_MS - 1);
    expect(useTableStore.getState().notices).toHaveLength(0);
    expect(harness.leaveMock).not.toHaveBeenCalled();

    // At 15s, soft info notice appears without tearing down the session
    vi.advanceTimersByTime(1);
    expect(useTableStore.getState().mode).toBe('guest');
    expect(useTableStore.getState().connectionError).toBeNull();
    expect(harness.leaveMock).not.toHaveBeenCalled();
    expect(useTableStore.getState().notices).toHaveLength(1);
    expect(useTableStore.getState().notices[0].level).toBe('info');
    expect(useTableStore.getState().notices[0].message).toBe(t('notice.joinSlowConnecting'));

    // Guest connects at 22s (after 15s soft notice, before 30s hard timeout)
    vi.advanceTimersByTime(7_000);
    harness.emitJoin('host-peer');
    harness.emitMsg(makeSnapshot('guest-p1', 0), 'host-peer');
    expect(useTableStore.getState().connectionPhase).toBe('connected');
    expect(useTableStore.getState().connectionError).toBeNull();
    expect(harness.leaveMock).not.toHaveBeenCalled();

    // Advancing past 30s must NOT trigger timeout after successful join
    vi.advanceTimersByTime(20_000);
    expect(useTableStore.getState().connectionPhase).toBe('connected');
    expect(harness.leaveMock).not.toHaveBeenCalled();
  });

  it('localizes the 15s slow-connection notice in English and hard-aborts at 30s with NetworkErrorModal', () => {
    setLocale('en');
    const harness = createHarness();
    useTableStore.getState().joinGuestRoom('E3N4', {
      roomFactory: harness.factory,
    });

    vi.advanceTimersByTime(GUEST_JOIN_SLOW_NOTICE_MS);
    expect(useTableStore.getState().notices).toHaveLength(1);
    expect(useTableStore.getState().notices[0].message).toBe(t('notice.joinSlowConnecting', undefined, 'en'));
    expect(useTableStore.getState().mode).toBe('guest');
    expect(harness.leaveMock).not.toHaveBeenCalled();

    // Still alive at 29.999s
    vi.advanceTimersByTime(GUEST_JOIN_TIMEOUT_MS - GUEST_JOIN_SLOW_NOTICE_MS - 1);
    expect(useTableStore.getState().mode).toBe('guest');
    expect(harness.leaveMock).not.toHaveBeenCalled();

    // Hard timeout at 30s tears down room and surfaces NetworkErrorModal
    vi.advanceTimersByTime(1);
    expect(harness.leaveMock).toHaveBeenCalledTimes(1);
    expect(useTableStore.getState().mode).toBe('lobby');
    expect(useTableStore.getState().connectionPhase).toBe('error');
    expect(useTableStore.getState().connectionError?.code).toBe('join_timeout');
  });

  it('clears the 15s slow-connection timer on early join success, leaveTable, and retry without leaking notices', () => {
    // 1. Join success before 15s cancels the slow notice timer
    const joinHarness = createHarness();
    useTableStore.getState().joinGuestRoom('C2L3', {
      roomFactory: joinHarness.factory,
    });
    vi.advanceTimersByTime(5_000);
    joinHarness.emitJoin('host-peer');
    joinHarness.emitMsg(makeSnapshot('guest-p1', 0), 'host-peer');
    vi.advanceTimersByTime(30_000);
    expect(useTableStore.getState().notices).toHaveLength(0);

    // 2. leaveTable before 15s cancels the slow notice timer
    const leaveHarness = createHarness();
    useTableStore.getState().joinGuestRoom('L4V5', {
      roomFactory: leaveHarness.factory,
    });
    vi.advanceTimersByTime(10_000);
    useTableStore.getState().leaveTable();
    vi.advanceTimersByTime(25_000);
    expect(useTableStore.getState().notices).toHaveLength(0);

    // 3. Re-joining (retry) before 15s cancels the first timer so only the new session timer fires once
    const retryHarness1 = createHarness();
    const retryHarness2 = createHarness();
    useTableStore.getState().joinGuestRoom('R6T7', {
      roomFactory: retryHarness1.factory,
    });
    vi.advanceTimersByTime(10_000);
    useTableStore.getState().joinGuestRoom('R6T7', {
      roomFactory: retryHarness2.factory,
    });
    // 5s later (15s after first attempt, 5s after second) -> must NOT fire stale notice
    vi.advanceTimersByTime(5_000);
    expect(useTableStore.getState().notices).toHaveLength(0);
    // 10s later (15s after second attempt) -> fires exactly once
    vi.advanceTimersByTime(10_000);
    expect(useTableStore.getState().notices).toHaveLength(1);
    expect(useTableStore.getState().notices[0].message).toBe(t('notice.joinSlowConnecting'));
  });

  it('prevents stale timer and interval callbacks from clobbering a newer join attempt', () => {
    const capturedTimeouts: Array<() => void> = [];
    const capturedIntervals: Array<() => void> = [];
    const origSetTimeout = globalThis.setTimeout;
    const origSetInterval = globalThis.setInterval;

    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof fn === 'function') {
        capturedTimeouts.push(() => fn(...args));
      }
      return origSetTimeout(fn, delay, ...(args as []));
    }) as typeof setTimeout);

    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((
      fn: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof fn === 'function') {
        capturedIntervals.push(() => fn(...args));
      }
      return origSetInterval(fn, delay, ...(args as []));
    }) as typeof setInterval);

    try {
      const firstHarness = createHarness();
      const secondHarness = createHarness();

      useTableStore.getState().joinGuestRoom('A2B3', {
        roomFactory: firstHarness.factory,
      });
      const staleTimeouts = [...capturedTimeouts];
      const staleIntervals = [...capturedIntervals];
      expect(staleTimeouts.length).toBeGreaterThanOrEqual(2);
      expect(staleIntervals.length).toBeGreaterThanOrEqual(1);

      // Start a newer guest attempt before stale callbacks are manually invoked
      useTableStore.getState().joinGuestRoom('C4D5', {
        roomFactory: secondHarness.factory,
      });
      secondHarness.emitJoin('new-host');
      expect(secondHarness.sendMock).toHaveBeenCalledTimes(1);

      // Invoke all stale callbacks from the first attempt
      for (const cb of staleTimeouts) cb();
      for (const cb of staleIntervals) cb();

      // Newer attempt must still be active, have no error/slow notice, and keep retrying
      expect(useTableStore.getState().mode).toBe('guest');
      expect(useTableStore.getState().roomCode).toBe('C4D5');
      expect(useTableStore.getState().connectionError).toBeNull();
      expect(useTableStore.getState().notices).toHaveLength(0);

      vi.advanceTimersByTime(GUEST_JOIN_RETRY_INTERVAL_MS);
      expect(secondHarness.sendMock).toHaveBeenCalledTimes(2);

      // Newer attempt's own 15s slow notice and 30s timeout must still be intact
      vi.advanceTimersByTime(GUEST_JOIN_SLOW_NOTICE_MS - GUEST_JOIN_RETRY_INTERVAL_MS);
      expect(useTableStore.getState().notices).toHaveLength(1);
      expect(useTableStore.getState().notices[0].message).toBe(t('notice.joinSlowConnecting'));

      vi.advanceTimersByTime(GUEST_JOIN_TIMEOUT_MS - GUEST_JOIN_SLOW_NOTICE_MS);
      expect(secondHarness.leaveMock).toHaveBeenCalledTimes(1);
      expect(useTableStore.getState().mode).toBe('lobby');
    } finally {
      setTimeoutSpy.mockRestore();
      setIntervalSpy.mockRestore();
    }
  });

  it('clears the 15s slow-connection timer on host QUEUED_FOR_NEXT_HAND and dismisses an active slow notice on snapshot', () => {
    // Case A: queue-ack before 15s suppresses the 15s slow-connection notice
    const queuedHarness = createHarness();
    useTableStore.getState().joinGuestRoom('Q5A6', {
      roomFactory: queuedHarness.factory,
    });

    queuedHarness.emitJoin('host-peer');
    vi.advanceTimersByTime(5_000);
    queuedHarness.emitMsg(
      {
        type: 'ROOM_NOTICE',
        level: 'info',
        code: 'QUEUED_FOR_NEXT_HAND',
        message: '牌局进行中，本手结束后将自动入座',
        timestamp: Date.now(),
      },
      'host-peer'
    );

    vi.advanceTimersByTime(15_000);
    const slowNotices = useTableStore
      .getState()
      .notices.filter((n) => n.message === t('notice.joinSlowConnecting'));
    expect(slowNotices).toHaveLength(0);

    // Case B: slow notice shown at 15s is dismissed immediately when STATE_SNAPSHOT arrives
    const snapHarness = createHarness();
    useTableStore.getState().joinGuestRoom('S7N8', {
      roomFactory: snapHarness.factory,
    });
    vi.advanceTimersByTime(GUEST_JOIN_SLOW_NOTICE_MS);
    expect(useTableStore.getState().notices).toHaveLength(1);
    expect(useTableStore.getState().notices[0].message).toBe(t('notice.joinSlowConnecting'));

    snapHarness.emitJoin('host-peer');
    snapHarness.emitMsg(makeSnapshot('guest-p1', 0), 'host-peer');
    expect(
      useTableStore.getState().notices.filter((n) => n.message === t('notice.joinSlowConnecting'))
    ).toHaveLength(0);
  });

  it('emits only one offline notice when bound host departs and an unrelated last peer departs later', () => {
    const harness = createHarness();
    useTableStore.getState().joinGuestRoom('D8P9', {
      roomFactory: harness.factory,
    });

    harness.emitJoin('host-peer');
    harness.emitJoin('other-guest-peer');
    harness.emitMsg(makeSnapshot('guest-p1', 1), 'host-peer');
    expect(useTableStore.getState().peerCount).toBe(2);

    // Bound host departs first while another peer is still connected
    harness.emitLeave('host-peer');
    expect(useTableStore.getState().hostOffline).toBe(true);
    expect(useTableStore.getState().peerCount).toBe(1);
    expect(
      useTableStore.getState().notices.filter((n) => n.message === t('table.hostOffline'))
    ).toHaveLength(1);

    // Unrelated last peer departs afterward -> must NOT emit a second offline notice
    harness.emitLeave('other-guest-peer');
    expect(useTableStore.getState().peerCount).toBe(0);
    expect(
      useTableStore.getState().notices.filter((n) => n.message === t('table.hostOffline'))
    ).toHaveLength(1);
  });

  it('dismisses an active 15s slow-connection notice on 30s join timeout, manual leave, and retry', () => {
    // 1. 15s slow notice + 30s join timeout -> no stale slow-connection notice remains in lobby
    const timeoutHarness = createHarness();
    useTableStore.getState().joinGuestRoom('T3M0'.replace('0', '2'), {
      roomFactory: timeoutHarness.factory,
    });
    vi.advanceTimersByTime(GUEST_JOIN_SLOW_NOTICE_MS);
    expect(
      useTableStore.getState().notices.filter((n) => n.message === t('notice.joinSlowConnecting'))
    ).toHaveLength(1);

    vi.advanceTimersByTime(GUEST_JOIN_TIMEOUT_MS - GUEST_JOIN_SLOW_NOTICE_MS);
    expect(useTableStore.getState().mode).toBe('lobby');
    expect(useTableStore.getState().connectionError?.code).toBe('join_timeout');
    expect(
      useTableStore.getState().notices.filter((n) => n.message === t('notice.joinSlowConnecting'))
    ).toHaveLength(0);

    // 2. Manual leave after 15s slow notice -> no stale slow-connection notice remains
    const leaveHarness = createHarness();
    useTableStore.getState().joinGuestRoom('L5V6', {
      roomFactory: leaveHarness.factory,
    });
    vi.advanceTimersByTime(GUEST_JOIN_SLOW_NOTICE_MS);
    expect(
      useTableStore.getState().notices.filter((n) => n.message === t('notice.joinSlowConnecting'))
    ).toHaveLength(1);

    useTableStore.getState().leaveTable();
    expect(useTableStore.getState().mode).toBe('lobby');
    expect(
      useTableStore.getState().notices.filter((n) => n.message === t('notice.joinSlowConnecting'))
    ).toHaveLength(0);

    // 3. Retry after 15s slow notice -> previous slow notice is cleared immediately
    const retryHarness1 = createHarness();
    const retryHarness2 = createHarness();
    useTableStore.getState().joinGuestRoom('R8T9', {
      roomFactory: retryHarness1.factory,
    });
    vi.advanceTimersByTime(GUEST_JOIN_SLOW_NOTICE_MS);
    expect(
      useTableStore.getState().notices.filter((n) => n.message === t('notice.joinSlowConnecting'))
    ).toHaveLength(1);

    useTableStore.getState().joinGuestRoom('R8T9', {
      roomFactory: retryHarness2.factory,
    });
    expect(
      useTableStore.getState().notices.filter((n) => n.message === t('notice.joinSlowConnecting'))
    ).toHaveLength(0);
  });
});
