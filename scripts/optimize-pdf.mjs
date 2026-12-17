import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_TARGET = path.join(ROOT, 'public', 'pdf', 'Product Catalog.pdf');
const PYTHON_SCRIPT = path.join(SCRIPT_DIR, 'optimize-pdf.py');
const DEPS_DIR = path.join(ROOT, 'node_modules', '.cache', 'pdf-optimize-python');
const STAMP_FILE = path.join(DEPS_DIR, '.installed-packages');
const PACKAGES = ['pymupdf==1.26.7', 'pillow==11.3.0', 'pikepdf==10.18.4'];
const MARKER_KEY = Buffer.from('/FlipbookOptimized');
const MARKER_VALUE = Buffer.from('pdf-flipbook-optimizer-v1');

function isOptimized(filePath) {
  try {
    const bytes = fs.readFileSync(filePath);
    return bytes.includes(MARKER_KEY) && bytes.includes(MARKER_VALUE);
  } catch {
    return false;
  }
}

function findPython() {
  const candidates = [];
  if (process.env.PYTHON) candidates.push({ command: process.env.PYTHON, args: [] });
  candidates.push({ command: 'python3', args: [] }, { command: 'python', args: [] });
  if (process.platform === 'win32') candidates.push({ command: 'py', args: ['-3'] });
  for (const candidate of candidates) {
    const probe = spawnSync(
      candidate.command,
      [...candidate.args, '-c', 'import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)'],
      { stdio: 'ignore' },
    );
    if (probe.status === 0) return candidate;
  }
  return null;
}

function hasPip(python) {
  const result = spawnSync(python.command, [...python.args, '-m', 'pip', '--version'], {
    stdio: 'ignore',
  });
  if (result.status === 0) return true;
  const ensure = spawnSync(python.command, [...python.args, '-m', 'ensurepip', '--upgrade'], {
    stdio: 'inherit',
  });
  if (ensure.status !== 0) return false;
  return (
    spawnSync(python.command, [...python.args, '-m', 'pip', '--version'], {
      stdio: 'ignore',
    }).status === 0
  );
}

function dependenciesReady(python, env) {
  if (!fs.existsSync(DEPS_DIR)) return false;
  if (fs.existsSync(STAMP_FILE)) {
    const stamp = fs.readFileSync(STAMP_FILE, 'utf8').trim();
    if (stamp !== PACKAGES.join('\n')) return false;
  } else {
    return false;
  }
  const probe = spawnSync(
    python.command,
    [...python.args, '-c', 'import pymupdf, PIL, pikepdf'],
    { stdio: 'ignore', env },
  );
  return probe.status === 0;
}

function installDependencies(python, env) {
  if (!hasPip(python)) {
    throw new Error(`pip is unavailable for ${python.command}. Install pip or add Python 3.11+ with pip to PATH.`);
  }
  fs.mkdirSync(DEPS_DIR, { recursive: true });
  const help = spawnSync(python.command, [...python.args, '-m', 'pip', 'install', '--help'], {
    encoding: 'utf8',
  });
  const args = [...python.args, '-m', 'pip', 'install'];
  if ((help.stdout ?? '').includes('--break-system-packages')) {
    args.push('--break-system-packages');
  }
  args.push(
    '--disable-pip-version-check',
    '--no-input',
    '--no-compile',
    '--prefer-binary',
    '--retries',
    '5',
    '--timeout',
    '60',
    '--quiet',
    '--target',
    DEPS_DIR,
    ...PACKAGES,
  );
  const result = spawnSync(python.command, args, { stdio: 'inherit', env });
  if (result.status !== 0) {
    throw new Error(`pip failed to install PDF optimization packages (exit ${result.status ?? 'unknown'})`);
  }
  fs.writeFileSync(STAMP_FILE, `${PACKAGES.join('\n')}\n`);
}

function main() {
  const targets = (process.argv.slice(2).length > 0 ? process.argv.slice(2) : [DEFAULT_TARGET]).map(
    (target) => path.resolve(process.cwd(), target),
  );
  const pending = targets.filter((target) => !isOptimized(target));
  if (pending.length === 0) {
    for (const target of targets) {
      console.log(`[optimize-pdf] skip (already optimized): ${path.basename(target)}`);
    }
    return 0;
  }

  const python = findPython();
  if (!python) {
    throw new Error('Python 3.11+ was not found. Add python3/python to PATH or set PYTHON.');
  }
  const env = {
    ...process.env,
    PYTHONPATH: [DEPS_DIR, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
  };
  if (!dependenciesReady(python, env)) {
    console.log(`[optimize-pdf] installing ${PACKAGES.join(', ')} with pip...`);
    installDependencies(python, env);
  }
  if (!dependenciesReady(python, env)) {
    throw new Error('PDF optimization packages failed to import after pip install');
  }

  const result = spawnSync(python.command, [...python.args, PYTHON_SCRIPT, ...targets], {
    stdio: 'inherit',
    env,
  });
  if (result.status !== 0) {
    throw new Error(`PDF optimization failed (exit ${result.status ?? 'unknown'})`);
  }
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`[optimize-pdf] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
