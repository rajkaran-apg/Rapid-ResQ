import pg from 'pg';
import { config } from './config.js';

let pool;
let memoryDatabase = false;
const camel = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), v]));

/** Run a query; rows come back with camelCase keys. */
export const q = async (text, params = []) => (await pool.query(text, params)).rows.map(camel);
export const isMemoryDatabase = () => memoryDatabase;

/** Run related writes atomically and expose rows with the usual camelCase keys. */
export async function transaction(fn) {
  const client = await pool.connect();
  const query = async (text, params = []) => (await client.query(text, params)).rows.map(camel);
  try {
    await client.query('begin');
    const result = await fn(query, client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally { client.release(); }
}

const SCHEMA = [
  `create table if not exists users (
    id text primary key, name text not null, email text not null unique, phone text,
    password_hash text not null, role text not null, team_id text,
    email_verified boolean not null default false, active boolean not null default true,
    failed_attempts integer not null default 0, locked_until timestamptz,
    created_at timestamptz not null default now())`,
  `alter table users add column if not exists token_version integer not null default 0`,
  `create table if not exists teams (
    id text primary key, name text not null unique, base text, status text not null default 'AVAILABLE',
    unit_type text not null default 'General', base_lat double precision, base_lng double precision,
    last_lat double precision, last_lng double precision, last_seen_at timestamptz,
    created_at timestamptz not null default now())`,
  `alter table teams add column if not exists unit_type text not null default 'General'`,
  `alter table teams add column if not exists base_lat double precision`,
  `alter table teams add column if not exists base_lng double precision`,
  `alter table teams add column if not exists last_lat double precision`,
  `alter table teams add column if not exists last_lng double precision`,
  `alter table teams add column if not exists last_seen_at timestamptz`,
  `create table if not exists incidents (
    id text primary key, type text not null, severity text, status text not null default 'REPORTED',
    title text not null, description text not null default '', address text not null,
    lat double precision, lng double precision,
    reporter_name text not null, reporter_phone text, reporter_email text,
    is_sos boolean not null default false, client_request_id text, sos_edit_token_hash text, possible_duplicate_of text,
    escalation_count integer not null default 0,
    team_id text, ai_type text, ai_severity text, ai_confidence double precision, ai_decision text,
    ai_summary text, ai_spam_score integer, ai_recommended_unit text, ai_source text,
    created_at timestamptz not null default now(),
    verified_at timestamptz, assigned_at timestamptz, accepted_at timestamptz,
    en_route_at timestamptz, on_site_at timestamptz, resolved_at timestamptz,
    rating integer, review text)`,
  `alter table incidents add column if not exists ai_summary text`,
  `alter table incidents add column if not exists ai_spam_score integer`,
  `alter table incidents add column if not exists ai_recommended_unit text`,
  `alter table incidents add column if not exists ai_source text`,
  `create table if not exists incident_images (incident_id text primary key, data text not null)`,
  `create table if not exists incident_media (incident_id text primary key, mime_type text not null, data text not null, size_bytes integer not null, created_at timestamptz not null default now())`,
  `create table if not exists incident_events (
    id text primary key, incident_id text not null, at timestamptz not null default now(),
    status text, label text not null, actor_name text, actor_role text, note text)`,
  `create table if not exists audit_logs (
    id text primary key, at timestamptz not null default now(), actor_id text, actor_name text, actor_role text,
    action text not null, incident_id text, detail text, outcome text not null default 'SUCCESS', ip text)`,
  `alter table audit_logs add column if not exists seq integer`,
  `alter table audit_logs add column if not exists prev_hash text`,
  `alter table audit_logs add column if not exists record_hash text`,
  `create table if not exists notifications (
    id text primary key, at timestamptz not null default now(), audience text not null,
    title text not null, body text not null, level text not null default 'info', incident_id text)`,
  `create table if not exists push_subscriptions (
    id text primary key, user_id text not null, provider text not null, endpoint text not null unique,
    subscription_json text, updated_at timestamptz not null default now())`,
  `create index if not exists idx_push_subscriptions_user on push_subscriptions(user_id,provider)`,
  `create table if not exists system_settings (key text primary key, value text not null)`,
  `create table if not exists incident_dispatch_attempts (
    incident_id text not null, team_id text not null, attempted_at timestamptz not null default now(), primary key (incident_id, team_id))`,
  `create table if not exists otps (
    id text primary key, user_id text not null, purpose text not null, code_hash text not null,
    expires_at timestamptz not null, attempts integer not null default 0)`,
  `alter table incidents add column if not exists is_sos boolean not null default false`,
  `alter table incidents add column if not exists client_request_id text`,
  `alter table incidents add column if not exists sos_edit_token_hash text`,
  `alter table incidents add column if not exists possible_duplicate_of text`,
  `alter table incidents add column if not exists escalation_count integer not null default 0`,
  `alter table incidents alter column reporter_phone drop not null`,
  `create unique index if not exists idx_incidents_client_request on incidents (client_request_id)`,
  `create index if not exists idx_incidents_status on incidents (status)`,
  `create index if not exists idx_incidents_created on incidents (created_at)`,
  `create index if not exists idx_incidents_team_status on incidents (team_id, status)`,
  `create index if not exists idx_events_incident on incident_events (incident_id)`,
  `create unique index if not exists idx_audit_logs_seq on audit_logs(seq)`
];

export async function initDb() {
  memoryDatabase = false;
  const databaseUrl = config.env === 'test' ? config.testDatabaseUrl : config.databaseUrl;
  if (databaseUrl) {
    const local = /localhost|127\.0\.0\.1/.test(databaseUrl);
    pool = new pg.Pool({
      connectionString: databaseUrl,
      ssl: local ? false : { rejectUnauthorized: true },
      max: 10
    });
  } else if (config.env !== 'production') {
    const { newDb } = await import('pg-mem');
    const { Pool } = newDb().adapters.createPg();
    pool = new Pool();
    memoryDatabase = true;
    if (config.env !== 'test') console.warn('\n⚠  DATABASE_URL not set → using a TEMPORARY in-memory database. Data is lost on restart.\n   Set DATABASE_URL (free Neon/Supabase Postgres) for real persistence.\n');
  } else {
    throw new Error('DATABASE_URL is required in production');
  }
  for (const sql of SCHEMA) await pool.query(sql);
  await pool.query("insert into system_settings(key,value) values('auto_dispatch','false') on conflict(key) do nothing");
}
export const closeDb = () => pool?.end();
