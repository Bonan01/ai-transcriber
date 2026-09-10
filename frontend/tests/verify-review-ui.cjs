// Isolated API fixtures: never access or change the user's running app/history.
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

async function main() {
  const root = process.env.STATIC_UI_ROOT || path.resolve(__dirname, '../out');
  const artifacts = path.resolve(__dirname, '../../build/diagnostics/ui-review');
  await fs.mkdir(artifacts, { recursive:true });
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    try { res.setHeader('Content-Type', {'.html':'text/html','.js':'text/javascript','.css':'text/css'}[path.extname(file)] || 'application/octet-stream'); res.end(await fs.readFile(file)); }
    catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel:'msedge', headless:true });
    const page = await browser.newPage({ viewport:{width:1200,height:800} });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const original = {id:'a',start:0,end:1,text:'Wrong name.',speaker:'A',track:1};
    const other = {id:'b',start:.5,end:1.5,text:'Other speaker remains.',speaker:'B',track:0};
    const alternative = {...original,id:'alt',start:.2,text:'Hello John.'};
    const review = {id:'r',track:1,speaker:'A',start:0,end:1,listen_start:0,listen_end:2,reasons:['low_confidence','word_gaps'],original:[original],alternative:[alternative],status:'pending',comparison:'different'};
    const tracks = [0,1].map(index => ({index,title:`Track ${index + 1}`,codec:'aac',channels:1,start:0,duration:5}));
    let records = [{localId:'f',name:'meeting.mkv',segments:[original,other],resultText:'Wrong name. Other speaker remains.',reviews:[review],reviewEnabled:true,audioTracks:tracks,trackSpeakers:[{index:1,speaker:'A'},{index:0,speaker:'B'}],duration:5}];
    const library = {terms:[],corrections:[]};
    let saveFails = true, uploads = 0;
    const headers = {'access-control-allow-origin':'*','access-control-allow-methods':'*','access-control-allow-headers':'*'};
    await page.routeWebSocket('ws://127.0.0.1:8000/**', () => {});
    await page.route('http://127.0.0.1:8000/**', async route => {
      const request = route.request(), endpoint = new URL(request.url()).pathname, method = request.method();
      if (method === 'OPTIONS') { await route.fulfill({status:204,headers}); return; }
      let data;
      if (endpoint === '/history') { if (method === 'PUT') records = request.postDataJSON(); data = method === 'GET' ? records : {status:'saved'}; }
      else if (endpoint === '/queue-state') data = {is_paused:false};
      else if (endpoint === '/system/version') data = {version:'review-test'};
      else if (endpoint === '/system/cuda') data = {has_cuda:true,is_frozen:true};
      else if (endpoint === '/models') data = [];
      else if (endpoint === '/library') data = library;
      else if (endpoint === '/library/terms') { const value = request.postDataJSON(); library.terms.push({id:'term',text:value.text}); data = library.terms.at(-1); }
      else if (endpoint === '/library/corrections') {
        if (saveFails) { await route.fulfill({status:500,headers,json:{detail:'Test: library unavailable'}}); return; }
        library.corrections.splice(0, library.corrections.length, {...request.postDataJSON(),id:'correction',suggestions:['John']}); data = library.corrections[0];
      } else if (endpoint.startsWith('/library/decisions/')) { library.corrections.length = 0; data = {status:'removed'}; }
      else if (endpoint.startsWith('/library/terms/')) { library.terms.length = 0; data = {status:'removed'}; }
      else if (endpoint === '/media') data = {media_id:'listening',tracks};
      else if (/\/media\/.+\/tracks\/\d+\/audio/.test(endpoint)) {
        const size = 16000 * 2 * 5, wav = Buffer.alloc(44 + size);
        wav.write('RIFF'); wav.writeUInt32LE(size+36,4); wav.write('WAVEfmt ',8); wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22); wav.writeUInt32LE(16000,24); wav.writeUInt32LE(32000,28); wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34); wav.write('data',36); wav.writeUInt32LE(size,40);
        await route.fulfill({headers,contentType:'audio/wav',body:wav}); return;
      } else if (endpoint === '/upload') { uploads++; throw new Error('Listening must never transcribe again'); }
      else throw new Error(`Unexpected request ${method} ${endpoint}`);
      await route.fulfill({headers,json:data});
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.locator('[data-testid=review-panel] summary').click();
    await page.getByRole('button',{name:'Use second version',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Listen to this track',exact:true}).isDisabled(),true);
    await page.getByRole('button',{name:'Use second version',exact:true}).click();
    await page.waitForTimeout(700);
    assert.equal(records[0].segments[0].text,'Hello John.');
    assert.equal(records[0].segments[1].text,other.text);
    await page.getByRole('button',{name:'Save confirmed wording to library',exact:true}).click();
    await page.getByRole('alert').filter({hasText:'library unavailable'}).waitFor();
    assert.equal(records[0].segments[0].text,'Hello John.','library failure must not destroy the choice');
    saveFails = false;
    await page.getByRole('button',{name:'Save confirmed wording to library',exact:true}).click();
    await page.getByRole('button',{name:'Saved to library',exact:true}).waitFor();
    assert.equal(library.corrections[0].confirmed,'Hello John.');
    assert.equal(library.terms.length,0,'unapproved words must not be hints');
    await page.getByRole('button',{name:'Library',exact:true}).click();
    await page.getByRole('dialog',{name:'Recognition library'}).waitFor();
    await page.getByRole('button',{name:'Add “John”',exact:true}).click();
    await page.getByRole('button',{name:'Remove word John',exact:true}).waitFor();
    await page.screenshot({path:path.join(artifacts,'library.png')});
    await page.getByRole('button',{name:'Close library',exact:true}).click();
    await page.reload();
    await page.locator('[data-testid=review-panel] summary').click();
    await page.getByRole('button',{name:'Undo choice',exact:true}).waitFor();
    await page.locator('input[type=file]:not([multiple])').last().setInputFiles({name:'meeting.mkv',mimeType:'video/x-matroska',buffer:Buffer.from('fixture')});
    await page.getByRole('button',{name:'Play audio',exact:true}).waitFor();
    await page.locator('[data-testid=review-panel] summary').click();
    await page.getByRole('button',{name:'Listen to this track',exact:true}).click();
    await page.waitForFunction(() => { const audio = document.querySelector('audio:not([controls])'); return audio?.src.includes('/tracks/1/audio') && audio.readyState >= 1; });
    assert.equal(uploads,0);
    await page.getByRole('button',{name:'Undo choice',exact:true}).click();
    await page.waitForTimeout(700);
    assert.equal(records[0].segments[0].text,'Wrong name.'); assert.equal(library.corrections.length,0);
    assert.equal(library.terms[0].text,'John','explicit dictionary entries survive undo');
    await page.getByRole('button',{name:'Edit and confirm',exact:true}).click();
    await page.getByRole('textbox',{name:'Corrected segment 1',exact:true}).fill('Confirmed Jane.');
    await page.getByRole('button',{name:'Confirm edited wording',exact:true}).click();
    await page.waitForTimeout(700);
    assert.equal(records[0].segments[0].text,'Confirmed Jane.');
    assert.equal(records[0].segments[0].start,0);
    await page.getByRole('button',{name:'Export',exact:true}).click();
    const [download] = await Promise.all([page.waitForEvent('download'),page.getByRole('button').filter({hasText:'Plain text'}).click()]);
    const content = await fs.readFile(await download.path(),'utf8');
    assert.match(content,/\[00:00:00\] \[A\] Confirmed Jane\./);
    assert.match(content,/Other speaker remains/);
    await page.screenshot({path:path.join(artifacts,'review.png')});
    await page.setViewportSize({width:900,height:600});
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= 900));
    await page.screenshot({path:path.join(artifacts,'review-small.png')});
    assert.deepEqual(errors,[]);
    console.log('PASS: review choice, persistence, undo, manual correction, library approval/error recovery, track listening and TXT export');
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
