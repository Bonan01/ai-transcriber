// Run against a production build. All app traffic and native APIs are isolated.
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

async function main() {
  const root = path.resolve(__dirname, '../out');
  const artifacts = path.resolve(__dirname, '../../build/diagnostics/window-layout-20260915');
  await fs.mkdir(artifacts, { recursive: true });
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    try { res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream'); res.end(await fs.readFile(file)); }
    catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const segments = Array.from({ length: 600 }, (_, i) => ({
      start: i * 6, end: i * 6 + 5, speaker: i % 2 ? 'Sasha' : 'Bohdan',
      text: `Segment ${i + 1}. This is a conversation with enough text to wrap across several lines in a narrow window.`,
    }));
    let records = [{ localId: 'layout-test', name: 'An hour-long conversation with two speakers.mp4',
      resultText: segments.map(s => s.text).join('\n'), segments, duration: 3600 }];
    await page.route('http://127.0.0.1:8000/**', async route => {
      const request = route.request();
      const endpoint = new URL(request.url()).pathname;
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' };
      if (request.method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
      let data;
      if (endpoint === '/history') {
        if (request.method() === 'PUT') records = request.postDataJSON();
        data = request.method() === 'GET' ? records : { status: 'saved' };
      } else if (endpoint === '/queue-state') data = { is_paused: false };
      else if (endpoint === '/system/cuda') data = { has_cuda: true, has_cublas_pip: true, has_diarization: true, is_frozen: true };
      else if (endpoint === '/system/version') data = { version: '1.0.6' };
      else if (endpoint === '/models') data = [];
      else throw new Error(`Unexpected request: ${endpoint}`);
      await route.fulfill({ json: data, headers });
    });
    await page.routeWebSocket('ws://127.0.0.1:8000/**', () => {});
    await page.addInitScript(() => {
      window.testMaximized = false;
      window.pywebview = { api: {
        get_window_state: async () => ({ maximized: window.testMaximized, native_frame: true }),
        toggle_maximize_window: async () => {
          window.testMaximized = !window.testMaximized;
          window.dispatchEvent(new Event('resize'));
          return window.testMaximized;
        },
      } };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByText(segments[0].text, { exact: true }).waitFor();
    assert.equal(await page.locator('.transcript-segment').count(), 600);

    for (const width of [1200, 960, 821, 820, 700, 500, 474]) {
      await page.setViewportSize({ width, height: 700 });
      await page.waitForTimeout(250);
      const geometry = await page.evaluate(() => {
        const box = element => { const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height }; };
        return {
          scrollWidth: document.documentElement.scrollWidth,
          title: box(document.querySelector('.app-titlebar')),
          transcript: box(document.querySelector('.transcript-main')),
          toolbar: box(document.querySelector('.transcript-toolbar')),
          content: box(document.querySelector('.transcript-content')),
        };
      });
      assert(geometry.scrollWidth <= width, `page overflow at ${width}: ${JSON.stringify(geometry)}`);
      assert(geometry.content.height > 150, `transcript space at ${width}`);
      for (const selector of ['[aria-label="Minimize window"]', '[aria-label="Maximize window"]', '[aria-label="Hide to tray"]', '.transcript-toolbar button:visible']) {
        for (const button of await page.locator(selector).all()) {
          if (await button.evaluate(el => el.closest('[aria-hidden="true"]') !== null)) continue;
          const b = await button.boundingBox();
          assert(b && b.x >= 0 && b.x + b.width <= width + 1, `button outside ${width}: ${selector}, ${JSON.stringify(b)}`);
        }
      }
      if (width <= 820) {
        const toggle = page.getByRole('button', { name: 'Toggle queue' });
        await toggle.click();
        await page.locator('.file-card').waitFor({ state: 'visible' });
        await page.locator('.file-card').click();
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
        await page.waitForTimeout(200);
        assert.equal(await page.locator('.file-card').isVisible(), false);
      } else assert.equal(await page.getByRole('button', { name: 'Toggle queue' }).isVisible(), false);
      if ([1200, 700, 474].includes(width)) await page.screenshot({ path: path.join(artifacts, `layout-${width}.png`) });
    }

    await page.getByRole('button', { name: 'Maximize window' }).click();
    await page.getByRole('button', { name: 'Restore window' }).waitFor();
    await page.getByRole('button', { name: 'Restore window' }).click();
    await page.getByRole('button', { name: 'Maximize window' }).waitFor();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.locator('textarea').first().fill('A correction in the narrow window.');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.locator('[data-tip="Settings (Ctrl+,)"]').click();
    await page.waitForTimeout(350);
    const settingsBox = await page.locator('aside').filter({ has: page.getByRole('tablist', { name: 'Settings categories' }) }).boundingBox();
    assert(settingsBox.x >= 0 && settingsBox.x + settingsBox.width <= 475);
    await page.screenshot({ path: path.join(artifacts, 'settings-narrow.png') });
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 500, height: 420 });
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByText('Plain text', { exact: false }).waitFor();
    await page.screenshot({ path: path.join(artifacts, 'minimum-window.png') });
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.locator('.transcript-segment').last().scrollIntoViewIfNeeded();
    await page.getByText(segments[599].text, { exact: true }).waitFor({ state: 'visible' });
    const visibleSegment = () => page.locator('.transcript-content').evaluate(container => {
      const top = container.getBoundingClientRect().top;
      return [...container.querySelectorAll('.transcript-segment')].findIndex(el => el.getBoundingClientRect().bottom > top);
    });
    const readingBefore = await visibleSegment();
    await page.setViewportSize({ width: 700, height: 700 });
    await page.waitForTimeout(300);
    const readingAfter = await visibleSegment();
    assert(Math.abs(readingBefore - readingAfter) <= 1, `retain reading position while resizing: ${readingBefore} -> ${readingAfter}`);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await page.locator('.queue-panel').evaluate(el => getComputedStyle(el).transitionDuration), '0s');
    assert.deepEqual(errors, []);
    console.log('LAYOUT PASS: 600 segments, 474–1200px widths, minimum height, queue drawer, window-state icons, editing, settings, export, scroll anchoring, reduced motion.');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
