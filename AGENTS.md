# Development

Run commands in this directory. Use the versions in `package-lock.json`.

- `npm ci --ignore-scripts` installs the development tools.
- `npm test` checks the source, the public types and migration generation.
- `npm run test:pack` installs the archive in a temporary workspace and checks its exports.
- `npm run test:db -- --frameworks` applies migrations to a temporary PostgreSQL database and checks query results. It requires Docker and Bun.
- `SCOPE_POSTGRES=18 npm run test:db` selects a PostgreSQL major version. The default image is pinned by digest.
- `npm run test:upstream` tests the newest Drizzle `rc` or `latest` version at or above each pin in a temporary directory.
- `npm run bench:types` compares compiler work for equivalent queries. Check inferred result types before comparing instantiation counts.
- `npm run bench:runtime` measures execution time and retained heap with database I/O disabled. Run benchmarks separately.
- `npm run bench:db` measures throughput and latency on a disposable PostgreSQL database. See [PERFORMANCE.md](./PERFORMANCE.md) for the workload and measurements.
- `npm run clean` removes build output and release archives.

## Changes

Keep the runtime entry point independent of Drizzle Kit and the file system. The role setting and the queries must run in the same transaction. Check rollback, role reset and concurrent calls after changes to execution.

Use the public Drizzle Kit API for generation. Only write to the new migration directory. Test an initial migration, an unchanged schema and a permission change. Keep the lower bound of each peer range equal to its development version.

## Compatibility

The package workflows run from the repository root. Require the verification and database checks before merging. The database jobs cover PostgreSQL 16–19. Each job installs the npm archive, compiles the consumer examples and runs the database tests. Add new client cases as `.mts` files in `test/client`.

The daily run at 04:23 UTC pulls current database images and checks the Drizzle and TypeScript release channels. Enable Issues and watch issue notifications. A failed scheduled run opens or updates one issue. Check the linked run, reproduce the failed job and close the issue after a successful rerun. Check the schedule after periods of inactivity. Dependency update requests run weekly. Update Drizzle pins and the installation examples together.

Pull requests run the prior consumer suite from the base commit. Manual releases use the highest `vX.Y.Z` tag on the branch. To repeat the check locally, set `SCOPE_BASE` to the previous package directory and run `npm run package`.

Changes to peer requirements, Node requirements or existing exports require review. For a breaking change, increment the minor version before 1.0 or the major version after 1.0. Add a `## X.Y.Z` section to `CHANGELOG.md` with `### Breaking changes` and migration instructions. This permits the release to skip the previous consumer suite. Keep a test for the upgrade path.

## Release

Run release workflows on the default branch. The `build` option only verifies and uploads an archive.

1. Use Conventional Commit titles for squash merges, such as `fix: reset the transaction role`, `feat: accept role names` or `feat!: change the grant format`.
2. Run **Prepare release**. The `auto` option uses git-cliff to select a version from commits since the previous tag. Features increment the minor version. Breaking changes increment the minor version before 1.0 and the major version thereafter. Other changes increment the patch version. An explicit choice may raise the version.
3. Approve the workflow runs on the generated pull request. Review `package.json`, `package-lock.json` and the new changelog entry. Write any migration instructions before merging. If a breaking change needs a version bump to pass its own checks, run `npm run release:prepare` on the clean feature branch after committing the change. Include the generated files and instructions in that pull request and skip the separate release pull request.
4. After merging, run **Verify and release** with `stage`. Select `latest` for normal installs or `next` for opt-in installs. Approve the `npm` environment if required. Check the staged version, tag and SHA-512 digest against the run. A maintainer approves the staged package on npm with 2FA.
5. Once the version is public, approve `github-release`. The workflow checks the published digest and distribution tag, then tags the tested commit and attaches the archive to the GitHub release. To promote an opt-in version later, a maintainer runs `npm dist-tag add drizzle-module-grants@X.Y.Z latest`.
