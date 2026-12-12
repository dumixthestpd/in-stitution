const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync, spawn } = require('node:child_process');
const { createRetrievalGate, createInstSciClient, writeJson } = require('../mcp/retrieval.cjs');
const { createResearchCoordinator, doiValue } = require('../mcp/research.cjs');
const { localEndpoint, articleSnapshot, connectBrowser } = require('../mcp/browser.cjs');
const { createServer } = require('../mcp/server.cjs');
const { createHash } = require('node:crypto');
const root = path.join(__dirname, '../.browser-test/research-unit');
fs.mkdirSync(root, { recursive: true });
const temporary = () => fs.mkdtempSync(path.join(root, 'run-'));

test('browser authorization timeout survives a close-time error and gives actionable guidance', async () => {
  const original = globalThis.WebSocket;
  class PendingConsent extends EventTarget {
    close() { this.dispatchEvent(new Event('error')); }
  }
  globalThis.WebSocket = PendingConsent;
  try { await assert.rejects(connectBrowser('ws://127.0.0.1:9222/devtools/browser/fixture', { timeoutMs: 1 }), /authorization timed out.*Approve Chrome/); }
  finally { globalThis.WebSocket = original; }
});

test('retrieval gate serializes processes and persists a 30-second floor after completion and failure', async () => {
  const directory = temporary(); let time = 100000;
  const gate = createRetrievalGate(directory, { now: () => time });
  let release;
  const active = gate(async () => {
    const script = `require(${JSON.stringify(path.resolve(__dirname, '../mcp/retrieval.cjs'))}).createRetrievalGate(${JSON.stringify(directory)})(async()=>({status:'WRONG'})).then(x=>console.log(JSON.stringify(x)))`;
    const other = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', windowsHide: true });
    assert.equal(other.status, 0);
    assert.equal(JSON.parse(other.stdout).status, 'busy');
    await new Promise(resolve => { release = resolve; });
    time += 15000;
    return { status: 'retrieved' };
  });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await gate(() => assert.fail('second retrieval'))).status, 'busy');
  release(); await active;
  const restarted = createRetrievalGate(directory, { now: () => time });
  assert.equal((await restarted(() => assert.fail('floor after completion'))).retryAfterMs, 30000);
  time += 30000;
  await assert.rejects(restarted(async () => { throw new Error('fixture failure'); }), /fixture failure/);
  assert.equal((await restarted(() => assert.fail('retry after failure'))).retryAfterMs, 30000);
  time += 30000;
  assert.equal((await restarted(async () => ({ status: 'retrieved' }))).status, 'retrieved');
});

test('unreadable clock state and abandoned locks cannot silently enable downloads', async () => {
  const directory = temporary(); const gate = createRetrievalGate(directory);
  fs.writeFileSync(path.join(directory, 'retrieval.json'), '{invalid');
  await assert.rejects(gate(() => assert.fail('invalid clock')), /unreadable/);
  writeJson(path.join(directory, 'retrieval.json'), { nextAllowedAt: -1 });
  await assert.rejects(gate(() => assert.fail('negative clock')), /invalid/);
  fs.writeFileSync(path.join(directory, 'retrieval.lock'), JSON.stringify({ pid: 99999999 }));
  assert.equal((await gate(() => assert.fail('abandoned lock'))).status, 'busy');
});

test('browser endpoints reject remote hosts and snapshot logic rejects wrong-DOI and challenge pages', () => {
  assert.equal(localEndpoint('ws://127.0.0.1:9222/devtools/browser/test').hostname, '127.0.0.1');
  for (const value of ['ws://evil.test/', 'wss://127.0.0.1/', 'http://127.0.0.1.evil.test/', 'ws://user:secret@localhost/', 'file:///tmp/browser', 'ws://localhost/?token=private']) assert.throws(() => localEndpoint(value));
  const snapshot = (metadata, pathname, challenge = false) => vm.runInNewContext(`(${articleSnapshot.toString()})('10.1088/fixture')`, {
    location: { pathname }, document: { title: challenge ? 'Just a moment...' : 'Article', querySelector: selector => selector.startsWith('meta') ? metadata ? { content: metadata } : null : null }
  });
  assert.equal(snapshot('https://doi.org/10.1088/fixture', '/article/fixture').matches, true);
  assert.equal(snapshot('10.1088/other', '/article/10.1088/fixture').matches, false);
  assert.equal(snapshot('', '/article/10.1088/fixture-incorrect').matches, false);
  assert.equal(snapshot('', '/article/10.1088/fixture').matches, true);
  assert.equal(snapshot('10.1088/fixture', '/', true).challenge, true);
  for (const value of ['https://doi.org/10.1088/fixture', '10.1088/fixture?ticket=secret', '10.1088/x\ncommand', '../../private']) assert.throws(() => doiValue(value));
});

test('coordinator delegates search and login, observes Stop, and resumes only through explicit open', async () => {
  const directory = temporary(); const calls = []; let stopped = false;
  const browser = { open: async doi => { calls.push('open'); stopped = false; return { doi, tabId: 1 }; }, start: async () => ({ status: 'waiting_for_login' }), inspect: async () => ({ status: stopped ? 'stopped' : 'ready_for_capture' }), captureContext: async () => ({ endpoint: 'ws://localhost/test', targetId: 'fixture' }), stop: async () => { stopped = true; }, close: async () => {} };
  const client = { call: async (operation, args) => { calls.push(operation); return operation === 'search' ? { articles: [{ doi: '10.1088/fixture' }] } : operation === 'open_access' ? { status: 'institution_required' } : { status: 'needs_user', reason: 'native_capture_not_completed' }; } };
  const r = createResearchCoordinator({ directory, client, browser });
  assert.equal((await r.call('research_search', { query: 'fixture' })).articles.length, 1);
  assert.equal((await r.call('research_retrieve', { doi: '10.1088/fixture' })).status, 'waiting_for_login');
  assert.deepEqual(calls, ['search', 'open_access', 'open']);
  assert.equal((await r.call('research_retrieve', { doi: '10.1088/fixture', access: 'institutional' })).status, 'cooldown');
  await r.call('research_stop', { doi: '10.1088/fixture' });
  assert.equal((await r.call('research_retrieve', { doi: '10.1088/fixture' })).status, 'stopped');
  assert.equal((await r.call('research_status', { doi: '10.1088/fixture' })).status, 'stopped');
  await r.call('research_open', { doi: '10.1088/fixture' });
  assert.equal((await r.call('research_status', { doi: '10.1088/fixture' })).status, 'ready_for_capture');
  await r.close();
});

test('cached text reads are bounded and never bypass the retrieval queue to fetch another article', async () => {
  const directory = temporary(); const doi = '10.1088/fixture';
  const key = createHash('sha256').update(doi).digest('hex');
  writeJson(path.join(directory, 'articles', key, 'paper.json'), { doi, title: 'Fixture', full_text: 'Research text. '.repeat(1500) });
  const r = createResearchCoordinator({ directory, client: { call() { assert.fail('cached read must not download'); } }, browser: { close: async () => {} } });
  assert.equal((await r.call('research_retrieve', { doi })).cached, true);
  const result = await r.call('research_read', { doi, offset: 10, limit: 50 });
  assert.equal(result.text.length, 50); assert.equal(result.nextOffset, 60);
  await assert.rejects(r.call('research_read', { doi, offset: -1 }), /invalid/);
  await assert.rejects(r.call('research_read', { doi, limit: 999999 }), /invalid/);
  assert.equal((await r.call('research_read', { doi: '10.1088/another' })).status, 'not_retrieved');
});

test('optional research MCP exposes coordination without changing the default read-only server', async () => {
  const r = createResearchCoordinator({ directory: temporary(), client: {}, browser: { close: async () => {} } });
  for (const [research, expected] of [[null, 3], [r, 9]]) {
    const handle = createServer({}, {}, research);
    await handle({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    await handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const response = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.equal(response.result.tools.length, expected);
    const rejected = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'research_retrieve', arguments: { doi: '10.1088/fixture', password: 'forbidden' } } });
    assert.equal(rejected.error.code, -32602);
  }
});

test('Stop cancels an active retrieval and a failed attempt cannot restart outside the cooldown', async () => {
  const directory = temporary(); let started;
  const client = { call: async (_operation, _args, signal) => new Promise((resolve, reject) => { started = true; signal.addEventListener('abort', () => reject(new Error('Research retrieval stopped.')), { once: true }); }) };
  const browser = { close: async () => {}, open: async doi => ({ doi, tabId: 1 }), start: async () => ({ status: 'waiting_for_login' }) };
  const r = createResearchCoordinator({ directory, client, browser });
  const pending = r.call('research_retrieve', { doi: '10.1088/fixture' });
  const stopped = assert.rejects(pending, /stopped/);
  while (!started) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await r.call('research_stop', { doi: '10.1088/fixture' })).status, 'stopped');
  await stopped;
  assert.equal((await r.call('research_retrieve', { doi: '10.1088/fixture' })).status, 'stopped');
  assert.equal((await r.call('research_retrieve', { doi: '10.1088/another' })).status, 'cooldown');
  await r.close();
});

test('MCP cancellation reaches an active retrieval and cannot restart a delayed browser open', async () => {
  let started;
  const r = createResearchCoordinator({ directory: temporary(), browser: { close: async () => {} }, client: { call: async (_op, _args, signal) => new Promise((_resolve, reject) => { started = true; signal.addEventListener('abort', () => reject(new Error('Research retrieval stopped.')), { once: true }); }) } });
  const handle = createServer({}, {}, r);
  await handle({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  await handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const pending = handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'research_retrieve', arguments: { doi: '10.1088/fixture' } } });
  while (!started) await new Promise(resolve => setImmediate(resolve));
  await handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } });
  assert.equal((await pending).result.isError, true);
  assert.equal((await r.call('research_status', { doi: '10.1088/fixture' })).status, 'stopped');
  let release; let stops = 0;
  const second = createResearchCoordinator({ directory: temporary(), client: {}, browser: { open: async doi => new Promise(resolve => { release = () => resolve({ doi, tabId: 1 }); }), start: async () => assert.fail('cancelled open must not start login'), stop: async () => { stops++; }, close: async () => {} } });
  const controller = new AbortController();
  const opening = second.call('research_open', { doi: '10.1088/fixture' }, controller.signal);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  controller.abort(); release();
  assert.equal((await opening).status, 'stopped'); assert.equal(stops, 1);
  await r.close(); await second.close();
});

test('a separate coordinator stops a running helper through shared state and duplicate opens serialize', async () => {
  const directory = temporary(); let helperStarted = false;
  const client = createInstSciClient({ directory, python: process.execPath, spawnImpl: (_command, _args, options) => {
    helperStarted = true;
    return spawn(process.execPath, ['-e', 'process.stdin.resume();setInterval(()=>{},1000)'], options);
  } });
  const first = createResearchCoordinator({ directory, client, browser: { close: async () => {} } });
  const second = createResearchCoordinator({ directory, client: {}, browser: { close: async () => {} } });
  const pending = first.call('research_retrieve', { doi: '10.1088/fixture' });
  const cancelled = assert.rejects(pending, /stopped/);
  while (!helperStarted) await new Promise(resolve => setImmediate(resolve));
  assert.ok(JSON.parse(fs.readFileSync(path.join(directory, 'retrieval.lock'), 'utf8')).helperPid);
  await second.call('research_stop', { doi: '10.1088/fixture' });
  await cancelled;
  assert.equal(fs.existsSync(path.join(directory, 'retrieval.lock')), false);
  assert.equal((await second.call('research_retrieve', { doi: '10.1088/another' })).status, 'cooldown');
  let release;
  const browser = { open: async doi => new Promise(resolve => { release = () => resolve({ doi, tabId: 1 }); }), start: async () => ({ status: 'waiting_for_login' }), close: async () => {} };
  const third = createResearchCoordinator({ directory: temporary(), client: {}, browser });
  const opening = third.call('research_open', { doi: '10.1088/fixture' });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await third.call('research_open', { doi: '10.1088/fixture' })).status, 'busy');
  release(); await opening;
  await first.close(); await second.close(); await third.close();
});
