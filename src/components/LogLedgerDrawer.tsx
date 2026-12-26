import { useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { useLocale } from '../i18n';
import {
  formatLedgerSummary,
  sortLedgerEntries,
  useTableStore,
  type HandLogEntry,
} from '../store/useTableStore';

interface LogLedgerDrawerProps {
  onClose: () => void;
}

type DrawerTab = 'log' | 'ledger';

const LOG_DOT_COLORS: Record<HandLogEntry['kind'], string> = {
  hand: 'bg-sky-400',
  action: 'bg-slate-400',
  showdown: 'bg-amber-400',
  squid: 'bg-purple-400',
  system: 'bg-emerald-400',
};

function getLedgerRankBadgeClass(rank: number): string {
  if (rank === 1) return 'border-amber-400/40 bg-amber-400/15 text-amber-300';
  if (rank === 2) return 'border-slate-300/35 bg-slate-300/15 text-slate-200';
  if (rank === 3) return 'border-orange-400/35 bg-orange-500/15 text-orange-300';
  return 'border-transparent text-slate-500';
}

export function LogLedgerDrawer({ onClose }: LogLedgerDrawerProps) {
  const { t } = useLocale();
  const handLog = useTableStore((s) => s.handLog);
  const ledger = useTableStore((s) => s.ledger);

  const [tab, setTab] = useState<DrawerTab>('log');
  const [copied, setCopied] = useState(false);

  const reversedLog = [...handLog].reverse();
  const rankedLedger = sortLedgerEntries(ledger);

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

  return (
    <div
      role="dialog"
      aria-label={t('drawer.dialogAria')}
      className="fixed inset-x-2 top-11 bottom-3 z-40 mx-auto flex max-w-[344px] flex-col rounded-2xl border border-white/15 bg-slate-950/85 shadow-2xl backdrop-blur-md"
    >
      {/* Header with Segmented Control + Close */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
        <div className="grid flex-1 grid-cols-2 gap-1 rounded-xl border border-white/10 bg-white/5 p-0.5">
          <button
            type="button"
            onClick={() => setTab('log')}
            className={`rounded-lg py-1 text-[11px] font-semibold transition ${
              tab === 'log'
                ? 'bg-white/15 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {t('drawer.tabLog')}
          </button>
          <button
            type="button"
            onClick={() => setTab('ledger')}
            className={`rounded-lg py-1 text-[11px] font-semibold transition ${
              tab === 'ledger'
                ? 'bg-white/15 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {t('drawer.tabLedger')}
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label={t('drawer.closeAria')}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/5 text-slate-300 transition hover:bg-white/15 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Body */}
      {tab === 'log' ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {reversedLog.length === 0 ? (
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
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
            {ledger.length === 0 ? (
              <div className="flex h-full items-center justify-center py-10 text-xs text-slate-500">
                {t('drawer.emptyLedger')}
              </div>
            ) : (
              <table className="w-full table-fixed border-collapse text-left text-[10px]">
                <thead>
                  <tr className="border-b border-white/10 text-slate-400">
                    <th className="w-[10%] py-1.5 pr-1 text-center font-medium">{t('drawer.colRank')}</th>
                    <th className="w-[26%] py-1.5 pr-1 font-medium">{t('drawer.colPlayer')}</th>
                    <th className="w-[16%] py-1.5 text-right font-medium">{t('drawer.colInitial')}</th>
                    <th className="w-[14%] py-1.5 text-right font-medium">{t('drawer.colRebuy')}</th>
                    <th className="w-[16%] py-1.5 text-right font-medium">{t('drawer.colCurrent')}</th>
                    <th className="w-[18%] py-1.5 pl-1 text-right font-medium">{t('drawer.colNet')}</th>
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

          <div className="shrink-0 border-t border-white/10 px-3 py-2">
            <button
              type="button"
              onClick={handleCopySummary}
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
        </>
      )}
    </div>
  );
}
