import { sql } from 'drizzle-orm';
import { integer, pgRole, pgSchema, primaryKey, text } from 'drizzle-orm/pg-core';

export const app = pgRole('app').existing();
export const referee = pgRole('Game Referee');
export const live = pgSchema('Current Season');
export const archive = pgSchema('Previous Season');

export const scores = live.table(
  'Player Scores',
  {
    shard: integer().notNull(),
    player: text().notNull(),
    baseScore: integer('base score').notNull(),
    penalty: integer().notNull(),
    score: integer()
      .notNull()
      .generatedAlwaysAs(sql`"base score" - penalty`),
  },
  (t) => [primaryKey({ columns: [t.shard, t.player] })],
);

export const audit = live.table('Score Audit', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  actor: text().notNull(),
  delta: integer().notNull(),
});

export const previousScores = (label: string) =>
  archive.table('Player Scores', { player: text().primaryKey(), label: text(label).notNull() });

export const previous = previousScores('Label');
