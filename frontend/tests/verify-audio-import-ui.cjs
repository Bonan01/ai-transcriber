// Desktop import UI with isolated API responses; never touches the user's history.
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

async function main() {
  const root = process.env.STATIC_UI_ROOT || path.resolve(__dirname, '../out');
  const artifacts = path.resolve(__dirname, '../../build/diagnostics/ui-audio-import');
  await fs.mkdir(artifacts, { recursive: true });
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    try { res.setHeader('Content-Type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream'); res.end(await fs.readFile(file)); }
    catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let ready = false, records = [], copies = true, restores = 0, cancelled = 0, uploads = 0;
    const tracks = [0, 1].map(index => ({ index, title: `Voice ${index + 1}`, codec: 'aac', channels: 2, start: index * 0.5, duration: 3 }));
    const prepared = { media_id: 'saved-audio', tracks, cache_id: 'a'.repeat(32), audio_size: 156824415, source_size: 17220744276, audio_path: 'E:\\AiTranscriber\\audio-only\\recording.m4a', managed: true };
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' };
    await page.addInitScript(() => {
      window.__nativeAudioDrop = true;
      window.pywebview = { api: {
        select_media_files: async () => [{ preparation_id: 'job-1', filename: 'Большая запись.mp4', size: 17220744276, state: 'waiting', progress: null }],
        open_audio_folder: async () => true,
      } };
    });
    await page.routeWebSocket('ws://127.0.0.1:8000/**', () => {});
    await page.route('http://127.0.0.1:8000/**', async route => {
      const request = route.request();
      const endpoint = new URL(request.url()).pathname;
      if (request.method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
      let data = {};
      if (endpoint === '/history') {
        if (request.method() === 'PUT') records = request.postDataJSON();
        data = request.method() === 'GET' ? records : { status: 'saved' };
      } else if (endpoint === '/models') data = [];
      else if (endpoint === '/queue-state') data = { is_paused: false };
      else if (endpoint === '/system/cuda') data = { has_cuda: true, has_diarization: false, is_frozen: true };
      else if (endpoint === '/system/version') data = { version: '1.2.0-beta.3' };
      else if (endpoint === '/media' || endpoint === '/upload') { uploads++; throw Error('Desktop imports must not upload video or auto-transcribe'); }
      else if (endpoint.endsWith('/cancel')) { cancelled++; data = { status: 'cancelled' }; }
      else if (endpoint.startsWith('/media/preparations/')) data = { preparation_id: endpoint.split('/').at(-1), filename: 'Большая запись.mp4', size: 17220744276, state: ready ? 'ready' : 'extracting', progress: ready ? 100 : 45, ...(ready ? prepared : {}) };
      else if (endpoint.endsWith('/restore')) { restores++; data = prepared; }
      else if (endpoint === '/media/copies') data = { folder: 'E:\\AiTranscriber\\audio-only', copies: copies ? [{ ...prepared, filename: 'Большая запись.mp4' }] : [] };
      else if (endpoint.startsWith('/media/copies/') && request.method() === 'DELETE') { copies = false; data = { status: 'deleted' }; }
      else if (endpoint.includes('/tracks/')) {
        const audio = Buffer.alloc(44 + 32000); audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8); audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22); audio.writeUInt32LE(16000, 24); audio.writeUInt32LE(32000, 28); audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(32000, 40);
        await route.fulfill({ body: audio, contentType: 'audio/wav', headers }); return;
      }
      await route.fulfill({ json: data, headers });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByText('Add files to queue', { exact: true }).click();
    await page.locator('.file-card').getByText('Extracting audio', { exact: false }).waitFor();
    assert(await page.getByRole('button', { name: 'Start All', exact: false }).isDisabled());
    assert.match(await page.locator('.file-card').innerText(), /45%/);
    await page.screenshot({ path: path.join(artifacts, 'extracting.png') });
    ready = true;
    await page.getByText('Audio: 156.8 MB', { exact: true }).waitFor();
    await page.getByText('Ready to transcribe', { exact: true }).waitFor();
    await page.waitForTimeout(700);
    assert.equal(records.length, 1); assert.equal(records[0].status, 'idle');
    await page.reload();
    await page.getByText('Audio: 156.8 MB', { exact: true }).waitFor();
    assert(restores > 0, 'saved audio must reconnect after restarting the UI');
    assert.equal(await page.locator('.file-card').count(), 1);
    await page.setViewportSize({ width: 900, height: 600 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= 900));
    await page.screenshot({ path: path.join(artifacts, 'ready-restored.png') });
    ready = false;
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('native-media-files', { detail: [{ preparation_id: 'job-2', filename: 'Отмена.mp4', size: 9000000000, state: 'extracting', progress: 45 }] })));
    await page.getByRole('button', { name: 'Cancel preparation', exact: true }).click();
    await page.waitForTimeout(700);
    assert.equal(cancelled, 1); assert.equal(await page.locator('.file-card').count(), 1);
    await page.getByRole('button', { name: 'Saved audio', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Saved audio', exact: true });
    await dialog.waitFor();
    assert(await dialog.evaluate(element => { const r = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(r.right - 25, r.top + 25)); }), 'the main pane must not cover the audio-copy dialog');
    await page.screenshot({ path: path.join(artifacts, 'saved-copies.png') });
    await page.getByRole('button', { name: 'Delete audio copy', exact: true }).click();
    assert(copies, 'first click must only ask for confirmation');
    await page.getByRole('button', { name: 'Delete copy', exact: true }).click();
    await page.getByText('No saved audio copies yet.', { exact: true }).waitFor();
    assert.equal(copies, false); assert.equal(uploads, 0); assert.deepEqual(errors, []);
    console.log('PASS: immediate queue, native no-upload import, real status display, restart/reuse, cancellation, separate cache deletion, 900px layout.');
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
