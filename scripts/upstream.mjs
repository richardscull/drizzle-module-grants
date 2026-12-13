import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { upstreamVersion } from './compatibility.mjs';

const registry = '--registry=https://registry.npmjs.org/';
// Windows cannot start npm by name without a shell, so run npm's script with Node when npm provides it.
const npmCommand = (args, opts) =>
  process.env.npm_execpath
    ? execFileSync(process.execPath, [process.env.npm_execpath, ...args], opts)
    : execFileSync('npm', args, opts);
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
for (const name of ['drizzle-orm', 'drizzle-kit']) {
  const tags = JSON.parse(npmCommand(['view', name, 'dist-tags', '--json', registry]));
  const pinned = manifest.devDependencies[name];
  const version = upstreamVersion(pinned, tags);
  console.log(`${name}: pinned ${pinned}, testing ${version}`);
  manifest.peerDependencies[name] = version;
  manifest.devDependencies[name] = version;
}

const cwd = mkdtempSync(join(tmpdir(), 'scope-upstream-'));
try {
  for (const file of [
    'src',
    'scripts',
    'test',
    'tsconfig.json',
    'package-lock.json',
    'README.md',
    'LICENSE',
  ]) {
    cpSync(file, join(cwd, file), { recursive: true });
  }
  writeFileSync(join(cwd, 'package.json'), JSON.stringify(manifest));
  const npm = (...args) => npmCommand(args, { cwd, stdio: 'inherit' });
  npm('install', '--ignore-scripts', '--no-audit', '--no-fund', registry);
  npm('test');
  npm('run', 'test:db');
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
