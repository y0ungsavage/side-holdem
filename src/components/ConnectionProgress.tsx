// CHANGED: Poll only while the join view is mounted.
import { useEffect, useState } from 'react';
import { useLocale } from '../i18n';
import { getConnectionDiagnostics } from '../store/useTableStore';

export function ConnectionProgress() {
  const { t } = useLocale();
  const [status, setStatus] = useState(getConnectionDiagnostics);
  useEffect(() => {
    const timer = setInterval(() => setStatus(getConnectionDiagnostics()), 400);
    return () => clearInterval(timer);
  }, []);
  if (!status) return <p className="text-[11px] text-slate-400">{t('table.connectingRelaySub')}</p>;
  return (
    <div className="w-full max-w-xs space-y-1 rounded-lg bg-slate-900 px-3 py-2 text-left text-xs text-slate-300">
      <div className="flex justify-between">
        <span>1 · {t('ice.signaling')}</span><span>Nostr {status.nostr} · MQTT {status.mqtt}</span>
      </div>
      <div className="flex justify-between">
        <span>2 · {t('ice.discovery')}</span><span>{t(status.discovered ? 'ice.found' : 'ice.waiting')}</span>
      </div>
      <div className="flex justify-between">
        <span>3 · P2P / ICE</span>
        <span>{t(`ice.${status.ice}`)}{status.candidate && ` · ${status.candidate}`}</span>
      </div>
      {status.discovered && status.stalled && <p className="pt-1 text-amber-300">{t('ice.hint')}</p>}
    </div>
  );
}
