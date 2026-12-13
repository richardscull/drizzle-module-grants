import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres';
import { migrate } from 'drizzle-orm/postgres/migrator';
import { createScopes, setLocalRole } from 'drizzle-module-grants';
import { generate, grant } from 'drizzle-module-grants/migrations';
import { withDatabase } from '../../scripts/database.mjs';
import { previous as renamed } from './renamed.ts';
import { app, audit, referee, scores, previous } from './schema.ts';

type Database = { direct: number; ownerPassword: string; password: string };

await withDatabase('.', false, async ({ direct, ownerPassword, password }: Database) => {
  const connection = { host: '127.0.0.1', port: direct, database: 'lab', max: 1 };
  const owner = drizzle({
    connection: { ...connection, user: 'postgres', password: ownerPassword },
  });
  const db = drizzle({ connection: { ...connection, user: 'app', password } });
  const { ranking } = createScopes(db, { ranking: referee });
  const out = mkdtempSync(join(tmpdir(), 'ranking-migrations-'));
  const apply = () => migrate(owner, { migrationsFolder: out });
  const base = {
    schema: './test/client/schema.ts',
    out,
    login: app,
    grants: [
      grant(referee, scores, { select: true, update: ['baseScore'] }),
      grant(referee, audit, { insert: true, select: true }),
    ],
  };

  try {
    const initial = {
      ...base,
      grants: [...base.grants, grant(referee, previous, { select: ['player'] })],
    };
    assert.ok(await generate(initial));
    await apply();
    assert.equal(await generate(initial), undefined);
    await db.transaction(async (tx) => {
      await setLocalRole(tx, referee);
      assert.equal((await tx.execute(sql`select current_user`)).rows[0].current_user, referee.name);
    });

    await owner.execute(sql`
      CREATE FUNCTION log_score() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO "Current Season"."Score Audit" (actor, delta)
        VALUES (current_user, NEW."base score" - OLD."base score");
        RETURN NEW;
      END $$`);
    await owner.execute(sql`
      CREATE TRIGGER log_score AFTER UPDATE ON "Current Season"."Player Scores"
      FOR EACH ROW EXECUTE FUNCTION log_score()`);
    await owner.insert(previous).values({ player: '雪', label: 'Yuki' });
    await owner.insert(scores).values([
      { shard: 1, player: '雪', baseScore: 7, penalty: 2 },
      { shard: 2, player: '雪', baseScore: 5, penalty: 1 },
    ]);

    const player = and(eq(scores.shard, 1), eq(scores.player, '雪'));
    await assert.rejects(
      ranking.transaction(async (tx) => {
        await tx.update(scores).set({ baseScore: 0 }).where(player);
        assert.equal((await tx.select().from(audit))[0].delta, -7);
        throw new Error('match cancelled');
      }),
      /match cancelled/,
    );
    assert.equal((await db.execute(sql`select current_user`)).rows[0].current_user, 'app');
    const [changed, events] = await ranking.batch((q) => [
      q.update(scores).set({ baseScore: 10 }).where(player).returning({ score: scores.score }),
      q.select({ actor: audit.actor, delta: audit.delta }).from(audit),
    ]);
    assert.deepEqual(changed, [{ score: 8 }]);
    assert.deepEqual(events, [{ actor: referee.name, delta: 3 }]);
    const rows = await ranking.run((q) =>
      q
        .select({ score: scores.score })
        .from(scores)
        .where(inArray(scores.player, q.select({ player: previous.player }).from(previous)))
        .orderBy(scores.shard),
    );
    assert.deepEqual(rows, [{ score: 8 }, { score: 4 }]);
    assert.equal((await db.execute(sql`select current_user`)).rows[0].current_user, 'app');

    const readable = {
      ...base,
      grants: [...base.grants, grant(referee, previous, { select: ['player', 'label'] })],
    };
    assert.ok(await generate(readable));
    await apply();
    const expected = [{ player: '雪', label: 'Yuki' }];
    assert.deepEqual(await ranking.run((q) => q.select().from(previous)), expected);

    const rename = {
      ...base,
      schema: './test/client/renamed.ts',
      grants: [...base.grants, grant(referee, renamed, { select: ['player', 'label'] })],
    };
    await assert.rejects(generate(rename), /Pass hints to generate.*Player Name/);
    const migration = await generate({
      ...rename,
      hints: [
        {
          type: 'rename',
          kind: 'column',
          from: ['Previous Season', 'Player Scores', 'Label'],
          to: ['Previous Season', 'Player Scores', 'Player Name'],
        },
      ],
    });
    assert.ok(migration);
    await apply();
    assert.deepEqual(await ranking.run((q) => q.select().from(renamed)), expected);
  } finally {
    rmSync(out, { recursive: true, force: true });
    await Promise.all([owner.$client.end(), db.$client.end()]);
  }
});
