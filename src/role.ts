import { PgRole } from 'drizzle-orm/pg-core/roles';
import { type SQL, sql } from 'drizzle-orm/sql';

interface Transaction {
  execute(query: SQL): PromiseLike<unknown>;
  rollback(): never;
}

export function roleName(role: PgRole | string): string {
  const name = role instanceof PgRole ? role.name : role;
  if (
    typeof name !== 'string' ||
    !/^[A-Za-z_][A-Za-z0-9_ -]{0,62}$/.test(name) ||
    name.endsWith(' ') ||
    /^(?:none$|pg_)/i.test(name)
  ) {
    throw new TypeError('Invalid PostgreSQL role');
  }
  return name;
}

export function roleStatement(role: PgRole | string): SQL {
  return sql`select pg_catalog.set_config('role', ${roleName(role)}, true)`;
}

/** The selected role lasts until the end of the transaction. */
export async function setLocalRole(tx: Transaction, role: PgRole | string): Promise<void> {
  if (typeof tx?.rollback !== 'function') throw new TypeError('Expected a Drizzle transaction');
  await tx.execute(roleStatement(role));
}
