import { Buffer } from 'node:buffer';
import { PgRole, PgTable } from 'drizzle-orm/pg-core';
import { getTableName, getTableSchema, isTableAlias } from 'drizzle-orm/table';
import { getColumns } from 'drizzle-orm/utils';
import { roleName } from './role.js';

type Access<K extends string> = true | readonly [K, ...K[]];

interface Privileges<K extends string> {
  select?: Access<K>;
  insert?: Access<K>;
  update?: Access<K>;
  delete?: true;
}

type Operation = keyof Privileges<string>;
export type Permissions<K extends string> = {
  [P in Operation]: Privileges<K> & Required<Pick<Privileges<K>, P>>;
}[Operation];
type TableRule = [
  operation: Operation,
  role: string,
  schema: string,
  table: string,
  ...columns: string[],
];
export type Grant = readonly TableRule[];
export type Rule = TableRule | ['usage', string, string] | ['membership', string, string];

function operation(value: string): Operation {
  if (value === 'select' || value === 'insert' || value === 'update' || value === 'delete') {
    return value;
  }
  throw new TypeError(`Invalid table permission: ${value}`);
}

export function grant<T extends PgTable>(
  role: PgRole,
  table: T,
  permissions: Permissions<keyof NoInfer<T>['_']['columns'] & string>,
): Grant {
  if (!(role instanceof PgRole) || !(table instanceof PgTable) || isTableAlias(table)) {
    throw new TypeError('Expected a PostgreSQL role and a schema table');
  }
  const columns = getColumns(table);
  const name = getTableName(table);
  const schema = getTableSchema(table) ?? 'public';
  const member = roleName(role);
  const keys = Object.keys(permissions);
  if (!keys.length) throw new TypeError('At least one table permission is required');
  return keys.map((key): TableRule => {
    const action = operation(key);
    const access = permissions[action];
    const rule: TableRule = [action, member, schema, name];
    if (access === true) return rule;
    if (action === 'delete' || !Array.isArray(access) || !access.length) {
      throw new TypeError(`Invalid ${action} permission on ${name}`);
    }
    const names = access.map((column: string) => {
      const field = columns[column];
      if (!Object.hasOwn(columns, column) || !field) {
        throw new TypeError(`Unknown column ${column} on ${name}`);
      }
      return field.name;
    });
    return [...rule, ...new Set(names.toSorted())];
  });
}

export function rules(login: PgRole, grants: readonly Grant[]): Rule[] {
  if (!(login instanceof PgRole)) throw new TypeError('Expected a PostgreSQL login role');
  const entries = new Map<string, Rule>();
  for (const rule of grants.flat()) {
    const [action, role, schema, table] = rule;
    if (role === login.name) throw new TypeError('The login and module roles must be distinct');
    const key = JSON.stringify([action, role, schema, table]);
    if (entries.has(key))
      throw new TypeError(`Duplicate ${action} permission on ${table} for ${role}`);
    entries.set(JSON.stringify(['membership', role]), ['membership', role, login.name]);
    entries.set(JSON.stringify(['usage', role, schema]), ['usage', role, schema]);
    entries.set(key, rule);
  }
  return [...entries.values()];
}

function identifier(name: string): string {
  if (
    typeof name !== 'string' ||
    !name ||
    name.includes('\0') ||
    name.includes('--> statement-breakpoint') ||
    Buffer.byteLength(name) > 63
  ) {
    throw new TypeError('Invalid PostgreSQL identifier');
  }
  return `"${name.replaceAll('"', '""')}"`;
}

export function statement(rule: Rule, verb: 'GRANT' | 'REVOKE'): string {
  const [kind, role, target, table, ...columns] = rule;
  const to = verb === 'GRANT' ? 'TO' : 'FROM';
  if (kind === 'membership') {
    const options = verb === 'GRANT' ? ' WITH INHERIT FALSE, SET TRUE' : '';
    return `${verb} ${identifier(role)} ${to} ${identifier(target)}${options};`;
  }
  if (kind === 'usage') {
    return `${verb} USAGE ON SCHEMA ${identifier(target)} ${to} ${identifier(role)};`;
  }
  const list = columns.length ? ` (${columns.map(identifier).join(', ')})` : '';
  const relation = `${identifier(target)}.${identifier(table)}`;
  return `${verb} ${operation(kind).toUpperCase()}${list} ON TABLE ${relation} ${to} ${identifier(role)};`;
}
