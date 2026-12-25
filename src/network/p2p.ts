import { dualRoom } from './dualRoom'; // CHANGED
import { selfId as trysteroSelfId } from './trystero';
import type { Diagnostics } from './ice';
import type { BaseRoomConfig, RelayConfig, TurnConfig } from 'trystero';
import { getLocale, t, type Locale } from '../i18n';
import { isProtocolMessage, toRoomNamespace, type ProtocolMessage } from './protocol';

export const DEFAULT_APP_ID = 'side-holdem-p2p-v1' as const;
export const DEFAULT_ACTION_NAMESPACE = 'sh-msg-v1' as const;

/**
 * 32-character uppercase alphanumeric alphabet excluding ambiguous characters (`0`, `O`, `1`, `I`).
 */
export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ' as const;
export const ROOM_CODE_LENGTH = 4 as const;

export type P2PConnectionState = 'connecting' | 'connected' | 'disconnected' | 'error';

export type ConnectionPhase =
  | 'connecting_relay'
  | 'waiting_for_host'
  | 'connected'
  | 'error'
  | 'disconnected';

export type NetworkErrorCode =
  | 'relay_unreachable'
  | 'join_timeout'
  | 'handshake_timeout'
  | 'ice_failed'
  | 'host_disconnected';

export interface NetworkErrorInfo {
  code: NetworkErrorCode;
  title: string;
  message: string;
  canRetry: boolean;
  roomCode?: string;
}

/**
 * Curated, live-verified public Nostr relays spanning Asia/CN-accessible and global
 * networks for deterministic signaling redundancy.
 * Note: `trystero/nostr` already derives a deterministic subset from `appId`, but its
 * built-in list contains dead/auth-gated relays; passing an explicit 8-relay pool
 * ensures both peers overlap on active relays across no-VPN and VPN networks.
 */
export const DEFAULT_NOSTR_RELAY_URLS: readonly string[] = [
  'wss://yabu.me/v2',
  'wss://nostr.data.haus',
  'wss://nostr.sathoarder.com',
  'wss://relay.binaryrobot.com',
  'wss://relay.mostro.network',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.snort.social',
] as const;

export const DEFAULT_RELAY_REDUNDANCY = DEFAULT_NOSTR_RELAY_URLS.length;

// CHANGED: Keep a small UDP pool with regional and international endpoints.
export const DEFAULT_RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.miwifi.com:3478' },
    { urls: 'stun:stun.chat.bilibili.com:3478' },
    { urls: 'stun:stun.nextcloud.com:3478' },
  ],
};

export function buildNetworkError(
  code: NetworkErrorCode,
  roomCode?: string,
  detail?: string,
  locale: Locale = getLocale()
): NetworkErrorInfo {
  const normalizedCode = roomCode ? normalizeRoomCode(roomCode) : undefined;
  switch (code) {
    case 'relay_unreachable':
      return {
        code,
        title: t('netError.relayTitle', undefined, locale),
        message: detail
          ? t('netError.relayMsgDetail', { detail }, locale)
          : t('netError.relayMsg', undefined, locale),
        canRetry: Boolean(normalizedCode),
        roomCode: normalizedCode,
      };
    case 'join_timeout':
      return {
        code,
        title: t('netError.joinTimeoutTitle', undefined, locale),
        message: t('netError.joinTimeoutMsg', undefined, locale),
        canRetry: Boolean(normalizedCode),
        roomCode: normalizedCode,
      };
    case 'handshake_timeout':
      return {
        code,
        title: t('netError.handshakeTimeoutTitle', undefined, locale),
        message: t('netError.handshakeTimeoutMsg', undefined, locale),
        canRetry: Boolean(normalizedCode),
        roomCode: normalizedCode,
      };
    case 'ice_failed':
      return {
        code,
        title: t('netError.iceFailedTitle', undefined, locale),
        message: detail
          ? t('netError.iceFailedMsgDetail', { detail }, locale)
          : t('netError.iceFailedMsg', undefined, locale),
        canRetry: Boolean(normalizedCode),
        roomCode: normalizedCode,
      };
    case 'host_disconnected':
      return {
        code,
        title: t('netError.hostDisconnectedTitle', undefined, locale),
        message: t('netError.hostDisconnectedMsg', undefined, locale),
        canRetry: Boolean(normalizedCode),
        roomCode: normalizedCode,
      };
  }
}

export type TrysteroActionSender<T> = (data: T, targetPeers?: string | string[] | null) => Promise<void[]> | void;
export type TrysteroActionReceiver<T> = (receiver: (data: T, peerId: string) => void) => void;

export interface TrysteroRoomLike {
  makeAction: <T>(namespace: string) => [TrysteroActionSender<T>, TrysteroActionReceiver<T>, unknown?];
  onPeerJoin: (fn: (peerId: string) => void) => void;
  onPeerLeave: (fn: (peerId: string) => void) => void;
  leave: () => Promise<void> | void;
  diagnostics?: () => Diagnostics; // CHANGED
  getPeers?: () => Record<string, unknown>;
}

export type TrysteroRoomFactory = (
  config: BaseRoomConfig & RelayConfig & TurnConfig,
  roomId: string
) => TrysteroRoomLike;

export interface RelaySocketLike {
  readyState: number;
}

export interface P2PRoomOptions {
  roomCode: string;
  appId?: string;
  password?: string;
  relayUrls?: string[];
  relayRedundancy?: number;
  rtcConfig?: RTCConfiguration;
  roomFactory?: TrysteroRoomFactory;
  relaySocketsGetter?: () => Record<string, RelaySocketLike | undefined>;
  selfId?: string;
}

export interface P2PTransport {
  readonly roomCode: string;
  readonly namespace: string;
  readonly selfId: string;
  getState: () => P2PConnectionState;
  getPeers: () => string[];
  diagnostics?: () => Diagnostics; // CHANGED
  getOpenRelayCount?: () => number | null;
  onStateChange: (cb: (state: P2PConnectionState, error?: string | null) => void) => () => void;
  onPeerJoin: (cb: (peerId: string) => void) => () => void;
  onPeerLeave: (cb: (peerId: string) => void) => () => void;
  onMessage: (cb: (message: ProtocolMessage, peerId: string) => void) => () => void;
  sendToPeer: (peerId: string, message: ProtocolMessage) => Promise<void>;
  broadcast: (message: ProtocolMessage) => Promise<void>;
  leave: () => Promise<void> | void;
}

/**
 * Generates a 4-character uppercase room code excluding ambiguous characters (`0, O, 1, I`).
 */
export function generateRoomCode(rng: () => number = Math.random): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    const idx = Math.floor(rng() * ROOM_CODE_ALPHABET.length);
    const clamped = Math.max(0, Math.min(ROOM_CODE_ALPHABET.length - 1, idx));
    code += ROOM_CODE_ALPHABET[clamped];
  }
  return code;
}

export function normalizeRoomCode(code: string): string {
  return code.trim().toUpperCase();
}

export function isValidRoomCode(code: string): boolean {
  const normalized = normalizeRoomCode(code);
  if (normalized.length !== ROOM_CODE_LENGTH) return false;
  for (const ch of normalized) {
    if (!ROOM_CODE_ALPHABET.includes(ch)) return false;
  }
  return true;
}

export function createP2PRoomSession(options: P2PRoomOptions): P2PTransport {
  const roomCode = normalizeRoomCode(options.roomCode);
  const namespace = toRoomNamespace(roomCode);
  const resolvedSelfId = options.selfId ?? trysteroSelfId;
  const relaySocketsGetter = options.relaySocketsGetter;

  let state: P2PConnectionState = 'connecting';
  let lastError: string | null = null;
  let hasLeft = false;

  const peers = new Set<string>();
  const stateListeners = new Set<(nextState: P2PConnectionState, error?: string | null) => void>();
  const peerJoinListeners = new Set<(peerId: string) => void>();
  const peerLeaveListeners = new Set<(peerId: string) => void>();
  const messageListeners = new Set<(message: ProtocolMessage, peerId: string) => void>();

  const setState = (nextState: P2PConnectionState, error: string | null = null) => {
    if (state === nextState && lastError === error) return;
    state = nextState;
    lastError = error;
    for (const cb of stateListeners) {
      cb(state, lastError);
    }
  };

  let room: TrysteroRoomLike | undefined; // CHANGED
  const leaveRoom = () => {
    if (!room) return;
    // CHANGED: dualRoom removes the inner Trystero listener itself.
    if (options.roomFactory) globalThis.removeEventListener?.('beforeunload', room.leave);
    return room.leave();
  };
  let sendAction: TrysteroActionSender<unknown>;
  let resolvedRelayUrls: string[] = [];

  try {
    resolvedRelayUrls = options.relayUrls ? [...options.relayUrls] : [...DEFAULT_NOSTR_RELAY_URLS];
    const resolvedRelayRedundancy =
      options.relayRedundancy !== undefined
        ? options.relayRedundancy
        : resolvedRelayUrls.length;
    const config: BaseRoomConfig & RelayConfig & TurnConfig = {
      appId: options.appId ?? DEFAULT_APP_ID,
      ...(options.password ? { password: options.password } : {}),
      relayUrls: resolvedRelayUrls,
      relayRedundancy: resolvedRelayRedundancy,
      rtcConfig: options.rtcConfig ?? DEFAULT_RTC_CONFIG,
    };

    room = options.roomFactory // CHANGED
      ? options.roomFactory(config, namespace)
      : dualRoom(config, namespace, error => setState('error', error));

    const [sender, receiver] = room.makeAction<unknown>(DEFAULT_ACTION_NAMESPACE);
    sendAction = sender;

    room.onPeerJoin((peerId) => {
      if (hasLeft || peers.has(peerId)) return; // CHANGED
      peers.add(peerId);
      for (const cb of peerJoinListeners) {
        cb(peerId);
      }
    });

    room.onPeerLeave((peerId) => {
      if (hasLeft || !peers.delete(peerId)) return; // CHANGED
      for (const cb of peerLeaveListeners) {
        cb(peerId);
      }
    });

    receiver((payload, peerId) => {
      if (hasLeft || !peers.has(peerId)) return; // CHANGED: Discard frames after departure.
      if (!isProtocolMessage(payload)) {
        return;
      }
      for (const cb of messageListeners) {
        cb(payload, peerId);
      }
    });

    if (state === 'connecting') {
      setState('connected', null);
    }
  } catch (err) {
    hasLeft = true; // CHANGED: Stop callbacks during partial setup teardown.
    try {
      void leaveRoom()?.catch(() => {});
    } catch {
      // Preserve the setup error.
    }
    const message = err instanceof Error ? err.message : 'Failed to join P2P room';
    setState('error', message);
    throw err;
  }

  return {
    roomCode,
    namespace,
    selfId: resolvedSelfId,

    getState: () => state,
    getPeers: () => Array.from(peers),
    diagnostics: room.diagnostics, // CHANGED
    getOpenRelayCount: () => {
      if (room.diagnostics) {
        const { nostr, mqtt } = room.diagnostics();
        return nostr + mqtt;
      }
      if (!relaySocketsGetter) return null;
      let sockets: Record<string, RelaySocketLike | undefined> | null | undefined;
      try {
        sockets = relaySocketsGetter();
      } catch {
        return null;
      }
      if (!sockets || typeof sockets !== 'object') return null;
      let openCount = 0;
      for (const url of resolvedRelayUrls) {
        const altUrl = url.endsWith('/') ? url.slice(0, -1) : `${url}/`;
        const socket = sockets[url] ?? sockets[altUrl];
        if (socket?.readyState === 1) {
          openCount++;
        }
      }
      return openCount;
    },

    onStateChange: (cb) => {
      stateListeners.add(cb);
      return () => {
        stateListeners.delete(cb);
      };
    },

    onPeerJoin: (cb) => {
      peerJoinListeners.add(cb);
      return () => {
        peerJoinListeners.delete(cb);
      };
    },

    onPeerLeave: (cb) => {
      peerLeaveListeners.add(cb);
      return () => {
        peerLeaveListeners.delete(cb);
      };
    },

    onMessage: (cb) => {
      messageListeners.add(cb);
      return () => {
        messageListeners.delete(cb);
      };
    },

    sendToPeer: async (peerId, message) => {
      if (hasLeft) return;
      await Promise.resolve(sendAction(message, peerId));
    },

    broadcast: async (message) => {
      if (hasLeft) return;
      await Promise.resolve(sendAction(message));
    },

    leave: () => {
      if (hasLeft) return;
      hasLeft = true;
      peers.clear();
      try {
        setState('disconnected', null);
      } catch {
        // Ignore throwing state listeners so underlying room.leave() always runs
      } finally {
        stateListeners.clear();
        peerJoinListeners.clear();
        peerLeaveListeners.clear();
        messageListeners.clear();
      }
      return leaveRoom(); // CHANGED
    },
  };
}
