import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { q } from '../db.js';
import { HttpError, parse, newIncidentId } from '../http.js';
import { authenticate, requireRole } from '../auth.js';
import { audit } from '../audit.js';
import { triage } from '../ai/triage.js';
import { geminiTriage } from '../ai/gemini.js';
import { config } from '../config.js';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { assignTeam, distanceKm, rankTeams } from '../services/dispatch.js';
import {
  INCIDENT_COLS, FLOW, LABEL, getEvents, mustGetIncident, staffView, publicView, broadcast, broadcastTeams,
  addEvent, notify, moveTo, emailReporter
} from '../services/incidents.js';

export const TYPES = ['Accident', 'Fire', 'Medical Emergency', 'Infrastructure Failure', 'Other'];
export const SEVERITIES = ['Low', 'Medium', 'High', 'Critical'];
const router = Router();
const skip = () => config.env === 'test';
const reportLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 15, skip, message: { error: 'Too many reports from this device. Please try later.' } });
const trackLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 120, skip });

// ---------------- PUBLIC: citizen report + tracking ----------------
const reportSchema = z.object({
  type: z.enum(TYPES),
  description: z.string().trim().max(1500).optional(),
  address: z.string().trim().max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  reporterName: z.string().trim().min(2).max(80).optional(),
  reporterPhone: z.string().trim().regex(/^[+\d][\d\s-]{6,17}$/, 'Enter a valid phone number').optional().or(z.literal('')),
  reporterEmail: z.string().trim().email().max(120).optional().or(z.literal('')),
  image: z.string().startsWith('data:image/').max(2_200_000).optional(),
  video: z.string().regex(/^data:video\/(mp4|webm|quicktime);base64,/).max(8_500_000).optional(),
  isSos: z.boolean().optional(),
  clientRequestId: z.string().uuid().optional()
}).superRefine((b, ctx) => {
  if (b.video && Buffer.from(b.video.slice(b.video.indexOf(',') + 1), 'base64').length > 6 * 1024 * 1024) {
    ctx.addIssue({ code: 'custom', path: ['video'], message: 'Video must be under 6 MB' });
  }
  if (b.isSos) {
    if (b.lat == null || b.lng == null) ctx.addIssue({ code: 'custom', path: ['lat'], message: 'Location is needed for an SOS. Please enable GPS or report normally.' });
  } else {
    if ((b.description || '').trim().length < 10) ctx.addIssue({ code: 'custom', path: ['description'], message: 'Please describe the emergency (min 10 characters)' });
    if ((b.address || '').trim().length < 3) ctx.addIssue({ code: 'custom', path: ['address'], message: 'Enter an address or nearby landmark' });
    if ((b.reporterName || '').trim().length < 2) ctx.addIssue({ code: 'custom', path: ['reporterName'], message: 'Enter your name' });
    if (!b.reporterPhone) ctx.addIssue({ code: 'custom', path: ['reporterPhone'], message: 'Enter a contact number' });
  }
});

const sosTokenFor = requestId => createHmac('sha256', config.jwtSecret).update(`sos:${requestId}`).digest('hex');
const tokenHash = token => createHash('sha256').update(token).digest('hex');

/** Optional, private-data-free second pass; local triage remains if Gemini is unavailable. */
export async function enrichIncidentWithGemini(id, input) {
  try {
    const result = await geminiTriage(input);
    if (!result) return;
    const suggestedSeverity = input.isSos ? 'Critical' : result.severity;
    const updated = await q(`update incidents set ai_type=$2, ai_severity=$3, ai_summary=$4,
      ai_spam_score=$5, ai_recommended_unit=$6, ai_source=$7 where id=$1 and status='REPORTED' returning id`,
    [id, result.type, suggestedSeverity, result.summary, result.spamScore, result.recommendedUnit, result.source]);
    if (updated.length) await broadcast(id);
  } catch (error) { console.warn('Gemini triage unavailable; keeping Naive-Bayes result:', error.message); }
}

router.post('/incidents', reportLimiter, async (req, res) => {
  const b = parse(reportSchema, req.body), sos = !!b.isSos;
  const requestId = b.clientRequestId || null;
  if (requestId) {
    const [existing] = await q('select id,is_sos from incidents where client_request_id=$1', [requestId]);
    if (existing) {
      if (!!existing.isSos !== sos) throw new HttpError(409, 'This report reference was already used. Please start a new report.');
      return res.status(200).json({ id: existing.id, ...(sos ? { editToken: sosTokenFor(requestId) } : {}), duplicate: true });
    }
  }
  const id = newIncidentId();
  const description = b.description || 'SOS — details pending';
  const address = b.address || 'GPS location shared';
  const reporterName = b.reporterName || 'Anonymous SOS';
  const ai = triage(description);
  const title = description.length > 70 ? description.slice(0, 67) + '…' : description;
  const editToken = sos ? sosTokenFor(requestId || id) : null;
  let possibleDuplicateOf = null;
  if (!sos && b.lat != null && b.lng != null) {
    const latRadius = 500 / 111_320;
    const lngRadius = Math.min(180, 500 / (111_320 * Math.max(0.01, Math.cos(b.lat * Math.PI / 180))));
    const candidates = await q(`select id,lat,lng from incidents
      where type=$1 and status <> 'RESOLVED' and status <> 'REJECTED' and created_at >= $2
        and lat between $3 and $4 and lng between $5 and $6`,
    [b.type, new Date(Date.now() - 120 * 60 * 1000), b.lat - latRadius, b.lat + latRadius, b.lng - lngRadius, b.lng + lngRadius]);
    const closest = candidates.map(candidate => ({ id: candidate.id, distance: distanceKm(b.lat, b.lng, candidate.lat, candidate.lng) }))
      .filter(candidate => candidate.distance <= 0.5).sort((a, b2) => a.distance - b2.distance)[0];
    possibleDuplicateOf = closest?.id || null;
  }
  const inserted = await q(`insert into incidents(id,type,title,description,address,lat,lng,reporter_name,reporter_phone,reporter_email,ai_type,ai_severity,ai_confidence,ai_source,ai_spam_score,is_sos,client_request_id,sos_edit_token_hash,possible_duplicate_of)
           values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'naive-bayes',null,$14,$15,$16,$17)
           on conflict(client_request_id) do nothing returning id`,
    [id, sos ? (b.type || 'Other') : b.type, title, description, address, b.lat ?? null, b.lng ?? null, reporterName, b.reporterPhone || null, b.reporterEmail || null, ai.type, sos ? 'Critical' : ai.severity, ai.confidence, sos, requestId, editToken ? tokenHash(editToken) : null, possibleDuplicateOf]);
  if (!inserted.length && requestId) {
    const [existing] = await q('select id,is_sos from incidents where client_request_id=$1', [requestId]);
    if (!existing || !!existing.isSos !== sos) throw new HttpError(409, 'This report reference was already used. Please start a new report.');
    return res.status(200).json({ id: existing.id, ...(sos ? { editToken: sosTokenFor(requestId) } : {}), duplicate: true });
  }
  if (!inserted.length) throw new HttpError(409, 'Could not save this report. Please retry.');
  if (sos && requestId) await q('update incidents set sos_edit_token_hash=$2 where id=$1', [id, tokenHash(editToken)]);
  if (b.image) await q('insert into incident_images(incident_id,data) values($1,$2)', [id, b.image]);
  if (b.video) {
    const mimeType = b.video.slice(5, b.video.indexOf(';'));
    const sizeBytes = Buffer.from(b.video.slice(b.video.indexOf(',') + 1), 'base64').length;
    await q('insert into incident_media(incident_id,mime_type,data,size_bytes) values($1,$2,$3,$4)', [id, mimeType, b.video, sizeBytes]);
  }
  await addEvent(id, 'REPORTED', LABEL.REPORTED, { name: reporterName, role: 'CITIZEN' });
  await audit(null, sos ? 'SOS incident reported' : 'Incident reported', { incidentId: id, detail: `AI suggestion: ${ai.type} / ${sos ? 'Critical' : ai.severity} (${Math.round(ai.confidence * 100)}%)`, ip: req.ip });
  await notify('ops', sos ? 'EMERGENCY SOS' : 'New incident reported', `${b.type} — ${address}`, sos ? 'critical' : 'warn', id);
  const inc = await mustGetIncident(id);
  if (!sos) emailReporter(inc, `RapidResQ: we received your report (${id})`, `Hello ${reporterName},\n\nYour ${b.type} report has been received and will be verified by our control room shortly.`);
  await broadcast(id, 'incident:new');
  res.status(201).json({ id, ...(sos ? { editToken } : {}) });
  setImmediate(() => enrichIncidentWithGemini(id, { type: b.type, description, address, isSos: sos }));
});

router.get('/track/:id', trackLimiter, async (req, res) => {
  const [inc] = await q(`select ${INCIDENT_COLS} from incidents where id=$1`, [req.params.id.toUpperCase()]);
  if (!inc) throw new HttpError(404, 'Incident not found. Check the ID.');
  res.json(await publicView(inc));
});

router.patch('/track/:id/details', trackLimiter, async (req, res) => {
  const b = parse(z.object({ token: z.string().min(20).max(200), description: z.string().trim().min(10).max(1500), address: z.string().trim().min(3).max(300), reporterName: z.string().trim().min(2).max(80).optional(), reporterPhone: z.string().trim().regex(/^[+\d][\d\s-]{6,17}$/).optional().or(z.literal('')) }), req.body);
  const [inc] = await q('select id,status,is_sos,sos_edit_token_hash from incidents where id=$1', [req.params.id.toUpperCase()]);
  if (!inc) throw new HttpError(404, 'Incident not found. Check the ID.');
  const actual = Buffer.from(tokenHash(b.token)), expected = Buffer.from(inc.sosEditTokenHash || '');
  if (!inc.isSos || expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new HttpError(403, 'This edit link is invalid.');
  if (inc.status !== 'REPORTED') throw new HttpError(409, 'The control room has started processing this SOS, so details can no longer be changed here.');
  const name = b.reporterName || 'Anonymous SOS';
  const updated = await q("update incidents set description=$2,title=$3,address=$4,reporter_name=$5,reporter_phone=$6 where id=$1 and status='REPORTED' returning id", [inc.id, b.description, b.description.slice(0, 70), b.address, name, b.reporterPhone || null]);
  if (!updated.length) throw new HttpError(409, 'The control room has started processing this SOS, so details can no longer be changed here.');
  await addEvent(inc.id, null, 'SOS details added by reporter', { name, role: 'CITIZEN' });
  await audit(null, 'SOS details updated', { incidentId: inc.id, ip: req.ip });
  await broadcast(inc.id);
  res.json({ ok: true });
});

router.post('/track/:id/review', trackLimiter, async (req, res) => {
  const { rating, review } = parse(z.object({ rating: z.number().int().min(1).max(5), review: z.string().trim().max(500).optional() }), req.body);
  const inc = await mustGetIncident(req.params.id.toUpperCase());
  if (inc.status !== 'RESOLVED') throw new HttpError(400, 'You can review only after the incident is resolved');
  if (inc.rating) throw new HttpError(409, 'Review already submitted');
  await q('update incidents set rating=$2, review=$3 where id=$1', [inc.id, rating, review || null]);
  await audit(null, 'Citizen review submitted', { incidentId: inc.id, detail: `${rating}/5`, ip: req.ip });
  await broadcast(inc.id);
  res.json({ ok: true });
});

// ---------------- STAFF ----------------
router.use(authenticate);

router.get('/incidents/:id/recommended-teams', requireRole('ADMIN', 'DISPATCHER'), async (req, res) => {
  const inc = await mustGetIncident(req.params.id);
  const ranked = await rankTeams(inc);
  await audit(req.user, 'Viewed recommended response teams', { incidentId: inc.id, detail: `Recommended unit: ${ranked.recommendedUnit}`, ip: req.ip });
  res.json(ranked);
});

router.get('/incidents', async (req, res) => {
  const u = req.user, f = req.query;
  const where = [], params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('?', '$' + params.length)); };
  if (u.role === 'RESPONDER') { if (!u.teamId) return res.json({ items: [], total: 0 }); add('team_id = ?', u.teamId); }
  if (f.status === 'active') where.push("status not in ('RESOLVED','REJECTED')");
  else if (f.status && f.status !== 'all') add('status = ?', String(f.status));
  if (f.type) add('type = ?', String(f.type));
  if (f.severity) add('severity = ?', String(f.severity));
  if (f.teamId) add('team_id = ?', String(f.teamId));
  if (f.location) add('lower(address) like ?', `%${String(f.location).toLowerCase()}%`);
  if (f.q) add('(lower(title) like ? or lower(id) like ?)', `%${String(f.q).toLowerCase()}%`);
  if (f.from && !isNaN(Date.parse(f.from))) add('created_at >= ?', new Date(f.from));
  if (f.to && !isNaN(Date.parse(f.to))) add('created_at <= ?', new Date(new Date(f.to).getTime() + 86400000 - 1));
  const w = where.length ? 'where ' + where.join(' and ') : '';
  const limit = Math.min(Number(f.limit) || 25, 200), offset = Number(f.offset) || 0;
  const items = await q(`select ${INCIDENT_COLS} from incidents ${w} order by is_sos desc, created_at desc limit ${limit} offset ${offset}`, params);
  const [{ n }] = await q(`select count(*) as n from incidents ${w}`, params);
  res.json({ items: items.map(i => staffView(i, u.role)), total: Number(n) });
});

async function visible(req, id) {
  const inc = await mustGetIncident(id);
  if (req.user.role === 'RESPONDER' && inc.teamId !== req.user.teamId) {
    audit(req.user, 'Permission denied', { incidentId: id, detail: 'Responder opened an incident not assigned to their team', outcome: 'DENIED', ip: req.ip });
    throw new HttpError(403, 'This incident is not assigned to your team');
  }
  return inc;
}

router.get('/incidents/:id', async (req, res) => {
  const inc = await visible(req, req.params.id);
  const [img] = req.user.role === 'VIEWER' ? [] : await q('select data from incident_images where incident_id=$1', [inc.id]);
  const [media] = req.user.role === 'VIEWER' ? [] : await q('select mime_type,data,size_bytes from incident_media where incident_id=$1', [inc.id]);
  const [team] = inc.teamId ? await q('select id,name,base,status from teams where id=$1', [inc.teamId]) : [];
  res.json({ incident: staffView(inc, req.user.role), events: await getEvents(inc.id), image: img?.data || null, video: media?.data || null, videoMimeType: media?.mimeType || null, videoSizeBytes: media?.sizeBytes || null, team: team || null });
});

router.post('/incidents/:id/verify', requireRole('ADMIN', 'DISPATCHER'), async (req, res) => {
  const b = parse(z.object({ severity: z.enum(SEVERITIES), type: z.enum(TYPES).optional() }), req.body);
  const inc = await mustGetIncident(req.params.id);
  if (inc.status !== 'REPORTED') throw new HttpError(400, 'Only newly reported incidents can be verified');
  const decision = b.severity === inc.aiSeverity ? 'ACCEPTED' : 'OVERRIDDEN';
  await q('update incidents set severity=$2, type=$3, ai_decision=$4 where id=$1', [inc.id, b.severity, b.type || inc.type, decision]);
  await moveTo(inc, 'VERIFIED', req.user);
  await audit(req.user, 'Verified incident', { incidentId: inc.id, detail: `AI suggested ${inc.aiSeverity} (${Math.round(inc.aiConfidence * 100)}%); final priority ${b.severity} → ${decision}`, ip: req.ip });
  const [autoSetting] = await q("select value from system_settings where key='auto_dispatch'");
  let autoAssigned = false;
  const verifiedIncident = { ...inc, type: b.type || inc.type, severity: b.severity, status: 'VERIFIED' };
  if (autoSetting?.value === 'true' && inc.lat != null && inc.lng != null) {
    const attempts = await q('select team_id from incident_dispatch_attempts where incident_id=$1', [inc.id]);
    const ranked = await rankTeams(verifiedIncident, attempts.map(a => a.teamId));
    for (const team of ranked.teams.filter(candidate => candidate.distanceKm != null)) {
      try {
        await assignTeam(verifiedIncident, team.id, { id: null, name: 'System', role: 'SYSTEM' }, { ip: req.ip, automatic: true, distance: team.distanceKm });
        autoAssigned = true;
        break;
      } catch (error) {
        if (error.status !== 409) throw error;
      }
    }
  }
  await notify('ops', 'Incident verified', `${inc.id} — ${b.severity} priority, ${autoAssigned ? 'auto-assigned to a response team' : 'ready for dispatch'}`, 'info', inc.id);
  emailReporter(inc, `RapidResQ: your report ${inc.id} is verified`, 'Our control room has verified your report. A response team will be assigned shortly.');
  await broadcast(inc.id);
  res.json({ ok: true });
});

router.post('/incidents/:id/reject', requireRole('ADMIN', 'DISPATCHER'), async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
  const inc = await mustGetIncident(req.params.id);
  if (!['REPORTED', 'VERIFIED'].includes(inc.status)) throw new HttpError(400, 'Cannot reject at this stage');
  await moveTo(inc, 'REJECTED', req.user, reason);
  await audit(req.user, 'Rejected report', { incidentId: inc.id, detail: reason, ip: req.ip });
  emailReporter(inc, `RapidResQ: report ${inc.id} could not be verified`, `We could not verify this report. Reason: ${reason}`);
  await broadcast(inc.id);
  res.json({ ok: true });
});

router.patch('/incidents/:id/priority', requireRole('ADMIN', 'DISPATCHER'), async (req, res) => {
  const { severity } = parse(z.object({ severity: z.enum(SEVERITIES) }), req.body);
  const inc = await mustGetIncident(req.params.id);
  if (['RESOLVED', 'REJECTED'].includes(inc.status)) throw new HttpError(400, 'Incident is closed');
  const decision = severity === inc.aiSeverity ? 'ACCEPTED' : 'OVERRIDDEN';
  await q('update incidents set severity=$2, ai_decision=$3 where id=$1', [inc.id, severity, decision]);
  await addEvent(inc.id, null, `Priority set to ${severity}`, req.user);
  await audit(req.user, 'Changed priority', { incidentId: inc.id, detail: `${inc.severity || 'unset'} → ${severity}; AI suggested ${inc.aiSeverity} → ${decision}`, ip: req.ip });
  await broadcast(inc.id);
  res.json({ ok: true });
});

router.post('/incidents/:id/assign', requireRole('ADMIN', 'DISPATCHER'), async (req, res) => {
  const { teamId } = parse(z.object({ teamId: z.string().min(1) }), req.body);
  const inc = await mustGetIncident(req.params.id);
  if (!['VERIFIED', 'ASSIGNED'].includes(inc.status)) throw new HttpError(400, 'Incident must be verified (and not yet accepted) to assign');
  await assignTeam(inc, teamId, req.user, { ip: req.ip });
  res.json({ ok: true });
});

router.post('/incidents/:id/status', requireRole('RESPONDER', 'ADMIN'), async (req, res) => {
  const { status, note, expectedStatus } = parse(z.object({ status: z.enum(['ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'RESOLVED']), note: z.string().trim().max(500).optional(), expectedStatus: z.enum(FLOW).optional() }), req.body);
  const inc = await visible(req, req.params.id);
  if (expectedStatus && inc.status !== expectedStatus) throw new HttpError(409, 'This incident changed while you were offline. Refresh it before updating again.');
  if (FLOW.indexOf(status) !== FLOW.indexOf(inc.status) + 1 || FLOW.indexOf(inc.status) < FLOW.indexOf('ASSIGNED'))
    throw new HttpError(400, `Cannot move from ${inc.status} to ${status}`);
  await moveTo(inc, status, req.user, note || null);
  if (inc.teamId && status !== 'EN_ROUTE') {
    await q('update teams set last_lat=null,last_lng=null,last_seen_at=null where id=$1', [inc.teamId]);
  }
  if (status === 'RESOLVED') await q("update teams set status='AVAILABLE' where id=$1", [inc.teamId]);
  await audit(req.user, `Status → ${status}`, { incidentId: inc.id, detail: note || null, ip: req.ip });
  await notify('ops', LABEL[status], `${inc.id} — ${inc.type}, ${inc.address}`, status === 'RESOLVED' ? 'success' : 'info', inc.id);
  if (['EN_ROUTE', 'RESOLVED'].includes(status)) emailReporter(inc, `RapidResQ: ${LABEL[status]} (${inc.id})`,
    status === 'RESOLVED' ? 'Your reported incident has been resolved. Please rate the response using the tracking link below.' : 'A responder is on the way to your location.');
  await broadcast(inc.id); await broadcastTeams();
  res.json({ ok: true });
});

router.post('/incidents/:id/notes', requireRole('ADMIN', 'DISPATCHER', 'RESPONDER'), async (req, res) => {
  const { note } = parse(z.object({ note: z.string().trim().min(1).max(500) }), req.body);
  const inc = await visible(req, req.params.id);
  await addEvent(inc.id, null, 'Note added', req.user, note);
  await audit(req.user, 'Added note', { incidentId: inc.id, ip: req.ip });
  await broadcast(inc.id);
  res.json({ ok: true });
});

export default router;
