// CHANGED
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createP2PRoomSession } from '../p2p';
import { startSignaling } from '../signaling';

const connect = vi.hoisted(() => {
  vi.stubGlobal('window', {}); // Trystero detects browser mode at module evaluation.
  return vi.fn();
});
vi.mock('mqtt', () => ({ default: { connect } }));

class Socket {
  static opened: Socket[] = [];
  constructor() { Socket.opened.push(this); }
  readyState = 1;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  close = vi.fn();
  send = vi.fn();
}

function broker() {
  const events = new Map<string, (...args: unknown[]) => void>();
  return {
    connected: true, events,
    on: (key: string, fn: () => void) => events.set(key, fn),
    removeAllListeners: (key: string) => events.delete(key),
    end: vi.fn(), publish: vi.fn(),
  };
}

class Connection extends EventTarget {
  static created: Connection[] = [];
  constructor() { super(); Connection.created.push(this); }
  signalingState = 'stable';
  iceConnectionState = 'new';
  iceGatheringState = 'complete';
  localDescription = { type: 'offer', sdp: 'offer' };
  setLocalDescription = vi.fn();
  channel = Object.assign(new EventTarget(), {
    onopen: () => {}, onclose: () => {}, close: vi.fn(), send: vi.fn(),
    onmessage: (_: { data: ArrayBuffer }) => {},
  });
  createDataChannel() { return this.channel; }
  close = vi.fn(() => { this.signalingState = 'closed'; });
}

describe('dual signaling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('addEventListener', vi.fn());
    vi.stubGlobal('removeEventListener', vi.fn());
    Socket.opened = [];
    Connection.created = [];
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('RTCPeerConnection', Connection);
    connect.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([[true, false], [false, true], [true, true], [false, false]])(
    'isolates initialization failures (Nostr %s, MQTT %s)', (nostr, mqtt) => {
      const client = broker();
      if (!nostr) vi.stubGlobal('WebSocket', class { constructor() { throw Error(); } });
      connect.mockImplementation(() => { if (!mqtt) throw Error(); return client; });
      const start = () => startSignaling(['wss://example'], ['room', 'me'], 'hello', vi.fn());
      if (!nostr && !mqtt) {
        expect(start).toThrow('No signaling');
      } else {
        const links = start();
        expect(links.counts()).toEqual({ nostr: Number(nostr), mqtt: mqtt ? 2 : 0 });
        Socket.opened[0]?.onclose?.();
        links.close();
        expect(client.end).toHaveBeenCalledTimes(mqtt ? 2 : 0);
        if (nostr) expect(Socket.opened[0].close).toHaveBeenCalledOnce();
      }
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('coalesces simultaneous announcements into one action stream and disposes both paths', async () => {
    const client = broker();
    connect.mockReturnValue(client);
    const session = createP2PRoomSession({ roomCode: 'CD45', relayUrls: ['wss://example'] });
    const join = vi.fn(), leave = vi.fn(), receive = vi.fn();
    session.onPeerJoin(join);
    session.onPeerLeave(leave);
    session.onMessage(receive);
    await vi.waitFor(() => expect(session.getOpenRelayCount?.()).toBe(3));
    expect(session.diagnostics?.().discovered).toBe(false);
    const peerId = '0'.repeat(20);
    const content = JSON.stringify({ peerId, dual: true });
    Socket.opened[0].onmessage?.({ data: JSON.stringify(['EVENT', '0', { content }]) });
    client.events.get('message')?.('room', content);
    await vi.waitFor(() => expect(Connection.created[0]?.setLocalDescription).toHaveBeenCalledOnce());
    expect(Connection.created).toHaveLength(1);
    const pc = Connection.created[0];
    pc.iceConnectionState = 'checking';
    expect(session.diagnostics?.()).toMatchObject({ discovered: true, ice: 'checking' });
    vi.advanceTimersByTime(8000);
    expect(session.diagnostics?.().stalled).toBe(true);
    pc.iceConnectionState = 'connected';
    pc.channel.onopen();
    expect(session.diagnostics?.()).toMatchObject({ ice: 'connected', stalled: false });
    expect(join).toHaveBeenCalledOnce();
    const msg = { type: 'START_HAND' as const, requestedBy: 'bob' };
    await session.broadcast(msg);
    expect(pc.channel.send).toHaveBeenCalledOnce();
    pc.channel.onmessage({ data: pc.channel.send.mock.calls[0][0].buffer });
    expect(receive).toHaveBeenCalledExactlyOnceWith(msg, peerId);
    pc.channel.onclose();
    expect(leave).toHaveBeenCalledOnce();
    const done = session.leave();
    await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(client.end).toHaveBeenCalledTimes(2);
    expect(Socket.opened[0].close).toHaveBeenCalledOnce();
    expect(pc.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports total startup failure and removes the exact Trystero unload handler', async () => {
    const add = vi.mocked(globalThis.addEventListener);
    const remove = vi.mocked(globalThis.removeEventListener);
    vi.stubGlobal('WebSocket', class { constructor() { throw Error(); } });
    connect.mockImplementation(() => { throw Error(); });
    const session = createP2PRoomSession({ roomCode: 'CD45' });
    await vi.waitFor(() => expect(session.getState()).toBe('error'));
    expect(add).toHaveBeenCalledWith('beforeunload', expect.any(Function));
    expect(remove).toHaveBeenCalledWith('beforeunload', add.mock.calls[0][1]);
    await vi.advanceTimersByTimeAsync(100);
    await session.leave();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases a partially initialized room and does not start sockets after immediate exit', async () => {
    const leave = vi.fn();
    expect(() => createP2PRoomSession({ roomCode: 'CD45', roomFactory: () => ({
      makeAction: () => { throw Error('init'); }, onPeerJoin: vi.fn(), onPeerLeave: vi.fn(), leave,
    }) })).toThrow('init');
    expect(leave).toHaveBeenCalledOnce();
    const session = createP2PRoomSession({ roomCode: 'CD45' });
    const done = session.leave();
    await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(connect).not.toHaveBeenCalled();
    expect(Socket.opened).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
