import { useEffect } from 'react';
import { Globe, Info, X } from 'lucide-react';
import { SUPPORTED_LOCALES, useLocale } from '../i18n';
import { getAppVersion } from '../lib/appVersion';

export interface SettingsModalProps {
  onClose: () => void;
}

/**
 * Minimalist Apple-style frosted-glass settings modal.
 * Currently houses Language selection (`简体中文` / `English`), structured
 * cleanly in grouped rows so future settings (e.g. 4-color deck, volume)
 * can plug in directly.
 */
export function SettingsModal({ onClose }: SettingsModalProps) {
  const { locale, setLocale, t } = useLocale();
  const appVersion = getAppVersion();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      data-testid="settings-modal"
      onClick={onClose}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/65 px-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[336px] overflow-hidden rounded-3xl border border-white/15 bg-slate-900/90 p-5 text-slate-100 shadow-[0_24px_60px_rgba(0,0,0,0.6)] backdrop-blur-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <h2
            id="settings-modal-title"
            className="text-base font-bold tracking-tight text-white"
          >
            {t('settings.title')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('settings.closeAria')}
            data-testid="settings-close-button"
            className="flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-white/5 text-slate-300 transition hover:bg-white/15 hover:text-white active:scale-95"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Grouped Settings Sections */}
        <div className="mt-4 space-y-3">
          {/* Language Section */}
          <section className="rounded-2xl border border-white/10 bg-slate-950/60 p-3.5">
            <div className="flex items-center gap-2">
              <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-300">
                <Globe className="h-3.5 w-3.5" aria-hidden="true" />
              </div>
              <span className="text-xs font-semibold text-white">
                {t('settings.languageLabel')}
              </span>
            </div>

            <div
              role="radiogroup"
              aria-label={t('settings.languageLabel')}
              className="mt-3 grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] p-1"
            >
              {SUPPORTED_LOCALES.map((option) => {
                const active = locale === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`lang-option-${option.id}`}
                    onClick={() => setLocale(option.id)}
                    className={`rounded-lg py-2 text-xs font-semibold transition active:scale-[0.98] ${
                      active
                        ? 'border border-amber-400/60 bg-amber-400 text-slate-950 shadow-sm'
                        : 'border border-transparent text-slate-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {option.nativeLabel}
                  </button>
                );
              })}
            </div>

            <p className="mt-2.5 text-[11px] leading-snug text-slate-400">
              {t('settings.languageHint')}
            </p>
          </section>

          {/* Version Row */}
          <section
            data-testid="settings-version-row"
            className="flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-slate-950/60 px-3.5 py-2.5"
          >
            <div className="flex items-center gap-2">
              <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-white/[0.06] text-slate-300">
                <Info className="h-3.5 w-3.5" aria-hidden="true" />
              </div>
              <span className="text-xs font-semibold text-white">
                {t('settings.version')}
              </span>
            </div>
            <span
              data-testid="settings-version-value"
              className="rounded-lg border border-white/10 bg-white/[0.05] px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-slate-300"
            >
              v{appVersion}
            </span>
          </section>
        </div>
      </div>
    </div>
  );
}
