# drizzle-module-grants

Lightweight database-enforced module boundaries for Drizzle ORM and PostgreSQL.

In a modular monolith, each module runs its queries under its own role, so PostgreSQL rejects access to tables and columns that the module was not granted. All modules share one login and one connection pool. Each module uses its own role for the duration of a transaction.

- `createScopes` associates a role with each module.
- `setLocalRole` selects a role in an existing Drizzle transaction.
- `grant` and `generate` define permissions in TypeScript and include them in Drizzle migrations.

## Installation

```sh
npm install --save-exact drizzle-module-grants drizzle-orm@1.0.0-rc.6
```

`drizzle-orm` and `drizzle-kit` are supported from 1.0.0-rc.6 up to, but not including, 2.0.0. The examples use PostgreSQL 16 or later and Node.js 22.12 or later. The query API also runs on Bun.

## Setup

This example uses an application login called `app`. The matches module can read and update matches. It can read the ID and display name of each player.

Declare the roles and tables in `schema.ts`. The `existing()` method tells Drizzle Kit that the login already exists.

```ts
import { integer, pgRole, pgTable, text } from 'drizzle-orm/pg-core';

export const app = pgRole('app').existing();
export const matchRole = pgRole('matches_runtime');

export const players = pgTable('players', {
  id: integer().primaryKey(),
  displayName: text('display_name').notNull(),
  email: text().notNull(),
});

export const matches = pgTable('matches', {
  id: integer().primaryKey(),
  playerId: integer('player_id').notNull(),
  status: text().notNull(),
});
```

### Migrations

Install Drizzle Kit in the workspace that generates migrations.

```sh
npm install --save-dev --save-exact drizzle-kit@1.0.0-rc.6
```

Define the permissions in `generate.mts`. A value of `true` applies to the entire table. A list limits the permission to the specified columns. TypeScript checks the property names against the table definition. The generator converts `displayName` to the database column name `display_name`.

```ts
import { generate, grant } from 'drizzle-module-grants/migrations';
import { app, players, matches, matchRole } from './schema.ts';

await generate({
  schema: './schema.ts',
  out: './drizzle',
  login: app,
  grants: [
    grant(matchRole, matches, { select: true, update: ['status'] }),
    grant(matchRole, players, { select: ['id', 'displayName'] }),
  ],
});
```

Run the generator after a schema or permission change. Apply the migration with the usual Drizzle migration command. The following commands assume a Drizzle configuration that reads migrations from `./drizzle`.

```sh
node --experimental-strip-types generate.mts
npx drizzle-kit migrate
```

`generate` calls Drizzle Kit and adds role membership, schema usage and table permissions to the new migration. It creates a custom migration when only permissions change. It returns the SQL file path, or `undefined` if nothing changed.

Keep `scopes.json` with its migration. The generator reads the last permission snapshot to determine which grants to add or revoke. Each run takes the complete list of grants for the application login. Removing a grant from the list revokes it in the next migration.

`select`, `insert` and `update` accept column lists. `delete` applies to the whole table. The migration account needs permission to create the declared roles and grant access to the tables.

For an automatically assigned ID, use `integer().primaryKey().generatedAlwaysAsIdentity()`. An insert into a `serial()` column that uses its default also requires `USAGE` on the sequence. Manage that permission separately.

### Rename a column

If Drizzle Kit asks for a hint, add `hints` to the `generate` call for that migration. Use the schema, table and column names from PostgreSQL. For example, this hint preserves the values in `display_name` when the column is renamed to `full_name`:

```ts
const hints = [
  {
    type: 'rename',
    kind: 'column',
    from: ['public', 'players', 'display_name'],
    to: ['public', 'players', 'full_name'],
  },
] as const;
```

### Connection pool

Create the scopes once when the application starts. `createScopes` uses the pool from `drizzle-orm/postgres`. It accepts a Drizzle role or an existing role name for each module.

```ts
import { drizzle } from 'drizzle-orm/postgres';
import { createScopes } from 'drizzle-module-grants';
import { matchRole } from './schema.ts';

const db = drizzle(process.env.DATABASE_URL!);
export const { matchDb } = createScopes(db, { matchDb: matchRole });
```

## Queries

The following examples use `matchDb` from the connection setup and `matches` and `players` from the schema.

### Select columns from two tables

`run` executes one query. The role selection and the query run in the same transaction. PostgreSQL checks access to each column used by the join.

```ts
import { eq } from 'drizzle-orm';

const rows = await matchDb.run((q) =>
  q
    .select({ matchId: matches.id, player: players.displayName })
    .from(matches)
    .innerJoin(players, eq(matches.playerId, players.id)),
);
```

Adding `players.email` to the selection produces a PostgreSQL permission error under the example grants.

### Repeat a lookup

Prepare a query once and bind the input for each call. Pass the bound query to `run`. Calling `execute` on the prepared query would start it before role selection.

```ts
import { sql } from 'drizzle-orm';

const byId = db
  .select()
  .from(matches)
  .where(eq(matches.id, sql.placeholder('id')))
  .prepare('match_by_id');

const [match] = await matchDb.run(byId.bind({ id: 42 }));
```

### Update several rows

One statement can update multiple matches and return the IDs that changed. This example checks the current status in the update.

```ts
import { and, inArray } from 'drizzle-orm';

const changed = await matchDb.run((q) =>
  q
    .update(matches)
    .set({ status: 'finished' })
    .where(and(inArray(matches.id, [42, 43, 44]), eq(matches.status, 'pending')))
    .returning({ id: matches.id }),
);
```

### Execute a batch

`batch` executes the queries in order. A failure rolls back the entire batch. The result tuple follows the order of the queries. When the driver reports `error.cause.failedQueryIndex`, the first query has index `0`. A failure during role selection has no query index.

```ts
const [changed, pending] = await matchDb.batch((q) => [
  q.update(matches).set({ status: 'finished' }).where(eq(matches.id, 42)).returning(),
  q.select().from(matches).where(eq(matches.status, 'pending')),
]);
```

The callbacks for `run` and `batch` must return lazy queries synchronously. Awaiting a query inside the callback starts it before the role has been selected.

### Use the result of an earlier query

Use `transaction` when application code needs the result of one query to build the next. The callback receives `tx` after role selection. Each awaited query adds a database round trip.

```ts
const finished = await matchDb.transaction(async (tx) => {
  const [match] = await tx.select().from(matches).where(eq(matches.id, 42)).for('update');
  if (match?.status !== 'pending') return false;
  await tx.update(matches).set({ status: 'finished' }).where(eq(matches.id, match.id));
  return true;
});
```

### Use an existing transaction

`setLocalRole` works with transactions from `drizzle-orm/postgres`, `drizzle-orm/node-postgres` and `drizzle-orm/postgres-js`.

```ts
import { setLocalRole } from 'drizzle-module-grants';

const pending = await db.transaction(async (tx) => {
  await setLocalRole(tx, matchRole);
  return tx.select().from(matches).where(eq(matches.status, 'pending'));
});
```

The role remains active until the outer transaction commits or rolls back. A shared login can select any role granted to it. Assign roles in application code and keep the database login separate from the table owner.

## Use in a web application

Pass the same scope to each request handler. A handler can also call a function that uses the scope.

```ts
const listMatches = () => matchDb.run((q) => q.select().from(matches));

// Fastify
fastify.get('/matches', listMatches);

// Express
app.get('/matches', async (_req, res) => {
  res.json(await listMatches());
});

// Elysia
server.get('/matches', listMatches);

// NestJS
const matchProvider = { provide: 'MATCH_DB', useValue: matchDb };
```

## License

[Apache-2.0](./LICENSE)
