import { q } from '../db.js';
import { HttpError } from '../http.js';
import { audit } from '../audit.js';
import { addEvent, broadcast, broadcastTeams, emailReporter, emailTeam, moveTo, notify } from './incidents.js';

const UNIT_FOR_TYPE = {
  Accident: 'Traffic & Rescue', Fire: 'Fire & Hazmat', 'Medical Emergency': 'Medical EMS',
  'Infrastructure Failure': 'General', Other: 'General'
};

export const distanceKm = (aLat, aLng, bLat, bLng) => {
  const rad = value => value * Math.PI / 180;
  const dLat = rad(bLat - aLat), dLng = rad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

export async function rankTeams(inc, excluded = []) {
  const teams = await q("select id,name,base,status,unit_type,base_lat,base_lng,last_lat,last_lng,last_seen_at from teams where status='AVAILABLE'");
  const now = Date.now(), recommendedUnit = UNIT_FOR_TYPE[inc.type] || 'General';
  const ranked = teams.filter(team => !excluded.includes(team.id)).map(team => {
    const liveIsFresh = team.lastSeenAt && now - new Date(team.lastSeenAt).getTime() <= 5 * 60 * 1000;
    const lat = liveIsFresh && team.lastLat != null ? team.lastLat : team.baseLat;
    const lng = liveIsFresh && team.lastLng != null ? team.lastLng : team.baseLng;
    const distance = inc.lat != null && inc.lng != null && lat != null && lng != null ? distanceKm(inc.lat, inc.lng, lat, lng) : null;
    return { id: team.id, name: team.name, base: team.base, unitType: team.unitType || 'General', recommended: (team.unitType || 'General') === recommendedUnit,
      distanceKm: distance == null ? null : +distance.toFixed(1), etaMinutes: distance == null ? null : Math.ceil(distance / 30 * 60) };
  }).sort((a, b) => Number(b.recommended) - Number(a.recommended) || (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || a.name.localeCompare(b.name));
  return { recommendedUnit, teams: ranked };
}

export async function assignTeam(inc, teamId, actor, { ip = null, automatic = false, distance = null } = {}) {
  const [team] = await q('select id,name from teams where id=$1', [teamId]);
  if (!team) throw new HttpError(404, 'Team not found');
  if (inc.teamId === teamId) throw new HttpError(400, 'Already assigned to this team');
  const claimed = await q("update teams set status='BUSY' where id=$1 and status='AVAILABLE' returning id", [teamId]);
  if (!claimed.length) throw new HttpError(409, `${team.name} is not available`);
  const oldTeam = inc.teamId;
  if (oldTeam) await q("update teams set status='AVAILABLE' where id=$1", [oldTeam]);
  await q('update incidents set team_id=$2 where id=$1', [inc.id, teamId]);
  const note = automatic ? `Automatically assigned to ${team.name}${distance != null ? ` · ${distance} km` : ''}` : `Assigned to ${team.name}`;
  if (inc.status === 'VERIFIED') await moveTo({ ...inc, teamId }, 'ASSIGNED', actor, note);
  else {
    await q("update incidents set assigned_at=now() where id=$1 and status='ASSIGNED'", [inc.id]);
    await addEvent(inc.id, 'ASSIGNED', `Reassigned to ${team.name}`, actor);
  }
  await q('insert into incident_dispatch_attempts(incident_id,team_id) values($1,$2) on conflict(incident_id,team_id) do nothing', [inc.id, teamId]);
  await audit(actor, automatic ? 'Auto-assigned response team' : oldTeam ? 'Reassigned team' : 'Assigned team', { incidentId: inc.id, detail: `${team.name}${distance != null ? ` · ${distance} km` : ''}`, ip });
  await notify('team:' + teamId, 'New assignment', `${inc.type} — ${inc.address}`, 'critical', inc.id);
  emailTeam(teamId, `RapidResQ assignment: ${inc.id}`, `New ${inc.severity || ''} ${inc.type} incident assigned to ${team.name}.\nLocation: ${inc.address}\nOpen the RapidResQ app to accept.`);
  emailReporter(inc, `RapidResQ: team assigned to ${inc.id}`, `${team.name} has been assigned to your incident.`);
  if (oldTeam) { const { emit } = await import('../realtime.js'); emit('team:' + oldTeam, 'incident:removed', { id: inc.id }); }
  await broadcast(inc.id); await broadcastTeams();
  return team;
}
