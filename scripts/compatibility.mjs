import assert from 'node:assert/strict';
import semver from 'semver';

export function upstreamVersion(pinned, tags) {
  return semver.rsort([pinned, tags.rc, tags.latest].filter((v) => semver.valid(v)))[0];
}

export function releaseNotes(changelog, version) {
  const entries = changelog.replaceAll('\r\n', '\n').split(/^## /m).slice(1);
  const matches = entries.filter((entry) => entry.startsWith(`${version}\n`));
  assert(
    matches.length === 1 && matches[0] === entries[0],
    `Expected one leading ## ${version} entry`,
  );
  const body = matches[0].slice(version.length).trim();
  assert(/^(?!#|<!--)\S/m.test(body), `Missing release notes for ${version}`);
  return body;
}

export function hasMigration(notes) {
  const section = notes.split(/^### Breaking changes\n/m)[1]?.split(/^### /m)[0];
  return Boolean(section && /^(?!#|<!--)\S/m.test(section));
}

export function checkPublication(manifest, repository, previous, versions) {
  assert.equal(manifest.name, 'drizzle-module-grants');
  assert(repository, 'Missing GitHub repository');
  assert.equal(
    manifest.repository?.url,
    `git+https://github.com/${repository}.git`,
    'Set repository.url to the exact GitHub repository URL',
  );
  const { version } = manifest;
  assert(semver.valid(version) === version && !semver.prerelease(version), 'Expected X.Y.Z');
  if (!previous) {
    assert.equal(versions, null, 'The npm package already exists. Check the release tags.');
    return;
  }
  assert(versions, 'The npm package does not exist');
  const latest = semver.rsort(versions.filter((v) => semver.valid(v) && !semver.prerelease(v)))[0];
  assert.equal(
    previous,
    latest,
    'The previous release tag must match the newest published version',
  );
  assert(semver.gt(version, previous), `Bump the version above ${previous}`);
}

export function checkUpgrade(previous, candidate, changelog) {
  assert.equal(candidate.name, previous.name);
  const from = new semver.SemVer(previous.version);
  const to = new semver.SemVer(candidate.version);
  assert(semver.gte(to, from), `Version decreased from ${from} to ${to}`);
  const boundary = to.major > from.major || (from.major === 0 && to.minor > from.minor);
  if (semver.gt(to, from)) {
    const notes = releaseNotes(changelog, to.toString());
    const migration = hasMigration(notes);
    if (notes.includes('**Breaking:**') || /^### Breaking changes$/m.test(notes)) {
      assert(
        boundary && migration,
        'A breaking change requires a version bump and migration instructions',
      );
    }
    if (boundary && migration) return false;
  }

  const message =
    'A breaking change requires a version bump and migration instructions in CHANGELOG.md';
  for (const key of ['engines', 'peerDependencies', 'peerDependenciesMeta']) {
    assert.deepEqual(candidate[key], previous[key], `${key} changed. ${message}`);
  }
  for (const key of Object.keys(previous.exports)) {
    assert(Object.hasOwn(candidate.exports, key), `Missing export ${key}. ${message}`);
  }
  return true;
}
