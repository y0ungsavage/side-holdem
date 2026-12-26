import { create } from 'zustand';
import {
  addPlayer,
  applyAction,
  chooseBotAction,
  chooseBotRunItTwiceVote,
  createTable,
  getLegalActions,
  rabbitHunt,
  rebuyPlayer,
  revealWinningCards,
  startHand,
  submitRunItTwiceVote as engineSubmitRunItTwiceVote,
  type ActionType,
  type GameState,
  type GameVariant,
  type LegalActions,
  type PlayerActionInput,
  type Rng,
  type SanitizedGameState,
  type TableConfig,
  type TableMode,
} from '../engine';
import {
  EMOTE_IDS,
  buildNetworkError,
  createP2PRoomSession,
  generateRoomCode,
  normalizeRoomCode,
  sanitizeStateForPlayer,
  type ConnectionPhase,
  type EmoteId,
  type NetworkErrorInfo,
  type P2PConnectionState,
  type P2PTransport,
  type ProtocolMessage,
  type RoomNoticeLevel,
  type TrysteroRoomFactory,
} from '../network';
import { getLocale, t, type TranslationKey } from '../i18n'; // CHANGED
import {
  createEmptyCareerStats,
  loadCareerStats,
  pickBetterHandRank,
  recordCompletedHand,
  resetCareerStatsStorage,
  sanitizeCareerStats,
  saveCareerStats,
  type CareerStats,
} from '../lib/careerStats';
import { getPhaseLabel } from '../lib/phaseLabels';
import { deleteStored, readStored, writeStored } from '../lib/storage';
import {
  getTransitionAnimationDurationMs,
  prefersReducedMotion,
  type TransitionSnapshot,
} from '../components/dealing';

export type GameMode = 'lobby' | 'solo' | 'host' | 'guest';

export interface TablePreset {
  id: string;
  label: string;
  smallBlind: number;
  bigBlind: number;
  startingStack: number;
  rebuyAmount: number;
}

export const TABLE_PRESETS: readonly TablePreset[] = [
  {
    id: '10-20',
    label: '10/20 · 5,000分',
    smallBlind: 10,
    bigBlind: 20,
    startingStack: 5000,
    rebuyAmount: 5000,
  },
  {
    id: '25-50',
    label: '25/50 · 10,000分',
    smallBlind: 25,
    bigBlind: 50,
    startingStack: 10000,
    rebuyAmount: 10000,
  },
  {
    id: '50-100',
    label: '50/100 · 25,000分',
    smallBlind: 50,
    bigBlind: 100,
    startingStack: 25000,
    rebuyAmount: 25000,
  },
] as const;

export const STACK_DEPTH_OPTIONS = [100, 200, 250] as const;
export type StackDepthBB = (typeof STACK_DEPTH_OPTIONS)[number];

export const P2P_TURN_TIMEOUT_MS = 25_000;
export const EMOTE_DURATION_MS = 3_000;
export const EMOTE_COOLDOWN_MS = 2_000;
const MAX_HAND_LOG_ENTRIES = 150;

export type PreActionMode = 'check_fold' | 'call_any' | null;

export interface HandLogEntry {
  id: string;
  handNumber: number;
  text: string;
  timestamp: number;
  kind: 'hand' | 'action' | 'showdown' | 'squid' | 'system';
}

export interface LedgerEntry {
  playerId: string;
  name: string;
  initialStack: number;
  totalRebuys: number;
  currentStack: number;
  netPoints: number;
}

export interface ActiveEmote {
  emoteId: EmoteId;
  expiresAt: number;
}

export interface LobbySettings {
  nickname: string;
  variant: GameVariant;
  mode: TableMode;
  maxPlayers: number;
  presetId: string;
  stackDepthBB: StackDepthBB;
  squidGameEnabled: boolean;
  fillBotsInHost: boolean;
  runItTwiceEnabled: boolean;
  soundEnabled: boolean;
}

export interface NoticeItem {
  id: string;
  level: RoomNoticeLevel;
  message: string;
  timestamp: number;
  squidSettlementHandNumber?: number; // CHANGED
}

export interface StartGameOptions {
  roomFactory?: TrysteroRoomFactory;
  relaySocketsGetter?: () => Record<string, { readyState: number } | undefined>;
  botDelayMs?: number;
  roomCode?: string;
  joinTimeoutMs?: number;
  joinSlowNoticeMs?: number;
  joinRetryIntervalMs?: number;
}

const STORAGE_KEY = 'side_holdem_settings_v1';
export const ACTIVE_TABLE_STORAGE_KEY = 'side_holdem_active_table_v1';
export const GUEST_JOIN_SLOW_NOTICE_MS = 15_000;
export const GUEST_JOIN_TIMEOUT_MS = 30_000;
export const GUEST_JOIN_RETRY_INTERVAL_MS = 1_500;

export const BOT_FOLD_DELAY_MS: readonly [number, number] = [1150, 1250];
export const BOT_ACTION_DELAY_MS: readonly [number, number] = [1850, 2000];

/**
 * Tiered AI action pacing:
 * - Pure folds: ~1200ms (1150-1250ms) so consecutive folds stay crisp yet readable.
 * - Check / Call / Bet / Raise / All-in: 1850-2000ms so check badges and chip bets are easy to follow.
 */
export function getTieredBotActionDelayMs(
  actionType: ActionType,
  rng: Rng = Math.random
): number {
  const [minMs, maxMs] = actionType === 'fold' ? BOT_FOLD_DELAY_MS : BOT_ACTION_DELAY_MS;
  const clampedRng = Math.max(0, Math.min(1, rng()));
  return Math.round(minMs + clampedRng * (maxMs - minMs));
}

export function reconcileCheckedPlayerIds(
  prevChecked: readonly string[],
  prevState: SanitizedGameState | null,
  nextState: SanitizedGameState
): string[] {
  if (nextState.phase === 'waiting' || nextState.phase === 'showdown') {
    return [];
  }

  const activeIds = new Set(
    nextState.players.filter((p) => p.status === 'active').map((p) => p.id)
  );
  const streetChanged =
    !prevState ||
    prevState.handNumber !== nextState.handNumber ||
    prevState.phase !== nextState.phase;

  const base = streetChanged
    ? []
    : prevChecked.filter((id) => activeIds.has(id));

  const action = nextState.lastAction;
  if (!action || action.street !== nextState.phase) {
    return base;
  }

  const sameActionAsPrev =
    !streetChanged &&
    prevState !== null &&
    prevState.lastAction !== null &&
    prevState.lastAction.street === action.street &&
    prevState.lastAction.playerId === action.playerId &&
    prevState.lastAction.type === action.type &&
    prevState.lastAction.amount === action.amount;

  if (sameActionAsPrev) {
    return base;
  }

  if (action.type === 'check') {
    if (activeIds.has(action.playerId) && !base.includes(action.playerId)) {
      return [...base, action.playerId];
    }
    return base;
  }

  return base.filter((id) => id !== action.playerId);
}

interface PersistedSoloSession {
  version: 1;
  localPlayerId: string;
  authoritativeState: GameState;
  handLog: HandLogEntry[];
  ledger: LedgerEntry[];
  sessionStats?: CareerStats;
  checkedPlayerIds?: string[];
  dealSeq: number;
}

function isValidPersistedSoloSession(raw: unknown): raw is PersistedSoloSession {
  if (!raw || typeof raw !== 'object') return false;
  const record = raw as Partial<PersistedSoloSession>;
  if (record.version !== 1) return false;
  if (typeof record.localPlayerId !== 'string' || !record.localPlayerId.trim()) return false;
  const auth = record.authoritativeState as Partial<GameState> | undefined;
  if (!auth || typeof auth !== 'object') return false;
  if (
    !Array.isArray(auth.players) ||
    !Array.isArray(auth.deck) ||
    !Array.isArray(auth.communityCards)
  ) {
    return false;
  }
  if (!auth.players.some((p) => p && typeof p.id === 'string' && p.id === record.localPlayerId)) {
    return false;
  }
  return true;
}

const DEFAULT_SETTINGS: LobbySettings = {
  nickname: '玩家',
  variant: 'standard',
  mode: 'tournament',
  maxPlayers: 6,
  presetId: TABLE_PRESETS[0].id,
  stackDepthBB: 250,
  squidGameEnabled: false,
  fillBotsInHost: true,
  runItTwiceEnabled: false,
  soundEnabled: true,
};

export function sortLedgerEntries(ledger: readonly LedgerEntry[]): LedgerEntry[] {
  return [...ledger].sort((a, b) => {
    if (b.netPoints !== a.netPoints) {
      return b.netPoints - a.netPoints;
    }
    if (b.currentStack !== a.currentStack) {
      return b.currentStack - a.currentStack;
    }
    return a.name.localeCompare(b.name, 'en');
  });
}

export function formatLedgerSummary(ledger: readonly LedgerEntry[]): string {
  if (ledger.length === 0) {
    return t('ledger.emptySummary');
  }
  const ranked = sortLedgerEntries(ledger);
  const lines = [t('ledger.summaryTitle')];
  ranked.forEach((entry, index) => {
    const netLabel = entry.netPoints > 0 ? `+${entry.netPoints}` : `${entry.netPoints}`;
    lines.push(
      `${index + 1}. ${t('ledger.summaryRow', {
        name: entry.name,
        initial: entry.initialStack,
        rebuy: entry.totalRebuys,
        current: entry.currentStack,
        net: netLabel,
      })}`
    );
  });
  return lines.join('\n');
}

function getPresetById(presetId: string): TablePreset {
  return TABLE_PRESETS.find((p) => p.id === presetId) ?? TABLE_PRESETS[0];
}

function normalizeStackDepthBB(value: unknown): StackDepthBB {
  return value === 100 || value === 200 || value === 250 ? value : 250;
}

export function getEffectivePresetStacks(
  presetId: string,
  stackDepthBB: StackDepthBB
): { startingStack: number; rebuyAmount: number } {
  const preset = getPresetById(presetId);
  const depth = normalizeStackDepthBB(stackDepthBB);
  const stack = preset.bigBlind * depth;
  return {
    startingStack: stack,
    rebuyAmount: stack,
  };
}

function normalizeVariant(variant: unknown): GameVariant {
  return variant === 'short_deck' ? 'short_deck' : 'standard';
}

function normalizeTableMode(mode: unknown): TableMode {
  return mode === 'cash' ? 'cash' : 'tournament';
}

function clampSeats(maxPlayers: number, variant: GameVariant = 'standard'): number {
  const minPlayers = variant === 'short_deck' ? 3 : 5;
  if (!Number.isFinite(maxPlayers)) return 6;
  return Math.max(minPlayers, Math.min(9, Math.round(maxPlayers)));
}

function makeLocalPlayerId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `p-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `p-${Math.random().toString(36).slice(2, 10)}`;
}

async function loadPersistedSettings(): Promise<Partial<LobbySettings> | null> {
  const raw = await readStored<unknown>(STORAGE_KEY);
  return raw && typeof raw === 'object' ? (raw as Partial<LobbySettings>) : null;
}

async function savePersistedSettings(settings: LobbySettings): Promise<void> {
  await writeStored(STORAGE_KEY, settings);
}

interface PendingJoinPeer {
  peerId: string;
  playerId: string;
  playerName: string;
  preferredSeat?: number;
}

export const RUN_IT_TWICE_TIMEOUT_MS = 10_000;

interface RuntimeContext {
  authoritativeState: GameState | null;
  transport: P2PTransport | null;
  botTimerId: ReturnType<typeof setTimeout> | null;
  turnTimerId: ReturnType<typeof setTimeout> | null;
  ritTimerId: ReturnType<typeof setTimeout> | null;
  ritHandNumber: number | null;
  ritTimeoutAt: number | null; // CHANGED: Host monotonic clock.
  guestTimeoutId: ReturnType<typeof setTimeout> | null;
  guestSlowNoticeTimerId: ReturnType<typeof setTimeout> | null;
  guestRetryTimerId: ReturnType<typeof setInterval> | null;
  botDelayOverrideMs: number | null;
  animationLockUntil: number;
  peerToPlayerId: Map<string, string>;
  playerIdToPeer: Map<string, string>;
  pendingJoins: Map<string, PendingJoinPeer>;
  disconnectedMidHandIds: Set<string>;
  lastSentSnapshotPayloadByPeer: Map<string, { serialized: string; sequence?: number }>; // CHANGED
  sessionGeneration: number;
  pendingLeavePromise: Promise<void> | null;
  hostPeerId: string | null;
  snapshotSequence: number; // CHANGED
  guestRitTiming: { requestId: number; handNumber: number; hostDeadlineAt: number; sentAt: number | null } | null; // CHANGED
  emoteCooldowns: Map<string, number>;
  emoteTimerIds: Map<string, ReturnType<typeof setTimeout>>;
  lastLoggedActionKey: string | null;
  lastRecordedStatsHandKey: string | null;
  unsubscribers: Array<() => void>;
}

export function getConnectionDiagnostics() { // CHANGED
  return runtime.transport?.diagnostics?.();
}

const runtime: RuntimeContext = {
  authoritativeState: null,
  transport: null,
  botTimerId: null,
  turnTimerId: null,
  ritTimerId: null,
  ritHandNumber: null,
  ritTimeoutAt: null, // CHANGED
  guestTimeoutId: null,
  guestSlowNoticeTimerId: null,
  guestRetryTimerId: null,
  botDelayOverrideMs: null,
  animationLockUntil: 0,
  peerToPlayerId: new Map(),
  playerIdToPeer: new Map(),
  pendingJoins: new Map(),
  disconnectedMidHandIds: new Set(),
  lastSentSnapshotPayloadByPeer: new Map(),
  sessionGeneration: 0,
  pendingLeavePromise: null,
  hostPeerId: null,
  snapshotSequence: 0, // CHANGED
  guestRitTiming: null, // CHANGED
  emoteCooldowns: new Map(),
  emoteTimerIds: new Map(),
  lastLoggedActionKey: null,
  lastRecordedStatsHandKey: null,
  unsubscribers: [],
};

function clearBotTimer(): void {
  if (runtime.botTimerId !== null) {
    clearTimeout(runtime.botTimerId);
    runtime.botTimerId = null;
  }
}

function clearTurnTimer(): void {
  if (runtime.turnTimerId !== null) {
    clearTimeout(runtime.turnTimerId);
    runtime.turnTimerId = null;
  }
}

function clearRitTimer(): void {
  if (runtime.ritTimerId !== null) {
    clearTimeout(runtime.ritTimerId);
    runtime.ritTimerId = null;
  }
  runtime.ritHandNumber = null;
  runtime.ritTimeoutAt = null; // CHANGED
}

function clearEmoteTimers(): void {
  for (const timerId of runtime.emoteTimerIds.values()) {
    clearTimeout(timerId);
  }
  runtime.emoteTimerIds.clear();
}

function clearGuestTimeout(): void {
  if (runtime.guestTimeoutId !== null) {
    clearTimeout(runtime.guestTimeoutId);
    runtime.guestTimeoutId = null;
  }
}

function clearGuestSlowNoticeTimer(): void {
  if (runtime.guestSlowNoticeTimerId !== null) {
    clearTimeout(runtime.guestSlowNoticeTimerId);
    runtime.guestSlowNoticeTimerId = null;
  }
}

function clearGuestRetryTimer(): void {
  if (runtime.guestRetryTimerId !== null) {
    clearInterval(runtime.guestRetryTimerId);
    runtime.guestRetryTimerId = null;
  }
}

function cleanupRuntime(): void {
  runtime.sessionGeneration++;
  clearBotTimer();
  clearTurnTimer();
  clearRitTimer();
  clearEmoteTimers();
  clearGuestTimeout();
  clearGuestSlowNoticeTimer();
  clearGuestRetryTimer();
  runtime.animationLockUntil = 0;
  for (const unsub of runtime.unsubscribers) {
    try {
      unsub();
    } catch {
      // Ignore cleanup listener errors
    }
  }
  runtime.unsubscribers = [];
  if (runtime.transport) {
    const transport = runtime.transport;
    runtime.transport = null;
    const prevLeave = runtime.pendingLeavePromise;
    if (prevLeave) {
      const leavePromise = prevLeave
        .then(() => transport.leave())
        .catch(() => {
          // Ignore leave errors
        });
      runtime.pendingLeavePromise = leavePromise;
      void leavePromise.finally(() => {
        if (runtime.pendingLeavePromise === leavePromise) {
          runtime.pendingLeavePromise = null;
        }
      });
    } else {
      try {
        const leaveResult = transport.leave();
        if (leaveResult && typeof leaveResult.then === 'function') {
          const leavePromise = leaveResult.catch(() => {
            // Ignore leave errors
          });
          runtime.pendingLeavePromise = leavePromise;
          void leavePromise.finally(() => {
            if (runtime.pendingLeavePromise === leavePromise) {
              runtime.pendingLeavePromise = null;
            }
          });
        }
      } catch {
        // Ignore leave errors
      }
    }
  }
  runtime.authoritativeState = null;
  runtime.botDelayOverrideMs = null;
  runtime.peerToPlayerId.clear();
  runtime.playerIdToPeer.clear();
  runtime.pendingJoins.clear();
  runtime.disconnectedMidHandIds.clear();
  runtime.lastSentSnapshotPayloadByPeer.clear();
  runtime.hostPeerId = null;
  runtime.snapshotSequence = 0; // CHANGED
  runtime.guestRitTiming = null; // CHANGED
  runtime.emoteCooldowns.clear();
  runtime.lastLoggedActionKey = null;
  runtime.lastRecordedStatsHandKey = null;
}

export interface TableStoreState {
  mode: GameMode;
  settings: LobbySettings;
  settingsLoaded: boolean;
  localPlayerId: string;
  roomCode: string | null;
  p2pState: P2PConnectionState | null;
  connectionPhase: ConnectionPhase | null;
  connectionError: NetworkErrorInfo | null;
  lastJoinRoomCode: string | null;
  lastConnectionAttempt: 'host' | 'guest' | null;
  peerCount: number;
  hostOffline: boolean;
  gameState: SanitizedGameState | null;
  notices: NoticeItem[];
  handLog: HandLogEntry[];
  ledger: LedgerEntry[];
  checkedPlayerIds: string[];
  sessionStats: CareerStats;
  careerStats: CareerStats;
  careerStatsLoaded: boolean;
  preAction: PreActionMode;
  preActionCallSnapshot: number | null;
  turnDeadlineAt: number | null;
  runItTwiceDeadlineAt: number | null; // CHANGED: Host wall time or guest monotonic lower bound.
  dealSeq: number;
  activeEmotes: Record<string, ActiveEmote>;

  initSettings: () => Promise<void>;
  initCareerStats: () => Promise<void>;
  resetCareerStats: () => Promise<void>;
  hydrateSession: () => Promise<boolean>;
  flushSoloSession: () => Promise<void>;
  suspendSession: () => void;
  resumeSoloSession: () => void;
  updateSettings: (patch: Partial<LobbySettings>) => void;
  addNotice: (level: RoomNoticeLevel, message: string) => void;
  dismissNotice: (id: string) => void;

  startSoloGame: (options?: StartGameOptions) => void;
  createHostRoom: (options?: StartGameOptions) => void;
  joinGuestRoom: (code: string, options?: StartGameOptions) => void;
  retryJoin: () => void;
  dismissConnectionError: () => void;
  restartTable: () => void;
  leaveTable: () => void;

  startNextHand: () => void;
  performAction: (action: PlayerActionInput) => void;
  requestRebuy: () => void;
  requestShowCards: () => void;
  requestRabbitHunt: () => void;
  submitRunItTwiceVote: (runs: 1 | 2) => void;
  setPreAction: (mode: PreActionMode) => void;
  sendEmote: (emoteId: EmoteId) => void;
  getMyLegalActions: () => LegalActions | null;
}

function createNotice(level: RoomNoticeLevel, message: string, squidSettlementHandNumber?: number): NoticeItem { // CHANGED
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    level,
    message,
    timestamp: Date.now(),
    squidSettlementHandNumber, // CHANGED
  };
}

function buildConfigFromSettings(settings: LobbySettings): TableConfig {
  const preset = getPresetById(settings.presetId);
  const variant = normalizeVariant(settings.variant);
  const mode = normalizeTableMode(settings.mode);
  const { startingStack, rebuyAmount } = getEffectivePresetStacks(
    settings.presetId,
    settings.stackDepthBB
  );
  return {
    variant,
    mode,
    maxPlayers: clampSeats(settings.maxPlayers, variant),
    smallBlind: preset.smallBlind,
    bigBlind: preset.bigBlind,
    baseSmallBlind: preset.smallBlind,
    baseBigBlind: preset.bigBlind,
    startingStack,
    rebuyAmount,
    blindIntervalHands: mode === 'tournament' ? 10 : 0,
    squidGameEnabled: Boolean(settings.squidGameEnabled),
    runItTwiceEnabled: Boolean(settings.runItTwiceEnabled),
  };
}

function createLogEntry(
  handNumber: number,
  kind: HandLogEntry['kind'],
  text: string,
  timestamp = Date.now()
): HandLogEntry {
  return {
    id: `${timestamp}-${Math.random().toString(36).slice(2, 8)}`,
    handNumber,
    text,
    timestamp,
    kind,
  };
}

function formatActionLogText(
  playerName: string,
  action: NonNullable<SanitizedGameState['lastAction']>
): string {
  const street = getPhaseLabel(action.street, getLocale());
  switch (action.type) {
    case 'fold':
      return t('log.actionFold', { street, name: playerName });
    case 'check':
      return t('log.actionCheck', { street, name: playerName });
    case 'call':
      return t('log.actionCall', { street, name: playerName, amount: action.amount });
    case 'bet':
      return t('log.actionBet', { street, name: playerName, amount: action.amount });
    case 'raise':
      return t('log.actionRaise', { street, name: playerName, amount: action.amount });
    case 'all_in':
      return t('log.actionAllIn', { street, name: playerName, amount: action.amount });
  }
}

function reconcileLedger(
  prevLedger: readonly LedgerEntry[],
  state: Pick<SanitizedGameState, 'phase' | 'players' | 'config'>
): LedgerEntry[] {
  const byId = new Map<string, LedgerEntry>();
  for (const entry of prevLedger) {
    byId.set(entry.playerId, { ...entry });
  }

  const isSettledOrWaiting = state.phase === 'waiting' || state.phase === 'showdown';
  const rebuyUnit = state.config.rebuyAmount;

  for (const player of state.players) {
    const totalRebuys = player.rebuyCount * rebuyUnit;
    const existing = byId.get(player.id);
    if (!existing) {
      const initialStack = state.phase === 'waiting' ? player.stack : state.config.startingStack;
      const currentStack = isSettledOrWaiting ? player.stack : initialStack;
      byId.set(player.id, {
        playerId: player.id,
        name: player.name,
        initialStack,
        totalRebuys,
        currentStack,
        netPoints: currentStack - initialStack - totalRebuys,
      });
    } else {
      existing.name = player.name;
      if (isSettledOrWaiting) {
        existing.totalRebuys = totalRebuys;
        existing.currentStack = player.stack;
        existing.netPoints = player.stack - existing.initialStack - totalRebuys;
      }
    }
  }

  return Array.from(byId.values());
}

function sanitizePlayerName(rawName: unknown, peerId: string): string {
  if (typeof rawName !== 'string') {
    return t('common.playerWithId', { id: peerId.slice(0, 4) });
  }
  const cleaned = rawName.replace(/[\r\n\t]/g, ' ').trim().slice(0, 16);
  return cleaned || t('common.playerWithId', { id: peerId.slice(0, 4) });
}

// CHANGED: Older hosts still send localized text, so resolve their stable codes on the receiving client.
const ROOM_NOTICE_KEYS = new Map<string, TranslationKey>([
  ['DUPLICATE_PLAYER', 'notice.duplicatePlayerRetry'],
  ['INVALID_SEAT', 'notice.invalidSeat'],
  ['SEAT_OCCUPIED', 'notice.seatOccupied'],
  ['ROOM_FULL', 'notice.roomFull'],
  ['JOIN_FAILED', 'notice.joinFailed'],
  ['INVALID_JOIN', 'notice.invalidJoin'],
  ['PLAYER_MISMATCH', 'notice.identityFailed'],
  ['QUEUED_FOR_NEXT_HAND', 'notice.queuedNextHand'],
  ['UNAUTHORIZED', 'notice.unauthorized'],
  ['STALE_HAND', 'notice.staleHand'],
  ['ILLEGAL_ACTION', 'notice.illegalAction'],
  ['TOURNAMENT_NO_REBUY', 'notice.tournamentNoRebuy'],
  ['REBUY_REJECTED', 'notice.cannotRebuy'],
  ['START_HAND_FAILED', 'notice.cannotStartHand'],
  ['SHOW_CARDS_REJECTED', 'notice.cannotShowCards'],
  ['RABBIT_HUNT_REJECTED', 'notice.cannotRabbitHunt'],
  ['STALE_RIT_VOTE', 'notice.staleRitVote'],
  ['RIT_VOTE_REJECTED', 'notice.cannotRitVote'],
]);

function resolveEffectiveNickname(raw: string): string { // CHANGED
  const trimmed = raw.trim();
  if (!trimmed || (trimmed === DEFAULT_SETTINGS.nickname && getLocale() === 'en')) {
    return t('common.player'); // CHANGED
  }
  return trimmed;
}

export const useTableStore = create<TableStoreState>((set, get) => {
  const pushNotice = (level: RoomNoticeLevel, message: string, squidSettlementHandNumber?: number): string => { // CHANGED
    const notice = createNotice(level, message, squidSettlementHandNumber);
    set((s) => ({
      notices: [...s.notices.slice(-3), notice], // CHANGED
    }));
    return notice.id;
  };

  const notifyBlindLevelUpIfNeeded = (
    prevState: { blindLevel: number } | null,
    nextState: { blindLevel: number; config: { smallBlind: number; bigBlind: number } }
  ) => {
    if (prevState && nextState.blindLevel > prevState.blindLevel) {
      pushNotice(
        'info',
        t('notice.blindUp', {
          level: nextState.blindLevel,
          sb: nextState.config.smallBlind,
          bb: nextState.config.bigBlind,
        })
      );
    }
  };

  const notifySquidSettlementIfNeeded = (
    prevState: Pick<SanitizedGameState, 'handNumber' | 'lastSquidSettlement'> | null,
    nextState: Pick<SanitizedGameState, 'handNumber' | 'lastSquidSettlement'>
  ) => {
    const settlement = nextState.lastSquidSettlement;
    if (!settlement) return;
    const alreadyNotified =
      prevState?.lastSquidSettlement !== null &&
      prevState?.lastSquidSettlement !== undefined &&
      prevState.handNumber === nextState.handNumber &&
      prevState.lastSquidSettlement.round === settlement.round;
    if (alreadyNotified) return;
    pushNotice(
      'info',
      t('notice.squidSettle', {
        round: settlement.round,
        name: settlement.loserName,
        amount: settlement.totalPaid,
      }), // CHANGED
      nextState.handNumber // CHANGED
    );
  };

  const sendRoomNotice = (peerId: string, level: RoomNoticeLevel, code: string, message: string) => {
    const transport = runtime.transport;
    if (!transport) return;
    void transport.sendToPeer(peerId, {
      type: 'ROOM_NOTICE',
      level,
      code,
      message,
      timestamp: Date.now(),
    }).catch(() => {}); // CHANGED
  };

  const appendHandLogEntries = (entries: HandLogEntry[]) => {
    if (entries.length === 0) return;
    set((s) => ({
      handLog: [...s.handLog, ...entries].slice(-MAX_HAND_LOG_ENTRIES),
    }));
  };

  const applyEmoteBubble = (playerId: string, emoteId: EmoteId, now: number) => {
    const existingTimer = runtime.emoteTimerIds.get(playerId);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
      runtime.emoteTimerIds.delete(playerId);
    }

    const expiresAt = now + EMOTE_DURATION_MS;
    set((s) => ({
      activeEmotes: {
        ...s.activeEmotes,
        [playerId]: { emoteId, expiresAt },
      },
    }));

    const timerId = setTimeout(() => {
      runtime.emoteTimerIds.delete(playerId);
      set((s) => {
        const current = s.activeEmotes[playerId];
        if (!current || current.expiresAt !== expiresAt) {
          return s;
        }
        const nextEmotes = { ...s.activeEmotes };
        delete nextEmotes[playerId];
        return { activeEmotes: nextEmotes };
      });
    }, EMOTE_DURATION_MS);
    runtime.emoteTimerIds.set(playerId, timerId);
  };

  const recordTransitionLogsAndLedger = (
    prevState: SanitizedGameState | null,
    nextState: SanitizedGameState
  ) => {
    const now = Date.now();
    const newEntries: HandLogEntry[] = [];
    const nameOf = (id: string) =>
      nextState.players.find((p) => p.id === id)?.name ??
      prevState?.players.find((p) => p.id === id)?.name ??
      id;

    if (nextState.handNumber > (prevState?.handNumber ?? 0)) {
      newEntries.push(
        createLogEntry(
          nextState.handNumber,
          'hand',
          t('log.handStart', {
            hand: nextState.handNumber,
            sb: nextState.config.smallBlind,
            bb: nextState.config.bigBlind,
          }),
          now
        )
      );
      if (prevState && nextState.blindLevel > prevState.blindLevel) {
        newEntries.push(
          createLogEntry(
            nextState.handNumber,
            'system',
            t('log.blindUp', {
              level: nextState.blindLevel,
              sb: nextState.config.smallBlind,
              bb: nextState.config.bigBlind,
            }),
            now
          )
        );
      }
    }

    if (nextState.lastAction) {
      const actionKey = `${nextState.handNumber}:${nextState.lastAction.street}:${nextState.lastAction.playerId}:${nextState.lastAction.type}:${nextState.lastAction.amount}`;
      const sameAsPrev =
        prevState !== null &&
        prevState.handNumber === nextState.handNumber &&
        prevState.lastAction !== null &&
        prevState.lastAction.street === nextState.lastAction.street &&
        prevState.lastAction.playerId === nextState.lastAction.playerId &&
        prevState.lastAction.type === nextState.lastAction.type &&
        prevState.lastAction.amount === nextState.lastAction.amount;

      if (!sameAsPrev && runtime.lastLoggedActionKey !== actionKey) {
        runtime.lastLoggedActionKey = actionKey;
        newEntries.push(
          createLogEntry(
            nextState.handNumber,
            'action',
            formatActionLogText(nameOf(nextState.lastAction.playerId), nextState.lastAction),
            now
          )
        );
      }
    }

    if (nextState.phase === 'waiting' || nextState.phase === 'showdown') {
      for (const p of nextState.players) {
        const prevPlayer = prevState?.players.find((pl) => pl.id === p.id);
        if (prevPlayer && p.rebuyCount > prevPlayer.rebuyCount) {
          newEntries.push(
            createLogEntry(
              nextState.handNumber,
              'system',
              t('log.rebuy', { name: p.name, amount: nextState.config.rebuyAmount }),
              now
            )
          );
        }
      }
    }

    if (
      nextState.phase === 'showdown' &&
      nextState.showdownResult &&
      prevState?.phase !== 'showdown'
    ) {
      const winnerEntries = Object.entries(nextState.showdownResult.totalPayouts)
        .filter(([, amt]) => amt > 0)
        .map(([id, amt]) => `${nameOf(id)} +${amt}`);

      if (nextState.secondShowdownResult) {
        const b2Winners = Object.entries(nextState.secondShowdownResult.totalPayouts)
          .filter(([, amt]) => amt > 0)
          .map(([id, amt]) => `${nameOf(id)} +${amt}`);
        newEntries.push(
          createLogEntry(
            nextState.handNumber,
            'showdown',
            t('log.ritSettle', { b1: winnerEntries.join(', '), b2: b2Winners.join(', ') }),
            now
          )
        );
      } else if (nextState.showdownResult.endedByFold) {
        newEntries.push(
          createLogEntry(
            nextState.handNumber,
            'showdown',
            t('log.foldWin', { winners: winnerEntries.join(', ') }),
            now
          )
        );
      } else {
        newEntries.push(
          createLogEntry(
            nextState.handNumber,
            'showdown',
            t('log.showdownSettle', { winners: winnerEntries.join(', ') }),
            now
          )
        );
      }
    }

    if (nextState.revealedPlayerIds.length > (prevState?.revealedPlayerIds.length ?? 0)) {
      const prevSet = new Set(prevState?.revealedPlayerIds ?? []);
      for (const id of nextState.revealedPlayerIds) {
        if (!prevSet.has(id)) {
          newEntries.push(
            createLogEntry(nextState.handNumber, 'showdown', t('log.showCards', { name: nameOf(id) }), now)
          );
        }
      }
    }

    if (nextState.rabbitCards.length > 0 && (prevState?.rabbitCards.length ?? 0) === 0) {
      newEntries.push(
        createLogEntry(nextState.handNumber, 'system', t('log.rabbitHunt'), now)
      );
    }

    if (nextState.lastSquidSettlement) {
      const s = nextState.lastSquidSettlement;
      const alreadyLogged =
        prevState?.lastSquidSettlement !== null &&
        prevState?.lastSquidSettlement !== undefined &&
        prevState.handNumber === nextState.handNumber &&
        prevState.lastSquidSettlement.round === s.round;
      if (!alreadyLogged) {
        newEntries.push(
          createLogEntry(
            nextState.handNumber,
            'squid',
            t('log.squidSettle', { round: s.round, name: s.loserName, amount: s.totalPaid }),
            now
          )
        );
      }
    }

    if (
      nextState.runItTwicePrompt?.resolvedRuns !== undefined &&
      prevState?.runItTwicePrompt?.resolvedRuns === undefined
    ) {
      const ritMsg =
        nextState.runItTwicePrompt.resolvedRuns === 2
          ? t('rit.resolvedTwice')
          : t('rit.resolvedOnce');
      pushNotice('info', ritMsg);
      newEntries.push(createLogEntry(nextState.handNumber, 'system', ritMsg, now));
    }

    let nextCareerToPersist: CareerStats | null = null;
    set((s) => {
      const nextLedger = reconcileLedger(s.ledger, nextState);
      const nextCheckedPlayerIds = reconcileCheckedPlayerIds(
        s.checkedPlayerIds,
        prevState,
        nextState
      );

      let nextSessionStats = s.sessionStats;
      let nextCareerStats = s.careerStats;

      if (
        nextState.phase === 'showdown' &&
        nextState.showdownResult &&
        prevState !== null &&
        prevState.phase !== 'showdown'
      ) {
        const statsHandKey = `${s.mode}:${s.roomCode ?? 'solo'}:${s.localPlayerId}:${nextState.handNumber}`;
        if (runtime.lastRecordedStatsHandKey !== statsHandKey) {
          runtime.lastRecordedStatsHandKey = statsHandKey;
          const prevHeroLedger = s.ledger.find((e) => e.playerId === s.localPlayerId);
          const nextHeroLedger = nextLedger.find((e) => e.playerId === s.localPlayerId);
          const netDelta =
            (nextHeroLedger?.netPoints ?? 0) - (prevHeroLedger?.netPoints ?? 0);
          const b1Payout = nextState.showdownResult.totalPayouts[s.localPlayerId] ?? 0;
          const b2Payout = nextState.secondShowdownResult?.totalPayouts[s.localPlayerId] ?? 0;
          const potWon = b1Payout + b2Payout;

          const b1Rank = !nextState.showdownResult.endedByFold
            ? nextState.showdownResult.handResults.find((hr) => hr.playerId === s.localPlayerId)
                ?.handName ?? null
            : null;
          const b2Rank =
            nextState.secondShowdownResult && !nextState.secondShowdownResult.endedByFold
              ? nextState.secondShowdownResult.handResults.find(
                  (hr) => hr.playerId === s.localPlayerId
                )?.handName ?? null
              : null;
          const bestRankCategory = pickBetterHandRank(b1Rank, b2Rank);

          const handInput = {
            netDelta,
            won: potWon > 0,
            potWon,
            bestRankCategory,
            timestamp: now,
          };
          nextSessionStats = recordCompletedHand(s.sessionStats, handInput);
          nextCareerStats = recordCompletedHand(s.careerStats, handInput);
          nextCareerToPersist = nextCareerStats;
        }
      }

      return {
        ledger: nextLedger,
        checkedPlayerIds: nextCheckedPlayerIds,
        sessionStats: nextSessionStats,
        careerStats: nextCareerStats,
        handLog:
          newEntries.length > 0
            ? [...s.handLog, ...newEntries].slice(-MAX_HAND_LOG_ENTRIES)
            : s.handLog,
      };
    });

    if (nextCareerToPersist) {
      void saveCareerStats(nextCareerToPersist);
    }
  };

  const maybeExecutePreAction = (
    prevState: SanitizedGameState | null,
    nextState: SanitizedGameState
  ) => {
    const { localPlayerId, preAction, preActionCallSnapshot } = get();
    if (nextState.phase === 'waiting' || nextState.phase === 'showdown') {
      if (preAction !== null) {
        set({ preAction: null, preActionCallSnapshot: null });
      }
      return;
    }

    if (prevState && nextState.handNumber !== prevState.handNumber) {
      if (preAction !== null) {
        set({ preAction: null, preActionCallSnapshot: null });
      }
      return;
    }

    if (preAction === null || nextState.activePlayerId !== localPlayerId) {
      return;
    }

    const legal = getLegalActions(nextState as unknown as GameState, localPlayerId);
    set({ preAction: null, preActionCallSnapshot: null });

    if (preAction === 'check_fold') {
      if (legal.canCheck) {
        get().performAction({ type: 'check' });
      } else if (legal.canFold) {
        get().performAction({ type: 'fold' });
      }
      return;
    }

    if (preAction === 'call_any') {
      if (legal.canCheck) {
        get().performAction({ type: 'check' });
      } else if (legal.canCall && legal.callAmount <= (preActionCallSnapshot ?? 0)) {
        get().performAction({ type: 'call' });
      }
    }
  };

  const scheduleTurnTimerForHost = (nextState: SanitizedGameState) => {
    clearTurnTimer();
    const { mode } = get();
    if (mode !== 'host') {
      if (get().turnDeadlineAt !== null) {
        set({ turnDeadlineAt: null });
      }
      return;
    }

    if (
      nextState.phase === 'waiting' ||
      nextState.phase === 'showdown' ||
      !nextState.activePlayerId
    ) {
      if (get().turnDeadlineAt !== null) {
        set({ turnDeadlineAt: null });
      }
      return;
    }

    const activePlayer = nextState.players.find((p) => p.id === nextState.activePlayerId);
    if (!activePlayer || activePlayer.isBot) {
      if (get().turnDeadlineAt !== null) {
        set({ turnDeadlineAt: null });
      }
      return;
    }

    const expectedHandNumber = nextState.handNumber;
    const expectedPhase = nextState.phase;
    const expectedPlayerId = activePlayer.id;
    const deadline = Date.now() + P2P_TURN_TIMEOUT_MS;
    set({ turnDeadlineAt: deadline });

    const timerId = setTimeout(() => { // CHANGED
      if (runtime.turnTimerId !== timerId) return; // CHANGED
      runtime.turnTimerId = null;
      const latest = runtime.authoritativeState;
      if (get().mode !== 'host' || !latest) return;
      if (
        latest.phase !== expectedPhase ||
        latest.handNumber !== expectedHandNumber ||
        latest.activePlayerId !== expectedPlayerId
      ) {
        return;
      }

      const timedOutPlayer = latest.players.find((p) => p.id === expectedPlayerId);
      if (!timedOutPlayer || timedOutPlayer.isBot) return;

      try {
        const legal = getLegalActions(latest, expectedPlayerId);
        const autoAction: PlayerActionInput = legal.canCheck
          ? { type: 'check' }
          : { type: 'fold' };
        appendHandLogEntries([
          createLogEntry(
            latest.handNumber,
            'system',
            t('log.timeoutAuto', {
              name: timedOutPlayer.name,
              action: autoAction.type === 'check' ? t('action.check') : t('action.fold'),
            })
          ),
        ]);
        let next = applyAction(latest, expectedPlayerId, autoAction);
        next = seatPendingPeersIfPossible(next);
        syncAuthoritativeState(next);
        scheduleBotTurnIfNeeded();
      } catch (err) {
        pushNotice('error', err instanceof Error ? err.message : t('notice.timeoutError'));
      }
    }, P2P_TURN_TIMEOUT_MS);
    runtime.turnTimerId = timerId; // CHANGED
  };

  const scheduleRitTimerForHost = (nextState: SanitizedGameState) => {
    const { mode } = get();
    const prompt = nextState.runItTwicePrompt;
    if (mode !== 'host' || !prompt || prompt.resolvedRuns !== undefined) {
      clearRitTimer();
      if (get().runItTwiceDeadlineAt !== null) {
        set({ runItTwiceDeadlineAt: null });
      }
      return;
    }

    const hasUnvotedHuman = prompt.eligiblePlayerIds.some((id) => {
      const p = nextState.players.find((pl) => pl.id === id);
      return Boolean(p && !p.isBot && prompt.votes[id] === undefined);
    });
    if (!hasUnvotedHuman) {
      clearRitTimer();
      if (get().runItTwiceDeadlineAt !== null) {
        set({ runItTwiceDeadlineAt: null });
      }
      return;
    }

    if (runtime.ritTimerId !== null && runtime.ritHandNumber === nextState.handNumber) {
      return;
    }

    clearRitTimer();
    const expectedHandNumber = nextState.handNumber;
    runtime.ritHandNumber = expectedHandNumber;
    runtime.ritTimeoutAt = performance.now() + RUN_IT_TWICE_TIMEOUT_MS; // CHANGED
    set({ runItTwiceDeadlineAt: Date.now() + RUN_IT_TWICE_TIMEOUT_MS });

    const timerId = setTimeout(() => { // CHANGED
      if (runtime.ritTimerId !== timerId) return; // CHANGED
      runtime.ritTimerId = null;
      runtime.ritHandNumber = null;
      runtime.ritTimeoutAt = null; // CHANGED
      const latest = runtime.authoritativeState;
      if (get().mode !== 'host' || !latest) return;
      if (
        latest.handNumber !== expectedHandNumber ||
        !latest.runItTwicePrompt ||
        latest.runItTwicePrompt.resolvedRuns !== undefined
      ) {
        return;
      }

      let next = latest;
      for (const id of latest.runItTwicePrompt.eligiblePlayerIds) {
        const p = latest.players.find((pl) => pl.id === id);
        if (p && !p.isBot && next.runItTwicePrompt && next.runItTwicePrompt.votes[id] === undefined) {
          next = engineSubmitRunItTwiceVote(next, id, 1);
        }
      }
      if (next !== latest) {
        if (next.phase === 'showdown') {
          next = seatPendingPeersIfPossible(next);
        }
        syncAuthoritativeState(next);
        scheduleBotTurnIfNeeded();
      }
    }, RUN_IT_TWICE_TIMEOUT_MS);
    runtime.ritTimerId = timerId; // CHANGED
  };

  const toTransitionSnapshot = (s: {
    handNumber: number;
    phase: GameState['phase'];
    communityCards: readonly unknown[];
    secondBoard: readonly unknown[] | null; // CHANGED
    players: readonly { status: string; stack: number }[];
  }): TransitionSnapshot => ({
    handNumber: s.handNumber,
    phase: s.phase,
    communityCardsCount: s.communityCards.length,
    secondCommunityCardsCount: s.secondBoard?.length ?? 0, // CHANGED
    activePlayersCount: s.players.filter((p) => p.status === 'active').length,
    eligiblePlayersCount: s.players.filter(
      (p) => p.status === 'active' || p.status === 'all_in'
    ).length,
  });

  // CHANGED: Only the send that owns the current cache entry can evict it.
  const sendStateSnapshot = (
    transport: P2PTransport,
    peerId: string,
    message: Extract<ProtocolMessage, { type: 'STATE_SNAPSHOT' }>,
    serialized: string
  ) => {
    const deadline = get().turnDeadlineAt; // CHANGED: Send remaining time even on mid-turn resync.
    if (deadline !== null) message.turnRemainingMs = Math.max(0, deadline - message.sentAt);
    const entry = { serialized, sequence: message.sequence }; // CHANGED
    runtime.lastSentSnapshotPayloadByPeer.set(peerId, entry);
    void transport.sendToPeer(peerId, message).catch(() => {
      if (runtime.lastSentSnapshotPayloadByPeer.get(peerId) === entry) {
        runtime.lastSentSnapshotPayloadByPeer.delete(peerId);
      }
    });
  };

  const persistCurrentSoloSession = async (): Promise<void> => {
    const authState = runtime.authoritativeState;
    const { mode, localPlayerId, handLog, ledger, sessionStats, checkedPlayerIds, dealSeq } = get();
    if (mode !== 'solo' || !authState) return;
    const payload: PersistedSoloSession = {
      version: 1,
      localPlayerId,
      authoritativeState: authState,
      handLog,
      ledger,
      sessionStats,
      checkedPlayerIds,
      dealSeq,
    };
    await writeStored(ACTIVE_TABLE_STORAGE_KEY, payload);
  };

  const syncAuthoritativeState = (nextState: GameState) => {
    runtime.authoritativeState = nextState;
    const { localPlayerId, mode, gameState: prevState } = get();
    const sanitizedForLocal = sanitizeStateForPlayer(nextState, localPlayerId);

    if (mode === 'solo') { // CHANGED
      const reducedMotion = prefersReducedMotion();
      if (reducedMotion || prevState?.handNumber !== sanitizedForLocal.handNumber) {
        runtime.animationLockUntil = 0;
      }
      const animMs = getTransitionAnimationDurationMs(
        prevState ? toTransitionSnapshot(prevState) : null,
        toTransitionSnapshot(sanitizedForLocal),
        reducedMotion
      );
      if (animMs > 0) {
        runtime.animationLockUntil = Math.max(runtime.animationLockUntil, Date.now()) + animMs;
      }
    }

    set({ gameState: sanitizedForLocal });
    recordTransitionLogsAndLedger(prevState, sanitizedForLocal);
    notifySquidSettlementIfNeeded(prevState, sanitizedForLocal);
    // CHANGED: An unrelated disconnect must not restart the current human turn.
    if (runtime.turnTimerId === null || prevState?.handNumber !== nextState.handNumber ||
      prevState.phase !== nextState.phase || prevState.activePlayerId !== nextState.activePlayerId) {
      scheduleTurnTimerForHost(sanitizedForLocal);
    }
    scheduleRitTimerForHost(sanitizedForLocal);

    if (mode === 'host' && runtime.transport) {
      const sentAt = Date.now();
      const ritDeadlineAt = get().runItTwiceDeadlineAt ?? undefined;
      const pendingSends: Array<{ peerId: string; peerPlayerId: string; snapshot: SanitizedGameState; serialized: string }> = [];

      for (const [peerId, peerPlayerId] of runtime.peerToPlayerId.entries()) {
        const snapshot = sanitizeStateForPlayer(nextState, peerPlayerId);
        const serialized = JSON.stringify({ state: snapshot, ritDeadlineAt });
        if (runtime.lastSentSnapshotPayloadByPeer.get(peerId)?.serialized === serialized) { // CHANGED
          continue;
        }
        pendingSends.push({ peerId, peerPlayerId, snapshot, serialized });
      }

      if (pendingSends.length > 0) {
        const sequence = ++runtime.snapshotSequence;
        for (const item of pendingSends) {
          sendStateSnapshot(runtime.transport, item.peerId, { // CHANGED
            type: 'STATE_SNAPSHOT',
            viewerPlayerId: item.peerPlayerId,
            state: item.snapshot,
            sentAt,
            sequence,
            ritDeadlineAt,
          }, item.serialized);
        }
      }
    }

    if (mode === 'solo') {
      void persistCurrentSoloSession();
    }

    maybeExecutePreAction(prevState, sanitizedForLocal);
  };

  const reclaimDisconnectedSeats = (state: GameState): GameState => {
    if (state.phase !== 'waiting' && state.phase !== 'showdown') {
      return state;
    }
    const localId = get().localPlayerId;
    const toRemove = new Set<string>();
    for (const p of state.players) {
      if (p.id === localId) continue;
      if (p.status === 'sitting_out' || runtime.disconnectedMidHandIds.has(p.id)) {
        toRemove.add(p.id);
      }
    }
    if (toRemove.size === 0) {
      return state;
    }
    for (const id of toRemove) {
      runtime.disconnectedMidHandIds.delete(id);
    }
    return {
      ...state,
      players: state.players.filter((p) => !toRemove.has(p.id)),
    };
  };

  const seatPendingPeersIfPossible = (state: GameState): GameState => {
    if (state.phase !== 'waiting' && state.phase !== 'showdown') {
      return state;
    }
    let updated = reclaimDisconnectedSeats(state);
    if (runtime.pendingJoins.size === 0) {
      return updated;
    }

    for (const [peerId, pending] of Array.from(runtime.pendingJoins.entries())) {
      runtime.pendingJoins.delete(peerId);

      const existingPlayer = updated.players.find((p) => p.id === pending.playerId);
      const boundPeer = runtime.playerIdToPeer.get(pending.playerId);
      const existingPeerPlayer = runtime.peerToPlayerId.get(peerId);
      if (
        existingPlayer ||
        (boundPeer !== undefined && boundPeer !== peerId) ||
        (existingPeerPlayer !== undefined && existingPeerPlayer !== pending.playerId)
      ) {
        sendRoomNotice(peerId, 'error', 'DUPLICATE_PLAYER', t('notice.duplicatePlayer'));
        continue;
      }

      if (
        pending.preferredSeat !== undefined &&
        (!Number.isSafeInteger(pending.preferredSeat) ||
          pending.preferredSeat < 0 ||
          pending.preferredSeat >= updated.config.maxPlayers)
      ) {
        sendRoomNotice(peerId, 'error', 'INVALID_SEAT', t('notice.invalidSeat'));
        continue;
      }

      try {
        if (updated.players.length < updated.config.maxPlayers) {
          updated = addPlayer(updated, {
            id: pending.playerId,
            name: pending.playerName,
            seatIndex: pending.preferredSeat,
            isBot: false,
          });
          runtime.peerToPlayerId.set(peerId, pending.playerId);
          runtime.playerIdToPeer.set(pending.playerId, peerId);
        } else {
          // Replace an AI bot seat if table is filled with bots
          const botToReplace =
            pending.preferredSeat !== undefined
              ? updated.players.find((p) => p.isBot && p.seatIndex === pending.preferredSeat)
              : updated.players.find((p) => p.isBot);
          if (botToReplace) {
            const replacedSeat = botToReplace.seatIndex;
            const withoutBot: GameState = {
              ...updated,
              players: updated.players.filter((p) => p.id !== botToReplace.id),
            };
            updated = addPlayer(withoutBot, {
              id: pending.playerId,
              name: pending.playerName,
              seatIndex: replacedSeat,
              isBot: false,
            });
            runtime.peerToPlayerId.set(peerId, pending.playerId);
            runtime.playerIdToPeer.set(pending.playerId, peerId);
          } else if (
            pending.preferredSeat !== undefined &&
            updated.players.some((p) => p.seatIndex === pending.preferredSeat && !p.isBot)
          ) {
            sendRoomNotice(peerId, 'error', 'SEAT_OCCUPIED', t('notice.seatOccupied'));
          } else {
            sendRoomNotice(peerId, 'warning', 'ROOM_FULL', t('notice.roomFull'));
          }
        }
      } catch (err) {
        sendRoomNotice(
          peerId,
          'error',
          'JOIN_FAILED',
          err instanceof Error ? err.message : t('notice.joinFailed')
        );
      }
    }
    return updated;
  };

  const scheduleBotTurnIfNeeded = () => {
    clearBotTimer();
    const { mode } = get();
    if (mode !== 'solo' && mode !== 'host') return;

    const authState = runtime.authoritativeState;
    if (!authState || authState.phase === 'waiting' || authState.phase === 'showdown') {
      return;
    }

    const ritPrompt = authState.runItTwicePrompt;
    if (ritPrompt && ritPrompt.resolvedRuns === undefined) {
      const unvotedBotId = ritPrompt.eligiblePlayerIds.find((id) => {
        if (ritPrompt.votes[id] !== undefined) return false;
        const p = authState.players.find((pl) => pl.id === id);
        return Boolean(p && p.isBot);
      });
      if (!unvotedBotId) return;

      const delayMs =
        runtime.botDelayOverrideMs !== null ? runtime.botDelayOverrideMs : 350;
      runtime.botTimerId = setTimeout(() => {
        runtime.botTimerId = null;
        const latest = runtime.authoritativeState;
        const currentMode = get().mode;
        if (!latest || (currentMode !== 'solo' && currentMode !== 'host')) return;
        if (!latest.runItTwicePrompt || latest.runItTwicePrompt.resolvedRuns !== undefined) return;
        if (latest.runItTwicePrompt.votes[unvotedBotId] !== undefined) return;

        try {
          const vote = chooseBotRunItTwiceVote();
          let next = engineSubmitRunItTwiceVote(latest, unvotedBotId, vote);
          if (next.phase === 'showdown') {
            next = seatPendingPeersIfPossible(next);
          }
          syncAuthoritativeState(next);
          scheduleBotTurnIfNeeded();
        } catch (err) {
          pushNotice('error', err instanceof Error ? err.message : t('notice.botRitError'));
        }
      }, delayMs);
      return;
    }

    const activePlayer = authState.players.find((p) => p.id === authState.activePlayerId);
    if (!activePlayer || !activePlayer.isBot) {
      return;
    }

    let plannedAction: PlayerActionInput;
    try {
      plannedAction = chooseBotAction(authState, activePlayer.id);
    } catch (err) {
      pushNotice('error', err instanceof Error ? err.message : t('notice.botActionError'));
      return;
    }

    const baseDelayMs =
      runtime.botDelayOverrideMs !== null
        ? runtime.botDelayOverrideMs
        : getTieredBotActionDelayMs(plannedAction.type);
    const animRemainingMs =
      mode === 'solo' && runtime.botDelayOverrideMs === null
        ? Math.max(0, runtime.animationLockUntil - Date.now())
        : 0;
    const delayMs = baseDelayMs + animRemainingMs;
    const expectedHandNumber = authState.handNumber;
    const expectedPhase = authState.phase;
    const expectedAuthState = authState;
    const expectedGeneration = runtime.sessionGeneration;

    runtime.botTimerId = setTimeout(() => {
      runtime.botTimerId = null;
      if (runtime.sessionGeneration !== expectedGeneration) return;
      const latest = runtime.authoritativeState;
      const currentMode = get().mode;
      if (!latest || latest !== expectedAuthState) return;
      if (currentMode !== 'solo' && currentMode !== 'host') return;
      if (latest.phase === 'waiting' || latest.phase === 'showdown') return;
      if (
        latest.handNumber !== expectedHandNumber ||
        latest.phase !== expectedPhase ||
        latest.activePlayerId !== activePlayer.id
      ) {
        return;
      }

      try {
        let next = applyAction(latest, activePlayer.id, plannedAction);
        next = seatPendingPeersIfPossible(next);
        syncAuthoritativeState(next);
        scheduleBotTurnIfNeeded();
      } catch (err) {
        pushNotice('error', err instanceof Error ? err.message : t('notice.botActionError'));
      }
    }, delayMs);
  };

  const handleHostIncomingMessage = (msg: ProtocolMessage, peerId: string) => {
    const authState = runtime.authoritativeState;
    if (!authState) return;

    if (msg.type === 'JOIN_REQUEST') {
      if (
        typeof msg.playerId !== 'string' ||
        !msg.playerId.trim() ||
        typeof msg.playerName !== 'string'
      ) {
        sendRoomNotice(peerId, 'error', 'INVALID_JOIN', t('notice.invalidJoin'));
        return;
      }

      const assignedPlayerId = msg.playerId.trim();
      const cleanName = sanitizePlayerName(msg.playerName, peerId);
      const mappedPlayerId = runtime.peerToPlayerId.get(peerId);

      // Re-sync if already seated with the same bound playerId
      if (mappedPlayerId) {
        if (assignedPlayerId !== mappedPlayerId) {
          sendRoomNotice(peerId, 'error', 'PLAYER_MISMATCH', t('notice.playerMismatch'));
          return;
        }
        const transport = runtime.transport; // CHANGED
        if (!transport) return; // CHANGED
        const snapshot = sanitizeStateForPlayer(authState, mappedPlayerId);
        const ritDeadlineAt = get().runItTwiceDeadlineAt ?? undefined;
        sendStateSnapshot(transport, peerId, { // CHANGED
          type: 'STATE_SNAPSHOT',
          viewerPlayerId: mappedPlayerId,
          state: snapshot,
          sentAt: Date.now(),
          sequence: ++runtime.snapshotSequence, // CHANGED
          ritDeadlineAt, // CHANGED
        }, JSON.stringify({ state: snapshot, ritDeadlineAt }));
        return;
      }

      const baseState =
        authState.phase === 'waiting' || authState.phase === 'showdown'
          ? reclaimDisconnectedSeats(authState)
          : authState;

      const boundPeer = runtime.playerIdToPeer.get(assignedPlayerId);
      const seatedConflict = baseState.players.some((p) => p.id === assignedPlayerId);
      const pendingByOther = Array.from(runtime.pendingJoins.values()).some(
        (p) => p.playerId === assignedPlayerId && p.peerId !== peerId
      );
      const existingPendingForPeer = runtime.pendingJoins.get(peerId);

      if (
        (boundPeer !== undefined && boundPeer !== peerId) ||
        seatedConflict ||
        pendingByOther ||
        (existingPendingForPeer && existingPendingForPeer.playerId !== assignedPlayerId)
      ) {
        sendRoomNotice(peerId, 'error', 'DUPLICATE_PLAYER', t('notice.duplicatePlayerRetry'));
        return;
      }

      if (
        msg.preferredSeat !== undefined &&
        (!Number.isSafeInteger(msg.preferredSeat) ||
          msg.preferredSeat < 0 ||
          msg.preferredSeat >= baseState.config.maxPlayers)
      ) {
        sendRoomNotice(peerId, 'error', 'INVALID_SEAT', t('notice.invalidSeat'));
        return;
      }

      runtime.pendingJoins.set(peerId, {
        peerId,
        playerId: assignedPlayerId,
        playerName: cleanName,
        preferredSeat: msg.preferredSeat,
      });

      if (baseState.phase !== 'waiting' && baseState.phase !== 'showdown') {
        sendRoomNotice(peerId, 'info', 'QUEUED_FOR_NEXT_HAND', t('notice.queuedNextHand'));
        return;
      }

      const next = seatPendingPeersIfPossible(baseState);
      if (runtime.peerToPlayerId.has(peerId)) {
        syncAuthoritativeState(next);
        pushNotice('info', t('notice.playerJoined', { name: cleanName }));
      } else if (next !== authState) {
        syncAuthoritativeState(next);
      }
      return;
    }

    const mappedPlayerId = runtime.peerToPlayerId.get(peerId);
    if (!mappedPlayerId) {
      sendRoomNotice(peerId, 'error', 'UNAUTHORIZED', t('notice.unauthorized'));
      return;
    }

    // CHANGED: Bind guest commands to the snapshot the player acted on.
    if ('expectedSequence' in msg && msg.expectedSequence !== undefined &&
      msg.expectedSequence !== runtime.lastSentSnapshotPayloadByPeer.get(peerId)?.sequence) {
      sendRoomNotice(peerId, 'warning', 'STALE_HAND', t('notice.staleHand'));
      return;
    }

    if (msg.type === 'PLAYER_ACTION') {
      if (msg.playerId !== mappedPlayerId) {
        sendRoomNotice(peerId, 'error', 'PLAYER_MISMATCH', t('notice.identityFailed'));
        return;
      }
      if (msg.handNumber !== authState.handNumber) {
        sendRoomNotice(peerId, 'warning', 'STALE_HAND', t('notice.staleHand'));
        return;
      }
      try {
        let next = applyAction(authState, mappedPlayerId, msg.action);
        next = seatPendingPeersIfPossible(next);
        syncAuthoritativeState(next);
        scheduleBotTurnIfNeeded();
      } catch (err) {
        sendRoomNotice(
          peerId,
          'warning',
          'ILLEGAL_ACTION',
          err instanceof Error ? err.message : t('notice.illegalAction')
        );
      }
      return;
    }

    if (msg.type === 'REBUY_REQUEST') {
      if (msg.playerId !== mappedPlayerId) {
        sendRoomNotice(peerId, 'error', 'PLAYER_MISMATCH', t('notice.identityFailed'));
        return;
      }
      if (authState.config.mode === 'tournament') {
        sendRoomNotice(peerId, 'warning', 'TOURNAMENT_NO_REBUY', t('notice.tournamentNoRebuy')); // CHANGED
        return;
      }
      try {
        const next = rebuyPlayer(authState, mappedPlayerId);
        syncAuthoritativeState(next);
      } catch (err) {
        sendRoomNotice(
          peerId,
          'warning',
          'REBUY_REJECTED',
          err instanceof Error ? err.message : t('notice.cannotRebuy')
        );
      }
      return;
    }

    if (msg.type === 'START_HAND') {
      // CHANGED: Match ActionBar's guest permission for the opening deal.
      if (authState.phase !== 'waiting' || (msg.requestedBy !== undefined && msg.requestedBy !== mappedPlayerId)) {
        sendRoomNotice(peerId, 'warning', 'START_HAND_FAILED', t('notice.cannotStartHand'));
        return;
      }
      try {
        let next = seatPendingPeersIfPossible(authState);
        next = startHand(next);
        set((s) => ({ dealSeq: s.dealSeq + 1 }));
        syncAuthoritativeState(next);
        notifyBlindLevelUpIfNeeded(authState, next);
        scheduleBotTurnIfNeeded();
      } catch (err) {
        sendRoomNotice(
          peerId,
          'warning',
          'START_HAND_FAILED',
          err instanceof Error ? err.message : t('notice.cannotStartHand')
        );
      }
      return;
    }

    if (msg.type === 'SHOW_CARDS_REQUEST') {
      if (msg.playerId !== mappedPlayerId) {
        sendRoomNotice(peerId, 'error', 'PLAYER_MISMATCH', t('notice.identityFailed'));
        return;
      }
      try {
        const next = revealWinningCards(authState, mappedPlayerId);
        if (next !== authState) {
          syncAuthoritativeState(next);
        }
      } catch (err) {
        sendRoomNotice(
          peerId,
          'warning',
          'SHOW_CARDS_REJECTED',
          err instanceof Error ? err.message : t('notice.cannotShowCards')
        );
      }
      return;
    }

    if (msg.type === 'RABBIT_HUNT_REQUEST') {
      if (msg.playerId !== mappedPlayerId) {
        sendRoomNotice(peerId, 'error', 'PLAYER_MISMATCH', t('notice.identityFailed'));
        return;
      }
      try {
        const next = rabbitHunt(authState);
        if (next !== authState) {
          syncAuthoritativeState(next);
        }
      } catch (err) {
        sendRoomNotice(
          peerId,
          'warning',
          'RABBIT_HUNT_REJECTED',
          err instanceof Error ? err.message : t('notice.cannotRabbitHunt')
        );
      }
      return;
    }

    if (msg.type === 'RIT_TIMING_REQUEST') { // CHANGED
      const prompt = authState.runItTwicePrompt;
      const timeoutAt = runtime.ritTimeoutAt;
      if (
        timeoutAt !== null &&
        msg.handNumber === authState.handNumber &&
        msg.ritDeadlineAt === get().runItTwiceDeadlineAt &&
        prompt?.eligiblePlayerIds.includes(mappedPlayerId) &&
        prompt.resolvedRuns === undefined &&
        prompt.votes[mappedPlayerId] === undefined
      ) {
        void runtime.transport?.sendToPeer(peerId, {
          type: 'RIT_TIMING_REPLY',
          requestId: msg.requestId,
          remainingMs: Math.max(0, Math.floor(timeoutAt - performance.now())),
        }).catch(() => {}); // CHANGED
      }
      return;
    }

    if (msg.type === 'RUN_IT_TWICE_VOTE') {
      if (msg.playerId !== mappedPlayerId) {
        sendRoomNotice(peerId, 'error', 'PLAYER_MISMATCH', t('notice.identityFailed'));
        return;
      }
      if (msg.handNumber !== authState.handNumber) {
        sendRoomNotice(peerId, 'warning', 'STALE_RIT_VOTE', t('notice.staleRitVote'));
        return;
      }
      try {
        let next = engineSubmitRunItTwiceVote(authState, mappedPlayerId, msg.runs);
        if (next !== authState) {
          if (next.phase === 'showdown') {
            next = seatPendingPeersIfPossible(next);
          }
          syncAuthoritativeState(next);
          scheduleBotTurnIfNeeded();
        }
      } catch (err) {
        sendRoomNotice(
          peerId,
          'warning',
          'RIT_VOTE_REJECTED',
          err instanceof Error ? err.message : t('notice.cannotRitVote')
        );
      }
      return;
    }

    if (msg.type === 'TABLE_EMOTE') {
      if (msg.playerId !== mappedPlayerId) {
        sendRoomNotice(peerId, 'error', 'PLAYER_MISMATCH', t('notice.identityFailed'));
        return;
      }
      const now = Date.now();
      const lastSent = runtime.emoteCooldowns.get(mappedPlayerId) ?? -Infinity;
      if (now - lastSent < EMOTE_COOLDOWN_MS) {
        return;
      }
      runtime.emoteCooldowns.set(mappedPlayerId, now);
      applyEmoteBubble(mappedPlayerId, msg.emoteId, now);
      void runtime.transport?.broadcast({
        type: 'TABLE_EMOTE',
        playerId: mappedPlayerId,
        emoteId: msg.emoteId,
        timestamp: now,
      }).catch(() => {}); // CHANGED
    }
  };

  const handleHostPeerLeave = (peerId: string) => {
    runtime.pendingJoins.delete(peerId);
    runtime.lastSentSnapshotPayloadByPeer.delete(peerId);
    const playerId = runtime.peerToPlayerId.get(peerId);
    if (!playerId) return;

    runtime.peerToPlayerId.delete(peerId);
    runtime.playerIdToPeer.delete(playerId);

    const authState = runtime.authoritativeState;
    if (!authState) return;

    const leavingPlayer = authState.players.find((p) => p.id === playerId);
    if (!leavingPlayer) return;

    pushNotice('warning', t('notice.playerOffline', { name: leavingPlayer.name }));

    if (authState.phase !== 'waiting' && authState.phase !== 'showdown') {
      runtime.disconnectedMidHandIds.add(playerId);
      // Convert disconnected peer into AI-managed seat for the rest of the hand so game never deadlocks
      const offlineSuffix = t('common.offlineSuffix');
      let next: GameState = {
        ...authState,
        players: authState.players.map((p) =>
          p.id === playerId
            ? {
                ...p,
                isBot: true,
                botStyle: 'balanced',
                name: p.name.endsWith(offlineSuffix) ? p.name : `${p.name}${offlineSuffix}`,
              }
            : p
        ),
      };

      if (
        next.runItTwicePrompt &&
        next.runItTwicePrompt.resolvedRuns === undefined &&
        next.runItTwicePrompt.eligiblePlayerIds.includes(playerId) &&
        next.runItTwicePrompt.votes[playerId] === undefined
      ) {
        next = engineSubmitRunItTwiceVote(next, playerId, 1);
        if (next.phase === 'showdown') {
          next = seatPendingPeersIfPossible(next);
        }
      }

      if (next.activePlayerId === playerId) {
        const legal = getLegalActions(next, playerId);
        const fallbackAction: PlayerActionInput = legal.canCheck
          ? { type: 'check' }
          : { type: 'fold' };
        next = applyAction(next, playerId, fallbackAction);
        next = seatPendingPeersIfPossible(next);
      }

      syncAuthoritativeState(next);
      scheduleBotTurnIfNeeded();
    } else {
      runtime.disconnectedMidHandIds.delete(playerId);
      const next: GameState = {
        ...authState,
        players: authState.players.filter((p) => p.id !== playerId),
      };
      syncAuthoritativeState(next);
    }
  };

  return {
    mode: 'lobby',
    settings: DEFAULT_SETTINGS,
    settingsLoaded: false,
    localPlayerId: makeLocalPlayerId(),
    roomCode: null,
    p2pState: null,
    connectionPhase: null,
    connectionError: null,
    lastJoinRoomCode: null,
    lastConnectionAttempt: null,
    peerCount: 0,
    hostOffline: false,
    gameState: null,
    notices: [],
    handLog: [],
    ledger: [],
    checkedPlayerIds: [],
    sessionStats: createEmptyCareerStats(),
    careerStats: createEmptyCareerStats(),
    careerStatsLoaded: false,
    preAction: null,
    preActionCallSnapshot: null,
    turnDeadlineAt: null,
    runItTwiceDeadlineAt: null,
    dealSeq: 0,
    activeEmotes: {},

    initCareerStats: async () => {
      const loaded = await loadCareerStats();
      set({ careerStats: loaded, careerStatsLoaded: true });
    },

    resetCareerStats: async () => {
      const empty = await resetCareerStatsStorage();
      set({ careerStats: empty });
    },

    hydrateSession: async () => {
      if (get().mode !== 'lobby') {
        return get().mode === 'solo' && Boolean(runtime.authoritativeState);
      }
      const saved = await readStored<unknown>(ACTIVE_TABLE_STORAGE_KEY);
      if (get().mode !== 'lobby') {
        return false;
      }
      if (!isValidPersistedSoloSession(saved)) {
        return false;
      }
      const restoredAuth: GameState = saved.authoritativeState;
      let sanitized: SanitizedGameState;
      let restoredChecked: string[];
      let restoredLedger: LedgerEntry[];
      try {
        sanitized = sanitizeStateForPlayer(restoredAuth, saved.localPlayerId);
        restoredChecked = Array.isArray(saved.checkedPlayerIds)
          ? saved.checkedPlayerIds.filter((id): id is string => typeof id === 'string')
          : reconcileCheckedPlayerIds([], null, sanitized);
        restoredLedger = Array.isArray(saved.ledger)
          ? saved.ledger
          : reconcileLedger([], sanitized);
      } catch {
        return false;
      }
      if (get().mode !== 'lobby') {
        return false;
      }
      cleanupRuntime();
      runtime.authoritativeState = restoredAuth;
      set({
        mode: 'solo',
        localPlayerId: saved.localPlayerId,
        roomCode: null,
        p2pState: null,
        connectionPhase: null,
        connectionError: null,
        peerCount: 0,
        hostOffline: false,
        gameState: sanitized,
        handLog: Array.isArray(saved.handLog) ? saved.handLog.slice(-MAX_HAND_LOG_ENTRIES) : [],
        ledger: restoredLedger,
        checkedPlayerIds: restoredChecked,
        sessionStats: saved.sessionStats
          ? sanitizeCareerStats(saved.sessionStats)
          : createEmptyCareerStats(),
        dealSeq: typeof saved.dealSeq === 'number' && saved.dealSeq > 0 ? saved.dealSeq : 1,
        notices: [],
        preAction: null,
        preActionCallSnapshot: null,
        turnDeadlineAt: null,
        runItTwiceDeadlineAt: null,
        activeEmotes: {},
      });
      scheduleBotTurnIfNeeded();
      return true;
    },

    flushSoloSession: async () => {
      await persistCurrentSoloSession();
    },

    suspendSession: () => {
      clearBotTimer();
      clearTurnTimer();
      clearRitTimer();
      clearEmoteTimers();
      runtime.animationLockUntil = 0;
    },

    resumeSoloSession: () => {
      if (get().mode === 'solo' && runtime.authoritativeState) {
        scheduleBotTurnIfNeeded();
      }
    },

    initSettings: async () => {
      const loaded = await loadPersistedSettings();
      if (loaded) {
        const variant = normalizeVariant(loaded.variant);
        const mode = normalizeTableMode(loaded.mode);
        const merged: LobbySettings = {
          nickname:
            typeof loaded.nickname === 'string' && loaded.nickname.trim()
              ? loaded.nickname.trim().slice(0, 16)
              : DEFAULT_SETTINGS.nickname,
          variant,
          mode,
          maxPlayers: clampSeats(loaded.maxPlayers ?? DEFAULT_SETTINGS.maxPlayers, variant),
          presetId:
            typeof loaded.presetId === 'string' && TABLE_PRESETS.some((p) => p.id === loaded.presetId)
              ? loaded.presetId
              : DEFAULT_SETTINGS.presetId,
          stackDepthBB: normalizeStackDepthBB(loaded.stackDepthBB),
          squidGameEnabled:
            typeof loaded.squidGameEnabled === 'boolean'
              ? loaded.squidGameEnabled
              : DEFAULT_SETTINGS.squidGameEnabled,
          fillBotsInHost:
            typeof loaded.fillBotsInHost === 'boolean'
              ? loaded.fillBotsInHost
              : DEFAULT_SETTINGS.fillBotsInHost,
          runItTwiceEnabled:
            typeof loaded.runItTwiceEnabled === 'boolean'
              ? loaded.runItTwiceEnabled
              : DEFAULT_SETTINGS.runItTwiceEnabled,
          soundEnabled:
            typeof loaded.soundEnabled === 'boolean'
              ? loaded.soundEnabled
              : DEFAULT_SETTINGS.soundEnabled,
        };
        set({ settings: merged, settingsLoaded: true });
      } else {
        set({ settingsLoaded: true });
      }
    },

    updateSettings: (patch) => {
      set((state) => {
        const nextVariant = normalizeVariant(patch.variant ?? state.settings.variant);
        const nextMode = normalizeTableMode(patch.mode ?? state.settings.mode);
        const next: LobbySettings = {
          ...state.settings,
          ...patch,
          variant: nextVariant,
          mode: nextMode,
          maxPlayers: clampSeats(patch.maxPlayers ?? state.settings.maxPlayers, nextVariant),
          stackDepthBB: normalizeStackDepthBB(patch.stackDepthBB ?? state.settings.stackDepthBB),
          squidGameEnabled:
            typeof patch.squidGameEnabled === 'boolean'
              ? patch.squidGameEnabled
              : Boolean(state.settings.squidGameEnabled),
          runItTwiceEnabled:
            typeof patch.runItTwiceEnabled === 'boolean'
              ? patch.runItTwiceEnabled
              : Boolean(state.settings.runItTwiceEnabled),
          soundEnabled:
            typeof patch.soundEnabled === 'boolean'
              ? patch.soundEnabled
              : Boolean(state.settings.soundEnabled),
        };
        void savePersistedSettings(next);
        return { settings: next };
      });
    },

    addNotice: (level, message) => {
      pushNotice(level, message);
    },

    dismissNotice: (id) => {
      set((state) => ({
        notices: state.notices.filter((n) => n.id !== id),
      }));
    },

    startSoloGame: (options) => {
      cleanupRuntime();
      runtime.botDelayOverrideMs = options?.botDelayMs ?? null;

      const { settings, localPlayerId } = get();
      const config = buildConfigFromSettings(settings);
      const nickname = resolveEffectiveNickname(settings.nickname); // CHANGED

      const initialTable = createTable({
        config,
        players: [
          {
            id: localPlayerId,
            name: nickname,
            seatIndex: 0,
            isBot: false,
          },
        ],
        fillBots: true,
      });

      const started = startHand(initialTable);
      set((s) => ({
        mode: 'solo',
        roomCode: null,
        p2pState: null,
        connectionPhase: null,
        connectionError: null,
        lastJoinRoomCode: null,
        lastConnectionAttempt: null,
        peerCount: 0,
        hostOffline: false,
        gameState: null,
        notices: [],
        handLog: [],
        ledger: reconcileLedger([], initialTable),
        checkedPlayerIds: [],
        sessionStats: createEmptyCareerStats(),
        preAction: null,
        preActionCallSnapshot: null,
        turnDeadlineAt: null,
        dealSeq: s.dealSeq + 1,
        activeEmotes: {},
      }));
      syncAuthoritativeState(started);
      scheduleBotTurnIfNeeded();
    },

    createHostRoom: (options) => {
      cleanupRuntime();
      runtime.botDelayOverrideMs = options?.botDelayMs ?? null;

      const { settings, localPlayerId } = get();
      const config = buildConfigFromSettings(settings);
      const nickname = resolveEffectiveNickname(settings.nickname); // CHANGED
      const roomCode = normalizeRoomCode(options?.roomCode ?? generateRoomCode());

      const beginHostSession = () => {
        if (runtime.sessionGeneration !== myGeneration) return;
        let transport: P2PTransport;
        try {
          transport = createP2PRoomSession({
            roomCode,
            roomFactory: options?.roomFactory,
            relaySocketsGetter: options?.relaySocketsGetter,
          });
        } catch (err) {
          const detail = err instanceof Error ? err.message : undefined;
          set({
            mode: 'lobby',
            roomCode: null,
            p2pState: 'error',
            connectionPhase: 'error',
            lastJoinRoomCode: roomCode,
            lastConnectionAttempt: 'host',
            connectionError: buildNetworkError('relay_unreachable', roomCode, detail),
            peerCount: 0,
          });
          return;
        }
        runtime.transport = transport;

        const initialTable = createTable({
          config,
          players: [
            {
              id: localPlayerId,
              name: nickname,
              seatIndex: 0,
              isBot: false,
            },
          ],
          fillBots: settings.fillBotsInHost,
        });

        runtime.unsubscribers.push(
          transport.onStateChange((p2pState, err) => {
            if (runtime.sessionGeneration !== myGeneration) return;
            set({ p2pState });
            if (p2pState === 'error' && err) {
              pushNotice('error', err);
              set({
                connectionPhase: 'error',
                lastJoinRoomCode: roomCode,
                lastConnectionAttempt: 'host',
                connectionError: buildNetworkError(
                  /ice|webrtc/i.test(err) ? 'ice_failed' : 'relay_unreachable',
                  roomCode,
                  err
                ),
              });
            }
          }),
          transport.onPeerJoin(() => {
            if (runtime.sessionGeneration !== myGeneration) return;
            set({ peerCount: transport.getPeers().length });
          }),
          transport.onPeerLeave((peerId) => {
            if (runtime.sessionGeneration !== myGeneration) return;
            set({ peerCount: transport.getPeers().length });
            handleHostPeerLeave(peerId);
          }),
          transport.onMessage((msg, peerId) => {
            if (runtime.sessionGeneration !== myGeneration) return;
            handleHostIncomingMessage(msg, peerId);
          })
        );

        set({
          mode: 'host',
          roomCode,
          p2pState: transport.getState(),
          connectionPhase: 'connected',
          connectionError: null,
          lastJoinRoomCode: roomCode,
          lastConnectionAttempt: 'host',
          peerCount: transport.getPeers().length,
          hostOffline: false,
          notices: [],
          handLog: [],
          ledger: [],
          checkedPlayerIds: [],
          sessionStats: createEmptyCareerStats(),
          preAction: null,
          preActionCallSnapshot: null,
          turnDeadlineAt: null,
          activeEmotes: {},
        });
        syncAuthoritativeState(initialTable);
      };

      const myGeneration = runtime.sessionGeneration;
      if (runtime.pendingLeavePromise) {
        set({
          mode: 'host',
          roomCode,
          p2pState: 'connecting',
          connectionPhase: 'connecting_relay',
          connectionError: null,
          lastJoinRoomCode: roomCode,
          lastConnectionAttempt: 'host',
          peerCount: 0,
        });
        void runtime.pendingLeavePromise.then(() => {
          beginHostSession();
        });
      } else {
        beginHostSession();
      }
    },

    joinGuestRoom: (rawCode, options) => {
      const roomCode = normalizeRoomCode(rawCode);
      if (!roomCode) {
        pushNotice('warning', t('notice.enterRoomCode'));
        return;
      }

      cleanupRuntime();
      const myGeneration = runtime.sessionGeneration;
      const { settings, localPlayerId } = get();
      const nickname = resolveEffectiveNickname(settings.nickname); // CHANGED

      const beginGuestSession = () => {
        if (runtime.sessionGeneration !== myGeneration) return;

        let transport: P2PTransport;
        try {
          transport = createP2PRoomSession({
            roomCode,
            roomFactory: options?.roomFactory,
            relaySocketsGetter: options?.relaySocketsGetter,
          });
        } catch (err) {
          const detail = err instanceof Error ? err.message : undefined;
          set({
            mode: 'lobby',
            roomCode: null,
            p2pState: 'error',
            connectionPhase: 'error',
            lastJoinRoomCode: roomCode,
            lastConnectionAttempt: 'guest',
            connectionError: buildNetworkError('relay_unreachable', roomCode, detail),
            peerCount: 0,
          });
          return;
        }
        runtime.transport = transport;

        const joinTimeoutMs = options?.joinTimeoutMs ?? GUEST_JOIN_TIMEOUT_MS;
        const joinSlowNoticeMs = options?.joinSlowNoticeMs ?? GUEST_JOIN_SLOW_NOTICE_MS;
        const joinRetryIntervalMs = options?.joinRetryIntervalMs ?? GUEST_JOIN_RETRY_INTERVAL_MS;

        const sendJoin = (targetPeerId?: string) => {
          if (runtime.sessionGeneration !== myGeneration) return;
          const joinMsg: ProtocolMessage = {
            type: 'JOIN_REQUEST',
            playerId: localPlayerId,
            playerName: nickname,
          };
          if (targetPeerId) {
            void transport.sendToPeer(targetPeerId, joinMsg).catch(() => {}); // CHANGED
          } else {
            void transport.broadcast(joinMsg).catch(() => {}); // CHANGED
          }
        };
        // CHANGED: This watermark follows the bound room, including restarts and reconnects.
        // CHANGED: Guest commands use the same room-scoped watermark as snapshot ordering.
        let lastLegacySentAt = -Infinity;
        let slowNoticeId: string | null = null;

        const isCurrentGuestAttempt = () =>
          runtime.sessionGeneration === myGeneration && runtime.transport === transport;

        const dismissSlowNotice = () => {
          if (slowNoticeId !== null) {
            const idToDismiss = slowNoticeId;
            slowNoticeId = null;
            get().dismissNotice(idToDismiss);
          }
        };
        runtime.unsubscribers.push(dismissSlowNotice);

        if (joinSlowNoticeMs > 0 && joinSlowNoticeMs < joinTimeoutMs) {
          const slowTimerId = setTimeout(() => {
            if (!isCurrentGuestAttempt()) return;
            if (runtime.guestSlowNoticeTimerId === slowTimerId) {
              runtime.guestSlowNoticeTimerId = null;
            }
            if (get().mode === 'guest' && !get().gameState && runtime.hostPeerId === null) {
              slowNoticeId = pushNotice('info', t('notice.joinSlowConnecting'));
            }
          }, joinSlowNoticeMs);
          runtime.guestSlowNoticeTimerId = slowTimerId;
        }

        const timeoutId = setTimeout(() => {
          if (!isCurrentGuestAttempt()) return;
          if (runtime.guestTimeoutId === timeoutId) {
            runtime.guestTimeoutId = null;
          }
          clearGuestSlowNoticeTimer();
          clearGuestRetryTimer();
          if (get().mode === 'guest' && !get().gameState) {
            const hadPeers = transport.getPeers().length > 0 || runtime.hostPeerId !== null;
            const iceStalled = transport.diagnostics?.().discovered; // CHANGED
            const openRelays = transport.getOpenRelayCount?.() ?? null;
            cleanupRuntime();
            const errorCode = hadPeers
              ? 'handshake_timeout'
              : iceStalled
                ? 'ice_failed'
                : openRelays === 0
                  ? 'relay_unreachable'
                  : 'join_timeout';
            set({
              mode: 'lobby',
              roomCode: null,
              p2pState: 'error',
              connectionPhase: 'error',
              lastJoinRoomCode: roomCode,
              lastConnectionAttempt: 'guest',
              peerCount: 0,
              connectionError: buildNetworkError(errorCode, roomCode),
            });
          }
        }, joinTimeoutMs);
        runtime.guestTimeoutId = timeoutId;

        const retryTimerId = setInterval(() => {
          if (!isCurrentGuestAttempt()) {
            clearInterval(retryTimerId);
            if (runtime.guestRetryTimerId === retryTimerId) {
              runtime.guestRetryTimerId = null;
            }
            return;
          }
          if (get().mode !== 'guest' || get().gameState) {
            clearGuestRetryTimer();
            return;
          }
          const currentPeers = transport.getPeers();
          for (const pid of currentPeers) {
            sendJoin(pid);
          }
        }, joinRetryIntervalMs);
        runtime.guestRetryTimerId = retryTimerId;

        runtime.unsubscribers.push(
          transport.onStateChange((p2pState, err) => {
            if (runtime.sessionGeneration !== myGeneration) return;
            set({ p2pState });
            if (p2pState === 'error' && err && get().mode === 'guest') {
              cleanupRuntime();
              set({
                mode: 'lobby',
                roomCode: null,
                p2pState: 'error',
                connectionPhase: 'error',
                lastJoinRoomCode: roomCode,
                lastConnectionAttempt: 'guest',
                peerCount: 0,
                connectionError: buildNetworkError(
                  /ice|webrtc/i.test(err) ? 'ice_failed' : 'relay_unreachable',
                  roomCode,
                  err
                ),
              });
            }
          }),
          transport.onPeerJoin((peerId) => {
            if (runtime.sessionGeneration !== myGeneration) return;
            set({ peerCount: transport.getPeers().length });
            if (!get().gameState && !runtime.hostPeerId) {
              set({ connectionPhase: 'waiting_for_host' });
            }
            sendJoin(peerId);
          }),
          transport.onPeerLeave((peerId) => {
            if (!isCurrentGuestAttempt()) return;
            const remaining = transport.getPeers().length;
            set({ peerCount: remaining });
            if (
              !get().hostOffline &&
              (runtime.hostPeerId === peerId || (runtime.hostPeerId && remaining === 0))
            ) {
              clearGuestTimeout();
              clearGuestSlowNoticeTimer();
              clearGuestRetryTimer();
              dismissSlowNotice();
              runtime.guestRitTiming = null; // CHANGED
              set({
                hostOffline: true,
                turnDeadlineAt: null, // CHANGED
                connectionPhase: 'disconnected',
                lastJoinRoomCode: roomCode,
                lastConnectionAttempt: 'guest',
                runItTwiceDeadlineAt: null,
                connectionError: buildNetworkError('host_disconnected', roomCode),
              }); // CHANGED
              pushNotice('error', t('table.hostOffline'));
            }
          }),
          transport.onMessage((msg, peerId) => {
            if (runtime.sessionGeneration !== myGeneration) return;
            if (msg.type === 'STATE_SNAPSHOT') {
              // CHANGED: The transport validates the snapshot before dispatch.
              if (
                (runtime.hostPeerId !== null && peerId !== runtime.hostPeerId) ||
                msg.viewerPlayerId !== localPlayerId ||
                !msg.state.players.some((player) => player.id === localPlayerId)
              ) {
                return;
              }
              // CHANGED: Legacy send times are best-effort. Once sequenced, require sequence ordering.
              if (msg.sequence === undefined
                ? runtime.snapshotSequence > 0 || msg.sentAt < lastLegacySentAt
                : msg.sequence <= runtime.snapshotSequence) return;

              runtime.hostPeerId ??= peerId;
              clearGuestTimeout();
              clearGuestSlowNoticeTimer();
              clearGuestRetryTimer();
              dismissSlowNotice();
              const prevState = get().gameState;
              const activePlayer = msg.state.players.find(
                (p) => p.id === msg.state.activePlayerId
              );
              const isHumanTurn =
                msg.state.phase !== 'waiting' &&
                msg.state.phase !== 'showdown' &&
                Boolean(activePlayer && !activePlayer.isBot);
              const turnChanged =
                !prevState ||
                prevState.handNumber !== msg.state.handNumber ||
                prevState.phase !== msg.state.phase ||
                prevState.activePlayerId !== msg.state.activePlayerId ||
                get().turnDeadlineAt === null;

              // CHANGED: A later snapshot can shorten, but never extend, the same turn.
              const remaining = Math.min(P2P_TURN_TIMEOUT_MS, msg.turnRemainingMs ?? P2P_TURN_TIMEOUT_MS);
              const guestDeadline = Date.now() + remaining;
              const isLocalRitPending = Boolean(
                msg.state.runItTwicePrompt &&
                  msg.state.runItTwicePrompt.resolvedRuns === undefined &&
                  msg.state.runItTwicePrompt.eligiblePlayerIds.includes(localPlayerId) &&
                  msg.state.runItTwicePrompt.votes[localPlayerId] === undefined
              );
              // CHANGED: Legacy peers can send multiple frames with the same wall timestamp.
              if (msg.sequence === undefined) {
                const previousPrompt = prevState?.runItTwicePrompt;
                if (isLocalRitPending && prevState?.handNumber === msg.state.handNumber &&
                  (previousPrompt?.resolvedRuns !== undefined || previousPrompt?.votes[localPlayerId] !== undefined)) return;
                lastLegacySentAt = msg.sentAt;
              } else {
                runtime.snapshotSequence = msg.sequence;
              }

              const probe = runtime.guestRitTiming;
              const keepTiming = isLocalRitPending && probe !== null &&
                probe.handNumber === msg.state.handNumber && probe.hostDeadlineAt === msg.ritDeadlineAt;
              if (!keepTiming) runtime.guestRitTiming = null;

              set({
                gameState: msg.state,
                hostOffline: false,
                connectionPhase: 'connected',
                connectionError: null,
                turnDeadlineAt: isHumanTurn
                  ? turnChanged
                    ? guestDeadline // CHANGED
                    : Math.min(guestDeadline, get().turnDeadlineAt ?? guestDeadline)
                  : null,
                runItTwiceDeadlineAt: keepTiming ? get().runItTwiceDeadlineAt : null, // CHANGED
              });
              if (isLocalRitPending && !keepTiming && msg.sequence !== undefined && msg.ritDeadlineAt !== undefined) {
                const { handNumber } = msg.state;
                runtime.guestRitTiming = {
                  requestId: msg.sequence, handNumber, hostDeadlineAt: msg.ritDeadlineAt, sentAt: performance.now(),
                };
                void transport.sendToPeer(peerId, {
                  type: 'RIT_TIMING_REQUEST', requestId: msg.sequence, handNumber, ritDeadlineAt: msg.ritDeadlineAt,
                }).catch(() => {}); // CHANGED
              }
              recordTransitionLogsAndLedger(prevState, msg.state);
              notifyBlindLevelUpIfNeeded(prevState, msg.state);
              notifySquidSettlementIfNeeded(prevState, msg.state);
              maybeExecutePreAction(prevState, msg.state);
            } else if (msg.type === 'RIT_TIMING_REPLY' && peerId === runtime.hostPeerId) { // CHANGED
              const probe = runtime.guestRitTiming;
              if (!probe || probe.requestId !== msg.requestId || probe.sentAt === null ||
                msg.remainingMs > RUN_IT_TWICE_TIMEOUT_MS) return;
              const now = performance.now();
              // The response leg took at most the full RTT, even when delivery is asymmetric.
              const lowerBound = msg.remainingMs - Math.ceil(now - probe.sentAt);
              probe.sentAt = null;
              set({ runItTwiceDeadlineAt: lowerBound > 0 ? now + lowerBound : null });
            } else if (
              msg.type === 'ROOM_NOTICE' &&
              (peerId === runtime.hostPeerId ||
                (runtime.hostPeerId === null && msg.code === 'QUEUED_FOR_NEXT_HAND'))
            ) {
              if (msg.code === 'QUEUED_FOR_NEXT_HAND') {
                if (get().gameState) return; // CHANGED: Ignore late acknowledgements.
                runtime.hostPeerId ??= peerId;
                clearGuestSlowNoticeTimer();
                dismissSlowNotice();
                set({ connectionPhase: 'waiting_for_host', connectionError: null });
              }
              pushNotice(msg.level, t(ROOM_NOTICE_KEYS.get(msg.code) ?? 'notice.hostNotice')); // CHANGED
            } else if (msg.type === 'TABLE_EMOTE' && peerId === runtime.hostPeerId) {
              applyEmoteBubble(msg.playerId, msg.emoteId, Date.now());
            }
          })
        );

        set({
          mode: 'guest',
          roomCode,
          p2pState: transport.getState(),
          connectionPhase: transport.getPeers().length > 0 ? 'waiting_for_host' : 'connecting_relay',
          connectionError: null,
          lastJoinRoomCode: roomCode,
          lastConnectionAttempt: 'guest',
          peerCount: transport.getPeers().length,
          hostOffline: false,
          gameState: null,
          notices: [],
          handLog: [],
          ledger: [],
          checkedPlayerIds: [],
          sessionStats: createEmptyCareerStats(),
          preAction: null,
          preActionCallSnapshot: null,
          turnDeadlineAt: null,
          runItTwiceDeadlineAt: null, // CHANGED
          activeEmotes: {},
        });
      };

      if (runtime.pendingLeavePromise) {
        set({
          mode: 'guest',
          roomCode,
          p2pState: 'connecting',
          connectionPhase: 'connecting_relay',
          connectionError: null,
          lastJoinRoomCode: roomCode,
          lastConnectionAttempt: 'guest',
          peerCount: 0,
          hostOffline: false,
          gameState: null,
          notices: [],
          handLog: [],
          ledger: [],
          checkedPlayerIds: [],
          sessionStats: createEmptyCareerStats(),
          preAction: null,
          preActionCallSnapshot: null,
          turnDeadlineAt: null,
          runItTwiceDeadlineAt: null,
          activeEmotes: {},
        });
        void runtime.pendingLeavePromise.then(() => {
          beginGuestSession();
        });
      } else {
        beginGuestSession();
      }
    },

    retryJoin: () => {
      const code = get().lastJoinRoomCode ?? get().roomCode;
      if (!code) return;
      if (get().lastConnectionAttempt === 'host') {
        get().createHostRoom({ roomCode: code });
        return;
      }
      get().joinGuestRoom(code);
    },

    dismissConnectionError: () => {
      get().leaveTable();
    },

    restartTable: () => {
      const { mode, settings, localPlayerId } = get();
      if (mode === 'solo') {
        get().startSoloGame();
        return;
      }
      if (mode !== 'host') {
        return;
      }

      clearBotTimer();
      clearTurnTimer();
      clearEmoteTimers();
      runtime.disconnectedMidHandIds.clear();
      runtime.lastSentSnapshotPayloadByPeer.clear();
      runtime.lastLoggedActionKey = null;
      runtime.lastRecordedStatsHandKey = null;

      const config = buildConfigFromSettings(settings);
      const nickname = resolveEffectiveNickname(settings.nickname); // CHANGED
      const prevPlayers = runtime.authoritativeState?.players ?? [];
      const players: Array<{
        id: string;
        name: string;
        seatIndex?: number;
        isBot: boolean;
      }> = [
        {
          id: localPlayerId,
          name: nickname,
          seatIndex: 0,
          isBot: false,
        },
      ];

      for (const [, guestPlayerId] of runtime.peerToPlayerId.entries()) {
        if (guestPlayerId === localPlayerId) continue;
        if (players.length >= config.maxPlayers) break;
        const existing = prevPlayers.find((p) => p.id === guestPlayerId);
        players.push({
          id: guestPlayerId,
          name: existing?.name || t('common.guest'),
          isBot: false,
        });
      }

      const initialTable = createTable({
        config,
        players,
        fillBots: settings.fillBotsInHost,
      });
      const nextTable = seatPendingPeersIfPossible(initialTable);

      set({
        hostOffline: false,
        notices: [],
        handLog: [],
        ledger: [],
        checkedPlayerIds: [],
        sessionStats: createEmptyCareerStats(),
        preAction: null,
        preActionCallSnapshot: null,
        turnDeadlineAt: null,
        runItTwiceDeadlineAt: null,
        activeEmotes: {},
      });
      syncAuthoritativeState(nextTable);
    },

    leaveTable: () => {
      cleanupRuntime();
      void deleteStored(ACTIVE_TABLE_STORAGE_KEY);
      set({
        mode: 'lobby',
        roomCode: null,
        p2pState: null,
        connectionPhase: null,
        connectionError: null,
        lastJoinRoomCode: null,
        lastConnectionAttempt: null,
        peerCount: 0,
        hostOffline: false,
        gameState: null,
        notices: [],
        handLog: [],
        ledger: [],
        checkedPlayerIds: [],
        sessionStats: createEmptyCareerStats(),
        preAction: null,
        preActionCallSnapshot: null,
        turnDeadlineAt: null,
        runItTwiceDeadlineAt: null,
        activeEmotes: {},
      });
    },

    startNextHand: () => {
      const { mode, gameState, localPlayerId } = get();
      if (mode === 'guest') {
        if (runtime.transport && runtime.hostPeerId) {
          void runtime.transport.sendToPeer(runtime.hostPeerId, {
            type: 'START_HAND',
            expectedSequence: runtime.snapshotSequence || undefined, // CHANGED
            requestedBy: localPlayerId,
          }).catch(() => {}); // CHANGED
        }
        return;
      }

      const authState = runtime.authoritativeState;
      if (!authState) return;
      if (gameState && gameState.phase !== 'waiting' && gameState.phase !== 'showdown') return;

      try {
        let next = seatPendingPeersIfPossible(authState);
        next = startHand(next);
        set((s) => ({ dealSeq: s.dealSeq + 1 }));
        syncAuthoritativeState(next);
        notifyBlindLevelUpIfNeeded(authState, next);
        scheduleBotTurnIfNeeded();
      } catch (err) {
        pushNotice('warning', err instanceof Error ? err.message : t('notice.cannotStartHand'));
      }
    },

    performAction: (action) => {
      const { mode, gameState, localPlayerId } = get();
      if (!gameState) return;

      if (mode === 'guest') {
        if (!runtime.transport || !runtime.hostPeerId) {
          pushNotice('error', t('notice.notConnectedHost'));
          return;
        }
        void runtime.transport.sendToPeer(runtime.hostPeerId, {
          type: 'PLAYER_ACTION',
          expectedSequence: runtime.snapshotSequence || undefined, // CHANGED
          playerId: localPlayerId,
          handNumber: gameState.handNumber,
          action,
        }).catch(() => {}); // CHANGED
        return;
      }

      const authState = runtime.authoritativeState;
      if (!authState) return;

      try {
        let next = applyAction(authState, localPlayerId, action);
        next = seatPendingPeersIfPossible(next);
        syncAuthoritativeState(next);
        scheduleBotTurnIfNeeded();
      } catch (err) {
        pushNotice('warning', err instanceof Error ? err.message : t('notice.invalidAction'));
      }
    },

    requestRebuy: () => {
      const { mode, gameState, localPlayerId } = get();
      if (gameState?.config.mode === 'tournament') {
        pushNotice('warning', t('notice.tournamentNoRebuy'));
        return;
      }
      if (mode === 'guest') {
        if (!runtime.transport || !runtime.hostPeerId) {
          pushNotice('error', t('notice.notConnectedHost'));
          return;
        }
        void runtime.transport.sendToPeer(runtime.hostPeerId, {
          type: 'REBUY_REQUEST',
          expectedSequence: runtime.snapshotSequence || undefined, // CHANGED
          playerId: localPlayerId,
        }).catch(() => {}); // CHANGED
        return;
      }

      const authState = runtime.authoritativeState;
      if (!authState) return;

      if (authState.config.mode === 'tournament') {
        pushNotice('warning', t('notice.tournamentNoRebuy'));
        return;
      }

      try {
        const next = rebuyPlayer(authState, localPlayerId);
        syncAuthoritativeState(next);
      } catch (err) {
        pushNotice('warning', err instanceof Error ? err.message : t('notice.cannotRebuy'));
      }
    },

    requestShowCards: () => {
      const { mode, gameState, localPlayerId } = get();
      if (mode === 'solo' || !gameState) return;
      if (mode === 'guest') {
        if (!runtime.transport || !runtime.hostPeerId) {
          pushNotice('error', t('notice.notConnectedHost'));
          return;
        }
        void runtime.transport.sendToPeer(runtime.hostPeerId, {
          type: 'SHOW_CARDS_REQUEST',
          expectedSequence: runtime.snapshotSequence || undefined, // CHANGED
          playerId: localPlayerId,
        }).catch(() => {}); // CHANGED
        return;
      }

      const authState = runtime.authoritativeState;
      if (!authState) return;

      try {
        const next = revealWinningCards(authState, localPlayerId);
        if (next !== authState) {
          syncAuthoritativeState(next);
        }
      } catch (err) {
        pushNotice('warning', err instanceof Error ? err.message : t('notice.cannotShowCards'));
      }
    },

    requestRabbitHunt: () => {
      const { mode, gameState, localPlayerId } = get();
      if (!gameState) return;
      if (mode === 'guest') {
        if (!runtime.transport || !runtime.hostPeerId) {
          pushNotice('error', t('notice.notConnectedHost'));
          return;
        }
        void runtime.transport.sendToPeer(runtime.hostPeerId, {
          type: 'RABBIT_HUNT_REQUEST',
          expectedSequence: runtime.snapshotSequence || undefined, // CHANGED
          playerId: localPlayerId,
        }).catch(() => {}); // CHANGED
        return;
      }

      const authState = runtime.authoritativeState;
      if (!authState) return;

      try {
        const next = rabbitHunt(authState);
        if (next !== authState) {
          syncAuthoritativeState(next);
        }
      } catch (err) {
        pushNotice('warning', err instanceof Error ? err.message : t('notice.cannotRabbitHunt'));
      }
    },

    submitRunItTwiceVote: (runs) => {
      const { mode, gameState, localPlayerId } = get();
      if (!gameState) return;

      if (mode === 'guest') {
        if (!runtime.transport || !runtime.hostPeerId) {
          pushNotice('error', t('notice.notConnectedHost'));
          return;
        }
        if (runtime.guestRitTiming) runtime.guestRitTiming.sentAt = null; // CHANGED
        set({ runItTwiceDeadlineAt: null });
        void runtime.transport.sendToPeer(runtime.hostPeerId, {
          type: 'RUN_IT_TWICE_VOTE',
          playerId: localPlayerId,
          handNumber: gameState.handNumber,
          runs,
        }).catch(() => {}); // CHANGED
        return;
      }

      const authState = runtime.authoritativeState;
      if (!authState) return;

      try {
        let next = engineSubmitRunItTwiceVote(authState, localPlayerId, runs);
        if (next !== authState) {
          if (next.phase === 'showdown') {
            next = seatPendingPeersIfPossible(next);
          }
          syncAuthoritativeState(next);
          scheduleBotTurnIfNeeded();
        }
      } catch (err) {
        pushNotice('warning', err instanceof Error ? err.message : t('notice.cannotRitVote'));
      }
    },

    setPreAction: (preActionMode) => {
      if (preActionMode === null) {
        set({ preAction: null, preActionCallSnapshot: null });
        return;
      }
      const { gameState, localPlayerId } = get();
      if (!gameState || gameState.phase === 'waiting' || gameState.phase === 'showdown') {
        set({ preAction: null, preActionCallSnapshot: null });
        return;
      }
      const me = gameState.players.find((p) => p.id === localPlayerId);
      if (!me || me.status !== 'active') {
        set({ preAction: null, preActionCallSnapshot: null });
        return;
      }

      if (preActionMode === 'check_fold') {
        set({ preAction: 'check_fold', preActionCallSnapshot: null });
        return;
      }

      const toCall = Math.max(0, gameState.currentHighestBet - me.currentBet);
      const snapshot = Math.min(toCall, me.stack);
      set({ preAction: 'call_any', preActionCallSnapshot: snapshot });
    },

    sendEmote: (emoteId) => {
      if (!EMOTE_IDS.includes(emoteId)) return;
      const { mode, gameState, localPlayerId } = get();
      if (mode === 'solo' || !gameState) return;

      const now = Date.now();
      const lastSent = runtime.emoteCooldowns.get(localPlayerId) ?? -Infinity;
      if (now - lastSent < EMOTE_COOLDOWN_MS) {
        return;
      }
      runtime.emoteCooldowns.set(localPlayerId, now);
      applyEmoteBubble(localPlayerId, emoteId, now);

      if (mode === 'host' && runtime.transport) {
        void runtime.transport.broadcast({
          type: 'TABLE_EMOTE',
          playerId: localPlayerId,
          emoteId,
          timestamp: now,
        }).catch(() => {}); // CHANGED
      } else if (mode === 'guest' && runtime.transport && runtime.hostPeerId) {
        void runtime.transport.sendToPeer(runtime.hostPeerId, {
          type: 'TABLE_EMOTE',
          playerId: localPlayerId,
          emoteId,
          timestamp: now,
        }).catch(() => {}); // CHANGED
      }
    },

    getMyLegalActions: () => {
      const { gameState, localPlayerId } = get();
      if (!gameState) return null;
      if (gameState.activePlayerId !== localPlayerId) return null;
      // Safe to call getLegalActions on SanitizedGameState cast to GameState since it only reads players/phase/bets
      return getLegalActions(gameState as unknown as GameState, localPlayerId);
    },
  };
});
