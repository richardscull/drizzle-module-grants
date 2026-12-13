import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

// Compare two consumers of the emitted declarations, not compiler work in
// the library build. Unique projections force checking of each result.
function fixture(size, scoped) {
  const keys = Array.from({ length: size }, (_, i) => `m${i}`);
  const roles = keys.map((key) => `${key}:'role_${key}'`).join(',');
  const lines = [
    `import {drizzle} from 'drizzle-orm/postgres';`,
    `import {sql} from 'drizzle-orm/sql';`,
    `import {integer,pgTable} from 'drizzle-orm/pg-core';`,
    `const db=drizzle('postgres://localhost:1/unused');`,
    `const records=pgTable('records',{id:integer().notNull()});`,
    scoped
      ? `import {createScopes} from 'drizzle-module-grants';const scopes=createScopes(db,{${roles}});`
      : '',
  ];
  for (const key of keys) {
    const select = `select({${key}:records.id}).from(records)`;
    const query = scoped
      ? `await scopes.${key}.run(q=>q.${select})`
      : `(await db.batch([db.execute(sql\`select pg_catalog.set_config('role', \${'role_${key}'}, true)\`),db.${select}]))[1]`;
    lines.push(`const ${key}: {${key}:number}[] = ${query};`);
  }
  return lines.join('\n');
}

const dir = mkdtempSync('./.type-cost-');
try {
  function measure(size, scoped) {
    const file = join(dir, 'app.mts');
    writeFileSync(file, fixture(size, scoped));
    const output = execFileSync(
      process.execPath,
      [
        'node_modules/typescript/bin/tsc',
        '--target',
        'es2022',
        '--module',
        'nodenext',
        '--strict',
        '--skipLibCheck',
        '--noEmit',
        '--extendedDiagnostics',
        file,
      ],
      { encoding: 'utf8' },
    );
    const number = (key) => Number(new RegExp(`${key}:\\s+([\\d.]+)`).exec(output)[1]);
    const result = {
      size,
      mode: scoped ? 'scope.run' : 'db.batch',
      instantiations: number('Instantiations'),
      types: number('Types'),
      memoryKiB: number('Memory used'),
      checkSeconds: number('Check time'),
    };
    console.log(result);
    return result;
  }
  for (const size of [10, 250]) {
    const raw = measure(size, false);
    const scoped = measure(size, true);
    // Deterministic budget with the locked compiler. Time and heap are noisy.
    assert(scoped.instantiations <= raw.instantiations * 1.1 + 1000, 'Scope type budget exceeded');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
