import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_NOSTR_RELAY_URLS,
  DEFAULT_RELAY_REDUNDANCY,
  DEFAULT_RTC_CONFIG,
  ROOM_CODE_ALPHABET,
  ROOM_NAMESPACE_PREFIX,
  buildNetworkError,
  createP2PRoomSession,
  generateRoomCode,
  isValidRoomCode,
  type ProtocolMessage,
  type TrysteroRoomFactory,
} from '../index';

function createMockRoomHarness() {
  let joinCb: ((peerId: string) => void) | null = null;
  let leaveCb: ((peerId: string) => void) | null = null;
  let msgCb: ((data: unknown, peerId: string) => void) | null = null;

  const sendMock = vi.fn();
  const leaveMock = vi.fn();

  const factory = vi.fn<TrysteroRoomFactory>(() => ({
    makeAction: () => [
      sendMock,
      (receiver) => {
        msgCb = receiver as (data: unknown, peerId: string) => void;
      },
    ],
    onPeerJoin: (cb) => {
      joinCb = cb;
    },
    onPeerLeave: (cb) => {
      leaveCb = cb;
    },
    leave: leaveMock,
  }));

  return {
    factory,
    sendMock,
    leaveMock,
    emitJoin: (peerId: string) => joinCb?.(peerId),
    emitLeave: (peerId: string) => leaveCb?.(peerId),
    emitMessage: (data: unknown, peerId: string) => msgCb?.(data, peerId),
  };
}

describe('p2p networking', () => {
  // CHANGED: Trystero installs the same leave function as a browser listener.
  it('detaches the room unload callback exactly once on explicit leave', async () => {
    const remove = vi.fn();
    vi.stubGlobal('removeEventListener', remove);
    try {
      const h = createMockRoomHarness();
      const session = createP2PRoomSession({ roomCode: 'D3D9', roomFactory: h.factory });
      await session.leave();
      await session.leave();
      expect(remove).toHaveBeenCalledExactlyOnceWith('beforeunload', h.leaveMock);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // CHANGED: A failed action registration must not strand a joined room.
  it('leaves the underlying room if setup fails after joining', () => {
    const h = createMockRoomHarness();
    const factory: TrysteroRoomFactory = (cfg, id) => ({
      ...h.factory(cfg, id),
      makeAction: () => { throw new Error('registration failed'); },
    });
    expect(() => createP2PRoomSession({ roomCode: 'D3D9', roomFactory: factory })).toThrow('registration failed');
    expect(h.leaveMock).toHaveBeenCalledTimes(1);
  });

  it('generates 4-char uppercase codes excluding 0, O, 1, I', () => {
    for (let i = 0; i < 50; i++) {
      const code = generateRoomCode();
      expect(code).toHaveLength(4);
      expect(isValidRoomCode(code)).toBe(true);
      expect(code).not.toMatch(/[0O1I]/);
      for (const ch of code) {
        expect(ROOM_CODE_ALPHABET).toContain(ch);
      }
    }
    expect(isValidRoomCode('AB0C')).toBe(false);
    expect(isValidRoomCode('ABOC')).toBe(false);
    expect(isValidRoomCode('AB1C')).toBe(false);
    expect(isValidRoomCode('ABIC')).toBe(false);
    expect(isValidRoomCode('abc')).toBe(false);
    expect(isValidRoomCode('k9m2')).toBe(true);
  });

  it('creates a room session using normalized namespace and routes peer/message events', async () => {
    const harness = createMockRoomHarness();
    const session = createP2PRoomSession({
      roomCode: ' k9m2 ',
      roomFactory: harness.factory,
      selfId: 'self-1',
    });

    expect(session.roomCode).toBe('K9M2');
    expect(session.namespace).toBe(`${ROOM_NAMESPACE_PREFIX}K9M2`);
    expect(session.getState()).toBe('connected');
    expect(harness.factory).toHaveBeenCalledWith(
      expect.objectContaining({ appId: 'side-holdem-p2p-v1' }),
      `${ROOM_NAMESPACE_PREFIX}K9M2`
    );

    const joined: string[] = [];
    const left: string[] = [];
    const received: Array<{ msg: ProtocolMessage; peerId: string }> = [];

    session.onPeerJoin((id) => joined.push(id));
    session.onPeerLeave((id) => left.push(id));
    session.onMessage((msg, peerId) => received.push({ msg, peerId }));

    harness.emitJoin('peer-a');
    expect(joined).toEqual(['peer-a']);
    expect(session.getPeers()).toEqual(['peer-a']);

    // Invalid payloads are ignored
    harness.emitMessage({ invalid: true }, 'peer-a');
    harness.emitMessage('not-an-object', 'peer-a');
    expect(received).toHaveLength(0);

    // Valid protocol message is delivered
    const joinReq: ProtocolMessage = {
      type: 'JOIN_REQUEST',
      playerId: 'p-2',
      playerName: 'Bob',
    };
    harness.emitMessage(joinReq, 'peer-a');
    expect(received).toEqual([{ msg: joinReq, peerId: 'peer-a' }]);

    await session.sendToPeer('peer-a', { type: 'START_HAND', requestedBy: 'self-1' });
    expect(harness.sendMock).toHaveBeenCalledWith(
      { type: 'START_HAND', requestedBy: 'self-1' },
      'peer-a'
    );

    await session.broadcast({
      type: 'ROOM_NOTICE',
      level: 'info',
      code: 'TEST',
      message: 'hello',
      timestamp: 123,
    });
    expect(harness.sendMock).toHaveBeenLastCalledWith({
      type: 'ROOM_NOTICE',
      level: 'info',
      code: 'TEST',
      message: 'hello',
      timestamp: 123,
    });

    harness.emitLeave('peer-a');
    expect(left).toEqual(['peer-a']);
    expect(session.getPeers()).toEqual([]);

    await session.leave();
    expect(session.getState()).toBe('disconnected');
    expect(harness.leaveMock).toHaveBeenCalledTimes(1);
  });

  it('passes legacy Nostr relays and a compact STUN rtcConfig by default', () => {
    const harness = createMockRoomHarness();
    createP2PRoomSession({
      roomCode: 'AB23',
      roomFactory: harness.factory,
      selfId: 'self-2',
    });

    expect(DEFAULT_NOSTR_RELAY_URLS).toEqual([
      'wss://yabu.me/v2',
      'wss://nostr.data.haus',
      'wss://nostr.sathoarder.com',
      'wss://relay.binaryrobot.com',
      'wss://relay.mostro.network',
      'wss://nos.lol',
      'wss://relay.primal.net',
      'wss://relay.snort.social',
    ]);
    expect(DEFAULT_RELAY_REDUNDANCY).toBe(8);
    expect(DEFAULT_NOSTR_RELAY_URLS).not.toContain('wss://relay.damus.io');
    expect(DEFAULT_NOSTR_RELAY_URLS).not.toContain('wss://relay.nostr.band');

    expect(harness.factory).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: 'side-holdem-p2p-v1',
        relayUrls: [...DEFAULT_NOSTR_RELAY_URLS],
        relayRedundancy: 8,
        rtcConfig: DEFAULT_RTC_CONFIG,
      }),
      `${ROOM_NAMESPACE_PREFIX}AB23`
    );

    const stunUrls = (DEFAULT_RTC_CONFIG.iceServers ?? []).map((s) => s.urls);
    expect(stunUrls).toEqual([
      'stun:stun.miwifi.com:3478',
      'stun:stun.chat.bilibili.com:3478',
      'stun:stun.nextcloud.com:3478',
    ]);
    expect(stunUrls.some((u) => String(u).includes('google.com'))).toBe(false);
  });

  it('clears listeners on leave so no zombie callbacks fire', async () => {
    const harness = createMockRoomHarness();
    const session = createP2PRoomSession({
      roomCode: 'CD45',
      roomFactory: harness.factory,
    });

    const onJoin = vi.fn();
    const onLeave = vi.fn();
    const onMsg = vi.fn();
    session.onPeerJoin(onJoin);
    session.onPeerLeave(onLeave);
    session.onMessage(onMsg);

    await session.leave();

    harness.emitJoin('late-peer');
    harness.emitLeave('late-peer');
    harness.emitMessage({ type: 'START_HAND' }, 'late-peer');

    expect(onJoin).not.toHaveBeenCalled();
    expect(onLeave).not.toHaveBeenCalled();
    expect(onMsg).not.toHaveBeenCalled();
  });

  it('builds distinct actionable Chinese error messages for all failure kinds', () => {
    const relayErr = buildNetworkError('relay_unreachable', 'k9m2');
    expect(relayErr.roomCode).toBe('K9M2');
    expect(relayErr.canRetry).toBe(true);
    expect(relayErr.message).toContain('信令节点');

    const joinTimeout = buildNetworkError('join_timeout', 'K9M2');
    expect(joinTimeout.title).toContain('超时');
    expect(joinTimeout.message).toContain('房间号');

    const handshakeTimeout = buildNetworkError('handshake_timeout', 'K9M2');
    expect(handshakeTimeout.message).toContain('VPN');
    expect(handshakeTimeout.message).toContain('UDP');

    const iceFailed = buildNetworkError('ice_failed', 'K9M2');
    expect(iceFailed.message).toContain('VPN');
    expect(iceFailed.message).toContain('WebRTC');

    const hostDisconnected = buildNetworkError('host_disconnected', 'K9M2');
    expect(hostDisconnected.title).toContain('房主');
  });

  it('reports open relay count from configured relay sockets and returns null for uninstrumented mocks', () => {
    const harness = createMockRoomHarness();
    const uninstrumented = createP2PRoomSession({
      roomCode: 'RL23',
      roomFactory: harness.factory,
    });
    expect(uninstrumented.getOpenRelayCount?.()).toBeNull();

    const blocked = createP2PRoomSession({
      roomCode: 'RL24',
      roomFactory: harness.factory,
      relayUrls: ['wss://relay-a.example', 'wss://relay-b.example'],
      relaySocketsGetter: () => ({
        'wss://relay-a.example': { readyState: 3 },
        'wss://relay-b.example': { readyState: 0 },
        'wss://unrelated.example': { readyState: 1 },
      }),
    });
    expect(blocked.getOpenRelayCount?.()).toBe(0);

    const partial = createP2PRoomSession({
      roomCode: 'RL25',
      roomFactory: harness.factory,
      relayUrls: ['wss://relay-a.example', 'wss://relay-b.example'],
      relaySocketsGetter: () => ({
        'wss://relay-a.example': { readyState: 1 },
        'wss://relay-b.example': { readyState: 3 },
      }),
    });
    expect(partial.getOpenRelayCount?.()).toBe(1);

    const defaultPoolOpen = createP2PRoomSession({
      roomCode: 'RL26',
      roomFactory: harness.factory,
      relaySocketsGetter: () =>
        Object.fromEntries(
          DEFAULT_NOSTR_RELAY_URLS.map((url, idx) => [url, { readyState: idx < 3 ? 1 : 3 }])
        ),
    });
    expect(defaultPoolOpen.getOpenRelayCount?.()).toBe(3);

    const defaultPoolAllClosed = createP2PRoomSession({
      roomCode: 'RL27',
      roomFactory: harness.factory,
      relaySocketsGetter: () =>
        Object.fromEntries(DEFAULT_NOSTR_RELAY_URLS.map((url) => [url, { readyState: 3 }])),
    });
    expect(defaultPoolAllClosed.getOpenRelayCount?.()).toBe(0);

    const trailingSlashSockets = createP2PRoomSession({
      roomCode: 'RL28',
      roomFactory: harness.factory,
      relayUrls: ['wss://nos.lol', 'wss://yabu.me/v2'],
      relaySocketsGetter: () => ({
        'wss://nos.lol/': { readyState: 1 },
        'wss://yabu.me/v2': { readyState: 3 },
      }),
    });
    expect(trailingSlashSockets.getOpenRelayCount?.()).toBe(1);

    const throwingGetter = createP2PRoomSession({
      roomCode: 'RL29',
      roomFactory: harness.factory,
      relaySocketsGetter: () => {
        throw new Error('socket map unavailable');
      },
    });
    expect(throwingGetter.getOpenRelayCount?.()).toBeNull();
  });

  it('still calls room.leave() and clears listeners if a state listener throws during leave', async () => {
    const harness = createMockRoomHarness();
    const session = createP2PRoomSession({
      roomCode: 'TH23',
      roomFactory: harness.factory,
    });

    const onMsg = vi.fn();
    session.onStateChange((next) => {
      if (next === 'disconnected') {
        throw new Error('listener boom');
      }
    });
    session.onMessage(onMsg);

    await session.leave();

    expect(harness.leaveMock).toHaveBeenCalledTimes(1);
    harness.emitMessage({ type: 'START_HAND' }, 'peer-a');
    expect(onMsg).not.toHaveBeenCalled();
  });
});
