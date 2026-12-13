import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';

const major = process.env.SCOPE_POSTGRES;
if (major && !/^(16|17|18|19|latest)$/.test(major)) {
  throw new Error('SCOPE_POSTGRES must be 16, 17, 18, 19 or latest');
}
const pgImage = major
  ? `postgres:${major === 'latest' ? '' : `${major}-`}alpine`
  : 'postgres:17-alpine@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67';
const dogImage =
  'ghcr.io/pgdogdev/pgdog:v0.1.68@sha256:28fb79561cb69d7a7e0af0b0a50885b2bf50c2772d9ebc7793e44fab4df01ed5';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const port = (name, n) => Number(docker('port', name, String(n)).split(':').at(-1));
const interrupt = () => process.exit(130);

export async function withDatabase(root, pooler, run) {
  const pg = `scope-${randomUUID()}`;
  const dog = `${pg}-dog`;
  const network = `${pg}-net`;
  const password = randomUUID();
  const ownerPassword = randomUUID();
  const containers = [];
  function cleanup() {
    for (const id of containers.toReversed()) docker('rm', '-fv', id);
    docker('network', 'rm', network);
  }
  docker('network', 'create', network);
  process.once('exit', cleanup);
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    containers.push(
      docker(
        'run',
        '-d',
        '--name',
        pg,
        '--network',
        network,
        '-p',
        '127.0.0.1::5432',
        '-e',
        `POSTGRES_PASSWORD=${ownerPassword}`,
        '-e',
        'POSTGRES_DB=lab',
        pgImage,
      ),
    );
    for (let i = 0; ; i++) {
      try {
        docker('exec', pg, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'lab');
        break;
      } catch (error) {
        if (i >= 100) throw error;
        await delay(150);
      }
    }
    const version = docker(
      'exec',
      pg,
      'psql',
      '-U',
      'postgres',
      '-d',
      'lab',
      '-Atc',
      'SHOW server_version',
    );
    if (major && major !== 'latest' && !version.startsWith(`${major}.`)) {
      throw new Error(`Expected PostgreSQL ${major}, got ${version}`);
    }
    console.log(`PostgreSQL ${version}`);
    execFileSync(
      'docker',
      ['exec', '-i', pg, 'psql', '-U', 'postgres', '-d', 'lab', '-v', 'ON_ERROR_STOP=1'],
      { input: `CREATE ROLE app LOGIN PASSWORD '${password}';` },
    );
    const connection = { password, ownerPassword, direct: port(pg, 5432) };
    if (!pooler) return await run(connection);
    writeFileSync(
      join(root, 'pgdog.toml'),
      `[general]
host = "0.0.0.0"
port = 6432
pooler_mode = "transaction"
default_pool_size = 1
min_pool_size = 0
prepared_statements = "extended"
[[databases]]
name = "lab"
host = "${pg}"
port = 5432
`,
    );
    writeFileSync(
      join(root, 'users.toml'),
      `[[users]]\nname = "app"\ndatabase = "lab"\npassword = "${password}"\n`,
    );
    containers.push(
      docker('create', '--name', dog, '--network', network, '-p', '127.0.0.1::6432', dogImage),
    );
    for (const file of ['pgdog.toml', 'users.toml'])
      docker('cp', join(root, file), `${dog}:/pgdog/${file}`);
    docker('start', dog);
    await run({ ...connection, proxy: port(dog, 6432) });
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    process.off('exit', cleanup);
    cleanup();
  }
}
