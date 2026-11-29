import { q } from '../db.js';
import { verifyAuditChain } from '../audit.js';

/** Build contact-free context using only data each staff role can already access. */
export async function buildAssistantContext(user) {
  if (user.role === 'DISPATCHER') {
    const [activeIncidents, availableTeams] = await Promise.all([
      q(`select id,type,severity,status,title,address,team_id,created_at from incidents
        where status not in ('RESOLVED','REJECTED') order by is_sos desc, created_at desc limit 100`),
      q("select id,name,base,status,unit_type from teams where status='AVAILABLE' order by name")
    ]);
    return { role: user.role, activeIncidents, availableTeams };
  }
  if (user.role === 'RESPONDER') {
    if (!user.teamId) return { role: user.role, teamId: null, activeIncidents: [] };
    const activeIncidents = await q(`select id,type,severity,status,title,address,created_at from incidents
      where team_id=$1 and status not in ('RESOLVED','REJECTED') order by is_sos desc, created_at desc`, [user.teamId]);
    return { role: user.role, teamId: user.teamId, activeIncidents };
  }
  if (user.role === 'ADMIN') {
    const [[{ total }], [{ active }], [{ pendingReview }]] = await Promise.all([
      q('select count(*) as total from incidents'),
      q("select count(*) as active from incidents where status not in ('RESOLVED','REJECTED')"),
      q("select count(*) as pending_review from incidents where status='REPORTED'")
    ]);
    const chain = await verifyAuditChain();
    return { role: user.role, incidentCounts: { total, active, pendingReview }, auditIntegrity: { valid: chain.valid, total: chain.total, checked: chain.checked, legacy: chain.legacy, firstBrokenSeq: chain.firstBrokenSeq } };
  }
  return null;
}

/** Deterministic local operations briefing. No incident data leaves this server. */
export function answerFromContext(context, message) {
  const query = message.toLowerCase();
  if (context.role === 'ADMIN') {
    const c = context.incidentCounts;
    const audit = context.auditIntegrity.valid ? 'The audit chain verifies.' : `The audit chain has a mismatch at sequence ${context.auditIntegrity.firstBrokenSeq}.`;
    return `There are ${c.total} reports in total, ${c.active} active, and ${c.pendingReview} awaiting review. ${audit} Ask a dispatcher for incident-level routing details.`;
  }
  const incidents = context.activeIncidents || [];
  const words = query.split(/[^a-z0-9-]+/).filter(word => word.length > 2);
  const matches = incidents.filter(item => words.some(word =>
    String(item.id).toLowerCase().includes(word) || String(item.type).toLowerCase().includes(word) ||
    String(item.status).toLowerCase().includes(word) || String(item.title).toLowerCase().includes(word) ||
    String(item.address).toLowerCase().includes(word)));
  const shown = matches.length ? matches : incidents;
  const prefix = context.role === 'RESPONDER' ? 'Your team' : 'Operations';
  const incidentText = shown.slice(0, 5).map(i => `${i.id}: ${i.type}, ${i.severity || 'unrated'}, ${i.status}${i.address ? ` — ${i.address}` : ''}`).join('\n');
  const teamText = context.role === 'DISPATCHER'
    ? ` Available teams (${context.availableTeams.length}): ${context.availableTeams.map(team => `${team.name} — ${team.unitType}`).join(', ') || 'none'}.`
    : '';
  if (!incidents.length) return `${prefix} has no active incidents in the data available to this account.${teamText}`;
  return `${prefix} has ${incidents.length} active incident${incidents.length === 1 ? '' : 's'}.${teamText}${matches.length ? ' Matching reports:' : ' Current reports:'}\n${incidentText}${shown.length > 5 ? `\n…and ${shown.length - 5} more.` : ''}`;
}
