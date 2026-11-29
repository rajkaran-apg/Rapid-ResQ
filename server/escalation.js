import { config } from './config.js';
import { q } from './db.js';
import { audit } from './audit.js';
import { addEvent, broadcast, broadcastTeams, notify } from './services/incidents.js';
import { assignTeam, rankTeams } from './services/dispatch.js';

const SYSTEM = { id: null, name: 'System', role: 'SYSTEM' };

export async function runEscalationSweep(ageSeconds = config.escalationSeconds) {
  const cutoff = new Date(Date.now() - Math.max(1, ageSeconds) * 1000);
  const candidates = await q("select id,type,severity,title,description,address,lat,lng,reporter_name,reporter_phone,reporter_email,team_id,is_sos,created_at,assigned_at from incidents where status='ASSIGNED' and assigned_at <= $1", [cutoff]);
  if (!candidates.length) return 0;
  const escalated = await q("update incidents set status='VERIFIED',team_id=null,assigned_at=null,escalation_count=escalation_count+1 where status='ASSIGNED' and assigned_at <= $1 returning id", [cutoff]);
  const byId = new Map(candidates.map(incident => [incident.id, incident]));

  for (const { id } of escalated) {
    const prior = byId.get(id);
    if (!prior) continue;
    if (prior.teamId) await q("update teams set status='AVAILABLE' where id=$1 and status='BUSY'", [prior.teamId]);
    await addEvent(id, 'VERIFIED', 'Dispatch escalated — team did not acknowledge', SYSTEM);
    await audit(SYSTEM, 'Dispatch escalated', { incidentId: id, detail: `No acknowledgement within ${ageSeconds} seconds; returned to dispatch queue` });
    await notify('ops', 'Dispatch escalated', `${id} — response team did not acknowledge`, 'critical', id);
    await broadcast(id, 'incident:escalated');
    const [setting] = await q("select value from system_settings where key='auto_dispatch'");
    if (setting?.value === 'true' && prior.lat != null && prior.lng != null) {
      const attempted = await q('select team_id from incident_dispatch_attempts where incident_id=$1', [id]);
      const ranking = await rankTeams({ ...prior, status: 'VERIFIED' }, attempted.map(row => row.teamId));
      for (const team of ranking.teams.filter(candidate => candidate.distanceKm != null)) {
        try {
          await assignTeam({ ...prior, status: 'VERIFIED', teamId: null }, team.id, SYSTEM, { automatic: true, distance: team.distanceKm });
          break;
        } catch (error) { if (error.status !== 409) throw error; }
      }
    }
    await broadcast(id);
  }
  if (escalated.length) await broadcastTeams();
  return escalated.length;
}

export function startEscalationWorker() {
  const timer = setInterval(() => runEscalationSweep().catch(error => console.error('Dispatch escalation failed:', error.message)), 15_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
