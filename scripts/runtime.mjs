import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { drizzle } from 'drizzle-orm/postgres';
import { sql } from 'drizzle-orm/sql';
import { createScopes } from 'drizzle-module-grants';

// Stop at the driver boundary to isolate wrapper cost.
const db = drizzle('postgres://localhost:1/unused');
const item = db.execute('select 1');
const makeRole = () => db.execute(sql`select pg_catalog.set_config('role', ${'reader'}, true)`);
const role = makeRole();
const { reader } = createScopes(db, { reader: 'reader' });
const statement = role.getQuery().sql;
db.batch = async ([first, second]) => [
  undefined,
  first.getQuery().sql === statement && second === item ? 1 : 0,
];
const cases = [
  ['manual cached', async () => (await db.batch([role, item]))[1]],
  ['scope.run', () => reader.run(item)],
  ['scope.run callback', () => reader.run(() => item)],
  ['manual rebuild', async () => (await db.batch([makeRole(), item]))[1]],
];
async function time(fn, count) {
  let sum = 0;
  const start = performance.now();
  for (let i = 0; i < count; i++) sum += await fn();
  const elapsed = performance.now() - start;
  assert.equal(sum, count);
  return Math.round((elapsed * 1e6) / count);
}
function report(label, unit, values) {
  const sorted = values.toSorted((a, b) => a - b);
  console.log(
    `${label}: ${sorted[Math.floor(sorted.length / 2)]} ${unit} median (${sorted[0]} to ${sorted.at(-1)})`,
  );
}
console.log(process.versions.bun ? `Bun ${process.versions.bun}` : `Node ${process.version}`);
for (const [, fn] of cases) await time(fn, 20000);
const measurements = cases.map(() => []);
for (let i = 0; i < 7; i++) {
  for (let j = 0; j < cases.length; j++) {
    const index = (i + j) % cases.length;
    measurements[index].push(await time(cases[index][1], 50000));
  }
}
cases.forEach(([label], i) => report(label, 'ns/op', measurements[i]));
assert.equal(db.$client.size, 0);
await db.$client.end();

const args = process.versions.bun ? [] : ['--expose-gc'];
const samples = Array.from({ length: 5 }, () =>
  JSON.parse(execFileSync(process.execPath, [...args, 'scripts/heap.mjs'], { encoding: 'utf8' })),
);
for (const name of Object.keys(samples[0])) {
  report(
    name,
    'bytes post-GC',
    samples.map((sample) => sample[name]),
  );
}
