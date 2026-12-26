import { useEffect, useState } from 'react';
import { Check, Copy, RotateCcw, TrendingDown, TrendingUp, Trophy, X } from 'lucide-react';
import { useLocale } from '../i18n';
import {
  buildChartSeries,
  getWinRatePercent,
  type CareerStats,
  type ChartPoint,
} from '../lib/careerStats';
import { formatCompactChipAmount, translateHandName } from '../lib/handRankLabels';
import {
  formatLedgerSummary,
  sortLedgerEntries,
  useTableStore,
  type HandLogEntry,
  type LedgerEntry,
} from '../store/useTableStore';

export type StatsSheetTab = 'stats' | 'ledger' | 'log';
export type StatsScope = 'session' | 'career';

export interface StatsRecordsSheetProps {
  onClose: () => void;
  initialTab?: StatsSheetTab;
  initialScope?: StatsScope;
  /** Optional overrides for deterministic testing */
  sessionStatsOverride?: CareerStats;
  careerStatsOverride?: CareerStats;
  ledgerOverride?: LedgerEntry[];
  handLogOverride?: HandLogEntry[];
  inGame?: boolean;
}

const LOG_DOT_COLORS: Record<HandLogEntry['kind'], string> = {
  hand: 'bg-sky-400',
  action: 'bg-slate-400',
  showdown: 'bg-amber-400',
  squid: 'bg-purple-400',
  system: 'bg-emerald-400',
};

function formatSignedChips(amount: number): string {
  const formatted = formatCompactChipAmount(Math.abs(amount));
  if (amount > 0) return `+${formatted}`;
  if (amount < 0) return `-${formatted}`;
  return '0';
}

function getLedgerRankBadgeClass(rank: number): string {
  if (rank === 1) return 'border-amber-400/40 bg-amber-400/15 text-amber-300';
  if (rank === 2) return 'border-slate-300/35 bg-slate-300/15 text-slate-200';
  if (rank === 3) return 'border-orange-400/35 bg-orange-500/15 text-orange-300';
  return 'border-transparent text-slate-500';
}

interface BankrollSvgChartProps {
  points: readonly ChartPoint[];
  minValue: number;
  maxValue: number;
  latestNet: number;
  scope: StatsScope;
}

function BankrollSvgChart({
  points,
  minValue,
  maxValue,
  latestNet,
  scope,
}: BankrollSvgChartProps) {
  const { t } = useLocale();
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  useEffect(() => {
    setSelectedIdx(null);
  }, [scope, points.length]);

  if (points.length === 0) {
    return (
      <div
        data-testid="stats-chart-empty"
        className="flex h-[126px] items-center justify-center rounded-xl border border-white/[0.07] bg-white/[0.02] px-4 text-center text-[11px] text-slate-400"
      >
        {t('stats.chartEmpty')}
      </div>
    );
  }

  const width = 292;
  const height = 116;
  const padX = 10;
  const padY = 12;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const span = Math.max(1, maxValue - minValue);
  const toX = (idx: number) =>
    points.length === 1 ? padX + innerW / 2 : padX + (idx / (points.length - 1)) * innerW;
  const toY = (val: number) => padY + ((maxValue - val) / span) * innerH;

  const coords = points.map((pt, idx) => ({
    x: Number(toX(idx).toFixed(1)),
    y: Number(toY(pt.cumulativeNet).toFixed(1)),
    pt,
  }));

  const zeroY = Number(toY(0).toFixed(1));
  const isPositive = latestNet >= 0;
  const strokeColor = isPositive ? '#34d399' : '#fb7185';
  const gradientId = isPositive ? 'profitGradPos' : 'profitGradNeg';

  let linePath = `M ${coords[0].x} ${coords[0].y}`;
  if (coords.length === 1) {
    linePath = `M ${padX} ${coords[0].y} L ${width - padX} ${coords[0].y}`;
  } else {
    for (let i = 1; i < coords.length; i += 1) {
      const prev = coords[i - 1];
      const curr = coords[i];
      const midX = Number(((prev.x + curr.x) / 2).toFixed(1));
      const midY = Number(((prev.y + curr.y) / 2).toFixed(1));
      linePath += ` Q ${prev.x} ${prev.y} ${midX} ${midY}`;
    }
    const last = coords[coords.length - 1];
    linePath += ` L ${last.x} ${last.y}`;
  }

  const firstX = coords.length === 1 ? padX : coords[0].x;
  const lastX = coords.length === 1 ? width - padX : coords[coords.length - 1].x;
  const areaPath = `${linePath} L ${lastX} ${height - padY} L ${firstX} ${height - padY} Z`;

  const activePoint =
    selectedIdx !== null && coords[selectedIdx] ? coords[selectedIdx] : coords[coords.length - 1];

  return (
    <div className="rounded-xl border border-white/[0.08] bg-slate-950/70 p-2">
      <div className="mb-1 flex items-center justify-between gap-2 px-1 text-[10px] tabular-nums">
        <span className="truncate font-mono text-slate-300" data-testid="stats-chart-tooltip">
          {t('stats.chartTooltip', {
            hand: activePoint.pt.handIndex,
            delta: formatSignedChips(activePoint.pt.netDelta),
            total: formatSignedChips(activePoint.pt.cumulativeNet),
          })}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-[116px] w-full overflow-visible"
        role="img"
        aria-label={t('stats.chartTitle')}
        data-testid="profit-bankroll-svg"
        onMouseLeave={() => setSelectedIdx(null)}
      >
        <defs>
          <linearGradient id="profitGradPos" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#34d399" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#34d399" stopOpacity="0.02" />
          </linearGradient>
          <linearGradient id="profitGradNeg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fb7185" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#fb7185" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        <line
          x1={padX}
          y1={zeroY}
          x2={width - padX}
          y2={zeroY}
          stroke="rgba(148,163,184,0.32)"
          strokeWidth="1"
          strokeDasharray="3 3"
        />

        <path d={areaPath} fill={`url(#${gradientId})`} />

        <path
          d={linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        <circle
          cx={activePoint.x}
          cy={activePoint.y}
          r="3.5"
          fill={strokeColor}
          stroke="#020617"
          strokeWidth="1.5"
        />

        {coords.map((c, idx) => (
          <circle
            key={`${c.pt.handIndex}-${idx}`}
            cx={c.x}
            cy={c.y}
            r="8"
            fill="transparent"
            className="cursor-pointer"
            onMouseEnter={() => setSelectedIdx(idx)}
            onClick={() => setSelectedIdx(idx)}
          />
        ))}
      </svg>
    </div>
  );
}

export function StatsRecordsSheet({
  onClose,
  initialTab = 'stats',
  initialScope,
  sessionStatsOverride,
  careerStatsOverride,
  ledgerOverride,
  handLogOverride,
  inGame,
}: StatsRecordsSheetProps) {
  const { locale, t } = useLocale();
  const mode = useTableStore((s) => s.mode);
  const storeSessionStats = useTableStore((s) => s.sessionStats);
  const storeCareerStats = useTableStore((s) => s.careerStats);
  const resetCareerStats = useTableStore((s) => s.resetCareerStats);
  const storeHandLog = useTableStore((s) => s.handLog);
  const storeLedger = useTableStore((s) => s.ledger);

  const sessionStats = sessionStatsOverride ?? storeSessionStats;
  const careerStats = careerStatsOverride ?? storeCareerStats;
  const handLog = handLogOverride ?? storeHandLog;
  const ledger = ledgerOverride ?? storeLedger;
  const isTableActive = inGame ?? mode !== 'lobby';

  const [tab, setTab] = useState<StatsSheetTab>(initialTab);
  const [scope, setScope] = useState<StatsScope>(
    initialScope ?? (isTableActive ? 'session' : 'career')
  );
  const [confirmReset, setConfirmReset] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const activeStats = scope === 'session' ? sessionStats : careerStats;
  const rankedLedger = sortLedgerEntries(ledger);
  const reversedLog = [...handLog].reverse();
  const chartSeries = buildChartSeries(activeStats.history);
  const winRate = getWinRatePercent(activeStats);
  const bestHandLabel = activeStats.bestHandRank
    ? translateHandName(activeStats.bestHandRank, locale)
    : t('stats.noneYet');

  const handleCopySummary = async () => {
    const summary = formatLedgerSummary(ledger);
    try {
      await navigator.clipboard.writeText(summary);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleConfirmReset = async () => {
    await resetCareerStats();
    setConfirmReset(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('drawer.dialogAria')}
      data-testid="stats-records-sheet"
      onClick={onClose}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/65 px-2.5 py-10 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-full w-full max-w-[348px] flex-col overflow-hidden rounded-3xl border border-white/15 bg-slate-950/90 text-slate-100 shadow-[0_24px_60px_rgba(0,0,0,0.68)] backdrop-blur-xl"
      >
        {/* Header with 3-Way Segmented Control + Close */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-3 py-2.5">
          <div
            role="tablist"
            aria-label={t('drawer.dialogAria')}
            className="grid flex-1 grid-cols-3 gap-1 rounded-xl border border-white/10 bg-white/[0.05] p-0.5"
          >
            {(['stats', 'ledger', 'log'] as const).map((tabId) => {
              const active = tab === tabId;
              const label =
                tabId === 'stats'
                  ? t('drawer.tabStats')
                  : tabId === 'ledger'
                    ? t('drawer.tabLedger')
                    : t('drawer.tabLog');
              return (
                <button
                  key={tabId}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`stats-tab-${tabId}`}
                  onClick={() => setTab(tabId)}
                  className={`rounded-lg py-1.5 text-[11px] font-semibold transition ${
                    active
                      ? 'bg-white/15 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t('drawer.closeAria')}
            data-testid="stats-close-button"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/5 text-slate-300 transition hover:bg-white/15 hover:text-white"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {/* Tab 1: Profit Stats & SVG Curve */}
        {tab === 'stats' && (
          <div
            data-testid="stats-panel-stats"
            className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
          >
            {/* Scope Toggle: Session (本桌) / Career (生涯) */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-white">{t('stats.chartTitle')}</span>
              <div className="inline-flex rounded-lg border border-white/10 bg-white/[0.04] p-0.5 text-[10px]">
                <button
                  type="button"
                  data-testid="stats-scope-session"
                  onClick={() => {
                    setScope('session');
                    setConfirmReset(false);
                  }}
                  className={`rounded-md px-2.5 py-0.5 font-medium transition ${
                    scope === 'session'
                      ? 'bg-white/15 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {t('stats.scopeSession')}
                </button>
                <button
                  type="button"
                  data-testid="stats-scope-career"
                  onClick={() => setScope('career')}
                  className={`rounded-md px-2.5 py-0.5 font-medium transition ${
                    scope === 'career'
                      ? 'bg-emerald-500/20 text-emerald-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {t('stats.scopeCareer')}
                </button>
              </div>
            </div>

            {/* 2x2 Apple Metric Cards */}
            <div className="grid grid-cols-2 gap-2">
              {/* 1. Net Profit/Loss */}
              <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-2.5">
                <div className="flex items-center justify-between text-[10px] font-medium text-slate-400">
                  <span>{t('stats.netProfit')}</span>
                  {activeStats.netProfit >= 0 ? (
                    <TrendingUp className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                  ) : (
                    <TrendingDown className="h-3 w-3 text-rose-400" aria-hidden="true" />
                  )}
                </div>
                <div
                  data-testid="stats-net-profit"
                  className={`mt-1 font-mono text-base font-extrabold tabular-nums ${
                    activeStats.netProfit > 0
                      ? 'text-emerald-400'
                      : activeStats.netProfit < 0
                        ? 'text-rose-400'
                        : 'text-slate-200'
                  }`}
                >
                  {formatSignedChips(activeStats.netProfit)}
                </div>
              </div>

              {/* 2. Hands Played */}
              <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-2.5">
                <div className="text-[10px] font-medium text-slate-400">
                  {t('stats.handsPlayed')}
                </div>
                <div
                  data-testid="stats-hands-played"
                  className="mt-1 font-mono text-base font-extrabold tabular-nums text-white"
                >
                  {activeStats.totalHands.toLocaleString('en-US')}
                </div>
              </div>

              {/* 3. Win Rate */}
              <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-2.5">
                <div className="text-[10px] font-medium text-slate-400">{t('stats.winRate')}</div>
                <div
                  data-testid="stats-win-rate"
                  className="mt-1 font-mono text-base font-extrabold tabular-nums text-sky-300"
                >
                  {winRate.toFixed(1)}%
                </div>
              </div>

              {/* 4. Highlights */}
              <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-2.5">
                <div className="flex items-center justify-between text-[10px] font-medium text-slate-400">
                  <span>{t('stats.highlights')}</span>
                  <Trophy className="h-3 w-3 text-amber-400" aria-hidden="true" />
                </div>
                <div
                  data-testid="stats-biggest-pot"
                  className="mt-1 truncate font-mono text-xs font-bold tabular-nums text-amber-300"
                >
                  {activeStats.biggestPotWon > 0
                    ? `+${formatCompactChipAmount(activeStats.biggestPotWon)}`
                    : t('stats.noneYet')}
                </div>
                <div
                  data-testid="stats-best-hand"
                  className="mt-0.5 truncate text-[10px] font-medium text-slate-300"
                >
                  {bestHandLabel}
                </div>
              </div>
            </div>

            {/* Inline SVG Profit Curve */}
            <BankrollSvgChart
              points={chartSeries.points}
              minValue={chartSeries.minValue}
              maxValue={chartSeries.maxValue}
              latestNet={chartSeries.latestNet}
              scope={scope}
            />

            {/* Bottom 2-Step Reset (Career scope only) */}
            {scope === 'career' && (
              <div className="border-t border-white/10 pt-2.5">
                {confirmReset ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid="career-reset-confirm"
                      onClick={() => void handleConfirmReset()}
                      className="flex-1 rounded-xl border border-rose-400/50 bg-rose-500/20 py-1.5 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/30"
                    >
                      {t('stats.resetConfirm')}
                    </button>
                    <button
                      type="button"
                      data-testid="career-reset-cancel"
                      onClick={() => setConfirmReset(false)}
                      className="flex-1 rounded-xl border border-white/10 bg-white/5 py-1.5 text-[11px] font-semibold text-slate-300 transition hover:bg-white/10"
                    >
                      {t('stats.resetCancel')}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid="career-reset-button"
                    disabled={careerStats.totalHands === 0}
                    onClick={() => setConfirmReset(true)}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] py-1.5 text-[11px] font-medium text-slate-400 transition hover:border-rose-400/35 hover:bg-rose-500/10 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    <span>{t('stats.resetButton')}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Session Ledger */}
        {tab === 'ledger' && (
          <div data-testid="stats-panel-ledger" className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
              {!isTableActive && ledger.length === 0 ? (
                <div className="flex h-full items-center justify-center py-10 text-center text-xs text-slate-500">
                  {t('drawer.noActiveTable')}
                </div>
              ) : ledger.length === 0 ? (
                <div className="flex h-full items-center justify-center py-10 text-xs text-slate-500">
                  {t('drawer.emptyLedger')}
                </div>
              ) : (
                <table className="w-full table-fixed border-collapse text-left text-[10px]">
                  <thead>
                    <tr className="border-b border-white/10 text-slate-400">
                      <th className="w-[10%] py-1.5 pr-1 text-center font-medium">
                        {t('drawer.colRank')}
                      </th>
                      <th className="w-[26%] py-1.5 pr-1 font-medium">{t('drawer.colPlayer')}</th>
                      <th className="w-[16%] py-1.5 text-right font-medium">
                        {t('drawer.colInitial')}
                      </th>
                      <th className="w-[14%] py-1.5 text-right font-medium">
                        {t('drawer.colRebuy')}
                      </th>
                      <th className="w-[16%] py-1.5 text-right font-medium">
                        {t('drawer.colCurrent')}
                      </th>
                      <th className="w-[18%] py-1.5 pl-1 text-right font-medium">
                        {t('drawer.colNet')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 font-mono tabular-nums">
                    {rankedLedger.map((row, idx) => {
                      const rank = idx + 1;
                      const netClass =
                        row.netPoints > 0
                          ? 'text-emerald-400'
                          : row.netPoints < 0
                            ? 'text-rose-400'
                            : 'text-slate-400';
                      const netLabel =
                        row.netPoints > 0 ? `+${row.netPoints}` : `${row.netPoints}`;
                      return (
                        <tr
                          key={row.playerId}
                          data-testid="ledger-row"
                          data-player-id={row.playerId}
                          data-rank={rank}
                          className="text-slate-200"
                        >
                          <td className="py-1.5 pr-1 text-center">
                            <span
                              data-testid={`ledger-rank-${rank}`}
                              className={`inline-flex min-w-[22px] items-center justify-center rounded-md border px-1 py-0.5 font-mono text-[9px] font-bold leading-none tabular-nums ${getLedgerRankBadgeClass(rank)}`}
                            >
                              #{rank}
                            </span>
                          </td>
                          <td
                            title={row.name}
                            className="truncate py-1.5 pr-1 font-sans font-medium text-slate-100"
                          >
                            {row.name}
                          </td>
                          <td className="py-1.5 text-right text-slate-400">
                            {row.initialStack.toLocaleString('en-US')}
                          </td>
                          <td className="py-1.5 text-right text-slate-400">
                            {row.totalRebuys.toLocaleString('en-US')}
                          </td>
                          <td className="py-1.5 text-right text-slate-200">
                            {row.currentStack.toLocaleString('en-US')}
                          </td>
                          <td className={`py-1.5 pl-1 text-right font-bold ${netClass}`}>
                            {netLabel}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {ledger.length > 0 && (
              <div className="shrink-0 border-t border-white/10 px-3 py-2">
                <button
                  type="button"
                  onClick={() => void handleCopySummary()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/10 py-2 text-xs font-semibold text-white transition hover:bg-white/15 active:scale-[0.98]"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span className="text-emerald-300">{t('drawer.copied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 text-slate-300" />
                      <span>{t('drawer.copySummary')}</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Hand Action Log */}
        {tab === 'log' && (
          <div
            data-testid="stats-panel-log"
            className="min-h-0 flex-1 overflow-y-auto px-3 py-2"
          >
            {!isTableActive && reversedLog.length === 0 ? (
              <div className="flex h-full items-center justify-center py-10 text-center text-xs text-slate-500">
                {t('drawer.noActiveTable')}
              </div>
            ) : reversedLog.length === 0 ? (
              <div className="flex h-full items-center justify-center py-10 text-xs text-slate-500">
                {t('drawer.emptyLog')}
              </div>
            ) : (
              <ul className="space-y-1.5">
                {reversedLog.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex items-start gap-2 rounded-lg border border-white/5 bg-white/[0.03] px-2.5 py-1.5 text-[11px] leading-snug text-slate-200"
                  >
                    <span
                      className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${LOG_DOT_COLORS[entry.kind]}`}
                    />
                    <div className="min-w-0 flex-1">
                      {entry.handNumber > 0 && (
                        <span className="mr-1.5 font-mono text-[9px] font-semibold text-slate-500">
                          #{entry.handNumber}
                        </span>
                      )}
                      <span className="break-words">{entry.text}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
