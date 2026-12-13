import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { withDatabase } from './database.mjs';

export async function checkConsumer(cwd, { database, frameworks, pooler }) {
  const runtimes = [process.execPath, 'bun'];
  const clients = readdirSync(join(cwd, 'test/client'))
    .filter((file) => file.endsWith('.mts'))
    .map((file) => `test/client/${file}`);
  const run = (runtime, args, env) =>
    execFileSync(runtime, args, { cwd, env, stdio: 'inherit', timeout: 120000 });
  const node = (args, env) => run(process.execPath, ['--experimental-strip-types', ...args], env);
  copyFileSync(join(cwd, 'test/consumer.mts'), join(cwd, 'test/consumer.cts'));
  if (database) cpSync('scripts/database.mjs', join(cwd, 'scripts/database.mjs'));
  for (const [module, resolution, files] of [
    ['NodeNext', 'NodeNext', ['test/consumer.mts', 'test/consumer.cts']],
    ['preserve', 'bundler', ['test/consumer.mts']],
  ]) {
    run(process.execPath, [
      resolve('node_modules/typescript/bin/tsc'),
      '--target',
      'es2022',
      '--module',
      module,
      '--moduleResolution',
      resolution,
      '--strict',
      '--allowImportingTsExtensions',
      '--skipLibCheck',
      '--noEmit',
      ...files,
      ...(database ? ['--allowJs', 'test/adapters.mts', ...clients] : []),
    ]);
  }
  for (const runtime of runtimes) {
    run(runtime, runtime === 'bun' ? ['test', './test/unit.mjs'] : ['--test', 'test/unit.mjs']);
    run(runtime, ['test/require.cjs']);
  }
  if (!database) {
    node(['--test', 'test/migrations.mjs']);
    return;
  }
  for (const file of clients) {
    console.log(`Running ${file}`);
    node([file]);
  }
  await withDatabase(cwd, pooler, ({ ownerPassword, ...ports }) => {
    node(['--test', 'test/migrations.mjs'], {
      ...process.env,
      SCOPE_TEST: JSON.stringify({ direct: ports.direct, ownerPassword }),
    });
    const env = { ...process.env, SCOPE_TEST: JSON.stringify(ports) };
    node(['test/adapters.mts'], env);
    node(['test/database.mjs'], env);
    run('bun', ['test/database.mjs'], env);
    if (frameworks) {
      for (const runtime of runtimes) run(runtime, ['test/frameworks.mjs'], env);
    }
  });
}
