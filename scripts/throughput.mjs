import assert from 'node:assert/strict';
import process from 'node:process';
import { eq, inArray, sql } from 'drizzle-orm';
import { integer, pgTable } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres';
import { createScopes } from 'drizzle-module-grants';
import { withDatabase } from './database.mjs';

function setting(name, fallback, max) {
  const n = Number(process.env[name] ?? fallback);
  assert(Number.isInteger(n) && n > 0 && n <= max, `${name} must be an integer from 1 to ${max}`);
  return n;
}

const pool = setting('SCOPE_POOL', 16, 64);
const clients = setting('SCOPE_CLIENTS', pool, 256);
const count = setting('SCOPE_REQUESTS', 4096, 1000000);
const rounds = setting('SCOPE_ROUNDS', 5, 29);
assert(rounds % 2 === 1, 'Use an odd number of rounds for the median');
const warmup = Math.min(count, 1024);
const players = pgTable('players', { id: integer().primaryKey(), score: integer().notNull() });
const fields = { id: players.id, score: players.score, role: sql`current_user` };
const lookup = (db, id) => db.select(fields).from(players).where(eq(players.id, id));
const width = 8;

function ids(id) {
  return {
    id0: id,
    id1: id + 1,
    id2: id + 2,
    id3: id + 3,
    id4: id + 4,
    id5: id + 5,
    id6: id + 6,
    id7: id + 7,
  };
}

async function measure({ query, rows = 1, role = 'ranking', batch, write }, requests) {
  const times = new Float64Array(requests);
  async function worker(lane) {
    for (let i = lane; i < requests; i += clients) {
      const id = ((i * 7919) % (65536 - width)) + 1;
      const start = performance.now();
      const result = await query(id);
      times[i] = performance.now() - start;
      assert.equal(result.length, rows);
      let seen = 0;
      for (let j = 0; j < rows; j++) {
        if (batch) assert.equal(result[j].length, 1);
        const row = batch ? result[j][0] : result[j];
        if (write && !batch) {
          assert(row.id >= id && row.id < id + rows);
          seen |= 1 << (row.id - id);
        } else assert.equal(row.id, id + j);
        assert.equal(row.role, role);
        assert(Number.isInteger(row.score));
      }
      if (write && !batch) assert.equal(seen, (1 << rows) - 1);
    }
  }
  const start = performance.now();
  await Promise.all(Array.from({ length: clients }, (_, i) => worker(i)));
  const elapsed = performance.now() - start;
  times.sort();
  return { rps: (requests * 1000) / elapsed, p95: times[Math.ceil(requests * 0.95) - 1] };
}

async function benchmark(db) {
  const { ranking } = createScopes(db, { ranking: 'ranking' });
  const prefix = db.execute(sql`select pg_catalog.set_config('role', ${'ranking'}, true)`);
  const read = lookup(db, sql.placeholder('id')).prepare('player_lookup');
  const change = db
    .update(players)
    .set({ score: sql`${players.score} + 1` })
    .where(eq(players.id, sql.placeholder('id')))
    .returning(fields)
    .prepare('player_update');
  const keys = Array.from({ length: width }, (_, i) => sql.placeholder(`id${i}`));
  const group = db
    .select(fields)
    .from(players)
    .where(inArray(players.id, keys))
    .orderBy(players.id)
    .prepare('player_group');
  const changeGroup = db
    .update(players)
    .set({ score: sql`${players.score} + 1` })
    .where(inArray(players.id, keys))
    .returning(fields)
    .prepare('player_group_update');
  const cases = [
    { name: 'plain', role: 'app', query: (id) => read.execute({ id }) },
    { name: 'manual', query: async (id) => (await db.batch([prefix, read.bind({ id })]))[1] },
    { name: 'run prepared', query: (id) => ranking.run(read.bind({ id })) },
    { name: 'run builder', query: (id) => ranking.run((q) => lookup(q, id)) },
    { name: 'transaction', query: (id) => ranking.transaction((tx) => lookup(tx, id)) },
    {
      name: 'batch 8',
      rows: width,
      batch: true,
      query: (id) => ranking.batch(keys.map((_, i) => read.bind({ id: id + i }))),
    },
    { name: 'select 8', rows: width, query: (id) => ranking.run(group.bind(ids(id))) },
    { name: 'update', write: true, query: (id) => ranking.run(change.bind({ id })) },
    {
      name: 'batch update 8',
      rows: width,
      write: true,
      batch: true,
      query: (id) => ranking.batch(keys.map((_, i) => change.bind({ id: id + i }))),
    },
    {
      name: 'update 8',
      rows: width,
      write: true,
      query: (id) => ranking.run(changeGroup.bind(ids(id))),
    },
  ];
  for (const entry of cases) {
    entry.samples = [];
    await measure(entry, warmup);
  }
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < cases.length; i++) {
      const entry = cases[(i + round) % cases.length];
      entry.samples.push(await measure(entry, count));
    }
  }
  const { metrics } = await db.batch([prefix, read.bind({ id: 1 })], { metrics: true });
  const { statements, writes, roundTrips } = metrics;
  console.log({ statements, writes, roundTrips, connections: db.$client.size });
  assert.equal(statements, 4);
  assert.equal(roundTrips, 1);
  assert.equal(writes, 1);
  const [{ total, role }] = await db.execute(
    'select sum(score)::int as total, current_user as role from players',
    'objects',
  );
  assert.equal(role, 'app');
  const updates = cases.reduce((n, entry) => n + (entry.write ? (entry.rows ?? 1) : 0), 0);
  assert.equal(total, (warmup + count * rounds) * updates);
  for (const { name, samples, rows = 1 } of cases) {
    const rates = samples.map((s) => s.rps).toSorted((a, b) => a - b);
    const latencies = samples.map((s) => s.p95).toSorted((a, b) => a - b);
    const median = Math.floor(rounds / 2);
    console.log(
      `${name}: ${Math.round(rates[median])} req/s, ${Math.round(rates[median] * rows)} rows/s, ${latencies[median].toFixed(3)} ms p95, range ${Math.round(rates[0])}–${Math.round(rates.at(-1))} req/s`,
    );
  }
}

console.log({
  runtime: process.versions.bun ?? process.version,
  pool,
  clients,
  count,
  warmup,
  rounds,
});
await withDatabase('.', false, async ({ direct, ownerPassword, password }) => {
  const connection = { host: '127.0.0.1', port: direct, database: 'lab' };
  const owner = drizzle({
    connection: { ...connection, user: 'postgres', password: ownerPassword },
  });
  const db = drizzle({ connection: { ...connection, user: 'app', password, max: pool } });
  try {
    await owner.execute('create role ranking');
    await owner.execute('grant ranking to app with inherit false, set true');
    await owner.execute('create table players (id integer primary key, score integer not null)');
    await owner.execute('insert into players select i, 0 from generate_series(1, 65536) i');
    await owner.execute('analyze players');
    await owner.execute('grant select on players to app, ranking');
    await owner.execute('grant update (score) on players to ranking');
    await benchmark(db);
  } finally {
    await Promise.all([owner.$client.end(), db.$client.end()]);
  }
});
