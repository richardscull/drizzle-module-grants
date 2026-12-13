import assert from 'node:assert/strict';
import { integer, pgTable } from 'drizzle-orm/pg-core';
import { drizzle, PgError } from 'drizzle-orm/postgres';
import { type Builders, createScopes } from 'drizzle-module-grants';
import { withDatabase } from '../../scripts/database.mjs';

const matches = pgTable('matches', { id: integer().primaryKey() });
const insert = (q: Builders) => q.insert(matches).values({ id: 11 });
const pair = (q: Builders) => [insert(q), insert(q)] as const;

async function duplicateIndex(query: PromiseLike<unknown>) {
  try {
    await query;
  } catch (error) {
    assert(error instanceof Error && error.cause instanceof PgError);
    assert.equal(error.cause.code, '23505');
    return error.cause.failedQueryIndex;
  }
  assert.fail('Expected a duplicate match');
}

type Database = { direct: number; ownerPassword: string; password: string };

await withDatabase('.', false, async ({ direct, ownerPassword, password }: Database) => {
  const connection = { host: '127.0.0.1', port: direct, database: 'lab' };
  const owner = drizzle({
    connection: { ...connection, user: 'postgres', password: ownerPassword },
  });
  const db = drizzle({ connection: { ...connection, user: 'app', password } });
  try {
    await owner.execute('CREATE ROLE match_recorder');
    await owner.execute('GRANT match_recorder TO app WITH INHERIT FALSE, SET TRUE');
    await owner.execute('CREATE TABLE matches (id integer PRIMARY KEY)');
    await owner.execute('GRANT SELECT, INSERT ON matches TO app, match_recorder');
    const { arena } = createScopes(db, { arena: 'match_recorder' });
    const plain = await duplicateIndex(db.batch(pair(db)));
    const scoped = await duplicateIndex(arena.batch(pair));
    assert.equal(plain, 1);
    assert.deepEqual(await db.select().from(matches), []);
    await insert(db);
    assert.equal(await duplicateIndex(arena.batch(pair)), 0);
    const single = await duplicateIndex(insert(db));
    const run = await duplicateIndex(arena.run(insert));
    assert.deepEqual({ batch: scoped, run }, { batch: plain, run: single });
    await owner.execute('REVOKE match_recorder FROM app');
    await assert.rejects(arena.batch(pair), (error) => {
      assert(error instanceof Error && error.cause instanceof PgError);
      assert.equal(error.cause.code, '42501');
      assert.equal(error.cause.failedQueryIndex, undefined);
      return true;
    });
  } finally {
    await Promise.all([owner.$client.end(), db.$client.end()]);
  }
});
