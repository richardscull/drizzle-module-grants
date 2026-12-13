import assert from 'node:assert/strict';
import process from 'node:process';
import { sql } from 'drizzle-orm';
import { drizzle as nodePg } from 'drizzle-orm/node-postgres';
import { drizzle as postgresJs } from 'drizzle-orm/postgres-js';
import { setLocalRole } from 'drizzle-module-grants';
import { reader, records, writer } from './schema.ts';

const { direct, password } = JSON.parse(process.env.SCOPE_TEST!);
const url = `postgres://app:${password}@127.0.0.1:${direct}/lab`;
const clients = [
  nodePg({ connection: { connectionString: url, max: 1 } }),
  postgresJs({ connection: { url, max: 1 } }),
];
for (const db of clients) {
  const identity = () =>
    db.execute<{ role: string }>(sql`select current_user::text as role`, 'objects');
  try {
    await db.transaction(async (tx) => {
      await setLocalRole(tx, reader);
      const rows = await tx.select().from(records);
      assert.deepEqual(rows, [{ owner: 'reader', amount: 2 }]);
    });
    assert.equal((await identity())[0].role, 'app');
    await assert.rejects(
      db.transaction(async (tx) => {
        await setLocalRole(tx, writer);
        assert.equal((await tx.select().from(records))[0].owner, 'writer');
        throw new Error('rollback');
      }),
      /rollback/,
    );
    assert.equal((await identity())[0].role, 'app');
  } finally {
    await db.$client.end();
  }
}
console.log('Transaction role and reset passed with node-postgres and postgres-js');
