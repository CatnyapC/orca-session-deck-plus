const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { chromium } = require(process.env.DECK_TEST_PLAYWRIGHT || 'playwright');
const esbuild = require(process.env.DECK_TEST_ESBUILD || 'esbuild');
const root = join(__dirname, '../src/plus/classic');
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const row = { id:'fixture-bot',botHome:true,botHomeChat:true,botName:'Fixture',title:'Home',workspaceId:'folder:fixture',workspace:'Fixture',hostId:'local',runtimeId:'fixture-host',provider:'codex',sessionId:'fixture-session',source:'orca',terminalId:null,tabId:'tab',status:'working',stateChangedAt:1,botAvatarKey:'a'.repeat(64) };
(async () => {
  const bundle = await esbuild.build({ entryPoints: [join(root,'dots.ts')],bundle:true,write:false,format:'esm',platform:'browser' });
  let missingLocal = 0, staticImages = 0;
  const server = createServer((request, response) => {
    if(request.url === '/dots.ts') { response.setHeader('Content-Type','text/javascript');return response.end(bundle.outputFiles[0].text); }
    if(request.url === '/dots.css') { response.setHeader('Content-Type','text/css');return response.end(readFileSync(join(root,'dots.css'))); }
    if(request.url === '/bot-layout.local.json' || request.url.startsWith('/avatars/')) {
      if(request.url === '/bot-layout.local.json') missingLocal++; else staticImages++;
      response.statusCode=404;
      return response.end();
    }
    response.setHeader('Content-Type','text/html; charset=utf-8');
    response.setHeader('Content-Security-Policy',"default-src 'self'; img-src data:; style-src 'self' 'unsafe-inline'");
    return response.end(readFileSync(join(root,'dots.html')));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser = await chromium.launch({headless:true,executablePath:process.env.DECK_TEST_CHROME || undefined});
    const page = await browser.newPage();
    await page.addInitScript(({row,png}) => {
      window.fixture = { sessions:[row],checkedAt:Date.now(),focusedWorkspaceId:null,warnings:[],error:null };
      window.avatarIds = [];
      window.orca = {plugin:{ request:async (name,input) => {
        if(name === 'deck.avatar') {
          window.avatarIds.push(input.id);
          if(input.key !== fixture.sessions.find(item=>item.id===input.id)?.botAvatarKey) return {src:null};
          if(window.mode === 'hold') return new Promise(resolve=>{window.finish=()=>resolve({src:png});});
          if(window.mode === 'deny') return {src:null};
          if(window.mode === 'retry' && Number(input.id)<2) return {src:null,retry:true};
          return {src:png};
        }
        if(name === 'deck.open') {window.opened=input.id;window.postFixture(window.fixture);return {ok:true};}
        if(name === 'deck.paired') window.paired = input.paired;
        if(name === 'deck.active') return {id:null};
        return window.fixture;
      },on:(_,callback)=>{window.postFixture=callback;return {dispose(){}};}}};
    }, {row,png});
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.waitForFunction(() => {
      const image = document.querySelector('#bot-deck img');
      return image?.naturalWidth === 1 && image.src.startsWith('data:image/png;base64,');
    });
    assert.deepEqual(await page.evaluate(()=>window.avatarIds),[row.id]);
    assert.equal(staticImages,0);
    assert.ok(missingLocal > 0);
    await page.evaluate(()=> {
      const remote = { ...window.fixture.sessions[0], hostId:'runtime:paired', remoteLabel:'[Laptop] Fixture', id:'remote' };
      window.fixture.sessions.push(remote, { ...remote, id:'remote-side', sessionId:'other' },
        { ...remote, id:'no-image', botAvatarKey:undefined });
      window.postFixture(window.fixture);
    });
    await page.waitForFunction(()=>document.querySelectorAll('#bot-deck img').length === 3);
    assert.deepEqual(await page.evaluate(()=>window.avatarIds),[row.id,'remote']);
    await page.evaluate(() => {
      fixture.offlineDevices = ['Tablet'];
      fixture.warnings = ['Local warning'];
      postFixture(fixture);
    });
    await page.click('#settings-toggle');
    const paired = page.locator('#paired'), alerts = page.locator('#offline-notices');
    const height = () => page.locator('#offline-alert').evaluate(n => n.offsetHeight);
    assert.equal(await page.evaluate(() => window.paired), true);
    assert.equal(await alerts.isChecked(), false);
    assert.equal(await height(), 0);
    assert.equal(await page.locator('#inventory-notes').textContent(), 'Local warning');
    await alerts.check();
    assert.ok(await height() > 0);
    assert.match(await page.locator('#offline-alert').textContent(), /Tablet/);
    await paired.uncheck();
    await page.evaluate(() => postFixture(fixture));
    assert.equal(await page.evaluate(() => window.paired), false);
    assert.equal(await alerts.isDisabled(), true);
    assert.equal(await height(), 0);
    assert.equal(await page.locator('#bot-deck button').count(), 1);
    assert.equal(await page.locator('#inventory-count').textContent(), '1 / 1 sessions');
    await page.reload();
    await page.click('#settings-toggle');
    assert.equal(await paired.isChecked(), false);
    assert.equal(await alerts.isChecked(), true);
    assert.equal(await page.evaluate(() => window.paired), false);
    await paired.check();
    assert.equal(await page.evaluate(() => window.paired), true);
    await alerts.uncheck();
    await page.click('#settings-toggle');
    await page.evaluate(()=> {
      window.fixture.sessions = window.fixture.sessions.map(r=>({...r,status:'offline'}));
      window.postFixture(window.fixture);
    });
    await page.waitForFunction(()=>!document.querySelector('#bot-deck img'));
    const start = new Date('2026-01-01T12:00:00Z');
    await page.clock.install({time:start});
    await page.clock.pauseAt(new Date(+start+1000));
    await page.evaluate(row=>{
      window.mode='retry';
      window.avatarIds=[];
      window.bots=[0,1,2,3].map(i=>({...row,id:String(i),workspaceId:'folder:'+i,sessionId:'s'+i,
        botName:'Bot'+i,status:'done',botNeedsYou:i>=2,stateChangedAt:Date.now()-100,botAvatarKey:String(i).repeat(64)}));
      window.push=rows=>{fixture.sessions=rows;postFixture(fixture);};
      push(bots);
    }, row);
    const ids=()=>page.evaluate(()=>avatarIds.join(''));
    const images=()=>page.evaluate(()=>[...document.querySelectorAll('#bot-deck button')].map(b=>
      b.dataset.state+':'+Number(!!b.querySelector('img'))));
    const all=['done:1','done:1','waiting:1','waiting:1'];
    assert.deepEqual(await images(),['done:0','done:0','waiting:1','waiting:1']);
    assert.equal(await ids(),'0123');
    await page.evaluate(()=>{window.mode='ok';});
    await page.clock.runFor(1001);
    assert.deepEqual(await images(),all,'cold retry without a snapshot');
    await page.evaluate(()=>{
      document.querySelector('#bot-deck button').click();
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal(await page.evaluate(()=>window.opened),'0');
    assert.equal(await ids(),'012301','switch and visibility restoration hit cache');
    await page.evaluate(()=>{window.mode='retry';});
    await page.clock.fastForward(121000);
    await page.evaluate(()=>push(bots));
    assert.deepEqual(await images(),all,'retain only verified transient failures');
    assert.equal(await ids(),'0123010123');
    await page.clock.runFor(1001);
    assert.deepEqual(await images(),all);
    await page.clock.runFor(3001);
    assert.deepEqual(await images(),['done:0','done:0','waiting:1','waiting:1']);
    await page.clock.runFor(5000);
    assert.equal(await ids(),'01230101230101','stop after two retries');
    await page.evaluate(()=>{window.mode='deny';});
    await page.clock.fastForward(121000);
    await page.evaluate(()=>push(bots));
    assert.deepEqual(await images(),['done:0','done:0','waiting:0','waiting:0'],'hard denial clears warm images');
    await page.evaluate(()=>{
      window.mode='hold';
      push([{...bots[0],botAvatarKey:'b'.repeat(64)}]);
    });
    await page.evaluate(()=>{
      push([{...bots[0],botAvatarKey:undefined}]);
      window.mode='deny';
      push([{...bots[0],botAvatarKey:'b'.repeat(64)}]);
      finish();
    });
    assert.deepEqual(await images(),['done:0'],'late result cannot cross a missing-key generation');
    await page.evaluate(()=>{window.mode='ok';push(bots);});
    assert.deepEqual(await images(),all);
    await page.evaluate(()=>{window.mode='hold';push([{...bots[0],runtimeId:'other'}]);});
    assert.deepEqual(await images(),['done:0'],'runtime switch drops previous portrait immediately');
    await page.evaluate(()=>{push([{...bots[0],status:'offline'}]);finish();});
    assert.equal(await page.locator('#bot-deck img').count(),0);
    console.log('Automatic portraits: data-only bridge, cold retries, switch, visibility, expiry, bounded retries, denial, missing identity, late replies and offline passed.');
  } finally {
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
