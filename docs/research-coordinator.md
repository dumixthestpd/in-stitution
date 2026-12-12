# InstSci research coordinator

The optional local coordinator combines InstSci search/OA retrieval with in-stitution's installed institution packs. The original `mcp/server.cjs` remains a metadata-only service. Use `mcp/research-server.cjs` to enable the additional research tools.

## Setup

1. Load in-stitution **0.13.0+** in Chrome and install/configure your institution pack normally. Existing API 2 packs remain compatible; no university account is configured in this coordinator.
2. Install Node.js 22+, Git and [uv](https://docs.astral.sh/uv/getting-started/installation/), then run `npm run research:setup` from this source checkout. Setup creates a separate Python environment; it does not change an existing InstSci installation.
3. Add the generated `mcp.json` entry to your agent's MCP configuration. Setup prints its location. Keep this checkout and its environment in place.
4. In the browser containing your extension, enable remote debugging at `chrome://inspect/#remote-debugging`. Allow the browser's connection prompt. The coordinator can read Chrome's default-profile `DevToolsActivePort` file; it does not copy your profile or restart Chrome.

For a separately launched debugging profile, set `endpoint` in the generated `config.json` to its loopback WebSocket browser endpoint, or `http://127.0.0.1:9222` when HTTP discovery is available. The extension and institution pack must be installed **in that same profile**. No device proxy change is needed.

Chrome can display a native debugging authorization dialog outside the tab. Approve the requested trusted connection within the coordinator's 30-second handshake window. If it times out, dismiss the expired request and retry once after checking the browser; do not keep creating pending connections. A running server or open port alone does not establish authorization.

If the extension's worker is asleep and cannot be discovered, add its `extensionId` from Chrome's extension Details to `config.json`. Configuration keys are `python`, `endpoint` and `extensionId`; none accepts university credentials. Environment overrides are `INSTITUTION_INSTSCI_PYTHON`, `INSTITUTION_BROWSER_ENDPOINT`, `INSTITUTION_EXTENSION_ID` and `INSTITUTION_RESEARCH_DIR`.

The default state/configuration directory is `~/.in-stitution/research`. Choose a different local directory through `INSTITUTION_RESEARCH_DIR` before running setup if desired. Every cooperating agent/process must use **the same state directory** for shared download scheduling.

## Agent workflow

| Tool | Behavior |
| --- | --- |
| `research_search({query, limit})` | InstSci/Semantic Scholar metadata search; falls back to Crossref when unavailable or empty |
| `research_retrieve({doi})` | One OA retrieval attempt through InstSci; on a miss, opens institutional sign-in and returns a paused state |
| `research_open({doi})` | Opens the DOI and starts the extension's existing sign-in flow; no download |
| `research_status({doi})` | Checks only that coordinator-created tab and a small public flow snapshot |
| `research_retrieve({doi, access:"institutional"})` | After login returns to the matching article, uses InstSci capture in that same browser |
| `research_read({doi, offset, limit})` | Reads a saved text chunk, at most 12,000 characters; no network request |
| `research_stop({doi})` | Cancels this process's retrieval and stops the article's sign-in flow |

The coordinator server also retains Crossref lookup and read-only Zotero library search from the original MCP service. It never adds or modifies Zotero/EndNote records; native reference managers retain capture, collections and library writes. Retrieved files are local research artifacts, not automatically imported references.

Stop and inspect `needs_user`, `setup_required`, `waiting_for_login` and `capture_unavailable` results. After human verification, check status again; when it reports `ready_for_capture`, explicitly request institutional retrieval. A publisher return alone does **not** prove entitlement. Successful capture requires upstream PDF-byte checks, article identity checks and extracted text. A stopped task requires an explicit `research_open` to resume.

## Download scheduling and recovery

All coordinator retrievals, including OA, institutional capture and explicit retries, share an exclusive filesystem lock. The persistent clock reserves an attempt before work and enforces at least **30 seconds after completion or failure** before another article attempt. Concurrent processes return `busy`; early retries return `cooldown` with `retryAfterMs`. Cached reads do not download and need no delay. InstSci's internal candidate discovery remains part of one article attempt; there is no batch or automatic job retry endpoint.

Agents must use `research_retrieve` for every retrieval. Separate InstSci CLI/MCP downloads and unrelated native/manual downloads are outside this scheduler; do not run those concurrently as an agent workaround. These controls coordinate this integration, not arbitrary applications on the device.

A crashed process leaves `retrieval.lock` and fails closed. Check both its recorded coordinator PID and helper PID, and verify that no retrieval is still running before removing a stale lock. Preserve `retrieval.json` so the next attempt observes the existing clock. Do not remove a live lock or edit the clock to bypass a cooldown. Stop persists a cancellation marker shared with other coordinator processes; running helpers observe it and stop. MCP cancellation notifications also stop the corresponding task. A per-article navigation lock prevents simultaneous opens; inspect its recorded PID before clearing a stale navigation lock.

## Browser and credential boundaries

The extension's internal `research.html` page accepts only sign-in start, status and stop. It returns institution/provider names and flow phases, excluding accounts, profiles, settings and private pack configuration. There is no external web origin, listening HTTP bridge, native-messaging permission or credential-export tool.

CDP grants broad control of the browser; enable it only for trusted local agents. The coordinator restricts endpoints to loopback, binds jobs to the browser instance and target it created, and reads citation metadata/challenge markers rather than login fields. It preserves the browser, account settings and proxy configuration when detaching.

Institutional transport performs bounded, same-origin HTTPS requests inside Chrome with its existing session. InstSci owns candidate discovery, PDF validation and text extraction. Cross-origin or stateful routes that cannot complete safely pause for native/manual capture. The adapter disables upstream HTTP cookie-copy transport, login automation and raw HTML/URL diagnostics, and uses Playwright's `no_defaults` attachment to preserve browser preferences. CAPTCHA/MFA remain human steps.

## Compatibility and attribution

This adapter imports [Rimagination/instsci](https://github.com/Rimagination/instsci) (MIT) at revision `7a233a4df767c7fe64f03491ef1b6abe84d08c34`; maintain its attribution when redistributing adaptations. It reuses the [OA pipeline](https://github.com/Rimagination/instsci/blob/7a233a4df767c7fe64f03491ef1b6abe84d08c34/instsci/fetcher.py), publisher profiles, native PDF capture and extraction. No upstream repository is modified or vendored. These are private Python interfaces, so the adapter refuses another revision until compatibility is reviewed. Setup pins Playwright 1.65.3 for its `no_defaults` CDP support. Configure an MCP tool timeout of at least 240 seconds; the helper itself has a 180-second bound and cancellation support.

University algorithms remain in their independent packs. Shared coordination contains no university login URL, institution preset or credentials. No new browser binary is required: this adapter attaches to the Chrome session that already contains in-stitution, rather than starting InstSci's usual CloakBrowser runtime.

## Verification

Run `npm test` and `npm run check` for protocol, state/credential boundaries, scheduling and argument validation. After setup, set `INSTITUTION_INSTSCI_PYTHON` to that environment's Python executable and run `npm run test:research:browser` for the optional real Chromium + installed extension + real InstSci capture fixture.

The 2026-12-12 live OA check retrieved and extracted DOI `10.1371/journal.pone.0000308` (31,622 characters). InstSci/Semantic Scholar search returned no results during the live check; the coordinator's Crossref fallback succeeded. Existing-profile automatic institutional journeys also returned to matching Nature and IOP articles, followed by verified publisher PDF capture (65,178 and 48,352 extracted characters respectively). Existing CAS/IdP sessions were retained; these results do not establish a clean-session off-campus password exchange, every article's entitlement or automatic reference-manager import. The fake-account browser fixture separately verifies university handoff, same-session PDF capture, DOI matching, text reading, cooldown and Stop. Treat this as a developer preview.
