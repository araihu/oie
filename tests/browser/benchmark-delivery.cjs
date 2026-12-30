// Opt-in paired benchmark. Both processes use disposable local profiles.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { chromium } = require('playwright');
const {startDeliveryBFF} = require('./fixtures/delivery-engine.cjs');
const profile = process.env.OIE_BENCH_PROFILE || 'queued';
const engineDelayMs = Number(process.env.OIE_BENCH_ENGINE_DELAY_MS || 0);
const { startOie } = require('./fixtures/oie-server.cjs');

async function seed(url) {
  async function create(route, data) {
    const stamp = Date.now().toString(16).padStart(12, '0');
    const key = stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7' + randomUUID().slice(15);
    const response = await fetch(url + '/api/v1/' + route, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'Idempotency-Key': key},
      body: JSON.stringify(data),
    });
    assert(response.ok, route + ' returned ' + response.status);
    return response.json();
  }

  const account = await create('accounts', {protocol: 'xmpp', address: 'test@fixture.invalid', label: 'Test profile'});
  const chats = [];
  for (let i = 0; i < 60; i++) {
    const chat = await create('conversations', {accountId: account.id, address: 'chat' + i + '@fixture.invalid'});
    chats.push(chat.id);
    const count = [1, 50, 300][i - 57] ?? 2;
    for (let j = 1; j <= count; j++) {
      await create('conversations/' + chat.id + '/messages', {
        originalText: 'Test message ' + j + ' in conversation ' + i + '. Can we meet at 3 tomorrow to review the project?',
      });
    }
  }
  return chats;
}

function instrument(initialRows) {
  performance.setResourceTimingBufferSize(1000);
  window.waitForChat = async (id, count) => {
    const start = performance.now();
    let stable = 0;
    while (stable < 2) {
      await new Promise(requestAnimationFrame);
      const pane = document.querySelector('#conversation-pane');
      const timeline = document.querySelector('#message-timeline');
      const composer = document.querySelector('#message-composer');
      const rows = timeline?.querySelectorAll('[data-message-id]');
      const ready = pane?.dataset.conversationId === id && composer && !composer.disabled &&
        composer.getBoundingClientRect().width && rows?.length === count && rows[0].getBoundingClientRect().width &&
        Math.abs(timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight) <= 1;
      stable = ready ? stable + 1 : 0;
      if (performance.now() - start > 15000) throw Error('Conversation did not settle');
    }
    return performance.now();
  };
  document.addEventListener('oie:route-ready', () => {
    window.initialChat = window.waitForChat(document.querySelector('#conversation-pane').dataset.conversationId, initialRows);
  }, {once: true});
}

async function measure(browser, server, round, network) {
  const page = await browser.newPage({viewport: {width: 1440, height: 900}, serviceWorkers: 'block'});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const sample = (action, data) => console.log(JSON.stringify({round, network, profile, engineDelayMs, build: server.label, action, ...data}));
  try {
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');
    async function counters() {
      const {metrics} = await session.send('Performance.getMetrics');
      return Object.fromEntries(metrics.map(m => [m.name, m.value]));
    }
    if (network === 'simulated') {
      await session.send('Network.enable');
      await session.send('Network.emulateNetworkConditions', {
        offline: false, latency: 80, downloadThroughput: 1250000, uploadThroughput: 625000,
      });
    }
    await page.addInitScript(instrument, server.rows);
    for (const action of ['cold', 'reload']) {
      await page.goto(server.url + '/', {waitUntil: 'domcontentloaded'});
      await page.waitForFunction(() => !!window.initialChat);
      const usableMs = await page.evaluate(() => window.initialChat);
      assert.equal(await page.locator('#conversation-pane').getAttribute('data-conversation-id'), server.chats[59]);
      await page.waitForTimeout(250);
      sample(action, await page.evaluate(usableMs => {
        const doc = performance.getEntriesByType('navigation')[0];
        const entries = [doc, ...performance.getEntriesByType('resource').filter(e => e.startTime < usableMs)];
        return {
          usableMs, count: document.querySelectorAll('#message-timeline [data-message-id]').length, firstPaintMs: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
          transferBytes: entries.reduce((n, e) => n + e.transferSize, 0),
          documentBytes: doc.encodedBodySize, protocol: doc.nextHopProtocol,
          decodedBytes: entries.reduce((n, e) => n + e.decodedBodySize, 0),
          requests: entries.filter(e => e.transferSize > 0).length,
          alpineScopes: document.querySelectorAll('[x-data]').length,
          elements: document.querySelectorAll('*').length,
        };
      }, usableMs));
    }
    for (const [step, index] of [58, 59, 58, 59, 57].entries()) {
      const count = index === 57 ? 1 : server.rows;
      const before = await counters();
      const data = await page.evaluate(async ({id, count}) => {
        performance.clearResourceTimings();
        const link = document.querySelector('a[data-conversation-id="' + id + '"]');
        const start = performance.now();
        link.click();
        const usableMs = await window.waitForChat(id, count) - start;
        const fragment = performance.getEntriesByType('resource').find(e =>
          e.startTime >= start && new URL(e.name).searchParams.get('chat') === id);
        if (fragment?.responseStatus !== 200) throw Error('Missing conversation fragment');
        const responseMs = fragment.responseEnd - start;
        return {
          count, usableMs, responseMs, afterResponseMs: usableMs - responseMs,
          encodedBytes: fragment.encodedBodySize, decodedBytes: fragment.decodedBodySize,
          elements: document.querySelectorAll('#conversation-pane *').length,
          received: document.querySelectorAll('#message-timeline [data-send-state=received]').length,
          submitted: document.querySelectorAll('#message-timeline [data-send-state=submitted]').length,
          alpineScopes: document.querySelectorAll('#conversation-pane [x-data]').length,
        };
      }, {id: server.chats[index], count});
      const after = await counters();
      const mixed = profile === 'mixed';
      assert.equal(data.received, mixed ? Math.floor(count / 3) : profile === 'received' ? count : 0);
      assert.equal(data.submitted, mixed ? Math.floor((count + 1) / 3) : profile === 'submitted' ? count : 0);
      sample('switch', {
        step, ...data,
        stylePasses: after.RecalcStyleCount - before.RecalcStyleCount,
        styleMs: (after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000,
        scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000,
      });
      await page.waitForTimeout(260);
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function run() {
  const [baseline, candidate, mode = 'local', rounds = '6', baselineRows = '50', candidateRows = '20'] = process.argv.slice(2);
  assert([baselineRows, candidateRows].every(n => [20, 50].includes(+n)) && baseline && candidate && ['local', 'simulated'].includes(mode) && Number.isSafeInteger(+rounds) && +rounds > 0,
    'Usage: node tests/browser/benchmark-delivery.cjs BASELINE CANDIDATE [local|simulated] [rounds] [baselineRows] [candidateRows]');
  assert(['queued', 'submitted', 'received', 'mixed'].includes(profile));
  assert(Number.isInteger(engineDelayMs) && engineDelayMs >= 0 && engineDelayMs <= 1000);
  const servers = [], engines = [];
  const browser = await chromium.launch();
  try {
    for (const [label, binary] of [['baseline', baseline], ['candidate', candidate]]) {
      const engine = await startOie(path.resolve(binary), ['--role', 'local'], '/api/v1/health');
      engines.push(engine);
      const chats = await seed(engine.url);
      const server = profile === 'queued' && !engineDelayMs ? {url: engine.url} :
        await startDeliveryBFF(path.resolve(binary), engine, profile, engineDelayMs);
      servers.push(server);
      server.label = label;
      server.rows = label === 'baseline' ? +baselineRows : +candidateRows;
      server.chats = chats;
    }
    for (let round = 0; round < +rounds; round++) {
      for (const server of servers) await measure(browser, server, round, mode);
      servers.reverse();
    }
  } finally {
    await Promise.all([browser.close(), ...servers.map(server => server.stop?.()), ...engines.map(engine => engine.stop())]);
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
