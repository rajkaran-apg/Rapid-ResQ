// Teams, users, audit log, notifications, analytics
import { Router } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import { q, isMemoryDatabase } from '../db.js';
import { HttpError, parse, uid } from '../http.js';
import { authenticate, requireRole, hashPassword } from '../auth.js';
import { audit } from '../audit.js';
import { broadcast, broadcastTeams } from '../services/incidents.js';
import { sendInvite } from './auth.js';
import { verifyAuditChain } from '../audit.js';
import { buildAssistantContext, answerFromContext } from '../ai/assistant.js';
import { disconnectUser } from '../sessions.js';
import { pushReadiness } from '../push.js';
import { config } from '../config.js';

const router = Router();
router.use(authenticate);
const ROLES = ['ADMIN', 'DISPATCHER', 'RESPONDER', 'VIEWER'];
const assistantWindows = new Map();
const TEAM_UNITS = ['Medical EMS', 'Fire & Hazmat', 'Traffic & Rescue', 'Security Response', 'General'];

router.get('/admin/settings', requireRole('ADMIN', 'DISPATCHER'), async (_req, res) => {
  const [setting] = await q("select value from system_settings where key='auto_dispatch'");
  res.json({ autoDispatch: setting?.value === 'true' });
});

router.patch('/admin/settings', requireRole('ADMIN', 'DISPATCHER'), async (req, res) => {
  const { autoDispatch } = parse(z.object({ autoDispatch: z.boolean() }), req.body);
  await q("insert into system_settings(key,value) values('auto_dispatch',$1) on conflict(key) do update set value=excluded.value", [String(autoDispatch)]);
  await audit(req.user, 'Updated dispatch setting', { detail: `Auto-dispatch ${autoDispatch ? 'enabled' : 'disabled'}`, ip: req.ip });
  res.json({ autoDispatch });
});

// ---------- teams ----------
router.get('/teams', async (req, res) => {
  const teams = await q('select id,name,base,status,unit_type,base_lat,base_lng,last_lat,last_lng,last_seen_at from teams order by name');
  const active = await q("select team_id, count(*) as n from incidents where team_id is not null and status not in ('RESOLVED','REJECTED') group by team_id");
  const members = await q("select team_id, count(*) as n from users where role='RESPONDER' and active=true and team_id is not null group by team_id");
  const by = (rows, id) => Number(rows.find(r => r.teamId === id)?.n || 0);
  res.json(teams.map(t => {
    const maySeeLocation = ['ADMIN', 'DISPATCHER'].includes(req.user.role)
      || (req.user.role === 'RESPONDER' && req.user.teamId === t.id);
    const { lastLat, lastLng, lastSeenAt, ...profile } = t;
    return { ...profile, ...(maySeeLocation ? { lastLat, lastLng, lastSeenAt } : {}), activeIncidents: by(active, t.id), members: by(members, t.id) };
  }));
});

// Responders can share GPS only while their assigned incident is actively en route.
router.patch('/teams/location', requireRole('RESPONDER'), async (req, res) => {
  const { lat, lng } = parse(z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }), req.body);
  if (!req.user.teamId) throw new HttpError(403, 'You are not assigned to a response team');
  const [incident] = await q("select id from incidents where team_id=$1 and status='EN_ROUTE' order by en_route_at desc limit 1", [req.user.teamId]);
  if (!incident) throw new HttpError(409, 'Live location is shared only while your team is en route');
  const saved = await q("update teams set last_lat=$2,last_lng=$3,last_seen_at=now() where id=$1 and status='BUSY' returning id", [req.user.teamId, lat, lng]);
  if (!saved.length) throw new HttpError(409, 'Your team is not marked as responding to an active incident');
  await broadcast(incident.id);
  await broadcastTeams();
  res.json({ ok: true });
});

router.delete('/teams/location', requireRole('RESPONDER'), async (req, res) => {
  if (!req.user.teamId) throw new HttpError(403, 'You are not assigned to a response team');
  await q('update teams set last_lat=null,last_lng=null,last_seen_at=null where id=$1', [req.user.teamId]);
  const active = await q("select id from incidents where team_id=$1 and status='EN_ROUTE'", [req.user.teamId]);
  for (const incident of active) await broadcast(incident.id);
  await broadcastTeams();
  res.json({ ok: true });
});

router.post('/admin/teams', requireRole('ADMIN'), async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(2).max(60), base: z.string().trim().max(120).optional(), unitType: z.enum(TEAM_UNITS).default('General'), baseLat: z.number().min(-90).max(90).optional(), baseLng: z.number().min(-180).max(180).optional() }).refine(v => (v.baseLat == null) === (v.baseLng == null), { path: ['baseLat'], message: 'Set both base coordinates or leave both blank' }), req.body);
  if ((await q('select id from teams where lower(name)=lower($1)', [b.name])).length) throw new HttpError(409, 'Team name already exists');
  const id = uid();
  await q('insert into teams(id,name,base,unit_type,base_lat,base_lng) values($1,$2,$3,$4,$5,$6)', [id, b.name, b.base || null, b.unitType, b.baseLat ?? null, b.baseLng ?? null]);
  await audit(req.user, 'Created team', { detail: b.name, ip: req.ip });
  await broadcastTeams();
  res.status(201).json({ id });
});

router.patch('/admin/teams/:id', requireRole('ADMIN'), async (req, res) => {
  const b = parse(z.object({ unitType: z.enum(TEAM_UNITS).optional(), baseLat: z.number().min(-90).max(90).nullable().optional(), baseLng: z.number().min(-180).max(180).nullable().optional() }), req.body);
  const [team] = await q('select id,name,unit_type,base_lat,base_lng from teams where id=$1', [req.params.id]);
  if (!team) throw new HttpError(404, 'Team not found');
  const baseLat = b.baseLat === undefined ? team.baseLat : b.baseLat;
  const baseLng = b.baseLng === undefined ? team.baseLng : b.baseLng;
  if ((baseLat == null) !== (baseLng == null)) throw new HttpError(400, 'Set both base coordinates or clear both');
  const unitType = b.unitType || team.unitType;
  await q('update teams set unit_type=$2,base_lat=$3,base_lng=$4 where id=$1', [team.id, unitType, baseLat, baseLng]);
  await audit(req.user, 'Updated team routing profile', { detail: `${team.name}: ${unitType}, ${baseLat ?? 'no'} ${baseLng ?? 'base coordinates'}`, ip: req.ip });
  await broadcastTeams();
  res.json({ ok: true });
});

// Responders can mark their own team AVAILABLE / OFFLINE (not while on an incident)
router.patch('/teams/:id/status', requireRole('ADMIN', 'RESPONDER'), async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['AVAILABLE', 'OFFLINE']) }), req.body);
  const [t] = await q('select * from teams where id=$1', [req.params.id]);
  if (!t) throw new HttpError(404, 'Team not found');
  if (req.user.role === 'RESPONDER' && req.user.teamId !== t.id) {
    await audit(req.user, 'Permission denied', { detail: 'Changed another team status', outcome: 'DENIED', ip: req.ip });
    throw new HttpError(403, 'You can only change your own team');
  }
  if (t.status === 'BUSY') throw new HttpError(409, 'Team is on an active incident');
  await q('update teams set status=$2 where id=$1', [t.id, status]);
  await audit(req.user, 'Team status changed', { detail: `${t.name} → ${status}`, ip: req.ip });
  await broadcastTeams();
  res.json({ ok: true });
});

// ---------- users (admin) ----------
router.get('/admin/users', requireRole('ADMIN'), async (_req, res) =>
  res.json(await q('select id,name,email,phone,role,team_id,email_verified,active,created_at from users order by created_at desc')));

router.post('/admin/users', requireRole('ADMIN'), async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(2).max(80), email: z.string().trim().toLowerCase().email(), phone: z.string().trim().max(20).optional(), role: z.enum(ROLES), teamId: z.string().optional() }), req.body);
  if (b.role === 'RESPONDER' && !b.teamId) throw new HttpError(400, 'Responders must belong to a team');
  if ((await q('select id from users where email=$1', [b.email])).length) throw new HttpError(409, 'Email already registered');
  const user = { id: uid(), name: b.name, email: b.email };
  // random unusable password; the person sets their own through the emailed invite code
  await q('insert into users(id,name,email,phone,password_hash,role,team_id) values($1,$2,$3,$4,$5,$6,$7)',
    [user.id, b.name, b.email, b.phone || null, await hashPassword(crypto.randomBytes(24).toString('hex')), b.role, b.role === 'RESPONDER' ? b.teamId : null]);
  await sendInvite(user);
  await audit(req.user, 'Created user', { detail: `${b.email} as ${b.role}`, ip: req.ip });
  res.status(201).json({ id: user.id });
});

router.patch('/admin/users/:id', requireRole('ADMIN'), async (req, res) => {
  const b = parse(z.object({ role: z.enum(ROLES).optional(), teamId: z.string().nullable().optional(), active: z.boolean().optional() }), req.body);
  const [u] = await q('select * from users where id=$1', [req.params.id]);
  if (!u) throw new HttpError(404, 'User not found');
  if (u.id === req.user.id && (b.active === false || (b.role && b.role !== 'ADMIN'))) throw new HttpError(400, 'You cannot demote or deactivate yourself');
  const role = b.role ?? u.role;
  const teamId = role === 'RESPONDER' ? (b.teamId !== undefined ? b.teamId : u.teamId) : null;
  if (role === 'RESPONDER' && !teamId) throw new HttpError(400, 'Responders must belong to a team');
  const active = b.active ?? u.active;
  const securityChanged = role !== u.role || teamId !== u.teamId || active !== u.active;
  await q('update users set role=$2, team_id=$3, active=$4, token_version=token_version+$5 where id=$1', [u.id, role, teamId, active, securityChanged ? 1 : 0]);
  if (securityChanged) disconnectUser(u.id);
  await audit(req.user, 'Updated user', { detail: `${u.email}: role=${role}, team=${teamId || '-'}, active=${b.active ?? u.active}`, ip: req.ip });
  res.json({ ok: true });
});

// ---------- audit log ----------
router.get('/admin/audit/verify', requireRole('ADMIN'), async (req, res) => {
  parse(z.object({}), req.query);
  await audit(req.user, 'Verified audit chain', { ip: req.ip });
  res.json(await verifyAuditChain());
});

router.get('/admin/audit', requireRole('ADMIN'), async (req, res) => {
  const f = req.query, where = [], params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('?', '$' + params.length)); };
  if (f.outcome) add('outcome = ?', String(f.outcome));
  if (f.q) add('(lower(action) like ? or lower(coalesce(detail,\'\')) like ? or lower(actor_name) like ? or lower(coalesce(incident_id,\'\')) like ?)', `%${String(f.q).toLowerCase()}%`);
  if (f.from && !isNaN(Date.parse(f.from))) add('at >= ?', new Date(f.from));
  if (f.to && !isNaN(Date.parse(f.to))) add('at <= ?', new Date(new Date(f.to).getTime() + 86400000 - 1));
  const w = where.length ? 'where ' + where.join(' and ') : '';
  const limit = Math.min(Number(f.limit) || 50, 200), offset = Number(f.offset) || 0;
  const items = await q(`select id,at,actor_name,actor_role,action,incident_id,detail,outcome,ip from audit_logs ${w} order by at desc limit ${limit} offset ${offset}`, params);
  const [{ n }] = await q(`select count(*) as n from audit_logs ${w}`, params);
  res.json({ items, total: Number(n) });
});

// ---------- role-scoped local operations assistant ----------
router.post('/ai/chat', requireRole('ADMIN', 'DISPATCHER', 'RESPONDER'), async (req, res) => {
  const { message } = parse(z.object({ message: z.string().trim().min(1).max(500) }), req.body);
  const now = Date.now(), recent = (assistantWindows.get(req.user.id) || []).filter(at => now - at < 10 * 60_000);
  if (recent.length >= 20) {
    await audit(req.user, 'Operations assistant rate limited', { detail: message.slice(0, 60), outcome: 'FAILED', ip: req.ip });
    throw new HttpError(429, 'Assistant limit reached. Try again in a few minutes.');
  }
  recent.push(now); assistantWindows.set(req.user.id, recent);
  const context = await buildAssistantContext(req.user);
  if (!context) throw new HttpError(403, 'Assistant is unavailable for this role');
  await audit(req.user, 'Operations assistant query', { detail: message.slice(0, 60), ip: req.ip });
  res.json({ response: answerFromContext(context, message), source: 'local' });
});

// ---------- notifications ----------
router.get('/notifications', async (req, res) => {
  const u = req.user;
  const aud = u.role === 'RESPONDER' ? (u.teamId ? ['team:' + u.teamId] : []) : ['ADMIN', 'DISPATCHER'].includes(u.role) ? ['ops'] : [];
  if (!aud.length) return res.json([]);
  res.json(await q(`select id,at,title,body,level,incident_id from notifications where audience = $1 order by at desc limit 50`, [aud[0]]));
});

// ---------- web + Android push ----------
const pushRoles = ['ADMIN', 'DISPATCHER', 'RESPONDER'];
router.get('/notifications/push-config', requireRole(...pushRoles), async (_req, res) => {
  res.json({ webPushPublicKey: config.vapidPublicKey || null, ...pushReadiness() });
});

router.get('/notifications/push-status', requireRole(...pushRoles), async (req, res) => {
  const registrations = await q('select distinct provider from push_subscriptions where user_id=$1', [req.user.id]);
  res.json({ providers: registrations.map(row => row.provider), ...pushReadiness() });
});

router.post('/notifications/push-subscriptions', requireRole(...pushRoles), async (req, res) => {
  const body = parse(z.object({
    provider: z.enum(['web', 'fcm']),
    token: z.string().min(16).max(4096).optional(),
    subscription: z.object({
      endpoint: z.string().url(),
      expirationTime: z.number().nullable().optional(),
      keys: z.object({ p256dh: z.string().min(8).max(512), auth: z.string().min(8).max(256) })
    }).optional()
  }), req.body);
  let endpoint, subscriptionJson = null;
  if (body.provider === 'web') {
    if (!pushReadiness().web) throw new HttpError(503, 'Web push is not configured on this server');
    if (!body.subscription || new URL(body.subscription.endpoint).protocol !== 'https:') throw new HttpError(400, 'A valid secure browser push subscription is required');
    endpoint = body.subscription.endpoint;
    subscriptionJson = JSON.stringify(body.subscription);
  } else {
    if (!pushReadiness().firebase) throw new HttpError(503, 'Android push is not configured on this server');
    if (!body.token) throw new HttpError(400, 'A device registration token is required');
    endpoint = body.token;
  }
  await q(`insert into push_subscriptions(id,user_id,provider,endpoint,subscription_json)
    values($1,$2,$3,$4,$5) on conflict(endpoint) do update set user_id=excluded.user_id,
    provider=excluded.provider,subscription_json=excluded.subscription_json,updated_at=now()`,
  [uid(), req.user.id, body.provider, endpoint, subscriptionJson]);
  await audit(req.user, 'Enabled push notifications', { detail: body.provider, ip: req.ip });
  res.status(201).json({ ok: true });
});

router.delete('/notifications/push-subscriptions', requireRole(...pushRoles), async (req, res) => {
  const { provider } = parse(z.object({ provider: z.enum(['web', 'fcm']) }), req.body);
  const removed = await q('delete from push_subscriptions where user_id=$1 and provider=$2 returning id', [req.user.id, provider]);
  await audit(req.user, 'Disabled push notifications', { detail: provider, ip: req.ip });
  res.json({ ok: true, removed: removed.length });
});

// ---------- analytics ----------
async function legacyAnalytics(days) {
  const rows = await q('select id,type,severity,status,team_id,created_at,en_route_at,on_site_at,resolved_at,rating,escalation_count from incidents');
  const teams = await q('select id,name from teams');
  const mins = (a, b) => (a && b ? (new Date(b) - new Date(a)) / 60000 : null);
  const avg = arr => { const v = arr.filter(x => x != null); return v.length ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) : null; };
  const count = (key, list) => list.map(k => ({ name: k, value: rows.filter(r => r[key] === k).length }));
  const closed = r => ['RESOLVED', 'REJECTED'].includes(r.status);
  const resolved = rows.filter(r => r.status === 'RESOLVED');

  const daily = [];
  for (let d = days - 1; d >= 0; d--) {
    const day = new Date(); day.setHours(0, 0, 0, 0); day.setDate(day.getDate() - d);
    const next = new Date(day); next.setDate(next.getDate() + 1);
    const inDay = t => t && new Date(t) >= day && new Date(t) < next;
    daily.push({ date: day.toISOString().slice(5, 10), reported: rows.filter(r => inDay(r.createdAt)).length, resolved: rows.filter(r => inDay(r.resolvedAt)).length });
  }
  return {
    kpis: {
      total: rows.length,
      active: rows.filter(r => !closed(r)).length,
      criticalActive: rows.filter(r => !closed(r) && r.severity === 'Critical').length,
      pendingReview: rows.filter(r => r.status === 'REPORTED').length,
      escalations: rows.reduce((sum, row) => sum + Number(row.escalationCount || 0), 0),
      resolved: resolved.length,
      resolutionRate: rows.length ? Math.round((resolved.length / rows.length) * 100) : 0,
      avgResponseMin: avg(resolved.concat(rows.filter(r => r.onSiteAt && r.status !== 'RESOLVED')).map(r => mins(r.createdAt, r.onSiteAt))),
      avgResolutionMin: avg(resolved.map(r => mins(r.createdAt, r.resolvedAt))),
      avgRating: avg(rows.map(r => r.rating))
    },
    byType: count('type', ['Accident', 'Fire', 'Medical Emergency', 'Infrastructure Failure', 'Other']),
    bySeverity: count('severity', ['Critical', 'High', 'Medium', 'Low']),
    byStatus: count('status', ['REPORTED', 'VERIFIED', 'ASSIGNED', 'ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'RESOLVED', 'REJECTED']),
    daily,
    teams: teams.map(t => {
      const mine = rows.filter(r => r.teamId === t.id), done = mine.filter(r => r.status === 'RESOLVED');
      return { id: t.id, name: t.name, handled: mine.length, resolved: done.length, avgResponseMin: avg(done.map(r => mins(r.createdAt, r.onSiteAt))), avgRating: avg(done.map(r => r.rating)) };
    })
  };
}

const TYPES = ['Accident', 'Fire', 'Medical Emergency', 'Infrastructure Failure', 'Other'];
const SEVERITIES = ['Critical', 'High', 'Medium', 'Low'];
const STATUSES = ['REPORTED', 'VERIFIED', 'ASSIGNED', 'ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'RESOLVED', 'REJECTED'];
const asCount = value => Number(value || 0);
const asMinutes = value => value == null ? null : +Number(value).toFixed(1);

router.get('/analytics', requireRole('ADMIN', 'DISPATCHER', 'VIEWER'), async (req, res) => {
  const requestedDays = Number(req.query.days ?? 14);
  const days = Number.isFinite(requestedDays) ? Math.max(1, Math.min(Math.trunc(requestedDays), 90)) : 14;

  // pg-mem does not implement PostgreSQL's series/date functions; keep the small local/test fallback.
  if (isMemoryDatabase()) return res.json(await legacyAnalytics(days));

  const [kpi] = await q(`select
    count(*) as total,
    coalesce(sum(case when status not in ('RESOLVED','REJECTED') then 1 else 0 end),0) as active,
    coalesce(sum(case when status not in ('RESOLVED','REJECTED') and severity='Critical' then 1 else 0 end),0) as critical_active,
    coalesce(sum(case when status='REPORTED' then 1 else 0 end),0) as pending_review,
    coalesce(sum(escalation_count),0) as escalations,
    coalesce(sum(case when status='RESOLVED' then 1 else 0 end),0) as resolved,
    avg(extract(epoch from (on_site_at-created_at))/60) filter (where on_site_at is not null) as avg_response_min,
    avg(extract(epoch from (resolved_at-created_at))/60) filter (where resolved_at is not null) as avg_resolution_min,
    avg(rating) as avg_rating
    from incidents`);

  const [byType, bySeverity, byStatus, dailyRows, teams] = await Promise.all([
    q('select type, count(*) as value from incidents group by type'),
    q('select severity, count(*) as value from incidents where severity is not null group by severity'),
    q('select status, count(*) as value from incidents group by status'),
    q(`with days as (
        select generate_series(current_date - ($1::int - 1), current_date, interval '1 day')::date as day
      ), reported as (
        select created_at::date as day, count(*) as n from incidents
        where created_at >= current_date - ($1::int - 1) group by created_at::date
      ), resolved as (
        select resolved_at::date as day, count(*) as n from incidents
        where resolved_at is not null and resolved_at >= current_date - ($1::int - 1) group by resolved_at::date
      )
      select to_char(days.day, 'MM-DD') as date,
        coalesce(reported.n, 0) as reported, coalesce(resolved.n, 0) as resolved
      from days left join reported using (day) left join resolved using (day) order by days.day`, [days]),
    q(`select t.id, t.name, count(i.id) as handled,
        coalesce(sum(case when i.status='RESOLVED' then 1 else 0 end),0) as resolved,
        avg(extract(epoch from (i.on_site_at-i.created_at))/60) filter (where i.status='RESOLVED' and i.on_site_at is not null) as avg_response_min,
        avg(i.rating) filter (where i.status='RESOLVED') as avg_rating
      from teams t left join incidents i on i.team_id=t.id group by t.id,t.name order by t.name`)
  ]);

  const values = (rows, key, names) => names.map(name => ({ name, value: asCount(rows.find(row => row[key] === name)?.value) }));
  const total = asCount(kpi.total), resolved = asCount(kpi.resolved);
  res.json({
    kpis: {
      total,
      active: asCount(kpi.active),
      criticalActive: asCount(kpi.criticalActive),
      pendingReview: asCount(kpi.pendingReview),
      escalations: asCount(kpi.escalations),
      resolved,
      resolutionRate: total ? Math.round((resolved / total) * 100) : 0,
      avgResponseMin: asMinutes(kpi.avgResponseMin),
      avgResolutionMin: asMinutes(kpi.avgResolutionMin),
      avgRating: asMinutes(kpi.avgRating)
    },
    byType: values(byType, 'type', TYPES),
    bySeverity: values(bySeverity, 'severity', SEVERITIES),
    byStatus: values(byStatus, 'status', STATUSES),
    daily: dailyRows.map(row => ({ date: row.date, reported: asCount(row.reported), resolved: asCount(row.resolved) })),
    teams: teams.map(team => ({
      id: team.id, name: team.name, handled: asCount(team.handled), resolved: asCount(team.resolved),
      avgResponseMin: asMinutes(team.avgResponseMin), avgRating: asMinutes(team.avgRating)
    }))
  });
});

export default router;
