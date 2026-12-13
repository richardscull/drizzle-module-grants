import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { checkUpgrade } from './compatibility.mjs';
import { checkConsumer } from './consumer.mjs';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const frameworks = process.argv.includes('--frameworks');
const database = frameworks || process.argv.includes('--database');
const pooler = process.argv.includes('--pooler');
const base = process.env.SCOPE_BASE;
// Windows cannot start npm, publint or attw by name without a shell, so run their scripts with Node.
const node = (script, args, opts) => execFileSync(process.execPath, [script, ...args], opts);
const npm = (args, opts) =>
  process.env.npm_execpath
    ? node(process.env.npm_execpath, args, { encoding: 'utf8', ...opts })
    : execFileSync('npm', args, { encoding: 'utf8', ...opts });
const bin = (pkg, name) =>
  join('node_modules', pkg, JSON.parse(readFileSync(join('node_modules', pkg, 'package.json'))).bin[name]);
const write = (path, data) => writeFileSync(path, JSON.stringify(data));
// The development versions are the oldest supported versions, so the tests cover the lower bound.
for (const name of ['drizzle-orm', 'drizzle-kit']) {
  assert.equal(semver.minVersion(manifest.peerDependencies[name])?.version, manifest.devDependencies[name]);
}
assert.equal(manifest.peerDependenciesMeta['drizzle-kit'].optional, true);
assert.equal(manifest.publishConfig.registry, 'https://registry.npmjs.org/');
assert.equal(manifest.dependencies, undefined);
for (const key of ['preinstall', 'install', 'postinstall', 'prepare']) {
  assert.equal(manifest.scripts[key], undefined);
}

const root = mkdtempSync(join(tmpdir(), 'scope-consumer-'));
try {
  const [pack] = JSON.parse(npm(['pack', '--json', '--pack-destination', root]));
  const archive = join(root, pack.filename);
  const modules = ['index', 'role', 'scope', 'grants', 'migrations'];
  const expected = [
    'LICENSE',
    'README.md',
    'build/cjs/package.json',
    ...['build', 'build/cjs'].flatMap((dir) =>
      modules.flatMap((mod) => [`${dir}/${mod}.js`, `${dir}/${mod}.d.ts`]),
    ),
    'package.json',
  ].toSorted();
  assert.deepEqual(pack.files.map((file) => file.path).toSorted(), expected);
  assert(pack.size <= 16 * 1024, 'Compressed package exceeded 16 KiB');
  for (const [dir, budget] of [
    ['build', 4096],
    ['build/cjs', 5120],
  ]) {
    const paths = new Set(['index', 'role', 'scope'].map((name) => `${dir}/${name}.js`));
    const size = pack.files.reduce((sum, file) => sum + (paths.has(file.path) ? file.size : 0), 0);
    console.log(`${dir} query modules: ${size} bytes`);
    assert(size <= budget, `${dir} query modules exceeded ${budget} bytes`);
  }
  const integrity = `sha512-${createHash('sha512').update(readFileSync(archive)).digest('base64')}`;
  assert.equal(pack.integrity, integrity);
  node(bin('publint', 'publint'), ['run', '--strict', archive], { stdio: 'inherit' });
  node(bin('@arethetypeswrong/cli', 'attw'), ['--profile', 'node16', archive], { stdio: 'inherit' });

  const suites = new Map([['current', '.']]);
  if (base) {
    const previous = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8'));
    const notes = existsSync('CHANGELOG.md') ? readFileSync('CHANGELOG.md', 'utf8') : '';
    if (checkUpgrade(previous, manifest, notes)) suites.set('previous', base);
    else console.log(`Declared breaking release: ${previous.version} → ${manifest.version}`);
  }
  write(join(root, 'package.json'), { private: true, workspaces: ['apps/*'] });
  for (const [name, dir] of suites) {
    const cwd = join(root, 'apps', name);
    const fixture = JSON.parse(readFileSync(join(dir, 'test/workspace/package.json'), 'utf8'));
    cpSync(join(dir, 'test'), join(cwd, 'test'), {
      recursive: true,
      filter: (file) => basename(file) !== 'node_modules',
    });
    write(join(cwd, 'package.json'), {
      name: `${fixture.name}-${name}`,
      type: fixture.type,
      private: true,
      devDependencies: frameworks ? fixture.devDependencies : undefined,
      dependencies: {
        ...(database && fixture.dependencies),
        'drizzle-module-grants': `file:../../${pack.filename}`,
        'drizzle-orm': manifest.devDependencies['drizzle-orm'],
        'drizzle-kit': manifest.devDependencies['drizzle-kit'],
      },
    });
  }
  npm(
    [
      'install',
      '--ignore-scripts',
      '--strict-peer-deps',
      '--no-audit',
      '--no-fund',
      '--prefer-offline',
      '--registry=https://registry.npmjs.org/',
    ],
    { cwd: root, stdio: 'inherit' },
  );
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const source = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  assert.equal(lock.packages['node_modules/drizzle-module-grants'].integrity, integrity);
  for (const name of ['drizzle-orm', 'drizzle-kit']) {
    const key = `node_modules/${name}`;
    assert.equal(lock.packages[key].integrity, source.packages[key].integrity);
  }
  for (const file of expected.filter((f) => f.startsWith('build/'))) {
    assert.deepEqual(
      readFileSync(join(root, 'node_modules/drizzle-module-grants', file)),
      readFileSync(file),
    );
  }
  for (const [name, dir] of suites) {
    console.log(`Checking ${name} consumers from ${dir}`);
    await checkConsumer(join(root, 'apps', name), { database, frameworks, pooler });
  }
  if (process.argv.includes('--archive')) {
    mkdirSync('artifacts', { recursive: true });
    copyFileSync(archive, join('artifacts', pack.filename));
    writeFileSync(join('artifacts', `${pack.filename}.integrity`), `${integrity}\n`);
  }
  console.log(
    `Verified ${pack.filename} (${pack.size} bytes, ${pack.files.length} files) ${integrity}`,
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
