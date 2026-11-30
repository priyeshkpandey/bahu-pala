// Runs the API (memory storage) and the Vite dev server together.
import { spawn } from 'node:child_process';

const run = (cmd: string, args: string[], env: Record<string, string> = {}) =>
  spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } });

const procs = [
  run('npx', ['tsx', 'watch', 'src/server/index.ts'], { STORAGE: 'memory' }),
  run('npx', ['vite']),
];
const stop = () => {
  for (const p of procs) p.kill('SIGTERM');
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', stop);
