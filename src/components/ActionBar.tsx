import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, Home, Play, RotateCcw } from 'lucide-react';
import type { SanitizedGameState } from '../engine';
import { useLocale } from '../i18n';
import { useTableStore, type GameMode } from '../store/useTableStore';
import { AllInHoverSparks } from './AllInVfx';
import { CardView } from './CardView';
import { prefersReducedMotion } from './dealing'; // CHANGED
import { EMOTE_LIST, getEmoteLabel } from './emotes';
import { computeShowdownHighlights, getHoleCardVisualState } from './showdownHighlight';
import { SquidToken } from './SquidToken';
import { getDisplayedSquidPlayers, getDisplayStack, useTableChoreography } from './useTableChoreography'; // CHANGED
import { useTurnCountdown } from './useTurnCountdown';

export function canShowCardsForPlayer(params: {
  mode: GameMode;
  gameState: SanitizedGameState;
  localPlayerId: string;
  hostOffline: boolean;
}): boolean {
  const { mode, gameState, localPlayerId, hostOffline } = params;
  const endedByFold =
    gameState.phase === 'showdown' && gameState.showdownResult?.endedByFold === true;
  return Boolean(
    mode !== 'solo' &&
      endedByFold &&
      !hostOffline &&
      (gameState.showdownResult?.totalPayouts[localPlayerId] ?? 0) > 0 &&
      !gameState.revealedPlayerIds.includes(localPlayerId)
  );
}

const EMOTE_POPOVER_WIDTH_PX = 228;
const EMOTE_POPOVER_GAP_PX = 8;
const EMOTE_POPOVER_VIEWPORT_MARGIN_PX = 8;

export interface EmotePopoverPosition {
  left: number;
  bottom: number;
}

export function computeEmotePopoverPosition(
  triggerRect: Pick<DOMRect, 'right' | 'top'>,
  viewportWidth: number,
  viewportHeight: number,
  popoverWidth: number = EMOTE_POPOVER_WIDTH_PX
): EmotePopoverPosition {
  const maxLeft = Math.max(
    EMOTE_POPOVER_VIEWPORT_MARGIN_PX,
    viewportWidth - popoverWidth - EMOTE_POPOVER_VIEWPORT_MARGIN_PX
  );
  const left = Math.round(
    Math.max(
      EMOTE_POPOVER_VIEWPORT_MARGIN_PX,
      Math.min(maxLeft, triggerRect.right - popoverWidth)
    )
  );
  const bottom = Math.round(
    Math.max(
      EMOTE_POPOVER_VIEWPORT_MARGIN_PX,
      viewportHeight - triggerRect.top + EMOTE_POPOVER_GAP_PX
    )
  );
  return { left, bottom };
}

export interface ActionBarProps {
  /** Optional override for deterministic testing */
  initialEmoteOpen?: boolean;
}

export function ActionBar({ initialEmoteOpen = false }: ActionBarProps) {
  const { locale, t } = useLocale();
  const mode = useTableStore((s) => s.mode);
  const gameState = useTableStore((s) => s.gameState);
  const dealSeq = useTableStore((s) => s.dealSeq);
  const localPlayerId = useTableStore((s) => s.localPlayerId);
  const hostOffline = useTableStore((s) => s.hostOffline);
  const preAction = useTableStore((s) => s.preAction);
  const turnDeadlineAt = useTableStore((s) => s.turnDeadlineAt);
  const performAction = useTableStore((s) => s.performAction);
  const startNextHand = useTableStore((s) => s.startNextHand);
  const requestRebuy = useTableStore((s) => s.requestRebuy);
  const restartTable = useTableStore((s) => s.restartTable);
  const getMyLegalActions = useTableStore((s) => s.getMyLegalActions);
  const leaveTable = useTableStore((s) => s.leaveTable);
  const setPreAction = useTableStore((s) => s.setPreAction);
  const sendEmote = useTableStore((s) => s.sendEmote);
  const requestShowCards = useTableStore((s) => s.requestShowCards);
  const requestRabbitHunt = useTableStore((s) => s.requestRabbitHunt);

  const legal = getMyLegalActions();
  const me = gameState?.players.find((p) => p.id === localPlayerId) ?? null;

  const canBetOrRaise = Boolean(legal && (legal.canBet || legal.canRaise));
  const minSlider = legal ? (legal.canBet ? legal.minBet : legal.minRaiseTo) : 0;
  const maxSlider = legal ? (legal.canBet ? legal.maxBet : legal.maxRaiseTo) : 0;
  const step = gameState?.config.smallBlind ?? 10;

  const [betTarget, setBetTarget] = useState<number>(minSlider);
  const [allInHovered, setAllInHovered] = useState(false);
  const [emoteOpen, setEmoteOpen] = useState(initialEmoteOpen);
  const [emotePopoverPos, setEmotePopoverPos] = useState<EmotePopoverPosition | null>(null);
  const emoteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const emotePopoverRef = useRef<HTMLDivElement | null>(null);

  const updateEmotePopoverPos = useCallback(() => {
    if (typeof window === 'undefined' || !emoteTriggerRef.current) return;
    const rect = emoteTriggerRef.current.getBoundingClientRect();
    setEmotePopoverPos(
      computeEmotePopoverPosition(rect, window.innerWidth, window.innerHeight)
    );
  }, []);

  const isHeroTurnDeadline = Boolean(
    gameState &&
      turnDeadlineAt !== null &&
      gameState.activePlayerId === localPlayerId &&
      !hostOffline
  );
  const countdown = useTurnCountdown(isHeroTurnDeadline ? turnDeadlineAt : null);
  const choreography = useTableChoreography(gameState, mode, dealSeq, localPlayerId);

  useEffect(() => {
    setBetTarget(minSlider);
    setAllInHovered(false);
  }, [minSlider, gameState?.handNumber, gameState?.phase, gameState?.activePlayerId]);

  useEffect(() => {
    if (mode === 'solo' || hostOffline) {
      setEmoteOpen(false);
    }
  }, [mode, hostOffline]);

  useEffect(() => {
    if (!emoteOpen || typeof window === 'undefined') return;
    updateEmotePopoverPos();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setEmoteOpen(false);
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (emoteTriggerRef.current?.contains(target)) return;
      if (emotePopoverRef.current?.contains(target)) return;
      setEmoteOpen(false);
    };

    window.addEventListener('resize', updateEmotePopoverPos);
    window.addEventListener('scroll', updateEmotePopoverPos, true);
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('resize', updateEmotePopoverPos);
      window.removeEventListener('scroll', updateEmotePopoverPos, true);
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [emoteOpen, updateEmotePopoverPos]);

  if (!gameState) {
    return hostOffline ? (
      <footer className="shrink-0 border-t border-slate-800 bg-slate-950/95 px-3 py-3 backdrop-blur">
        <button
          type="button"
          onClick={leaveTable}
          className="w-full rounded-lg bg-slate-800 py-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
        >
          {t('common.backToLobby')}
        </button>
      </footer>
    ) : null;
  }

  const isBetweenHands = gameState.phase === 'waiting' || gameState.phase === 'showdown';
  const isSettlementHidden =
    gameState.phase === 'showdown' && !choreography.settlementRevealed;
  const heroSquid = gameState.config.squidGameEnabled // CHANGED
    ? getDisplayedSquidPlayers(gameState, dealSeq, choreography).find((player) => player.id === me?.id)
    : undefined;
  const isTournament = gameState.config.mode === 'tournament';
  const isBusted = Boolean(
    me &&
      (me.status === 'busted' || me.stack <= 0) &&
      isBetweenHands &&
      !isSettlementHidden
  );
  const isTournamentEliminated =
    isTournament && isBusted && gameState.tournamentWinnerId !== localPlayerId;
  const survivorsCount = gameState.players.filter(
    (p) => p.stack > 0 && p.status !== 'busted'
  ).length;
  const eliminationRank = Math.max(2, survivorsCount + 1);
  const eligibleCount = gameState.players.filter(
    (p) => p.status !== 'sitting_out' && p.stack > 0
  ).length;
  const canStartHand =
    isBetweenHands &&
    !isSettlementHidden &&
    eligibleCount >= 2 &&
    !hostOffline &&
    !isTournamentEliminated;

  const showPreActionBar = Boolean(
    !isBetweenHands &&
      me?.status === 'active' &&
      gameState.activePlayerId !== localPlayerId &&
      !hostOffline
  );

  const endedByFold =
    gameState.phase === 'showdown' && gameState.showdownResult?.endedByFold === true;
  const canShowCards =
    !isSettlementHidden &&
    canShowCardsForPlayer({
      mode,
      gameState,
      localPlayerId,
      hostOffline,
    });
  const canRabbitHunt = Boolean(
    !isSettlementHidden &&
      endedByFold &&
      !hostOffline &&
      gameState.communityCards.length < 5 &&
      gameState.rabbitCards.length === 0
  );

  const handlePlayAgain = () => {
    restartTable();
  };

  const totalPot = gameState.pots.reduce((sum, p) => sum + p.amount, 0);

  const clampTarget = (val: number): number => {
    if (!canBetOrRaise) return 0;
    const rounded = Math.round(val / Math.max(1, step)) * Math.max(1, step);
    return Math.max(minSlider, Math.min(maxSlider, rounded));
  };

  const handleSubmitBetOrRaise = () => {
    if (!legal) return;
    if (legal.canBet) {
      if (betTarget >= legal.maxBet && legal.canAllIn) {
        performAction({ type: 'all_in' });
      } else {
        performAction({ type: 'bet', amount: betTarget });
      }
    } else if (legal.canRaise) {
      if (betTarget >= legal.maxRaiseTo && legal.canAllIn) {
        performAction({ type: 'all_in' });
      } else {
        performAction({ type: 'raise', amount: betTarget });
      }
    }
  };

  const activePlayer = gameState.players.find((p) => p.id === gameState.activePlayerId);
  const statusText = hostOffline
    ? t('table.hostOffline')
    : gameState.phase === 'waiting'
      ? eligibleCount < 2
        ? t('action.statusWaitingSeats')
        : t('action.statusReady')
      : gameState.phase === 'showdown'
        ? isSettlementHidden
          ? t('action.statusRunningIt')
          : gameState.showdownResult?.endedByFold
            ? t('action.statusEndedByFold')
            : t('action.statusShowdown')
        : legal
          ? t('action.statusYourTurn')
          : activePlayer
            ? t('action.statusWaitingPlayer', { name: activePlayer.name })
            : t('action.statusWaiting');

  const isAllInChargeActive = allInHovered && Boolean(legal?.canAllIn);
  const holeAuraClass = isAllInChargeActive
    ? 'rounded-md ring-2 ring-amber-400/90 shadow-[0_0_16px_rgba(251,191,36,0.55)] transition-all duration-200'
    : 'rounded-md transition-all duration-200';

  const isRunItTwice = gameState.secondBoard !== null;
  const isBoard1WinnerRevealed =
    gameState.phase === 'showdown' &&
    (isRunItTwice ? choreography.board1WinnerRevealed : !isSettlementHidden);
  const isBoard2WinnerRevealed =
    gameState.phase === 'showdown' && isRunItTwice && choreography.board2WinnerRevealed;
  const showdownHighlights = computeShowdownHighlights({
    phase: gameState.phase,
    isRunItTwice,
    showdownResult: gameState.showdownResult,
    secondShowdownResult: gameState.secondShowdownResult,
    isBoard1WinnerRevealed,
    isBoard2WinnerRevealed,
  });

  const showEmoteControl = mode !== 'solo' && !hostOffline;

  const emotePopoverNode =
    showEmoteControl && emoteOpen ? (
      <div
        ref={emotePopoverRef}
        role="dialog"
        aria-label={t('action.emoteDialogAria')}
        data-testid="emote-picker-popover"
        style={
          emotePopoverPos
            ? { left: `${emotePopoverPos.left}px`, bottom: `${emotePopoverPos.bottom}px` }
            : undefined
        }
        className={`${
          typeof document !== 'undefined'
            ? 'fixed'
            : 'absolute bottom-9 right-0'
        } z-[70] grid w-[228px] grid-cols-3 gap-1 rounded-2xl border border-white/15 bg-slate-950/95 p-1.5 shadow-2xl backdrop-blur-md`}
      >
        {EMOTE_LIST.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              sendEmote(item.id);
              setEmoteOpen(false);
            }}
            className="flex flex-col items-center justify-center gap-0.5 rounded-xl border border-white/10 bg-white/[0.04] px-1 py-1.5 text-[10px] font-medium text-slate-100 transition hover:border-amber-400/40 hover:bg-white/10 active:scale-95"
          >
            <span className="text-sm leading-none">{item.emoji}</span>
            <span className="truncate text-[9px] text-slate-300">
              {getEmoteLabel(item.id, locale)}
            </span>
          </button>
        ))}
      </div>
    ) : null;

  return (
    <footer
      data-testid="action-bar"
      className={`relative shrink-0 border-t border-emerald-900/40 bg-slate-950/95 backdrop-blur-md ${
        emoteOpen ? 'z-[70]' : 'z-30'
      }`}
    >
      {/* Hero P2P Countdown Bar */}
      {countdown && (
        <div className="h-1 w-full overflow-hidden bg-slate-800/80">
          <div
            style={{ width: `${countdown.progressPct}%` }}
            className={`h-full transition-[width] duration-100 ease-linear ${countdown.barColorClass}`}
          />
        </div>
      )}

      <div className="px-3 pb-2 pt-2.5">
        {/* Top Strip: Own Hole Cards + Status + Emote Trigger + Between-hand Actions */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex shrink-0 items-center gap-1">
              {([0, 1] as const).map((cardIdx) => {
                const card = me?.holeCards?.[cardIdx] ?? null;
                const isDealt = Boolean(
                  card &&
                    (!choreography.isDealingHoleCards ||
                      choreography.dealtHoleKeys.has(`${localPlayerId}:${cardIdx}`))
                );
                return isDealt && card ? (
                  <div
                    key={`${gameState.handNumber}:${cardIdx}`}
                    className={`${holeAuraClass}${choreography.isDealingHoleCards && !prefersReducedMotion() ? ' animate-hole-card-reveal' : ''}`} // CHANGED
                  >
                    {(() => {
                      const holeVisual = getHoleCardVisualState(
                        card,
                        localPlayerId,
                        showdownHighlights
                      );
                      return (
                        <CardView
                          card={card}
                          size="lg"
                          highlighted={holeVisual.highlighted}
                          dimmed={holeVisual.dimmed}
                        />
                      );
                    })()}
                  </div>
                ) : (
                  <CardView key={`empty:${cardIdx}`} size="lg" />
                );
              })}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <p
                  className={`truncate text-xs font-semibold ${
                    legal ? 'text-emerald-300' : 'text-slate-100'
                  }`}
                >
                  {statusText}
                </p>
                {countdown && (
                  <span
                    className={`shrink-0 rounded bg-slate-900 px-1 py-0.5 font-mono text-[10px] font-bold tabular-nums ${countdown.textColorClass}`}
                  >
                    {countdown.remainingSec}s
                  </span>
                )}
              </div>
              {me && (
                <p className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-slate-400">
                  <span>
                    {t('action.yourStack')}{' '}
                    <span className="font-semibold text-amber-300">
                      {getDisplayStack(me, gameState, !isSettlementHidden).toLocaleString('en-US')}
                    </span>
                  </span>
                  {heroSquid && ( // CHANGED
                    <span className="inline-flex items-center gap-0.5 rounded border border-amber-400/35 bg-amber-500/15 px-1 py-0.5 text-[9px] font-semibold text-amber-200">
                      {heroSquid.squidCount > 0 ? ( // CHANGED
                        <SquidToken
                          size="sm"
                          count={heroSquid.squidCount} // CHANGED
                          title={t('table.squidHeroHasTitle', { count: heroSquid.squidCount })} // CHANGED
                        />
                      ) : (
                        <>
                          <SquidToken size="xs" animate={false} className="opacity-60 grayscale" />
                          <span>{t('action.squidNone')}</span>
                        </>
                      )}
                    </span>
                  )}
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-col items-end gap-1.5">
            <div className="flex items-center gap-1">
              {/* Quick Emote Picker Trigger & Popover (P2P multiplayer only) */}
              {showEmoteControl && (
                <div className="relative">
                  <button
                    ref={emoteTriggerRef}
                    type="button"
                    data-testid="emote-picker-trigger"
                    onClick={() => {
                      setEmoteOpen((prev) => {
                        const next = !prev;
                        if (next && typeof window !== 'undefined' && emoteTriggerRef.current) {
                          const rect = emoteTriggerRef.current.getBoundingClientRect();
                          setEmotePopoverPos(
                            computeEmotePopoverPosition(
                              rect,
                              window.innerWidth,
                              window.innerHeight
                            )
                          );
                        }
                        return next;
                      });
                    }}
                    aria-expanded={emoteOpen}
                    aria-label={t('action.emoteAria')}
                    title={t('action.emoteTitle')}
                    className={`flex h-7 w-7 items-center justify-center rounded-lg border text-sm transition active:scale-95 ${
                      emoteOpen
                        ? 'border-amber-400/60 bg-amber-500/20'
                        : 'border-white/15 bg-white/5 hover:bg-white/10'
                    }`}
                  >
                    <span aria-hidden="true">😊</span>
                  </button>

                  {emotePopoverNode &&
                    (typeof document !== 'undefined'
                      ? createPortal(emotePopoverNode, document.body)
                      : emotePopoverNode)}
                </div>
              )}

              {canShowCards && (
                <button
                  type="button"
                  onClick={requestShowCards}
                  className="flex items-center gap-1 rounded-lg border border-sky-400/45 bg-sky-500/15 px-2 py-1.5 text-[11px] font-semibold text-sky-200 transition hover:bg-sky-500/25 active:scale-[0.98]"
                >
                  <Eye className="h-3 w-3" />
                  <span>{t('action.showCards')}</span>
                </button>
              )}

              {canRabbitHunt && (
                <button
                  type="button"
                  onClick={requestRabbitHunt}
                  className="flex items-center gap-1 rounded-lg border border-cyan-400/45 bg-cyan-500/15 px-2 py-1.5 text-[11px] font-semibold text-cyan-200 transition hover:bg-cyan-500/25 active:scale-[0.98]"
                >
                  <span>🐰 {t('action.rabbitHunt')}</span>
                </button>
              )}

              {canStartHand && (mode !== 'guest' || gameState.phase === 'waiting') && (
                <button
                  type="button"
                  onClick={startNextHand}
                  className="flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-500 active:scale-[0.98]"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>{gameState.handNumber === 0 ? t('action.startDeal') : t('action.nextHand')}</span>
                </button>
              )}
            </div>

            {isTournamentEliminated ? (
              <div className="flex flex-col items-end gap-1.5">
                <span className="rounded-md border border-rose-500/40 bg-rose-950/60 px-2 py-0.5 text-[11px] font-bold text-rose-200">
                  {t('action.eliminatedRank', { rank: eliminationRank })}
                </span>
                <div className="flex items-center gap-1.5">
                  {mode !== 'guest' && (
                    <button
                      type="button"
                      onClick={handlePlayAgain}
                      className="flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-500 active:scale-[0.98]"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>{t('common.playAgain')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={leaveTable}
                    className="flex items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-700 active:scale-[0.98]"
                  >
                    <Home className="h-3.5 w-3.5" />
                    <span>{t('common.backToLobby')}</span>
                  </button>
                </div>
              </div>
            ) : (
              isBusted &&
              !isTournament && (
                <button
                  type="button"
                  onClick={requestRebuy}
                  className="flex items-center justify-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-amber-500 active:scale-[0.98]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{t('action.rebuy')}</span>
                </button>
              )
            )}

            {hostOffline && (
              <button
                type="button"
                onClick={leaveTable}
                className="rounded-lg bg-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:bg-slate-600"
              >
                {t('common.backToLobby')}
              </button>
            )}
          </div>
        </div>

        {/* Pre-Action Toggle Pills (waiting for turn while active) */}
        {showPreActionBar && (
          <div className="mt-2 grid grid-cols-2 gap-1.5 border-t border-slate-800/80 pt-2">
            <button
              type="button"
              aria-pressed={preAction === 'check_fold'}
              onClick={() =>
                setPreAction(preAction === 'check_fold' ? null : 'check_fold')
              }
              className={`rounded-full border py-1.5 text-[11px] font-semibold transition active:scale-[0.98] ${
                preAction === 'check_fold'
                  ? 'border-rose-400/70 bg-rose-500/20 text-rose-200 shadow-sm'
                  : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/10'
              }`}
            >
              {preAction === 'check_fold' ? `✓ ${t('action.preCheckFold')}` : t('action.preCheckFold')}
            </button>
            <button
              type="button"
              aria-pressed={preAction === 'call_any'}
              onClick={() => setPreAction(preAction === 'call_any' ? null : 'call_any')}
              className={`rounded-full border py-1.5 text-[11px] font-semibold transition active:scale-[0.98] ${
                preAction === 'call_any'
                  ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200 shadow-sm'
                  : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/10'
              }`}
            >
              {preAction === 'call_any' ? `✓ ${t('action.preCallAny')}` : t('action.preCallAny')}
            </button>
          </div>
        )}

        {/* Turn Action Controls */}
        {legal && !hostOffline && (
          <div className="mt-2 space-y-1.5 border-t border-slate-800/90 pt-2">
            {/* Primary Row: Fold / Check or Call / Submit Bet-Raise */}
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                disabled={!legal.canFold}
                onClick={() => performAction({ type: 'fold' })}
                className="rounded-lg border border-rose-500/40 bg-rose-950/50 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-900/60 active:scale-[0.98] disabled:opacity-40"
              >
                {t('action.fold')}
              </button>

              {legal.canCheck ? (
                <button
                  type="button"
                  onClick={() => performAction({ type: 'check' })}
                  className="rounded-lg border border-sky-500/40 bg-sky-950/50 py-2 text-xs font-semibold text-sky-200 transition hover:bg-sky-900/60 active:scale-[0.98]"
                >
                  {t('action.check')}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!legal.canCall}
                  onClick={() => performAction({ type: 'call' })}
                  className="truncate rounded-lg border border-sky-500/40 bg-sky-950/50 px-1 py-2 text-xs font-semibold text-sky-200 transition hover:bg-sky-900/60 active:scale-[0.98] disabled:opacity-40"
                >
                  {t('action.call', { amount: legal.callAmount })}
                </button>
              )}

              {canBetOrRaise ? (
                <button
                  type="button"
                  onClick={handleSubmitBetOrRaise}
                  className="truncate rounded-lg bg-emerald-600 px-1 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-500 active:scale-[0.98]"
                >
                  {legal.canBet
                    ? t('action.bet', { amount: betTarget })
                    : t('action.raiseTo', { amount: betTarget })}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!legal.canAllIn}
                  onClick={() => performAction({ type: 'all_in' })}
                  onMouseEnter={() => legal.canAllIn && setAllInHovered(true)}
                  onMouseLeave={() => setAllInHovered(false)}
                  onFocus={() => legal.canAllIn && setAllInHovered(true)}
                  onBlur={() => setAllInHovered(false)}
                  className={`relative overflow-visible rounded-lg border py-2 text-xs font-semibold text-white shadow-sm transition active:scale-[0.98] disabled:opacity-40 ${
                    isAllInChargeActive
                      ? 'animate-allin-btn-charge border-amber-300 bg-gradient-to-r from-amber-600 via-rose-600 to-amber-500'
                      : 'border-amber-400/35 bg-amber-600 hover:bg-amber-500'
                  }`}
                >
                  {isAllInChargeActive && <AllInHoverSparks />}
                  <span className="relative z-10">{t('action.allIn')}</span>
                </button>
              )}
            </div>

            {/* Quick Raise Presets & Slider */}
            {canBetOrRaise && (
              <div className="space-y-1.5">
                <div className="grid grid-cols-4 gap-1">
                  <button
                    type="button"
                    onClick={() => setBetTarget(minSlider)}
                    className="rounded border border-slate-700/90 bg-slate-900 py-1 text-[11px] font-medium text-slate-200 hover:border-slate-500"
                  >
                    {t('action.min')}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setBetTarget(
                        clampTarget(
                          (gameState.currentHighestBet || 0) +
                            Math.max(step, Math.round(totalPot * 0.5))
                        )
                      )
                    }
                    className="rounded border border-slate-700/90 bg-slate-900 py-1 text-[11px] font-medium text-slate-200 hover:border-slate-500"
                  >
                    {t('action.halfPot')}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setBetTarget(
                        clampTarget(
                          (gameState.currentHighestBet || 0) + Math.max(step, totalPot)
                        )
                      )
                    }
                    className="rounded border border-slate-700/90 bg-slate-900 py-1 text-[11px] font-medium text-slate-200 hover:border-slate-500"
                  >
                    {t('action.pot')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBetTarget(maxSlider)}
                    onMouseEnter={() => legal.canAllIn && setAllInHovered(true)}
                    onMouseLeave={() => setAllInHovered(false)}
                    onFocus={() => legal.canAllIn && setAllInHovered(true)}
                    onBlur={() => setAllInHovered(false)}
                    className={`relative overflow-visible rounded border py-1 text-[11px] font-semibold transition ${
                      isAllInChargeActive
                        ? 'animate-allin-btn-charge border-amber-300 bg-gradient-to-r from-amber-500/35 via-rose-500/35 to-amber-500/35 text-amber-100'
                        : 'border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                    }`}
                  >
                    {isAllInChargeActive && <AllInHoverSparks />}
                    <span className="relative z-10">{t('action.allIn')}</span>
                  </button>
                </div>

                {maxSlider > minSlider && (
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={minSlider}
                      max={maxSlider}
                      step={Math.max(1, Math.min(step, maxSlider - minSlider))}
                      value={betTarget}
                      onChange={(e) => setBetTarget(Number(e.target.value))}
                      aria-label={t('action.raiseSliderAria')}
                      className="h-1.5 min-w-0 flex-1 cursor-pointer accent-emerald-500"
                    />
                    <span className="w-14 shrink-0 text-right font-mono text-[11px] font-semibold tabular-nums text-emerald-300">
                      {betTarget}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </footer>
  );
}
