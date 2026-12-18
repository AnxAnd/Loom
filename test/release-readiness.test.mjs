import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_SETTINGS } from '../lib/config.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Poll the server health endpoint until it responds 200 or the child exits / times out.
 */
async function waitForServer(baseUrl, child, getLogs, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Server exited prematurely with code ${child.exitCode}.\n${getLogs()}`
      );
    }

    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const body = await res.json();
        if (body?.ok) return;
      }
    } catch (err) {
      lastErr = err;
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(
    `Timed out waiting for ${baseUrl}/api/health (${lastErr?.message || 'no response'}).\n${getLogs()}`
  );
}

/**
 * Terminate a spawned child process gracefully, falling back to SIGKILL if needed.
 */
async function stopChildProcess(child) {
  if (!child || child.exitCode !== null) return;

  await new Promise((resolve) => {
    const killTimer = setTimeout(() => {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    }, 2000);

    child.once('exit', () => {
      clearTimeout(killTimer);
      resolve();
    });

    child.kill('SIGTERM');
  });
}

describe('Release readiness: packaging & documentation', () => {
  it('includes an MIT LICENSE file', async () => {
    const licensePath = path.join(ROOT_DIR, 'LICENSE');
    const licenseText = await fs.readFile(licensePath, 'utf8');
    assert.match(licenseText, /MIT License/);
  });

  it('README.md and docs document env vars, tests, core modules, and localhost security guidance', async () => {
    const [readme, archDoc, changelog, contributing, security] = await Promise.all([
      fs.readFile(path.join(ROOT_DIR, 'README.md'), 'utf8'),
      fs.readFile(path.join(ROOT_DIR, 'docs', 'ARCHITECTURE.md'), 'utf8'),
      fs.readFile(path.join(ROOT_DIR, 'CHANGELOG.md'), 'utf8'),
      fs.readFile(path.join(ROOT_DIR, 'CONTRIBUTING.md'), 'utf8'),
      fs.readFile(path.join(ROOT_DIR, 'SECURITY.md'), 'utf8'),
    ]);

    for (const token of [
      'assets/loom_logo.png',
      'LOOM_PORT',
      'LOOM_HOST',
      'npm test',
      'docs/ARCHITECTURE.md',
      'CHANGELOG.md',
      'CONTRIBUTING.md',
      'SECURITY.md',
    ]) {
      assert.ok(readme.includes(token), `README.md should mention "${token}"`);
    }

    for (const token of ['layout.js', 'theme-studio.js', 'dag.mjs']) {
      assert.ok(archDoc.includes(token), `docs/ARCHITECTURE.md should mention "${token}"`);
    }

    assert.match(readme, /localhost security/i);
    assert.match(readme, /127\.0\.0\.1/);
    assert.match(readme, /0\.0\.0\.0/);
    assert.match(readme, /untrusted networks/i);
    assert.match(changelog, /\[1\.0\.0\]/);
    assert.match(contributing, /npm test/);
    assert.match(security, /127\.0\.0\.1/);
  });
});

describe('Release readiness: no personal defaults hardcoded', () => {
  it('DEFAULT_SETTINGS has neutral defaultModel and systemPrompt', () => {
    if (!process.env.LOOM_DEFAULT_MODEL) {
      assert.equal(DEFAULT_SETTINGS.defaultModel, '');
    }
    assert.doesNotMatch(DEFAULT_SETTINGS.systemPrompt, /Swift\s*1\.5/i);
    assert.doesNotMatch(DEFAULT_SETTINGS.systemPrompt, /Qwen\s*3\.8/i);
  });

  it('public/index.html and public/js/hud.js do not hardcode personal model presets', async () => {
    const [indexHtml, hudJs] = await Promise.all([
      fs.readFile(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8'),
      fs.readFile(path.join(ROOT_DIR, 'public', 'js', 'hud.js'), 'utf8'),
    ]);

    assert.ok(
      !indexHtml.includes('swift-1.5-qwen3.8-27b-48k'),
      'public/index.html must not contain swift-1.5-qwen3.8-27b-48k'
    );
    assert.ok(
      !hudJs.includes('swift-1.5-qwen3.8-27b-48k'),
      'public/js/hud.js must not contain swift-1.5-qwen3.8-27b-48k'
    );
  });
});

describe('Release readiness: fresh-user blank-slate server integration', () => {
  const PORT = 18085;
  const HOST = '127.0.0.1';
  const BASE_URL = `http://${HOST}:${PORT}`;

  let tmpHome = null;
  let tmpWork = null;
  let child = null;

  after(async () => {
    await stopChildProcess(child);
    child = null;
    if (tmpHome) {
      await fs.rm(tmpHome, { recursive: true, force: true });
      tmpHome = null;
    }
    if (tmpWork) {
      await fs.rm(tmpWork, { recursive: true, force: true });
      tmpWork = null;
    }
  });

  it('starts cleanly in an isolated blank-slate environment and serves expected responses', async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-release-home-'));
    tmpWork = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-release-work-'));

    const env = { ...process.env };
    delete env.LOOM_DEFAULT_MODEL;
    Object.assign(env, {
      HOME: tmpHome,
      LOOM_PORT: String(PORT),
      LOOM_HOST: HOST,
      LOOM_WORKSPACE: tmpWork,
      LOOM_LLAMA_DIR: path.join(tmpHome, 'llama.cpp'),
      LOOM_LLAMA_URL: 'http://127.0.0.1:18099',
      DBUS_SESSION_BUS_ADDRESS: '',
      XDG_RUNTIME_DIR: path.join(tmpHome, 'no-systemd'),
    });

    let stdout = '';
    let stderr = '';
    child = spawn(process.execPath, [path.join(ROOT_DIR, 'server.mjs')], {
      cwd: ROOT_DIR,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    const getLogs = () => `stdout:\n${stdout}\nstderr:\n${stderr}`;

    await waitForServer(BASE_URL, child, getLogs);

    // 1. Settings reflect blank-slate defaults and configured workspace
    const settingsRes = await fetch(`${BASE_URL}/api/settings`);
    assert.equal(settingsRes.status, 200);
    const settings = await settingsRes.json();
    assert.equal(settings.defaultModel, '');
    assert.equal(settings.workspaceRoot, tmpWork);
    assert.equal(settings.activeThemeId, 'loom-monochrome');

    // 2. Local models still report valid diskFreeGiB when ~/llama.cpp/models does not exist
    const modelsRes = await fetch(`${BASE_URL}/api/models/local`);
    assert.equal(modelsRes.status, 200);
    const localModels = await modelsRes.json();
    assert.ok(localModels.hardware, 'Expected hardware telemetry object');
    assert.ok(
      typeof localModels.hardware.diskFreeGiB === 'number' && localModels.hardware.diskFreeGiB > 0,
      `Expected hardware.diskFreeGiB > 0, got ${localModels.hardware?.diskFreeGiB}`
    );

    // 3. Llama status reports offline and no systemd unit available
    const statusRes = await fetch(`${BASE_URL}/api/llama/status`);
    assert.equal(statusRes.status, 200);
    const llamaStatus = await statusRes.json();
    assert.equal(llamaStatus.online, false);
    assert.equal(llamaStatus.systemdAvailable, false);

    // 4. Controlling llama-server without systemd returns 400 with manual start instructions
    const controlRes = await fetch(`${BASE_URL}/api/llama/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start' }),
    });
    assert.equal(controlRes.status, 400);
    const controlBody = await controlRes.json();
    assert.equal(controlBody.ok, false);
    assert.equal(typeof controlBody.error, 'string');
    assert.match(controlBody.error, /start llama-server manually/i);

    // 5. Missing chat returns 404
    const missingChatRes = await fetch(`${BASE_URL}/api/chats/missing_id`);
    assert.equal(missingChatRes.status, 404);

    // 6. Favicon routes return expected status codes
    const svgRes = await fetch(`${BASE_URL}/favicon.svg`);
    assert.equal(svgRes.status, 200);

    const icoRes = await fetch(`${BASE_URL}/favicon.ico`);
    assert.equal(icoRes.status, 204);
  });
});
