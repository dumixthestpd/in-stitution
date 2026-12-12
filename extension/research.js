"use strict";
(() => {
  let currentTab;
  const types = { start: "flow:start", state: "popup:state", stop: "flow:stop" };
  const command = async (operation, tabId) => {
    if (!Object.hasOwn(types, operation) || !Number.isSafeInteger(tabId) || tabId < 0) throw new Error("Invalid research command.");
    const reply = await chrome.runtime.sendMessage({ type: types[operation], tabId });
    if (!reply.ok) return { ok: false, error: "Open the extension and check your institution setup or reload the article." };
    currentTab = tabId;
    document.querySelector("#stop").disabled = operation === "stop";
    document.querySelector("#status").textContent = operation === "stop" ? "Sign-in stopped." : reply.flow?.phase || "Research task connected.";
    return reply;
  };
  globalThis.researchBridge = Object.freeze({ version: 1, command });
  document.querySelector("#stop").addEventListener("click", () => { if (currentTab !== undefined) void command("stop", currentTab); });
})();
