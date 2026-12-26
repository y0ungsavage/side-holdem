import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import {
  playAllIn,
  playCheck,
  playChips,
  playFold,
  playYourTurn,
  setSoundEnabled,
  unlockAudio,
} from './audio/soundEngine';
import { ActionBar } from './components/ActionBar';
import { ChampionOverlay } from './components/ChampionOverlay';
import { Lobby } from './components/Lobby';
import { NetworkErrorModal } from './components/NetworkErrorModal';
import { PlayerList } from './components/PlayerList';
import { TableHeader } from './components/TableHeader';
import {
  TableChoreographyContext,
  useTableChoreography,
} from './components/useTableChoreography';
import { hydrateLocale, useLocale } from './i18n';
import { useTableStore } from './store/useTableStore';

export const NOTICE_AUTO_DISMISS_MS = 2000;

const NOTICE_STYLES = {
  info: 'border-sky-500/40 bg-sky-950/90 text-sky-200',
  warning: 'border-amber-500/40 bg-amber-950/90 text-amber-200',
  error: 'border-rose-500/40 bg-rose-950/90 text-rose-200',
} as const;

export function App() {
  const { t } = useLocale();
  const mode = useTableStore((s) => s.mode);
  const gameState = useTableStore((s) => s.gameState);
  const dealSeq = useTableStore((s) => s.dealSeq);
  const localPlayerId = useTableStore((s) => s.localPlayerId);
  const notices = useTableStore((s) => s.notices);
  const connectionError = useTableStore((s) => s.connectionError);
  const retryJoin = useTableStore((s) => s.retryJoin);
  const dismissConnectionError = useTableStore((s) => s.dismissConnectionError);
  const soundEnabled = useTableStore((s) => s.settings.soundEnabled);
  const initSettings = useTableStore((s) => s.initSettings);
  const initCareerStats = useTableStore((s) => s.initCareerStats);
  const hydrateSession = useTableStore((s) => s.hydrateSession);
  const suspendSession = useTableStore((s) => s.suspendSession);
  const dismissNotice = useTableStore((s) => s.dismissNotice);
  const leaveTable = useTableStore((s) => s.leaveTable);

  const prevActionKeyRef = useRef<string | null>(null);
  const prevActivePlayerRef = useRef<string | null>(null);
  const choreography = useTableChoreography(gameState, mode, dealSeq, localPlayerId);

  useEffect(() => {
    void hydrateLocale();
    void initSettings();
    void initCareerStats();
    void hydrateSession();
    return () => {
      const currentMode = useTableStore.getState().mode;
      if (currentMode === 'solo') {
        suspendSession();
      } else if (currentMode === 'host' || currentMode === 'guest') {
        leaveTable();
      }
    };
  }, [initSettings, initCareerStats, hydrateSession, suspendSession, leaveTable]);

  useEffect(() => {
    setSoundEnabled(soundEnabled);
  }, [soundEnabled]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleUnlock = () => {
      unlockAudio();
    };
    window.addEventListener('pointerdown', handleUnlock, { passive: true, once: true });
    window.addEventListener('keydown', handleUnlock, { passive: true, once: true });
    return () => {
      window.removeEventListener('pointerdown', handleUnlock);
      window.removeEventListener('keydown', handleUnlock);
    };
  }, []);

  useEffect(() => {
    if (!gameState || mode === 'lobby') {
      prevActionKeyRef.current = null;
      prevActivePlayerRef.current = null;
      return;
    }

    const action = gameState.lastAction;
    const actionKey = action
      ? `${gameState.handNumber}:${action.street}:${action.playerId}:${action.type}:${action.amount}`
      : null;

    if (action && actionKey !== prevActionKeyRef.current) {
      switch (action.type) {
        case 'check':
          playCheck();
          break;
        case 'fold':
          playFold();
          break;
        case 'all_in':
          playAllIn();
          break;
        case 'call':
        case 'bet':
        case 'raise':
          playChips();
          break;
      }
    }
    prevActionKeyRef.current = actionKey;

    const isHandActive = gameState.phase !== 'waiting' && gameState.phase !== 'showdown';
    const isMyTurnNow = isHandActive && gameState.activePlayerId === localPlayerId;
    const wasMyTurn = prevActivePlayerRef.current === localPlayerId;

    if (isMyTurnNow && !wasMyTurn) {
      playYourTurn();
    }
    prevActivePlayerRef.current = isHandActive ? gameState.activePlayerId : null;
  }, [gameState, localPlayerId, mode]);

  const showChampionOverlay = Boolean(
    gameState &&
      gameState.config.mode === 'tournament' &&
      gameState.tournamentWinnerId !== null &&
      gameState.tournamentWinnerId === localPlayerId &&
      choreography.settlementRevealed
  );

  // CHANGED: Leave the notice queued and dismissible once this hand's result is revealed.
  const visibleNotices = gameState && !choreography.settlementRevealed
    ? notices.filter((notice) => notice.squidSettlementHandNumber !== gameState.handNumber)
    : notices;

  const noticeTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = noticeTimersRef.current;
    const activeIds = new Set(visibleNotices.map((n) => n.id));

    for (const [id, timer] of timers.entries()) {
      if (!activeIds.has(id)) {
        clearTimeout(timer);
        timers.delete(id);
      }
    }

    for (const notice of visibleNotices) {
      if (!timers.has(notice.id)) {
        const timer = setTimeout(() => {
          timers.delete(notice.id);
          dismissNotice(notice.id);
        }, NOTICE_AUTO_DISMISS_MS);
        timers.set(notice.id, timer);
      }
    }
  }, [visibleNotices, dismissNotice]);

  useEffect(() => {
    const timers = noticeTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  return (
    <div className="relative mx-auto flex h-screen w-full max-w-[420px] flex-col overflow-x-hidden bg-slate-950 text-slate-100">
      {/* Dismissible Toast Notices */}
      {visibleNotices.length > 0 && ( // CHANGED
        <div
          aria-live="polite"
          data-testid="toast-container"
          className={`pointer-events-none fixed inset-x-0 z-50 mx-auto flex w-full max-w-[400px] flex-col gap-1.5 px-3 ${
            mode === 'lobby' ? 'top-2' : 'top-[58px]'
          }`}
        >
          {visibleNotices.map((notice) => ( // CHANGED
            <div
              key={notice.id}
              className={`pointer-events-auto flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] shadow-lg backdrop-blur ${NOTICE_STYLES[notice.level]}`}
            >
              <span className="min-w-0 flex-1">{notice.message}</span>
              <button
                type="button"
                aria-label={t('common.dismissNotice')}
                onClick={() => dismissNotice(notice.id)}
                className="shrink-0 rounded p-0.5 opacity-75 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {mode === 'lobby' ? (
        <main className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
          <Lobby />
        </main>
      ) : (
        <TableChoreographyContext.Provider value={choreography}>
          <div className="flex h-full min-h-0 flex-col overflow-hidden">
            <TableHeader />
            <PlayerList />
            <ActionBar />
            {showChampionOverlay && <ChampionOverlay />}
          </div>
        </TableChoreographyContext.Provider>
      )}
      {connectionError && (
        <NetworkErrorModal
          error={connectionError}
          onRetry={retryJoin}
          onBackToLobby={dismissConnectionError}
        />
      )}
    </div>
  );
}

export default App;
