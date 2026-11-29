import { useState } from 'react';
import { api } from '../lib/api.js';
import { useFetch } from '../lib/hooks.js';
import { useAuth } from '../lib/auth.jsx';
import { ErrorBox, PageTitle, Spinner, toast } from '../components/ui.jsx';
import { MapPicker } from '../components/MapView.jsx';

const ROLES = ['ADMIN', 'DISPATCHER', 'RESPONDER', 'VIEWER'];
const TEAM_UNITS = ['Medical EMS', 'Fire & Hazmat', 'Traffic & Rescue', 'Security Response', 'General'];
export default function AdminPage() {
  const { user: me } = useAuth();
  const users = useFetch(() => api('/admin/users'), [], []);
  const teams = useFetch(() => api('/teams'), [], ['team:update']);
  const settings = useFetch(() => api('/admin/settings'), [], []);
  const [nu, setNu] = useState({ name: '', email: '', role: 'DISPATCHER', teamId: '' }), [nt, setNt] = useState({ name: '', base: '', unitType: 'General', baseLat: '', baseLng: '' }), [routeTeam, setRouteTeam] = useState(''), [routeForm, setRouteForm] = useState({ unitType: 'General', baseLat: '', baseLng: '' }), [err, setErr] = useState(''), [busy, setBusy] = useState(false);

  const patch = async (u, body) => { try { await api('/admin/users/' + u.id, { method: 'PATCH', body }); users.reload(); toast('User updated', 'success'); } catch (e) { toast(e.message, 'error'); } };
  const invite = async e => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { const body = { ...nu }; if (body.role !== 'RESPONDER') delete body.teamId; await api('/admin/users', { method: 'POST', body }); toast('Invite emailed. They set a password via "Forgot password".', 'success'); setNu({ name: '', email: '', role: 'DISPATCHER', teamId: '' }); users.reload(); }
    catch (x) { setErr(x.message); }
    setBusy(false);
  };
  const addTeam = async e => {
    e.preventDefault();
    try {
      const body = { ...nt };
      if ((body.baseLat === '') !== (body.baseLng === '')) throw new Error('Enter both base coordinates or leave both blank.');
      if (body.baseLat === '' && body.baseLng === '') { delete body.baseLat; delete body.baseLng; }
      else { body.baseLat = Number(body.baseLat); body.baseLng = Number(body.baseLng); }
      await api('/admin/teams', { method: 'POST', body });
      setNt({ name: '', base: '', unitType: 'General', baseLat: '', baseLng: '' }); teams.reload(); toast('Team created', 'success');
    } catch (x) { toast(x.message, 'error'); }
  };
  const saveRouting = async teamId => {
    try {
      const body = { unitType: routeForm.unitType };
      if (routeForm.baseLat === '' && routeForm.baseLng === '') { body.baseLat = null; body.baseLng = null; }
      else {
        if ((routeForm.baseLat === '') !== (routeForm.baseLng === '')) throw new Error('Enter both base coordinates or clear both.');
        body.baseLat = Number(routeForm.baseLat); body.baseLng = Number(routeForm.baseLng);
      }
      await api(`/admin/teams/${teamId}`, { method: 'PATCH', body });
      setRouteTeam(''); teams.reload(); toast('Team routing profile saved', 'success');
    } catch (x) { toast(x.message, 'error'); }
  };
  const setAutoDispatch = async enabled => {
    try { await api('/admin/settings', { method: 'PATCH', body: { autoDispatch: enabled } }); settings.reload(); toast(`Auto-dispatch ${enabled ? 'enabled' : 'disabled'}`, 'success'); }
    catch (x) { toast(x.message, 'error'); }
  };

  return (
    <div>
      <PageTitle>Users &amp; teams</PageTitle>
      <section className="card mb-3 flex items-center justify-between gap-4">
        <div><h2 className="font-bold">Auto-dispatch after verification</h2><p className="mt-1 text-sm text-slate-400">A human must verify each report first. Then RapidResQ can assign the best available, configured team automatically.</p></div>
        <label className="flex shrink-0 items-center gap-2 text-sm font-semibold"><input type="checkbox" aria-label="Enable auto-dispatch" disabled={!settings.data} checked={!!settings.data?.autoDispatch} onChange={e => setAutoDispatch(e.target.checked)} />{settings.data?.autoDispatch ? 'On' : 'Off'}</label>
      </section>
      <div className="grid gap-3 lg:grid-cols-2">
        <form className="card" onSubmit={invite}><h3 className="font-bold">Invite staff member</h3>
          <input className="inp mt-2" placeholder="Full name" required value={nu.name} onChange={e => setNu({ ...nu, name: e.target.value })} />
          <input className="inp mt-2" type="email" placeholder="Email" required value={nu.email} onChange={e => setNu({ ...nu, email: e.target.value })} />
          <select className="inp mt-2" value={nu.role} onChange={e => setNu({ ...nu, role: e.target.value })}>{ROLES.map(r => <option key={r}>{r}</option>)}</select>
          {nu.role === 'RESPONDER' && <select className="inp mt-2" required value={nu.teamId} onChange={e => setNu({ ...nu, teamId: e.target.value })}><option value="">Select team…</option>{teams.data?.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}
          <div className="mt-2"><ErrorBox message={err} /></div><button className="btn mt-3 w-full" disabled={busy}>Send invite email</button></form>
        <form className="card" onSubmit={addTeam}><h3 className="font-bold">Create response team</h3>
          <input className="inp mt-2" placeholder="Team name (e.g. Ambulance Alpha)" required value={nt.name} onChange={e => setNt({ ...nt, name: e.target.value })} />
          <input className="inp mt-2" placeholder="Base location" value={nt.base} onChange={e => setNt({ ...nt, base: e.target.value })} />
          <label className="lbl">Response unit</label><select className="inp" value={nt.unitType} onChange={e => setNt({ ...nt, unitType: e.target.value })}>{TEAM_UNITS.map(unit => <option key={unit}>{unit}</option>)}</select>
          <label className="lbl">Base coordinates (optional; needed for distance ranking)</label><div className="mb-2 overflow-hidden rounded-2xl border border-white/10"><MapPicker lat={nt.baseLat === '' ? null : Number(nt.baseLat)} lng={nt.baseLng === '' ? null : Number(nt.baseLng)} onPick={(baseLat, baseLng) => setNt({ ...nt, baseLat, baseLng })} /></div><p className="mb-2 text-xs text-slate-400">Tap the map to choose the team’s base.</p><div className="grid grid-cols-2 gap-2"><input className="inp" type="number" step="any" min="-90" max="90" aria-label="Team base latitude" placeholder="Latitude" value={nt.baseLat} onChange={e => setNt({ ...nt, baseLat: e.target.value })} /><input className="inp" type="number" step="any" min="-180" max="180" aria-label="Team base longitude" placeholder="Longitude" value={nt.baseLng} onChange={e => setNt({ ...nt, baseLng: e.target.value })} /></div>
          <button className="btn mt-3 w-full">Create team</button>
          <div className="mt-3 space-y-2 text-sm text-slate-300">{teams.data?.map(t => <div key={t.id} className="rounded-lg bg-white/5 px-3 py-2"><div className="flex justify-between gap-2"><span>{t.name}</span><span className="text-slate-400">{t.members} members · {t.status}</span></div><div className="mt-1 flex items-center justify-between text-xs text-slate-400"><span>{t.unitType || 'General'}{t.baseLat != null ? ` · ${t.baseLat.toFixed(3)}, ${t.baseLng.toFixed(3)}` : ' · base coordinates not set'}</span><button type="button" className="text-blue-300" onClick={() => { setRouteTeam(routeTeam === t.id ? '' : t.id); setRouteForm({ unitType: t.unitType || 'General', baseLat: t.baseLat ?? '', baseLng: t.baseLng ?? '' }); }}>{routeTeam === t.id ? 'Close' : 'Configure'}</button></div>{routeTeam === t.id && <div className="mt-2 space-y-2"><select className="inp" aria-label={`Unit type for ${t.name}`} value={routeForm.unitType} onChange={e => setRouteForm({ ...routeForm, unitType: e.target.value })}>{TEAM_UNITS.map(unit => <option key={unit}>{unit}</option>)}</select><div className="overflow-hidden rounded-2xl border border-white/10"><MapPicker lat={routeForm.baseLat === '' ? null : Number(routeForm.baseLat)} lng={routeForm.baseLng === '' ? null : Number(routeForm.baseLng)} onPick={(baseLat, baseLng) => setRouteForm({ ...routeForm, baseLat, baseLng })} /></div><p className="text-xs text-slate-400">Tap the map to update the team base.</p><div className="grid grid-cols-2 gap-2"><input className="inp" type="number" step="any" min="-90" max="90" aria-label={`${t.name} base latitude`} placeholder="Latitude" value={routeForm.baseLat} onChange={e => setRouteForm({ ...routeForm, baseLat: e.target.value })} /><input className="inp" type="number" step="any" min="-180" max="180" aria-label={`${t.name} base longitude`} placeholder="Longitude" value={routeForm.baseLng} onChange={e => setRouteForm({ ...routeForm, baseLng: e.target.value })} /></div><button type="button" className="btn btn-sm w-full" onClick={() => saveRouting(t.id)}>Save routing profile</button></div>}</div>)}</div></form>
      </div>
      <h2 className="mb-2 mt-6 text-lg font-bold">Users</h2>
      {!users.data ? <Spinner /> : <div className="grid gap-2">{users.data.map(u => (
        <div key={u.id} className="card py-3 text-sm">
          <div className="flex items-center justify-between gap-2"><div className="min-w-0"><b>{u.name}</b>{u.id === me.id && ' (you)'}<div className="truncate text-xs text-slate-400">{u.email} · {u.emailVerified ? 'verified' : 'not verified'}</div></div>
            <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={u.active} disabled={u.id === me.id} onChange={e => patch(u, { active: e.target.checked })} />Active</label></div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <select className="inp py-2" value={u.role} disabled={u.id === me.id} onChange={e => patch(u, { role: e.target.value, ...(e.target.value === 'RESPONDER' && !u.teamId && teams.data?.[0] ? { teamId: teams.data[0].id } : {}) })}>{ROLES.map(r => <option key={r}>{r}</option>)}</select>
            <select className="inp py-2" value={u.teamId || ''} disabled={u.role !== 'RESPONDER'} onChange={e => patch(u, { teamId: e.target.value })}><option value="">No team</option>{teams.data?.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
        </div>))}</div>}
    </div>
  );
}
