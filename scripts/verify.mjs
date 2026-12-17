import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const target = process.argv[2];
if (!['scripts', 'server', 'client'].includes(target)) {
  throw new Error('Expected scripts, server or client');
}

const cwd = fileURLToPath(new URL(`../${target}/`, import.meta.url));

function run(command) {
  console.log(`[${target}] ${command}`);
  const result = spawnSync(command, { cwd, shell: true, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (target === 'scripts') {
  const python = process.platform === 'win32' ? 'python' : 'python3';
  run(`${python} -m unittest discover -s . -p "test_*.py"`);
} else if (target === 'server') {
  const wrapper = process.platform === 'win32' ? '.\\mvnw.cmd' : './mvnw';
  run(`${wrapper} -B -ntp checkstyle:check verify`);
} else {
  if (!existsSync(new URL('../client/node_modules/', import.meta.url))) run('npm ci');
  run('npm run lint');
  run('npm run format:check');
  run('npm test');
  run('npm run build');
}
