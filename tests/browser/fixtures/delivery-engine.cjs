// A loopback-only adapter for the disposable benchmark engine. Transform
// read projections only. No XMPP delivery or provider receipts are simulated.
const http = require('node:http');
const {once} = require('node:events');
const {startOie} = require('./oie-server.cjs');

function project(page, profile) {
  if (!page || profile === 'queued') return;
  const eligible = new Set();
  for (const [i, row] of page.items.entries()) {
    const state = profile === 'mixed' ? ['queued', 'submitted', 'received'][i % 3] : profile;
    row.sendState = state;
    if (state === 'received') {
      row.isOwn = false;
      row.sender = {id: row.conversationId, displayName: 'Fixture contact'};
      delete row.composition;
    }
    if (state !== 'queued') eligible.add(row.id);
  }
  for (const reaction of page.presentation?.reactions ?? []) {
    if (!eligible.has(reaction.messageId)) continue;
    reaction.eligible = true;
    delete reaction.reason;
  }
}

async function startDeliveryBFF(binary, engine, profile, delay) {
  const proxy = http.createServer((req, res) => {
    const route = new URL(req.url, engine.url).pathname;
    const navigation = route === '/api/v1/chat-navigation';
    const messages = /^\/api\/v1\/conversations\/[^/]+\/messages$/.test(route);
    const headers = {...req.headers, host: new URL(engine.url).host, 'accept-encoding': 'identity'};
    const remote = http.request(engine.url + req.url, {method: req.method, headers}, upstream => {
      if (upstream.statusCode !== 200 || req.method !== 'GET' || (!navigation && !messages)) {
        res.writeHead(upstream.statusCode, upstream.headers);
        upstream.pipe(res);
        return;
      }
      const chunks = [];
      upstream.on('data', chunk => chunks.push(chunk));
      upstream.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks));
        project(navigation ? body.latest : body, profile);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body));
      });
    });
    remote.on('error', () => res.destroy());
    const timer = setTimeout(() => req.pipe(remote), delay);
    res.on('close', () => { clearTimeout(timer); remote.destroy(); });
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const close = () => { proxy.close(); proxy.closeAllConnections(); };
  try {
    const url = 'http://127.0.0.1:' + proxy.address().port;
    const server = await startOie(binary, ['--role', 'bff', '--engine-url', url], '/ui/app.css');
    return {url: server.url, stop: async () => { close(); await server.stop(); }};
  } catch (error) {
    close();
    throw error;
  }
}
module.exports = {startDeliveryBFF};
