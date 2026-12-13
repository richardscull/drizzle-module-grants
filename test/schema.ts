import { sql } from 'drizzle-orm';
import { integer, pgPolicy, pgRole, pgTable, text } from 'drizzle-orm/pg-core';

export const app = pgRole('app').existing();
export const reader = pgRole('reader');
export const writer = pgRole('writer');
export const restricted = pgRole('restricted');

export const records = pgTable.withRLS(
  'records',
  { owner: text().primaryKey(), amount: integer().notNull() },
  (t) => [
    pgPolicy('own', {
      using: sql`${t.owner} = current_user`,
      withCheck: sql`${t.owner} = current_user`,
    }),
  ],
);

export const profiles = pgTable('profiles', {
  owner: text().primaryKey(),
  displayName: text('display_name'),
  email: text(),
});
