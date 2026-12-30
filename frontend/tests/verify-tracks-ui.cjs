// Isolated browser test: all API/WebSocket calls are mocked; real app data is never accessed.
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

function wav() {
  const size = 16000 * 2 * 5;
  const data = Buffer.alloc(44 + size);
  data.write('RIFF', 0); data.writeUInt32LE(size + 36, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(16000, 24); data.writeUInt32LE(32000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(size, 40);
  return data;
}

async function main() {
  const root = process.env.STATIC_UI_ROOT || path.resolve(__dirname, '../out');
  const artifacts = path.resolve(__dirname, '../../build/diagnostics/ui-tracks');
  await fs.mkdir(artifacts, { recursive: true });
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    try {
      res.setHeader('Content-Type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream');
      res.end(await fs.readFile(file));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const tracks = ['Combined mix', 'Microphone', 'Discord'].map((title, index) => ({ index, title, codec: 'aac', channels: 2, start: 0, duration: 5 }));
    const selected = [{ index: 1, speaker: 'Alex' }, { index: 2, speaker: 'Sam' }];
    const nativeSelected = [{ index: 0, speaker: 'Alex' }, { index: 1, speaker: 'Sam' }];
    const nativeTracks = tracks.slice(1).map((track, index) => ({ ...track, index }));
    let records = [], socket, uploads = 0, preparations = 0, replay = null;
    const forgotten = [];
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' };
    await page.routeWebSocket('ws://127.0.0.1:8000/**', ws => {
      socket = ws;
      if (replay) ws.send(JSON.stringify(replay));
    });
    await page.route('http://127.0.0.1:8000/**', async route => {
      const request = route.request();
      const endpoint = new URL(request.url()).pathname;
      if (request.method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
      let data;
      if (endpoint === '/history') {
        if (request.method() === 'GET' && replay) await new Promise(resolve => setTimeout(resolve, 200));
        if (request.method() === 'PUT') records = request.postDataJSON();
        if (request.method() === 'DELETE') records = [];
        data = request.method() === 'GET' ? records : { status: 'saved' };
      } else if (endpoint === '/queue-state') data = { is_paused: false };
      else if (endpoint === '/system/cuda') data = { has_cuda: true, has_cublas_pip: true, has_diarization: false, is_frozen: true };
      else if (endpoint === '/system/version') data = { version: 'test' };
      else if (endpoint === '/models') data = [];
      else if (endpoint === '/media' && request.method() === 'POST') {
        preparations += 1;
        const single = request.postDataBuffer().includes(Buffer.from('single.mkv'));
        data = { media_id: `media-${preparations}`, tracks: single ? tracks.slice(0, 1) : tracks };
      } else if (/^\/media\/[^/]+\/tracks\/\d+\/audio$/.test(endpoint)) {
        await route.fulfill({ body: wav(), contentType: 'audio/wav', headers }); return;
      } else if (endpoint.startsWith('/media/') && request.method() === 'DELETE') data = { status: 'removed' };
      else if (endpoint === '/upload') {
        uploads += 1;
        const body = request.postData();
        assert.match(body, /name="media_id"/);
        assert.doesNotMatch(body, /name="file"/);
        assert.match(body, /name="tracks_to_speakers"\r\n\r\ntrue/);
        assert.match(body, /name="review_enabled"\r\n\r\ntrue/);
        const single = body.includes('media-2');
        const native = body.includes('native-media');
        if (!single) assert(body.includes(JSON.stringify(native ? nativeSelected : selected)), body);
        const file_id = `task-${uploads}`;
        // Deliver progress before the upload response to exercise the upload/WS race.
        socket.send(JSON.stringify({ file_id, event: 'status', status: 'transcribing', message: 'Track 2 · Alex (1/2)', progress: 0 }));
        const segments = single ? [{ start: 0, end: 1, text: 'Single track.' }] : [
          { start: 0.25, end: 2, text: 'Hello from Alex.', speaker: 'Alex', track: native ? 0 : 1 },
          { start: 1.5, end: 3, text: 'Sam interrupts.', speaker: 'Sam', track: native ? 1 : 2 },
        ];
        socket.send(JSON.stringify({ file_id, event: 'status', status: 'done', message: 'Transcription complete.', result: {
          text: segments.map(segment => segment.text).join('\n'), segments, duration: 5, language: 'en',
          audio_tracks: single ? tracks.slice(0, 1) : native ? nativeTracks : tracks,
          track_speakers: single ? [] : native ? nativeSelected : selected,
          warning: single ? 'Only one audio track found. Transcribed normally without assigning speakers by track.' : undefined,
        } }));
        data = { file_id };
      } else if (/^\/tasks\/task-\d+$/.test(endpoint) && request.method() === 'DELETE') {
        const id = endpoint.split('/').at(-1);
        assert(Number(id.slice(5)) <= uploads, 'only fixture-created tasks can be forgotten');
        forgotten.push(id);
        data = { status: 'forgotten' };
      } else throw new Error(`Unexpected API request ${request.method()} ${endpoint}`);
      await route.fulfill({ json: data, headers });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByText('vtest', { exact: true }).waitFor();
    await page.locator('input[type=file][multiple]').setInputFiles({ name: 'OBS meeting.mkv', mimeType: 'video/x-matroska', buffer: Buffer.from('test-container') });
    await page.getByText('3 audio tracks', { exact: false }).waitFor();
    await page.locator('[data-tip="Settings (Ctrl+,)"]').click();
    const mode = page.getByRole('switch', { name: 'Speakers from audio tracks', exact: true });
    assert.equal(await mode.getAttribute('aria-checked'), 'false');
    await mode.click();
    assert.equal(await page.getByRole('switch', { name: 'Recognize speakers', exact: true }).isDisabled(), true);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Start All', exact: false }).click();
    assert.equal(uploads, 0, 'ambiguous track selection must not start recognition');
    await page.getByRole('checkbox', { name: 'Use Track 2', exact: true }).check();
    await page.getByRole('checkbox', { name: 'Use Track 3', exact: true }).check();
    await page.getByRole('textbox', { name: 'Speaker for Track 2', exact: true }).fill('Alex');
    await page.getByRole('textbox', { name: 'Speaker for Track 3', exact: true }).fill('Sam');
    assert.equal(await page.getByRole('checkbox', { name: 'Use Track 1', exact: true }).isChecked(), false);
    await page.getByRole('button', { name: 'Preview Track 2', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('audio[controls]')?.readyState >= 1);
    await page.screenshot({ path: path.join(artifacts, 'track-selection.png') });
    await page.setViewportSize({ width: 900, height: 600 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= 900));
    await page.screenshot({ path: path.join(artifacts, 'track-selection-small-window.png') });
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.getByRole('button', { name: 'Preview Track 2', exact: true }).click();
    await page.getByRole('button', { name: 'Start All', exact: false }).click();
    await page.getByText('Hello from Alex.', { exact: true }).waitFor();
    await page.getByText('Done', { exact: true }).waitFor();
    assert.equal(uploads, 1);
    assert.equal(preparations, 1, 'starting transcription must reuse the prepared upload');
    assert.equal(await page.locator('.file-card').count(), 1, 'early progress must not duplicate queue cards');
    const seekButtons = page.locator('button[title="Click to play from here"]');
    await seekButtons.nth(0).click();
    await page.waitForFunction(() => document.querySelector('select[aria-label="Playback audio track"]')?.value === '1');
    await seekButtons.nth(1).click();
    await page.waitForFunction(() => document.querySelector('select[aria-label="Playback audio track"]')?.value === '2');
    await page.waitForFunction(() => { const audio = document.querySelector('audio:not([controls])'); return audio?.readyState >= 1 && audio.currentTime >= 1.5; });
    await page.screenshot({ path: path.join(artifacts, 'merged-dialogue.png') });
    for (const [label, extension] of [['Plain text', 'txt'], ['Subtitles SRT', 'srt'], ['Web VTT', 'vtt'], ['JSON data', 'json']]) {
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      await page.screenshot({ path: path.join(artifacts, 'export-menu.png') });
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button').filter({ hasText: label }).last().click({ timeout: 5000 }),
      ]);
      const content = await fs.readFile(await download.path(), 'utf8');
      assert(content.includes('Alex') && content.includes('Sam'));
      if (extension === 'json') assert.equal(JSON.parse(content).segments[1].track, 2);
      if (extension === 'txt') {
        assert(content.includes('[00:00:00] [Alex] Hello from Alex.'));
        assert(content.includes('[00:00:01] [Sam] Sam interrupts.'));
      }
      if (extension === 'srt') assert(content.includes('00:00:01,500'));
      if (extension === 'vtt') assert(content.startsWith('WEBVTT'));
    }
    await page.waitForTimeout(650);
    assert.equal(records[0].trackSpeakers[0].speaker, 'Alex');
    assert.equal(records[0].segments[1].track, 2);
    assert.equal(records[0].mediaId, undefined, 'session source IDs must not be persisted');
    replay = { file_id: 'task-1', event: 'snapshot', status: 'done', filename: 'OBS meeting.mkv',
      result: { text: 'Unedited worker result', segments: [{ start: 0.25, end: 2, text: 'Unedited worker result', speaker: 'Alex', track: 1 }],
        language: 'en', duration: 5, audio_tracks: tracks, track_speakers: selected } };
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.locator('textarea').first().fill('Edited Alex transcript.');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForTimeout(650);
    assert.equal(records[0].segments[0].text, 'Edited Alex transcript.');
    await page.reload();
    await page.getByText('Edited Alex transcript.', { exact: true }).waitFor();
    assert.equal(await page.getByText('Unedited worker result', { exact: true }).count(), 0);
    replay = null;
    assert.equal(await page.getByRole('button', { name: 'Choose source file and transcribe again', exact: true }).count(), 1);
    await page.locator('input[type=file][multiple]').setInputFiles({ name: 'single.mkv', mimeType: 'video/x-matroska', buffer: Buffer.from('single-container') });
    await page.locator('.file-card').filter({ hasText: 'single.mkv' }).click();
    await page.getByText('1 audio track', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Start All', exact: false }).click();
    await page.getByText('Single track.', { exact: true }).waitFor();
    await page.getByRole('alert').filter({ hasText: 'Only one audio track found' }).waitFor();
    await page.screenshot({ path: path.join(artifacts, 'single-track-fallback.png') });

    // A large dropped File must be rejected before any bytes reach the server.
    const uploadsBeforeNative = preparations;
    await page.evaluate(() => {
      const file = new File(['small test payload'], 'large-drop.mkv');
      Object.defineProperty(file, 'size', { value: 16478986296 });
      const event = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } });
      document.querySelector('.drop-ring').dispatchEvent(event);
    });
    await page.locator('.file-card').getByText('For files larger than 500 MB', { exact: false }).waitFor();
    assert.equal(preparations, uploadsBeforeNative, 'large browser files must not be sent');
    await page.locator('.file-card').filter({ hasText: 'large-drop.mkv' }).getByRole('button', { name: 'Remove file', exact: true }).click();

    const installNativePicker = async () => page.evaluate(tracks => {
      window.pywebview = { api: { select_media_files: async () => [{
        filename: 'large-native.mkv', size: 16478986296, media_id: 'native-media', tracks,
      }] } };
    }, nativeTracks);
    await installNativePicker();
    await page.getByText('Add files to queue', { exact: true }).click();
    await page.getByText('2 audio tracks', { exact: false }).waitFor();
    await page.locator('.file-card').filter({ hasText: 'large-native.mkv' }).getByText('16.48 GB', { exact: true }).waitFor();
    assert.equal(preparations, uploadsBeforeNative, 'native files must not be uploaded');
    for (const [number, speaker] of [[1, 'Alex'], [2, 'Sam']]) {
      await page.getByRole('checkbox', { name: `Use Track ${number}`, exact: true }).check();
      await page.getByRole('textbox', { name: `Speaker for Track ${number}`, exact: true }).fill(speaker);
    }
    await page.screenshot({ path: path.join(artifacts, 'large-native-file.png') });
    await page.getByRole('button', { name: 'Start All', exact: false }).click();
    await page.getByText('Hello from Alex.', { exact: true }).waitFor();
    assert.equal(uploads, 3);
    assert.equal(preparations, uploadsBeforeNative);
    await page.waitForTimeout(650);
    await page.reload();
    await installNativePicker();
    const nativeCard = page.locator('.file-card').filter({ hasText: 'large-native.mkv' });
    await nativeCard.getByRole('button', { name: 'Choose source file and transcribe again', exact: true }).click();
    await nativeCard.getByText('16.48 GB', { exact: true }).waitFor();
    await page.locator('summary').filter({ hasText: '2 audio tracks' }).click();
    await page.getByRole('button', { name: 'Preview Track 2', exact: true }).waitFor();
    for (const [number, speaker] of [[1, 'Alex'], [2, 'Sam']]) {
      await page.getByRole('checkbox', { name: `Use Track ${number}`, exact: true }).check();
      await page.getByRole('textbox', { name: `Speaker for Track ${number}`, exact: true }).fill(speaker);
    }
    await nativeCard.getByRole('button', { name: 'Transcribe again', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.queue-active')?.textContent.includes('Done'));
    assert.equal(uploads, 4);
    assert(forgotten.includes('task-3'), 'retranscription forgets the previous worker task');
    assert.equal(preparations, uploadsBeforeNative, 'native history replacement must also avoid uploading');
    assert.deepEqual(errors, []);
    console.log('TRACK UI PASS: selection, preview, early progress, merged dialogue, exports, history, single-track fallback, large native files and history replacement, browser size guard.');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
