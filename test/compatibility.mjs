import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  checkPublication,
  checkUpgrade,
  releaseNotes,
  upstreamVersion,
} from '../scripts/compatibility.mjs';

test('checks new release candidates and stable versions without downgrading to a legacy release', () => {
  const pinned = '1.0.0-rc.6';
  assert.equal(upstreamVersion(pinned, { latest: '0.45.4' }), pinned);
  assert.equal(upstreamVersion(pinned, { rc: '1.0.0-rc.10', latest: '0.45.4' }), '1.0.0-rc.10');
  assert.equal(upstreamVersion(pinned, { rc: pinned, latest: '1.0.0' }), '1.0.0');
});

test('checks existing consumers unless a breaking release includes upgrade instructions', () => {
  const previous = {
    name: 'drizzle-module-grants',
    version: '0.1.0',
    exports: { '.': './index.js', './migrations': './migrations.js' },
    peerDependencies: { 'drizzle-orm': '1.0.0-rc.6' },
  };
  const patch = { ...previous, version: '0.1.1' };
  const patchNotes = '## 0.1.1\n\n### Fixes\n\n- Reset the role after a rollback.';
  assert(checkUpgrade(previous, previous, ''));
  assert(checkUpgrade(previous, patch, patchNotes));
  assert.throws(() => checkUpgrade(previous, patch, ''), /0\.1\.1/);
  assert.throws(
    () => checkUpgrade(previous, { ...patch, exports: {} }, patchNotes),
    /Missing export/,
  );
  const changed = { ...patch, peerDependencies: { 'drizzle-orm': '1.0.0' } };
  const notes = '## 0.2.0\n\n### Breaking changes\n\nInstall drizzle-orm 1.0.0.';
  assert.throws(() => checkUpgrade(previous, changed, patchNotes), /peerDependencies/);
  const minor = { ...changed, version: '0.2.0' };
  assert.throws(
    () => checkUpgrade(previous, minor, '## 0.2.0\n\nUpdate peers.'),
    /peerDependencies/,
  );
  assert.equal(checkUpgrade(previous, minor, notes), false);
  const stable = { ...previous, version: '1.0.0' };
  const next = { ...changed, version: '1.1.0' };
  assert.throws(
    () => checkUpgrade(stable, next, notes.replace('0.2.0', '1.1.0')),
    /migration instructions/,
  );
  assert.equal(
    checkUpgrade(stable, { ...next, version: '2.0.0' }, notes.replace('0.2.0', '2.0.0')),
    false,
  );
});

test('extracts only the current release and rejects missing, old or duplicate notes', () => {
  const entry = '## 0.2.0\n\n### Features\n\n- Add role aliases.';
  const history = `${entry}\n\n## 0.1.0\n\nInitial release.`;
  assert.equal(
    releaseNotes(history.replaceAll('\n', '\r\n'), '0.2.0'),
    '### Features\n\n- Add role aliases.',
  );
  assert.throws(() => releaseNotes(history, '0.1.0'));
  assert.throws(() => releaseNotes(`${entry}\n\n${history}`, '0.2.0'));
  assert.throws(() => releaseNotes('## 0.2.0\n\n### Features\n', '0.2.0'));
});

test('generated summaries and empty migration sections cannot waive consumer checks', () => {
  const from = { name: 'drizzle-module-grants', version: '0.1.0', exports: {} };
  const to = { ...from, version: '0.2.0' };
  const draft = '## 0.2.0\n\n### Features\n\n- **Breaking:** change the role argument.';
  assert.throws(() => checkUpgrade(from, to, draft), /migration instructions/);
  const empty = '## 0.2.0\n\n### Breaking changes\n\n### Fixes\n\n- Reset roles.';
  assert.throws(() => checkUpgrade(from, to, empty), /migration instructions/);
  assert(
    checkUpgrade(from, to, '## 0.2.0\n\nNew role API.\n\n## 0.1.0\n\n### Breaking changes\n\nOld.'),
  );
});

const cliff = (args, input) =>
  execFileSync('git-cliff', ['--offline', '--no-exec', ...args], { encoding: 'utf8', input });

test(
  'git-cliff applies the release policy and leaves migration notes to the author',
  { skip: spawnSync('git', ['rev-parse', '--verify', 'HEAD']).status !== 0 },
  () => {
    for (const [previous, message, expected] of [
      ['0.1.0', 'fix: reset roles', '0.1.1'],
      ['0.1.0', 'feat(scope): accept role names', '0.2.0'],
      ['0.1.0', 'fix!: require role names', '0.2.0'],
      ['1.1.0', 'feat!: require role names', '2.0.0'],
    ]) {
      const [draft] = JSON.parse(
        cliff([
          '--context',
          '--tag-pattern',
          '^$',
          '--with-commit',
          message,
          '--with-commit',
          `chore(release): v${previous}`,
          'HEAD..HEAD',
        ]),
      );
      draft.previous = { ...draft, version: `v${previous}`, commits: [], previous: null };
      const entry = cliff(
        ['--from-context', '-', '--bump', '--strip', 'all'],
        JSON.stringify([draft]),
      );
      const notes = releaseNotes(entry, expected);
      assert(notes.includes(message.split(': ')[1]));
      assert.equal(notes.includes('**Breaking:**'), message.includes('!:'));
      assert.doesNotMatch(notes, /### Breaking changes|chore\(release\)/);
    }
  },
);

test('requires a matching repository, an unused version and the newest published baseline', () => {
  const repo = 'owner/drizzle-module-grants';
  const manifest = {
    name: 'drizzle-module-grants',
    version: '0.2.0',
    repository: { url: `git+https://github.com/${repo}.git` },
  };
  const published = ['0.1.0', '0.1.10', '0.1.9'];
  checkPublication(manifest, repo, undefined, null);
  checkPublication(manifest, repo, '0.1.10', published);
  assert.throws(() => checkPublication(manifest, 'wrong/repo', undefined, null), /repository.url/);
  assert.throws(() => checkPublication(manifest, repo, undefined, published), /already exists/);
  assert.throws(() => checkPublication(manifest, repo, '0.1.0', published), /newest published/);
  assert.throws(() => checkPublication(manifest, repo, '0.2.0', ['0.2.0']), /Bump/);
  assert.throws(() => checkPublication(manifest, repo, '0.1.0', null), /does not exist/);
  assert.throws(() =>
    checkPublication({ ...manifest, version: '0.2.0-rc.1' }, repo, undefined, null),
  );
});
