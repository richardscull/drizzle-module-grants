import type { PgRole, PgTransactionConfig } from 'drizzle-orm/pg-core';
import { PgError } from 'drizzle-orm/postgres';
import type {
  PostgresBatchItem,
  PostgresBatchItemResult,
  PostgresBatchResponse,
  PostgresBatchTransactionOptions,
  PostgresDatabase,
  PostgresTransaction,
} from 'drizzle-orm/postgres';
import type { AnyRelations, EmptyRelations } from 'drizzle-orm/relations';
import { roleStatement } from './role.js';

export type Builders<R extends AnyRelations = EmptyRelations> = Pick<
  PostgresDatabase<R>,
  | 'select'
  | 'selectDistinct'
  | 'selectDistinctOn'
  | 'insert'
  | 'update'
  | 'delete'
  | 'query'
  | 'execute'
  | 'with'
  | '$with'
>;

type Input<R extends AnyRelations, Q> = Q | ((db: Builders<R>) => Q);
type Batch = readonly [PostgresBatchItem, ...PostgresBatchItem[]];

export interface Scope<R extends AnyRelations = EmptyRelations> {
  /** Pass a lazy query or a synchronous function that builds one. */
  run<Q extends PostgresBatchItem>(
    query: Input<R, Q>,
    options?: PostgresBatchTransactionOptions,
  ): Promise<PostgresBatchItemResult<Q>>;
  /** Build the queries synchronously. They run in one transaction. */
  batch<const Q extends Batch>(
    queries: Input<R, Q>,
    options?: PostgresBatchTransactionOptions,
  ): Promise<PostgresBatchResponse<Q>>;
  /** Use tx for all queries in the callback. */
  transaction<T>(
    work: (tx: PostgresTransaction<R>) => Promise<T>,
    config?: PgTransactionConfig,
  ): Promise<T>;
}

function build<R extends AnyRelations, Q extends PostgresBatchItem | Batch>(
  db: Builders<R>,
  input: Input<R, Q>,
): Q {
  if (typeof input !== 'function') return input;
  // An async function would await the query before the batch starts.
  if (Object.prototype.toString.call(input) === '[object AsyncFunction]') {
    throw new TypeError('Expected a synchronous query builder; use transaction for async work');
  }
  return input(db);
}

function rethrow(error: unknown, batch: boolean): never {
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof PgError && cause.failedQueryIndex !== undefined) {
    const index = cause.failedQueryIndex;
    cause.failedQueryIndex = batch && index > 0 ? index - 1 : undefined;
  }
  throw error;
}

export function bind<R extends AnyRelations>(
  db: PostgresDatabase<R>,
  role: PgRole | string,
): Scope<R> {
  const statement = roleStatement(role);
  const prefix = db.execute(statement);
  const scope: Scope<R> = {
    async run(query, options) {
      const item = build(db, query);
      try {
        const result = await db.batch([prefix, item], options);
        return result[1];
      } catch (error) {
        rethrow(error, false);
      }
    },
    async batch(queries, options) {
      const items = build(db, queries);
      if (!Array.isArray(items) || items.length === 0) {
        throw new TypeError('Expected a non-empty batch');
      }
      try {
        const result = await db.batch([prefix, ...items], options);
        return result.slice(1) as PostgresBatchResponse<typeof items>;
      } catch (error) {
        rethrow(error, true);
      }
    },
    transaction(work, config) {
      return db.transaction(async (tx) => {
        await tx.execute(statement);
        return work(tx);
      }, config);
    },
  };
  return Object.freeze(scope);
}
