import assert from 'node:assert/strict';
import test from 'node:test';
import { drizzle } from 'drizzle-orm/postgres';
import { createScopes } from 'drizzle-module-grants';

function fixture(t) {
  const db = drizzle('postgres://localhost:1/unused');
  t.after(() => db.$client.end());
  const calls = [];
  db.batch = async (items, options) => {
    calls.push({ items, options });
    return items.map((item) => item.getQuery().sql);
  };
  return { db, calls };
}

test('validates the native pool and role configuration before serving requests', (t) => {
  const { db, calls } = fixture(t);
  assert.throws(() => createScopes(drizzle.mock(), { a: 'reader' }), /pooled/);
  assert.throws(() => createScopes(db, {}), /At least one/);
  for (const value of [
    null,
    undefined,
    42,
    '',
    'NONE',
    'none',
    'pg_read_all_data',
    'PG_reader',
    ' reader',
    'reader ',
    'x\n',
    'a.b',
    'a"b',
    'x'.repeat(64),
  ]) {
    assert.throws(() => createScopes(db, { a: value }), /Invalid PostgreSQL role/);
  }
  assert.doesNotThrow(() => createScopes(db, { a: 'a'.repeat(63) }));
  assert.doesNotThrow(() => createScopes(db, { a: 'West Realm-1' }));
  assert.equal(calls.length, 0);
  assert.equal(db.$client.size, 0);
});

test('snapshots own mappings and freezes handles without a prototype lookup', async (t) => {
  const { db } = fixture(t);
  const roles = Object.assign(Object.create({ other: 'other' }), { matches: 'matches_runtime' });
  const scopes = createScopes(db, roles);
  roles.matches = 'changed';
  assert.equal(scopes.other, undefined);
  assert.equal(scopes.constructor, undefined);
  assert(Object.isFrozen(scopes) && Object.isFrozen(scopes.matches));
  const { run } = scopes.matches;
  assert.equal(await run((q) => q.execute('select 1')), 'select 1');
});

test('rejects native async builders before they can execute a query outside the batch', async (t) => {
  const { db, calls } = fixture(t);
  const { reader } = createScopes(db, { reader: 'reader' });
  let invoked = false;
  const build = async () => {
    invoked = true;
  };
  await assert.rejects(reader.run(build), /synchronous/);
  await assert.rejects(reader.batch(build.bind(null)), /synchronous/);
  assert.equal(invoked, false);
  assert.equal(calls.length, 0);
});

test('one role prefix per operation, reused across calls, no input mutation', async (t) => {
  const { db, calls } = fixture(t);
  const { a, b } = createScopes(db, { a: 'reader', b: 'writer' });
  const options = { readOnly: true };
  const items = Object.freeze([db.execute('select 1'), db.execute('select 2')]);
  assert.deepEqual(await a.batch(items, options), ['select 1', 'select 2']);
  assert.equal(await a.run(items[0]), 'select 1');
  assert.deepEqual(await b.batch((q) => [q.execute('select 3')]), ['select 3']);
  assert.equal(calls[0].options, options);
  assert.equal(calls[0].items[0], calls[1].items[0]);
  for (const {
    items: [role],
  } of calls) {
    assert.equal(role.getQuery().sql, "select pg_catalog.set_config('role', $1, true)");
  }
  assert.deepEqual(
    calls.map(({ items: [role] }) => role.getQuery().params),
    [['reader'], ['reader'], ['writer']],
  );
  assert.equal(items.length, 2);
  await assert.rejects(a.batch([]), /non-empty/);
  await assert.rejects(
    a.batch(() => []),
    /non-empty/,
  );
  assert.equal(calls.length, 3);
});

test('does not retry, fall back to unscoped SQL or replace the driver error', async (t) => {
  const { db } = fixture(t);
  const { a } = createScopes(db, { a: 'reader' });
  const failure = new Error('driver error');
  let attempts = 0;
  db.batch = async () => {
    attempts++;
    throw failure;
  };
  await assert.rejects(
    a.run((q) => q.execute('select 1')),
    (err) => err === failure,
  );
  assert.equal(attempts, 1);
  const config = { isolationLevel: 'serializable' };
  db.transaction = async (work, received) => {
    assert.equal(received, config);
    return work({
      execute: async () => {
        throw failure;
      },
    });
  };
  await assert.rejects(
    a.transaction(() => assert.fail('role failed'), config),
    (err) => err === failure,
  );
});
