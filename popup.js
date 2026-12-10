const task = document.querySelector("#task");
const status = document.querySelector("#status");
const find = document.querySelector("#find");
document.querySelectorAll("[data-task]").forEach(button => button.addEventListener("click", () => {
  task.value = button.dataset.task;
  document.querySelectorAll("[data-task]").forEach(item => item.setAttribute("aria-pressed", String(item === button)));
  task.focus();
}));
document.querySelector("#task-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!task.value.trim()) { task.focus(); return; }
  find.disabled = true;
  status.className = "";
  status.textContent = "Opening your compass on this page…";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !/^https?:\/\//.test(tab.url || "")) throw new Error("Open a regular website first. Chrome internal pages and PDFs are not supported.");
    try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }); }
    catch { throw new Error("This page does not allow extensions. Try another website."); }
    const result = await chrome.runtime.sendMessage({ type: "COMPASS_BEGIN", tabId: tab.id, task: task.value.trim() });
    if (!result?.ok) throw new Error(result?.error || "Could not start your task.");
    await chrome.tabs.sendMessage(tab.id, { type: "COMPASS_START", session: result.session });
    window.close();
  } catch (error) { status.className = "error"; status.textContent = error.message; }
  finally { find.disabled = false; }
});
