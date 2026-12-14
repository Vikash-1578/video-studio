#!/usr/bin/env node
// Runs a python/ script with the project's venv (Windows or Linux/macOS layout).
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const python = existsSync('python/venv/Scripts/python.exe')
  ? 'python/venv/Scripts/python.exe'
  : existsSync('python/venv/bin/python')
    ? 'python/venv/bin/python'
    : 'python';
const result = spawnSync(python, process.argv.slice(2), { stdio: 'inherit' });
process.exit(result.status ?? 1);
