import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { api } from '../lib/api.js';
import { useFetch, timeAgo } from '../lib/hooks.js';
import { Empty, PageTitle, Spinner, toast } from '../components/ui.jsx';
import { Link } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { disablePushNotifications, enablePushNotifications } from '../lib/push.js';

export default function Alerts() {
  const { data } = useFetch(() => api('/notifications'), [], ['notification']);
  const { user } = useAuth();
  const [push, setPush] = useState(null), [pushBusy, setPushBusy] = useState(false), [pushStage, setPushStage] = useState('');
  const canPush = ['ADMIN', 'DISPATCHER', 'RESPONDER'].includes(user?.role);
  const provider = Capacitor.isNativePlatform() ? 'fcm' : 'web';
  const refreshPush = async () => {
    try {
      const [config, status] = await Promise.all([api('/notifications/push-config'), api('/notifications/push-status')]);
      setPush({ ...config, ...status });
    } catch { setPush({ providers: [], web: false, firebase: false }); }
  };
  useEffect(() => { if (canPush) refreshPush(); }, [canPush]);
  const togglePush = async () => {
    setPushBusy(true);
    setPushStage('Starting notification setup…');
    try {
      if (push?.providers?.includes(provider)) {
        await disablePushNotifications(provider);
        toast('Push alerts turned off for this account', 'success');
      } else {
        await enablePushNotifications(setPushStage);
        toast('Push alerts enabled on this device', 'success');
      }
      await refreshPush();
    } catch (error) { toast(error.message || 'Could not update push settings', 'error'); }
    finally { setPushBusy(false); setPushStage(''); }
  };
  const pushConfigured = provider === 'fcm' ? push?.firebase : push?.web;
  const dot = { critical: 'bg-red-400', warn: 'bg-orange-400', success: 'bg-green-400', info: 'bg-blue-400' };
  return (
    <div><PageTitle>Alerts</PageTitle>
      {canPush && <section className="rr-push-card card mb-3">
        <div><strong>Push alerts</strong><p className="mt-1 text-sm text-slate-400">Get important response updates when RapidResQ is closed.</p>
          {!pushConfigured && <small className="rr-push-note">Push setup is not available yet. In-app and email alerts still work.</small>}
        </div>
        <button type="button" className={push?.providers?.includes(provider) ? 'btn-ghost btn' : 'btn'} disabled={!pushConfigured || pushBusy} onClick={togglePush}>
          {pushBusy ? 'Updating…' : push?.providers?.includes(provider) ? 'Turn off push alerts' : 'Enable push alerts'}
        </button>
        {pushBusy && <small className="rr-push-note w-full">{pushStage}</small>}
      </section>}
      {!data ? <Spinner /> : data.length === 0 ? <Empty>No notifications yet.</Empty> :
        <div className="grid gap-2">{data.map(n => (
          <Link key={n.id} to={n.incidentId ? `/app/incident/${n.incidentId}` : '#'} className="card flex gap-3 py-3">
            <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${dot[n.level] || dot.info}`} />
            <div className="min-w-0"><div className="font-semibold">{n.title}</div><div className="truncate text-sm text-slate-300">{n.body}</div><div className="text-xs text-slate-500">{timeAgo(n.at)}</div></div></Link>))}</div>}
    </div>
  );
}
