import assert from 'node:assert/strict';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres';
import { createScopes } from 'drizzle-module-grants';
import {
  profiles,
  reader as readerRole,
  records,
  restricted as restrictedRole,
  writer as writerRole,
} from './schema.ts';

const { direct, proxy, password } = JSON.parse(process.env.SCOPE_TEST);
const identity = sql`select current_user::text as who, pg_backend_pid() as pid`;
const visible = sql`select current_user::text as who, pg_backend_pid() as pid, owner, amount from records`;
const write = sql`update records set amount = amount + 1 returning amount`;
const hasCause = (pattern) => (error) => {
  for (let e = error; e; e = e.cause) if (pattern.test(`${e.code} ${e.message}`)) return true;
  return false;
};
for (const port of [direct, proxy].filter(Boolean)) {
  const pooler = port === proxy;
  const db = drizzle({
    connection: {
      url: `postgres://app:${password}@127.0.0.1:${port}/lab`,
      max: pooler ? 4 : 1,
      pooler,
      acquireTimeoutMillis: 2000,
    },
  });
  const { writer, reader, restricted } = createScopes(db, {
    writer: writerRole,
    reader: readerRole,
    restricted: restrictedRole,
  });
  try {
    for (let i = 0; ; i++) {
      try {
        await db.execute(identity);
        break;
      } catch (error) {
        if (i >= 50) throw error;
        await delay(100);
      }
    }
    const [{ pid }] = await db.execute(identity, 'objects');
    async function reset() {
      assert.deepEqual(await db.execute(identity, 'objects'), [{ who: 'app', pid }]);
    }
    const batch = db.batch;
    const statements = [];
    db.batch = async (items, options) => {
      const response = await batch.call(db, items, { ...options, metrics: true });
      statements.push(response.metrics.statements);
      assert.equal(response.metrics.writes, 1);
      assert.equal(response.metrics.roundTrips, 1);
      return response;
    };
    const joined = await reader.run((q) =>
      q
        .select({ name: profiles.displayName, amount: records.amount })
        .from(records)
        .innerJoin(profiles, eq(records.owner, profiles.owner)),
    );
    const identities = await reader.batch((q) =>
      Array.from({ length: 8 }, () => q.execute(identity, 'objects')),
    );
    db.batch = batch;
    assert.deepEqual(statements, [4, 11]);
    assert.equal(identities.length, 8);
    for (const rows of identities) assert.deepEqual(rows, [{ who: 'reader', pid }]);
    assert.deepEqual(joined, [{ name: 'Reader', amount: 2 }]);
    await assert.rejects(
      reader.run((q) => q.select().from(profiles)),
      hasCause(/42501|permission denied/),
    );
    await reset();
    await assert.rejects(db.execute(visible).execute(), hasCause(/42501|permission denied/));
    await assert.rejects(
      reader.run((q) => q.execute(write)),
      hasCause(/42501|permission denied/),
    );
    await reset();
    const prepared = db
      .select()
      .from(records)
      .where(eq(records.owner, sql.placeholder('name')))
      .prepare('by_owner');
    const [{ amount: initial }] = await writer.run((q) => q.select().from(records));
    assert.deepEqual(await reader.run(prepared.bind({ name: 'writer' })), []);
    assert.deepEqual(await writer.run(prepared.bind({ name: 'writer' })), [
      { owner: 'writer', amount: initial },
    ]);
    const [update, rows] = await writer.batch((q) => [q.execute(write), q.select().from(records)]);
    assert.equal(update.rows[0].amount, initial + 1);
    assert.deepEqual(rows, [{ owner: 'writer', amount: initial + 1 }]);
    await assert.rejects(
      writer.batch([db.execute(write), db.execute('select 1/0')]),
      hasCause(/22012|division by zero/),
    );
    await assert.rejects(
      writer.run(db.execute(write), { readOnly: true }),
      hasCause(/25006|read-only/),
    );
    const stop = new Error('application rollback');
    await assert.rejects(
      writer.transaction(async (tx) => {
        assert.equal((await tx.execute(write)).rows[0].amount, initial + 2);
        throw stop;
      }),
      (e) => e === stop,
    );
    await reset();
    const value = await writer.transaction(
      async (tx) => {
        assert.deepEqual(await tx.execute(identity, 'objects'), [{ who: 'writer', pid }]);
        await assert.rejects(
          reader.run(db.execute(identity)),
          hasCause(/inside its own transaction/i),
        );
        await assert.rejects(
          writer.transaction(async () => {}),
          hasCause(/inside its own transaction/i),
        );
        return (await tx.select().from(records))[0].amount;
      },
      { accessMode: 'read only', isolationLevel: 'repeatable read' },
    );
    assert.equal(value, initial + 1);
    await reset();

    await Promise.all(
      Array.from({ length: 128 }, async (_, i) => {
        const owner = i % 2 ? 'writer' : 'reader';
        const scope = i % 2 ? writer : reader;
        const result = await scope.run((q) => q.execute(visible, 'objects'));
        assert.deepEqual(result, [{ who: owner, pid, owner, amount: i % 2 ? initial + 1 : 2 }]);
        await reset();
      }),
    );
    // A missing role grant must fail even if the callback never issues SQL.
    const denied = hasCause(/42501|permission denied/);
    await assert.rejects(
      restricted.run((q) => q.execute(identity)),
      denied,
    );
    let called = false;
    await assert.rejects(
      restricted.transaction(async () => {
        called = true;
      }),
      denied,
    );
    assert.equal(called, false);
    await reset();
    assert.equal((await reader.run((q) => q.execute(visible))).rows[0].owner, 'reader');
    console.log(
      `${process.versions.bun ? 'Bun' : 'Node'} ${pooler ? 'pooled' : 'direct'}: column grants, one-trip join, RLS, rollback, guard, prepared queries and 128 concurrent reads passed on PID ${pid}`,
    );
  } finally {
    await db.$client.end();
  }
}
