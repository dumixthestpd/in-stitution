// Browser-local coordination only. No cookie, credential or private-config API.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
function articleSnapshot(expected) {
  const metadata = document.querySelector('meta[name="citation_doi"],meta[name="dc.identifier" i]')?.content || '';
  const doi = metadata.trim().toLowerCase().replace('https://doi.org/', '').replace('doi:', '').trim();
  let pathname = '';
  try { pathname = decodeURIComponent(location.pathname).toLowerCase(); } catch {}
  return { matches: doi ? doi === expected : pathname.endsWith('/' + expected),
    challenge: /just a moment|checking your browser|security verification/i.test(document.title) || !!document.querySelector('#challenge-stage,#challenge-running,#challenge-form') };
}
function localEndpoint(value) {
  const url = new URL(value);
  if (!['ws:', 'http:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash) throw new Error('Research browser endpoint must be a loopback HTTP or WebSocket URL.');
  return url;
}
async function resolveEndpoint(value) {
  if (value) {
    const url = localEndpoint(value);
    if (url.protocol === 'ws:') return url.href;
    const response = await fetch(new URL('/json/version', url), { redirect: 'error', signal: AbortSignal.timeout(2000) });
    return localEndpoint((await response.json()).webSocketDebuggerUrl).href;
  }
  const directory = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local'), 'Google/Chrome/User Data') : process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support/Google/Chrome') : path.join(os.homedir(), '.config/google-chrome');
  const [port, route] = fs.readFileSync(path.join(directory, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
  if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(route)) throw new Error('Research browser debugging is unavailable.');
  return localEndpoint(`ws://127.0.0.1:${port}${route}`).href;
}
async function connectBrowser(endpoint, { timeoutMs = 30000 } = {}) {
  const url = await resolveEndpoint(endpoint);
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error('Research browser authorization timed out. Approve Chrome\'s debugging prompt, then retry.')); socket.close(); }, timeoutMs);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Research browser is unavailable.')); }, { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  const fail = () => { for (const task of pending.values()) { clearTimeout(task.timer); task.reject(new Error('Research browser disconnected.')); } pending.clear(); };
  socket.addEventListener('close', fail);
  socket.addEventListener('error', fail);
  socket.addEventListener('message', ({ data }) => {
    const reply = JSON.parse(data);
    const task = pending.get(reply.id);
    if (!task) return;
    pending.delete(reply.id); clearTimeout(task.timer);
    if (reply.error) task.reject(new Error('Research browser command failed.'));
    else task.resolve(reply.result);
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN) { reject(new Error('Research browser disconnected.')); return; }
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Research browser command timed out.')); }, 12000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const evaluate = async (sessionId, expression) => {
    const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (reply.exceptionDetails) throw new Error('Research extension command failed.');
    return reply.result.value;
  };
  return { endpoint: url, send, evaluate, isOpen: () => socket.readyState === WebSocket.OPEN, close() { socket.close(); fail(); } };
}
function createBrowserCoordinator({ endpoint, extensionId, connect = connectBrowser } = {}) {
  let connection;
  let control;
  let initializing;
  async function ready() {
    if (!initializing) initializing = initialize().finally(() => { initializing = null; });
    return initializing;
  }
  async function initialize() {
    if (connection?.isOpen && !connection.isOpen()) { connection = null; control = null; }
    if (!connection) connection = await connect(endpoint);
    if (control?.verified) return connection;
    const targets = (await connection.send('Target.getTargets')).targetInfos;
    let id = extensionId;
    if (!id) {
      for (const target of targets.filter(item => item.type === 'service_worker' && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(item.url))) {
        const { sessionId } = await connection.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
        try { if (await connection.evaluate(sessionId, 'chrome.runtime.getManifest().name') === 'in-stitution') { id = new URL(target.url).hostname; break; } }
        finally { await connection.send('Target.detachFromTarget', { sessionId }); }
      }
    }
    if (!/^[a-p]{32}$/.test(id || '')) throw new Error('Research extension not found. Configure its extension ID and load in-stitution 0.13.0 or later in this browser.');
    const { targetId } = await connection.send('Target.createTarget', { url: `chrome-extension://${id}/research.html`, background: true });
    const { sessionId } = await connection.send('Target.attachToTarget', { targetId, flatten: true });
    control = { targetId, sessionId };
    for (let attempt = 0; attempt < 30; attempt++) {
      if (await connection.evaluate(sessionId, 'typeof researchBridge !== "undefined" && researchBridge.version === 1').catch(() => false)) { control.verified = true; return connection; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await connection.send('Target.closeTarget', { targetId }).catch(() => {});
    control = null;
    throw new Error('Research extension bridge is unavailable. Reload in-stitution 0.13.0 or later.');
  }
  async function command(operation, tabId) {
    await ready();
    return connection.evaluate(control.sessionId, `researchBridge.command(${JSON.stringify(operation)},${JSON.stringify(tabId)})`);
  }
  const browserId = () => createHash('sha256').update(connection.endpoint).digest('hex');
  async function targetFor(job) {
    await ready();
    if (job.browserId !== browserId()) throw new Error('Research browser session changed. Open the article again.');
    const targets = (await connection.send('Target.getTargets')).targetInfos;
    const target = targets.find(item => item.type === 'page' && item.targetId === job.targetId);
    if (!target) throw new Error('Research article tab was closed. Open the article again.');
    return target;
  }
  async function open(doi) {
    await ready();
    // Create through Chrome so the actual tab ID is returned, without the tabs permission.
    const marker = 'about:blank#in-stitution-' + randomUUID();
    const value = await connection.evaluate(control.sessionId, `(async()=>{const tab=await chrome.tabs.create({url:${JSON.stringify(marker)},active:false});return {tabId:tab.id}})()`);
    const target = (await connection.send('Target.getTargets')).targetInfos.find(item => item.url === marker);
    if (!target) throw new Error('Research article tab could not be identified.');
    await connection.evaluate(control.sessionId, `chrome.tabs.update(${value.tabId},{url:${JSON.stringify('https://doi.org/' + doi)}}).then(()=>true)`);
    return { ...value, targetId: target.targetId, browserId: browserId(), doi };
  }
  async function inspect(job) {
    const target = await targetFor(job);
    const state = await command('state', job.tabId);
    if (!state.ok) return { status: 'setup_required' };
    let article = { matches: false, challenge: false };
    if (state.researchPage && target) {
      const { sessionId } = await connection.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
      try {
        article = await connection.evaluate(sessionId, `(${articleSnapshot.toString()})(${JSON.stringify(job.doi.toLowerCase())})`);
      } finally { await connection.send('Target.detachFromTarget', { sessionId }); }
    }
    const phase = state.flow?.phase;
    const status = state.institution.id === 'unconfigured' ? 'setup_required' : state.flow?.userStopped ? 'stopped' : article.challenge || phase === 'manual' ? 'needs_user' : state.flow?.active ? 'waiting_for_login' : state.researchPage && article.matches && ['returned', 'access-present'].includes(phase) ? 'ready_for_capture' : 'needs_user';
    return { status, institution: state.institution, provider: state.provider, phase: phase || null, targetId: target?.targetId || null };
  }
  async function start(job) {
    await targetFor(job);
    const state = await command('state', job.tabId);
    if (state.flow?.active || ['returned', 'access-present'].includes(state.flow?.phase)) return inspect(job);
    if (!state.supported) return { status: 'waiting_for_page' };
    const reply = await command('start', job.tabId);
    return reply.ok ? inspect(job) : { status: 'setup_required' };
  }
  return { open, start, inspect, async stop(job) { await targetFor(job); await command('stop', job.tabId); return { status: 'stopped' }; }, async captureContext(job) { const state = await inspect(job); return state.status === 'ready_for_capture' ? { endpoint: connection.endpoint, targetId: state.targetId } : null; }, async close() { if (connection) { if (control) await connection.send('Target.closeTarget', { targetId: control.targetId }).catch(() => {}); connection.close(); } connection = null; control = null; } };
}
module.exports = { localEndpoint, resolveEndpoint, connectBrowser, createBrowserCoordinator, articleSnapshot };
