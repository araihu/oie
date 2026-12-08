const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');
const {startOie} = require('./fixtures/oie-server.cjs');

async function checkChat(browser, width, lang) {
  const binary = process.env.OIE_WEB_BINARY || path.resolve(__dirname, '../../bin/oie');
  const engine = await startOie(binary, [], '/api/v1/engine', undefined, 60000);
  const labels = require('../../internal/adapters/web/locales/' + lang + '.json');
  const context = await browser.newContext({locale:lang, viewport:{width, height:850}});
  try {
    let sequence = 0;
    const api = async (route, body) => {
      const options = body && {method:'POST', headers:{'Content-Type':'application/json',
        'Idempotency-Key':'019a5df0-0000-7000-8000-' + String(++sequence).padStart(12, '0')}, body:JSON.stringify(body)};
      const response = await fetch(engine.url + '/api/v1' + route, options);
      assert(response.ok, await response.clone().text());
      return response.json();
    };
    const account = await api('/accounts', {protocol:'xmpp', address:'ana@localhost', label:'Ana'});
    const chat = await api('/conversations', {accountId:account.id, address:'bia@localhost'});
    const chatURL = engine.url + '/?chat=' + chat.id + '&account=' + account.id + '&lang=' + lang;
    const page = await context.newPage();
    await page.goto(chatURL);
    const composer = page.locator('#message-composer');
    await composer.fill('Draft stays here');
    await page.goto(chatURL + '&open=details');
    await page.locator('[data-info-entry="omemo"]').click();
    const panel = page.frameLocator('#details-body iframe');
    await panel.getByText(labels.OmemoProfileChanges).waitFor();
    assert.equal((await api('/engine')).omemoEnabled, false);

    let release;
    const hold = new Promise(resolve => { release = resolve; });
    await page.route('**/ui/omemo?**', async route => {
      if (route.request().method() === 'POST') await hold;
      await route.continue();
    });
    await page.evaluate(() => {
      const elements = ['#message-composer','#message-timeline'].map(id => document.querySelector(id));
      const origin = elements.map(el => el.getBoundingClientRect());
      window.omemoMovement = 0;
      function sample() {
        elements.forEach((el, i) => {
          const rect = el.getBoundingClientRect();
          window.omemoMovement = Math.max(window.omemoMovement, Math.abs(origin[i].top - rect.top), Math.abs(origin[i].height - rect.height));
        });
        window.omemoFrame = requestAnimationFrame(sample);
      }
      sample();
    });
    const enable = panel.getByRole('button', {name:labels.OmemoEnable});
    const submitted = page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === '/ui/omemo');
    try {
      await Promise.all([submitted, enable.click({noWaitAfter:true})]);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    } finally { release(); }
    await panel.getByRole('button', {name:labels.OmemoDisable}).waitFor();
    assert.equal(await composer.inputValue(), 'Draft stays here');
    assert(await page.evaluate(() => { cancelAnimationFrame(window.omemoFrame); return window.omemoMovement <= 1; }));
    assert.equal((await api('/engine')).omemoEnabled, true);
    assert.equal((await api('/accounts/' + account.id + '/omemo?peer=other@localhost')).encrypted, false);
    const route = '/conversations/' + chat.id + '/messages';
    const message = await api(route, {originalText:'Protected'});
    assert.equal(message.omemo, true);
    await page.goto(chatURL);
    await page.locator('[data-open-chat-omemo]').click();
    await panel.getByRole('link', {name:labels.OmemoMyDevices}).click();
    await panel.getByText(labels.OmemoShare).click();
    await panel.locator('img').first().waitFor();
    await panel.getByRole('link', {name:labels.OmemoBack}).click();
    await panel.getByRole('button', {name:labels.OmemoDisable}).click();
    await panel.getByRole('button', {name:labels.OmemoEnable}).waitFor();
    const queued = await api('/messages/' + message.id);
    assert.equal(queued.omemo, true);
    assert.equal(queued.sendState, 'queued');
    assert.equal(context.pages().length, 1);
  } finally {
    await context.close();
    await engine.stop();
  }
}

(async () => {
  const browser = await chromium.launch();
  try {
    await checkChat(browser, 1440, 'en');
    await checkChat(browser, 390, 'pt-BR');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
