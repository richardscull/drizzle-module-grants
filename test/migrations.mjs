import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { alias, pgSchema, text } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres';
import { migrate } from 'drizzle-orm/postgres/migrator';
import { generate, grant } from 'drizzle-module-grants/migrations';
import { app, profiles, reader, records, writer } from './schema.ts';

const schema = fileURLToPath(new URL('./schema.ts', import.meta.url));

function fixture(t) {
  const out = mkdtempSync(join(tmpdir(), 'scope-migrations-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  return { schema, out, login: app };
}

test('rejects invalid column names, permissions and table aliases', () => {
  assert.throws(() => grant(reader, profiles, { select: ['display_name'] }), /Unknown column/);
  assert.throws(() => grant(reader, profiles, { select: [] }), /Invalid select/);
  assert.throws(() => grant(reader, profiles, { delete: ['email'] }), /Invalid delete/);
  assert.throws(() => grant(reader, profiles, { drop: true }), /Invalid table permission/);
  assert.throws(() => grant(reader, alias(profiles, 'p'), { select: true }), /schema table/);
});

test('rejects conflicting grants before generating a migration', async (t) => {
  const options = fixture(t);
  const all = grant(reader, profiles, { select: true });
  const partial = grant(reader, profiles, { select: ['owner'] });
  await assert.rejects(generate({ ...options, grants: [all, partial] }), /Duplicate select/);
  await assert.rejects(generate({ ...options, login: reader, grants: [all] }), /distinct/);
});

test('quotes physical table and column names and revokes the last role membership', async (t) => {
  const options = fixture(t);
  const table = pgSchema('account data').table('user list', { name: text('full"name') });
  const grants = [grant(reader, table, { select: ['name'] })];
  const file = await generate({ ...options, grants });
  const sql = readFileSync(file, 'utf8');
  assert.match(sql, /GRANT USAGE ON SCHEMA "account data" TO "reader";/);
  assert.match(
    sql,
    /GRANT SELECT \("full""name"\) ON TABLE "account data"\."user list" TO "reader";/,
  );
  const removed = await generate({ ...options, grants: [] });
  assert.match(readFileSync(removed, 'utf8'), /REVOKE "reader" FROM "app";/);
});

test('reads an existing permission snapshot and leaves its history intact', async (t) => {
  const options = fixture(t);
  const original = [grant(reader, profiles, { select: true })];
  const first = await generate({ ...options, grants: original });
  const snapshot = join(dirname(first), 'scopes.json');
  const history = JSON.stringify([
    ['membership', 'reader', 'app'],
    ['usage', 'reader', 'public'],
    ['select', 'reader', 'public', 'profiles'],
  ]);
  writeFileSync(snapshot, history);
  assert.equal(await generate({ ...options, grants: original }), undefined);
  const next = await generate({
    ...options,
    grants: [grant(reader, profiles, { select: ['owner'] })],
  });
  const sql = readFileSync(next, 'utf8');
  assert.match(sql, /REVOKE SELECT ON TABLE "public"\."profiles" FROM "reader";/);
  assert.match(sql, /GRANT SELECT \("owner"\) ON TABLE "public"\."profiles" TO "reader";/);
  assert.equal(readFileSync(snapshot, 'utf8'), history);
});

test('generates schema and permission changes in the same migration history', async (t) => {
  const options = fixture(t);
  const shared = [
    grant(reader, records, { select: true }),
    grant(writer, records, { select: true, update: ['amount'] }),
  ];
  const initial = [...shared, grant(reader, profiles, { select: true })];
  const file = await generate({ ...options, grants: initial });
  const sql = readFileSync(file, 'utf8');
  assert.match(sql, /CREATE ROLE "reader"/);
  assert.doesNotMatch(sql, /CREATE ROLE "app"/);
  assert.match(sql, /GRANT "reader" TO "app" WITH INHERIT FALSE, SET TRUE;/);
  assert.equal(await generate({ ...options, grants: initial.toReversed() }), undefined);
  const grants = [...shared, grant(reader, profiles, { select: ['owner', 'displayName'] })];
  const next = await generate({ ...options, grants });
  const change = readFileSync(next, 'utf8');
  assert.match(change, /REVOKE SELECT ON TABLE "public"\."profiles" FROM "reader";/);
  assert.match(
    change,
    /GRANT SELECT \("display_name", "owner"\) ON TABLE "public"\."profiles" TO "reader";/,
  );
  assert.doesNotMatch(change, /CREATE ROLE|CREATE TABLE/);
  assert.equal(readFileSync(file, 'utf8'), sql);
  assert.equal(await generate({ ...options, grants }), undefined);

  if (process.env.SCOPE_TEST) {
    const { direct, ownerPassword } = JSON.parse(process.env.SCOPE_TEST);
    const url = `postgres://postgres:${ownerPassword}@127.0.0.1:${direct}/lab`;
    const config = join(options.out, 'drizzle.config.ts');
    writeFileSync(
      config,
      `export default {
      dialect: 'postgresql',
      out: ${JSON.stringify(options.out)},
      dbCredentials: { url: process.env.MIGRATION_URL }
    };`,
    );
    execFileSync('drizzle-kit', ['migrate', '--config', config], {
      env: { ...process.env, MIGRATION_URL: url },
      stdio: 'inherit',
    });
    const db = drizzle(url);
    t.after(() => db.$client.end());
    await migrate(db, { migrationsFolder: options.out });
    await db.insert(records).values([
      { owner: 'writer', amount: 0 },
      { owner: 'reader', amount: 2 },
    ]);
    await db.insert(profiles).values([
      { owner: 'reader', displayName: 'Reader', email: 'reader@example.test' },
      { owner: 'writer', displayName: 'Writer' },
    ]);
  }
});
