import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEGENDARY_BOT_PROFILES, createTable } from '../../engine'; // CHANGED
import * as engine from '../../engine';
import { setLocale, t } from '../../i18n'; // CHANGED
import { sanitizeStateForPlayer, type ProtocolMessage, type TrysteroRoomFactory } from '../../network'; // CHANGED
import {
  EMOTE_COOLDOWN_MS,
  EMOTE_DURATION_MS,
  P2P_TURN_TIMEOUT_MS,
  STACK_DEPTH_OPTIONS,
  TABLE_PRESETS,
  formatLedgerSummary,
  getEffectivePresetStacks,
  useTableStore,
} from '../useTableStore';

interface SimulatedPeerNode {
  peerId: string;
  onJoin?: (peerId: string) => void;
  onLeave?: (peerId: string) => void;
  onMsg?: (data: unknown, peerId: string) => void;
}

function createSimulatedNetwork() {
  const nodes = new Map<string, SimulatedPeerNode>();

  const makeFactory = (selfPeerId: string): TrysteroRoomFactory => {
    const node: SimulatedPeerNode = { peerId: selfPeerId };
    nodes.set(selfPeerId, node);

    return () => ({
      makeAction: () => [
        (data: unknown, targetPeers?: string | string[] | null) => {
          const targets =
            typeof targetPeers === 'string'
              ? [targetPeers]
              : Array.isArray(targetPeers)
                ? targetPeers
                : Array.from(nodes.keys()).filter((id) => id !== selfPeerId);

          for (const targetId of targets) {
            const target = nodes.get(targetId);
            target?.onMsg?.(data, selfPeerId);
          }
        },
        (receiver) => {
          node.onMsg = receiver as (data: unknown, peerId: string) => void;
        },
      ],
      onPeerJoin: (cb) => {
        node.onJoin = cb;
      },
      onPeerLeave: (cb) => {
        node.onLeave = cb;
      },
      leave: () => {
        nodes.delete(selfPeerId);
      },
    });
  };

  const connectPeers = (peerA: string, peerB: string) => {
    nodes.get(peerA)?.onJoin?.(peerB);
    nodes.get(peerB)?.onJoin?.(peerA);
  };

  const disconnectPeer = (leavingPeer: string, fromPeer: string) => {
    nodes.get(fromPeer)?.onLeave?.(leavingPeer);
  };

  return { makeFactory, connectPeers, disconnectPeer };
}

describe('useTableStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useTableStore.getState().leaveTable();
    useTableStore.setState({
      localPlayerId: 'local-host',
      settings: {
        nickname: '测试玩家',
        variant: 'standard',
        mode: 'tournament',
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
    setLocale('zh-CN', { persist: false }); // CHANGED
    vi.useRealTimers();
  });

  it('runs a solo hand through bot turns to showdown and cleans up timers on leave', () => {
    useTableStore.getState().startSoloGame({ botDelayMs: 10 });

    let state = useTableStore.getState().gameState;
    expect(state).not.toBeNull();
    expect(state?.handNumber).toBe(1);
    expect(state?.phase).toBe('preflop');
    expect(state?.players).toHaveLength(5);

    // Advance bot turns until it is either human's turn or showdown
    for (let step = 0; step < 30; step++) {
      state = useTableStore.getState().gameState!;
      if (state.phase === 'showdown') break;

      if (state.activePlayerId === 'local-host') {
        const legal = useTableStore.getState().getMyLegalActions();
        expect(legal).not.toBeNull();
        useTableStore.getState().performAction({ type: 'fold' });
      }
      vi.advanceTimersByTime(20);
    }

    state = useTableStore.getState().gameState!;
    expect(state.phase).toBe('showdown');
    expect(state.showdownResult).not.toBeNull();

    // Start next hand
    useTableStore.getState().startNextHand();
    expect(useTableStore.getState().gameState?.handNumber).toBe(2);

    useTableStore.getState().leaveTable();
    expect(useTableStore.getState().mode).toBe('lobby');
    expect(useTableStore.getState().gameState).toBeNull();
  });

  it('handles P2P Host/Guest flow with redacted snapshots, action validation, and disconnect', () => {
    const net = createSimulatedNetwork();
    const sentToGuest: ProtocolMessage[] = [];

    // 1. Host creates room
    useTableStore.getState().createHostRoom({
      roomCode: 'K9M2',
      roomFactory: net.makeFactory('host-peer'),
      botDelayMs: 10,
    });

    expect(useTableStore.getState().mode).toBe('host');
    expect(useTableStore.getState().roomCode).toBe('K9M2');

    // 2. Register a simulated Guest peer factory that captures Host -> Guest messages
    const guestFactory = net.makeFactory('guest-peer');
    const guestRoom = guestFactory({ appId: 'test' }, 'side-holdem-v1-K9M2');
    const [, guestReceive] = guestRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    guestReceive((msg) => {
      sentToGuest.push(msg);
    });

    // Connect Host and Guest
    net.connectPeers('host-peer', 'guest-peer');

    // Guest sends JOIN_REQUEST
    const [guestSend] = guestRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    guestSend(
      {
        type: 'JOIN_REQUEST',
        playerId: 'guest-p1',
        playerName: '好友B',
      },
      'host-peer'
    );

    // Host should have seated guest-p1 and sent a redacted STATE_SNAPSHOT
    const hostState = useTableStore.getState().gameState!;
    expect(hostState.players.map((p) => p.id)).toEqual(['local-host', 'guest-p1']);
    expect(sentToGuest.some((m) => m.type === 'STATE_SNAPSHOT')).toBe(true);

    // 3. Host starts hand
    useTableStore.getState().startNextHand();

    const lastSnapshotMsg = [...sentToGuest]
      .reverse()
      .find((m) => m.type === 'STATE_SNAPSHOT');
    expect(lastSnapshotMsg).toBeDefined();
    if (lastSnapshotMsg?.type === 'STATE_SNAPSHOT') {
      const hostPlayerInGuestView = lastSnapshotMsg.state.players.find(
        (p) => p.id === 'local-host'
      );
      const guestPlayerInGuestView = lastSnapshotMsg.state.players.find(
        (p) => p.id === 'guest-p1'
      );
      // Anti-peek: Guest MUST NOT see Host's hole cards, MUST see own hole cards
      expect(hostPlayerInGuestView?.holeCards).toBeNull();
      expect(hostPlayerInGuestView?.holeCardCount).toBe(2);
      expect(guestPlayerInGuestView?.holeCards).toHaveLength(2);
      expect('deck' in lastSnapshotMsg.state).toBe(false);
    }

    // 4. Stale handNumber from Guest is rejected with ROOM_NOTICE
    guestSend(
      {
        type: 'PLAYER_ACTION',
        playerId: 'guest-p1',
        handNumber: 999,
        action: { type: 'fold' },
      },
      'host-peer'
    );
    expect(sentToGuest.some((m) => m.type === 'ROOM_NOTICE' && m.code === 'STALE_HAND')).toBe(
      true
    );

    // 5. Guest disconnects mid-hand -> Host handles without deadlock
    net.disconnectPeer('guest-peer', 'host-peer');
    vi.advanceTimersByTime(50);

    const afterDisconnect = useTableStore.getState().gameState!;
    expect(afterDisconnect).not.toBeNull();
  });

  it('notifies Guest when Host disconnects', () => {
    const net = createSimulatedNetwork();
    const hostFactory = net.makeFactory('host-peer');
    const hostRoom = hostFactory({ appId: 'test' }, 'side-holdem-v1-W3X4');
    const [hostSend] = hostRoom.makeAction<ProtocolMessage>('sh-msg-v1');

    useTableStore.getState().joinGuestRoom('W3X4', {
      roomFactory: net.makeFactory('guest-peer'),
    });

    net.connectPeers('host-peer', 'guest-peer');

    // Host sends a snapshot so Guest records hostPeerId
    hostSend(
      {
        type: 'ROOM_NOTICE',
        level: 'info',
        code: 'WELCOME',
        message: '已连接',
        timestamp: Date.now(),
      },
      'guest-peer'
    );

    // Simulate snapshot from host
    hostSend(
      {
        type: 'STATE_SNAPSHOT',
        viewerPlayerId: 'local-host',
        sentAt: Date.now(),
        state: sanitizeStateForPlayer(createTable({
          players: [{ id: 'local-host', name: 'Guest' }],
        }), 'local-host'), // CHANGED
      },
      'guest-peer'
    );

    expect(useTableStore.getState().hostOffline).toBe(false);

    // Host disconnects
    net.disconnectPeer('host-peer', 'guest-peer');
    expect(useTableStore.getState().hostOffline).toBe(true);
    expect(
      useTableStore.getState().notices.some((n) => n.message.includes('房主已离线'))
    ).toBe(true);
  });

  it('enforces strict 1-to-1 peerId <-> playerId binding across queued joins and never rebinds an existing player', () => {
    const net = createSimulatedNetwork();
    const sentToPeerA: ProtocolMessage[] = [];
    const sentToPeerB: ProtocolMessage[] = [];

    useTableStore.getState().createHostRoom({
      roomCode: 'B1N9',
      roomFactory: net.makeFactory('host-peer'),
      botDelayMs: 10,
    });

    const peerAFactory = net.makeFactory('peer-a');
    const peerARoom = peerAFactory({ appId: 'test' }, 'side-holdem-v1-B1N9');
    const [sendA, recvA] = peerARoom.makeAction<ProtocolMessage>('sh-msg-v1');
    recvA((m) => sentToPeerA.push(m));

    const peerBFactory = net.makeFactory('peer-b');
    const peerBRoom = peerBFactory({ appId: 'test' }, 'side-holdem-v1-B1N9');
    const [sendB, recvB] = peerBRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    recvB((m) => sentToPeerB.push(m));

    net.connectPeers('host-peer', 'peer-a');
    net.connectPeers('host-peer', 'peer-b');

    // Seat peer-a as guest-1, then add another player peer-c so hand can start? Wait: host + peer-a = 2 players!
    sendA({ type: 'JOIN_REQUEST', playerId: 'guest-1', playerName: 'Alice' }, 'host-peer');
    expect(useTableStore.getState().gameState?.players.map((p) => p.id)).toEqual([
      'local-host',
      'guest-1',
    ]);

    // Start hand so we are mid-hand
    useTableStore.getState().startNextHand();
    expect(useTableStore.getState().gameState?.phase).toBe('preflop');

    // peer-b tries to hijack seated guest-1 mid-hand -> rejected immediately
    sendB({ type: 'JOIN_REQUEST', playerId: 'guest-1', playerName: 'Spoof' }, 'host-peer');
    expect(
      sentToPeerB.some((m) => m.type === 'ROOM_NOTICE' && m.code === 'DUPLICATE_PLAYER')
    ).toBe(true);

    // peer-b queues legitimately as guest-2 mid-hand
    sendB({ type: 'JOIN_REQUEST', playerId: 'guest-2', playerName: 'Bob' }, 'host-peer');
    expect(
      sentToPeerB.some((m) => m.type === 'ROOM_NOTICE' && m.code === 'QUEUED_FOR_NEXT_HAND')
    ).toBe(true);

    // peer-c tries to queue with the same pending playerId 'guest-2' -> rejected immediately!
    const sentToPeerC: ProtocolMessage[] = [];
    const peerCFactory = net.makeFactory('peer-c');
    const peerCRoom = peerCFactory({ appId: 'test' }, 'side-holdem-v1-B1N9');
    const [sendC, recvC] = peerCRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    recvC((m) => sentToPeerC.push(m));
    net.connectPeers('host-peer', 'peer-c');

    sendC({ type: 'JOIN_REQUEST', playerId: 'guest-2', playerName: 'Hijacker' }, 'host-peer');
    expect(
      sentToPeerC.some((m) => m.type === 'ROOM_NOTICE' && m.code === 'DUPLICATE_PLAYER')
    ).toBe(true);
    expect(sentToPeerC.some((m) => m.type === 'STATE_SNAPSHOT')).toBe(false);

    // Finish hand by folding active player
    const active = useTableStore.getState().gameState!.activePlayerId!;
    if (active === 'local-host') {
      useTableStore.getState().performAction({ type: 'fold' });
    } else {
      sendA(
        {
          type: 'PLAYER_ACTION',
          playerId: 'guest-1',
          handNumber: 1,
          action: { type: 'fold' },
        },
        'host-peer'
      );
    }

    // Hand settles -> only peer-b is seated as guest-2; peer-c remains rejected & receives no snapshots
    expect(useTableStore.getState().gameState?.phase).toBe('showdown');
    expect(useTableStore.getState().gameState?.players.map((p) => p.id)).toEqual([
      'local-host',
      'guest-1',
      'guest-2',
    ]);
    expect(sentToPeerC.some((m) => m.type === 'STATE_SNAPSHOT')).toBe(false);

    // Spoofed PLAYER_ACTION from peer-c for guest-2 is rejected
    sendC(
      {
        type: 'PLAYER_ACTION',
        playerId: 'guest-2',
        handNumber: 1,
        action: { type: 'fold' },
      },
      'host-peer'
    );
    expect(sentToPeerC.some((m) => m.type === 'ROOM_NOTICE' && m.code === 'UNAUTHORIZED')).toBe(
      true
    );
  });

  // CHANGED: Verify each pre-pin message independently through the transport.
  it.each(['malformed snapshot', 'snapshot without guest', 'notice'])(
    'ignores a pre-pin %s and accepts the seated snapshot from the host',
    (kind) => {
      const net = createSimulatedNetwork();
      const hostRoom = net.makeFactory('real-host')({ appId: 'test' }, 'side-holdem-v1-P2N3');
      const [hostSend] = hostRoom.makeAction<ProtocolMessage>('sh-msg-v1');
      const otherRoom = net.makeFactory('other-peer')({ appId: 'test' }, 'side-holdem-v1-P2N3');
      const [otherSend] = otherRoom.makeAction<unknown>('sh-msg-v1');
      useTableStore.getState().joinGuestRoom('P2N3', { roomFactory: net.makeFactory('guest-peer') });
      net.connectPeers('other-peer', 'guest-peer');
      net.connectPeers('real-host', 'guest-peer');

      const table = createTable({ players: [{ id: 'local-host', name: 'Guest' }] });
      const state = sanitizeStateForPlayer(table, 'local-host');
      const snapshot = { type: 'STATE_SNAPSHOT', viewerPlayerId: 'local-host', sentAt: 100 } as const;
      if (kind === 'notice') {
        otherSend({
          type: 'ROOM_NOTICE', level: 'error', code: 'JOIN_FAILED', message: 'Spoofed notice', timestamp: 100,
        }, 'guest-peer');
      } else {
        otherSend({
          ...snapshot,
          state: kind === 'malformed snapshot'
            ? { ...state, players: [null] }
            : { ...state, players: [] },
        }, 'guest-peer');
      }

      expect.soft(useTableStore.getState().gameState).toBeNull();
      expect.soft(useTableStore.getState().notices).toEqual([]);
      hostSend({ ...snapshot, state }, 'guest-peer');
      expect(useTableStore.getState().gameState).toEqual(state);
    }
  );

  it('pins hostPeerId on Guest and ignores spoofed snapshots and notices from non-host peers', () => {
    const net = createSimulatedNetwork();
    const sentToHost: ProtocolMessage[] = [];
    const sentToSpoofer: ProtocolMessage[] = [];

    const hostRoom = net.makeFactory('real-host')({ appId: 'test' }, 'side-holdem-v1-P2N3');
    const [hostSend, hostRecv] = hostRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    hostRecv((m) => sentToHost.push(m));

    const spooferRoom = net.makeFactory('spoofer-peer')({ appId: 'test' }, 'side-holdem-v1-P2N3');
    const [spooferSend, spooferRecv] = spooferRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    spooferRecv((m) => sentToSpoofer.push(m));

    useTableStore.setState({ localPlayerId: 'guest-me' });
    useTableStore.getState().joinGuestRoom('P2N3', {
      roomFactory: net.makeFactory('guest-peer'),
    });

    net.connectPeers('real-host', 'guest-peer');
    net.connectPeers('spoofer-peer', 'guest-peer');

    const makeSnapshot = (viewerPlayerId: string, handNumber: number): ProtocolMessage => ({
      type: 'STATE_SNAPSHOT',
      viewerPlayerId,
      sentAt: Date.now(),
      state: {
        handNumber,
        phase: 'waiting',
        config: {
          variant: 'standard',
          mode: 'cash',
          maxPlayers: 5,
          smallBlind: 10,
          bigBlind: 20,
          baseSmallBlind: 10,
          baseBigBlind: 20,
          startingStack: 1000,
          rebuyAmount: 1000,
          blindIntervalHands: 0,
          squidGameEnabled: false,
          runItTwiceEnabled: false,
        },
        players: [
          {
            id: 'guest-me',
            name: 'Me',
            seatIndex: 0,
            isBot: false,
            stack: 0,
            currentBet: 0,
            totalCommitted: 0,
            status: 'busted',
            holeCards: null,
            holeCardCount: 0,
            hasActedThisRound: false,
            canReopenBetting: true,
            isDealer: false,
            isSmallBlind: false,
            isBigBlind: false,
            rebuyCount: 0,
            squidCount: 0,
          },
        ],
        dealerSeatIndex: 0,
        smallBlindSeatIndex: null,
        bigBlindSeatIndex: null,
        activePlayerId: null,
        communityCards: [],
        pots: [],
        currentHighestBet: 0,
        minRaiseIncrement: 20,
        lastFullBet: 0,
        lastAggressorId: null,
        lastAction: null,
        showdownResult: null,
        blindLevel: 1,
        handsUntilNextBlind: null,
        tournamentWinnerId: null,
        squidRound: 1,
        lastSquidSettlement: null,
        revealedPlayerIds: [],
        rabbitCards: [],
        secondBoard: null,
        secondShowdownResult: null,
        runItTwicePrompt: null,
      },
    });

    // Snapshot for a different viewerPlayerId before pinning does NOT pin hostPeerId
    spooferSend(makeSnapshot('other-player', 99), 'guest-peer');
    expect(useTableStore.getState().gameState).toBeNull();

    // Real host sends first valid snapshot addressed to localPlayerId -> pins hostPeerId = 'real-host'
    hostSend(makeSnapshot('guest-me', 1), 'guest-peer');
    expect(useTableStore.getState().gameState?.handNumber).toBe(1);

    // CHANGED: A notice still arrives from the pinned host.
    hostSend({
      type: 'ROOM_NOTICE', level: 'warning', code: 'STALE_HAND', message: 'Host notice', timestamp: 100, // CHANGED
    }, 'guest-peer');
    expect(useTableStore.getState().notices.at(-1)?.message).toBe(t('notice.staleHand')); // CHANGED
    const notices = useTableStore.getState().notices; // CHANGED

    // Spoofer sends fake snapshot & fake notice -> strictly ignored
    spooferSend(makeSnapshot('guest-me', 777), 'guest-peer');
    spooferSend(
      {
        type: 'ROOM_NOTICE',
        level: 'error',
        code: 'SPOOF',
        message: '恶意提示',
        timestamp: Date.now(),
      },
      'guest-peer'
    );
    expect(useTableStore.getState().gameState?.handNumber).toBe(1);
    expect(useTableStore.getState().notices).toBe(notices); // CHANGED

    // Actions and rebuy requests only go to pinned real-host, never spoofer
    useTableStore.getState().performAction({ type: 'fold' });
    useTableStore.getState().requestRebuy();
    expect(sentToHost.some((m) => m.type === 'PLAYER_ACTION')).toBe(true);
    expect(sentToHost.some((m) => m.type === 'REBUY_REQUEST')).toBe(true);
    expect(sentToSpoofer.some((m) => m.type === 'PLAYER_ACTION')).toBe(false);
    expect(sentToSpoofer.some((m) => m.type === 'REBUY_REQUEST')).toBe(false);
  });

  it('drops malformed JOIN_REQUEST and prevents failed queued joins from jamming end-of-hand transitions', () => {
    const net = createSimulatedNetwork();
    const sentToBadPeer: ProtocolMessage[] = [];

    useTableStore.getState().createHostRoom({
      roomCode: 'Q9M4',
      roomFactory: net.makeFactory('host-peer'),
      botDelayMs: 10,
    });

    // Seat guest-1 so we can start a hand
    const g1Room = net.makeFactory('peer-1')({ appId: 'test' }, 'side-holdem-v1-Q9M4');
    const [sendG1] = g1Room.makeAction<ProtocolMessage>('sh-msg-v1');
    net.connectPeers('host-peer', 'peer-1');
    sendG1({ type: 'JOIN_REQUEST', playerId: 'guest-1', playerName: 'G1' }, 'host-peer');

    // Malformed peer sends non-protocol JOIN_REQUEST (missing playerName) + occupied preferredSeat=0 mid-hand
    const badRoom = net.makeFactory('bad-peer')({ appId: 'test' }, 'side-holdem-v1-Q9M4');
    const [sendBad, recvBad] = badRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    recvBad((m) => sentToBadPeer.push(m));
    net.connectPeers('host-peer', 'bad-peer');

    // Start hand
    useTableStore.getState().startNextHand();
    expect(useTableStore.getState().gameState?.phase).toBe('preflop');

    // Missing playerName is dropped by protocol guard without crashing
    sendBad({ type: 'JOIN_REQUEST', playerId: 'bad-1' } as unknown as ProtocolMessage, 'host-peer');
    expect(sentToBadPeer).toHaveLength(0);

    // Valid protocol shape but preferredSeat=0 (occupied by host) gets queued mid-hand
    sendBad(
      { type: 'JOIN_REQUEST', playerId: 'bad-1', playerName: 'BadSeat', preferredSeat: 0 },
      'host-peer'
    );
    expect(
      sentToBadPeer.some((m) => m.type === 'ROOM_NOTICE' && m.code === 'QUEUED_FOR_NEXT_HAND')
    ).toBe(true);

    // Finish the hand: failed seat 0 join must NOT abort showdown or snapshot publishing!
    const active = useTableStore.getState().gameState!.activePlayerId!;
    if (active === 'local-host') {
      useTableStore.getState().performAction({ type: 'fold' });
    } else {
      sendG1(
        {
          type: 'PLAYER_ACTION',
          playerId: 'guest-1',
          handNumber: 1,
          action: { type: 'fold' },
        },
        'host-peer'
      );
    }

    expect(useTableStore.getState().gameState?.phase).toBe('showdown');
    expect(sentToBadPeer.some((m) => m.type === 'ROOM_NOTICE' && m.code === 'JOIN_FAILED')).toBe(
      true
    );

    // Bad peer can now cleanly re-request without preferredSeat and get seated (queue wasn't stuck!)
    sendBad({ type: 'JOIN_REQUEST', playerId: 'bad-1', playerName: 'FixedSeat' }, 'host-peer');
    expect(useTableStore.getState().gameState?.players.map((p) => p.id)).toContain('bad-1');
  });

  it('frees human seat capacity on between-hands disconnect so a new peer can join and play', () => {
    const net = createSimulatedNetwork();

    useTableStore.getState().createHostRoom({
      roomCode: 'D7C2',
      roomFactory: net.makeFactory('host-peer'),
      botDelayMs: 10,
    });

    // Connect 4 guests to fill all 5 seats (1 host + 4 guests)
    const guestIds = ['p1', 'p2', 'p3', 'p4'];
    const guestSenders: Record<string, (msg: ProtocolMessage, target: string) => void> = {};
    for (const id of guestIds) {
      const room = net.makeFactory(`peer-${id}`)({ appId: 'test' }, 'side-holdem-v1-D7C2');
      const [send] = room.makeAction<ProtocolMessage>('sh-msg-v1');
      guestSenders[id] = send as (msg: ProtocolMessage, target: string) => void;
      net.connectPeers('host-peer', `peer-${id}`);
      send({ type: 'JOIN_REQUEST', playerId: id, playerName: `Player-${id}` }, 'host-peer');
    }

    expect(useTableStore.getState().gameState?.players).toHaveLength(5);

    // p4 disconnects between hands (in 'waiting' phase)
    net.disconnectPeer('peer-p4', 'host-peer');
    expect(useTableStore.getState().gameState?.players.map((p) => p.id)).toEqual([
      'local-host',
      'p1',
      'p2',
      'p3',
    ]);

    // A new peer p5 joins and takes the freed seat
    const p5Messages: ProtocolMessage[] = [];
    const p5Room = net.makeFactory('peer-p5')({ appId: 'test' }, 'side-holdem-v1-D7C2');
    const [sendP5, recvP5] = p5Room.makeAction<ProtocolMessage>('sh-msg-v1');
    recvP5((m) => p5Messages.push(m));
    net.connectPeers('host-peer', 'peer-p5');
    sendP5({ type: 'JOIN_REQUEST', playerId: 'p5', playerName: 'Player-p5' }, 'host-peer');

    expect(useTableStore.getState().gameState?.players).toHaveLength(5);
    expect(useTableStore.getState().gameState?.players.map((p) => p.id)).toContain('p5');
    expect(p5Messages.some((m) => m.type === 'STATE_SNAPSHOT')).toBe(true);

    // Start hand with p5 seated and playing
    useTableStore.getState().startNextHand();
    expect(useTableStore.getState().gameState?.phase).toBe('preflop');
    expect(
      useTableStore.getState().gameState?.players.find((p) => p.id === 'p5')?.holeCardCount
    ).toBe(2);

    // Mid-hand disconnect of p3: hand completes without deadlock and p3's stand-in seat is reclaimed
    net.disconnectPeer('peer-p3', 'host-peer');
    while (
      useTableStore.getState().gameState?.phase !== 'showdown' &&
      useTableStore.getState().gameState?.activePlayerId
    ) {
      const current = useTableStore.getState().gameState!;
      const actor = current.activePlayerId!;
      if (actor === 'local-host') {
        useTableStore.getState().performAction({ type: 'fold' });
      } else if (actor === 'p5') {
        sendP5(
          {
            type: 'PLAYER_ACTION',
            playerId: 'p5',
            handNumber: current.handNumber,
            action: { type: 'fold' },
          },
          'host-peer'
        );
      } else {
        guestSenders[actor](
          {
            type: 'PLAYER_ACTION',
            playerId: actor,
            handNumber: current.handNumber,
            action: { type: 'fold' },
          },
          'host-peer'
        );
      }
      vi.advanceTimersByTime(20);
    }

    expect(useTableStore.getState().gameState?.phase).toBe('showdown');
    expect(useTableStore.getState().gameState?.players.map((p) => p.id)).not.toContain('p3');

    // Also verify between-hands disconnect during 'showdown' removes seat cleanly
    net.disconnectPeer('peer-p2', 'host-peer');
    expect(useTableStore.getState().gameState?.players.map((p) => p.id)).not.toContain('p2');
  });

  it('persists variant preference, clamps maxPlayers when switching variants, and starts 3-player short_deck games', () => {
    useTableStore.getState().updateSettings({ variant: 'short_deck', maxPlayers: 3 });
    expect(useTableStore.getState().settings.variant).toBe('short_deck');
    expect(useTableStore.getState().settings.maxPlayers).toBe(3);

    useTableStore.getState().startSoloGame({ botDelayMs: 10 });
    const sdState = useTableStore.getState().gameState;
    expect(sdState?.config.variant).toBe('short_deck');
    expect(sdState?.config.maxPlayers).toBe(3);
    expect(sdState?.players).toHaveLength(3);

    useTableStore.getState().leaveTable();
    // Switching back to standard clamps 3 seats up to minimum 5
    useTableStore.getState().updateSettings({ variant: 'standard' });
    expect(useTableStore.getState().settings.variant).toBe('standard');
    expect(useTableStore.getState().settings.maxPlayers).toBe(5);
  });

  it('uses deep-stack tournament defaults (5000 chips / 10-20 blinds), legendary pro names, and rejects rebuy in tournament mode', () => {
    expect(TABLE_PRESETS[0]).toMatchObject({
      id: '10-20',
      smallBlind: 10,
      bigBlind: 20,
      startingStack: 5000,
      rebuyAmount: 5000,
    });

    useTableStore.getState().updateSettings({ maxPlayers: 9, mode: 'tournament' });
    useTableStore.getState().startSoloGame({ botDelayMs: 10 });

    const state = useTableStore.getState().gameState!;
    expect(state.config.mode).toBe('tournament');
    expect(state.config.blindIntervalHands).toBe(10);
    expect(state.config.startingStack).toBe(5000);
    expect(state.config.smallBlind).toBe(10);
    expect(state.config.bigBlind).toBe(20);
    expect(state.blindLevel).toBe(1);
    expect(state.handsUntilNextBlind).toBe(10);

    const botNames = state.players.filter((p) => p.isBot).map((p) => p.name);
    expect(botNames).toEqual(LEGENDARY_BOT_PROFILES.map((p) => p.name));

    // Tournament mode rejects rebuy cleanly with notice
    useTableStore.getState().requestRebuy();
    expect(
      useTableStore.getState().notices.some((n) => n.message.includes('锦标赛模式禁止补充积分'))
    ).toBe(true);
  });

  it('emits a blind level-up notice toast when hand 11 escalates to Lv.2 in solo tournament mode', () => {
    useTableStore.getState().updateSettings({ maxPlayers: 5, mode: 'tournament' });
    useTableStore.getState().startSoloGame({ botDelayMs: 10 });

    for (let hand = 1; hand <= 10; hand++) {
      // Finish current hand
      for (let step = 0; step < 30; step++) {
        const gs = useTableStore.getState().gameState!;
        if (gs.phase === 'showdown') break;
        if (gs.activePlayerId === 'local-host') {
          useTableStore.getState().performAction({ type: 'fold' });
        }
        vi.advanceTimersByTime(20);
      }
      expect(useTableStore.getState().gameState?.phase).toBe('showdown');
      useTableStore.getState().startNextHand();
    }

    const hand11State = useTableStore.getState().gameState!;
    expect(hand11State.handNumber).toBe(11);
    expect(hand11State.blindLevel).toBe(2);
    expect(hand11State.config.smallBlind).toBe(20);
    expect(hand11State.config.bigBlind).toBe(40);
    expect(
      useTableStore
        .getState()
        .notices.some((n) => n.message.includes('盲注升级！当前 Lv.2（20 / 40）'))
    ).toBe(true);
  });

  it('synchronizes startingStack & rebuyAmount with stackDepthBB (100/200/250) and passes squidGameEnabled in solo & host rooms', () => {
    expect(STACK_DEPTH_OPTIONS).toEqual([100, 200, 250]);
    expect(getEffectivePresetStacks('25-50', 100)).toEqual({ startingStack: 5000, rebuyAmount: 5000 });
    expect(getEffectivePresetStacks('25-50', 200)).toEqual({ startingStack: 10000, rebuyAmount: 10000 });
    expect(getEffectivePresetStacks('25-50', 250)).toEqual({ startingStack: 12500, rebuyAmount: 12500 });

    useTableStore.getState().updateSettings({
      presetId: '25-50',
      stackDepthBB: 100,
      squidGameEnabled: true,
      variant: 'short_deck',
      maxPlayers: 3,
      mode: 'cash',
    });

    useTableStore.getState().startSoloGame({ botDelayMs: 10 });
    const soloState = useTableStore.getState().gameState!;
    expect(soloState.config.startingStack).toBe(5000);
    expect(soloState.config.rebuyAmount).toBe(5000);
    expect(soloState.config.squidGameEnabled).toBe(true);
    expect(soloState.squidRound).toBe(1);

    useTableStore.getState().leaveTable();
    useTableStore.getState().updateSettings({ stackDepthBB: 200 });

    const net = createSimulatedNetwork();
    useTableStore.getState().createHostRoom({
      roomCode: 'S4D8',
      roomFactory: net.makeFactory('host-peer'),
      botDelayMs: 10,
    });
    const hostState = useTableStore.getState().gameState!;
    expect(hostState.config.startingStack).toBe(10000);
    expect(hostState.config.rebuyAmount).toBe(10000);
    expect(hostState.config.squidGameEnabled).toBe(true);
  });

  it('emits a squid settlement toast notice in host/guest rooms when lastSquidSettlement settles', () => {
    const net = createSimulatedNetwork();
    const hostRoom = net.makeFactory('real-host')({ appId: 'test' }, 'side-holdem-v1-SQ12');
    const [hostSend] = hostRoom.makeAction<ProtocolMessage>('sh-msg-v1');

    useTableStore.setState({ localPlayerId: 'guest-me' });
    useTableStore.getState().joinGuestRoom('SQ12', {
      roomFactory: net.makeFactory('guest-peer'),
    });
    net.connectPeers('real-host', 'guest-peer');

    const baseTable = createTable({
      config: { variant: 'short_deck', maxPlayers: 3, squidGameEnabled: true },
      players: [
        { id: 'guest-me', name: 'Hero', seatIndex: 0 },
        { id: 'p1', name: 'Alice', seatIndex: 1 },
        { id: 'p2', name: 'Bob', seatIndex: 2 },
      ],
    });
    const baseSnapshot = sanitizeStateForPlayer(baseTable, 'guest-me');

    const settledSnapshot = {
      ...baseSnapshot,
      handNumber: 2,
      phase: 'showdown' as const,
      squidRound: 2,
      lastSquidSettlement: {
        round: 1,
        loserId: 'p2',
        loserName: 'Bob',
        penaltyPerWinner: 40,
        payouts: { 'guest-me': 40, p1: 40 },
        totalPaid: 80,
      },
    };

    hostSend(
      {
        type: 'STATE_SNAPSHOT',
        viewerPlayerId: 'guest-me',
        sentAt: Date.now(),
        state: settledSnapshot,
      },
      'guest-peer'
    );

    const notices = useTableStore.getState().notices;
    expect(
      notices.filter((n) => n.message.includes('Bob 未获鱿鱼，共赔付 80 分'))
    ).toHaveLength(1);

    // Sending duplicate snapshot for same hand/round does not duplicate toast
    hostSend(
      {
        type: 'STATE_SNAPSHOT',
        viewerPlayerId: 'guest-me',
        sentAt: Date.now(),
        state: settledSnapshot,
      },
      'guest-peer'
    );
    expect(
      useTableStore.getState().notices.filter((n) => n.message.includes('Bob 未获鱿鱼，共赔付 80 分'))
    ).toHaveLength(1);
  });

  it('executes check_fold and call_any pre-actions safely and cancels call_any if raised higher', () => {
    const net = createSimulatedNetwork();
    useTableStore.getState().createHostRoom({
      roomCode: 'PRE1',
      roomFactory: net.makeFactory('host-peer'),
      botDelayMs: 10,
    });

    const g1Room = net.makeFactory('peer-1')({ appId: 'test' }, 'side-holdem-v1-PRE1');
    const [sendG1] = g1Room.makeAction<ProtocolMessage>('sh-msg-v1');
    net.connectPeers('host-peer', 'peer-1');
    sendG1({ type: 'JOIN_REQUEST', playerId: 'guest-1', playerName: 'Guest1' }, 'host-peer');

    const g2Room = net.makeFactory('peer-2')({ appId: 'test' }, 'side-holdem-v1-PRE1');
    const [sendG2] = g2Room.makeAction<ProtocolMessage>('sh-msg-v1');
    net.connectPeers('host-peer', 'peer-2');
    sendG2({ type: 'JOIN_REQUEST', playerId: 'guest-2', playerName: 'Guest2' }, 'host-peer');

    // Hand 1 (3-handed): Seat 0 (local-host)=D, Seat 1 (guest-1)=SB(10), Seat 2 (guest-2)=BB(20).
    // Preflop first actor is Seat 0 (local-host).
    useTableStore.getState().startNextHand();
    expect(useTableStore.getState().gameState?.activePlayerId).toBe('local-host');
    useTableStore.getState().performAction({ type: 'call' }); // local-host calls 20

    // Now guest-1 acts; local-host arms check_fold; guest-1 raises to 60 and guest-2 folds -> local-host auto-folds!
    expect(useTableStore.getState().gameState?.activePlayerId).toBe('guest-1');
    useTableStore.getState().setPreAction('check_fold');
    expect(useTableStore.getState().preAction).toBe('check_fold');
    sendG1(
      { type: 'PLAYER_ACTION', playerId: 'guest-1', handNumber: 1, action: { type: 'raise', amount: 60 } },
      'host-peer'
    );
    sendG2(
      { type: 'PLAYER_ACTION', playerId: 'guest-2', handNumber: 1, action: { type: 'fold' } },
      'host-peer'
    );
    expect(useTableStore.getState().preAction).toBeNull();
    expect(useTableStore.getState().gameState?.phase).toBe('showdown');
    expect(useTableStore.getState().gameState?.showdownResult?.endedByFold).toBe(true);

    // Hand 2: Seat 1 (guest-1)=D, Seat 2 (guest-2)=SB(10), Seat 0 (local-host)=BB(20).
    // Preflop first actor is Seat 1 (guest-1).
    useTableStore.getState().startNextHand();
    expect(useTableStore.getState().gameState?.activePlayerId).toBe('guest-1');
    sendG1(
      { type: 'PLAYER_ACTION', playerId: 'guest-1', handNumber: 2, action: { type: 'raise', amount: 60 } },
      'host-peer'
    );
    // Now it's guest-2's turn; local-host needs 40 to call. Arm call_any -> snapshot = 40!
    expect(useTableStore.getState().gameState?.activePlayerId).toBe('guest-2');
    useTableStore.getState().setPreAction('call_any');
    expect(useTableStore.getState().preActionCallSnapshot).toBe(40);

    // guest-2 calls 60 (no further raise) -> local-host auto-calls 40 -> Flop!
    sendG2(
      { type: 'PLAYER_ACTION', playerId: 'guest-2', handNumber: 2, action: { type: 'call' } },
      'host-peer'
    );
    expect(useTableStore.getState().preAction).toBeNull();
    expect(useTableStore.getState().gameState?.phase).toBe('flop');

    // On flop: guest-2 (SB) acts first and checks; local-host (BB) checks; guest-1 (D) checks -> Turn!
    expect(useTableStore.getState().gameState?.activePlayerId).toBe('guest-2');
    sendG2(
      { type: 'PLAYER_ACTION', playerId: 'guest-2', handNumber: 2, action: { type: 'check' } },
      'host-peer'
    );
    useTableStore.getState().performAction({ type: 'check' });
    // Now guest-1 acts; local-host arms call_any (snapshot=0); guest-1 bets 40 (> 0) -> guest-2 folds -> local-host NOT auto-called!
    useTableStore.getState().setPreAction('call_any');
    expect(useTableStore.getState().preActionCallSnapshot).toBe(0);
    sendG1(
      { type: 'PLAYER_ACTION', playerId: 'guest-1', handNumber: 2, action: { type: 'bet', amount: 40 } },
      'host-peer'
    );
    sendG2(
      { type: 'PLAYER_ACTION', playerId: 'guest-2', handNumber: 2, action: { type: 'fold' } },
      'host-peer'
    );
    expect(useTableStore.getState().preAction).toBeNull();
    expect(useTableStore.getState().gameState?.phase).toBe('flop');
    expect(useTableStore.getState().gameState?.activePlayerId).toBe('local-host');

    // local-host calls 40 -> Turn (local-host is first postflop vs guest-1, checks), then arms check_fold, guest-1 checks -> River!
    useTableStore.getState().performAction({ type: 'call' });
    expect(useTableStore.getState().gameState?.phase).toBe('turn');
    useTableStore.getState().performAction({ type: 'check' });
    useTableStore.getState().setPreAction('check_fold');
    sendG1(
      { type: 'PLAYER_ACTION', playerId: 'guest-1', handNumber: 2, action: { type: 'check' } },
      'host-peer'
    );
    // Now on river, local-host auto-checked? Wait: on Turn, guest-1 checking ended the street -> River!
    // Wait: on River local-host acts first again, so check_fold cleared when Turn ended? No! guest-1 checking made phase=river and activePlayerId=local-host in same hand!
    // So local-host auto-checks on River, leaving guest-1 to act on River!
    expect(useTableStore.getState().gameState?.phase).toBe('river');
    expect(useTableStore.getState().gameState?.activePlayerId).toBe('guest-1');
  });

  it('maintains net-zero ledger across hands and rebuys, caps handLog at 150, and formats pure-point summary', () => {
    useTableStore.getState().updateSettings({ mode: 'cash', maxPlayers: 5 });
    useTableStore.getState().startSoloGame({ botDelayMs: 10 });

    for (let hand = 1; hand <= 18; hand++) {
      for (let step = 0; step < 40; step++) {
        const gs = useTableStore.getState().gameState!;
        if (gs.phase === 'showdown') break;
        if (gs.activePlayerId === 'local-host') {
          useTableStore.getState().performAction({ type: 'fold' });
        }
        vi.advanceTimersByTime(20);
      }
      expect(useTableStore.getState().gameState?.phase).toBe('showdown');
      const ledger = useTableStore.getState().ledger;
      expect(ledger.length).toBe(5);
      const netSum = ledger.reduce((sum, entry) => sum + entry.netPoints, 0);
      expect(netSum).toBe(0);

      if (hand < 18) {
        useTableStore.getState().startNextHand();
      }
    }

    expect(useTableStore.getState().handLog.length).toBeLessThanOrEqual(150);
    expect(useTableStore.getState().handLog.length).toBeGreaterThan(20);

    const summary = formatLedgerSummary(useTableStore.getState().ledger);
    expect(summary).toContain('SideHoldem 战绩结算');
    expect(summary).not.toMatch(/[$¥]/);
  });

  it('enforces P2P 25s turn timer (auto check/fold) while keeping turnDeadlineAt null in Solo mode', () => {
    // 1. Solo mode: turnDeadlineAt is always null
    useTableStore.getState().startSoloGame({ botDelayMs: 10 });
    for (let step = 0; step < 10; step++) {
      const gs = useTableStore.getState().gameState!;
      expect(useTableStore.getState().turnDeadlineAt).toBeNull();
      if (gs.activePlayerId === 'local-host' || gs.phase === 'showdown') break;
      vi.advanceTimersByTime(20);
    }
    expect(useTableStore.getState().turnDeadlineAt).toBeNull();
    vi.advanceTimersByTime(P2P_TURN_TIMEOUT_MS + 1000);
    // Still human's turn or unchanged by 25s timer in Solo mode
    if (useTableStore.getState().gameState?.phase !== 'showdown') {
      expect(useTableStore.getState().gameState?.activePlayerId).toBe('local-host');
    }
    useTableStore.getState().leaveTable();

    // 2. P2P Host mode: 25s timer arms for active human and auto-folds on expiry
    const net = createSimulatedNetwork();
    const sentToGuest: ProtocolMessage[] = [];
    useTableStore.getState().createHostRoom({
      roomCode: 'TMR1',
      roomFactory: net.makeFactory('host-peer'),
      botDelayMs: 10,
    });
    const guestRoom = net.makeFactory('peer-1')({ appId: 'test' }, 'side-holdem-v1-TMR1');
    const [, recvGuest] = guestRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    recvGuest((m) => sentToGuest.push(m));
    net.connectPeers('host-peer', 'peer-1');
    const [sendGuest] = guestRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    sendGuest({ type: 'JOIN_REQUEST', playerId: 'guest-1', playerName: 'Guest1' }, 'host-peer');

    useTableStore.getState().startNextHand();
    expect(useTableStore.getState().gameState?.activePlayerId).toBe('local-host');
    expect(useTableStore.getState().turnDeadlineAt).not.toBeNull();

    const snapCountBeforeTimeout = sentToGuest.filter((m) => m.type === 'STATE_SNAPSHOT').length;
    vi.advanceTimersByTime(P2P_TURN_TIMEOUT_MS);

    expect(useTableStore.getState().gameState?.phase).toBe('showdown');
    expect(useTableStore.getState().turnDeadlineAt).toBeNull();
    expect(
      useTableStore.getState().handLog.some((entry) => entry.text.includes('行动超时'))
    ).toBe(true);
    const snapCountAfterTimeout = sentToGuest.filter((m) => m.type === 'STATE_SNAPSHOT').length;
    expect(snapCountAfterTimeout).toBeGreaterThan(snapCountBeforeTimeout);
  });

  it('handles Emotes with 2s cooldown and Show/Rabbit P2P requests with peerId validation', () => {
    const net = createSimulatedNetwork();
    const sentToGuest: ProtocolMessage[] = [];
    useTableStore.getState().createHostRoom({
      roomCode: 'EMT1',
      roomFactory: net.makeFactory('host-peer'),
      botDelayMs: 10,
    });

    const guestRoom = net.makeFactory('peer-1')({ appId: 'test' }, 'side-holdem-v1-EMT1');
    const [sendGuest, recvGuest] = guestRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    recvGuest((m) => sentToGuest.push(m));
    net.connectPeers('host-peer', 'peer-1');
    sendGuest({ type: 'JOIN_REQUEST', playerId: 'guest-1', playerName: 'Guest1' }, 'host-peer');

    // Emote broadcast + cooldown + expiry
    useTableStore.getState().sendEmote('fire');
    expect(useTableStore.getState().activeEmotes['local-host']?.emoteId).toBe('fire');
    expect(sentToGuest.some((m) => m.type === 'TABLE_EMOTE' && m.emoteId === 'fire')).toBe(true);

    // Within 2s cooldown -> ignored
    useTableStore.getState().sendEmote('cool');
    expect(useTableStore.getState().activeEmotes['local-host']?.emoteId).toBe('fire');

    // After 2s cooldown -> allowed
    vi.advanceTimersByTime(EMOTE_COOLDOWN_MS + 10);
    useTableStore.getState().sendEmote('cool');
    expect(useTableStore.getState().activeEmotes['local-host']?.emoteId).toBe('cool');

    // Expires after duration
    vi.advanceTimersByTime(EMOTE_DURATION_MS + 10);
    expect(useTableStore.getState().activeEmotes['local-host']).toBeUndefined();

    // Start hand, host folds -> guest-1 wins by fold and uses SHOW_CARDS_REQUEST & RABBIT_HUNT_REQUEST
    useTableStore.getState().startNextHand();
    useTableStore.getState().performAction({ type: 'fold' });
    expect(useTableStore.getState().gameState?.phase).toBe('showdown');

    // Spoofed SHOW_CARDS_REQUEST claiming local-host from peer-1 is rejected
    sendGuest({ type: 'SHOW_CARDS_REQUEST', playerId: 'local-host' }, 'host-peer');
    expect(sentToGuest.some((m) => m.type === 'ROOM_NOTICE' && m.code === 'PLAYER_MISMATCH')).toBe(
      true
    );

    // Legitimate SHOW_CARDS_REQUEST & RABBIT_HUNT_REQUEST from guest-1 succeed
    sendGuest({ type: 'SHOW_CARDS_REQUEST', playerId: 'guest-1' }, 'host-peer');
    expect(useTableStore.getState().gameState?.revealedPlayerIds).toEqual(['guest-1']);
    expect(
      useTableStore.getState().gameState?.players.find((p) => p.id === 'guest-1')?.holeCards
    ).not.toBeNull();

    sendGuest({ type: 'RABBIT_HUNT_REQUEST', playerId: 'guest-1' }, 'host-peer');
    expect(useTableStore.getState().gameState?.rabbitCards).toHaveLength(5);
  });

  it('restarts host table in-place keeping the room code and seated guests without stranding them', () => {
    const net = createSimulatedNetwork();
    const sentToGuest: ProtocolMessage[] = [];
    let guestSawPeerLeave = false;

    useTableStore.getState().createHostRoom({
      roomCode: 'RMCH',
      roomFactory: net.makeFactory('host-peer'),
      botDelayMs: 10,
    });

    const guestRoom = net.makeFactory('guest-peer')({ appId: 'test' }, 'side-holdem-v1-RMCH');
    const [sendFromGuest, recvOnGuest] = guestRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    recvOnGuest((m) => sentToGuest.push(m));
    guestRoom.onPeerLeave(() => {
      guestSawPeerLeave = true;
    });

    net.connectPeers('host-peer', 'guest-peer');
    sendFromGuest({ type: 'JOIN_REQUEST', playerId: 'guest-1', playerName: 'GuestOne' }, 'host-peer');

    useTableStore.getState().startNextHand();
    expect(useTableStore.getState().gameState?.handNumber).toBe(1);

    sentToGuest.length = 0;
    useTableStore.getState().restartTable();

    expect(useTableStore.getState().mode).toBe('host');
    expect(useTableStore.getState().roomCode).toBe('RMCH');
    expect(useTableStore.getState().gameState?.phase).toBe('waiting');
    expect(useTableStore.getState().gameState?.handNumber).toBe(0);
    expect(guestSawPeerLeave).toBe(false);

    const latestSnapshot = [...sentToGuest].reverse().find((m) => m.type === 'STATE_SNAPSHOT');
    expect(latestSnapshot?.type).toBe('STATE_SNAPSHOT');
    if (latestSnapshot?.type === 'STATE_SNAPSHOT') {
      expect(latestSnapshot.state.phase).toBe('waiting');
      expect(latestSnapshot.state.handNumber).toBe(0);
      expect(latestSnapshot.state.players.some((p) => p.id === 'guest-1')).toBe(true);
    }
  });

  it('does not switch a guest to solo mode when restartTable is called', () => {
    const net = createSimulatedNetwork();
    const hostRoom = net.makeFactory('host-peer')({ appId: 'test' }, 'side-holdem-v1-GSTR');
    const [hostSend] = hostRoom.makeAction<ProtocolMessage>('sh-msg-v1');

    useTableStore.setState({ localPlayerId: 'guest-me' });
    useTableStore.getState().joinGuestRoom('GSTR', {
      roomFactory: net.makeFactory('guest-peer'),
    });
    net.connectPeers('host-peer', 'guest-peer');

    const table = createTable({ players: [{ id: 'guest-me', name: 'GuestMe' }] });
    hostSend(
      {
        type: 'STATE_SNAPSHOT',
        viewerPlayerId: 'guest-me',
        state: sanitizeStateForPlayer(table, 'guest-me'),
        sentAt: Date.now(),
      },
      'guest-peer'
    );

    useTableStore.getState().restartTable();

    expect(useTableStore.getState().mode).toBe('guest');
    expect(useTableStore.getState().roomCode).toBe('GSTR');
  });

  it('accepts QUEUED_FOR_NEXT_HAND before any STATE_SNAPSHOT and clears the 12s join timeout', () => {
    const net = createSimulatedNetwork();
    const hostRoom = net.makeFactory('host-peer')({ appId: 'test' }, 'side-holdem-v1-Q123');
    const [hostSend] = hostRoom.makeAction<ProtocolMessage>('sh-msg-v1');

    useTableStore.setState({ localPlayerId: 'guest-me' });
    useTableStore.getState().joinGuestRoom('Q123', {
      roomFactory: net.makeFactory('guest-peer'),
    });
    net.connectPeers('host-peer', 'guest-peer');

    hostSend(
      {
        type: 'ROOM_NOTICE',
        level: 'info',
        code: 'QUEUED_FOR_NEXT_HAND',
        message: '牌局进行中，本手结束后将自动入座',
        timestamp: Date.now(),
      },
      'guest-peer'
    );

    expect(
      useTableStore.getState().notices.some((n) => n.message === '牌局进行中，本手结束后将自动入座')
    ).toBe(true);

    vi.advanceTimersByTime(13_000);
    expect(
      useTableStore
        .getState()
        .notices.some((n) => n.message === '未找到房主或连接超时，请检查房间号')
    ).toBe(false);

    const table = createTable({ players: [{ id: 'guest-me', name: 'GuestMe' }] });
    const state = sanitizeStateForPlayer(table, 'guest-me');
    hostSend(
      {
        type: 'STATE_SNAPSHOT',
        viewerPlayerId: 'guest-me',
        state,
        sentAt: Date.now(),
      },
      'guest-peer'
    );
    expect(useTableStore.getState().gameState).toEqual(state);
  });

  // CHANGED: Exercise the guest subscription with legacy host-localized notice text.
  it('translates Chinese host notices into the English guest locale', () => {
    setLocale('en', { persist: false });
    const net = createSimulatedNetwork();
    const hostRoom = net.makeFactory('host-peer')({ appId: 'test' }, 'side-holdem-v1-Q234');
    const [hostSend] = hostRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    useTableStore.getState().joinGuestRoom('Q234', { roomFactory: net.makeFactory('guest-peer') });
    net.connectPeers('host-peer', 'guest-peer');

    const cases = [
      ['QUEUED_FOR_NEXT_HAND', 'notice.queuedNextHand', 'notice.queuedNextHand'],
      ['RIT_VOTE_REJECTED', 'notice.cannotRitVote', 'notice.cannotRitVote'],
      ['FUTURE_CODE', 'notice.invalidJoin', 'notice.hostNotice'],
    ] as const;
    for (const [code, hostKey, guestKey] of cases) {
      hostSend({
        type: 'ROOM_NOTICE', level: 'info', code,
        message: t(hostKey, undefined, 'zh-CN'), timestamp: Date.now(),
      }, 'guest-peer');
      const message = useTableStore.getState().notices.at(-1)?.message;
      expect(message).toBe(t(guestKey));
      expect(/\p{Script=Han}/u.test(message ?? '')).toBe(false);
    }
  });

  it('disables sendEmote in solo mode while keeping it active in P2P host and guest modes', () => {
    // Solo mode: no-op
    useTableStore.getState().startSoloGame({ botDelayMs: 10 });
    expect(useTableStore.getState().mode).toBe('solo');
    useTableStore.getState().sendEmote('nice');
    expect(useTableStore.getState().activeEmotes).toEqual({});

    useTableStore.getState().leaveTable();

    // Host mode: populates activeEmotes and broadcasts TABLE_EMOTE
    const net = createSimulatedNetwork();
    const sentToGuest: ProtocolMessage[] = [];
    useTableStore.getState().createHostRoom({
      roomCode: 'EMT2',
      roomFactory: net.makeFactory('host-peer'),
      botDelayMs: 10,
    });
    const guestRoom = net.makeFactory('guest-peer')({ appId: 'test' }, 'side-holdem-v1-EMT2');
    const [sendFromGuest, recvOnGuest] = guestRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    recvOnGuest((m) => sentToGuest.push(m));
    net.connectPeers('host-peer', 'guest-peer');
    sendFromGuest({ type: 'JOIN_REQUEST', playerId: 'guest-1', playerName: 'Guest1' }, 'host-peer');

    useTableStore.getState().sendEmote('nice');
    expect(useTableStore.getState().activeEmotes['local-host']?.emoteId).toBe('nice');
    expect(
      sentToGuest.some(
        (m) => m.type === 'TABLE_EMOTE' && m.playerId === 'local-host' && m.emoteId === 'nice'
      )
    ).toBe(true);

    useTableStore.getState().leaveTable();

    // Guest mode: populates activeEmotes and sends TABLE_EMOTE to host
    const netGuest = createSimulatedNetwork();
    const sentToHost: ProtocolMessage[] = [];
    const hostRoom2 = netGuest.makeFactory('host-peer')({ appId: 'test' }, 'side-holdem-v1-EMT3');
    const [hostSend2, hostRecv2] = hostRoom2.makeAction<ProtocolMessage>('sh-msg-v1');
    hostRecv2((m) => sentToHost.push(m));

    useTableStore.setState({ localPlayerId: 'guest-me' });
    useTableStore.getState().joinGuestRoom('EMT3', {
      roomFactory: netGuest.makeFactory('guest-peer'),
    });
    netGuest.connectPeers('host-peer', 'guest-peer');

    const table = createTable({ players: [{ id: 'guest-me', name: 'GuestMe' }] });
    hostSend2(
      {
        type: 'STATE_SNAPSHOT',
        viewerPlayerId: 'guest-me',
        state: sanitizeStateForPlayer(table, 'guest-me'),
        sentAt: Date.now(),
      },
      'guest-peer'
    );

    useTableStore.getState().sendEmote('nice');
    expect(useTableStore.getState().activeEmotes['guest-me']?.emoteId).toBe('nice');
    expect(
      sentToHost.some(
        (m) => m.type === 'TABLE_EMOTE' && m.playerId === 'guest-me' && m.emoteId === 'nice'
      )
    ).toBe(true);
  });

  it('disables requestShowCards in solo mode while keeping it active in P2P host and guest modes', () => {
    // Solo mode: fold-out win where human winner would be eligible, but requestShowCards stays blocked
    const botSpy = vi
      .spyOn(engine, 'chooseBotAction')
      .mockImplementation((_state, _botId) => ({ type: 'fold' }));
    try {
      useTableStore.getState().startSoloGame({ botDelayMs: 10 });
      expect(useTableStore.getState().mode).toBe('solo');

      for (let step = 0; step < 30; step++) {
        const gs = useTableStore.getState().gameState!;
        if (gs.phase === 'showdown') break;
        if (gs.activePlayerId === 'local-host') {
          const legal = useTableStore.getState().getMyLegalActions()!;
          if (legal.canRaise) {
            useTableStore.getState().performAction({ type: 'raise', amount: legal.minRaiseTo });
          } else if (legal.canBet) {
            useTableStore.getState().performAction({ type: 'bet', amount: legal.minBet });
          } else if (legal.canCheck) {
            useTableStore.getState().performAction({ type: 'check' });
          } else {
            useTableStore.getState().performAction({ type: 'call' });
          }
        }
        vi.advanceTimersByTime(20);
      }

      const soloEnd = useTableStore.getState().gameState!;
      expect(soloEnd.phase).toBe('showdown');
      expect(soloEnd.showdownResult?.endedByFold).toBe(true);
      expect(soloEnd.showdownResult?.totalPayouts['local-host'] ?? 0).toBeGreaterThan(0);
      expect(soloEnd.revealedPlayerIds).toEqual([]);

      useTableStore.getState().requestShowCards();
      expect(useTableStore.getState().gameState?.revealedPlayerIds).toEqual([]);
    } finally {
      botSpy.mockRestore();
    }

    useTableStore.getState().leaveTable();

    // Host mode: fold-out win allows host to reveal their own cards locally
    const netHost = createSimulatedNetwork();
    useTableStore.getState().createHostRoom({
      roomCode: 'SHW0',
      roomFactory: netHost.makeFactory('host-peer'),
      botDelayMs: 10,
    });
    const guestRoomForHost = netHost.makeFactory('guest-peer')(
      { appId: 'test' },
      'side-holdem-v1-SHW0'
    );
    const [sendFromGuestToHost] = guestRoomForHost.makeAction<ProtocolMessage>('sh-msg-v1');
    netHost.connectPeers('host-peer', 'guest-peer');
    sendFromGuestToHost(
      { type: 'JOIN_REQUEST', playerId: 'guest-1', playerName: 'Guest1' },
      'host-peer'
    );

    useTableStore.getState().startNextHand();
    expect(useTableStore.getState().gameState?.activePlayerId).toBe('local-host');
    useTableStore.getState().performAction({ type: 'raise', amount: 60 });
    sendFromGuestToHost(
      {
        type: 'PLAYER_ACTION',
        playerId: 'guest-1',
        handNumber: 1,
        action: { type: 'fold' },
      },
      'host-peer'
    );

    const hostEnd = useTableStore.getState().gameState!;
    expect(hostEnd.phase).toBe('showdown');
    expect(hostEnd.showdownResult?.endedByFold).toBe(true);
    expect(hostEnd.showdownResult?.totalPayouts['local-host'] ?? 0).toBeGreaterThan(0);
    expect(hostEnd.revealedPlayerIds).toEqual([]);

    useTableStore.getState().requestShowCards();
    expect(useTableStore.getState().gameState?.revealedPlayerIds).toEqual(['local-host']);

    useTableStore.getState().leaveTable();

    // Guest mode: sends SHOW_CARDS_REQUEST to host
    const netGuest = createSimulatedNetwork();
    const sentToHost: ProtocolMessage[] = [];
    const hostRoom = netGuest.makeFactory('host-peer')({ appId: 'test' }, 'side-holdem-v1-SHW1');
    const [hostSend, hostRecv] = hostRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    hostRecv((m) => sentToHost.push(m));

    useTableStore.setState({ localPlayerId: 'guest-me' });
    useTableStore.getState().joinGuestRoom('SHW1', {
      roomFactory: netGuest.makeFactory('guest-peer'),
    });
    netGuest.connectPeers('host-peer', 'guest-peer');

    const table = createTable({ players: [{ id: 'guest-me', name: 'GuestMe' }] });
    hostSend(
      {
        type: 'STATE_SNAPSHOT',
        viewerPlayerId: 'guest-me',
        state: sanitizeStateForPlayer(table, 'guest-me'),
        sentAt: Date.now(),
      },
      'guest-peer'
    );

    useTableStore.getState().requestShowCards();
    expect(
      sentToHost.some(
        (m) => m.type === 'SHOW_CARDS_REQUEST' && m.playerId === 'guest-me'
      )
    ).toBe(true);
  });

  it('handles P2P RUN_IT_TWICE_VOTE with 10s timeout defaulting to 1', () => {
    vi.useFakeTimers();

    // P2P Host/Guest: 10s timeout defaults unvoted human to 1
    const net = createSimulatedNetwork();
    useTableStore.setState((s) => ({
      localPlayerId: 'local-host',
      settings: { ...s.settings, maxPlayers: 5, fillBotsInHost: false },
    }));
    useTableStore.getState().createHostRoom({
      roomCode: 'RIT1',
      roomFactory: net.makeFactory('host-peer'),
      botDelayMs: 10,
    });

    const guestRoom = net.makeFactory('guest-peer')({ appId: 'test' }, 'side-holdem-v1-RIT1');
    const [guestSend] = guestRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    net.connectPeers('host-peer', 'guest-peer');
    guestSend(
      {
        type: 'JOIN_REQUEST',
        playerId: 'guest-1',
        playerName: 'GuestOne',
      },
      'host-peer'
    );

    useTableStore.getState().startNextHand();
    const firstActor = useTableStore.getState().gameState!.activePlayerId!;
    if (firstActor === 'local-host') {
      useTableStore.getState().performAction({ type: 'all_in' });
      guestSend(
        { type: 'PLAYER_ACTION', playerId: 'guest-1', handNumber: 1, action: { type: 'call' } },
        'host-peer'
      );
    } else {
      guestSend(
        { type: 'PLAYER_ACTION', playerId: 'guest-1', handNumber: 1, action: { type: 'all_in' } },
        'host-peer'
      );
      useTableStore.getState().performAction({ type: 'call' });
    }

    expect(useTableStore.getState().gameState?.runItTwicePrompt?.eligiblePlayerIds).toEqual([
      'local-host',
      'guest-1',
    ]);
    expect(useTableStore.getState().runItTwiceDeadlineAt).not.toBeNull();

    // Guest votes 2, Host times out after 10s -> Host defaults to 1 -> runs once!
    guestSend(
      { type: 'RUN_IT_TWICE_VOTE', playerId: 'guest-1', handNumber: 1, runs: 2 },
      'host-peer'
    );
    expect(useTableStore.getState().gameState?.phase).toBe('preflop');

    vi.advanceTimersByTime(10_000);
    expect(useTableStore.getState().gameState?.phase).toBe('showdown');
    expect(useTableStore.getState().gameState?.runItTwicePrompt?.resolvedRuns).toBe(1);
    expect(useTableStore.getState().gameState?.secondBoard).toBeNull();
    expect(useTableStore.getState().runItTwiceDeadlineAt).toBeNull();
    expect(
      useTableStore.getState().notices.some((n) => n.message === '有人选择发 1 次，本局发 1 次')
    ).toBe(true);
  });

  // CHANGED: Capture actual host output before switching the singleton store to guest.
  function capturePendingRit() {
    const net = createSimulatedNetwork();
    useTableStore.setState((s) => ({ settings: { ...s.settings, mode: 'cash' } }));
    useTableStore.getState().createHostRoom({ roomCode: 'RITC', roomFactory: net.makeFactory('host-peer') });
    const guestRoom = net.makeFactory('guest-peer')({ appId: 'test' }, 'side-holdem-v1-RITC');
    const [guestSend, guestReceive] = guestRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    const snapshots: Extract<ProtocolMessage, { type: 'STATE_SNAPSHOT' }>[] = [];
    const replies: Extract<ProtocolMessage, { type: 'RIT_TIMING_REPLY' }>[] = [];
    guestReceive((msg) => {
      if (msg.type === 'STATE_SNAPSHOT') snapshots.push(msg);
      if (msg.type === 'RIT_TIMING_REPLY') replies.push(msg);
    });
    net.connectPeers('host-peer', 'guest-peer');
    guestSend({ type: 'JOIN_REQUEST', playerId: 'guest-1', playerName: 'Guest' }, 'host-peer');
    const waiting = snapshots.at(-1)!;
    useTableStore.getState().startNextHand();
    const hostActsFirst = useTableStore.getState().gameState!.activePlayerId === 'local-host';
    if (hostActsFirst) useTableStore.getState().performAction({ type: 'all_in' });
    guestSend({
      type: 'PLAYER_ACTION', playerId: 'guest-1', handNumber: 1,
      action: { type: hostActsFirst ? 'call' : 'all_in' },
    }, 'host-peer');
    if (!hostActsFirst) useTableStore.getState().performAction({ type: 'call' });
    const pending = snapshots.at(-1)!;
    return { waiting, pending, guestSend, snapshots, replies };
  }

  function connectRitGuest() {
    useTableStore.getState().leaveTable();
    const net = createSimulatedNetwork();
    const [hostSend, hostReceive] = net.makeFactory('host-peer')({ appId: 'test' }, 'side-holdem-v1-RITC')
      .makeAction<ProtocolMessage>('sh-msg-v1');
    const [otherSend] = net.makeFactory('other-peer')({ appId: 'test' }, 'side-holdem-v1-RITC')
      .makeAction<ProtocolMessage>('sh-msg-v1');
    const outgoing: ProtocolMessage[] = [];
    hostReceive((msg) => outgoing.push(msg));
    useTableStore.setState({ localPlayerId: 'guest-1' });
    useTableStore.getState().joinGuestRoom('RITC', { roomFactory: net.makeFactory('guest-peer') });
    net.connectPeers('host-peer', 'guest-peer'); // CHANGED: Establish membership before sending frames.
    net.connectPeers('other-peer', 'guest-peer');
    outgoing.length = 0; // CHANGED: Only measure post-join timing messages.
    return { net, hostSend, otherSend, outgoing };
  }

  it.each([[0, true], [60_000, true], [60_000, false], [-60_000, false]] as const)(
    'bounds RIT time with asymmetric delivery and clock offset %i (prior snapshot %s)', (offset, hasPrior) => {
      const { waiting, pending, guestSend, snapshots, replies } = capturePendingRit();
      const request = {
        type: 'RIT_TIMING_REQUEST', requestId: pending.sequence!,
        handNumber: 1, ritDeadlineAt: pending.ritDeadlineAt!,
      } as const;
      expect(pending.ritDeadlineAt).toBe(useTableStore.getState().runItTwiceDeadlineAt);
      vi.advanceTimersByTime(2_000);
      guestSend({ ...request, handNumber: 0 }, 'host-peer');
      expect(replies).toEqual([]);
      guestSend(request, 'host-peer');
      expect(replies).toEqual([{ type: 'RIT_TIMING_REPLY', requestId: request.requestId, remainingMs: 8_000 }]);
      guestSend({ type: 'JOIN_REQUEST', playerId: 'guest-1', playerName: 'Guest' }, 'host-peer');
      const resync = snapshots.at(-1)!;
      expect(resync.ritDeadlineAt).toBe(pending.ritDeadlineAt);
      vi.advanceTimersByTime(7_999);
      expect(useTableStore.getState().gameState?.runItTwicePrompt?.resolvedRuns).toBeUndefined();
      vi.advanceTimersByTime(1);
      const settled = snapshots.at(-1)!;

      const { hostSend, otherSend, outgoing } = connectRitGuest();
      vi.setSystemTime(pending.sentAt + offset + 1_500);
      if (hasPrior) hostSend(waiting, 'guest-peer');
      hostSend(pending, 'guest-peer');
      expect(outgoing).toEqual([request]);
      expect(useTableStore.getState().runItTwiceDeadlineAt).toBeNull();
      vi.advanceTimersByTime(2_000);
      otherSend(replies[0], 'guest-peer');
      hostSend({ ...replies[0], requestId: request.requestId + 1 }, 'guest-peer');
      expect(useTableStore.getState().runItTwiceDeadlineAt).toBeNull();
      hostSend(replies[0], 'guest-peer');
      const bound = performance.now() + 6_000;
      expect(useTableStore.getState().runItTwiceDeadlineAt).toBe(bound);
      vi.setSystemTime(Date.now() + 120_000);
      hostSend(resync, 'guest-peer');
      hostSend(pending, 'guest-peer');
      hostSend({ ...replies[0], remainingMs: 10_000 }, 'guest-peer');
      expect(outgoing).toEqual([request]);
      expect(useTableStore.getState().runItTwiceDeadlineAt).toBe(bound);
      hostSend(settled, 'guest-peer');
      hostSend(pending, 'guest-peer');
      expect(useTableStore.getState().gameState?.runItTwicePrompt?.resolvedRuns).toBe(1);
      expect(useTableStore.getState().runItTwiceDeadlineAt).toBeNull();
    },
  );

  it('keeps votes available when an RIT timing reply provides no positive bound', () => {
    const { pending } = capturePendingRit();
    const { hostSend, outgoing } = connectRitGuest();
    hostSend(pending, 'guest-peer');
    vi.advanceTimersByTime(2_000);
    const reply = { type: 'RIT_TIMING_REPLY', requestId: pending.sequence!, remainingMs: 1_900 } as const;
    hostSend(reply, 'guest-peer');
    expect(useTableStore.getState().runItTwiceDeadlineAt).toBeNull();
    useTableStore.getState().submitRunItTwiceVote(2);
    expect(outgoing.at(-1)).toMatchObject({ type: 'RUN_IT_TWICE_VOTE', handNumber: 1, runs: 2 });
    hostSend({ ...reply, remainingMs: 10_000 }, 'guest-peer');
    expect(useTableStore.getState().runItTwiceDeadlineAt).toBeNull();
  });

  it('orders RIT snapshots across acknowledgement, next hand, restart and host rebinding', () => {
    const { waiting, pending, guestSend, snapshots } = capturePendingRit();
    guestSend({ type: 'RUN_IT_TWICE_VOTE', playerId: 'guest-1', handNumber: 1, runs: 2 }, 'host-peer');
    const ack = snapshots.at(-1)!;
    expect(ack.sentAt).toBe(pending.sentAt);
    vi.advanceTimersByTime(10_000);
    const settled = snapshots.at(-1)!;
    const busted = settled.state.players.find((player) => player.stack === 0);
    if (busted?.id === 'local-host') useTableStore.getState().requestRebuy();
    if (busted?.id === 'guest-1') guestSend({ type: 'REBUY_REQUEST', playerId: 'guest-1' }, 'host-peer');
    useTableStore.getState().startNextHand();
    const next = snapshots.at(-1)!;
    useTableStore.getState().restartTable();
    const restarted = snapshots.at(-1)!;
    const { net, hostSend, otherSend } = connectRitGuest();
    hostSend(waiting, 'guest-peer');
    hostSend(pending, 'guest-peer');
    hostSend(ack, 'guest-peer');
    hostSend(pending, 'guest-peer');
    expect.soft(useTableStore.getState().gameState).toEqual(ack.state);
    hostSend(next, 'guest-peer');
    hostSend(pending, 'guest-peer');
    expect.soft(useTableStore.getState().gameState?.handNumber).toBe(2);
    hostSend(restarted, 'guest-peer');
    expect(useTableStore.getState().gameState?.handNumber).toBe(0);

    net.disconnectPeer('host-peer', 'guest-peer');
    net.connectPeers('host-peer', 'guest-peer');
    otherSend({ ...next, sequence: restarted.sequence! + 1 }, 'guest-peer');
    hostSend(next, 'guest-peer');
    expect(useTableStore.getState().hostOffline).toBe(true);
    hostSend({ ...restarted, sequence: restarted.sequence! + 1 }, 'guest-peer');
    expect(useTableStore.getState().hostOffline).toBe(false);

    const newRoom = createSimulatedNetwork();
    const [newHostSend] = newRoom.makeFactory('new-host')({ appId: 'test' }, 'side-holdem-v1-RITD')
      .makeAction<ProtocolMessage>('sh-msg-v1');
    useTableStore.getState().joinGuestRoom('RITD', { roomFactory: newRoom.makeFactory('guest-peer') });
    hostSend(next, 'guest-peer');
    expect(useTableStore.getState().gameState).toBeNull();
    newRoom.connectPeers('new-host', 'guest-peer'); // CHANGED
    newHostSend({ ...waiting, sequence: 1 }, 'guest-peer');
    expect(useTableStore.getState().gameState).toEqual(waiting.state);
  });

  it('accepts ordered legacy votes without a countdown and rejects a later sequence downgrade', () => {
    const { waiting, pending, guestSend, snapshots } = capturePendingRit();
    guestSend({ type: 'RUN_IT_TWICE_VOTE', playerId: 'guest-1', handNumber: 1, runs: 1 }, 'host-peer');
    const ack = snapshots.at(-1)!;
    const { hostSend, outgoing } = connectRitGuest();
    hostSend({ ...waiting, sequence: undefined }, 'guest-peer');
    hostSend({ ...pending, sequence: undefined }, 'guest-peer');
    expect(useTableStore.getState().gameState).toEqual(pending.state);
    expect(useTableStore.getState().runItTwiceDeadlineAt).toBeNull();
    expect(outgoing).toEqual([]);
    useTableStore.getState().submitRunItTwiceVote(1);
    expect(outgoing.at(-1)).toMatchObject({ type: 'RUN_IT_TWICE_VOTE', handNumber: 1, runs: 1 });
    hostSend(ack, 'guest-peer');
    hostSend({ ...pending, sequence: undefined, sentAt: ack.sentAt + 1 }, 'guest-peer');
    expect(useTableStore.getState().gameState).toEqual(ack.state);
  });

  it('defaults disconnected P2P guest to 1 run during pending RIT prompt even if host voted 2', () => {
    const net = createSimulatedNetwork();
    useTableStore.setState((s) => ({
      localPlayerId: 'local-host',
      settings: { ...s.settings, maxPlayers: 5, fillBotsInHost: false },
    }));
    useTableStore.getState().createHostRoom({
      roomCode: 'RITD',
      roomFactory: net.makeFactory('host-peer'),
      botDelayMs: 10,
    });

    const guestRoom = net.makeFactory('guest-peer')({ appId: 'test' }, 'side-holdem-v1-RITD');
    const [guestSend] = guestRoom.makeAction<ProtocolMessage>('sh-msg-v1');
    net.connectPeers('host-peer', 'guest-peer');
    guestSend(
      {
        type: 'JOIN_REQUEST',
        playerId: 'guest-1',
        playerName: 'GuestOne',
      },
      'host-peer'
    );

    useTableStore.getState().startNextHand();
    const firstActor = useTableStore.getState().gameState!.activePlayerId!;
    if (firstActor === 'local-host') {
      useTableStore.getState().performAction({ type: 'all_in' });
      guestSend(
        { type: 'PLAYER_ACTION', playerId: 'guest-1', handNumber: 1, action: { type: 'call' } },
        'host-peer'
      );
    } else {
      guestSend(
        { type: 'PLAYER_ACTION', playerId: 'guest-1', handNumber: 1, action: { type: 'all_in' } },
        'host-peer'
      );
      useTableStore.getState().performAction({ type: 'call' });
    }

    // Host votes 2, then guest disconnects without voting -> must resolve to 1 run immediately
    useTableStore.getState().submitRunItTwiceVote(2);
    expect(useTableStore.getState().gameState?.phase).toBe('preflop');

    net.disconnectPeer('guest-peer', 'host-peer');
    const resolved = useTableStore.getState().gameState!;
    expect(resolved.phase).toBe('showdown');
    expect(resolved.runItTwicePrompt?.resolvedRuns).toBe(1);
    expect(resolved.secondBoard).toBeNull();
  });
});
