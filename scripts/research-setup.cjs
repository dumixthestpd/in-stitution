const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { writeJson, readJson } = require('../mcp/retrieval.cjs');
const directory = path.resolve(process.env.INSTITUTION_RESEARCH_DIR || path.join(os.homedir(), '.in-stitution/research'));
const revision = '7a233a4df767c7fe64f03491ef1b6abe84d08c34';
fs.mkdirSync(directory, { recursive: true });
const environment = path.join(directory, 'venv');
const python = process.env.INSTITUTION_INSTSCI_PYTHON || path.join(environment, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true });
  if (result.error || result.status !== 0) throw new Error('Research setup failed. Install uv and check network access, then retry.');
}
if (!process.env.INSTITUTION_INSTSCI_PYTHON) {
  if (!fs.existsSync(python)) run('uv', ['venv', '--python', '3.11', environment]);
  run('uv', ['pip', 'install', '--python', python, `git+https://github.com/Rimagination/instsci.git@${revision}`, 'playwright==1.65.3']);
}
const probe = spawnSync(python, [path.join(__dirname, '../mcp/instsci_bridge.py')], { input: JSON.stringify({ operation: 'probe' }), encoding: 'utf8', windowsHide: true });
if (probe.status !== 0 || !probe.stdout.includes(revision)) throw new Error('Research setup needs the pinned InstSci revision. See docs/research-coordinator.md.');
writeJson(path.join(directory, 'config.json'), { ...readJson(path.join(directory, 'config.json'), {}), python: path.resolve(python) });
const mcpConfig = { mcpServers: { 'in-stitution-research': { command: process.execPath, args: [path.resolve(__dirname, '../mcp/research-server.cjs')], env: { INSTITUTION_RESEARCH_DIR: directory } } } };
writeJson(path.join(directory, 'mcp.json'), mcpConfig);
console.log(`Research coordinator ready. MCP configuration: ${path.join(directory, 'mcp.json')}`);
console.log('Load in-stitution 0.13.0+, configure your institution pack and enable browser debugging. See docs/research-coordinator.md.');
