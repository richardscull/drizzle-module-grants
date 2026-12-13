import { defineRelations, eq, sql } from 'drizzle-orm';
import { integer, pgRole, pgTable, text } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres';
import { createScopes, type Scope, type Scopes, setLocalRole } from 'drizzle-module-grants';
import {
  generate,
  grant,
  type Grant,
  type Permissions,
  type ScopeMigrationOptions,
} from 'drizzle-module-grants/migrations';

const users = pgTable('users', { id: integer().primaryKey(), name: text().notNull() });
const matches = pgTable('matches', { player: integer().notNull() });
const relations = defineRelations({ users, matches });
const db = drizzle('postgres://localhost:1/unused', { relations });
const arenaRole = pgRole('arena_runtime');
const scopes = createScopes(db, { users: 'users_runtime', arena: arenaRole });
const arena: Scope<typeof relations> = scopes.arena;

function expect<T>(value: T): void {
  void value;
}

expect<Scopes<'arena' | 'users', typeof relations>>(scopes);
const access: Permissions<'id' | 'name'> = { select: ['id', 'name'], update: ['name'] };
const arenaGrant: Grant = grant(arenaRole, users, access);
const migration: ScopeMigrationOptions = {
  schema: './schema.ts',
  login: pgRole('app').existing(),
  grants: [arenaGrant],
  hints: [
    {
      type: 'rename',
      kind: 'column',
      from: ['public', 'users', 'label'],
      to: ['public', 'users', 'name'],
    },
  ] as const,
};
expect<Promise<string | undefined>>(generate(migration));
// @ts-expect-error The column belongs to matches.
grant(arenaRole, users, { select: ['player'] });
// @ts-expect-error The declaration must include a permission.
grant(arenaRole, users, {});
// @ts-expect-error A column grant must contain a column.
grant(arenaRole, users, { update: [] });
// @ts-expect-error DELETE is a table privilege.
grant(arenaRole, users, { delete: ['name'] });
// @ts-expect-error A database pool has no current transaction.
setLocalRole(db, arenaRole);
expect<Promise<void>>(db.transaction((tx) => setLocalRole(tx, arenaRole)));
const names = arena.run((q) => q.select({ name: users.name }).from(users));
expect<Promise<{ name: string }[]>>(names);
// @ts-expect-error A projection must not widen to any.
expect<Promise<{ id: number }[]>>(names);
const both = arena.batch((q) => [
  q.select({ name: users.name }).from(matches).leftJoin(users, eq(users.id, matches.player)),
  q.insert(matches).values({ player: 7 }).returning({ id: matches.player }),
]);
expect<Promise<readonly [{ name: string | null }[], { id: number }[]]>>(both);
// @ts-expect-error A LEFT JOIN result is nullable.
expect<Promise<readonly [{ name: string }[], { id: number }[]]>>(both);
const prepared = db
  .select()
  .from(users)
  .where(eq(users.id, sql.placeholder('id')))
  .prepare('by_id');
expect<Promise<{ id: number; name: string }[]>>(arena.run(prepared.bind({ id: 7 })));
expect<Promise<{ id: number; name: string }[]>>(arena.run(db.select().from(users)));
expect<Promise<{ id: number }[]>>(
  arena.run((q) => q.query.users.findMany({ columns: { id: true } })),
);
expect<Promise<number>>(
  arena.transaction(
    async (tx) => {
      const rows = await tx.query.users.findMany();
      return rows.length;
    },
    { accessMode: 'read only' },
  ),
);
// @ts-expect-error Only declared modules exist.
scopes.chat.run(prepared);
// @ts-expect-error Not a pooled database.
createScopes(drizzle.mock(), { a: 'reader' });
// @ts-expect-error No eager promises: role selection must happen before the query.
arena.run(async (q) => q.select().from(users));
// @ts-expect-error A batch builder must also return its queries synchronously.
arena.batch(async (q) => [q.select().from(users)]);
// @ts-expect-error No empty batches.
arena.batch([]);
// @ts-expect-error The builder does not expose the underlying pool.
arena.run((q) => q.$client.query('select 1'));
// @ts-expect-error The scoped handle is immutable.
scopes.arena = scopes.users;
