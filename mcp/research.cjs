const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { createBrowserCoordinator } = require('./browser.cjs');
const { createInstSciClient, createRetrievalGate, readJson, writeJson } = require('./retrieval.cjs');
const { createMetadataClient } = require('./metadata.cjs');
const tools = [
  ['research_search', 'Search through InstSci; fall back to public Crossref metadata if its search is unavailable. No downloads.', { query: { type: 'string', minLength: 2, maxLength: 500 }, limit: { type: 'integer', minimum: 1, maximum: 20 } }, ['query'], true],
  ['research_open', 'Open one DOI in the institution-enabled browser and start sign-in. Returns a paused state for setup, login or human verification. No downloads.', { doi: { type: 'string', maxLength: 300 } }, ['doi'], false],
  ['research_status', 'Inspect only the coordinator-created article tab. A completed login is not proof of subscription access.', { doi: { type: 'string', maxLength: 300 } }, ['doi'], true],
  ['research_retrieve', 'Retrieve one article through InstSci OA discovery or native capture in the same institution-enabled browser. Downloads serialize across processes with a persistent minimum 30-second interval after every attempt. A retry or resume must use this tool. No batches or automatic retries.', { doi: { type: 'string', maxLength: 300 }, access: { type: 'string', enum: ['auto', 'institutional'], default: 'auto' } }, ['doi'], false],
  ['research_read', 'Read a bounded text chunk from a previously retrieved article. No download or network request.', { doi: { type: 'string', maxLength: 300 }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 12000 } }, ['doi'], true],
  ['research_stop', 'Stop the coordinator retrieval process and institutional sign-in for its article. Does not close the browser.', { doi: { type: 'string', maxLength: 300 } }, ['doi'], false]
].map(([name, description, properties, required, readOnlyHint]) => ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, annotations: { readOnlyHint, destructiveHint: false, openWorldHint: !['research_read', 'research_status'].includes(name) } }));
function doiValue(value) {
  if (typeof value !== 'string' || value.length > 300 || !/^10\.\d{4,9}\/[^\s?#]+$/.test(value)) throw new Error('Research requires one DOI, not a URL or shell command.');
  return value;
}
function createResearchCoordinator(options = {}) {
  const directory = path.resolve(options.directory || process.env.INSTITUTION_RESEARCH_DIR || path.join(os.homedir(), '.in-stitution/research'));
  const config = readJson(path.join(directory, 'config.json'), {});
  const client = options.client || createInstSciClient({ directory, python: process.env.INSTITUTION_INSTSCI_PYTHON || config.python });
  const browser = options.browser || createBrowserCoordinator({ endpoint: process.env.INSTITUTION_BROWSER_ENDPOINT || config.endpoint, extensionId: process.env.INSTITUTION_EXTENSION_ID || config.extensionId });
  const metadata = options.metadata || createMetadataClient();
  const gate = options.gate || createRetrievalGate(directory);
  const controllers = new Map();
  const key = doi => createHash('sha256').update(doi.toLowerCase()).digest('hex');
  const jobFile = doi => path.join(directory, 'jobs', key(doi) + '.json');
  const cancelFile = doi => path.join(directory, 'jobs', key(doi) + '.cancel');
  const paperFile = doi => path.join(directory, 'articles', key(doi), 'paper.json');
  async function open(doi, signal) {
    const lockFile = jobFile(doi) + '.lock';
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    let descriptor;
    try { descriptor = fs.openSync(lockFile, 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') return { status: 'busy', doi, reason: 'article_navigation_pending' }; throw error; }
    try {
      fs.writeFileSync(descriptor, JSON.stringify({ pid: process.pid }));
      if (fs.existsSync(cancelFile(doi))) fs.unlinkSync(cancelFile(doi));
      return await openOwned(doi, signal);
    } finally { fs.closeSync(descriptor); fs.unlinkSync(lockFile); }
  }
  async function openOwned(doi, signal) {
    let job = readJson(jobFile(doi));
    if (job && !job.stopped) {
      try { const state = await browser.inspect(job); if (state.status !== 'stopped') return { doi, ...await browser.start(job) }; }
      catch { /* Explicit open may replace a closed tab or old browser session. */ }
    }
    job = await browser.open(doi);
    if (signal?.aborted || fs.existsSync(cancelFile(doi))) {
      writeJson(jobFile(doi), { ...job, stopped: true });
      await browser.stop(job).catch(() => {});
      return { status: 'stopped', doi };
    }
    writeJson(jobFile(doi), job);
    let state;
    for (let attempt = 0; attempt < 20; attempt++) {
      if (signal?.aborted || fs.existsSync(cancelFile(doi))) return { status: 'stopped', doi };
      state = await browser.start(job);
      if (state.status !== 'waiting_for_page') break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return { doi, ...state };
  }
  async function status(doi) {
    const job = readJson(jobFile(doi));
    if (job?.stopped || fs.existsSync(cancelFile(doi))) return { status: 'stopped', doi };
    if (!job) return { status: 'not_open', doi };
    return { doi, ...await browser.inspect(job) };
  }
  async function retrieve(doi, access, signal) {
    if (readJson(jobFile(doi))?.stopped || fs.existsSync(cancelFile(doi))) return { status: 'stopped', doi, nextAction: 'Call research_open explicitly to resume.' };
    const cached = readJson(paperFile(doi));
    if (cached && cached.doi?.toLowerCase() === doi.toLowerCase() && cached.full_text?.length >= 1000) return { status: 'retrieved', cached: true, doi, title: cached.title, textLength: cached.full_text.length, excerpt: cached.full_text.slice(0,12000), pdfPath: cached.pdf_path || null };
    let context;
    if (access === 'institutional') {
      const job = readJson(jobFile(doi));
      if (!job) return { status: 'not_open', nextAction: 'Call research_open first.' };
      context = await browser.captureContext(job);
      if (!context) return status(doi);
    }
    return gate(async () => {
      const controller = new AbortController();
      controllers.set(key(doi), controller);
      try {
        if (signal?.aborted) throw new Error('Research retrieval stopped.');
        const result = await client.call(context ? 'browser_capture' : 'open_access', { doi, ...context }, controller.signal);
        if (controller.signal.aborted) return { status: 'stopped', doi };
        if (result.status === 'institution_required') {
          try { return { ...await open(doi, controller.signal), nextAction: 'After login completes, call research_retrieve with access=institutional. Cooldown still applies.' }; }
          catch { return { status: 'institution_required', doi, nextAction: 'Enable browser debugging, load in-stitution 0.13.0+, configure the institution pack, then call research_open.' }; }
        }
        return result;
      } finally { controllers.delete(key(doi)); }
    });
  }
  async function dispatch(name, args, signal) {
    const tool = tools.find(item => item.name === name);
    if (!tool || !args || Object.keys(args).some(item => !Object.hasOwn(tool.inputSchema.properties, item))) throw new Error('Research arguments are invalid.');
    if (name === 'research_search') {
      if (typeof args.query !== 'string' || args.query.trim().length < 2 || args.query.length > 500 || !Number.isInteger(args.limit ?? 5) || (args.limit ?? 5) < 1 || (args.limit ?? 5) > 20) throw new Error('Research search needs a query and a limit from 1 to 20.');
      try { const result = await client.call('search', args, signal); if (result.articles?.length) return result; } catch { if (signal?.aborted) throw new Error('Research search stopped.'); }
      return { ...await metadata.search(args), fallback: 'InstSci search unavailable or empty; used Crossref.' };
    }
    const doi = doiValue(args.doi);
    if (name === 'research_open') return open(doi, signal);
    if (name === 'research_status') return status(doi);
    if (name === 'research_stop') {
      const job = readJson(jobFile(doi));
      writeJson(cancelFile(doi), { stopped: true });
      writeJson(jobFile(doi), { ...job, doi, stopped: true });
      controllers.get(key(doi))?.abort();
      if (job?.tabId !== undefined) await browser.stop(job).catch(() => {});
      return { status: 'stopped' };
    }
    if (name === 'research_retrieve') {
      if (!['auto', 'institutional'].includes(args.access || 'auto')) throw new Error('Research access must be auto or institutional.');
      return retrieve(doi, args.access || 'auto', signal);
    }
    const offset = args.offset ?? 0; const limit = args.limit ?? 12000;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 12000) throw new Error('Research text offsets and limits are invalid.');
    const paper = readJson(paperFile(doi));
    if (!paper || paper.doi?.toLowerCase() !== doi.toLowerCase()) return { status: 'not_retrieved', doi };
    return { status: 'retrieved', doi, title: paper.title, offset, text: paper.full_text.slice(offset, offset + limit), textLength: paper.full_text.length, nextOffset: offset + limit < paper.full_text.length ? offset + limit : null };
  }
  async function call(name, args, signal) {
    const abort = () => { if (args?.doi && name !== 'research_stop') void dispatch('research_stop', { doi: args.doi }).catch(() => {}); };
    if (signal?.aborted) throw new Error('Research operation stopped.');
    signal?.addEventListener('abort', abort, { once: true });
    try { return await dispatch(name, args, signal); }
    finally { signal?.removeEventListener('abort', abort); }
  }
  return { tools, call, async close() { for (const controller of controllers.values()) controller.abort(); await browser.close(); } };
}
module.exports = { tools, doiValue, createResearchCoordinator };
