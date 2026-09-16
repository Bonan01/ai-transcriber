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
      else if (endpoint === '/media') data = { media_id: 'prepared-source', tracks: [{ index: 0, title: '', codec: 'aac', channels: 2, start: 0, duration: 5 }] };
      else if (endpoint === '/upload' && request.method() === 'POST') data = { file_id: 'retry-task' };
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
    assert.match(await page.getByRole('alert').filter({ hasText: 'Transcription notice' }).innerText(), /Transcription notice/);
    const editButton = page.getByRole('button', { name: 'Edit', exact: true });
    const editStart = await editButton.boundingBox();
    await editButton.click();
    await page.waitForFunction(startX => {
      const button = document.querySelector('[data-tip="Exit editing"]');
      return button && button.getBoundingClientRect().x > startX;
    }, editStart.x);
    const editMiddle = await page.getByRole('button', { name: 'Editing', exact: true }).boundingBox();
    await page.waitForTimeout(300);
    const editEnd = await page.getByRole('button', { name: 'Editing', exact: true }).boundingBox();
    assert(editStart && editMiddle && editEnd && editMiddle.x > editStart.x && editEnd.x >= editMiddle.x,
      `Edit button should slide right while Search and Export collapse: ${JSON.stringify({ editStart, editMiddle, editEnd })}`);
    assert.equal(await page.getByRole('button', { name: 'Export', exact: true }).count(), 0);
    await page.screenshot({ path: path.join(artifacts, 'edit-toolbar.png') });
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
    assert.equal(await page.getByText('start', { exact: true }).count(), 0);
    assert.equal(await page.getByRole('heading', { name: 'Appearance', exact: true }).count(), 0);
    const modelsSection = page.getByRole('button', { name: 'Models', exact: true });
    const systemSection = page.getByRole('button', { name: 'System', exact: true });
    for (const title of ['Transcription', 'Hardware', 'Voice Activity Detection', 'Speaker Recognition']) {
      assert.equal(await page.getByRole('heading', { name: title, exact: true }).count(), 1);
      assert.equal(await page.getByRole('button', { name: title, exact: true }).count(), 0);
    }
    assert.equal(await modelsSection.getAttribute('aria-expanded'), 'false');
    assert.equal(await systemSection.getAttribute('aria-expanded'), 'false');
    const modelsPosition = await modelsSection.boundingBox();
    const systemPosition = await systemSection.boundingBox();
    assert(modelsPosition && systemPosition && systemPosition.y > modelsPosition.y, 'System should be below Models');
    assert.equal(await page.getByText('Hardware Device', { exact: true }).isVisible(), true);
    await modelsSection.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(artifacts, 'settings-sections.png') });
    await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
    await page.getByRole('heading', { name: 'Appearance', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Appearance', exact: true }).count(), 0);
    assert.equal(await page.getByText('Model Size', { exact: true }).count(), 0);
    await page.getByRole('button', { name: 'rose accent', exact: true }).click();
    await page.screenshot({ path: path.join(artifacts, 'appearance-tab.png') });
    await page.getByRole('tab', { name: 'Transcription', exact: true }).click();
    await page.getByText('Model Size', { exact: true }).waitFor();
    const modelOptions = await page.locator('select').first().locator('option').evaluateAll(options => options.map(option => option.value));
    assert.deepEqual(modelOptions, ['small', 'medium', 'large-v2', 'large-v3']);
    await page.getByLabel('Processing mode', { exact: true }).selectOption('high');
    assert.equal(await page.getByText('Retries uncertain or repetitive fragments').count(), 0);
    await page.getByRole('button', { name: 'Information about Processing mode', exact: true }).click();
    await page.getByText('Retries uncertain or repetitive fragments').waitFor();
    assert.equal(await page.locator('input[type="range"]').first().isDisabled(), true);
    await page.screenshot({ path: path.join(artifacts, 'accuracy-mode.png') });
    await page.getByRole('button', { name: 'Information about VAD Filter', exact: true }).click();
    await page.getByText('Skips silence to improve speed').waitFor();
    await page.getByRole('button', { name: 'Information about VAD Filter', exact: true }).click();
    assert.equal(await page.getByText('Skips silence to improve speed').count(), 0);
    const password = page.locator('input[type="password"]');
    await page.getByRole('switch', { name: 'Recognize speakers', exact: true }).click();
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
    const retranscribeButton = page.getByRole('button', { name: 'Choose source file and transcribe again', exact: true });
    await retranscribeButton.waitFor();
    await page.locator('.file-card').hover();
    await page.screenshot({ path: path.join(artifacts, 'retranscribe-button.png') });
    const chooserPromise = page.waitForEvent('filechooser');
    await retranscribeButton.click();
    const chooser = await chooserPromise;
    await chooser.setFiles({
      name: 'Test recording.mp4',
      mimeType: 'video/mp4',
      buffer: Buffer.from('replacement-video'),
    });
    await page.getByText('Queued', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Transcribe again', exact: true }).count(), 0);
    await page.screenshot({ path: path.join(artifacts, 'retranscribe-action.png') });
    assert.deepEqual(errors, []);
    console.log('UI PASS: retranscription action, Models/System accordions, compact tabs/info, animated edit toolbar, tooltip edges, edit/save, visible errors, no runtime errors.');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
