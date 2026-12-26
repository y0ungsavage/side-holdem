import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'; // CHANGED
import { isSquidAlivePlayer } from '../engine/game';
import type { PlayerState } from '../engine/types';
import {
  buildWinnerSummary,
  formatCompactChipAmount,
  type WinnerBannerSummary,
} from '../lib/handRankLabels';
import { getPhaseLabel } from '../lib/phaseLabels';
import { useLocale, type Locale } from '../i18n';
import { useTableStore, type ActiveEmote } from '../store/useTableStore';
import { AllInTableVfxOverlay, useAllInTableVfx } from './AllInVfx';
import { CardView, FlippableCard } from './CardView';
import { AwardChipStack, ChipStack, TableRoleChip } from './ChipStack';
import { getSharedPrefixCount } from './dealing';
import { EMOTE_META_MAP, getEmoteLabel } from './emotes';
import {
  computeShowdownHighlights,
  getCommunityCardVisualState,
  getHoleCardVisualState,
} from './showdownHighlight';
import { ConnectionProgress } from './ConnectionProgress'; // CHANGED
import { SquidToken } from './SquidToken';
import {
  getDisplayedSquidPlayers, // CHANGED
  getDisplayStack,
  getPlayerPayout,
  isPlayerEliminated,
  useTableChoreography,
} from './useTableChoreography';
import { useTurnCountdown } from './useTurnCountdown';

interface SeatPosition {
  left: number;
  top: number;
  betOffsetX: number;
  betOffsetY: number;
}

/**
 * Tuned clockwise wrap-around coordinates (in % of the table container)
 * for 1..8 opponents, keeping Hero anchored at 6 o'clock and leaving the
 * center community-card channel completely unobstructed at 360px width.
 */
const OPPONENT_LAYOUTS: Record<number, SeatPosition[]> = {
  1: [{ left: 50, top: 10, betOffsetX: 0, betOffsetY: 36 }],
  2: [
    { left: 17, top: 18, betOffsetX: 28, betOffsetY: 30 },
    { left: 83, top: 18, betOffsetX: -28, betOffsetY: 30 },
  ],
  3: [
    { left: 13, top: 33, betOffsetX: 14, betOffsetY: 38 },
    { left: 50, top: 9, betOffsetX: 0, betOffsetY: 36 },
    { left: 87, top: 33, betOffsetX: -14, betOffsetY: 38 },
  ],
  4: [
    { left: 14, top: 72, betOffsetX: 42, betOffsetY: -18 },
    { left: 17, top: 18, betOffsetX: 30, betOffsetY: 28 },
    { left: 83, top: 18, betOffsetX: -30, betOffsetY: 28 },
    { left: 86, top: 72, betOffsetX: -42, betOffsetY: -18 },
  ],
  5: [
    { left: 14, top: 68, betOffsetX: 42, betOffsetY: -18 },
    { left: 14, top: 23, betOffsetX: 40, betOffsetY: 18 },
    { left: 50, top: 8, betOffsetX: 0, betOffsetY: 36 },
    { left: 86, top: 23, betOffsetX: -40, betOffsetY: 18 },
    { left: 86, top: 68, betOffsetX: -42, betOffsetY: -18 },
  ],
  6: [
    { left: 13, top: 69, betOffsetX: 42, betOffsetY: -18 },
    { left: 13, top: 26, betOffsetX: 42, betOffsetY: 16 },
    { left: 33, top: 9, betOffsetX: 14, betOffsetY: 34 },
    { left: 67, top: 9, betOffsetX: -14, betOffsetY: 34 },
    { left: 87, top: 26, betOffsetX: -42, betOffsetY: 16 },
    { left: 87, top: 69, betOffsetX: -42, betOffsetY: -18 },
  ],
  7: [
    { left: 13, top: 70, betOffsetX: 42, betOffsetY: -18 },
    { left: 13, top: 28, betOffsetX: 42, betOffsetY: 16 },
    { left: 25, top: 10, betOffsetX: 24, betOffsetY: 32 },
    { left: 50, top: 7, betOffsetX: 0, betOffsetY: 36 },
    { left: 75, top: 10, betOffsetX: -24, betOffsetY: 32 },
    { left: 87, top: 28, betOffsetX: -42, betOffsetY: 16 },
    { left: 87, top: 70, betOffsetX: -42, betOffsetY: -18 },
  ],
  8: [
    { left: 15, top: 74, betOffsetX: 40, betOffsetY: -20 },
    { left: 11, top: 48, betOffsetX: 10, betOffsetY: -42 },
    { left: 15, top: 22, betOffsetX: 40, betOffsetY: 20 },
    { left: 35, top: 8, betOffsetX: 14, betOffsetY: 35 },
    { left: 65, top: 8, betOffsetX: -14, betOffsetY: 35 },
    { left: 85, top: 22, betOffsetX: -40, betOffsetY: 20 },
    { left: 89, top: 48, betOffsetX: -10, betOffsetY: -42 },
    { left: 85, top: 74, betOffsetX: -40, betOffsetY: -20 },
  ],
};

function getCompactStatus(
  player: PlayerState,
  t: ReturnType<typeof useLocale>['t']
): { label: string; className: string } | null {
  switch (player.status) {
    case 'folded':
      return { label: t('table.statusFolded'), className: 'bg-slate-800/90 text-slate-400 border-slate-700' };
    case 'all_in':
      return { label: t('table.statusAllIn'), className: 'bg-amber-500/20 text-amber-300 border-amber-400/50' };
    case 'busted':
      return { label: t('table.statusBusted'), className: 'bg-rose-500/20 text-rose-300 border-rose-400/40' };
    case 'sitting_out':
      return { label: t('table.statusSittingOut'), className: 'bg-slate-800 text-slate-400 border-slate-700' };
    default:
      return null;
  }
}

function WinnerBadge({
  prefix,
  summary,
  variant,
  locale,
  t,
}: {
  prefix?: string;
  summary: WinnerBannerSummary;
  variant: 'single' | 'primary' | 'secondary';
  locale: Locale;
  t: ReturnType<typeof useLocale>['t'];
}) {
  const ritSizeClass = locale === 'en' ? 'px-2 text-[10px]' : 'px-2.5 text-[11px]';
  const containerClass =
    variant === 'single'
      ? 'mt-0.5 flex max-w-[min(178px,100%)] items-center overflow-hidden whitespace-nowrap rounded-full border border-amber-400/60 bg-slate-950/90 px-2.5 py-0.5 text-[11px] font-bold text-amber-300 shadow-md'
      : variant === 'primary'
        ? `animate-rit-winner-pop flex max-w-full items-center overflow-hidden whitespace-nowrap rounded-full border border-amber-400/70 bg-slate-950/90 ${ritSizeClass} py-px font-bold leading-[14px] text-amber-300 shadow-md` // CHANGED
        : `animate-rit-winner-pop flex max-w-full items-center overflow-hidden whitespace-nowrap rounded-full border border-amber-400/70 bg-slate-950/90 ${ritSizeClass} py-px font-bold leading-[14px] text-amber-200 shadow-md`; // CHANGED

  const handRankClass =
    variant === 'secondary'
      ? 'shrink-0 font-extrabold text-amber-100'
      : 'shrink-0 font-extrabold text-amber-200';

  const formattedAmount = `${summary.isOddChipSplit ? t('winner.totalPrefix') : '+'}${formatCompactChipAmount(summary.amount)}`; // CHANGED

  if (summary.isSplitPot || summary.isMultiPotSplit) {
    const scopeLabel = summary.isMultiPotSplit ? t('winner.multiPot') : t('winner.split');
    return (
      <div className={containerClass}>
        <span className="shrink-0">{prefix ? `${prefix} ${scopeLabel}` : scopeLabel}</span>
        {summary.handNameZh && (
          <>
            <span className="shrink-0 opacity-75">&nbsp;·&nbsp;</span>
            <span className={handRankClass}>{summary.handNameZh}</span>
          </>
        )}
        <span className="shrink-0">&nbsp;{formattedAmount}</span>
      </div>
    );
  }

  return (
    <div className={containerClass}>
      {prefix && <span className="shrink-0">{prefix}&nbsp;·&nbsp;</span>}
      <span className="min-w-0 truncate">{summary.names}</span>
      {summary.handNameZh && (
        <>
          <span className="shrink-0 opacity-75">&nbsp;·&nbsp;</span>
          <span className={handRankClass}>{summary.handNameZh}</span>
        </>
      )}
      <span className="shrink-0">&nbsp;{formattedAmount}</span>
    </div>
  );
}

type EmoteVerticalPlacement = 'above' | 'above-bet' | 'below';
type EmoteHorizontalAlign = 'center' | 'left' | 'right';

function isEmoteActive(emote: ActiveEmote | undefined, now = Date.now()): emote is ActiveEmote {
  return Boolean(emote && emote.expiresAt > now && EMOTE_META_MAP[emote.emoteId]);
}

function getEmotePositionClass(
  vertical: EmoteVerticalPlacement,
  align: EmoteHorizontalAlign
): string {
  const verticalClass =
    vertical === 'below'
      ? 'top-full mt-1.5'
      : vertical === 'above-bet'
        ? 'bottom-full mb-8'
        : 'bottom-full mb-2';
  const horizontalClass =
    align === 'left'
      ? 'left-0'
      : align === 'right'
        ? 'right-0'
        : 'left-1/2 -translate-x-1/2';
  return `${verticalClass} ${horizontalClass}`;
}

function EmoteBubble({
  playerId,
  emote,
  locale,
  vertical = 'above',
  align = 'center',
  seatRole,
}: {
  playerId: string;
  emote: ActiveEmote | undefined;
  locale: Locale;
  vertical?: EmoteVerticalPlacement;
  align?: EmoteHorizontalAlign;
  seatRole: 'hero' | 'opponent';
}) {
  if (!isEmoteActive(emote)) return null;
  const meta = EMOTE_META_MAP[emote.emoteId];
  const positionClass = getEmotePositionClass(vertical, align);
  const animClass = vertical === 'below' ? 'animate-emote-pop-float-down' : 'animate-emote-pop-float';
  return (
    <div
      key={`${playerId}-${emote.expiresAt}`}
      data-testid="emote-bubble"
      data-player-id={playerId}
      data-seat-role={seatRole}
      data-placement={vertical}
      data-align={align}
      className={`pointer-events-none absolute z-40 ${positionClass}`}
    >
      <div
        className={`${animClass} whitespace-nowrap rounded-full border border-white/20 bg-slate-950/90 px-2 py-0.5 text-[10px] font-semibold text-white shadow-lg backdrop-blur-md`}
      >
        <span className="mr-0.5">{meta.emoji}</span>
        <span>{getEmoteLabel(meta.id, locale)}</span>
      </div>
    </div>
  );
}

const readMonotonicTime = () => performance.now(); // CHANGED

export function PlayerList() {
  const { locale, t } = useLocale();
  const gameState = useTableStore((s) => s.gameState);
  const dealSeq = useTableStore((s) => s.dealSeq);
  const localPlayerId = useTableStore((s) => s.localPlayerId);
  const mode = useTableStore((s) => s.mode);
  const checkedPlayerIds = useTableStore((s) => s.checkedPlayerIds) ?? [];
  const hostOffline = useTableStore((s) => s.hostOffline);
  const connectionPhase = useTableStore((s) => s.connectionPhase);
  const activeEmotes = useTableStore((s) => s.activeEmotes);
  const turnDeadlineAt = useTableStore((s) => s.turnDeadlineAt);
  const runItTwiceDeadlineAt = useTableStore((s) => s.runItTwiceDeadlineAt);
  const submitRunItTwiceVote = useTableStore((s) => s.submitRunItTwiceVote);
  const countdown = useTurnCountdown(turnDeadlineAt);
  const ritCountdown = useTurnCountdown( // CHANGED
    runItTwiceDeadlineAt, mode === 'guest' ? readMonotonicTime : Date.now, mode === 'guest'
  );
  const activeAllInVfx = useAllInTableVfx(gameState?.lastAction, gameState?.handNumber);
  const choreography = useTableChoreography(gameState, mode, dealSeq, localPlayerId);
  const { completeRiverFlip } = choreography; // CHANGED
  const handNumber = gameState?.handNumber;
  const finishPrimaryRiver = useCallback(() => {
    if (handNumber !== undefined) completeRiverFlip?.('primary', handNumber, dealSeq);
  }, [completeRiverFlip, handNumber, dealSeq]);
  const finishSecondRiver = useCallback(() => {
    if (handNumber !== undefined) completeRiverFlip?.('second', handNumber, dealSeq);
  }, [completeRiverFlip, handNumber, dealSeq]);

  const feltRef = useRef<HTMLDivElement | null>(null); // CHANGED
  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const potRef = useRef<HTMLDivElement | null>(null);
  const targetRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const seatRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [dealDeltas, setDealDeltas] = useState<Record<string, { x: number; y: number }>>({});
  const [awardCoords, setAwardCoords] = useState<{
    originX: number;
    originY: number;
    deltas: Record<string, { dx: number; dy: number }>;
  } | null>(null);

  const registerTargetRef = (key: string) => (el: HTMLDivElement | null) => {
    if (el) {
      targetRefs.current.set(key, el);
    } else {
      targetRefs.current.delete(key);
    }
  };

  const registerSeatRef = (playerId: string) => (el: HTMLDivElement | null) => {
    if (el) {
      seatRefs.current.set(playerId, el);
    } else {
      seatRefs.current.delete(playerId);
    }
  };

  useLayoutEffect(() => {
    const feltEl = feltRef.current; // CHANGED
    if (!feltEl) return;
    const measure = () => {
      const feltRect = feltEl.getBoundingClientRect();
      if (feltRect.width === 0 && feltRect.height === 0) return;
      const originX = feltRect.left + feltRect.width / 2;
      const originY = feltRect.top + feltRect.height * 0.34;

      const nextDeltas: Record<string, { x: number; y: number }> = {};
      for (const [key, el] of targetRefs.current.entries()) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        nextDeltas[key] = {
          x: Math.round(originX - (r.left + r.width / 2)),
          y: Math.round(originY - (r.top + r.height / 2)),
        };
      }
      setDealDeltas(nextDeltas);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(feltEl);
    return () => observer?.disconnect();
  }, [gameState, choreography.dealtHoleKeys]);

  useLayoutEffect(() => {
    if (!choreography.potAwardKey || choreography.potAwardTargets.length === 0) {
      setAwardCoords(null);
      return;
    }

    const containerEl = tableContainerRef.current;
    const potEl = potRef.current;
    const containerRect = containerEl?.getBoundingClientRect();
    const potRect = potEl?.getBoundingClientRect();

    const hasMeasuredPot = Boolean(
      containerRect &&
        potRect &&
        containerRect.width > 0 &&
        potRect.width > 0 &&
        potRect.height > 0
    );

    const originX = hasMeasuredPot
      ? potRect!.left + potRect!.width / 2 - containerRect!.left
      : 180;
    const originY = hasMeasuredPot
      ? potRect!.top + potRect!.height / 2 - containerRect!.top
      : 180;

    const deltas: Record<string, { dx: number; dy: number }> = {};
    for (const target of choreography.potAwardTargets) {
      const seatEl = seatRefs.current.get(target.playerId);
      const seatRect = seatEl?.getBoundingClientRect();
      if (hasMeasuredPot && seatRect && seatRect.width > 0 && seatRect.height > 0) {
        const targetX = seatRect.left + seatRect.width / 2 - containerRect!.left;
        const targetY = seatRect.top + seatRect.height / 2 - containerRect!.top;
        deltas[target.playerId] = {
          dx: Math.round(targetX - originX),
          dy: Math.round(targetY - originY),
        };
      } else {
        deltas[target.playerId] = {
          dx: 0,
          dy: target.playerId === localPlayerId ? 120 : -80,
        };
      }
    }

    setAwardCoords({ originX, originY, deltas });
  }, [choreography.potAwardKey, choreography.potAwardTargets, localPlayerId]);

  const getDealOriginStyle = (
    key: string,
    fallbackX: number,
    fallbackY: number
  ): CSSProperties => {
    const delta = dealDeltas[key];
    return {
      '--deal-from-x': `${delta ? delta.x : fallbackX}px`,
      '--deal-from-y': `${delta ? delta.y : fallbackY}px`,
    } as CSSProperties;
  };

  if (!gameState) {
    const statusMessage = hostOffline
      ? t('table.hostOffline')
      : mode === 'guest'
        ? connectionPhase === 'waiting_for_host'
          ? t('table.connectingSync')
          : connectionPhase === 'error'
            ? t('table.connectingFailed')
            : t('table.connectingRelay')
        : t('table.initializing');
    const isConnecting = mode === 'guest' && !hostOffline && connectionPhase !== 'error';

    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-slate-950 px-5 text-center">
        {isConnecting && (
          <div
            aria-hidden="true"
            className="h-6 w-6 animate-spin rounded-full border-2 border-emerald-400/25 border-t-emerald-400"
          />
        )}
        <p className="text-sm font-medium text-slate-200">{statusMessage}</p>
        {isConnecting && <ConnectionProgress />}
      </div>
    );
  }

  const sortedPlayers = [...gameState.players].sort((a, b) => a.seatIndex - b.seatIndex);
  const heroIdx = Math.max(
    0,
    sortedPlayers.findIndex((p) => p.id === localPlayerId)
  );
  const rotated = [
    ...sortedPlayers.slice(heroIdx),
    ...sortedPlayers.slice(0, heroIdx),
  ];

  const hero = rotated[0] ?? null;
  const opponents = rotated.slice(1);
  const positions = OPPONENT_LAYOUTS[opponents.length] ?? OPPONENT_LAYOUTS[8];

  const totalPot = gameState.pots.reduce((sum, pot) => sum + pot.amount, 0);
  const sidePotCount = Math.max(0, gameState.pots.length - 1);
  const showdown = gameState.showdownResult;
  const secondShowdown = gameState.secondShowdownResult;
  const isRunItTwice = gameState.secondBoard !== null;
  const sharedPrefixCount = isRunItTwice
    ? getSharedPrefixCount(gameState.communityCards, gameState.secondBoard)
    : 0;
  const primaryCardSize = isRunItTwice ? 'rit' : 'sm'; // CHANGED
  const hasRabbitCards = !isRunItTwice && gameState.rabbitCards.length > 0;
  const isShortDeck = gameState.config.variant === 'short_deck';
  const squidEnabled = gameState.config.squidGameEnabled;
  const squidPlayers = squidEnabled ? getDisplayedSquidPlayers(gameState, dealSeq, choreography) : []; // CHANGED
  const heroSquid = squidPlayers.find((player) => player.id === hero?.id); // CHANGED
  const zeroSquidCount = squidPlayers.filter((p) => isSquidAlivePlayer(p) && p.squidCount === 0).length; // CHANGED
  const squidSettlement =
    squidEnabled && (gameState.phase !== 'showdown' || choreography.settlementRevealed)
      ? gameState.lastSquidSettlement
      : null;

  const isSettlementRevealed =
    gameState.phase !== 'showdown' || choreography.settlementRevealed;

  const isSeatEliminated = (player: PlayerState) =>
    isPlayerEliminated(player, gameState.phase) &&
    (isSettlementRevealed || (player.totalCommitted === 0 && player.holeCardCount === 0));

  const getEffectiveSeatStatus = (player: PlayerState) => {
    if (
      !isSettlementRevealed &&
      player.status === 'busted' &&
      (player.totalCommitted > 0 || player.holeCardCount > 0)
    ) {
      return getCompactStatus({ ...player, status: 'all_in' }, t);
    }
    return getCompactStatus(player, t);
  };

  // Build compact winner summary for the center banner at showdown
  const isBoard1WinnerRevealed =
    gameState.phase === 'showdown' &&
    (isRunItTwice ? choreography.board1WinnerRevealed : isSettlementRevealed);
  const isBoard2WinnerRevealed =
    gameState.phase === 'showdown' && isRunItTwice && choreography.board2WinnerRevealed;

  const showdownHighlights = computeShowdownHighlights({
    phase: gameState.phase,
    isRunItTwice,
    showdownResult: showdown,
    secondShowdownResult: secondShowdown,
    isBoard1WinnerRevealed,
    isBoard2WinnerRevealed,
  });

  const winnerBanner = isBoard1WinnerRevealed
    ? buildWinnerSummary(showdown, gameState.players, locale)
    : null;
  const secondWinnerBanner = isBoard2WinnerRevealed
    ? buildWinnerSummary(secondShowdown, gameState.players, locale)
    : null;

  const ritPrompt = gameState.runItTwicePrompt;
  const showRitModal = Boolean(
    ritPrompt &&
      ritPrompt.resolvedRuns === undefined &&
      ritPrompt.eligiblePlayerIds.includes(localPlayerId) &&
      ritPrompt.votes[localPlayerId] === undefined
  );

  const heroIsTurn = Boolean(hero && gameState.activePlayerId === hero.id);
  const heroPayout = hero ? getPlayerPayout(gameState, hero.id) : 0;
  const heroIsWinner = isSettlementRevealed && heroPayout > 0;
  const heroEliminated = Boolean(hero && isSeatEliminated(hero));
  const heroNewlyEliminated = Boolean(hero && choreography.newlyEliminatedIds.has(hero.id));
  const heroStatus = hero && !heroEliminated ? getEffectiveSeatStatus(hero) : null;
  const checkedSet = new Set(checkedPlayerIds);
  const heroShowCheckBadge = Boolean(
    hero &&
      !heroIsWinner &&
      !heroEliminated &&
      !heroStatus &&
      hero.status === 'active' &&
      checkedSet.has(hero.id)
  );
  const handActive = gameState.phase !== 'waiting' && gameState.phase !== 'showdown';

  const allInActor = activeAllInVfx
    ? gameState.players.find((p) => p.id === activeAllInVfx.playerId) ?? null
    : null;
  let allInOrigin = { left: 50, top: 92 };
  if (allInActor && allInActor.id !== hero?.id) {
    const oppIdx = opponents.findIndex((p) => p.id === allInActor.id);
    if (oppIdx >= 0) {
      const oppPos = positions[oppIdx] ?? positions[positions.length - 1];
      allInOrigin = { left: oppPos.left, top: oppPos.top };
    }
  }

  return (
    <div className="relative flex min-h-0 flex-1 w-full items-center justify-center overflow-hidden bg-slate-950 px-2 py-1.5">
      {/* Vertical Oval Casino Table */}
      <div
        ref={tableContainerRef}
        className="relative h-full min-h-[300px] w-full max-w-[396px]"
      >
        {/* Outer Leather/Mahogany Rail */}
        <div
          className={`h-full w-full rounded-[116px] border border-amber-900/40 bg-gradient-to-b from-stone-800 via-neutral-900 to-stone-950 p-[7px] shadow-[0_10px_28px_rgba(0,0,0,0.8),inset_0_1px_1px_rgba(255,255,255,0.12)] ${
            activeAllInVfx ? 'animate-table-rail-allin' : ''
          }`}
        >
          {/* Inner Golden-Emerald Trim */}
          <div className="h-full w-full rounded-[109px] border border-amber-400/25 p-[2.5px]">
            {/* Deep Emerald Casino Felt. CHANGED: Observe table size for deal origins. */}
            <div
              ref={feltRef}
              className="relative h-full w-full overflow-hidden rounded-[106px]"
              style={{
                background:
                  'radial-gradient(ellipse at 50% 45%, #136047 0%, #0d4a36 48%, #072d20 82%, #041b13 100%)',
              }}
            >
              {/* Subtle Inner Felt Betting Line */}
              <div className="pointer-events-none absolute inset-4 rounded-[92px] border border-emerald-200/10" />

              {/* Center Felt: Watermark + Phase + Pot + 5 Community Cards + Showdown Banner */}
              <div
                className={`pointer-events-none absolute left-1/2 z-10 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1 ${
                  isRunItTwice ? 'top-[40%] w-[228px] max-w-[calc(100%-16px)]' : 'top-[48%] w-[184px]' // CHANGED
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <span className="text-[8px] font-bold uppercase tracking-[0.14em] text-emerald-200/35">
                    {isShortDeck ? t('table.watermarkShortDeck') : t('table.watermarkStandard')}
                  </span>
                  <span className="rounded bg-slate-950/50 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-200/90">
                    {getPhaseLabel(gameState.phase, locale)}
                  </span>
                </div>

                {/* High-Contrast Pot Chip Stack */}
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  <div
                    ref={potRef}
                    className={
                      choreography.potAwarded && isSettlementRevealed
                        ? 'scale-90 opacity-25 transition-all duration-300'
                        : 'transition-all duration-200'
                    }
                  >
                    <ChipStack amount={totalPot} variant="pot" />
                  </div>
                  {sidePotCount > 0 && (
                    <span className="rounded-full border border-amber-400/35 bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200">
                      {t('table.sidePot', { count: sidePotCount })}
                    </span>
                  )}
                </div>

                {/* Community Cards: Single Board (+ Rabbit Hunt) or Run It Twice Dual Board */}
                <div className="flex flex-col items-center gap-1">{/* CHANGED: Keep Board 1 in the same slot. */}
                  <div className="flex flex-col items-center gap-0.5">
                    {isRunItTwice && (
                      <span className="text-[9px] font-semibold tracking-wider text-emerald-100/85">
                        {t('winner.board1Label')}
                      </span>
                    )}
                    <div
                      data-testid="rit-board-1"
                      className={`flex items-center justify-center ${isRunItTwice ? 'gap-[2px]' : 'gap-[3px]'}`}
                    >
                      {[0, 1, 2, 3, 4].map((idx) => {
                        const liveCard = gameState.communityCards[idx];
                        if (liveCard) {
                          const slotState = choreography.communitySlots[idx] ?? 'faceup';
                          const cardVisual =
                            slotState === 'faceup'
                              ? getCommunityCardVisualState(
                                  liveCard,
                                  showdownHighlights.board1Active,
                                  showdownHighlights.board1WinningKeys
                                )
                              : { highlighted: false, dimmed: false };
                          return (
                            <div
                              key={`cc-wrap-${idx}`}
                              ref={registerTargetRef(`b1-${idx}`)}
                              className={cardVisual.highlighted ? 'relative z-10' : undefined}
                            >
                              {slotState === 'empty' ? (
                                <CardView card={null} size={primaryCardSize} />
                              ) : (
                                <div
                                  key={`${gameState.handNumber}-cc-${idx}`}
                                  style={getDealOriginStyle(`b1-${idx}`, (2 - idx) * 10, -26)}
                                  className="animate-community-slide-in"
                                >
                                  <FlippableCard
                                    card={liveCard}
                                    size={primaryCardSize}
                                    faceUp={slotState === 'faceup'}
                                    isRiver={idx === 4}
                                    onFlipComplete={idx === 4 && choreography.riverSettled ? finishPrimaryRiver : undefined} // CHANGED
                                    settledHighlight={
                                      idx === 4 &&
                                      choreography.riverSettled &&
                                      slotState === 'faceup'
                                    }
                                    highlighted={cardVisual.highlighted}
                                    dimmed={cardVisual.dimmed}
                                  />
                                </div>
                              )}
                            </div>
                          );
                        }
                        const rabbitIdx = idx - gameState.communityCards.length;
                        const rabbitCard =
                          hasRabbitCards && rabbitIdx >= 0
                            ? gameState.rabbitCards[rabbitIdx]
                            : undefined;
                        if (rabbitCard) {
                          return (
                            <div
                              key={idx}
                              className="rounded-[5px] border border-dashed border-cyan-400/70 bg-emerald-950/35 p-[1px] opacity-90"
                            >
                              <CardView card={rabbitCard} size={primaryCardSize} />
                            </div>
                          );
                        }
                        return (
                          <div key={`cc-empty-${idx}`} ref={registerTargetRef(`b1-${idx}`)}>
                            <CardView card={null} size={primaryCardSize} />
                          </div>
                        );
                      })}
                    </div>
                    {hasRabbitCards && (
                      <span className="rounded-full border border-cyan-400/40 bg-slate-950/75 px-1.5 py-[1px] text-[8px] font-semibold text-cyan-200">
                        🐰 {t('table.rabbitHunt')}
                      </span>
                    )}
                  </div>
                  {isRunItTwice && (
                    <div className="flex flex-col items-center gap-0.5">
                      <span className="text-[9px] font-semibold tracking-wider text-amber-200/90">
                        {t('winner.board2Label')}
                      </span>
                      <div data-testid="rit-board-2" className="flex items-center justify-center gap-[2px]">
                        {[0, 1, 2, 3, 4].map((idx) => {
                          const liveCard = gameState.secondBoard?.[idx];
                          const isSharedPrefix = idx < sharedPrefixCount;
                          const slotState = isSharedPrefix
                            ? 'faceup'
                            : (choreography.secondCommunitySlots[idx] ?? 'faceup');
                          const b2Visual =
                            liveCard && slotState === 'faceup'
                              ? isSharedPrefix
                                ? showdownHighlights.board2Active
                                  ? getCommunityCardVisualState(
                                      liveCard,
                                      true,
                                      showdownHighlights.board2WinningKeys
                                    )
                                  : { highlighted: false, dimmed: true }
                                : getCommunityCardVisualState(
                                    liveCard,
                                    showdownHighlights.board2Active,
                                    showdownHighlights.board2WinningKeys
                                  )
                              : { highlighted: false, dimmed: false };
                          return (
                            <div
                              key={`b2-${idx}`}
                              ref={registerTargetRef(`b2-${idx}`)}
                              className={b2Visual.highlighted ? 'relative z-10' : undefined}
                            >
                              {liveCard && slotState !== 'empty' ? (
                                isSharedPrefix ? (
                                  <FlippableCard
                                    card={liveCard}
                                    size="rit"
                                    faceUp={true}
                                    highlighted={b2Visual.highlighted}
                                    dimmed={b2Visual.dimmed}
                                  />
                                ) : (
                                  <div
                                    key={`${gameState.handNumber}-b2-${idx}`}
                                    style={getDealOriginStyle(`b2-${idx}`, (2 - idx) * 10, -56)}
                                    className="animate-community-slide-in"
                                  >
                                    <FlippableCard
                                      card={liveCard}
                                      size="rit"
                                      faceUp={slotState === 'faceup'}
                                      isRiver={idx === 4}
                                      onFlipComplete={idx === 4 && choreography.secondRiverSettled ? finishSecondRiver : undefined} // CHANGED
                                      settledHighlight={
                                        idx === 4 &&
                                        choreography.secondRiverSettled &&
                                        slotState === 'faceup'
                                      }
                                      highlighted={b2Visual.highlighted}
                                      dimmed={b2Visual.dimmed}
                                    />
                                  </div>
                                )
                              ) : (
                                <CardView card={null} size="rit" />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Showdown Winner Banner */}
                {isRunItTwice && (winnerBanner || secondWinnerBanner) ? (
                  <div className="mt-0.5 flex max-w-[min(216px,100%)] flex-col items-center gap-0.5">{/* CHANGED */}
                    {winnerBanner && (
                      <WinnerBadge
                        prefix={t('winner.board1Prefix')}
                        summary={winnerBanner}
                        variant="primary"
                        locale={locale}
                        t={t}
                      />
                    )}
                    {secondWinnerBanner && (
                      <WinnerBadge
                        prefix={t('winner.board2Prefix')}
                        summary={secondWinnerBanner}
                        variant="secondary"
                        locale={locale}
                        t={t}
                      />
                    )}
                  </div>
                ) : winnerBanner ? (
                  <WinnerBadge summary={winnerBanner} variant="single" locale={locale} t={t} />
                ) : null}

                {/* Squid Game Settlement Line */}
                {squidSettlement && (
                  <div className="max-w-[178px] truncate rounded-full border border-emerald-400/45 bg-emerald-950/90 px-2.5 py-0.5 text-center text-[9px] font-bold text-amber-200 shadow-md">
                    {t('table.squidPaid', {
                      name: squidSettlement.loserName,
                      amount: squidSettlement.totalPaid.toLocaleString('en-US'),
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Wrap-around Opponent Seats */}
        {opponents.map((player, idx) => {
          const squidPlayer = squidPlayers.find((p) => p.id === player.id); // CHANGED
          const pos = positions[idx] ?? positions[positions.length - 1];
          const isActiveTurn = gameState.activePlayerId === player.id;
          const isFolded = player.status === 'folded';
          const isEliminated = isSeatEliminated(player);
          const isNewlyEliminated = choreography.newlyEliminatedIds.has(player.id);
          const isDimmed = isFolded || isEliminated || player.status === 'sitting_out';
          const payout = getPlayerPayout(gameState, player.id);
          const isWinner = isSettlementRevealed && payout > 0;
          const statusBadge = isEliminated ? null : getEffectiveSeatStatus(player);
          const showCheckBadge =
            !isWinner &&
            !isEliminated &&
            !statusBadge &&
            player.status === 'active' &&
            checkedSet.has(player.id);
          const displayStack = getDisplayStack(player, gameState, isSettlementRevealed);
          const showHoleCards = player.holeCards !== null;
          const showCardBacks = !showHoleCards && player.holeCardCount > 0;

          const opponentEmote = activeEmotes[player.id];
          const opponentHasActiveEmote = isEmoteActive(opponentEmote);
          const opponentEmoteVertical: EmoteVerticalPlacement = pos.top <= 20 ? 'below' : 'above';
          const opponentEmoteAlign: EmoteHorizontalAlign =
            pos.left <= 20 ? 'left' : pos.left >= 80 ? 'right' : 'center';

          return (
            <div
              key={player.id}
              style={{ left: `${pos.left}%`, top: `${pos.top}%` }}
              className={`absolute ${opponentHasActiveEmote ? 'z-40' : 'z-20'} -translate-x-1/2 -translate-y-1/2`}
            >
              {/* Opponent Seat Pill */}
              <div
                ref={registerSeatRef(player.id)}
                className={`seat-elim-transition relative w-[78px] rounded-xl border px-1.5 py-1 backdrop-blur-md transition-[filter,opacity,border-color,background-color] duration-200 motion-reduce:transition-none ${
                  isNewlyEliminated ? 'animate-seat-elim-pulse ' : ''
                }${
                  isEliminated
                    ? 'border-[#FF3B30]/45 bg-slate-950/75 opacity-65 grayscale-[75%]'
                    : isWinner
                      ? 'border-amber-400 bg-amber-950/80 shadow-[0_0_12px_rgba(251,191,36,0.45)]'
                      : player.status === 'all_in' && handActive
                        ? 'animate-seat-allin-pulse border-amber-400/90 bg-slate-900/95'
                        : isActiveTurn
                          ? 'border-emerald-400 bg-slate-900/95 ring-2 ring-emerald-400/50 shadow-[0_0_12px_rgba(16,185,129,0.4)]'
                          : isDimmed
                            ? isRunItTwice && isFolded
                              ? 'border-slate-700/60 bg-slate-950/60 opacity-40 grayscale-[50%]'
                              : 'border-slate-700/70 bg-slate-950/70 opacity-65'
                            : 'border-slate-700/90 bg-slate-950/85 shadow-md'
                }`}
              >
                {/* Clipped Crimson Diagonal Slash for Newly Eliminated Seat */}
                {isNewlyEliminated && (
                  <div
                    key={`elim-slash-${player.id}`}
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 z-20 overflow-hidden rounded-xl"
                  >
                    <div
                      className="animate-elim-crimson-slash absolute -left-1/2 top-1/2 h-[2.5px] w-[200%] -translate-y-1/2"
                      style={{
                        background:
                          'linear-gradient(90deg, transparent 0%, rgba(255,59,48,0.95) 50%, transparent 100%)',
                        boxShadow: '0 0 8px rgba(255, 59, 48, 0.85)',
                      }}
                    />
                  </div>
                )}
                {/* Role Chip (D / SB / BB) */}
                {(player.isDealer || player.isSmallBlind || player.isBigBlind) && (
                  <div className="absolute -right-1.5 -top-1.5 z-10 flex items-center gap-0.5">
                    {player.isDealer && <TableRoleChip role="D" />}
                    {player.isSmallBlind && <TableRoleChip role="SB" />}
                    {player.isBigBlind && <TableRoleChip role="BB" />}
                  </div>
                )}

                {/* Name + Squid Badge + AI Tag */}
                <div className="flex items-center justify-between gap-0.5">
                  <span
                    title={player.name}
                    className="min-w-0 truncate text-[10px] font-semibold text-slate-100"
                  >
                    {player.name}
                  </span>
                  {squidPlayer && squidPlayer.squidCount > 0 ? ( // CHANGED
                    <SquidToken
                      size="sm"
                      count={squidPlayer.squidCount} // CHANGED
                      title={t('table.squidHasTitle', { count: squidPlayer.squidCount })} // CHANGED
                    />
                  ) : squidPlayer && // CHANGED
                    squidPlayer.squidCount === 0 && // CHANGED
                    isSquidAlivePlayer(squidPlayer) && // CHANGED
                    zeroSquidCount <= 2 ? (
                    <span
                      title={t('table.squidDangerTitle')}
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                    />
                  ) : null}
                  {player.isBot && (
                    <span className="shrink-0 rounded bg-slate-800 px-1 text-[8px] font-medium text-slate-400">
                      AI
                    </span>
                  )}
                </div>

                {/* Stack + Cards Row. CHANGED: Reserve one anchor for each card. */}
                <div className="mt-0.5 flex items-center justify-between gap-1">
                  <span className="font-mono text-[10px] font-bold tabular-nums text-emerald-300">
                    {displayStack.toLocaleString('en-US')}
                  </span>

                  <div className="flex shrink-0 items-center gap-[1.5px]">
                    {(showHoleCards || showCardBacks) && ([0, 1] as const).map((cardIdx) => {
                      const slotKey = `${player.id}:${cardIdx}`;
                      const isDealt =
                        !choreography.isDealingHoleCards ||
                        choreography.dealtHoleKeys.has(slotKey);
                      return (
                        <div
                          key={slotKey}
                          ref={registerTargetRef(slotKey)}
                          className="opponent-hole-card-slot"
                        >
                          {isDealt && (
                            <div
                              key={gameState.handNumber}
                              style={
                                choreography.isDealingHoleCards
                                  ? getDealOriginStyle(
                                      slotKey,
                                      Math.round((50 - pos.left) * 2.4),
                                      Math.round((38 - pos.top) * 2.4)
                                    )
                                  : undefined
                              }
                              className={
                                choreography.isDealingHoleCards
                                  ? 'animate-deal-card-fly'
                                  : undefined
                              }
                            >
                              {(() => {
                                const holeCard = player.holeCards?.[cardIdx] ?? null;
                                const holeVisual =
                                  showHoleCards && holeCard
                                    ? getHoleCardVisualState(holeCard, player.id, showdownHighlights)
                                    : { highlighted: false, dimmed: isFolded };
                                return (
                                  <CardView
                                    card={holeCard}
                                    hidden={showCardBacks}
                                    size="xs"
                                    highlighted={holeVisual.highlighted}
                                    dimmed={holeVisual.dimmed}
                                  />
                                );
                              })()}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Status / Winner Payout / 出局 Stamp Badge */}
                {isWinner ? (
                  <div className="mt-0.5 truncate rounded bg-amber-400/20 px-1 text-center font-mono text-[9px] font-bold text-amber-300">
                    +{payout.toLocaleString('en-US')}
                  </div>
                ) : isEliminated ? (
                  <div
                    className={`mt-0.5 -rotate-[4deg] truncate rounded border border-[#FF3B30]/80 bg-slate-950/90 px-1 py-[0.5px] text-center text-[8px] font-bold tracking-[0.12em] text-[#FF3B30] ${
                      isNewlyEliminated ? 'animate-elim-stamp-in' : ''
                    }`}
                  >
                    {t('table.eliminated')}
                  </div>
                ) : statusBadge ? (
                  <div
                    className={`mt-0.5 truncate rounded border px-1 text-center text-[8px] font-semibold ${statusBadge.className}`}
                  >
                    {statusBadge.label}
                  </div>
                ) : showCheckBadge ? (
                  <div
                    data-testid="seat-check-badge"
                    data-player-id={player.id}
                    className="mt-0.5 truncate rounded border border-sky-400/40 bg-sky-500/15 px-1 text-center text-[8px] font-semibold text-sky-200"
                  >
                    {t('action.check')}
                  </div>
                ) : null}

                {/* Active P2P Countdown Bar */}
                {countdown && isActiveTurn && (
                  <div
                    role="progressbar"
                    aria-label={t('table.countdownAria', { name: player.name })}
                    aria-valuemin={0}
                    aria-valuemax={25}
                    aria-valuenow={countdown.remainingSec}
                    className="mt-1 h-[3px] w-full overflow-hidden rounded-full bg-slate-800/90"
                  >
                    <div
                      style={{ width: `${countdown.progressPct}%` }}
                      className={`h-full transition-[width] duration-100 ease-linear ${countdown.barColorClass}`}
                    />
                  </div>
                )}
              </div>

              {/* In-Table Bet Chip pushed inward */}
              {player.currentBet > 0 && (
                <div
                  style={{
                    transform: `translate(calc(-50% + ${pos.betOffsetX}px), calc(-50% + ${pos.betOffsetY}px))`,
                  }}
                  className="pointer-events-none absolute left-1/2 top-1/2 z-30"
                >
                  <div
                    key={`${gameState.handNumber}-${gameState.phase}-${player.id}-${player.currentBet}`}
                    style={
                      {
                        '--push-from-x': `${-pos.betOffsetX}px`,
                        '--push-from-y': `${-pos.betOffsetY}px`,
                      } as CSSProperties
                    }
                    className="animate-chip-push-out relative"
                  >
                    <span
                      aria-hidden="true"
                      className="animate-chip-push-ring pointer-events-none absolute -inset-0.5 rounded-full border border-amber-300/60 shadow-[0_0_8px_rgba(16,185,129,0.45)]"
                    />
                    <ChipStack amount={player.currentBet} variant="bet" />
                  </div>
                </div>
              )}

              <EmoteBubble
                playerId={player.id}
                emote={opponentEmote}
                locale={locale}
                vertical={opponentEmoteVertical}
                align={opponentEmoteAlign}
                seatRole="opponent"
              />
            </div>
          );
        })}

        {/* Hero Seat at 6 o'clock Rail Edge */}
        {hero && (() => {
          const heroEmote = activeEmotes[hero.id];
          const heroHasActiveEmote = isEmoteActive(heroEmote);
          const heroEmoteVertical: EmoteVerticalPlacement =
            hero.currentBet > 0 ? 'above-bet' : 'above';
          return (
          <div
            className={`absolute bottom-1 left-1/2 ${heroHasActiveEmote ? 'z-40' : 'z-20'} -translate-x-1/2`}
          >
            {/* Hero's In-Table Bet Chip pushed onto lower felt */}
            {hero.currentBet > 0 && (
              <div className="pointer-events-none absolute -top-6 left-1/2 z-30 -translate-x-1/2">
                <div
                  key={`${gameState.handNumber}-${gameState.phase}-${hero.id}-${hero.currentBet}`}
                  style={
                    {
                      '--push-from-x': '0px',
                      '--push-from-y': '34px',
                    } as CSSProperties
                  }
                  className="animate-chip-push-out relative"
                >
                  <span
                    aria-hidden="true"
                    className="animate-chip-push-ring pointer-events-none absolute -inset-0.5 rounded-full border border-amber-300/60 shadow-[0_0_8px_rgba(16,185,129,0.45)]"
                  />
                  <ChipStack amount={hero.currentBet} variant="bet" />
                </div>
              </div>
            )}

            <div
              ref={registerSeatRef(hero.id)}
              className={`seat-elim-transition relative flex items-center gap-1.5 rounded-full border px-3 py-1 backdrop-blur-md transition-[filter,opacity,border-color,background-color] duration-200 motion-reduce:transition-none ${
                heroNewlyEliminated ? 'animate-seat-elim-pulse ' : ''
              }${
                heroEliminated
                  ? 'border-[#FF3B30]/50 bg-slate-950/80 opacity-70 grayscale-[75%]'
                  : heroIsWinner
                    ? 'border-amber-400 bg-amber-950/85 shadow-[0_0_14px_rgba(251,191,36,0.45)]'
                    : hero.status === 'all_in' && handActive
                      ? 'animate-seat-allin-pulse border-amber-400/90 bg-slate-900/95'
                      : heroIsTurn
                        ? 'border-emerald-400 bg-slate-900/95 ring-2 ring-emerald-400/50 shadow-[0_0_12px_rgba(16,185,129,0.45)]'
                        : isRunItTwice && hero.status === 'folded'
                          ? 'border-slate-700/60 bg-slate-950/70 opacity-45 grayscale-[50%]'
                          : 'border-slate-700/90 bg-slate-950/90 shadow-lg'
              }`}
            >
              {heroNewlyEliminated && (
                <div
                  key={`elim-slash-${hero.id}`}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-20 overflow-hidden rounded-full"
                >
                  <div
                    className="animate-elim-crimson-slash absolute -left-1/2 top-1/2 h-[2.5px] w-[200%] -translate-y-1/2"
                    style={{
                      background:
                        'linear-gradient(90deg, transparent 0%, rgba(255,59,48,0.95) 50%, transparent 100%)',
                      boxShadow: '0 0 8px rgba(255, 59, 48, 0.85)',
                    }}
                  />
                </div>
              )}
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                {t('common.you')}
              </span>
              <span className="max-w-[72px] truncate text-[11px] font-semibold text-slate-100">
                {hero.name}
              </span>

              {heroSquid && heroSquid.squidCount > 0 ? ( // CHANGED
                <SquidToken
                  size="md"
                  count={heroSquid.squidCount} // CHANGED
                  title={t('table.squidHeroHasTitle', { count: heroSquid.squidCount })} // CHANGED
                />
              ) : heroSquid && // CHANGED
                heroSquid.squidCount === 0 && // CHANGED
                isSquidAlivePlayer(heroSquid) && // CHANGED
                zeroSquidCount <= 2 ? (
                <span
                  title={t('table.squidHeroDangerTitle')}
                  className="h-2 w-2 shrink-0 rounded-full bg-amber-400"
                />
              ) : null}

              <span className="font-mono text-[11px] font-bold tabular-nums text-amber-300">
                {getDisplayStack(hero, gameState, isSettlementRevealed).toLocaleString('en-US')}
              </span>

              {(hero.isDealer || hero.isSmallBlind || hero.isBigBlind) && (
                <div className="flex items-center gap-0.5">
                  {hero.isDealer && <TableRoleChip role="D" />}
                  {hero.isSmallBlind && <TableRoleChip role="SB" />}
                  {hero.isBigBlind && <TableRoleChip role="BB" />}
                </div>
              )}

              {heroIsWinner ? (
                <span className="font-mono text-[10px] font-bold text-amber-300">
                  +{heroPayout.toLocaleString('en-US')}
                </span>
              ) : heroEliminated ? (
                <span
                  className={`-rotate-[4deg] rounded border border-[#FF3B30]/80 bg-slate-950/90 px-1.5 py-[0.5px] text-[9px] font-bold tracking-[0.1em] text-[#FF3B30] ${
                    heroNewlyEliminated ? 'animate-elim-stamp-in' : ''
                  }`}
                >
                  {t('table.eliminated')}
                </span>
              ) : heroStatus ? (
                <span
                  className={`rounded border px-1 text-[9px] font-semibold ${heroStatus.className}`}
                >
                  {heroStatus.label}
                </span>
              ) : heroShowCheckBadge ? (
                  <span
                    data-testid="seat-check-badge"
                    data-player-id={hero.id}
                    className="rounded border border-sky-400/40 bg-sky-500/15 px-1 text-[9px] font-semibold text-sky-200"
                  >
                    {t('action.check')}
                  </span>
                ) : null}
            </div>

            <EmoteBubble
              playerId={hero.id}
              emote={heroEmote}
              locale={locale}
              vertical={heroEmoteVertical}
              align="center"
              seatRole="hero"
            />
          </div>
          );
        })()}

        {/* Non-blocking 1.4-second All-in Table VFX */}
        {activeAllInVfx && allInActor && (
          <AllInTableVfxOverlay
            vfxKey={activeAllInVfx.key}
            playerName={allInActor.name}
            amount={activeAllInVfx.amount}
            originLeftPct={allInOrigin.left}
            originTopPct={allInOrigin.top}
          />
        )}

        {/* Non-blocking Pot-to-Winner 3D Clay Chip Flight */}
        {choreography.potAwardKey &&
          choreography.potAwardTargets.length > 0 &&
          awardCoords &&
          choreography.potAwardTargets.map((target) => {
            const delta = awardCoords.deltas[target.playerId] ?? { dx: 0, dy: -80 };
            return (
              <div
                key={`${choreography.potAwardKey}-${target.playerId}`}
                aria-hidden="true"
                style={{
                  left: `${awardCoords.originX}px`,
                  top: `${awardCoords.originY}px`,
                  transform: 'translate(-50%, -50%)',
                }}
                className="pointer-events-none absolute z-30"
              >
                <div
                  style={
                    {
                      '--award-to-x': `${delta.dx}px`,
                      '--award-to-y': `${delta.dy}px`,
                      animationDelay: `${target.delayMs}ms`,
                    } as CSSProperties
                  }
                  className="animate-pot-chip-fly"
                >
                  <AwardChipStack amount={target.amount} />
                </div>
              </div>
            );
          })}
        {/* Top Frosted-Glass KO Banner (positioned in non-overlapping felt safe zone) */}
        {choreography.eliminationBanner && (
          <div
            key={choreography.eliminationBanner.key}
            data-testid="elimination-banner"
            aria-hidden="true"
            className="animate-elim-ko-banner pointer-events-none absolute left-1/2 top-[18%] z-40 flex max-w-[144px] -translate-x-1/2 items-center gap-1.5 overflow-hidden rounded-full border border-white/15 bg-slate-950/85 py-1 pl-2 pr-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.6)] backdrop-blur-md"
          >
            <span className="h-3 w-[2.5px] shrink-0 rounded-full bg-[#FF3B30]" />
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#FF3B30] shadow-[0_0_6px_rgba(255,59,48,0.85)]" />
            <span className="min-w-0 truncate text-[11px] font-semibold text-white">
              {choreography.eliminationBanner.displayText}
            </span>
            <span className="shrink-0 text-[11px] font-bold tracking-[0.06em] text-[#FF3B30]">
              {t('table.eliminated')}
            </span>
          </div>
        )}
      </div>

      {/* Run It Twice Consent Modal (Apple Minimalist Frosted Glass) */}
      {showRitModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('rit.title')}
          className="absolute inset-0 z-50 flex items-center justify-center bg-slate-950/55 px-4 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-[272px] rounded-2xl border border-white/15 bg-slate-900/90 p-4 text-center shadow-[0_16px_40px_rgba(0,0,0,0.7)] backdrop-blur-xl">
            <h3 className="text-sm font-bold tracking-tight text-white">
              {t('rit.title')}
            </h3>
            <p className="mt-1 text-[11px] leading-snug text-slate-300">
              {t('rit.desc')}
            </p>
            {(mode === 'guest' || (mode === 'host' && ritCountdown)) && ( // CHANGED
              <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-amber-200 tabular-nums">
                {mode === 'guest' && !ritCountdown?.remainingSec ? (
                  <span role="status">{t('rit.waitingHost')}</span>
                ) : ritCountdown && (
                  <>
                    <span>
                      {mode === 'guest'
                        ? t('rit.remainingGuest', { sec: ritCountdown.remainingSec })
                        : t('rit.remainingHost', { sec: ritCountdown.remainingSec })}
                    </span>
                    <span className="text-amber-200/70">{t('rit.timeoutHint')}</span>
                  </>
                )}
              </div>
            )}
            <div className="mt-3.5 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => submitRunItTwiceVote(1)}
                className="rounded-xl border border-white/15 bg-slate-800/90 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-700 active:scale-[0.98]"
              >
                {t('rit.once')}
              </button>
              <button
                type="button"
                onClick={() => submitRunItTwiceVote(2)}
                className="rounded-xl border border-amber-300/45 bg-gradient-to-b from-amber-400 to-amber-500 px-3 py-2 text-xs font-bold text-slate-950 shadow-[0_4px_14px_rgba(251,191,36,0.35)] transition hover:brightness-105 active:scale-[0.98]"
              >
                {t('rit.twice')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Local Human Player Bust-Out Crimson Edge Vignette (pointer-events-none) */}
      {choreography.localEliminatedVignette && (
        <div
          aria-hidden="true"
          className="animate-elim-local-vignette pointer-events-none absolute inset-0 z-40"
          style={{
            boxShadow:
              'inset 0 0 42px 8px rgba(255, 59, 48, 0.36), inset 0 0 14px 2px rgba(255, 59, 48, 0.5)',
          }}
        />
      )}
    </div>
  );
}
