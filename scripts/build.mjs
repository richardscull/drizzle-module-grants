import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
rmSync('build', { recursive: true, force: true });
function compile(...options) {
  execFileSync(
    process.execPath,
    ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json', ...options],
    {
      stdio: 'inherit',
    },
  );
}
compile();
compile('--module', 'commonjs', '--moduleResolution', 'node', '--noCheck', '--outDir', 'build/cjs');
writeFileSync('build/cjs/package.json', '{"type":"commonjs"}\n');
