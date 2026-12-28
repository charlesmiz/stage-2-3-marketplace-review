import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rawArgs = process.argv.slice(2);
let port = process.env.PORT || '3000';
let hostname = '0.0.0.0';
const passthrough = [];

for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i];
  if (arg === '--port' || arg === '-p') {
    if (rawArgs[i + 1]) {
      port = rawArgs[i + 1];
      i += 1;
    }
  } else if (arg.startsWith('--port=')) {
    port = arg.slice('--port='.length);
  } else if (arg === '--host' || arg === '--hostname' || arg === '-H') {
    if (rawArgs[i + 1]) {
      hostname = rawArgs[i + 1];
      i += 1;
    }
  } else if (arg.startsWith('--host=')) {
    hostname = arg.slice('--host='.length);
  } else if (arg.startsWith('--hostname=')) {
    hostname = arg.slice('--hostname='.length);
  } else {
    passthrough.push(arg);
  }
}

// Clear stale dev cache before starting `next dev` (isolated from production `.next`).
const nextDevDir = path.resolve(process.cwd(), '.next-dev');
if (fs.existsSync(nextDevDir)) {
  fs.rmSync(nextDevDir, { recursive: true, force: true });
}

const nextBin = path.resolve(
  process.cwd(),
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'next.cmd' : 'next'
);

const existingNodeOptions = process.env.NODE_OPTIONS || '';
const hasHeapLimit = existingNodeOptions.includes('--max-old-space-size');
const nodeOptions = hasHeapLimit
  ? existingNodeOptions
  : `${existingNodeOptions} --max-old-space-size=1536`.trim();

const child = spawn(
  nextBin,
  ['dev', '-p', String(port), '-H', String(hostname), ...passthrough],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: '1',
      NODE_OPTIONS: nodeOptions,
    },
  }
);

const forwardSignal = (signal) => {
  if (!child.killed) {
    try {
      child.kill(signal);
    } catch {
      // Process already exited
    }
  }
};

process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));
process.on('SIGHUP', () => forwardSignal('SIGHUP'));

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
