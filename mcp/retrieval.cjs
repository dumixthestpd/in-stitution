const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const ARTICLE_INTERVAL_MS = 30000;
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(temporary, file);
}
function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error('Research state is unreadable. Inspect the local state before resuming.'); }
}
function createRetrievalGate(directory, { now = Date.now } = {}) {
  fs.mkdirSync(directory, { recursive: true });
  const lockFile = path.join(directory, 'retrieval.lock');
  const stateFile = path.join(directory, 'retrieval.json');
  return async work => {
    let descriptor;
    let release = true;
    try { descriptor = fs.openSync(lockFile, 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') return { status: 'busy', message: 'Another article retrieval is running, or a stopped process left a lock. Do not start another download path.' }; throw error; }
    try {
      fs.writeFileSync(descriptor, JSON.stringify({ pid: process.pid, startedAt: now() }));
      const state = readJson(stateFile, { nextAllowedAt: 0 });
      if (!Number.isFinite(state.nextAllowedAt) || state.nextAllowedAt < 0) throw new Error('Research retrieval clock state is invalid.');
      if (state.nextAllowedAt > now()) return { status: 'cooldown', retryAfterMs: state.nextAllowedAt - now() };
      // Reserve before work, including failures. Keep the exclusive lock for the
      // whole request; finally extends the floor to 30 seconds after completion.
      writeJson(stateFile, { nextAllowedAt: now() + ARTICLE_INTERVAL_MS });
      release = false;
      try { return await work(); }
      finally { writeJson(stateFile, { nextAllowedAt: now() + ARTICLE_INTERVAL_MS }); release = true; }
    } finally { fs.closeSync(descriptor); if (release) fs.unlinkSync(lockFile); }
  };
}
function createInstSciClient({ python, directory, timeoutMs = 180000, spawnImpl = spawn } = {}) {
  const call = (operation, args = {}, signal) => new Promise((resolve, reject) => {
    if (!python) { reject(new Error('Research InstSci is not configured. Run npm run research:setup.')); return; }
    const child = spawnImpl(python, [path.join(__dirname, 'instsci_bridge.py')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    if (['open_access', 'browser_capture'].includes(operation) && child.pid) {
      const lockFile = path.join(directory, 'retrieval.lock');
      try {
        const owner = readJson(lockFile);
        if (!owner || owner.pid !== process.pid) throw new Error('Missing retrieval owner');
        fs.writeFileSync(lockFile, JSON.stringify({ ...owner, helperPid: child.pid }), { mode: 0o600 });
      } catch { child.kill(); reject(new Error('Research retrieval requires the coordinator scheduling lock.')); return; }
    }
    let output = ''; let size = 0;
    const finish = error => { clearTimeout(timer); clearInterval(cancellationPoll); signal?.removeEventListener('abort', abort); if (error) reject(error); };
    const abort = () => { child.kill(); finish(new Error('Research retrieval stopped.')); };
    const timer = setTimeout(() => { child.kill(); finish(new Error('Research InstSci timed out. No automatic retry was started.')); }, timeoutMs);
    const cancellationPoll = ['open_access', 'browser_capture'].includes(operation) ? setInterval(() => {
      const key = createHash('sha256').update(args.doi.toLowerCase()).digest('hex');
      if (fs.existsSync(path.join(directory, 'jobs', key + '.cancel'))) abort();
    }, 200) : null;
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 16 * 1024 * 1024) { child.kill(); finish(new Error('Research InstSci response exceeded its limit.')); }
      else output += chunk;
    });
    child.stderr.on('data', () => {}); // Never relay upstream diagnostics or browser URLs.
    child.on('error', () => finish(new Error('Research InstSci could not start. Run npm run research:setup.')));
    child.on('close', code => {
      finish();
      if (code !== 0) { reject(new Error('Research InstSci failed. No automatic retry was started.')); return; }
      try { const value = JSON.parse(output); if (value.error) reject(new Error('Research InstSci operation failed. Check installation and network access.')); else resolve(value); }
      catch { reject(new Error('Research InstSci returned an invalid response.')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ operation, directory, ...args }));
  });
  return { call };
}
module.exports = { ARTICLE_INTERVAL_MS, createRetrievalGate, createInstSciClient, readJson, writeJson };
