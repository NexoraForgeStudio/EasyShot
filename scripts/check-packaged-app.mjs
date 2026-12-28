import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

async function stopTree(child) {
  if (process.platform === 'win32') await new Promise(r => spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).on('close', r));
  else child.kill('SIGKILL');
}

export async function smokePackagedApp(executable, { startupTimeout = 60000 } = {}) {
  const data = join(await mkdtemp(join(tmpdir(), 'easyshot-packaged-smoke-')), 'user-data');
  // A packaged build cannot honor EASYSHOT_DATA_DIR, so isolate Chromium's profile instead of touching the
  // user's real one. Chromium writes DevToolsActivePort there with the port of the CDP endpoint.
  const child = spawn(executable, ['--remote-debugging-port=0', `--user-data-dir=${data}`], { stdio: 'ignore' });
  try {
    const portFile = join(data, 'DevToolsActivePort');
    let port;
    for (let attempt = 0; attempt < 150 && !port; attempt += 1) {
      await new Promise(r => setTimeout(r, 200));
      if (existsSync(portFile)) port = (await readFile(portFile, 'utf8')).split('\n')[0].trim();
    }
    if (!port) throw new Error('The packaged app never opened a DevTools endpoint.');
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    try {
      // Playwright's Electron loader defers window creation until it is attached; a packaged binary skips
      // that loader, so the window exists before CDP connects and must be discovered from the context.
      let context = browser.contexts()[0];
      if (!context) context = await browser.waitForEvent('context', { timeout: startupTimeout });
      const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: startupTimeout });
      await page.waitForURL(/dist\/index\.html/, { timeout: startupTimeout });
      await page.getByRole('heading', { name: 'EasyShot', exact: true }).waitFor({ timeout: startupTimeout });
      const state = await page.evaluate(() => ({
        api: typeof window.easyshot,
        require: 'require' in window,
        title: document.title,
      }));
      if (state.api !== 'object' || state.require || state.title !== 'EasyShot') throw new Error(`Packaged renderer is not the expected app: ${JSON.stringify(state)}`);
      // Both calls reach resources/input through the packaged helper path, so a staged-but-unusable
      // helper fails here rather than at the user's first capture.
      const native = await page.evaluate(async () => ({
        permissions: await window.easyshot.permissionReport(),
        inbox: await window.easyshot.inboxSystemStatus(),
      }));
      if (!native.permissions.ok || !native.inbox.ok) throw new Error(`Packaged native helpers failed: ${JSON.stringify(native)}`);
      return { url: page.url(), ...state, native };
    } finally {
      await browser.close();
    }
  } finally {
    await stopTree(child);
    await rm(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const executable = process.argv[2];
  if (!executable) throw new Error('Usage: node scripts/check-packaged-app.mjs <path to the packaged EasyShot executable>');
  console.log(JSON.stringify(await smokePackagedApp(executable), null, 2));
}
