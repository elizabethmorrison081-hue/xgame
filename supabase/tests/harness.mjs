// Loads the Apex migrations into an in-process Postgres (PGlite) with Supabase-like
// roles and auth helpers, so tests can call the functions the way the app does.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');

export async function createDb() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema extensions;
    create schema auth;
    grant usage on schema auth to anon, authenticated, service_role;
    grant usage on schema public to anon, authenticated, service_role;
    grant usage on schema extensions to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text unique, phone text unique, created_at timestamptz default now());
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(auth.jwt() ->> 'sub', '')::uuid
    $$;
    grant execute on function auth.jwt() to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated, service_role;
    create publication supabase_realtime;
    -- Supabase grants new public functions and tables to the API roles by default.
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  `);
  for (const file of fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
  }
  return db;
}

/**
 * Runs one statement as a role with JWT claims, like PostgREST does. Returns rows or throws.
 * Signed-in callers get iat and amr (signed in now, like a fresh login); who.claims overrides them.
 */
export async function as(db, who, text, params = []) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.role === 'service_role'
    ? { role: 'service_role' }
    : who.role === 'anon'
      ? { role: 'anon' }
      : {
          role: 'authenticated', sub: who.id, session_id: who.session, iat: now,
          amr: [{ method: 'password', timestamp: now }], ...(who.claims ?? {}),
        };
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify(claims)]);
  await db.query(`set role ${who.role}`);
  try {
    const r = await db.query(text, params);
    return r.rows;
  } finally {
    await db.query('reset role');
    await db.query(`select set_config('request.jwt.claims', '', false)`);
  }
}

export async function expectError(promise, code) {
  try {
    await promise;
  } catch (e) {
    if (code && !String(e.message).includes(code)) throw new Error(`expected error ${code}, got: ${e.message}`);
    return e.message;
  }
  throw new Error(`expected error ${code}, but it succeeded`);
}
