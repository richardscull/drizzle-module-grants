import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { generate as generateMigration, type GenerateOptions } from 'drizzle-kit/cli';
import type { PgRole } from 'drizzle-orm/pg-core/roles';
import { type Grant, type Rule, rules, statement } from './grants.js';

export { grant, type Grant, type Permissions } from './grants.js';

export interface ScopeMigrationOptions {
  schema: string;
  out?: string;
  name?: string;
  hints?: GenerateOptions['hints'];
  login: PgRole;
  grants: readonly Grant[];
}

function previousRules(out: string): Rule[] {
  if (!existsSync(out)) return [];
  for (const dir of readdirSync(out).toSorted((a, b) => b.localeCompare(a))) {
    if (!/^\d{14}_/.test(dir)) continue;
    const file = join(out, dir, 'scopes.json');
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  }
  return [];
}

export async function generate(options: ScopeMigrationOptions): Promise<string | undefined> {
  const { schema, out = 'drizzle', name, hints, login, grants } = options;
  const previous = previousRules(out);
  const current = rules(login, grants);
  const old = new Map(previous.map((rule) => [statement(rule, 'GRANT'), rule]));
  const next = new Set(current.map((rule) => statement(rule, 'GRANT')));
  const revoke = [...old]
    .filter(([sql]) => !next.has(sql))
    .map(([, rule]) => statement(rule, 'REVOKE'));
  const add = [...next].filter((sql) => !old.has(sql));
  const changed = revoke.length > 0 || add.length > 0;

  // Drizzle Kit reads `schema` as a glob, where a backslash escapes the next character.
  const pattern = process.platform === 'win32' ? schema.replaceAll('\\', '/') : schema;
  const config = { dialect: 'postgresql', schema: pattern, out, name, hints, breakpoints: true } as const;
  let result = await generateMigration(config);
  const custom = result.status === 'no_changes';
  if (custom) {
    if (!changed) return undefined;
    result = await generateMigration({ ...config, custom: true });
  }
  if (result.status === 'missing_hints') {
    throw new Error(
      `Pass hints to generate() to resolve these schema changes: ${JSON.stringify(result.unresolved)}`,
    );
  }
  if (result.status !== 'ok' || !('migration_path' in result)) {
    throw new Error(`Drizzle Kit could not generate the migration: ${JSON.stringify(result)}`);
  }
  const file = result.migration_path;
  if (changed) {
    // Removed roles and columns must still exist when their privileges are revoked.
    const ddl = custom ? [] : [readFileSync(file, 'utf8')];
    const sql = [...revoke, ...ddl, ...add].join('\n--> statement-breakpoint\n');
    writeFileSync(file, `${sql}\n`);
    writeFileSync(join(dirname(file), 'scopes.json'), `${JSON.stringify(current, null, 2)}\n`, {
      flag: 'wx',
    });
  }
  return file;
}
