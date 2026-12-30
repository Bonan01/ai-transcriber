// Run only after a fresh npm run build. Every API and WebSocket is a fixture;
// this browser never connects to the user's backend or changes real history.
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const RECOVERY_KEY = 'ai_transcriber_history_recovery';
const DRAFT_KEY = 'ai_transcriber_draft:alpha';
const headers = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': '*',
  'access-control-allow-headers': '*',
};
const clone = value => JSON.parse(JSON.stringify(value));
const textOf = (records, id = 'alpha') => records.find(record => record.localId === id)?.resultText;

function silentWav() {
  const pcmBytes = 16000 * 2 * 2;
  const wav = Buffer.alloc(44 + pcmBytes);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(pcmBytes, 40);
  return wav;
}

function initialRecords() {
  return [
    { localId: 'alpha', backendId: 'task-alpha', name: 'Alpha recording.wav', status: 'done',
      resultText: 'Original alpha wording.', segments: [{ id: 'alpha-segment', start: 0, end: 2, text: 'Original alpha wording.' }], duration: 2 },
    { localId: 'beta', backendId: 'task-beta', name: 'Beta recording.wav', status: 'done',
      resultText: 'Original beta wording.', segments: [{ id: 'beta-segment', start: 0, end: 3, text: 'Original beta wording.' }], duration: 3 },
  ];
}

async function eventually(predicate, description) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail(`Timed out: ${description}`);
}

async function main() {
  const root = path.resolve(process.env.STATIC_UI_ROOT || path.resolve(__dirname, '../out'));
  const artifacts = path.resolve(__dirname, '../../build/diagnostics/polish-v1.1.0/ui');
  await fs.access(path.join(root, 'index.html'));
  await fs.mkdir(artifacts, { recursive: true });
  const contentTypes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
  const server = http.createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
    if (!file.startsWith(root + path.sep)) { response.writeHead(403).end(); return; }
    try {
      response.setHeader('Content-Type', contentTypes[path.extname(file)] || 'application/octet-stream');
      response.end(await fs.readFile(file));
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  const outcomes = [];

  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });

    async function scenario(name, options, exercise) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 920 } });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      if (options.storage) await page.addInitScript(entries => {
        for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
      }, options.storage);
      const fixture = {
        records: clone(options.records ?? initialRecords()), getFails: !!options.getFails,
        putFails: false, getCount: 0, saves: [], deletes: 0, forgotten: [],
        sockets: [], replay: options.replay, unexpected: [], errors: [],
        uploadFails: false, uploads: 0, preparationCancelled: false,
      };
      page.on('pageerror', error => fixture.errors.push(error.message));
      // The catch-all route is intentional: unknown API/external requests are
      // aborted instead of falling through to a running application on :8000.
      await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin === origin) { await route.continue(); return; }
        if (url.origin !== 'http://127.0.0.1:8000') {
          fixture.unexpected.push(`${request.method()} ${url.href}`);
          await route.abort('blockedbyclient'); return;
        }
        const endpoint = url.pathname, method = request.method();
        if (method === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
        let data;
        if (endpoint === '/history' && method === 'GET') {
          fixture.getCount++;
          if (fixture.getFails) {
            await route.fulfill({ status: 500, headers, json: { detail: 'Fixture: history read temporarily unavailable.' } }); return;
          }
          if (fixture.replay) await new Promise(resolve => setTimeout(resolve, 200));
          data = fixture.records;
        } else if (endpoint === '/history' && method === 'PUT') {
          const records = request.postDataJSON();
          fixture.saves.push(clone(records));
          if (fixture.putFails) {
            await route.fulfill({ status: 500, headers, json: { detail: 'Fixture: history disk write failed.' } }); return;
          }
          fixture.records = clone(records); data = { status: 'saved', count: records.length };
        } else if (endpoint === '/history' && method === 'DELETE') {
          fixture.deletes++; fixture.records = []; data = { status: 'cleared' };
        } else if (options.replacement && endpoint === '/media' && method === 'POST') {
          data = { preparation_id: 'replacement-job', filename: 'Replacement.wav', size: 16, state: 'waiting', progress: null };
        } else if (options.replacement && endpoint === '/media/preparations/replacement-job' && method === 'GET') {
          data = { preparation_id: 'replacement-job', filename: 'Replacement.wav', size: 16, state: 'waiting', progress: null };
        } else if (options.replacement && endpoint === '/media/preparations/replacement-job/cancel' && method === 'POST') {
          fixture.preparationCancelled = true; data = { status: 'cancelled' };
        } else if (options.rerun && endpoint === '/media/cache/fixture-alpha/restore' && method === 'POST') {
          data = { media_id: 'fixture-alpha-media', cache_id: 'fixture-alpha', audio_size: 64044, source_size: 64044,
            audio_path: 'fixture-only/alpha.wav', tracks: [{ index: 0, title: 'Fixture audio', codec: 'pcm_s16le', channels: 1, start: 0, duration: 2 }] };
        } else if (options.rerun && endpoint === '/media/fixture-alpha-media/tracks/0/audio' && method === 'GET') {
          await route.fulfill({ headers: { ...headers, 'content-type': 'audio/wav' }, body: silentWav() }); return;
        } else if (options.rerun && endpoint === '/upload' && method === 'POST') {
          fixture.uploads++;
          assert(request.postData().includes('fixture-alpha-media'), 'rerun uses the restored fixture audio');
          if (fixture.uploadFails) {
            await route.fulfill({ status: 503, headers, json: { detail: 'Fixture model unavailable.' } }); return;
          }
          data = { file_id: `fixture-rerun-${fixture.uploads}` };
        } else if (endpoint === '/queue-state' && method === 'GET') data = { is_paused: false };
        else if (endpoint === '/system/version' && method === 'GET') data = { version: 'polish-test' };
        else if (endpoint === '/system/cuda' && method === 'GET') data = { has_cuda: true, has_cublas_pip: true, has_diarization: false, is_frozen: true };
        else if (endpoint === '/models' && method === 'GET') data = [];
        else if (endpoint === '/library' && method === 'GET') data = { version: 1, terms: [], corrections: [] };
        else if (endpoint === '/media/copies' && method === 'GET') data = { folder: 'fixture-only', copies: [] };
        else if (/^\/tasks\/[^/]+$/.test(endpoint) && method === 'DELETE') {
          fixture.forgotten.push(decodeURIComponent(endpoint.split('/').at(-1))); data = { status: 'forgotten' };
        } else {
          fixture.unexpected.push(`${method} ${endpoint}`);
          await route.abort('blockedbyclient'); return;
        }
        await route.fulfill({ headers, json: data });
      });
      await page.routeWebSocket('**/*', socket => {
        const url = new URL(socket.url());
        if (url.origin !== 'ws://127.0.0.1:8000' || !url.pathname.startsWith('/ws/')) {
          fixture.unexpected.push(`WS ${url.href}`); socket.close({ code: 1008, reason: 'Unknown fixture endpoint' }); return;
        }
        fixture.sockets.push(socket);
        if (fixture.replay) socket.send(JSON.stringify(fixture.replay));
      });
      const screenshot = label => page.screenshot({ path: path.join(artifacts, `${label}.png`), animations: 'disabled' });
      const card = filename => page.locator('.file-card').filter({ hasText: filename });
      const settled = () => page.waitForFunction(key => localStorage.getItem(key) === null, RECOVERY_KEY);
      try {
        await page.goto(origin);
        await exercise({ page, fixture, card, screenshot, settled });
        assert.deepEqual(fixture.unexpected, [], 'all browser traffic must match isolated fixtures');
        assert.deepEqual(fixture.errors, [], 'no uncaught browser errors');
        outcomes.push(name);
        console.log(`PASS ${name}`);
      } catch (error) {
        await screenshot(`FAIL-${name}`).catch(() => {});
        console.error(`Fixture diagnostics (${name}):`, JSON.stringify({ unexpected: fixture.unexpected, errors: fixture.errors,
          getCount: fixture.getCount, putCount: fixture.saves.length, records: fixture.records }));
        throw error;
      } finally { await context.close(); }
    }

    await scenario('draft-switch-reload-save-cancel-conflict', {}, async ({ page, fixture, card, screenshot, settled }) => {
      await card('Alpha recording.wav').waitFor();
      await page.getByText('Original alpha wording.', { exact: true }).waitFor();
      await settled();
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      await page.locator('textarea').fill('Draft alpha survives switching.');
      assert.equal(textOf(fixture.records), 'Original alpha wording.', 'editing never changes the saved transcript');
      await card('Beta recording.wav').click();
      await page.getByText('Original beta wording.', { exact: true }).waitFor();
      await card('Alpha recording.wav').click();
      assert.equal(await page.locator('textarea').inputValue(), 'Draft alpha survives switching.');
      await screenshot('draft-after-switch');
      // Force the reconnect snapshot to arrive before the delayed history GET.
      fixture.replay = { event: 'snapshot', file_id: 'task-alpha', filename: 'Alpha recording.wav', status: 'done',
        result: { text: 'Original alpha wording.', segments: clone(fixture.records[0].segments), duration: 2, language: 'en' } };
      await page.reload();
      await page.locator('textarea').waitFor();
      assert.equal(await page.locator('textarea').inputValue(), 'Draft alpha survives switching.');
      await screenshot('draft-after-reload');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.getByText('Draft alpha survives switching.', { exact: true }).waitFor();
      await eventually(() => textOf(fixture.records) === 'Draft alpha survives switching.', 'saved draft reaches fixture disk');
      await settled();
      assert.equal(await page.evaluate(key => localStorage.getItem(key), DRAFT_KEY), null);
      assert.equal(textOf(fixture.records, 'beta'), 'Original beta wording.');
      await screenshot('draft-saved');

      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      await page.locator('textarea').fill('This edit must be discarded.');
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.getByText('Draft alpha survives switching.', { exact: true }).waitFor();
      assert.equal(await page.evaluate(key => localStorage.getItem(key), DRAFT_KEY), null);
      assert.equal(textOf(fixture.records), 'Draft alpha survives switching.');

      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      await page.locator('textarea').fill('An older unsaved draft.');
      await card('Beta recording.wav').click();
      const newer = fixture.records.find(record => record.localId === 'alpha');
      newer.resultText = 'A newer completed transcript.';
      newer.segments = [{ id: 'new-segment', start: 0, end: 2, text: newer.resultText }];
      newer.updatedAt = Date.now() + 1000;
      await page.reload();
      await page.getByRole('alert').filter({ hasText: 'The transcript changed since this draft was started.' }).waitFor();
      assert.equal(await page.locator('textarea').inputValue(), 'An older unsaved draft.');
      assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).isDisabled(), true);
      assert.equal(textOf(fixture.records), 'A newer completed transcript.');
      await screenshot('draft-conflict-blocks-save');
      await page.getByRole('button', { name: 'discard the old draft', exact: true }).click();
      await page.getByText('A newer completed transcript.', { exact: true }).waitFor();
      assert.equal(await page.evaluate(key => localStorage.getItem(key), DRAFT_KEY), null);
    });

    await scenario('history-get-failure-retry', { getFails: true }, async ({ page, fixture, card, screenshot }) => {
      await page.getByRole('alert').filter({ hasText: 'History could not be loaded.' }).waitFor();
      await page.waitForTimeout(800); // Longer than the writer debounce: no empty PUT may occur.
      assert.equal(fixture.saves.length, 0);
      assert.equal(fixture.records.length, 2);
      await screenshot('history-read-error-protects-disk');
      fixture.getFails = false;
      await page.getByRole('button', { name: 'Retry', exact: true }).click();
      await card('Alpha recording.wav').waitFor();
      await card('Beta recording.wav').waitFor();
      await page.getByText('Original alpha wording.', { exact: true }).waitFor();
      assert(fixture.saves.every(records => records.length === 2), 'retry cannot save an empty substitute');
      await screenshot('history-read-retry');
    });

    await scenario('history-put-failure-recovery-reload-retry', {}, async ({ page, fixture, screenshot, settled }) => {
      await page.getByText('Original alpha wording.', { exact: true }).waitFor();
      await settled();
      fixture.putFails = true;
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      await page.locator('textarea').fill('Latest wording survives a failed disk write.');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: 'History could not be saved.' }).waitFor();
      assert.equal(textOf(fixture.records), 'Original alpha wording.');
      const recovery = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), RECOVERY_KEY);
      assert.equal(textOf(recovery.records), 'Latest wording survives a failed disk write.');
      await screenshot('history-write-error-recovery-kept');
      await page.reload();
      await page.getByText('Latest wording survives a failed disk write.', { exact: true }).waitFor();
      await page.getByRole('alert').filter({ hasText: 'History could not be saved.' }).waitFor();
      await screenshot('history-recovery-after-reload');
      fixture.putFails = false;
      await page.getByRole('button', { name: 'Retry', exact: true }).click();
      await eventually(() => textOf(fixture.records) === 'Latest wording survives a failed disk write.', 'retry saves the recovered latest wording');
      await settled();
      await screenshot('history-write-retry-saved');
    });

    const savedAlpha = initialRecords()[0];
    const restoredDraft = 'Recovered draft after a failed history read.';
    await scenario('failed-history-retry-recovers-draft', { records: [savedAlpha], getFails: true,
      storage: { [DRAFT_KEY]: JSON.stringify({ version: 1, base: JSON.stringify([savedAlpha.resultText, savedAlpha.segments]),
        text: restoredDraft, segments: [{ ...savedAlpha.segments[0], text: restoredDraft }] }) },
      replay: { event: 'snapshot', file_id: 'task-alpha', filename: savedAlpha.name, status: 'done',
        result: { text: savedAlpha.resultText, segments: savedAlpha.segments, duration: 2, language: 'en' } },
    }, async ({ page, fixture, screenshot, settled }) => {
      await page.getByText(savedAlpha.resultText, { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Retry', exact: true }).waitFor();
      assert.equal(await page.locator('textarea').count(), 0);
      fixture.getFails = false;
      await page.getByRole('button', { name: 'Retry', exact: true }).click();
      await page.locator('textarea').waitFor();
      assert.equal(await page.locator('textarea').inputValue(), restoredDraft);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await settled();
      assert.equal(fixture.records.length, 1);
      assert.equal(fixture.records[0].resultText, restoredDraft);
      await screenshot('failed-history-retry-draft-saved');
    });

    await scenario('cancel-replacement-preparation-keeps-transcript', { records: [savedAlpha], replacement: true }, async ({ page, fixture, card, screenshot, settled }) => {
      await page.getByText(savedAlpha.resultText, { exact: true }).waitFor();
      const alpha = card(savedAlpha.name);
      await alpha.hover();
      const choosing = page.waitForEvent('filechooser');
      await alpha.getByRole('button', { name: 'Choose source file and transcribe again', exact: true }).click();
      await (await choosing).setFiles({ name: 'Replacement.wav', mimeType: 'audio/wav', buffer: silentWav() });
      await page.getByRole('button', { name: 'Cancel preparation', exact: true }).click();
      await alpha.waitFor();
      await page.getByText(savedAlpha.resultText, { exact: true }).waitFor();
      await eventually(() => fixture.preparationCancelled, 'preparation cancellation reaches the backend');
      await settled();
      assert.equal(fixture.records.length, 1);
      assert.equal(fixture.records[0].name, savedAlpha.name);
      assert.equal(fixture.records[0].resultText, savedAlpha.resultText);
      assert.equal(fixture.forgotten.length, 0);
      await screenshot('cancel-replacement-preserves-transcript');
    });

    const replay = { event: 'snapshot', file_id: 'recovered-task', filename: 'Recovered recording.wav', status: 'done',
      result: { text: 'Completed snapshot wording.', segments: [{ start: 0, end: 1, text: 'Completed snapshot wording.' }], duration: 1, language: 'en' } };
    await scenario('completed-snapshot-forget-reconnect', { records: [], replay }, async ({ page, fixture, card, screenshot }) => {
      await page.getByText('Completed snapshot wording.', { exact: true }).waitFor();
      await eventually(() => fixture.records.some(record => record.backendId === 'recovered-task'), 'completed snapshot is persisted');
      const recovered = card('Recovered recording.wav');
      await recovered.hover();
      await recovered.getByRole('button', { name: 'Remove file', exact: true }).click();
      await eventually(() => fixture.forgotten.includes('recovered-task'), 'remove sends the task forget API');
      fixture.sockets.at(-1).send(JSON.stringify(replay)); // An already-buffered stale snapshot.
      await page.waitForTimeout(800);
      assert.equal(await page.locator('.file-card').count(), 0);
      assert.equal(fixture.records.length, 0);
      await page.reload(); // The fixture deliberately replays the stale snapshot once more.
      await page.waitForTimeout(800);
      assert.equal(await page.locator('.file-card').count(), 0);
      await screenshot('forgotten-task-stays-removed-after-reconnect');
    });

    const rerunRecords = initialRecords();
    rerunRecords[0].cacheId = 'fixture-alpha';
    await scenario('failed-rerun-keeps-edits-reload-export', { records: rerunRecords, rerun: true }, async ({ page, fixture, card, screenshot, settled }) => {
      const wording = 'Manually corrected wording survives both failed reruns.';
      const alpha = card('Alpha recording.wav');
      await page.getByText('Original alpha wording.', { exact: true }).waitFor();
      await settled();
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      await page.locator('textarea').fill(wording);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await eventually(() => textOf(fixture.records) === wording, 'manual correction is persisted before rerun');
      await settled();
      const segments = clone(fixture.records.find(record => record.localId === 'alpha').segments);

      fixture.uploadFails = true;
      await alpha.hover();
      await alpha.getByRole('button', { name: 'Transcribe again', exact: true }).click();
      await page.getByText(/Retranscription failed\. Your previous transcript was kept\. Fixture model unavailable\./).waitFor();
      await page.getByText(wording, { exact: true }).waitFor();
      await eventually(() => textOf(fixture.records) === wording && fixture.records[0].status === 'done', 'failed upload restores the saved transcript');
      assert.deepEqual(fixture.records[0].segments, segments, 'failed upload keeps edited segments and timestamps');
      await screenshot('failed-rerun-upload-keeps-edits');

      fixture.uploadFails = false;
      await alpha.hover();
      await alpha.getByRole('button', { name: 'Transcribe again', exact: true }).click();
      await eventually(() => fixture.uploads === 2, 'second rerun reaches the fixture worker');
      await alpha.getByText('Queued', { exact: true }).waitFor();
      const failure = { event: 'status', file_id: 'fixture-rerun-2', status: 'error', message: 'Fixture GPU out of memory.' };
      fixture.sockets.at(-1).send(JSON.stringify(failure));
      await page.getByText(/Your previous transcript was kept\. Fixture GPU out of memory\./).waitFor();
      await page.getByText(wording, { exact: true }).waitFor();
      await eventually(() => fixture.forgotten.includes('fixture-rerun-2'), 'failed rerun task is forgotten');
      fixture.sockets.at(-1).send(JSON.stringify({ ...failure, event: 'snapshot', filename: 'Alpha recording.wav', result: { text: '', segments: [], language: 'en' } }));
      await page.waitForTimeout(800);
      assert.equal(await page.locator('.file-card').count(), 2, 'late failure snapshot cannot resurrect another card');
      await settled();
      assert.equal(textOf(fixture.records), wording);
      assert.deepEqual(fixture.records[0].segments, segments, 'worker failure keeps edited segments and timestamps');
      assert.equal(fixture.records[0].previousResult, undefined, 'backup is consumed after recovery');
      assert.equal(textOf(fixture.records, 'beta'), 'Original beta wording.');
      await screenshot('failed-rerun-worker-keeps-edits');

      await page.reload();
      await page.getByText(wording, { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      const downloadReady = page.waitForEvent('download');
      await page.getByRole('button', { name: /Plain text \.txt/ }).click();
      const download = await downloadReady;
      assert.equal(download.suggestedFilename(), 'Alpha recording.txt');
      assert.equal(await fs.readFile(await download.path(), 'utf8'), `[00:00:00] ${wording}`, 'export contains the preserved correction and timestamp');
      await screenshot('failed-rerun-reload-export-keeps-edits');
    });

    await fs.writeFile(path.join(artifacts, 'result.json'), JSON.stringify({ status: 'PASS', scenarios: outcomes,
      fixtureIsolation: 'All API and WebSocket requests intercepted before navigation; unknown requests aborted.' }, null, 2));
    console.log(`UI POLISH PASS: ${outcomes.length} isolated browser scenarios. Screenshots: ${artifacts}`);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
