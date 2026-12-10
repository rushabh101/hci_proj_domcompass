(() => {
  if (globalThis.__domCompassInstalled) return;
  globalThis.__domCompassInstalled = true;

  let host, shadow, ui, current = null, matches = [], index = 0, generation = 0;
  let elements = new Map(), records = new Map(), snapshotId = 0, previousFocus = null;
  let activeSession = null, following = false, lastRunKey = "", refreshTimer, inspectTimer;
  let knownMenus = new Set(), beforeInteraction = null;
  let pendingArrival = null;
  let activationInFlight = false;
  const pageRoots = new Set([document]);
  const interactive = 'a[href],button,[role="menuitem"],[role="option"],[role="button"],[role="combobox"],input,select,summary';
  const menuObserver = new MutationObserver(changes => {
    if (!following || changes.every(change => change.target === host)) return;
    if (!inspectTimer) inspectTimer = setTimeout(() => { inspectTimer = null; inspectMenus(); }, 250);
  });
  const selector = 'a[href],div:has(a[href]),button,input:not([type="hidden"]),select,textarea,[role],h1,h2,h3,h4,h5,h6,p,li,td,th,label,summary,section,article,nav,main,[tabindex]';
  const normalize = (text, limit = 220) => String(text || "").replace(/\s+/g, " ").trim().slice(0, limit);
  const editable = element => element instanceof Element && (element.matches('textarea,select,input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="image"])') || element.isContentEditable);

  function visible(element) {
    if (!element?.isConnected || element.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    if (element.checkVisibility && !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  }

  function renderedText(element, limit = 220) {
    if (!element) return "";
    const parts = [];
    let length = 0;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          return node.matches('input,textarea,select,script,style,noscript,[contenteditable]:not([contenteditable="false"])') || !visible(node)
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let node;
    while (length < limit && (node = walker.nextNode())) {
      const text = normalize(node.textContent, limit);
      if (text) { parts.push(text); length += text.length; }
    }
    return normalize(parts.join(" "), limit);
  }

  function snapshot(menuElements = new Set()) {
    elements = new Map();
    records = new Map();
    const candidates = [];
    let budget = 0;
    const visited = new Set();
    snapshotId++;
    function visit(root, includeRoot = false) {
      // Open shadow roots are included; closed roots and embedded frames are inaccessible.
      for (const element of [...(includeRoot ? [root] : []), ...root.querySelectorAll("*")]) {
        if (visited.has(element) || element === host || candidates.length >= 1000 || budget >= 180000) continue;
        visited.add(element);
        if (element.shadowRoot && visible(element)) {
          pageRoots.add(element.shadowRoot);
          visit(element.shadowRoot);
        }
        if (!element.matches(selector) || !visible(element) || element.closest('[contenteditable]:not([contenteditable="false"])')) continue;
        const tag = element.tagName.toLowerCase();
        // Never read form values; text comes from rendered text or control labels.
        const control = element.matches("input,textarea,select");
        const linkContainer = element.matches("div:has(a[href])");
        const text = control ? "" : renderedText(element);
        const labelledBy = (element.getAttribute("aria-labelledby") || "").split(/\s+/).map(id => {
          const label = element.getRootNode().getElementById?.(id);
          return label && visible(label) ? renderedText(label) : "";
        }).join(" ");
        const label = normalize(element.getAttribute("aria-label") || labelledBy || (element.labels ? Array.from(element.labels).filter(visible).map(l => renderedText(l)).join(" ") : "") || element.getAttribute("alt") || element.getAttribute("title") || element.getAttribute("placeholder"));
        if (!text && !label && !control && !linkContainer) continue;
        const id = `s${snapshotId}-e${candidates.length}`;
        const item = { id, tag, role: normalize(element.getAttribute("role"), 40), text, label };
        if (control) item.inputType = element.getAttribute("type") || tag;
        if (element.tagName === "SELECT") item.options = Array.from(element.options).filter(option => !option.hidden && !option.disabled).slice(0, 80).map(option => normalize(option.label));
        if (element.hasAttribute("aria-expanded")) item.expanded = element.getAttribute("aria-expanded") === "true";
        if (element.hasAttribute("aria-haspopup")) item.hasPopup = normalize(element.getAttribute("aria-haspopup"), 30);
        if ([...menuElements].some(menu => menu === element || menu.contains(element))) item.inOpenedMenu = true;
        if (linkContainer) item.containsLinks = true;
        const parent = element.parentElement;
        const heading = parent?.closest("section,article,nav,main")?.querySelector("h1,h2,h3");
        item.context = heading && visible(heading) ? renderedText(heading, 100) : "";
        budget += JSON.stringify(item).length;
        candidates.push(item);
        elements.set(id, element);
        records.set(id, item);
      }
    }
    // Newly opened menu items get priority in the bounded snapshot.
    for (const element of menuElements) if (visible(element)) visit(element, true);
    visit(document.body);
    return { title: normalize(document.title), origin: location.origin, path: location.pathname, event: menuElements.size ? "dropdown-opened" : "page-search", elements: candidates, truncated: candidates.length >= 1000 || budget >= 180000 };
  }

  function allElements(query) {
    return [...pageRoots].flatMap(root => [...root.querySelectorAll(query)]);
  }
  function openMenus() {
    const menus = new Set(allElements('[role="menu"],[role="listbox"],details[open],[popover]:popover-open').filter(visible));
    for (const trigger of allElements('[aria-expanded="true"]').filter(visible)) {
      menus.add(trigger);
      for (const id of (trigger.getAttribute("aria-controls") || "").split(/\s+/)) {
        const menu = trigger.getRootNode().getElementById?.(id);
        if (menu && visible(menu)) menus.add(menu);
      }
    }
    return menus;
  }
  function watchMenus() {
    menuObserver.disconnect();
    for (const root of pageRoots) menuObserver.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-expanded", "aria-hidden", "hidden", "open", "class", "style"] });
    knownMenus = openMenus();
  }
  function inspectMenus() {
    if (!following || !activeSession || !host?.isConnected) return;
    const now = openMenus();
    const opened = new Set([...now].filter(menu => !knownMenus.has(menu) && !menu.matches('[aria-expanded="true"]:not([role="menu"]):not([role="listbox"]):not(details)')));
    knownMenus = now;
    if (beforeInteraction) {
      for (const element of allElements(interactive)) {
        if (visible(element) && !beforeInteraction.has(element)) opened.add(element);
      }
    }
    if (!opened.size) return;
    beforeInteraction = null;
    clearTimeout(refreshTimer);
    // start() invalidates older responses before they can refocus the old trigger.
    void start(activeSession, opened);
  }
  function rememberInteraction(event) {
    if (!following || !activeSession || event.composedPath().includes(host)) return;
    const target = event.composedPath()[0];
    // The native select popup belongs to the browser; preserve native keyboard focus.
    if (target instanceof Element && target.closest("select")) return;
    if (target instanceof Element && target.closest(interactive)) {
      beforeInteraction = new Set(allElements(interactive).filter(visible));
      setTimeout(inspectMenus, 350);
      setTimeout(() => { beforeInteraction = null; }, 2000);
    }
  }
  function settledPage() {
    return new Promise(resolve => {
      let quiet;
      const observer = new MutationObserver(() => { clearTimeout(quiet); quiet = setTimeout(done, 550); });
      const maximum = setTimeout(done, 2500);
      function done() { clearTimeout(quiet); clearTimeout(maximum); observer.disconnect(); resolve(); }
      observer.observe(document.documentElement, { childList: true, subtree: true });
      quiet = setTimeout(done, 550);
    });
  }
  async function resume(session) {
    const key = `${session.id}:${location.href}`;
    if (lastRunKey === key) return;
    lastRunKey = key;
    activeSession = session;
    following = true;
    const token = ++generation;
    release();
    mount();
    shadow.querySelector(".task").textContent = session.task;
    shadow.querySelector(".controls").hidden = true;
    ui.retry.hidden = true;
    ui.count.textContent = "CHECKING NEW PAGE";
    ui.message.textContent = "Waiting for page content, then checking your destination…";
    await settledPage();
    if (token === generation) void start(session);
  }
  async function restartTask() {
    const token = ++generation;
    try {
      const result = await chrome.runtime.sendMessage({ type: "COMPASS_RESTART", task: shadow.querySelector(".task").textContent });
      if (!result?.ok) throw new Error(result?.error || "Could not restart this task.");
      if (token !== generation) {
        void chrome.runtime.sendMessage({ type: "COMPASS_CANCEL", sessionId: result.session.id }).catch(() => {});
        return;
      }
      void start(result.session);
    } catch (error) { if (token === generation) showError(error.message); }
  }

  function mount() {
    if (host?.isConnected) return;
    host = document.createElement("div");
    host.setAttribute("data-domcompass", "");
    host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;";
    shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>
      :host{all:initial;color-scheme:light}*{box-sizing:border-box}.ring{position:fixed;pointer-events:none;border:3px solid #2c9369;border-radius:7px;box-shadow:0 0 0 5px #54bc782b;display:none}
      .panel{position:fixed;bottom:24px;right:24px;width:min(380px,calc(100vw - 32px));max-height:65vh;overflow:auto;pointer-events:auto;background:#f8fbf8;border:1px solid #cfdfd4;border-radius:16px;box-shadow:0 12px 50px #123c302b;font:13px/1.5 system-ui,sans-serif;color:#193d30;padding:18px;text-align:left}
      header{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}strong{font-size:16px;letter-spacing:-.4px}button{font:inherit;cursor:pointer;background:#e9f1eb;color:#224e39;border:1px solid #cddfd3;border-radius:7px;padding:7px 11px}button:hover{background:#dbeadf}button:focus-visible{outline:3px solid #4c9772;outline-offset:2px}button:disabled{opacity:.4;cursor:default}.close{border:0;background:transparent;font-size:20px;padding:0 6px}.task{color:#6c8073;font-size:11px;margin-bottom:9px;overflow-wrap:anywhere}#message{margin:8px 0;overflow-wrap:anywhere}#count{font-size:10px;letter-spacing:1px;color:#438060;text-transform:uppercase}.controls{display:flex;gap:6px;margin-top:14px}#activate{margin-left:auto;background:#23694d;color:white}.hint{font-size:10px;color:#778c7c;margin:12px 0 0}.error{color:#9c332d}#retry{margin-top:10px}[hidden]{display:none!important}
      #selected{margin:12px 0;padding:12px;background:#eaf3ed;border:1px solid #ccdfd2;border-radius:9px;overflow-wrap:anywhere}.selected-heading{font-size:10px;letter-spacing:1px;text-transform:uppercase;color:#537460;margin-bottom:6px}#selectedTag{font:11px ui-monospace,monospace;color:#286348}#selectedLabel{display:block;font-weight:600;margin:5px 0}#selectedId{font:10px ui-monospace,monospace;color:#607d69}
    </style><div class="ring"></div><section class="panel" role="region" aria-label="DOMCompass navigation"><header><strong>✥ DOMCompass</strong><button class="close" aria-label="Close DOMCompass">×</button></header><div class="task"></div><div id="count"></div><div id="selected" role="status" aria-live="polite" aria-atomic="true" hidden><div class="selected-heading">Currently selected element</div><code id="selectedTag"></code><span id="selectedLabel"></span><div id="selectedId"></div></div><div id="message" role="status" aria-live="polite"></div><div class="controls" hidden><button id="prev" aria-label="Previous match">←</button><button id="next" aria-label="Next match">→</button><button id="activate">Proceed ↵</button></div><button id="retry" hidden>Search again</button><p class="hint">Alt + ← / → alternatives · Enter proceed · Esc close</p></section>`;
    shadow.innerHTML += `<style>
      #arrival{margin:12px 0;padding:12px;background:#eaf3ed;border:1px solid #ccdfd2;border-radius:9px}#arrival h2{font-size:16px;line-height:1.4;margin:0 0 8px}#arrivalEvidence{overflow-wrap:anywhere}#arrivalConfidence{font-size:11px;color:#526f5e}.arrival-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}#arrivalYes{background:#23694d;color:white}
    </style>`;
    shadow.querySelector(".controls").insertAdjacentHTML("beforebegin", `<section id="arrival" role="group" aria-labelledby="arrivalTitle" aria-describedby="arrivalEvidence arrivalConfidence" hidden><h2 id="arrivalTitle">Have you reached your destination?</h2><p id="arrivalConfidence"></p><p id="arrivalEvidence"></p><div class="arrival-actions"><button id="arrivalNo">No, keep searching</button><button id="arrivalYes">Yes, finish task</button></div></section>`);
    document.documentElement.append(host);
    ui = Object.fromEntries(["message", "count", "prev", "next", "activate", "retry", "selected", "selectedTag", "selectedLabel", "selectedId", "arrival", "arrivalConfidence", "arrivalEvidence", "arrivalYes", "arrivalNo"].map(id => [id, shadow.getElementById(id)]));
    shadow.querySelector(".close").addEventListener("click", dismiss);
    ui.prev.addEventListener("click", () => select(index - 1));
    ui.next.addEventListener("click", () => select(index + 1));
    ui.activate.addEventListener("click", activate);
    // Keep mouse clicks on our controls from blurring focus-sensitive menus.
    // Keyboard users can still tab to and activate the toolbar normally.
    shadow.addEventListener("mousedown", event => {
      if (event.button === 0 && event.target.closest?.("button")) event.preventDefault();
    });
    ui.retry.addEventListener("click", restartTask);
    ui.arrivalYes.addEventListener("click", () => { void decideArrival(true); });
    ui.arrivalNo.addEventListener("click", () => { void decideArrival(false); });
  }

  function askArrival(result, requestId) {
    following = false;
    menuObserver.disconnect();
    pendingArrival = { result, requestId, sessionId: activeSession.id, url: location.href };
    shadow.querySelector(".controls").hidden = true;
    ui.retry.hidden = true;
    ui.count.textContent = "AWAITING YOUR CONFIRMATION";
    ui.message.textContent = result.stepLimitReached ? "Please confirm whether you have arrived. Check-ins are enabled for every search after step three." : "Gemini thinks you have arrived. Please confirm before this task finishes.";
    ui.arrivalConfidence.textContent = result.stepLimitReached ? `You've taken ${result.stepsSinceConfirmation} Proceed actions in this task. Each search now asks for confirmation regardless of AI confidence.` : `Gemini confidence: ${Math.round(result.confidence * 100)}% · confirmation threshold: ${Math.round(result.confidenceThreshold * 100)}%. This is a model estimate.`;
    ui.arrivalEvidence.textContent = result.verification;
    ui.arrivalYes.disabled = ui.arrivalNo.disabled = false;
    ui.arrival.hidden = false;
  }
  async function decideArrival(accepted) {
    const pending = pendingArrival;
    if (!pending || ui.arrivalYes.disabled) return;
    const token = generation;
    ui.arrivalYes.disabled = ui.arrivalNo.disabled = true;
    try {
      if (pending.url !== location.href) throw new Error("The page changed. Search again to verify the current destination.");
      const response = await chrome.runtime.sendMessage({ type: "COMPASS_CONFIRM_ARRIVAL", sessionId: pending.sessionId, requestId: pending.requestId, accepted });
      if (token !== generation || pendingArrival !== pending) return;
      if (!response?.ok) throw new Error(response?.error || "Could not save your decision. Please try again.");
      ui.arrival.hidden = true;
      pendingArrival = null;
      ui.retry.hidden = false;
      if (accepted) {
        following = false;
        menuObserver.disconnect();
        ui.count.textContent = "DESTINATION CONFIRMED BY YOU";
        ui.message.textContent = pending.result.verification;
      } else {
        following = true;
        watchMenus();
        if (matches.some(match => visible(elements.get(match.id)))) {
          shadow.querySelector(".controls").hidden = false;
          select(0);
        } else { ui.count.textContent = "KEEP SEARCHING"; }
        ui.message.textContent = "Arrival not confirmed. Keep exploring, choose another match, or select Search again.";
      }
    } catch (error) {
      if (token === generation && pendingArrival === pending) ui.arrivalEvidence.textContent = error.message;
    } finally {
      if (token === generation) ui.arrivalYes.disabled = ui.arrivalNo.disabled = false;
    }
  }

  function selectedLink(element) {
    const enclosing = element.closest("a[href]");
    if (enclosing) return enclosing;
    const links = [...element.querySelectorAll("a[href]")].filter(visible);
    // A card containing several links has no unambiguous default destination.
    return links.length === 1 ? links[0] : null;
  }
  function rememberLink(element) {
    const link = selectedLink(element);
    if (!link || link.closest('[aria-disabled="true"],[inert]')) return null;
    try {
      const url = new URL(link.getAttribute("href"), link.baseURI);
      // Never use a disappeared node to execute javascript: or data: URLs.
      if (!["http:", "https:", "mailto:", "tel:"].includes(url.protocol)) return null;
      return { href: url.href, target: link.target === "_blank" ? "_blank" : "_self", sourcePage: location.href };
    } catch { return null; }
  }
  function openRememberedLink(link) {
    if (!link || link.sourcePage !== location.href) return false;
    // This URL came from the actual selected DOM link, never from Gemini.
    const anchor = document.createElement("a");
    anchor.href = link.href;
    anchor.target = link.target;
    anchor.rel = "noopener noreferrer";
    shadow.append(anchor);
    try { anchor.click(); } finally { anchor.remove(); }
    return true;
  }

  function release() {
    if (ui) ui.arrival.hidden = true;
    pendingArrival = null;
    if (current?.temporaryTabindex) current.element.removeAttribute("tabindex");
    current = null;
    if (ui) {
      ui.selected.hidden = true;
      ui.selectedTag.textContent = ui.selectedLabel.textContent = ui.selectedId.textContent = "";
    }
    if (shadow) shadow.querySelector(".ring").style.display = "none";
  }
  function dismiss() {
    generation++;
    following = false;
    menuObserver.disconnect();
    clearTimeout(refreshTimer);
    clearTimeout(inspectTimer);
    inspectTimer = null;
    beforeInteraction = null;
    if (activeSession) void chrome.runtime.sendMessage({ type: "COMPASS_CANCEL", sessionId: activeSession.id }).catch(() => {});
    activeSession = null;
    lastRunKey = "";
    release();
    host?.remove();
    matches = [];
    elements.clear();
    records.clear();
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  }
  function draw() {
    if (!current || !host?.isConnected) return;
    const ring = shadow.querySelector(".ring");
    if (!visible(current.element)) { ring.style.display = "none"; return; }
    const r = current.element.getBoundingClientRect();
    Object.assign(ring.style, { display: "block", top: `${r.top - 4}px`, left: `${r.left - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
  }
  function select(next) {
    release();
    matches = matches.filter(match => visible(elements.get(match.id)));
    if (!matches.length) { showError("These matches changed or disappeared. Search this page again."); return; }
    index = ((next % matches.length) + matches.length) % matches.length;
    const match = matches[index];
    const element = elements.get(match.id);
    const temporaryTabindex = !element.hasAttribute("tabindex") && !element.matches("a[href],button,input,select,textarea,summary");
    if (temporaryTabindex) element.setAttribute("tabindex", "-1");
    // Capture before focusing: some menus remove their items on focus changes.
    current = { element, temporaryTabindex, link: rememberLink(element) };
    element.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "center", inline: "nearest" });
    element.focus({ preventScroll: true });
    ui.count.textContent = `Match ${index + 1} of ${matches.length}`;
    const record = records.get(match.id);
    ui.selectedTag.textContent = `<${record.tag}>${record.role ? ` · role: ${record.role}` : ""}${record.inputType ? ` · type: ${record.inputType}` : ""}`;
    ui.selectedLabel.textContent = record.label || record.text || "Unlabeled element";
    ui.selectedId.textContent = `Snapshot ID: ${match.id}${element.id ? ` · DOM ID: ${normalize(element.id, 100)}` : ""}`;
    ui.selected.hidden = false;
    ui.message.textContent = match.reason;
    ui.prev.disabled = ui.next.disabled = matches.length === 1;
    ui.activate.textContent = editable(element) ? "Focus field ↵" : "Proceed ↵";
    draw();
  }
  async function activate() {
    if (pendingArrival || activationInFlight) return;
    const selection = current;
    const token = generation;
    const session = activeSession;
    if (!selection || !session) return;
    const element = selection.element;
    const usableLink = selection.link?.sourcePage === location.href;
    if (!visible(element) && !usableLink) { showError("This match is no longer available and has no saved hyperlink. Search again."); return; }
    if (element.matches(':disabled,[aria-disabled="true"]')) { ui.message.textContent = "This control is disabled. Choose another match."; return; }
    activationInFlight = true;
    try {
      // Persist before clicking a link, so a new document sees the updated count.
      const response = await chrome.runtime.sendMessage({ type: "COMPASS_STEP", sessionId: session.id, actionId: crypto.randomUUID() });
      if (token !== generation || current !== selection || pendingArrival) return;
      if (!response?.ok) throw new Error(response?.error || "Could not record this navigation step.");
      performActivation();
      if (response.stepsSinceConfirmation >= 3) {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => {
          // Navigation or a menu refresh will run the checkpoint on its own.
          if (token === generation && following && activeSession?.id === session.id) void start(activeSession);
        }, 600);
      }
    } catch (error) {
      if (token === generation) ui.message.textContent = error.message;
    } finally { activationInFlight = false; }
  }
  function performActivation() {
    const element = current?.element;
    if (!element || !visible(element)) {
      if (openRememberedLink(current?.link)) return;
      showError("This match is no longer available and has no saved hyperlink. Search again.");
      return;
    }
    if (element.matches(':disabled,[aria-disabled="true"]')) {
      ui.message.textContent = "This control is disabled. Choose another match.";
      return;
    }
    if (editable(element)) {
      element.focus({ preventScroll: true });
      ui.message.textContent = "Field focused. You can type or choose an option now.";
      return;
    }
    const link = selectedLink(element);
    if (link && visible(link)) { link.click(); return; }
    if (openRememberedLink(current?.link)) return;
    if (element.matches('a[href],button,summary,[role="button"],[role="link"],input[type="submit"],input[type="button"],input[type="reset"],input[type="checkbox"],input[type="radio"],input[type="image"]')) {
      // Exactly one user-confirmed activation; never click automatically on an AI response.
      // Do not focus first: blur/focus handlers can close a menu before click.
      element.click();
    } else {
      element.focus({ preventScroll: true });
      ui.message.textContent = "Content focused. Continue reading here, or explore another match.";
    }
  }
  function showError(message) {
    release();
    shadow.querySelector(".controls").hidden = true;
    ui.count.textContent = "";
    ui.message.className = "error";
    ui.message.textContent = message;
    ui.retry.hidden = false;
  }
  async function start(session, menuElements = new Set()) {
    const task = session.task;
    activeSession = session;
    following = true;
    lastRunKey = `${session.id}:${location.href}`;
    const token = ++generation;
    const requestId = crypto.randomUUID();
    const requestUrl = location.href;
    previousFocus = document.activeElement === host ? previousFocus : document.activeElement;
    release();
    matches = [];
    mount();
    shadow.querySelector(".task").textContent = task;
    shadow.querySelector(".controls").hidden = true;
    ui.retry.hidden = true;
    ui.message.className = "";
    ui.count.textContent = "READING THE PAGE";
    ui.message.textContent = "Finding your next destination with Gemini…";
    try {
      const page = snapshot(menuElements);
      watchMenus();
      ui.count.textContent = `${page.elements.length} elements · ${page.truncated ? "partial page" : "page ready"}`;
      console.groupCollapsed(`[DOMCompass] Data for Gemini · ${page.elements.length} elements`);
      console.log("Task:", task);
      console.log("Page snapshot:", JSON.parse(JSON.stringify(page)));
      console.table(page.elements);
      console.log("Input JSON:", JSON.stringify({ task, page }, null, 2));
      console.groupEnd();
      const result = await chrome.runtime.sendMessage({ type: "COMPASS_SEARCH", sessionId: session.id, requestId, task, page });
      if (token !== generation || location.href !== requestUrl) return;
      if (!result?.ok) throw new Error(result?.error || "The extension was reloaded. Refresh this page and try again.");
      matches = result.matches;
      if (result.requiresConfirmation) {
        askArrival(result, requestId);
        return;
      }
      if (result.reached && !matches.length) {
        ui.count.textContent = "ARRIVAL NOT CONFIRMED";
        ui.message.textContent = `Gemini's arrival confidence (${Math.round(result.confidence * 100)}%) is below the confirmation threshold. Keep browsing or select Search again.`;
        ui.retry.hidden = false;
        return;
      }
      if (!matches.length) { showError(result.summary || "No relevant matches. Try a different task."); return; }
      shadow.querySelector(".controls").hidden = false;
      ui.retry.hidden = false;
      select(0);
    } catch (error) { if (token === generation) showError(error.message); }
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || !["COMPASS_START", "COMPASS_RESUME"].includes(message.type)) return;
    const session = message.session;
    if (!session?.id || typeof session.task !== "string" || !session.task.trim() || session.task.length > 500) { respond({ ok: false }); return; }
    if (message.type === "COMPASS_RESUME") { lastRunKey = ""; void resume(session); }
    else if (lastRunKey !== `${session.id}:${location.href}`) void start(session);
    respond({ ok: true });
  });
  // Content scripts stay idle on tabs without an active task.
  const bootGeneration = generation;
  void chrome.runtime.sendMessage({ type: "COMPASS_GET_SESSION" }).then(result => {
    if (generation === bootGeneration && result?.session) void resume(result.session);
  }).catch(() => {});
  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      lastRunKey = "";
      void chrome.runtime.sendMessage({ type: "COMPASS_GET_SESSION" }).then(result => {
        if (result?.session) void resume(result.session);
        else if (host?.isConnected) dismiss();
      }).catch(() => {});
    }
  });
  document.addEventListener("pointerdown", rememberInteraction, true);
  document.addEventListener("click", event => {
    // Programmatic Proceed clicks also pass through this listener before site handlers.
    if (!event.isTrusted) rememberInteraction(event);
  }, true);
  document.addEventListener("change", event => {
    if (following && event.target instanceof Element && event.target.matches("select")) {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => { if (following && activeSession) void start(activeSession); }, 600);
    }
  }, true);
  window.addEventListener("scroll", draw, true);
  window.addEventListener("resize", draw);
  document.addEventListener("keydown", event => {
    if (!host?.isConnected || event.isComposing) return;
    if (event.key === "Escape") { event.preventDefault(); dismiss(); return; }
    const origin = event.composedPath()[0];
    if (["Enter", " ", "ArrowDown"].includes(event.key)) rememberInteraction(event);
    if (editable(origin)) return;
    if (event.altKey && ["ArrowLeft", "ArrowRight"].includes(event.key) && matches.length) {
      event.preventDefault(); event.stopImmediatePropagation(); select(index + (event.key === "ArrowRight" ? 1 : -1));
    } else if (event.key === "Enter" && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey && current && (origin === current.element || current.element.contains(origin))) {
      event.preventDefault(); event.stopImmediatePropagation(); activate();
    }
  }, true);
})();
