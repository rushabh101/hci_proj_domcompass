import { GEMINI_API_KEY, GEMINI_MODEL } from "./config.js";
import { buildRequest, parseResult } from "./gemini.js";
import { TaskSessions } from "./sessions.js";

const sessions = new TaskSessions(chrome.storage.session);

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !message?.type?.startsWith("COMPASS_")) return;
  handle(message, sender).then(result => respond({ ok: true, ...result }))
    .catch(error => respond({ ok: false, error: error.message }));
  return true;
});

async function handle(message, sender) {
  if (message.type === "COMPASS_BEGIN" && !sender.tab) {
    if (!Number.isInteger(message.tabId) || typeof message.task !== "string" || !message.task.trim() || message.task.length > 500) throw new Error("Invalid task.");
    return { session: await sessions.begin(message.tabId, message.task.trim()) };
  }
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId) || sender.frameId !== 0) throw new Error("Unsupported page context.");
  if (message.type === "COMPASS_GET_SESSION") return { session: await sessions.get(tabId) };
  if (message.type === "COMPASS_RESTART") {
    if (typeof message.task !== "string" || !message.task.trim() || message.task.length > 500) throw new Error("Invalid task.");
    const existing = await sessions.get(tabId);
    if (existing?.task === message.task.trim()) return { session: existing };
    return { session: await sessions.begin(tabId, message.task.trim()) };
  }
  if (message.type === "COMPASS_CANCEL") { await sessions.cancel(tabId, message.sessionId); return {}; }
  if (message.type === "COMPASS_STEP") {
    if (typeof message.actionId !== "string") throw new Error("Invalid navigation step.");
    return { stepsSinceConfirmation: await sessions.recordStep(tabId, message.sessionId, message.actionId) };
  }
  if (message.type === "COMPASS_CONFIRM_ARRIVAL") {
    if (typeof message.accepted !== "boolean" || !await sessions.confirm(tabId, message.sessionId, message.requestId, message.accepted)) throw new Error("This arrival check is out of date. Search again on the current page.");
    return {};
  }
  if (message.type !== "COMPASS_SEARCH" || typeof message.requestId !== "string") throw new Error("Invalid request.");
  const session = await sessions.claim(tabId, message.sessionId, message.requestId);
  const stepLimitReached = (session.stepsSinceConfirmation || 0) >= 3;
  let result;
  try { result = await search({ task: session.task, page: message.page }); }
  catch (error) {
    if (!stepLimitReached) throw error;
    // The mandatory check-in must still work if Gemini is unavailable.
    result = { matches: [], summary: error.message, verification: "Gemini is unavailable, but you can still confirm whether you have arrived." };
  }
  result = { ...result, requiresConfirmation: stepLimitReached || result.requiresConfirmation,
    stepLimitReached, stepsSinceConfirmation: session.stepsSinceConfirmation || 0 };
  if (stepLimitReached && !result.verification) result.verification = "You have taken at least three navigation steps. Have you reached your destination?";
  if (!await sessions.finish(tabId, session.id, message.requestId, result.requiresConfirmation)) throw new Error("Search superseded by a newer page or task.");
  return result;
}

chrome.tabs.onRemoved.addListener(tabId => { void sessions.remove(tabId).catch(console.error); });
chrome.webNavigation.onBeforeNavigate.addListener(details => {
  if (details.frameId === 0) void sessions.invalidate(details.tabId).catch(console.error);
});
async function resumeRoute(details) {
  if (details.frameId !== 0) return;
  try {
    await sessions.invalidate(details.tabId);
    const session = await sessions.get(details.tabId);
    if (session) await chrome.tabs.sendMessage(details.tabId, { type: "COMPASS_RESUME", session });
  } catch { /* The new document will request its session when ready. */ }
}
chrome.webNavigation.onHistoryStateUpdated.addListener(resumeRoute);
chrome.webNavigation.onReferenceFragmentUpdated.addListener(resumeRoute);

async function search({ task, page }) {
  if (!GEMINI_API_KEY || GEMINI_API_KEY === "YOUR_GEMINI_API_KEY_HERE") {
    throw new Error("Add your Gemini API key in config.js, then reload DOMCompass in chrome://extensions.");
  }
  if (typeof task !== "string" || !task.trim() || task.length > 500 || !Array.isArray(page?.elements) || page.elements.length > 1200) {
    throw new Error("Invalid task or page snapshot. Please reopen DOMCompass and try again.");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const requestBody = JSON.stringify(buildRequest(task.trim(), page));
    // Log the exact request body, never the authentication header or API key.
    console.groupCollapsed(`[DOMCompass] Gemini API request · ${GEMINI_MODEL}`);
    console.log("Model:", GEMINI_MODEL);
    console.log("Request body:", JSON.parse(requestBody));
    console.log("Request JSON:", requestBody);
    console.groupEnd();
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`, {
      method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
      body: requestBody
    });
    if (!response.ok) {
      const messages = { 400: "Gemini rejected the request. Check the model in config.js.", 401: "Gemini authentication failed. Check your API key.", 403: "Gemini access denied. Check your key and API access.", 404: "Gemini model unavailable. Update GEMINI_MODEL in config.js.", 429: "Gemini rate limit reached. Wait a moment and try again." };
      throw new Error(messages[response.status] || `Gemini is unavailable (HTTP ${response.status}). Please try again.`);
    }
    return parseResult(await response.json(), page.elements);
  } catch (error) {
    if (error.name === "AbortError") throw new Error("Gemini took too long. Please try again.");
    if (error instanceof TypeError) throw new Error("Could not reach Gemini. Check your internet connection.");
    throw error;
  } finally { clearTimeout(timeout); }
}
