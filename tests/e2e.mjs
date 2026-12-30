import { spawn } from 'node:child_process';
import http from 'node:http';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME_BIN = '/usr/bin/google-chrome';
const PROJECT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR || '/tmp/scarpline-after';
const PREVIEW_PORT = 4173;
const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}`;

const SHADER_ERROR_RE =
  /THREE\.WebGLProgram|Shader Error|INVALID_OPERATION|INVALID_VALUE|WebGL: INVALID|GL_INVALID|WGSL|WebGPU|GPUPipelineError|validation error|\bTSL\b|THREE\.TSL|NodeBuilder|bindTexture|deleted object|weak map key|PostProcessing render error|Frame render error|Mismatch between texture format/i;

const EXPECTED_WEBGL2_FALLBACK_RE =
  /THREE\.WebGPURenderer:\s*WebGPU is not available, running under WebGL2 backend\./i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', (e) => reject(new Error(`WS error: ${e.message || e}`)), { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        const list = this.listeners.get(msg.method);
        if (list) for (const fn of list) fn(msg.params);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}, timeoutMs = 180000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout after ${timeoutMs}ms on ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval exception: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`);
    }
    return res.result?.value;
  }

  async waitFor(expression, timeoutMs = 20000, stepMs = 150) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const ok = await this.eval(`Boolean(${expression})`);
      if (ok) return true;
      await sleep(stepMs);
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  }

  async clickSelector(selector) {
    const ok = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!ok) throw new Error(`Selector not found for click: ${selector}`);
  }

  async mouseClick(x, y, button = 'left') {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
    await sleep(60);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
  }

  async mouseWheel(x, y, deltaY, steps = 1) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (let i = 0; i < steps; i++) {
      await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
      await sleep(60);
    }
  }

  async pressKey(key, code = key, keyCode = 0) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
    await sleep(70);
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
  }

  async screenshot(outPath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(data, 'base64');
    writeFileSync(outPath, buf);
    return buf.length;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for HTTP ${url}`);
}

function pngBufferLooksNonBlank(buf) {
  return buf.length > 15000;
}

function rawHttpGet(port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: rawPath, method: 'GET' },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function launchChrome(port, width = 1280, height = 720, options = {}) {
  const { enableWebGpu = false } = options;
  const userDataDir = mkdtempSync(join(tmpdir(), 'scarpline-chrome-'));
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-extensions',
    `--window-size=${width},${height}`,
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--autoplay-policy=no-user-gesture-required',
    ...(enableWebGpu ? ['--enable-unsafe-webgpu'] : []),
    `--user-data-dir=${userDataDir}`,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ];

  const proc = spawn(CHROME_BIN, args, { stdio: ['ignore', 'ignore', 'pipe'] });

  let stderrBuf = '';
  proc.stderr.on('data', (d) => {
    stderrBuf += String(d);
  });

  await waitForHttp(`http://127.0.0.1:${port}/json/version`, 15000);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error(`No CDP page target found. stderr=${stderrBuf}`);
  }

  return {
    proc,
    wsUrl: pageTarget.webSocketDebuggerUrl,
    cleanup: () => {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      try {
        rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };
}

async function waitFrames(cdp, count = 4) {
  await cdp.eval(`new Promise((resolve) => {
    let left = ${count};
    const step = () => {
      if (--left <= 0) resolve(true);
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  })`);
}

async function checkNoRectOverlap(cdp, selA, selB) {
  const res = await cdp.eval(`(() => {
    const a = document.querySelector(${JSON.stringify(selA)});
    const b = document.querySelector(${JSON.stringify(selB)});
    if (!a || !b) return { missing: true, selA: ${JSON.stringify(selA)}, selB: ${JSON.stringify(selB)} };
    if (a.hidden || b.hidden) return { skipped: true };
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    if (ra.width === 0 || ra.height === 0 || rb.width === 0 || rb.height === 0) return { skipped: true };
    const overlapX = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
    const overlapY = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
    return {
      overlap: overlapX > 1 && overlapY > 1,
      overlapX,
      overlapY,
      ra: { l: ra.left, t: ra.top, r: ra.right, b: ra.bottom },
      rb: { l: rb.left, t: rb.top, r: rb.right, b: rb.bottom },
    };
  })()`);
  if (res.missing) {
    throw new Error(`Rect check missing element: ${JSON.stringify(res)}`);
  }
  if (!res.skipped && res.overlap) {
    throw new Error(`UI overlap detected between ${selA} and ${selB}: ${JSON.stringify(res)}`);
  }
}

function attachListeners(cdp, bucket, originPrefix, options = {}) {
  const { allowWebGpuFallbackNotice = false } = options;

  cdp.on('Runtime.consoleAPICalled', (p) => {
    const text = p.args.map((a) => a.value ?? a.description ?? '').join(' ');
    if (p.type === 'error') {
      bucket.consoleErrors.push(text);
    } else if (p.type === 'warning') {
      if (allowWebGpuFallbackNotice && EXPECTED_WEBGL2_FALLBACK_RE.test(text)) {
        bucket.infoNotices.push(text);
        return;
      }
      if (SHADER_ERROR_RE.test(text)) {
        bucket.consoleShaderWarnings.push(text);
      }
    }
  });

  cdp.on('Log.entryAdded', (p) => {
    const entry = p.entry || {};
    const text = entry.text || '';
    const level = entry.level || '';
    if (allowWebGpuFallbackNotice && /No available adapters\./i.test(text)) {
      bucket.infoNotices.push(text);
      return;
    }
    if (level === 'error') {
      bucket.browserErrors.push(`[${entry.source || 'log'}] ${text}${entry.url ? ` (${entry.url})` : ''}`);
    } else if (level === 'warning' && SHADER_ERROR_RE.test(text)) {
      bucket.consoleShaderWarnings.push(`[browser:${entry.source || 'log'}] ${text}`);
    }
  });

  cdp.on('Runtime.exceptionThrown', (p) => {
    bucket.pageErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'unknown');
  });

  cdp.on('Network.requestWillBeSent', (p) => {
    const url = p.request?.url || '';
    if (!url.startsWith(originPrefix) && !url.startsWith('data:') && !url.startsWith('blob:')) {
      bucket.externalRequests.push(url);
    }
  });

  cdp.on('Network.responseReceived', (p) => {
    const status = p.response?.status || 0;
    const url = p.response?.url || '';
    if (status >= 400 && url.startsWith(originPrefix)) {
      bucket.httpErrors.push(`${status} ${url}`);
    }
  });

  cdp.on('Network.loadingFailed', (p) => {
    if (!p.canceled) bucket.failedRequests.push(`${p.type}: ${p.errorText} (${p.blockedReason || ''})`);
  });
}

function createErrorBucket() {
  return {
    consoleErrors: [],
    browserErrors: [],
    consoleShaderWarnings: [],
    pageErrors: [],
    externalRequests: [],
    httpErrors: [],
    failedRequests: [],
    infoNotices: [],
  };
}

function summarizeErrors(bucket) {
  return {
    consoleErrors: bucket.consoleErrors.length,
    browserErrors: bucket.browserErrors.length,
    shaderWarnings: bucket.consoleShaderWarnings.length,
    pageErrors: bucket.pageErrors.length,
    httpErrors: bucket.httpErrors.length,
    failedRequests: bucket.failedRequests.length,
    externalRequests: bucket.externalRequests.length,
    infoNotices: bucket.infoNotices.length,
  };
}

function formatRenderStats(stats) {
  if (!stats) return 'null';
  return `backend=${stats.backend} fps=${stats.fps} frameMs=${stats.frameMs} drawCalls=${stats.drawCalls} tris=${stats.triangles} size=${stats.renderWidth}x${stats.renderHeight} active=${stats.rendererActive}`;
}

function assertBackendAndStats(label, renderStats, globalStats, expectedBackend) {
  if (!renderStats?.rendererActive) {
    throw new Error(`[${label}] Expected rendererActive === true, got ${JSON.stringify(renderStats)}`);
  }
  if (renderStats.backend !== expectedBackend) {
    throw new Error(
      `[${label}] Expected renderStats.backend === '${expectedBackend}', got '${renderStats.backend}' (${JSON.stringify(renderStats)})`
    );
  }
  if (globalStats) {
    if (!globalStats.rendererActive || globalStats.backend !== expectedBackend) {
      throw new Error(
        `[${label}] __scarplineStats mismatch: expected backend='${expectedBackend}' active=true, got ${JSON.stringify(globalStats)}`
      );
    }
  }
}

function assertZeroErrors(label, bucket) {
  if (bucket.consoleErrors.length > 0) {
    throw new Error(`[${label}] Console errors (${bucket.consoleErrors.length}):\n${bucket.consoleErrors.join('\n')}`);
  }
  if (bucket.browserErrors.length > 0) {
    throw new Error(`[${label}] Browser log errors (${bucket.browserErrors.length}):\n${bucket.browserErrors.join('\n')}`);
  }
  if (bucket.consoleShaderWarnings.length > 0) {
    throw new Error(
      `[${label}] WebGPU/WGSL/TSL/WebGL/Shader warnings (${bucket.consoleShaderWarnings.length}):\n${bucket.consoleShaderWarnings.join('\n')}`
    );
  }
  if (bucket.pageErrors.length > 0) {
    throw new Error(`[${label}] Page errors (${bucket.pageErrors.length}):\n${bucket.pageErrors.join('\n')}`);
  }
  if (bucket.httpErrors.length > 0) {
    throw new Error(`[${label}] HTTP >=400 errors (${bucket.httpErrors.length}):\n${bucket.httpErrors.join('\n')}`);
  }
  if (bucket.externalRequests.length > 0) {
    throw new Error(`[${label}] External requests detected: ${bucket.externalRequests.join(', ')}`);
  }
  if (bucket.failedRequests.length > 0) {
    throw new Error(`[${label}] Failed requests detected: ${bucket.failedRequests.join(', ')}`);
  }
}

async function openUtilityDrawer(cdp) {
  const opened = await cdp.eval(`(() => {
    const drawer = document.querySelector('[data-testid="utility-drawer"]');
    return Boolean(drawer && !drawer.hidden);
  })()`);
  if (!opened) {
    await cdp.clickSelector('[data-testid="utility-drawer-btn"]');
    await cdp.waitFor(
      '(() => { const d = document.querySelector(\'[data-testid="utility-drawer"]\'); return Boolean(d && !d.hidden); })()',
      5000
    );
    await waitFrames(cdp, 2);
  }
}

async function closeUtilityDrawer(cdp) {
  const opened = await cdp.eval(`(() => {
    const drawer = document.querySelector('[data-testid="utility-drawer"]');
    return Boolean(drawer && !drawer.hidden);
  })()`);
  if (opened) {
    await cdp.clickSelector('[data-testid="utility-drawer-btn"]');
    await cdp.waitFor(
      '(() => { const d = document.querySelector(\'[data-testid="utility-drawer"]\'); return Boolean(!d || d.hidden); })()',
      5000
    );
    await waitFrames(cdp, 2);
  }
}

async function captureAndVerify(cdp, filename) {
  const outPath = join(SCREENSHOT_DIR, filename);
  const sz = await cdp.screenshot(outPath);
  const buf = readFileSync(outPath);
  console.log(`Captured ${filename} (${sz} bytes) -> ${outPath}`);
  if (!pngBufferLooksNonBlank(buf)) {
    throw new Error(`${filename} appears blank (${sz} bytes)`);
  }
  return { filename, path: outPath, bytes: sz };
}

async function setupCdpPage(cdp, bucket, options = {}) {
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });
  attachListeners(cdp, bucket, PREVIEW_URL, options);
}

async function readInitInfo(cdp) {
  return cdp.eval(`(() => ({
    quality: window.__SCARPLINE_DEBUG__.getQuality(),
    cameraMode: window.__SCARPLINE_DEBUG__.getCameraMode(),
    loadedModels: window.__SCARPLINE_DEBUG__.getLoadedModelsCount(),
    texturedModels: window.__SCARPLINE_DEBUG__.getTexturedModelsCount(),
    loadedSoldiers: window.__SCARPLINE_DEBUG__.getLoadedSoldierModelsCount(),
    loadedBaseModels: window.__SCARPLINE_DEBUG__.getLoadedBaseModelsCount(),
    loadedProps: window.__SCARPLINE_DEBUG__.getLoadedPropModelsCount(),
    texturedProps: window.__SCARPLINE_DEBUG__.getTexturedPropModelsCount(),
    state: window.__SCARPLINE_DEBUG__.getState(),
    renderStats: window.__SCARPLINE_DEBUG__.getRenderStats(),
    globalStats: typeof window.__scarplineStats === 'function' ? window.__scarplineStats() : null,
  }))()`);
}

async function captureFullQaSuite(cdp, prefix, expectedBackendLabelRegex, screenshots) {
  // 1. Overview screenshot (Flag B + surrounding village/ridge + sky/haze + NATO HUD)
  await cdp.eval('window.__SCARPLINE_DEBUG__.focusFlag("B")');
  await cdp.mouseWheel(640, 360, 140, 3);
  await sleep(1000);
  await waitFrames(cdp, 4);
  screenshots.push(await captureAndVerify(cdp, `${prefix}_overview.png`));

  // 2. Tanks close-up screenshot (double-click player combat vehicle pill & zoom tight)
  const focusedVehicle = await cdp.eval(`(() => {
    const pills = Array.from(document.querySelectorAll('[data-roster-kind="VEHICLE"]'));
    const preferred =
      pills.find((p) => /LEOPARD/i.test(p.getAttribute('data-testid') || '')) ||
      pills.find((p) => /BRADLEY/i.test(p.getAttribute('data-testid') || '')) ||
      pills[0];
    if (!preferred) return null;
    preferred.click();
    preferred.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    return preferred.getAttribute('data-testid') || preferred.textContent?.trim() || 'vehicle';
  })()`);
  console.log(`[${prefix}] Tanks close-up focused on:`, focusedVehicle);
  await sleep(400);
  await cdp.mouseWheel(640, 360, -140, 18);
  await sleep(900);
  await waitFrames(cdp, 4);
  screenshots.push(await captureAndVerify(cdp, `${prefix}_tanks_closeup.png`));

  // 3. Village + FloorView (F) close-up
  await cdp.eval('window.__SCARPLINE_DEBUG__.focusFlag("B")');
  await cdp.mouseWheel(640, 360, 140, 8);
  await cdp.pressKey('f', 'KeyF', 70);
  await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().floorViewActive === true', 8000);
  await sleep(800);
  await waitFrames(cdp, 4);
  screenshots.push(await captureAndVerify(cdp, `${prefix}_village_floorview.png`));
  await cdp.pressKey('f', 'KeyF', 70);
  await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().floorViewActive === false', 8000);

  // 4. Combat VFX screenshot (2x speed, Artillery strike on Flag B, wait for shells to impact!)
  await cdp.clickSelector('[data-top="speed"][data-spd="2"]');
  await cdp.eval('window.__SCARPLINE_DEBUG__.focusFlag("B")');
  await cdp.mouseWheel(640, 360, 140, 4);
  await cdp.waitFor('document.querySelector(\'[data-testid="artillery-btn"]\')?.disabled === false', 15000);
  const timeBeforeArty = (await cdp.eval('window.__SCARPLINE_DEBUG__.getState()')).timeSec;
  await cdp.clickSelector('[data-testid="artillery-btn"]');
  await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeTool === "ARTILLERY"', 8000);
  await cdp.mouseClick(640, 360, 'left');
  await cdp.waitFor('window.__SCARPLINE_DEBUG__.getArtilleryStrikeCount() >= 1', 8000);
  const targetSimTime = timeBeforeArty + 3.25;
  try {
    await cdp.waitFor(`window.__SCARPLINE_DEBUG__.getState().timeSec >= ${targetSimTime.toFixed(2)}`, 100000, 500);
  } catch {
    console.log(`[${prefix}] Note: artillery sim time wait reached cap on SwiftShader; capturing current live VFX frame`);
  }
  await sleep(500);
  await waitFrames(cdp, 3);
  screenshots.push(await captureAndVerify(cdp, `${prefix}_combat_vfx.png`));

  // 5. Utility / Telemetry drawer open
  await openUtilityDrawer(cdp);
  await sleep(600);
  await waitFrames(cdp, 3);
  const telemetryInfo = await cdp.eval(`(() => {
    const panel = document.querySelector('[data-testid="telemetry-panel"]');
    const perf = document.querySelector('[data-testid="perf-readout"]');
    return {
      panelText: panel ? panel.textContent?.trim()?.replace(/\\s+/g, ' ') : null,
      perfText: perf ? perf.textContent?.trim()?.replace(/\\s+/g, ' ') : null,
      stats: typeof window.__scarplineStats === 'function' ? window.__scarplineStats() : null,
    };
  })()`);
  console.log(`[${prefix}] Telemetry drawer:`, JSON.stringify(telemetryInfo));
  if (!telemetryInfo.panelText || !expectedBackendLabelRegex.test(telemetryInfo.panelText)) {
    throw new Error(
      `[${prefix}] Telemetry panel label mismatch (expected ${expectedBackendLabelRegex}): ${JSON.stringify(telemetryInfo)}`
    );
  }
  screenshots.push(await captureAndVerify(cdp, `${prefix}_hud_drawer.png`));
  return { focusedVehicle, telemetryInfo };
}

// ============================================================================
// Pass A: Real WebGPU (--enable-unsafe-webgpu + SwiftShader)
// ============================================================================
async function runWebGpuAaaPass(targetUrl, port) {
  console.log(`\n=== Pass A: Real WebGPU AAA (${targetUrl}) ===`);
  const chrome = await launchChrome(port, 1280, 720, { enableWebGpu: true });
  const cdp = new CdpClient(chrome.wsUrl);
  const bucket = createErrorBucket();
  const screenshots = [];

  try {
    await setupCdpPage(cdp, bucket, { allowWebGpuFallbackNotice: false });
    await cdp.send('Page.navigate', { url: targetUrl });

    await cdp.waitFor('window.__SCARPLINE_DEBUG__ && document.getElementById("game-canvas")', 180000, 1000);
    await cdp.waitFor(
      'window.__SCARPLINE_DEBUG__.getLoadedModelsCount() >= 14 && window.__SCARPLINE_DEBUG__.getLoadedSoldierModelsCount() >= 2 && window.__SCARPLINE_DEBUG__.getLoadedBaseModelsCount() >= 6 && window.__SCARPLINE_DEBUG__.getLoadedPropModelsCount() >= 3',
      360000,
      1500
    );
    await sleep(2000);
    await waitFrames(cdp, 3);

    const initInfo = await readInitInfo(cdp);
    console.log('WebGPU AAA initial:', JSON.stringify(initInfo));
    console.log('WebGPU renderStats:', formatRenderStats(initInfo.renderStats));

    if (initInfo.quality !== 'AAA') {
      throw new Error(`[WebGPU-AAA] Expected quality === 'AAA', got ${initInfo.quality}`);
    }
    if (initInfo.cameraMode !== 'PERSPECTIVE') {
      throw new Error(`[WebGPU-AAA] Expected PERSPECTIVE cameraMode, got ${initInfo.cameraMode}`);
    }
    assertBackendAndStats('WebGPU-AAA', initInfo.renderStats, initInfo.globalStats, 'webgpu');

    await cdp.clickSelector('[data-testid="start-skirmish-btn"]');
    await cdp.waitFor(
      'window.__SCARPLINE_DEBUG__.getState().activeModal === "NONE" && window.__SCARPLINE_DEBUG__.getState().mode === "SKIRMISH"',
      60000,
      500
    );
    await sleep(800);
    await cdp.clickSelector('[data-testid="start-pause-banner"] button');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().paused === false', 10000, 200);
    await waitFrames(cdp, 3);

    screenshots.push(await captureAndVerify(cdp, 'e2e_webgpu_overview.png'));

    await openUtilityDrawer(cdp);
    await sleep(600);
    await waitFrames(cdp, 3);
    const telemetryInfo = await cdp.eval(`(() => {
      const panel = document.querySelector('[data-testid="telemetry-panel"]');
      const perf = document.querySelector('[data-testid="perf-readout"]');
      return {
        panelText: panel ? panel.textContent?.trim()?.replace(/\\s+/g, ' ') : null,
        perfText: perf ? perf.textContent?.trim()?.replace(/\\s+/g, ' ') : null,
      };
    })()`);
    console.log('[WebGPU-AAA] Telemetry drawer:', JSON.stringify(telemetryInfo));
    if (!telemetryInfo.panelText || !/\bWEBGPU\b/i.test(telemetryInfo.panelText)) {
      throw new Error(`[WebGPU-AAA] Expected WEBGPU in telemetry panel, got ${JSON.stringify(telemetryInfo)}`);
    }
    if (process.platform !== 'darwin' && /METAL/i.test(telemetryInfo.panelText)) {
      throw new Error(`[WebGPU-AAA] Non-macOS Linux UA must NOT display METAL label: ${telemetryInfo.panelText}`);
    }
    screenshots.push(await captureAndVerify(cdp, 'e2e_webgpu_hud_drawer.png'));

    const finalStats = await cdp.eval('window.__SCARPLINE_DEBUG__.getRenderStats()');
    const finalGlobalStats = await cdp.eval('window.__scarplineStats?.() || null');
    assertBackendAndStats('WebGPU-AAA-final', finalStats, finalGlobalStats, 'webgpu');

    const errorCounts = summarizeErrors(bucket);
    console.log('[WebGPU-AAA] Error counts:', JSON.stringify(errorCounts));
    assertZeroErrors('WebGPU-AAA', bucket);

    console.log(`PASS [Pass A WebGPU AAA]: ${formatRenderStats(finalStats)} | errors=${JSON.stringify(errorCounts)}`);
    return {
      quality: initInfo.quality,
      loadedModels: initInfo.loadedModels,
      loadedSoldiers: initInfo.loadedSoldiers,
      loadedProps: initInfo.loadedProps,
      renderStats: finalStats,
      telemetryText: telemetryInfo.panelText,
      screenshots,
      errorCounts,
    };
  } finally {
    const ec = summarizeErrors(bucket);
    if (ec.consoleErrors || ec.browserErrors || ec.shaderWarnings || ec.pageErrors || ec.httpErrors) {
      console.error('Pass A captured issues:', bucket);
    }
    cdp.close();
    chrome.cleanup();
    await sleep(800);
  }
}

// ============================================================================
// Pass B1: Automatic WebGL2 Fallback — Full KOMPAKT Gameplay + Visual QA Suite
// ============================================================================
async function runWebGl2Kompakt(targetUrl, port) {
  console.log(`\n=== Pass B1: WebGL2 Fallback KOMPAKT (full gameplay + visual QA suite) (${targetUrl}) ===`);
  const chrome = await launchChrome(port, 1280, 720, { enableWebGpu: false });
  const cdp = new CdpClient(chrome.wsUrl);
  const bucket = createErrorBucket();
  const screenshots = [];

  try {
    await setupCdpPage(cdp, bucket, { allowWebGpuFallbackNotice: true });
    await cdp.send('Page.navigate', { url: targetUrl });
    await cdp.waitFor('window.__SCARPLINE_DEBUG__ && document.getElementById("game-canvas")', 120000, 500);

    await cdp.waitFor(
      'window.__SCARPLINE_DEBUG__.getLoadedModelsCount() >= 14 && window.__SCARPLINE_DEBUG__.getLoadedSoldierModelsCount() >= 2 && window.__SCARPLINE_DEBUG__.getLoadedBaseModelsCount() >= 6 && window.__SCARPLINE_DEBUG__.getLoadedPropModelsCount() >= 3',
      240000,
      1000
    );
    // Allow HDRI + polyhaven textures + terrain DataArrayTextures + VFX atlases to finish decoding & uploading
    await sleep(2500);
    await waitFrames(cdp, 4);

    const initInfo = await readInitInfo(cdp);
    console.log('WebGL2 KOMPAKT initial:', JSON.stringify(initInfo));
    console.log('WebGL2 KOMPAKT renderStats:', formatRenderStats(initInfo.renderStats));

    if (initInfo.quality !== 'KOMPAKT') {
      throw new Error(`Expected auto-detected quality KOMPAKT on SwiftShader WebGL2, got ${initInfo.quality}`);
    }
    if (initInfo.cameraMode !== 'PERSPECTIVE') {
      throw new Error(`Expected cameraMode === 'PERSPECTIVE', got ${initInfo.cameraMode}`);
    }
    if (initInfo.loadedModels < 14) throw new Error(`Expected loadedModels >= 14, got ${initInfo.loadedModels}`);
    if (initInfo.loadedSoldiers < 2) throw new Error(`Expected loadedSoldiers >= 2, got ${initInfo.loadedSoldiers}`);
    if (initInfo.loadedBaseModels < 6) throw new Error(`Expected loadedBaseModels >= 6, got ${initInfo.loadedBaseModels}`);
    if (initInfo.loadedProps < 3) throw new Error(`Expected loadedProps >= 3, got ${initInfo.loadedProps}`);
    if (initInfo.state.cameraZoom < 1.3) throw new Error(`Expected cameraZoom >= 1.3, got ${initInfo.state.cameraZoom}`);
    assertBackendAndStats('WebGL2-KOMPAKT', initInfo.renderStats, initInfo.globalStats, 'webgl2');

    // 1. Main Menu check
    const menuCheck = await cdp.eval(`(() => {
      const state = window.__SCARPLINE_DEBUG__.getState();
      const bootBtn = document.querySelector('[data-testid="start-bootcamp-btn"]');
      const begBtn = document.querySelector('[data-testid="diff-btn-BEGINNER"]');
      const qAaa = document.querySelector('[data-testid="quality-btn-AAA"]');
      const qStd = document.querySelector('[data-testid="quality-btn-STANDARD"]');
      const qKom = document.querySelector('[data-testid="quality-btn-KOMPAKT"]');
      return {
        activeModal: state.activeModal,
        lang: state.lang,
        hasBootcampBtn: Boolean(bootBtn),
        beginnerActive: Boolean(begBtn && begBtn.classList.contains('active')),
        hasQualityButtons: Boolean(qAaa && qStd && qKom),
        kompaktActive: Boolean(qKom && qKom.classList.contains('active')),
      };
    })()`);
    console.log('Main Menu check:', JSON.stringify(menuCheck));
    if (menuCheck.activeModal !== 'MAIN_MENU') throw new Error(`Expected MAIN_MENU, got ${menuCheck.activeModal}`);
    if (!menuCheck.hasBootcampBtn) throw new Error('Missing start-bootcamp-btn');
    if (!menuCheck.beginnerActive) throw new Error('Expected BEGINNER active by default');
    if (!menuCheck.hasQualityButtons || !menuCheck.kompaktActive) {
      throw new Error(`Quality buttons missing or KOMPAKT not active: ${JSON.stringify(menuCheck)}`);
    }

    // 2. Start Beginner Skirmish -> Tactical Pins, 9-soldier strip clipping, HUD overlaps
    await cdp.clickSelector('[data-testid="start-skirmish-btn"]');
    await cdp.waitFor(
      'window.__SCARPLINE_DEBUG__.getState().activeModal === "NONE" && window.__SCARPLINE_DEBUG__.getState().mode === "SKIRMISH"',
      20000
    );
    await waitFrames(cdp, 6);
    await sleep(1000);

    const skirmishStart = await cdp.eval(`(() => ({
      state: window.__SCARPLINE_DEBUG__.getState(),
      pinCount: window.__SCARPLINE_DEBUG__.getTacticalPinCount(),
      audioLoaded: window.__SCARPLINE_DEBUG__.getAudioLoadedCount(),
      bannerVisible: Boolean(document.querySelector('[data-testid="start-pause-banner"]')),
      objectiveVisible: (() => {
        const el = document.querySelector('[data-testid="objective-banner"]');
        return Boolean(el && !el.hidden && el.textContent.trim().length > 5);
      })(),
    }))()`);
    console.log('Skirmish start:', JSON.stringify(skirmishStart));
    if (!skirmishStart.state.paused) throw new Error('Expected Beginner Skirmish to start auto-paused');
    if (!skirmishStart.bannerVisible) throw new Error('Expected Start-Pause banner visible');
    if (!skirmishStart.objectiveVisible) throw new Error('Expected Objective Banner visible');
    if (skirmishStart.state.cameraZoom < 1.3) throw new Error(`Expected cameraZoom >= 1.3, got ${skirmishStart.state.cameraZoom}`);
    if (skirmishStart.pinCount < 3) throw new Error(`Expected getTacticalPinCount() >= 3, got ${skirmishStart.pinCount}`);

    // Unpause
    const tickAtPause = skirmishStart.state.tick;
    await cdp.clickSelector('[data-testid="start-pause-banner"] button');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().paused === false', 8000);
    await sleep(900);
    await waitFrames(cdp, 5);
    const skirmishRunning = await cdp.eval('window.__SCARPLINE_DEBUG__.getState()');
    if (skirmishRunning.tick <= tickAtPause) {
      throw new Error(`Simulation did not advance after unpause (${tickAtPause} -> ${skirmishRunning.tick})`);
    }

    // Topbar non-clipping at 1280x720
    const topbarCheck = await cdp.eval(`(() => {
      const el = document.querySelector('[data-testid="hud-topbar"]');
      if (!el) return { missing: true };
      const kids = Array.from(el.querySelectorAll('button, .perf-readout, .resource-chip'));
      const maxRight = kids.reduce((m, k) => Math.max(m, k.getBoundingClientRect().right), 0);
      return { scrollW: el.scrollWidth, clientW: el.clientWidth, maxRight };
    })()`);
    if (topbarCheck.missing || topbarCheck.scrollW > topbarCheck.clientW + 2 || topbarCheck.maxRight > 1281) {
      throw new Error(`Topbar clipping at 1280x720: ${JSON.stringify(topbarCheck)}`);
    }

    // 9-soldier .soldier-strip vertical clipping check
    await cdp.eval('window.__SCARPLINE_DEBUG__.selectFirstSquad()');
    await sleep(300);
    await waitFrames(cdp, 4);
    const stripCheck = await cdp.eval(`(() => {
      const strip = document.querySelector('.soldier-strip');
      if (!strip) return { missing: true };
      const pills = Array.from(strip.querySelectorAll('.soldier-pill'));
      const sr = strip.getBoundingClientRect();
      const clippedPills = pills.filter((p) => p.getBoundingClientRect().bottom > sr.bottom + 2).length;
      return {
        pillCount: pills.length,
        scrollHeight: strip.scrollHeight,
        clientHeight: strip.clientHeight,
        clippedPills,
      };
    })()`);
    console.log('Soldier strip check:', JSON.stringify(stripCheck));
    if (stripCheck.missing) throw new Error('Missing .soldier-strip after selecting first squad');
    if (stripCheck.pillCount < 9) throw new Error(`Expected all 9 soldiers in RIFLE_SQUAD strip, got ${stripCheck.pillCount}`);
    if (stripCheck.scrollHeight > stripCheck.clientHeight + 2) {
      throw new Error(`Soldier strip vertical clipping: ${stripCheck.scrollHeight} > ${stripCheck.clientHeight}`);
    }
    if (stripCheck.clippedPills > 0) throw new Error(`Soldier pills clipped: ${stripCheck.clippedPills}`);

    // Portraits check
    const portraitsCheck = await cdp.eval(`(() => {
      const imgs = Array.from(document.querySelectorAll('img.pal-portrait, img.sel-portrait'));
      return {
        total: imgs.length,
        broken: imgs.filter((i) => !i.complete || i.naturalWidth === 0).length,
        hasSelPortrait: imgs.some((i) => i.classList.contains('sel-portrait') && i.naturalWidth > 0),
      };
    })()`);
    console.log('Portraits check:', JSON.stringify(portraitsCheck));
    if (portraitsCheck.total < 2 || portraitsCheck.broken > 0 || !portraitsCheck.hasSelPortrait) {
      throw new Error(`Portrait image load failure: ${JSON.stringify(portraitsCheck)}`);
    }

    // HUD overlaps
    await checkNoRectOverlap(cdp, '[data-testid="objective-banner"]', '[data-testid="hud-topbar"]');
    await checkNoRectOverlap(cdp, '[data-testid="objective-banner"]', '[data-testid="quick-roster-strip"]');
    await checkNoRectOverlap(cdp, '[data-testid="quick-roster-strip"]', '[data-testid="palette-card"]');
    await checkNoRectOverlap(cdp, '[data-testid="quick-roster-strip"]', '[data-testid="selection-card"]');
    await checkNoRectOverlap(cdp, '[data-testid="radio-feed"]', '[data-testid="quick-roster-strip"]');
    await checkNoRectOverlap(cdp, '[data-testid="radio-feed"]', '[data-testid="objective-banner"]');

    // Tactical pins survive focusing Flag B
    await cdp.eval('window.__SCARPLINE_DEBUG__.focusFlag("B")');
    await sleep(400);
    await waitFrames(cdp, 4);
    const pinCountAtB = await cdp.eval('window.__SCARPLINE_DEBUG__.getTacticalPinCount()');
    console.log(`Tactical pin count at Flag B: ${pinCountAtB}`);
    if (pinCountAtB < 3) throw new Error(`Expected getTacticalPinCount() >= 3 at Flag B, got ${pinCountAtB}`);

    screenshots.push(await captureAndVerify(cdp, 'e2e_webgl2_kompakt.png'));

    // CoverLens (V) toggle test
    await cdp.pressKey('v', 'KeyV', 86);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().coverLensActive === true', 8000);
    await cdp.pressKey('v', 'KeyV', 86);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().coverLensActive === false', 8000);

    // Full visual QA suite on real rendered WebGL2
    const suite = await captureFullQaSuite(cdp, 'e2e_webgl2', /\bWEBGL2\b/i, screenshots);

    // DE <-> EN, Save/Load, AAR modals (inside utility drawer, already open from suite!)
    const langBefore = (await cdp.eval('window.__SCARPLINE_DEBUG__.getState()')).lang;
    await cdp.clickSelector('[data-testid="lang-toggle-btn"]');
    await cdp.waitFor(`window.__SCARPLINE_DEBUG__.getState().lang !== ${JSON.stringify(langBefore)}`, 8000);
    await cdp.clickSelector('[data-testid="lang-toggle-btn"]');
    await cdp.waitFor(`window.__SCARPLINE_DEBUG__.getState().lang === ${JSON.stringify(langBefore)}`, 8000);

    await cdp.clickSelector('[data-testid="saveload-btn"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeModal === "SAVE_LOAD"', 8000);
    await cdp.pressKey('Escape', 'Escape', 27);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeModal === "NONE"', 8000);

    await openUtilityDrawer(cdp);
    await cdp.clickSelector('[data-testid="aar-btn"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeModal === "AAR"', 8000);
    await cdp.pressKey('Escape', 'Escape', 27);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeModal === "NONE"', 8000);
    await closeUtilityDrawer(cdp);

    const finalStats = await cdp.eval('window.__SCARPLINE_DEBUG__.getRenderStats()');
    const finalGlobalStats = await cdp.eval('window.__scarplineStats?.() || null');
    assertBackendAndStats('WebGL2-KOMPAKT-final', finalStats, finalGlobalStats, 'webgl2');

    const errorCounts = summarizeErrors(bucket);
    console.log('[WebGL2-KOMPAKT] Error counts:', JSON.stringify(errorCounts));
    assertZeroErrors('WebGL2-KOMPAKT', bucket);

    console.log(
      `PASS [Pass B1 WebGL2 KOMPAKT]: ${formatRenderStats(finalStats)} | models=${initInfo.loadedModels} (soldiers=${initInfo.loadedSoldiers}, props=${initInfo.loadedProps}), pins=${pinCountAtB}, strip=${stripCheck.pillCount}, audio=${skirmishStart.audioLoaded} | errors=${JSON.stringify(errorCounts)}`
    );
    return {
      quality: initInfo.quality,
      cameraMode: initInfo.cameraMode,
      cameraZoom: initInfo.state.cameraZoom,
      loadedModels: initInfo.loadedModels,
      loadedSoldiers: initInfo.loadedSoldiers,
      loadedProps: initInfo.loadedProps,
      pinCount: pinCountAtB,
      soldierStripPills: stripCheck.pillCount,
      audioLoaded: skirmishStart.audioLoaded,
      focusedVehicle: suite.focusedVehicle,
      telemetryText: suite.telemetryInfo.panelText,
      renderStats: finalStats,
      screenshots,
      errorCounts,
    };
  } finally {
    const ec = summarizeErrors(bucket);
    if (ec.consoleErrors || ec.browserErrors || ec.shaderWarnings || ec.pageErrors || ec.httpErrors) {
      console.error('Pass B1 captured issues:', bucket);
    }
    cdp.close();
    chrome.cleanup();
    await sleep(800);
  }
}

// ============================================================================
// Pass B2: Automatic WebGL2 Fallback — ?quality=aaa smoke check
// ============================================================================
async function runWebGl2AaaSmoke(targetUrl, port) {
  console.log(`\n=== Pass B2: WebGL2 Fallback ?quality=aaa smoke (${targetUrl}) ===`);
  const chrome = await launchChrome(port, 1280, 720, { enableWebGpu: false });
  const cdp = new CdpClient(chrome.wsUrl);
  const bucket = createErrorBucket();

  try {
    await setupCdpPage(cdp, bucket, { allowWebGpuFallbackNotice: true });
    await cdp.send('Page.navigate', { url: targetUrl });

    await cdp.waitFor('window.__SCARPLINE_DEBUG__ && document.getElementById("game-canvas")', 240000, 1500);
    await cdp.waitFor(
      'window.__SCARPLINE_DEBUG__.getLoadedModelsCount() >= 14 && window.__SCARPLINE_DEBUG__.getLoadedSoldierModelsCount() >= 2 && window.__SCARPLINE_DEBUG__.getLoadedBaseModelsCount() >= 6',
      360000,
      2000
    );
    await sleep(2000);
    await waitFrames(cdp, 2);

    const aaaInfo = await readInitInfo(cdp);
    console.log('WebGL2 AAA initial:', JSON.stringify(aaaInfo));
    console.log('WebGL2 AAA renderStats:', formatRenderStats(aaaInfo.renderStats));
    if (aaaInfo.quality !== 'AAA') throw new Error(`Expected quality === 'AAA', got ${aaaInfo.quality}`);
    if (aaaInfo.cameraMode !== 'PERSPECTIVE') throw new Error(`Expected PERSPECTIVE, got ${aaaInfo.cameraMode}`);
    assertBackendAndStats('WebGL2-AAA', aaaInfo.renderStats, aaaInfo.globalStats, 'webgl2');

    await cdp.clickSelector('[data-testid="start-skirmish-btn"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeModal === "NONE"', 120000, 1000);
    await cdp.eval('window.__SCARPLINE_DEBUG__.focusFlag("B")');
    await waitFrames(cdp, 3);

    const shot = await captureAndVerify(cdp, 'e2e_webgl2_aaa_smoke.png');
    const finalStats = await cdp.eval('window.__SCARPLINE_DEBUG__.getRenderStats()');
    const finalGlobalStats = await cdp.eval('window.__scarplineStats?.() || null');
    assertBackendAndStats('WebGL2-AAA-final', finalStats, finalGlobalStats, 'webgl2');

    const errorCounts = summarizeErrors(bucket);
    console.log('[WebGL2-AAA] Error counts:', JSON.stringify(errorCounts));
    assertZeroErrors('WebGL2-AAA', bucket);

    console.log(`PASS [Pass B2 WebGL2 AAA]: ${formatRenderStats(finalStats)} | errors=${JSON.stringify(errorCounts)}`);
    return {
      quality: aaaInfo.quality,
      loadedModels: aaaInfo.loadedModels,
      loadedSoldiers: aaaInfo.loadedSoldiers,
      loadedProps: aaaInfo.loadedProps,
      renderStats: finalStats,
      screenshot: shot,
      errorCounts,
    };
  } finally {
    const ec = summarizeErrors(bucket);
    if (ec.consoleErrors || ec.browserErrors || ec.shaderWarnings || ec.pageErrors || ec.httpErrors) {
      console.error('Pass B2 captured issues:', bucket);
    }
    cdp.close();
    chrome.cleanup();
    await sleep(800);
  }
}

// ============================================================================
// Pass C: Start-Scarpline.command Node server check
// ============================================================================
async function runLauncherServerCheck() {
  console.log('\n=== Pass C: Start-Scarpline.command Node server check ===');
  const distAssetsDir = join(PROJECT_DIR, 'dist', 'assets');
  const glbFile = readdirSync(distAssetsDir).find((f) => f.endsWith('.glb'));
  if (!glbFile) throw new Error(`No .glb file found in ${distAssetsDir}`);

  const shimDir = mkdtempSync(join(tmpdir(), 'scarpline-shim-'));
  writeFileSync(join(shimDir, 'open'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(shimDir, 'open'), 0o755);

  const proc = spawn('bash', [join(PROJECT_DIR, 'Start-Scarpline.command')], {
    cwd: PROJECT_DIR,
    env: { ...process.env, PATH: `${shimDir}:${process.env.PATH}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdoutBuf = '';
  let stderrBuf = '';
  proc.stdout.on('data', (d) => (stdoutBuf += String(d)));
  proc.stderr.on('data', (d) => (stderrBuf += String(d)));

  try {
    const start = Date.now();
    let match = null;
    while (Date.now() - start < 10000) {
      match = stdoutBuf.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) break;
      await sleep(100);
    }
    if (!match) {
      throw new Error(`Start-Scarpline.command did not print local URL. stdout=${stdoutBuf} stderr=${stderrBuf}`);
    }
    const port = Number(match[1]);
    const base = `http://127.0.0.1:${port}`;
    console.log(`Launcher server listening on ${base}`);

    const rRoot = await fetch(`${base}/`);
    if (rRoot.status !== 200 || !(rRoot.headers.get('content-type') || '').includes('text/html')) {
      throw new Error(`GET / failed: status=${rRoot.status} ct=${rRoot.headers.get('content-type')}`);
    }

    const rManifest = await fetch(`${base}/custom-assets/manifest.json`);
    if (rManifest.status !== 200) throw new Error(`GET /custom-assets/manifest.json failed: status=${rManifest.status}`);
    const manifestJson = await rManifest.json();
    const keys = Object.keys(manifestJson);
    if (!keys.includes('soldier_west') || !keys.includes('hq') || !keys.includes('leopard')) {
      throw new Error(`Unexpected manifest keys: ${keys.join(',')}`);
    }

    const rGlb = await fetch(`${base}/assets/${glbFile}`);
    const glbCt = rGlb.headers.get('content-type') || '';
    if (rGlb.status !== 200 || glbCt !== 'model/gltf-binary') {
      throw new Error(`GET /assets/${glbFile} failed: status=${rGlb.status} ct=${glbCt}`);
    }

    const rMissingCustom = await rawHttpGet(port, '/custom-assets/does_not_exist.glb');
    if (rMissingCustom.statusCode !== 404) {
      throw new Error(`Expected 404 for missing custom asset, got ${rMissingCustom.statusCode}`);
    }

    const rTraversal1 = await rawHttpGet(port, '/custom-assets/..%2Fpackage.json');
    if (rTraversal1.statusCode !== 403 && rTraversal1.statusCode !== 404) {
      throw new Error(`Path traversal check 1 failed: got ${rTraversal1.statusCode}`);
    }

    const rTraversal2 = await rawHttpGet(port, '/custom-assets/../../etc/passwd');
    if (rTraversal2.statusCode !== 403 && rTraversal2.statusCode !== 404) {
      throw new Error(`Path traversal check 2 failed: got ${rTraversal2.statusCode}`);
    }

    console.log(
      `PASS [Pass C launcher]: / (200 HTML), /custom-assets/manifest.json (200, ${keys.length} keys), /assets/${glbFile} (200 ${glbCt}), traversal blocked (${rTraversal1.statusCode}/${rTraversal2.statusCode}), missing custom 404`
    );
    return {
      glbFile,
      glbContentType: glbCt,
      manifestKeys: keys.length,
      traversalStatus: [rTraversal1.statusCode, rTraversal2.statusCode],
    };
  } finally {
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    await sleep(300);
    try {
      rmSync(shimDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

async function main() {
  if (!existsSync(CHROME_BIN)) throw new Error(`Chrome not found at ${CHROME_BIN}`);
  mkdirSync(SCREENSHOT_DIR, { recursive: true });

  const passFilter = (process.env.E2E_ONLY_PASS || process.env.E2E_MODE || 'all').toLowerCase();
  const runWebGpu = passFilter === 'all' || passFilter === 'webgpu';
  const runWebGl2 =
    passFilter === 'all' ||
    passFilter === 'webgl2' ||
    passFilter === 'kompakt' ||
    passFilter === 'aaa' ||
    passFilter === 'preview';
  const runLauncher = passFilter === 'all' || passFilter === 'launcher';

  let preview = null;
  let previewLog = '';
  let exitCode = 0;
  try {
    const results = {};
    if (runWebGpu || runWebGl2) {
      const viteBin = join(PROJECT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
      preview = spawn(
        process.execPath,
        [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'],
        { cwd: PROJECT_DIR, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      preview.stdout.on('data', (d) => (previewLog += String(d)));
      preview.stderr.on('data', (d) => (previewLog += String(d)));
      await waitForHttp(PREVIEW_URL, 15000);
    }

    if (runWebGl2) {
      if (passFilter !== 'aaa') {
        results.webgl2Kompakt = await runWebGl2Kompakt(PREVIEW_URL, 9223);
      }
      if (passFilter !== 'kompakt') {
        results.webgl2AaaSmoke = await runWebGl2AaaSmoke(`${PREVIEW_URL}/?quality=aaa`, 9224);
      }
    }
    if (runWebGpu) {
      results.webgpuAaa = await runWebGpuAaaPass(`${PREVIEW_URL}/?quality=aaa`, 9222);
    }
    if (runLauncher) {
      results.launcher = await runLauncherServerCheck();
    }

    console.log('\n=== E2E DUAL-BACKEND SUMMARY ===');
    console.log(JSON.stringify(results, null, 2));
  } catch (err) {
    console.error('E2E FAILED:', err);
    if (previewLog) console.error('Preview output:', previewLog);
    exitCode = 1;
  } finally {
    if (preview) {
      try {
        preview.kill('SIGKILL');
      } catch {
        // ignore
      }
      await sleep(150);
    }
  }
  process.exit(exitCode);
}

main();
