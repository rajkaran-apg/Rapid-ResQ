import crypto from 'node:crypto';
import { q, transaction, isMemoryDatabase } from './db.js';
import { uid } from './http.js';
import { emit } from './realtime.js';

const FIELDS = ['id', 'at', 'actorId', 'actorName', 'actorRole', 'action', 'incidentId', 'detail', 'outcome', 'ip'];
const canonical = value => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
};
const payloadFor = row => Object.fromEntries(FIELDS.map(key => [key, key === 'at' ? new Date(row[key]).toISOString() : row[key] ?? null]));
const hashRecord = (prevHash, row) => crypto.createHash('sha256').update(prevHash + canonical(payloadFor(row))).digest('hex');

// pg-mem has no cross-process advisory locks. Serialize its test/local writes here.
let localQueue = Promise.resolve();
async function withLocalLock(fn) {
  let release;
  const previous = localQueue;
  localQueue = new Promise(resolve => { release = resolve; });
  await previous;
  try { return await fn(); } finally { release(); }
}

/** Record who did what, when, on which incident. Never throws. */
export async function audit(actor, action, { incidentId = null, detail = null, outcome = 'SUCCESS', ip = null } = {}) {
  try {
    const row = { id: uid(), at: new Date(), actorId: actor?.id ?? null, actorName: actor?.name ?? 'Anonymous', actorRole: actor?.role ?? 'PUBLIC', action, incidentId, detail, outcome, ip };
    const insert = () => transaction(async (tx, client) => {
      if (!isMemoryDatabase()) await client.query('select pg_advisory_xact_lock($1)', [71402931]);
      const [last] = await tx('select seq,record_hash from audit_logs where record_hash is not null order by seq desc limit 1');
      const [{ nextSeq }] = await tx('select coalesce(max(seq),0)+1 as next_seq from audit_logs');
      const seq = Number(nextSeq), prevHash = last?.recordHash || '';
      const recordHash = hashRecord(prevHash, row);
      await tx(`insert into audit_logs(id,at,actor_id,actor_name,actor_role,action,incident_id,detail,outcome,ip,seq,prev_hash,record_hash)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [row.id, row.at, row.actorId, row.actorName, row.actorRole, row.action, row.incidentId, row.detail, row.outcome, row.ip, seq, prevHash, recordHash]);
    });
    if (isMemoryDatabase()) await withLocalLock(insert); else await insert();
    emit('role:ADMIN', 'audit:new', { ...row, at: row.at.toISOString() });
  } catch (error) { console.error('audit failed', error.message); }
}

/** Verify hashed rows in order. Unhashed pre-migration rows are surfaced as legacy. */
export async function verifyAuditChain() {
  const rows = await q('select id,at,actor_id,actor_name,actor_role,action,incident_id,detail,outcome,ip,seq,prev_hash,record_hash from audit_logs order by seq asc, at asc');
  const hashed = rows.filter(row => row.recordHash);
  let previous = '';
  for (const row of hashed) {
    if ((row.prevHash || '') !== previous || hashRecord(previous, row) !== row.recordHash) {
      return { valid: false, total: rows.length, checked: hashed.length, legacy: rows.length - hashed.length, firstBrokenSeq: row.seq, latestHash: previous || null };
    }
    previous = row.recordHash;
  }
  return { valid: true, total: rows.length, checked: hashed.length, legacy: rows.length - hashed.length, firstBrokenSeq: null, latestHash: previous || null };
}
