// All API and WebSocket traffic stays mocked; user recordings and history are never used.
/* eslint-disable @typescript-eslint/no-require-imports -- standalone browser regression check */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

async function main() {
  const root = process.env.STATIC_UI_ROOT || path.resolve(__dirname, '../out');
  const artifacts = path.resolve(__dirname, '../../build/diagnostics/progress');
  await fs.mkdir(artifacts, { recursive: true });
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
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
    await page.route('http://127.0.0.1:8000/**', async route => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' } });
        return;
      }
      const endpoint = new URL(route.request().url()).pathname;
      const data = { '/history': [], '/queue-state': { is_paused: false }, '/models': [],
        '/system/version': { version: '1.0.7' }, '/system/cuda': { has_cuda: true, has_diarization: true, is_frozen: true } }[endpoint];
      assert.notEqual(data, undefined, `Unexpected request: ${endpoint}`);
      await route.fulfill({ json: data, headers: { 'access-control-allow-origin': '*' } });
    });
    let socket;
    let connections = 0;
    let snapshot = { event: 'snapshot', file_id: 'stage-test', filename: 'Progress test.mp4', status: 'transcribing',
      message: 'Recognizing speech...', duration: 100, progress: 99, progress_stage: 'Transcribing audio',
      result: { text: 'Recognized speech.', segments: [{ start: 0, end: 99, text: 'Recognized speech.' }], language: 'en', duration: 100 } };
    await page.routeWebSocket('ws://127.0.0.1:8000/**', ws => { connections++; socket = ws; ws.send(JSON.stringify(snapshot)); });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByText('Progress test.mp4', { exact: true }).first().click();

    async function check(stage, percent) {
      await page.waitForFunction(({ stage, percent }) => {
        const bars = [...document.querySelectorAll('[role="progressbar"]')];
        return bars.length === 2 && bars.every(bar => bar.getAttribute('aria-label') === `${stage} progress`
          && bar.getAttribute('aria-valuenow') === (percent === null ? null : String(percent)));
      }, { stage, percent });
      assert.equal(await page.getByText(`Current stage · ${stage}`, { exact: true }).count(), 1);
    }
    function send(status, stage, progress, message = stage) {
      const event = { event: 'status', file_id: 'stage-test', status, progress_stage: stage, progress, message };
      snapshot = { ...snapshot, ...event, event: 'snapshot' };
      socket.send(JSON.stringify(event));
    }
    await check('Transcribing audio', 99);
    send('diarizing', 'Loading speaker model', null);
    await check('Loading speaker model', null);
    assert(!await page.locator('body').innerText().then(text => text.includes('99%')));
    send('diarizing', 'Analyzing speech', 24, 'Recognizing speakers · Analyzing speech · CPU');
    await check('Analyzing speech', 24);
    send('diarizing', 'Analyzing voices', 0);
    await check('Analyzing voices', 0);
    send('diarizing', 'Analyzing voices', 62, 'Recognizing speakers · Analyzing voices · CPU');
    await check('Analyzing voices', 62);
    await page.waitForFunction(() => [...document.querySelectorAll('[role="progressbar"]')].every(bar =>
      Math.abs(bar.firstElementChild.getBoundingClientRect().width / bar.getBoundingClientRect().width - .62) < .01));
    await page.screenshot({ path: path.join(artifacts, 'measured-speaker-progress.png') });
    await page.setViewportSize({ width: 500, height: 420 });
    await page.waitForFunction(() => document.querySelector('.transcript-main').getBoundingClientRect().x < 1);
    const stageCaption = page.getByText('Current stage · Analyzing voices', { exact: true });
    await stageCaption.waitFor({ state: 'visible' });
    const captionBox = await stageCaption.boundingBox();
    assert(captionBox && captionBox.x >= 0 && captionBox.x + captionBox.width <= 500);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal overflow');
    await page.screenshot({ path: path.join(artifacts, 'compact-progress.png') });
    await page.setViewportSize({ width: 1200, height: 800 });
    // Reconnect with a partial transcript near its end: stage percentage must win.
    socket.close({ code: 1012, reason: 'Test reconnect' });
    for (let retry = 0; connections < 2 && retry < 50; retry++) await page.waitForTimeout(100);
    assert.equal(connections, 2, 'WebSocket reconnected');
    await check('Analyzing voices', 62);
    send('diarizing', 'Grouping speakers', null);
    await check('Grouping speakers', null);
    await page.screenshot({ path: path.join(artifacts, 'unmeasured-speaker-stage.png') });
    send('reviewing', 'Checking uncertain sections', 50, 'Checking Track 1: comparison 2/2');
    await check('Checking uncertain sections', 50);
    send('transcribing', 'Reading audio track', null);
    await check('Reading audio track', null);
    send('transcribing', 'Transcribing tracks', 50);
    await check('Transcribing tracks', 50);
    socket.send(JSON.stringify({ ...snapshot, event: 'status', status: 'done', progress: null, progress_stage: null, message: 'Done' }));
    await page.waitForFunction(() => document.querySelectorAll('[role="progressbar"]').length === 0);
    assert.deepEqual(errors, []);
    console.log('PASS: queue and transcript agree; 99% clears, measured counters advance, reconnect restores stage, review and track transitions reset, Done hides bars.');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
