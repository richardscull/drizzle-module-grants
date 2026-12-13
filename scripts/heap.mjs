import assert from 'node:assert/strict';
import process from 'node:process';
import { setImmediate } from 'node:timers/promises';
import { drizzle } from 'drizzle-orm/postgres';
import { sql } from 'drizzle-orm/sql';
import { createScopes } from 'drizzle-module-grants';

const jsc = process.versions.bun ? await import('bun:jsc') : undefined;
const db = drizzle('postgres://localhost:1/unused');
const { reader } = createScopes(db, { reader: 'reader' });
db.batch = async ([prefix, query]) => [prefix, query.getQuery().params[0]];

async function heap() {
  await setImmediate();
  if (jsc) {
    globalThis.Bun.gc(true);
    return jsc.heapStats().heapSize;
  }
  globalThis.gc();
  return process.memoryUsage().heapUsed;
}

async function retained(size) {
  const roles = Object.fromEntries(Array.from({ length: size }, (_, i) => [`m${i}`, `r${i}`]));
  const before = await heap();
  const scopes = createScopes(db, roles);
  const live = await heap();
  assert.equal(Object.keys(scopes).length, size);
  return live - before;
}

async function requests(count) {
  for (let i = 0; i < count; i++) {
    const value = await reader.run((q) => q.execute(sql`select ${i}`));
    assert.equal(value, i);
  }
}

await retained(10000);
await requests(50000);
const baseline = await heap();
const live1k = await retained(1000);
const live10k = await retained(10000);
const dropped = await heap();
const released = dropped - baseline;
for (let i = 0; i < 5; i++) {
  await retained(1000);
  await retained(10000);
}
const start = await heap();
const after10MoreRegistries = start - dropped;
await requests(1000000);
const after1m = (await heap()) - start;
assert.equal(db.$client.size, 0);
await db.$client.end();
console.log(JSON.stringify({ live1k, live10k, released, after10MoreRegistries, after1m }));
