// Run after npm run build. All API/WebSocket traffic is mocked before navigation.
// This isolated browser never reads or changes the desktop app's real history.
/* eslint-disable @typescript-eslint/no-require-imports -- standalone Node test uses NODE_PATH for optional Playwright */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

async function main() {
  const root = process.env.STATIC_UI_ROOT || path.resolve(__dirname, '../out');
  const artifacts = path.resolve(__dirname, '../../build/diagnostics/ui');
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
    let records = [{ localId: 'ui-test', name: 'Test recording.mp4', resultText: 'Original speech.',
      segments: [{ start: 0, end: 5, text: 'Original speech.' }], warning: 'Model access is not approved.', duration: 5 }];
    await page.route('http://127.0.0.1:8000/**', async route => {
      const request = route.request();
      const endpoint = new URL(request.url()).pathname;
      if (request.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' } });
        return;
      }
      let data;
      if (endpoint === '/history') {
        if (request.method() === 'PUT') records = request.postDataJSON();
        data = request.method() === 'GET' ? records : { status: 'saved' };
      } else if (endpoint === '/queue-state') data = { is_paused: false };
      else if (endpoint === '/system/cuda') data = { has_cuda: true, has_cublas_pip: true, has_diarization: true, is_frozen: true };
      else if (endpoint === '/system/version') data = { version: 'test' };
      else if (endpoint === '/models') data = [];
      else if (endpoint === '/system/diarization/check') {
        await route.fulfill({ status: 400, json: { detail: 'The Hugging Face token is invalid or expired.' }, headers: { 'access-control-allow-origin': '*' } });
        return;
      } else throw new Error(`Unexpected test request: ${endpoint}`);
      await route.fulfill({ json: data, headers: { 'access-control-allow-origin': '*' } });
    });
    await page.routeWebSocket('ws://127.0.0.1:8000/**', () => {});
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByText('Original speech.', { exact: true }).waitFor();
    assert.equal(await page.locator('textarea').count(), 0, 'transcript is read-only by default');
    assert.match(await page.getByRole('alert').filter({ hasText: 'Transcript saved without speaker labels' }).innerText(), /Transcript saved without speaker labels/);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Cancel', exact: true }).count(), 0);
    await page.locator('textarea').fill('Changed speech.');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByText('Original speech.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.locator('textarea').fill('Changed speech.');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Changed speech.', { exact: true }).waitFor();

    for (const tip of ['Hide to tray', 'Settings (Ctrl+,)', 'Remove']) {
      const owner = page.locator(`[data-tip="${tip}"]`);
      if (tip === 'Remove') await page.locator('.file-card').hover();
      await owner.hover();
      const tooltip = page.getByRole('tooltip');
      await tooltip.waitFor({ state: 'visible' });
      assert.equal(await tooltip.innerText(), tip);
      const box = await tooltip.boundingBox();
      assert(box && box.x >= 8 && box.y >= 8 && box.x + box.width <= 1192 && box.y + box.height <= 792);
      assert.equal(await tooltip.evaluate(element => element.parentElement.tagName), 'BODY');
      await page.screenshot({ path: path.join(artifacts, `${tip === 'Remove' ? 'queue' : tip.startsWith('Settings') ? 'settings' : 'window'}-tooltip.png`) });
      await page.keyboard.press('Escape');
      await tooltip.waitFor({ state: 'hidden' });
    }
    await page.locator('[data-tip="Settings (Ctrl+,)"]').focus();
    await page.getByRole('tooltip').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('[data-tip="Settings (Ctrl+,)"]').click();
    await page.waitForTimeout(400); // wait for the settings slide-in transition
    assert.equal(await page.getByRole('heading', { name: 'Appearance', exact: true }).count(), 0);
    await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
    await page.getByRole('heading', { name: 'Appearance', exact: true }).waitFor();
    assert.equal(await page.getByText('Model Size', { exact: true }).count(), 0);
    await page.getByRole('button', { name: 'rose accent', exact: true }).click();
    await page.screenshot({ path: path.join(artifacts, 'appearance-tab.png') });
    await page.getByRole('tab', { name: 'Processing', exact: true }).click();
    await page.getByText('Model Size', { exact: true }).waitFor();
    await page.getByLabel('Processing mode').selectOption('high');
    await page.getByText('Retries uncertain or repetitive fragments').waitFor();
    assert.equal(await page.locator('input[type="range"]').first().isDisabled(), true);
    await page.screenshot({ path: path.join(artifacts, 'accuracy-mode.png') });
    const password = page.locator('input[type="password"]');
    await page.getByRole('switch').nth(1).click();
    await page.getByLabel('Number of speakers').selectOption('2');
    assert.equal(await page.getByLabel('Number of speakers').inputValue(), '2');
    await password.fill('fake-test-token');
    await page.getByRole('button', { name: 'Check model access', exact: true }).click();
    await page.getByText('The Hugging Face token is invalid or expired.').waitFor();
    await page.screenshot({ path: path.join(artifacts, 'access-error.png') });
    await password.fill('changed-test-token');
    assert.equal(await page.getByText('The Hugging Face token is invalid or expired.').count(), 0);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600); // history autosave debounce
    const savedSettings = await page.evaluate(() => JSON.parse(localStorage.getItem('ai_transcriber_settings')));
    assert.equal(savedSettings.accuracyMode, 'high');
    assert.equal(savedSettings.speakerCount, 2);
    assert.equal(savedSettings.accent, 'rose');
    assert.equal(records[0].resultText, 'Changed speech.');
    assert.equal(records[0].warning, 'Model access is not approved.');
    assert.deepEqual(errors, []);
    console.log('UI PASS: settings tabs/accent, tooltip edges/portal/keyboard, view/edit/cancel/save, visible access errors, warning persistence, no runtime errors.');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
