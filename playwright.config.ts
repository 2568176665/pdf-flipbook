import fs from 'node:fs';
import path from 'node:path';
import { chromium, defineConfig } from '@playwright/test';

function resolveChromiumExecutable(): string | undefined {
  const defaultExe = chromium.executablePath();
  if (fs.existsSync(defaultExe)) return defaultExe;

  const localAppData = process.env['LOCALAPPDATA'];
  if (!localAppData) return undefined;
  const cachedDir = path.join(localAppData, 'ms-playwright');
  if (!fs.existsSync(cachedDir)) return undefined;

  const candidates = fs
    .readdirSync(cachedDir)
    .filter((name) => name.startsWith('chromium-'))
    .sort()
    .reverse();

  for (const dir of candidates) {
    const exe = path.join(cachedDir, dir, 'chrome-win64', 'chrome.exe');
    if (fs.existsSync(exe)) return exe;
  }
  return undefined;
}

const executablePath = resolveChromiumExecutable();

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  expect: {
    timeout: 15_000,
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.02,
    },
  },
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 1280, height: 720 },
    trace: 'retain-on-failure',
    launchOptions: {
      executablePath,
      args: [
        '--enable-webgl',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
      ],
    },
  },
  webServer: {
    command: 'npm run dev -- --strictPort --host 127.0.0.1 --port 4173',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env['CI'],
    timeout: 30_000,
  },
});
