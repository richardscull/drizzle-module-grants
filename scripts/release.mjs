import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import semver from 'semver';
import { checkPublication, hasMigration, releaseNotes } from './compatibility.mjs';

const [operation, bump = 'auto'] = process.argv.slice(2);
const run = (cmd, args, input) =>
  execFileSync(cmd, args, { encoding: 'utf8', input, maxBuffer: 16 * 1024 * 1024 }).trim();
const git = (...args) => run('git', args);
const cliff = (args, input) => run('git-cliff', ['--offline', '--no-exec', ...args], input);

assert(['prepare', 'bootstrap', 'stage'].includes(operation));
assert.equal(git('rev-parse', '--show-prefix'), '', 'Run at the package repository root');
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const { version } = manifest;
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
assert.equal(lock.version, version);
assert.equal(lock.packages[''].version, version);
const changelog = readFileSync('CHANGELOG.md', 'utf8');
const notes = releaseNotes(changelog, version);
const tag = git('tag', '--merged', 'HEAD', '--sort=-version:refname')
  .split('\n')
  .find((name) => /^v\d+\.\d+\.\d+$/.test(name));

function unreleased() {
  assert(tag, 'Use bootstrap for the first release');
  const [draft] = JSON.parse(cliff(['--unreleased', '--bump', '--context']));
  assert(draft?.commits.length, `No changes since ${tag}`);
  assert.equal(draft.previous?.version, tag, 'git-cliff selected a different release tag');
  return draft;
}

if (operation === 'prepare') {
  assert.equal(git('status', '--porcelain'), '', 'Start with a clean working tree');
  assert.equal(tag, `v${version}`, 'Publish and tag the current version before preparing another');
  assert(['auto', 'patch', 'minor', 'major'].includes(bump));
  const draft = unreleased();
  const next = bump === 'auto' ? semver.valid(draft.version) : semver.inc(version, bump);
  assert(
    next && semver.gt(next, version) && semver.gte(next, draft.version),
    `Expected at least ${draft.version}`,
  );
  draft.version = `v${next}`;
  const entry = cliff(['--from-context', '-', '--strip', 'all'], JSON.stringify([draft]));
  const updated = changelog.replace(/^## /m, () => `${entry}\n\n## `);
  releaseNotes(updated, next);
  run('npm', ['version', next, '--no-git-tag-version', '--ignore-scripts']);
  writeFileSync('CHANGELOG.md', updated);
  console.log(entry);
} else {
  assert.equal(operation === 'bootstrap', !tag, 'Use bootstrap only for the first release');
  assert.equal(git('tag', '--list', `v${version}`), '', `Tag v${version} already exists`);
  if (tag) {
    const draft = unreleased();
    assert(semver.gte(version, draft.version), `Expected at least ${draft.version}`);
    if (draft.commits.some((commit) => commit.breaking)) {
      assert(hasMigration(notes), 'Add migration instructions under ### Breaking changes');
    }
  }
  const response = await fetch('https://registry.npmjs.org/drizzle-module-grants');
  assert(response.ok || response.status === 404, `npm registry returned ${response.status}`);
  const versions = response.ok ? Object.keys((await response.json()).versions) : null;
  checkPublication(manifest, process.env.GITHUB_REPOSITORY, tag?.slice(1), versions);
  mkdirSync('artifacts', { recursive: true });
  writeFileSync('artifacts/RELEASE.md', `${notes}\n`);
}
