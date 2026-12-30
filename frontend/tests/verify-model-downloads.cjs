// Run after a fresh frontend build. All API/SSE/WebSocket traffic is isolated;
// no model is downloaded and no user model files or history are touched.
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

async function main() {
  const root = path.resolve(process.env.STATIC_UI_ROOT || path.resolve(__dirname, '../out'));
  const artifacts = path.resolve(__dirname, '../../build/diagnostics/bughunt-20261229/ui-models');
  await fs.access(path.join(root, 'index.html'));
  await fs.mkdir(artifacts, { recursive: true });
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
  const server = http.createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
    if (!file.startsWith(root + path.sep)) { response.writeHead(403).end(); return; }
    try { response.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream'); response.end(await fs.readFile(file)); }
    catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' };
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [], unexpected = [];
    let downloads = 0;
    let unavailableModelReads = 0;
    let model = { id: 'small', name: 'Small', downloaded: false, size_mb: 150, download_status: 'downloading', download_progress: 31 };
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === origin) { await route.continue(); return; }
      if (url.origin !== 'http://127.0.0.1:8000') { unexpected.push(url.href); await route.abort(); return; }
      const endpoint = url.pathname, method = request.method();
      if (method === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
      let data;
      if (endpoint === '/history') data = method === 'GET' ? [] : { status: 'saved' };
      else if (endpoint === '/queue-state') data = { is_paused: false };
      else if (endpoint === '/system/version') data = { version: 'fixture' };
      else if (endpoint === '/system/cuda') data = { has_cuda: false, has_cublas_pip: false, has_diarization: false, is_frozen: true };
      else if (endpoint === '/models' && method === 'GET') {
        if (unavailableModelReads > 0) {
          unavailableModelReads--;
          await route.fulfill({ status: 503, headers, json: { detail: 'Fixture connection interrupted' } }); return;
        }
        data = [model];
      }
      else if (endpoint === '/models/small/download' && method === 'POST') {
        downloads++;
        unavailableModelReads = 1;
        model = { ...model, download_status: 'downloading', download_progress: 42 };
        data = { status: 'started' };
      } else if (endpoint === '/models/small/download-progress') { await route.abort('connectionfailed'); return; }
      else if (endpoint === '/models/small' && method === 'DELETE') {
        await route.fulfill({ status: 500, headers, json: { detail: 'Fixture files are still in use.' } }); return;
      } else { unexpected.push(`${method} ${endpoint}`); await route.abort(); return; }
      await route.fulfill({ headers, json: data });
    });
    await page.routeWebSocket('**/*', socket => {
      if (!socket.url().startsWith('ws://127.0.0.1:8000/ws/')) unexpected.push(socket.url());
    });
    async function openModels() {
      await page.locator('[data-tip="Settings (Ctrl+,)"]').click();
      await page.getByRole('button', { name: 'Models', exact: true }).click();
      await page.getByTestId('model-small').scrollIntoViewIfNeeded();
    }
    await page.goto(origin);
    await openModels();
    const row = page.getByTestId('model-small');
    await row.getByRole('progressbar', { name: 'Downloading small' }).waitFor();
    assert.equal(await row.getByRole('progressbar').getAttribute('aria-valuenow'), '31');
    assert(await row.getByRole('button', { name: 'Download small', exact: true }).isDisabled());
    await page.reload();
    await openModels();
    await row.getByRole('progressbar').waitFor();
    assert.equal(downloads, 0, 'reload only observes the existing download');
    model = { ...model, downloaded: true, download_status: 'done', download_progress: 100 };
    await row.getByRole('button', { name: 'Delete small', exact: true }).waitFor();
    await row.getByRole('progressbar').waitFor({ state: 'hidden' });
    await row.getByRole('button', { name: 'Delete small', exact: true }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await row.getByText('Fixture files are still in use.', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(artifacts, 'delete-error-visible.png') });
    await row.getByRole('button', { name: 'Re-download small', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Downloading small"]')?.getAttribute('aria-valuenow') === '42');
    assert(await row.getByRole('button', { name: 'Delete small', exact: true }).isDisabled());
    assert(await row.getByRole('button', { name: 'Re-download small', exact: true }).isDisabled());
    model = { ...model, download_status: 'done', download_progress: 100 };
    await row.getByRole('progressbar').waitFor({ state: 'hidden' });
    await row.getByText('Download connection was interrupted', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(downloads, 1, 'SSE recovery must not start another model download');
    await page.screenshot({ path: path.join(artifacts, 'download-recovered.png') });
    model = { ...model, downloaded: false, download_status: 'downloading', download_progress: 15 };
    await page.reload();
    await openModels();
    await row.getByRole('progressbar').waitFor();
    model = { ...model, download_status: 'error', download_progress: 0, download_error: 'Fixture disk is full.' };
    await row.getByText('Fixture disk is full.', { exact: true }).waitFor();
    await row.getByRole('progressbar').waitFor({ state: 'hidden' });
    assert(await row.getByRole('button', { name: 'Download small', exact: true }).isEnabled());
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log('PASS: active model download survives reload, completes by polling, recovers lost SSE and a failed refresh, blocks deletion while busy, displays delete failures and reports server download errors after reload.');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
