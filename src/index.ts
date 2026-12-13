import type { PgRole } from 'drizzle-orm/pg-core/roles';
import { type Pool, PostgresDatabase } from 'drizzle-orm/postgres';
import type { AnyRelations, EmptyRelations } from 'drizzle-orm/relations';
import { bind, type Scope } from './scope.js';

export { setLocalRole } from './role.js';
export type { Builders, Scope } from './scope.js';

export type Scopes<Name extends string, R extends AnyRelations = EmptyRelations> = {
  readonly [K in Name]: Scope<R>;
};

// Inferring R from the full database type expands the recursive query graph.
interface PooledDatabase<R extends AnyRelations> {
  readonly _: { readonly relations: R };
  readonly $client: Pool;
}

export function createScopes<Name extends string, R extends AnyRelations>(
  db: PooledDatabase<R>,
  roles: Record<Name, PgRole | string>,
): Scopes<Name, R> {
  if (
    !(db instanceof PostgresDatabase) ||
    typeof db.$client?.acquire !== 'function' ||
    typeof db.$client.batch !== 'function'
  ) {
    throw new TypeError('Expected a pooled drizzle-orm/postgres database');
  }
  const names = Object.keys(roles) as Name[];
  if (!names.length) throw new TypeError('At least one module role is required');
  const scopes: Record<Name, Scope<R>> = Object.create(null);
  for (const name of names) {
    scopes[name] = bind<R>(db, roles[name]);
  }
  return Object.freeze(scopes);
}
