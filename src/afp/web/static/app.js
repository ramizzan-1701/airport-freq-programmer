"use strict";

const MAX_RENDERED_OPTIONS = 150;

const selected = {
  states: new Set(),
  cities: new Set(),
  freqCategories: new Set(),
  platformTypes: new Set(),
  facilityStatuses: new Set(),
  includeNonSiteFacilities: false,
  ilsStatuses: new Set(),
  ilsSystemTypes: new Set(),
  radiusFilters: [], // {center, radius_nm, mode}
  includePublic: true,
  includePrivate: false,
  mode: "smart",
};

let filterOptions = null;
let lastQueryResult = null;
let queryDebounceTimer = null;
let freqCategoryAdvancedExpanded = false;

// Which accordion group is expanded, or null for none. Single-open by
// design: it's what keeps an option list from scrolling inside the
// rail's own scroll. Frequency Category is the one people reach for
// first, so it starts open.
let openGroup = "cat";

// City options depend on the selected states, so they're fetched rather
// than read from filterOptions.
let cityOptions = [];

// Mirrors afp.classification.ILS_PSEUDO_CATEGORY -- the "ILS / Localizer"
// checkbox's code in the Frequency Category list.
const ILS_PSEUDO_CATEGORY = "ILS";

let customEntries = [];
let aboutAcknowledged = false;

// ---------- tooltips ----------

/* Any element with data-tip="..." gets a tooltip on hover or keyboard
 * focus. One delegated listener rather than per-element handlers, so
 * markup rendered later (the filter rail re-renders constantly) is
 * covered without re-wiring anything.
 *
 * Preferred over the native title attribute: that can't be styled, waits
 * roughly half a second before appearing, and never shows for keyboard
 * users at all.
 */
/** Attach a tooltip to `el`, marking it so there's a visible hint that
 * more is available. Keyboard-reachable, since a tooltip nobody can tab
 * to is only half a control.
 */
function tip(el, text) {
  el.setAttribute("data-tip", text);
  el.classList.add("has-tip");
  // Only needs its own tab stop when it doesn't already contain or count
  // as a focusable control -- the show handler walks up from whatever
  // received focus, so a label wrapping a checkbox is already covered
  // and adding a stop here would just double it.
  const focusable = "input, button, a, select, textarea";
  if (el.tabIndex < 0 && !el.matches(focusable) && !el.querySelector(focusable)) {
    el.tabIndex = 0;
  }
  return el;
}

// Set by initTooltips: show/hide for the click-triggered icons, which
// need to drive the same single tooltip element the hover targets use.
let tooltip = null;

/** A small "i" that reveals `text` when clicked.
 *
 * A real button, not a styled span: it has to be tabbable and announce
 * itself. Sits to the right of the title it explains.
 */
function helpIcon(text, describes) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "help-dot";
  button.textContent = "i";
  button.setAttribute("data-tip", text);
  button.setAttribute("data-tip-trigger", "click");
  button.setAttribute("aria-label", `About ${describes}`);
  button.setAttribute("aria-expanded", "false");

  const sync = () => button.setAttribute("aria-expanded", String(tooltip.isOpenFor(button)));

  button.addEventListener("click", (event) => {
    // These sit inside the group header, whose own click toggles the
    // accordion -- left to bubble, asking what a filter does would
    // collapse it.
    event.stopPropagation();
    tooltip.toggle(button);
    sync();
  });
  button.addEventListener("keydown", (event) => {
    // Same for the header's Enter/Space handler.
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
  });
  return button;
}

function initTooltips() {
  const tip = document.createElement("div");
  tip.id = "tooltip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  document.body.appendChild(tip);

  let current = null;

  function place(target) {
    // Measure before placing: the tooltip flips above the target when
    // there isn't room below, and is clamped so it never leaves the
    // window on a narrow one.
    const rect = target.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    const gap = 7;

    // Prefer below the target, flip above when there's no room.
    let top = rect.bottom + gap;
    if (top + tipRect.height > window.innerHeight - 4) {
      top = rect.top - tipRect.height - gap;
    }
    let left = rect.left;
    if (left + tipRect.width > window.innerWidth - 8) {
      left = window.innerWidth - tipRect.width - 8;
    }

    // Then clamp to the viewport on both axes. The flip alone isn't
    // enough: the rail scrolls, so a target can sit below the fold
    // entirely, and both candidate positions are then off-screen.
    top = Math.min(top, window.innerHeight - tipRect.height - 4);
    left = Math.min(left, window.innerWidth - tipRect.width - 8);

    tip.style.top = `${Math.max(4, top)}px`;
    tip.style.left = `${Math.max(4, left)}px`;
  }

  function show(target) {
    const text = target.getAttribute("data-tip");
    if (!text) return;
    current = target;
    tip.textContent = text;
    tip.hidden = false;
    place(target);
    tip.classList.add("visible");
  }

  function hide() {
    current = null;
    tip.classList.remove("visible");
    tip.hidden = true;
  }

  // Two kinds of target share this one tooltip element.
  //
  // Hover targets are passive: a breakdown chip whose short label hides
  // the full one, where the tip *is* the data and reaching for it is not
  // something anyone does deliberately.
  //
  // Click targets are the help icons. Those explain a control you are
  // about to click for another reason, so hovering them would put the
  // tip in the way of the thing you were aiming at -- and the longer
  // ones cannot be read on hover at all, since moving the pointer down
  // to them fires mouseout and dismisses them.
  const isClickTriggered = (el) => el.dataset.tipTrigger === "click";

  tooltip = {
    toggle(target) {
      if (current === target) hide();
      else show(target);
      return current === target;
    },
    hide,
    isOpenFor: (target) => current === target,
  };

  document.addEventListener("mouseover", (event) => {
    const target = event.target.closest("[data-tip]");
    if (target && target !== current && !isClickTriggered(target)) show(target);
  });
  document.addEventListener("mouseout", (event) => {
    if (!current || isClickTriggered(current)) return;
    if (!current.contains(event.relatedTarget)) hide();
  });
  document.addEventListener("focusin", (event) => {
    const target = event.target.closest("[data-tip]");
    if (target && !isClickTriggered(target)) show(target);
  });
  document.addEventListener("focusout", (event) => {
    // A click-opened tip stays until dismissed; tabbing away from the
    // icon is a dismissal, moving the mouse is not.
    if (current && isClickTriggered(current) && event.target !== current) return;
    hide();
  });
  // Anywhere else on the page dismisses a pinned tip.
  document.addEventListener("click", (event) => {
    if (!current || !isClickTriggered(current)) return;
    if (event.target.closest("[data-tip-trigger='click']") === current) return;
    hide();
  });
  // Anything that moves the page out from under a tooltip should dismiss
  // it rather than leave it floating over unrelated content.
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") hide(); });

  // Follow the target rather than hiding: tabbing to an off-screen
  // element scrolls it into view, and hiding on scroll would dismiss the
  // tooltip that focus had just opened. Only give up once the target has
  // actually scrolled out of sight.
  window.addEventListener("scroll", () => {
    if (!current) return;
    const rect = current.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) hide();
    else place(current);
  }, true);
}

function debounce(fn, ms) {
  return (...args) => {
    clearTimeout(queryDebounceTimer);
    queryDebounceTimer = setTimeout(() => fn(...args), ms);
  };
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    // The id rides along on every write so the map window can tell this
    // window's changes from its own; see pollForRemoteChanges.
    headers: { "Content-Type": "application/json", "X-Client-Id": CLIENT_ID },
    ...options,
  });
  return response;
}

function buildFilterPayload() {
  return {
    states: selected.states.size ? [...selected.states] : null,
    cities: selected.cities.size ? [...selected.cities] : null,
    freq_categories: selected.freqCategories.size ? [...selected.freqCategories] : null,
    platform_types: selected.platformTypes.size ? [...selected.platformTypes] : null,
    facility_statuses: selected.facilityStatuses.size ? [...selected.facilityStatuses] : null,
    include_non_site_facilities: selected.includeNonSiteFacilities,
    ils_component_statuses: selected.ilsStatuses.size ? [...selected.ilsStatuses] : null,
    ils_system_types: selected.ilsSystemTypes.size ? [...selected.ilsSystemTypes] : null,
    radius_filters: selected.radiusFilters.map((rf) => ({
      id: rf.id,
      center: rf.center,
      radius_nm: rf.radius_nm,
      mode: rf.mode,
    })),
    include_public: selected.includePublic,
    include_private: selected.includePrivate,
    mode: selected.mode,
  };
}

// ---------- bootstrap ----------

async function init() {
  initTooltips();
  const status = await (await api("/api/status")).json();
  renderCycleStatus(status);
  aboutAcknowledged = status.about_acknowledged;

  if (!status.loaded_cycle) {
    document.getElementById("load-panel").classList.remove("hidden");
    // Drawn twice on purpose. /api/cycle-options scrapes the FAA live,
    // with a 30s timeout, and this is the first screen of every launch
    // -- it cannot wait on the network to paint. So: what we know from
    // disk now, the whole answer when it arrives.
    renderCyclePanel({ state: "checking", available: status.available_cycles });
    loadCycleOptions();
  } else {
    document.getElementById("workspace").classList.remove("hidden");
    await initWorkspace();
    loadCycleOptions();
  }

  // Last, so it opens over a screen that has already rendered rather
  // than over an empty one -- on a fresh install that is the load
  // screen, which is where "Get started" then leaves you.
  if (!aboutAcknowledged) showAboutModal({ firstRun: true });

  document.getElementById("fetch-btn").addEventListener("click", () => {
    const button = document.getElementById("fetch-btn");
    if (button.dataset.action === "load" && button.dataset.cycle) {
      loadCycle(button.dataset.cycle);
    } else {
      doFetch();
    }
  });
  document.getElementById("progress-cancel").addEventListener("click", cancelFetch);
  document.getElementById("about-link").addEventListener("click", () => showAboutModal());
  document.getElementById("clear-filters").addEventListener("click", clearAllFilters);
  document.getElementById("custom-import-input").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (file) importCustomEntriesFile(file);
    e.target.value = "";
  });
}

// What the FAA currently publishes, once we have managed to ask.
// Module-level because two things read it -- the download panel and the
// topbar badge -- and the answer costs a live scrape, so it is asked
// once per launch rather than once per reader.
let publishedCycle = null;
let lastStatus = null;

/** Asks the server which situation we are in, and redraws both readers.
 *
 * Never throws and never blocks: a launch with no connection still has
 * to reach a working app, so a failure here leaves the panel on what it
 * drew from disk.
 */
async function loadCycleOptions() {
  try {
    const res = await api("/api/cycle-options");
    if (!res.ok) return;
    const body = await res.json();
    publishedCycle = body.published_cycle;
    if (lastStatus) renderCycleStatus(lastStatus);
    if (!document.getElementById("load-panel").classList.contains("hidden")) {
      renderCyclePanel(body);
    }
  } catch {
    // Offline. The panel keeps what it drew from disk and the badge
    // stays off; neither is worth a message of its own.
  }
}

function renderCycleStatus(status) {
  lastStatus = status;
  const el = document.getElementById("cycle-status");
  el.innerHTML = "";
  const text = document.createElement("span");
  text.textContent = status.loaded_cycle
    ? `Loaded cycle: ${status.loaded_cycle} (${status.airport_count} airports)`
    : "No data loaded";
  el.appendChild(text);

  // Drawn here rather than appended by whoever ran the update check,
  // because this function clears the band and enterWorkspace() calls it
  // again afterwards -- which used to wipe the badge off the one screen
  // it was meant for.
  //
  // Measured against the loaded cycle, not against the last-processed
  // watermark /api/check-update uses. The watermark answers "have I
  // ever downloaded this", which stays true while the data you are
  // working on is two months old.
  if (status.loaded_cycle && publishedCycle && publishedCycle !== status.loaded_cycle) {
    const badge = document.createElement("span");
    badge.className = "update-badge";
    badge.textContent = `Newer cycle available: ${publishedCycle}`;
    el.appendChild(badge);
  }
}

/** The download screen: one headline, one button, quiet alternatives.
 *
 * It used to list every cycle ever downloaded, each row labelled
 * "downloaded" and each one an equally prominent way to start work on
 * stale data. You will almost never want an older cycle, so the choice
 * is made for you and the exceptions -- a bad download, an FAA recall
 * -- are text links instead.
 */
function renderCyclePanel(options) {
  const headline = document.getElementById("cycle-headline");
  const button = document.getElementById("fetch-btn");
  const alt = document.getElementById("cycle-alt");
  alt.innerHTML = "";

  const newest = options.newest_downloaded || (options.available || [])[0] || null;

  // The pre-scrape draw, from /api/status alone.
  if (options.state === "checking") {
    headline.textContent = "Checking the FAA for the current cycle\u2026";
    setPrimary(button, newest ? `Load cycle ${newest}` : "Fetch the current cycle",
               newest ? "load" : "fetch", newest);
    return;
  }

  const published = options.published_cycle;
  const previous = options.previous_downloaded;

  if (options.state === "update_available") {
    headline.textContent = `New cycle published ${published}.`;
    setPrimary(button, `Fetch cycle ${published}`, "fetch", null);
    // Skipping the download is the point of this one: it keeps you
    // working when the FAA is unreachable or 29 MB is not worth the
    // wait right now.
    if (newest) addAltAction(alt, `Use ${newest} instead`, () => loadCycle(newest));
  } else if (options.state === "current") {
    headline.textContent = `Current cycle ${newest} \u2014 up to date.`;
    setPrimary(button, `Load cycle ${newest}`, "load", newest);
    // Re-fetching the cycle you already have is only ever a repair.
    addAltAction(alt, "Re-download", () => doFetch());
    if (previous) addAltAction(alt, `Use ${previous} instead`, () => loadCycle(previous));
  } else if (options.state === "offline") {
    headline.textContent = "Couldn't reach the FAA to check for a newer cycle.";
    setPrimary(button, `Load cycle ${newest}`, "load", newest);
    addAltAction(alt, "Check again", () => loadCycleOptions());
    if (previous) addAltAction(alt, `Use ${previous} instead`, () => loadCycle(previous));
  } else {
    // Nothing downloaded. Also where an offline first run lands, and
    // then there is no cycle to name.
    headline.textContent = published
      ? `No data downloaded yet. The current cycle is ${published}.`
      : "No data downloaded yet.";
    setPrimary(button, published ? `Fetch cycle ${published}` : "Fetch the current cycle",
               "fetch", null);
  }
}

/** The one button. `action` is read by the click handler, which is the
 * only thing standing between "load what I have" and "download 29 MB".
 */
function setPrimary(button, label, action, cycle) {
  button.textContent = label;
  button.dataset.action = action;
  button.dataset.cycle = cycle || "";
  button.disabled = action === "load" && !cycle;
}

function addAltAction(host, label, onClick) {
  const button = document.createElement("button");
  button.className = "load-alt-action";
  button.textContent = label;
  button.addEventListener("click", onClick);
  host.appendChild(button);
}

// ---------- fetch / load progress ----------
//
// The server does the work in one blocking request and reports where it
// has got to on a side channel. So this polls /api/fetch/progress
// alongside the request rather than reading a stream out of it -- which
// keeps the request's own success and failure behaviour exactly as it
// was, and means a mid-flight error is still an HTTP error.

const POLL_MS = 300;
let pollTimer = null;

function progressEls() {
  return {
    box: document.getElementById("progress"),
    fill: document.getElementById("progress-fill"),
    label: document.getElementById("progress-label"),
    detail: document.getElementById("progress-detail"),
    cancel: document.getElementById("progress-cancel"),
  };
}

/** Shows the bar and starts polling. `cancellable` is false for loading
 * a cached cycle: it is a second and a half of local work with nothing
 * to interrupt, and a button that cannot be pressed in time is worse
 * than no button. */
function startProgress({ cancellable }) {
  const els = progressEls();
  els.fill.style.width = "0%";
  els.label.textContent = "Starting...";
  els.detail.textContent = "";
  els.cancel.classList.toggle("hidden", !cancellable);
  els.cancel.disabled = false;
  els.cancel.textContent = "Cancel";
  els.box.classList.remove("hidden");

  // The tracker outlives the run that made it, so the first poll can
  // land before the request has installed a new one and come back
  // holding the *previous* run's finished snapshot -- which flashed the
  // bar to 100% for one tick before it reset. Nothing is believed until
  // a snapshot arrives that is not already finished.
  let started = false;

  const tick = async () => {
    try {
      const res = await api("/api/fetch/progress");
      if (res.ok) {
        const p = await res.json();
        if (!p.done) started = true;
        if (started) {
          els.fill.style.width = `${Math.round(p.fraction * 100)}%`;
          if (p.label) els.label.textContent = p.label;
          els.detail.textContent = p.detail || "";
        }
      }
    } catch {
      // A dropped poll is not worth surfacing -- the request doing the
      // real work reports the outcome, and the next tick recovers.
    }
    if (pollTimer !== null) pollTimer = setTimeout(tick, POLL_MS);
  };
  pollTimer = setTimeout(tick, 0);
}

function stopProgress() {
  if (pollTimer !== null) clearTimeout(pollTimer);
  pollTimer = null;
  progressEls().box.classList.add("hidden");
}

async function cancelFetch() {
  const els = progressEls();
  els.cancel.disabled = true;
  els.cancel.textContent = "Cancelling...";
  // The flag is read between chunks, so the in-flight one still lands.
  await api("/api/fetch/cancel", { method: "POST" }).catch(() => {});
}

/** Everything after a cycle is in memory, shared by both entry points. */
async function enterWorkspace(status) {
  renderCycleStatus(status);
  document.getElementById("load-panel").classList.add("hidden");
  document.getElementById("workspace").classList.remove("hidden");
  await initWorkspace();
}

async function loadCycle(cycle) {
  const statusEl = document.getElementById("fetch-status");
  statusEl.textContent = "";
  startProgress({ cancellable: false });
  try {
    const res = await api("/api/load", { method: "POST", body: JSON.stringify({ cycle }) });
    if (!res.ok) {
      statusEl.textContent = "Failed to load cycle " + cycle + ".";
      return;
    }
    await enterWorkspace(await res.json());
  } finally {
    stopProgress();
  }
}

async function doFetch() {
  const btn = document.getElementById("fetch-btn");
  const statusEl = document.getElementById("fetch-status");
  btn.disabled = true;
  statusEl.textContent = "";
  startProgress({ cancellable: true });
  try {
    const res = await api("/api/fetch", { method: "POST" });
    if (!res.ok) {
      // 409 is the cancel the user asked for, not a failure to report
      // as one. Anything else is worth blaming the network for.
      statusEl.textContent =
        res.status === 409
          ? "Fetch cancelled. Nothing was changed."
          : "Fetch failed. Check your connection and try again.";
      return;
    }
    await enterWorkspace(await res.json());
  } finally {
    stopProgress();
    btn.disabled = false;
  }
}

// ---------- filter panel ----------

async function initWorkspace() {
  filterOptions = await (await api("/api/filter-options")).json();
  // Before the first render, so the rail draws the restored selections
  // rather than drawing empty and repainting.
  await restoreSavedFilters();
  if (selected.states.size) await refreshCityOptions();
  renderFilters();
  await loadCustomEntries();
  await loadGroups();
  await runQuery();
  // Not awaited: in browser mode the shell check has a timeout, and
  // nothing on screen depends on the answer.
  restoreRadiusMap();
}

// ---------- saved filter selections ----------
//
// Held server-side beside the custom entries and the two acknowledgment
// flags, not in localStorage: same lifetime as the rest of the app's
// state, and it survives a cleared webview store.

/** Codes currently on offer, from either shape the options API uses --
 * bare strings, or {code, label} objects. */
function optionCodes(options) {
  return new Set((options || []).map((o) => (typeof o === "string" ? o : o.code)));
}

/** Restores what still applies, and quietly drops what doesn't.
 *
 * A selection the current cycle no longer offers has no checkbox to
 * un-tick, so keeping it would filter everything out with nothing on
 * screen explaining why.
 */
async function restoreSavedFilters() {
  let saved;
  try {
    saved = await (await api("/api/filters")).json();
  } catch {
    return; // nothing saved, or unreadable -- the rail's defaults stand
  }

  const restore = (target, values, offered) => {
    target.clear();
    for (const value of values || []) {
      if (!offered || offered.has(value)) target.add(value);
    }
  };

  restore(selected.states, saved.states, optionCodes(filterOptions.states));
  // Cities are scoped to the selected states and fetched separately, so
  // they are pruned by refreshCityOptions rather than here.
  restore(selected.cities, saved.cities, null);
  restore(selected.freqCategories, saved.freq_categories, optionCodes(filterOptions.freq_categories));
  restore(selected.platformTypes, saved.platform_types, optionCodes(filterOptions.platform_types));
  restore(selected.facilityStatuses, saved.facility_statuses, optionCodes(filterOptions.facility_statuses));
  restore(selected.ilsStatuses, saved.ils_component_statuses, optionCodes(filterOptions.ils_component_statuses));
  restore(selected.ilsSystemTypes, saved.ils_system_types, optionCodes(filterOptions.ils_system_types));

  selected.includeNonSiteFacilities = saved.include_non_site_facilities === true;
  selected.includePublic = saved.include_public !== false;
  selected.includePrivate = saved.include_private === true;
  selected.mode = saved.mode === "raw" ? "raw" : "smart";
  selected.radiusFilters = await resolvableRadiusFilters(saved.radius_filters);
}

/** Drops radius filters whose centre the loaded cycle cannot resolve.
 *
 * This one matters more than the others: an unknown centre does not
 * narrow the results, it fails the whole query with a 400, so the rail
 * would come up reading "Query failed" on every keystroke with no
 * indication that a saved filter was the cause.
 */
async function resolvableRadiusFilters(saved) {
  const kept = [];
  for (const rf of saved || []) {
    if (!rf || !rf.center) continue;
    try {
      const res = await api(`/api/resolve-center?center=${encodeURIComponent(rf.center)}`);
      if (!res.ok) continue;
      const body = await res.json().catch(() => ({}));
      kept.push({
        // Saved files written before rules had ids get one here. A rule
        // without an id can never be the active one, so it would be
        // uneditable on the map.
        id: rf.id || newRadiusId(),
        center: rf.center,
        radius_nm: rf.radius_nm,
        mode: rf.mode,
        lat: body.lat,
        lon: body.lon,
      });
    } catch {
      // Offline or mid-reload: leaving it out is the safe direction.
    }
  }
  return kept;
}

function persistFilters(payload) {
  // Fire and forget. A failed write costs the next session its restore,
  // which is not worth interrupting the query for.
  api("/api/filters", {
    method: "PUT",
    body: JSON.stringify(payload),
  }).catch(() => {});
}

// Small "Select all" / "Clear" text buttons for a filter group's header
// row -- lets a user start from everything selected and deselect just the
// few they don't want, instead of hand-checking dozens of boxes.
function groupActions(onSelectAll, onClear) {
  const wrap = document.createElement("span");
  wrap.className = "filter-group-actions";
  // These sit inside the group header, and the header's own click and
  // Enter/Space handlers toggle the accordion. Left to bubble, acting on
  // the options collapses the list you were about to look at -- so the
  // whole actions cluster stops both, including clicks on the gap
  // between the two buttons.
  wrap.addEventListener("click", (event) => event.stopPropagation());
  wrap.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
  });
  const selectAllBtn = document.createElement("button");
  selectAllBtn.type = "button";
  selectAllBtn.className = "text-action";
  selectAllBtn.textContent = "Select all";
  selectAllBtn.addEventListener("click", onSelectAll);
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "text-action";
  clearBtn.textContent = "Clear";
  clearBtn.addEventListener("click", onClear);
  wrap.append(selectAllBtn, clearBtn);
  return wrap;
}

// Options may be plain strings (City, Site Type, ILS Component Status --
// the value already reads fine on its own) or {code, label} objects (State
// -- an abbreviation that's meaningless without its full name). Normalize
// to {code, label} internally either way, displaying "code - label" only
// when they actually differ, so plain-string lists render unchanged.
function normalizeOptions(options) {
  return options.map((o) => (typeof o === "string" ? { code: o, label: o } : o));
}

/** The option list for one open accordion group: optional search box,
 * then the checkboxes. The group header (title, summary, Select all /
 * Clear, caret) is the accordion's job -- this only fills the body. */
function buildOptionList(container, { options, selectedSet, searchable = true, showCode = true, onChange, onSummaryChange }) {
  options = normalizeOptions(options);

  let searchInput = null;
  if (searchable) {
    searchInput = document.createElement("input");
    searchInput.type = "text";
    searchInput.placeholder = "Search...";
    searchInput.className = "multiselect-search";
    container.appendChild(searchInput);
  }

  const list = document.createElement("div");
  list.className = "multiselect-list";
  container.appendChild(list);

  function renderList(filterText) {
    list.innerHTML = "";
    const needle = (filterText || "").toLowerCase();
    const filtered = options.filter(
      (o) => o.code.toLowerCase().includes(needle) || o.label.toLowerCase().includes(needle),
    );
    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "multiselect-empty";
      empty.textContent = "No matches";
      list.appendChild(empty);
      return;
    }
    // Some fields (City, Primary Approach Radio Call) have thousands of
    // distinct values nationwide -- rendering all of them as DOM
    // checkboxes is both slow and unusable to scroll through. Cap what's
    // rendered and prompt the user to type, same pattern as any searchable
    // combobox; full-text filtering above still runs over every option.
    const overflow = filtered.length > MAX_RENDERED_OPTIONS;
    const toRender = overflow ? filtered.slice(0, MAX_RENDERED_OPTIONS) : filtered;
    for (const opt of toRender) {
      const lbl = document.createElement("label");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = selectedSet.has(opt.code);
      cb.addEventListener("change", () => {
        if (cb.checked) selectedSet.add(opt.code);
        else selectedSet.delete(opt.code);
        if (onSummaryChange) onSummaryChange();
        onChange();
      });
      // The code earns its place where it is the thing a pilot reads on a
      // chart or in the NASR tables -- a state's "CA", an ILS "LS". Where
      // it is only the internal enum spelling of the label beside it
      // ("NON_TOWERED - Non-Towered Airport"), showCode drops it.
      const text = !showCode || opt.code === opt.label ? opt.label : `${opt.code} - ${opt.label}`;
      lbl.append(cb, document.createTextNode(text));
      list.appendChild(lbl);
    }
    if (overflow) {
      const hint = document.createElement("div");
      hint.className = "multiselect-overflow";
      hint.textContent = `Showing ${MAX_RENDERED_OPTIONS} of ${filtered.length} — type to narrow down`;
      list.appendChild(hint);
    }
  }

  if (searchInput) {
    searchInput.addEventListener("input", () => renderList(searchInput.value));
  }

  renderList("");
}

function clearAllFilters() {
  selected.states.clear();
  selected.cities.clear();
  selected.freqCategories.clear();
  selected.platformTypes.clear();
  selected.facilityStatuses.clear();
  selected.includeNonSiteFacilities = false;
  selected.ilsStatuses.clear();
  selected.ilsSystemTypes.clear();
  selected.radiusFilters = [];
  selected.includePublic = true;
  selected.includePrivate = false;
  // Smart is the default the rail starts at, and it now persists between
  // sessions -- left out of here, one switch to Raw would follow the user
  // around for good, with "Clear all" visibly not clearing it.
  selected.mode = "smart";
  freqCategoryAdvancedExpanded = false;
  renderFilters();
  runQuery();
}

/** One accordion row. Only `openGroup` is expanded; opening another
 * closes this one.
 *
 * Collapsing is what removes the nested scroll the rail used to have:
 * with one group open at a time its option list fits, so nothing scrolls
 * inside the rail's own scroll. A `max-height` on a list would bring
 * that straight back.
 */
function accordionGroup(container, { key, title, summary, help, actions, buildBody }) {
  const isOpen = openGroup === key;

  const wrap = document.createElement("div");
  wrap.className = "filter-group";

  const head = document.createElement("div");
  head.className = "filter-group-label";
  head.tabIndex = 0;
  head.setAttribute("role", "button");
  head.setAttribute("aria-expanded", String(isOpen));
  // Lets toggle() find this same header again after the rail is rebuilt.
  head.dataset.groupKey = key;

  const main = document.createElement("div");
  main.className = "filter-group-main";
  const titleEl = document.createElement("div");
  titleEl.className = "filter-group-title";
  titleEl.append(document.createTextNode(title));
  if (help) titleEl.appendChild(helpIcon(help, title));
  const summaryEl = document.createElement("div");
  summaryEl.className = "filter-group-summary";
  summaryEl.textContent = summary;
  main.append(titleEl, summaryEl);
  head.appendChild(main);

  // Select all / Clear only on the open group -- a closed one has
  // nothing on screen to act on.
  if (isOpen && actions) head.appendChild(actions);

  const caret = document.createElement("span");
  caret.className = "filter-group-caret";
  caret.textContent = isOpen ? "−" : "+";
  head.appendChild(caret);

  function toggle() {
    // Expanding or collapsing changes the height of everything above
    // this row -- and with one group open at a time, opening one closes
    // another, which can move this header even when it is not the one
    // that changed. Pin it: note where it sits on screen, then absorb
    // the difference into the scroll offset so it stays under the
    // pointer that clicked it.
    const before = head.getBoundingClientRect().top;
    openGroup = isOpen ? null : key;
    renderFilters();
    anchorGroupHeader(key, before);
  }
  head.addEventListener("click", toggle);
  head.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle();
    }
  });

  wrap.appendChild(head);

  if (isOpen) {
    const body = document.createElement("div");
    body.className = "filter-group-body";
    buildBody(body);
    wrap.appendChild(body);
  }

  container.appendChild(wrap);
}

/** Summary line for a multi-select group: the selected count, or what
 * an empty set actually means -- no narrowing, everything passes. */
function setSummary(selectedSet, emptyText) {
  return selectedSet.size > 0 ? `${selectedSet.size} selected` : emptyText;
}

/** Height of the filler below the last group, in px.
 *
 * Collapsing a group can leave the rail shorter than its own viewport,
 * and a container with no scroll range left cannot hold a header
 * anywhere but its natural resting place -- which is what made a
 * collapse still shift the clicked header a few pixels. The filler buys
 * back exactly the missing range and no more, so the empty space below
 * the last group is only ever as tall as the anchoring actually needs.
 */
let railFillerPx = 0;

/** Puts the header for `key` back where it was on screen before the rail
 * was rebuilt, growing the filler if the scroll range falls short.
 */
function anchorGroupHeader(key, beforeTop) {
  const scroller = document.getElementById("filters-body");
  const rebuilt = scroller.querySelector(`.filter-group-label[data-group-key="${key}"]`);
  const filler = scroller.querySelector(".filters-filler");
  if (!rebuilt || !filler) return;

  // Overshoot first. scrollHeight never reports less than clientHeight,
  // so a rail shorter than its own viewport measures as exactly full and
  // hides how much room is missing -- which is why the first cut of this
  // still left the header a few px out. With the filler already taller
  // than the gap, both the position and the height below are truthful.
  filler.style.height = `${scroller.clientHeight}px`;
  const wanted = scroller.scrollTop + (rebuilt.getBoundingClientRect().top - beforeTop);
  const contentBelow = scroller.scrollHeight - filler.offsetHeight - scroller.clientHeight;

  railFillerPx = Math.max(0, Math.ceil(wanted - contentBelow));
  filler.style.height = `${railFillerPx}px`;
  scroller.scrollTop = wanted;
}

/** Rebuilds the rail, keeping the scroll where the user left it.
 *
 * Every one of the ~20 callers below rebuilds the whole rail, and
 * emptying the container collapses its scroll range to nothing, so
 * scrollTop clamps to 0 -- which sent the rail back to the top on every
 * checkbox tick. Restoring it after the content is back is enough;
 * toggles then adjust from there in accordionGroup's toggle().
 */
function renderFilters() {
  const scroller = document.getElementById("filters-body");
  const scrollTop = scroller.scrollTop;
  renderFiltersInner();
  scroller.scrollTop = scrollTop;
}

function renderFiltersInner() {
  // The rail's scroll container, not the rail itself: the "Filters"
  // heading and "Clear all filters" live in a fixed header above it.
  const root = document.getElementById("filters-body");
  root.innerHTML = "";

  // --- Scope ---
  const scopeSection = section(root, "Scope");

  accordionGroup(scopeSection, {
    key: "mode",
    title: "Data Interpretation",
    summary: selected.mode === "smart" ? "Smart" : "Raw",
    help:
      "Smart shows one entry when several do the same job at a single airport: " +
      "Tower over CTAF, ATIS over AWOS, one localizer per runway end. " +
      "Raw shows all registered frequencies.",
    buildBody(body) {
      const list = document.createElement("div");
      list.className = "multiselect-list";
      for (const [value, text] of [["smart", "Smart"], ["raw", "Raw"]]) {
        const lbl = document.createElement("label");
        const rb = document.createElement("input");
        rb.type = "radio";
        rb.name = "mode";
        rb.value = value;
        rb.checked = selected.mode === value;
        rb.addEventListener("change", () => {
          selected.mode = value;
          renderFilters();
          scheduleQuery();
        });
        lbl.append(rb, document.createTextNode(text));
        list.appendChild(lbl);
      }
      body.appendChild(list);
    },
  });

  // Neither ticked reads the same as both: an empty selection narrows
  // nothing, which is what every other group here does. The summary
  // says so rather than announcing an empty result the filter no
  // longer produces.
  const typeSummary = selected.includePublic === selected.includePrivate
    ? "Public and private"
    : selected.includePublic ? "Public-use only"
    : "Private-use only";
  accordionGroup(scopeSection, {
    key: "type",
    title: "Type",
    summary: typeSummary,
    buildBody(body) {
      const list = document.createElement("div");
      list.className = "multiselect-list";
      checkboxRow(list, "Include public-use airports", selected.includePublic, (checked) => {
        selected.includePublic = checked;
        renderFilters();
        scheduleQuery();
      });
      checkboxRow(list, "Include private-use airports", selected.includePrivate, (checked) => {
        selected.includePrivate = checked;
        renderFilters();
        scheduleQuery();
      });
      body.appendChild(list);
    },
  });

  // --- Location ---
  const locationSection = section(root, "Location");

  accordionGroup(locationSection, {
    key: "state",
    title: "State",
    summary: setSummary(selected.states, "All states"),
    actions: groupActions(
      () => {
        for (const o of normalizeOptions(filterOptions.states)) selected.states.add(o.code);
        renderFilters();
        refreshCityOptions().then(scheduleQuery);
      },
      () => {
        selected.states.clear();
        renderFilters();
        refreshCityOptions().then(scheduleQuery);
      },
    ),
    buildBody(body) {
      buildOptionList(body, {
        options: filterOptions.states,
        selectedSet: selected.states,
        searchable: true,
        onChange: async () => { await refreshCityOptions(); scheduleQuery(); },
        onSummaryChange: refreshOpenGroupSummary,
      });
    },
  });

  accordionGroup(locationSection, {
    key: "city",
    title: "City",
    summary: setSummary(selected.cities, "All cities"),
    actions: groupActions(
      () => { for (const c of cityOptions) selected.cities.add(c); renderFilters(); scheduleQuery(); },
      () => { selected.cities.clear(); renderFilters(); scheduleQuery(); },
    ),
    buildBody(body) {
      buildOptionList(body, {
        options: cityOptions,
        selectedSet: selected.cities,
        searchable: true,
        onChange: () => scheduleQuery(),
        onSummaryChange: refreshOpenGroupSummary,
      });
    },
  });

  renderRadiusFilters(locationSection);

  // --- Frequency ---
  const freqSection = section(root, "Frequency");
  renderFreqCategoryFilter(freqSection);

  // --- Facility ---
  const facilitySection = section(root, "Facility");

  accordionGroup(facilitySection, {
    key: "siteType",
    title: "Site Type",
    summary: setSummary(selected.platformTypes, "All site types"),
    actions: groupActions(
      () => {
        for (const o of normalizeOptions(filterOptions.platform_types)) selected.platformTypes.add(o.code);
        renderFilters();
        scheduleQuery();
      },
      () => { selected.platformTypes.clear(); renderFilters(); scheduleQuery(); },
    ),
    buildBody(body) {
      buildOptionList(body, {
        options: filterOptions.platform_types,
        selectedSet: selected.platformTypes,
        searchable: false,
        onChange: () => scheduleQuery(),
        onSummaryChange: refreshOpenGroupSummary,
      });
    },
  });

  accordionGroup(facilitySection, {
    key: "facilityStatus",
    title: "Facility Status",
    summary: setSummary(selected.facilityStatuses, "All statuses"),
    actions: groupActions(
      () => {
        for (const o of filterOptions.facility_statuses) selected.facilityStatuses.add(o.code);
        renderFilters();
        scheduleQuery();
      },
      () => { selected.facilityStatuses.clear(); renderFilters(); scheduleQuery(); },
    ),
    buildBody(body) {
      buildOptionList(body, {
        options: filterOptions.facility_statuses,
        selectedSet: selected.facilityStatuses,
        searchable: false,
        showCode: false,
        onChange: () => scheduleQuery(),
        onSummaryChange: refreshOpenGroupSummary,
      });
    },
  });

  renderNonSiteToggle(facilitySection);

  // Kept across rebuilds at its current height: a checkbox tick must not
  // drop the range the open group's anchoring is relying on.
  const filler = document.createElement("div");
  filler.className = "filters-filler";
  filler.style.height = `${railFillerPx}px`;
  root.appendChild(filler);
}

/** Updates the open group's summary in place after a checkbox toggle, so
 * the count tracks without re-rendering (and blowing away search text or
 * scroll position) on every click. */
function refreshOpenGroupSummary() {
  const el = document.querySelector(".filter-group-label[aria-expanded='true'] .filter-group-summary");
  if (!el) return;
  const summaries = {
    state: () => setSummary(selected.states, "All states"),
    city: () => setSummary(selected.cities, "All cities"),
    cat: () => setSummary(selected.freqCategories, "All categories"),
    siteType: () => setSummary(selected.platformTypes, "All site types"),
    facilityStatus: () => setSummary(selected.facilityStatuses, "All statuses"),
  };
  if (summaries[openGroup]) el.textContent = summaries[openGroup]();
}

/** The non-site toggle sits outside both Facility groups rather than
 * inside either: it exempts rows from Site Type *and* Facility Status,
 * so hiding it inside one collapsed group would bury a control that
 * governs the other. Placed at the foot of the section, after the two
 * groups it qualifies, rather than ahead of them. */
function renderNonSiteToggle(container) {
  const wrap = document.createElement("div");
  wrap.className = "non-site-block";

  const list = document.createElement("div");
  list.className = "multiselect-list";
  const row = checkboxRow(list, "Retain non-site facilities", selected.includeNonSiteFacilities, (checked) => {
    selected.includeNonSiteFacilities = checked;
    scheduleQuery();
  });
  // Appended to the row rather than the label: a button inside a <label>
  // activates the label's control, so asking what this does would also
  // tick the box.
  row.appendChild(helpIcon(
    "Site Type and Facility Status only apply to airports. Non-site facilities (VOR, RCAG, TRACON, etc.) have neither, so narrowing either filter would otherwise exclude them entirely.",
    "Retain non-site facilities",
  ));
  wrap.appendChild(list);
  container.appendChild(wrap);
}

function section(root, title) {
  const wrap = document.createElement("div");
  wrap.className = "filter-section";
  const h3 = document.createElement("h3");
  h3.textContent = title;
  wrap.appendChild(h3);
  root.appendChild(wrap);
  return wrap;
}

function renderFreqCategoryFilter(container) {
  const advancedOptions = filterOptions.freq_categories.filter((o) => !o.default_view);

  accordionGroup(container, {
    key: "cat",
    title: "Frequency Category",
    summary: setSummary(selected.freqCategories, "All categories"),
    actions: groupActions(
      () => {
        // Advanced categories collapsed -> "select all" means only the
        // visible default-view ones, not the dozens behind the toggle.
        const selectable = freqCategoryAdvancedExpanded
          ? filterOptions.freq_categories
          : filterOptions.freq_categories.filter((o) => o.default_view);
        for (const opt of selectable) selected.freqCategories.add(opt.code);
        renderFilters();
        scheduleQuery();
      },
      () => {
        selected.freqCategories.clear();
        renderFilters();
        scheduleQuery();
      },
    ),
    buildBody(body) {
      function categoryCheckbox(opt) {
        const lbl = document.createElement("label");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = selected.freqCategories.has(opt.code);
        cb.addEventListener("change", () => {
          if (cb.checked) selected.freqCategories.add(opt.code);
          else selected.freqCategories.delete(opt.code);
          // The ILS sub-block's presence depends on this one checkbox,
          // so it needs a full re-render; the rest only move the count.
          if (opt.code === ILS_PSEUDO_CATEGORY) {
            renderFilters();
          } else {
            refreshOpenGroupSummary();
          }
          scheduleQuery();
        });
        let text = opt.label;
        if (opt.not_usable_on_fta_850l) text += " — not usable on FTA-850";
        lbl.append(cb, document.createTextNode(text));
        return lbl;
      }

      // spec §3: default view is a curated set of ~9 common categories;
      // everything else (STAR/DP procedure fixes, military ops, RCAG,
      // ...) sits behind an explicit toggle so the panel doesn't
      // overwhelm with dozens of rarely-used checkboxes.
      const list = document.createElement("div");
      list.className = "multiselect-list";
      for (const opt of filterOptions.freq_categories.filter((o) => o.default_view)) {
        list.appendChild(categoryCheckbox(opt));
      }
      if (freqCategoryAdvancedExpanded) {
        for (const opt of advancedOptions) list.appendChild(categoryCheckbox(opt));
      }
      body.appendChild(list);

      if (advancedOptions.length > 0) {
        const toggleBtn = document.createElement("button");
        toggleBtn.className = "more-btn";
        toggleBtn.textContent = freqCategoryAdvancedExpanded
          ? "Hide advanced categories"
          : `Advanced: show raw values (${advancedOptions.length})`;
        toggleBtn.addEventListener("click", () => {
          freqCategoryAdvancedExpanded = !freqCategoryAdvancedExpanded;
          renderFilters();
        });
        body.appendChild(toggleBtn);
      }

      if (selected.freqCategories.has(ILS_PSEUDO_CATEGORY)) {
        renderIlsSubFilters(body);
      }
    },
  });
}

/** ILS Component Status and System Type, nested inside the Frequency
 * Category body rather than sitting beside it.
 *
 * The accent rule down the left is the whole signal that these belong to
 * the "ILS / Localizer" checkbox above -- it replaces the prose hint that
 * used to state the dependency in words.
 */
function renderIlsSubFilters(container) {
  const wrap = document.createElement("div");
  wrap.className = "subfilters";

  // The accent rule already says these belong to the ILS checkbox above;
  // the caveat about unchecking it is the part worth keeping, and it
  // reads better on hover than as a standing paragraph.
  const SUB_TIP = "Only narrows which ILS records show. Unchecking \"ILS / Localizer\" excludes ILS entries outright, regardless of what's selected here.";

  for (const spec of [
    {
      title: "ILS Component Status",
      options: filterOptions.ils_component_statuses,
      selectedSet: selected.ilsStatuses,
    },
    {
      title: "ILS System Type",
      options: filterOptions.ils_system_types,
      selectedSet: selected.ilsSystemTypes,
    },
  ]) {
    const block = document.createElement("div");
    block.className = "subfilter";

    const label = document.createElement("div");
    label.className = "subfilter-label";
    const labelText = document.createElement("span");
    labelText.textContent = spec.title;
    label.append(labelText, helpIcon(SUB_TIP, spec.title));
    const badge = document.createElement("span");
    badge.className = "count-badge";
    badge.textContent = spec.selectedSet.size > 0 ? `${spec.selectedSet.size} selected` : "";
    label.appendChild(badge);
    block.appendChild(label);

    buildOptionList(block, {
      options: spec.options,
      selectedSet: spec.selectedSet,
      searchable: false,
      onChange: () => scheduleQuery(),
      onSummaryChange: () => {
        badge.textContent = spec.selectedSet.size > 0 ? `${spec.selectedSet.size} selected` : "";
      },
    });
    wrap.appendChild(block);
  }

  container.appendChild(wrap);
}

function checkboxRow(container, labelText, checked, onChange) {
  const row = document.createElement("div");
  row.className = "checkbox-row";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = checked;
  cb.addEventListener("change", () => onChange(cb.checked));
  const lbl = document.createElement("label");
  lbl.append(cb, document.createTextNode(" " + labelText));
  row.appendChild(lbl);
  container.appendChild(row);
  return row;
}

async function refreshCityOptions() {
  const params = new URLSearchParams();
  for (const s of selected.states) params.append("states", s);
  const cities = await (await api("/api/cities?" + params.toString())).json();
  // drop selections that fall outside the newly scoped city list
  for (const c of [...selected.cities]) {
    if (!cities.includes(c)) selected.cities.delete(c);
  }
  cityOptions = cities;
  // Only re-render when the list is actually on screen; otherwise the
  // next open picks up the new options anyway.
  if (openGroup === "city") renderFilters();
}

// ---------- radius rules ----------
//
// One list of rules, edited from the rail today and from the map later.
// At most one is "active" -- being edited -- and that is UI state rather
// than filter state: it changes nothing about what the export contains,
// so it never reaches filters.json.

let activeRadiusId = null;

/** A short id so a rule keeps its identity across reordering and
 * removal. Without one, "the active rule" could only be an index, and
 * deleting a rule above it would silently move the edit to its
 * neighbour. */
function newRadiusId() {
  return Math.random().toString(36).slice(2, 8);
}

function radiusLabel(rf) {
  return `${rf.mode === "include" ? "Within" : "Exclude"} ${rf.radius_nm}nm of ${rf.center}`;
}

/** Updates the open rail editor in place, without rebuilding the rail.
 *
 * Dragging the map's slider calls updateRule on every tick, and a full
 * renderFilters costs ~36ms -- longer than a frame, to rebuild every
 * group in the rail when the only thing that changed is one rule's own
 * row. Falls back to the rebuild when the row is not on screen, which
 * is the case the cheap path cannot cover.
 */
function syncRadiusRow(rule) {
  const box = document.querySelector(".radius-item-editing");
  if (!box || box.dataset.ruleId !== rule.id) {
    renderFilters();
    return;
  }
  const text = box.querySelector(".radius-item-text");
  if (text) text.textContent = radiusLabel(rule);
  const swatch = box.querySelector(".radius-swatch");
  if (swatch) swatch.dataset.mode = rule.mode;
  const mode = box.querySelector(".radius-mode");
  if (mode) mode.value = rule.mode;
  // Not into a field being typed in: writing the value back would move
  // the caret and fight the keystrokes.
  const nm = box.querySelector(".radius-nm");
  if (nm && document.activeElement !== nm) nm.value = rule.radius_nm;
  const center = box.querySelector(".radius-center");
  if (center && document.activeElement !== center) center.value = rule.center;
}

/** Opens a rule, or closes whatever is open.
 *
 * Which rule is open is shared with the map window, so it goes to the
 * server rather than staying in this one. It is not filter state: it
 * changes nothing about the query and is never persisted.
 */
function setActiveRadius(id) {
  activeRadiusId = id;
  api("/api/ui-state", {
    method: "PUT",
    body: JSON.stringify({ active_radius_id: id }),
  }).catch(() => {});
}

function removeRadiusFilter(id, onChange) {
  selected.radiusFilters = selected.radiusFilters.filter((r) => r.id !== id);
  if (activeRadiusId === id) setActiveRadius(null);
  onChange();
  scheduleQuery();
}

/** The ring's colour, as a dot: an open green circle for include, a
 * pink hatched one for exclude.
 *
 * The same two marks the map draws, in the same two colours, so a rule
 * reads the same in the rail as it does on the map -- and which way a
 * rule cuts is readable without parsing "Within" against "Exclude".
 */
function radiusSwatch(rf) {
  const dot = document.createElement("span");
  dot.className = "radius-swatch";
  // An attribute rather than a class so a live mode change can flip it
  // without having to know which class to take off.
  dot.dataset.mode = rf.mode;
  return dot;
}

/** A rule at rest. Clicking anywhere but the remove button opens it. */
function radiusChip(rf, onChange) {
  const item = document.createElement("div");
  item.className = "radius-item";
  item.tabIndex = 0;
  item.setAttribute("role", "button");
  item.title = "Click to edit";

  item.appendChild(radiusSwatch(rf));

  const text = document.createElement("span");
  text.className = "radius-item-text";
  text.textContent = radiusLabel(rf);
  item.appendChild(text);

  const activate = () => {
    setActiveRadius(rf.id);
    onChange();
  };
  item.addEventListener("click", activate);
  item.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate();
    }
  });

  const rm = document.createElement("button");
  rm.className = "radius-remove";
  rm.textContent = "✕";
  rm.title = "Remove";
  rm.addEventListener("click", (event) => {
    // The chip's own click would reopen what was just removed.
    event.stopPropagation();
    removeRadiusFilter(rf.id, onChange);
  });
  item.appendChild(rm);
  return item;
}

/** The active rule, opened in place.
 *
 * Deliberately does not re-render itself as the user types: the list is
 * rebuilt from scratch on every change, which would take the focused
 * field out from under them mid-edit. Only activating, removing, or
 * pressing Done rebuilds.
 */
function radiusEditor(rf, onChange) {
  const box = document.createElement("div");
  box.className = "radius-item radius-item-editing";
  // So a live update can confirm it is patching the row it means to
  // rather than whichever editor happens to be open.
  box.dataset.ruleId = rf.id;

  // The chip keeps its label and its remove button while open, with the
  // fields added beneath. Replacing the chip wholesale hid both: the
  // rule being edited no longer said what it was, and deleting it meant
  // closing the editor first.
  const head = document.createElement("div");
  head.className = "radius-item-head";
  const swatch = radiusSwatch(rf);
  head.appendChild(swatch);
  const text = document.createElement("span");
  text.className = "radius-item-text";
  text.textContent = radiusLabel(rf);
  const rm = document.createElement("button");
  rm.className = "radius-remove";
  rm.textContent = "✕";
  rm.title = "Remove";
  rm.addEventListener("click", () => removeRadiusFilter(rf.id, onChange));
  head.append(text, rm);
  box.appendChild(head);

  const row = document.createElement("div");
  row.className = "radius-edit-row";

  const center = document.createElement("input");
  center.className = "radius-center";
  center.value = rf.center;
  center.setAttribute("aria-label", "Center");

  const nm = document.createElement("input");
  nm.className = "radius-nm";
  nm.type = "number";
  nm.min = "0";
  nm.value = rf.radius_nm;
  nm.setAttribute("aria-label", "Radius in nautical miles");

  const mode = document.createElement("select");
  mode.className = "radius-mode";
  for (const [value, text] of [["include", "Include"], ["exclude", "Exclude"]]) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = text;
    mode.appendChild(opt);
  }
  mode.value = rf.mode;

  const done = document.createElement("button");
  done.className = "btn btn-small";
  done.textContent = "Done";

  row.append(center, nm, mode, done);
  box.appendChild(row);

  const error = document.createElement("div");
  error.className = "field-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  box.appendChild(error);

  function clearError() {
    error.hidden = true;
    error.textContent = "";
    center.classList.remove("invalid");
    center.removeAttribute("aria-invalid");
  }
  function showError(message) {
    error.textContent = message;
    error.hidden = false;
    center.classList.add("invalid");
    center.setAttribute("aria-invalid", "true");
  }
  center.addEventListener("input", clearError);

  // Live, on input: the counter is the only feedback a radius has until
  // the map lands, and waiting for a commit turns tuning a number into
  // guess-and-check.
  nm.addEventListener("input", () => {
    const value = parseFloat(nm.value);
    if (!Number.isFinite(value) || value <= 0) return;
    rf.radius_nm = value;
    text.textContent = radiusLabel(rf);
    scheduleQuery();
  });
  mode.addEventListener("change", () => {
    rf.mode = mode.value;
    text.textContent = radiusLabel(rf);
    swatch.dataset.mode = rf.mode;
    scheduleQuery();
  });

  // On commit rather than on input: every keystroke of "LAX" is its own
  // unresolvable centre, and each would clear the rule.
  async function commitCenter() {
    const typed = center.value.trim();
    if (!typed || typed === rf.center) return;
    try {
      const res = await api(`/api/resolve-center?center=${encodeURIComponent(typed)}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        showError(body.detail || "Couldn't find that location.");
        center.value = rf.center; // the rule keeps the centre it had
        return;
      }
      clearError();
      rf.center = body.center || typed;
      text.textContent = radiusLabel(rf);
      // Cached so the map can draw the ring without resolving it again.
      // Display only; buildFilterPayload strips it.
      rf.lat = body.lat;
      rf.lon = body.lon;
      center.value = rf.center;
      scheduleQuery();
    } catch {
      showError("Couldn't check that location.");
      center.value = rf.center;
    }
  }
  center.addEventListener("blur", commitCenter);
  center.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitCenter();
    }
  });

  done.addEventListener("click", () => {
    setActiveRadius(null);
    onChange();
  });

  return box;
}


function renderRadiusFilters(container) {
  // Outside the accordion deliberately: this is a form you fill in, not
  // a selection set you pick from, so there's no list to collapse and no
  // "n selected" to summarise.
  const wrap = document.createElement("div");
  wrap.className = "radius-block";
  const label = document.createElement("div");
  label.className = "filter-group-title";
  label.textContent = "Geographic Radius";
  // The map is another way to edit these same rules, so it is offered
  // where they are, not from the topbar.
  const mapToggle = document.createElement("button");
  mapToggle.type = "button";
  mapToggle.className = "text-action radius-map-toggle";
  mapToggle.textContent = "Open map";
  mapToggle.addEventListener("click", openRadiusMap);
  label.appendChild(mapToggle);
  wrap.appendChild(label);

  const list = document.createElement("div");
  wrap.appendChild(list);

  function renderList() {
    list.innerHTML = "";
    for (const rf of selected.radiusFilters) {
      list.appendChild(
        rf.id && rf.id === activeRadiusId
          ? radiusEditor(rf, renderList)
          : radiusChip(rf, renderList)
      );
    }
  }
  renderList();

  const form = document.createElement("div");
  form.className = "radius-form";
  const centerInput = document.createElement("input");
  centerInput.className = "radius-center";
  // "Airport ID or lat,lon" doesn't fit any width this field can have in
  // a 336px rail, so the second half moves to the tooltip rather than
  // being silently clipped.
  centerInput.placeholder = "Airport ID";
  const CENTER_TIP = "An airport ID (LAX), or a latitude,longitude pair (33.94,-118.41).";
  tip(centerInput, CENTER_TIP);
  const radiusInput = document.createElement("input");
  radiusInput.className = "radius-nm";
  radiusInput.type = "number";
  radiusInput.placeholder = "NM";
  radiusInput.min = "0";
  const modeSelect = document.createElement("select");
  modeSelect.className = "radius-mode";
  for (const [value, text] of [["include", "Include"], ["exclude", "Exclude"]]) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = text;
    modeSelect.appendChild(opt);
  }
  const addBtn = document.createElement("button");
  addBtn.className = "btn btn-small";
  addBtn.textContent = "Add";

  // The centre is the only free-text field in the rail. An unresolvable
  // one used to be accepted and then fail the whole query, so a typo
  // here blanked the counter and every other filter's result under a
  // generic "Query failed". Check it first and keep the complaint on the
  // field that caused it.
  const error = document.createElement("div");
  error.className = "field-error";
  error.setAttribute("role", "alert");
  error.hidden = true;

  function clearError() {
    error.hidden = true;
    error.textContent = "";
    centerInput.classList.remove("invalid");
    centerInput.removeAttribute("aria-invalid");
    centerInput.setAttribute("data-tip", CENTER_TIP);
  }
  function showError(message) {
    error.textContent = message;
    error.hidden = false;
    centerInput.classList.add("invalid");
    centerInput.setAttribute("aria-invalid", "true");
    // The field's own tooltip opens on focus and renders in exactly the
    // spot the error occupies, covering it. Suspend it while there is an
    // error: the error is the more specific of the two, and clearError
    // hands the tip back as soon as the user starts retyping.
    centerInput.removeAttribute("data-tip");
    centerInput.focus();
  }
  centerInput.addEventListener("input", clearError);

  async function addRadiusFilter() {
    const center = centerInput.value.trim();
    const radiusNm = parseFloat(radiusInput.value);
    if (!center) return showError("Enter an airport ID or lat,lon.");
    if (!Number.isFinite(radiusNm) || radiusNm <= 0) return showError("Enter a distance in NM.");

    let resolved = center;
    let resolvedLat = null;
    let resolvedLon = null;
    addBtn.disabled = true;
    try {
      const res = await api(`/api/resolve-center?center=${encodeURIComponent(center)}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return showError(body.detail || "Couldn't find that location.");
      // Store what the server matched, not what was typed, so the chip
      // reads "60nm of LAX" for someone who typed "lax".
      resolved = body.center || center;
      resolvedLat = body.lat;
      resolvedLon = body.lon;
    } catch {
      return showError("Couldn't check that location.");
    } finally {
      addBtn.disabled = false;
    }

    clearError();
    // Not activated: the typed form is the manual path, and someone who
    // has just filled it in has already said what they wanted.
    selected.radiusFilters.push({
      id: newRadiusId(),
      center: resolved,
      radius_nm: radiusNm,
      mode: modeSelect.value,
      lat: resolvedLat,
      lon: resolvedLon,
    });
    centerInput.value = "";
    radiusInput.value = "";
    renderList();
    scheduleQuery();
  }

  addBtn.addEventListener("click", addRadiusFilter);
  for (const input of [centerInput, radiusInput]) {
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        addRadiusFilter();
      }
    });
  }
  form.append(centerInput, radiusInput, modeSelect, addBtn);
  wrap.appendChild(form);
  wrap.appendChild(error);

  container.appendChild(wrap);
}

// ---------- custom entries & group setup ----------
//
// Custom entries (spec §5): a user's hand-added frequencies from YCE-46,
// preserved across regeneration by importing their full current radio
// export and keeping only what doesn't match the app's 6 fixed group
// names. Held server-side (persisted across restarts); this module just
// mirrors that state for display.

async function loadCustomEntries() {
  const body = await (await api("/api/custom-entries")).json();
  customEntries = body.entries;
}


async function importCustomEntriesFile(file) {
  const res = await api("/api/custom-entries/import", {
    method: "POST",
    body: file,
    headers: { "Content-Type": "application/xml" },
  });
  if (res.status === 422) {
    const body = await res.json();
    showBlockedImportModal(body.detail);
    return;
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    await showMessage(
      "Import failed",
      body.detail || "The file couldn't be read as a YCE-46 export.",
    );
    return;
  }
  const body = await res.json();
  const kept = body.entries.length - customEntries.length;
  customEntries = body.entries;
  await loadGroups();
  await runQuery();

  // An import that returns silently gives no confirmation of *which*
  // entries were kept, and the split matters: everything filed under one
  // of the app's own group names is discarded on the way in, so a file
  // made entirely of those keeps nothing at all. That case used to be
  // explained by a modal; without one it would look like the import
  // simply did nothing.
  if (body.entries.length === 0) {
    flashGroupsNote(
      "Nothing was kept from that file. Every entry in it used one of the " +
      "group names this app generates, so they count as previously generated " +
      "entries -- they will be recreated when you generate. Only entries in " +
      "your own group names are kept."
    );
  } else {
    const groups = new Set(body.entries.map((e) => e.group)).size;
    flashGroupsNote(
      `Imported ${body.entries.length} ${body.entries.length === 1 ? "entry" : "entries"} ` +
      `across ${groups} ${groups === 1 ? "group" : "groups"}.` +
      (kept < 0 ? " This replaced what was held before." : "")
    );
  }
}


function showBlockedImportModal({ groups, found, available }) {
  const modal = document.getElementById("blocked-import-modal");
  const box = modal.querySelector(".modal-box");
  box.innerHTML = "";

  const head = modalHeader("Too many custom groups");
  head.querySelector("h2").classList.add("blocked-title");
  box.appendChild(head);

  const scroll = document.createElement("div");
  scroll.className = "modal-scroll blocked-body";

  const p1 = document.createElement("p");
  p1.textContent = `Your imported file uses more distinct custom group names than the radio has room for. The FTA-850 has 9 total slots -- 6 are permanently reserved for this app's standard scheme, leaving ${available} remaining slots for anything else.`;
  scroll.appendChild(p1);

  // The offending names listed plainly: the remedy below asks the user
  // to consolidate them, which needs knowing which they are.
  const list = document.createElement("ul");
  list.className = "blocked-list";
  for (const g of groups) {
    const li = document.createElement("li");
    li.textContent = g;
    list.appendChild(li);
  }
  scroll.appendChild(list);

  const p2 = document.createElement("p");
  p2.className = "blocked-tally";
  p2.textContent = `Found: ${found} distinct custom groups. Available: ${available}. Over by: ${found - available}.`;
  scroll.appendChild(p2);

  const p3 = document.createElement("p");
  p3.textContent = `In YCE-46, consolidate these ${found} groups down to ${available} or fewer -- merge entries into fewer groups, or delete ones you don't need -- then re-export and re-import.`;
  scroll.appendChild(p3);
  box.appendChild(scroll);

  const footer = document.createElement("div");
  footer.className = "modal-footer";
  const actionsRow = document.createElement("div");
  actionsRow.className = "modal-actions";
  const closeBtn = document.createElement("button");
  closeBtn.className = "btn";
  closeBtn.textContent = "Close";
  closeBtn.addEventListener("click", () => modal.classList.add("hidden"));
  actionsRow.appendChild(closeBtn);
  footer.appendChild(actionsRow);
  box.appendChild(footer);

  modal.classList.remove("hidden");
}

/** The group-setup instructions themselves, shared by the topbar's
 * reference modal and the pre-generate confirmation gate. Kept in one
 * place deliberately: two copies of this text would drift, and the whole
 * point of the confirmation is that it says the same thing.
 */
/** The instruction body, shared by the topbar's reference modal and the
 * pre-generate gate.
 *
 * Three visually separated zones rather than one block of prose -- the
 * consequence, the one thing to open, and the names themselves. As a
 * single wall of text this wasn't getting read, which matters because a
 * wrong group name fails silently.
 */
// ---------- about ----------
//
// The copy lives in afp/about.py and arrives over /api/about, the same
// way category labels and status names do.

let aboutCopy = null;
const ABOUT_PAGES = 2;

/** The About screen. Shown once ahead of the load screen on a fresh
 * install, and on demand from the topbar thereafter -- one component for
 * both, so the two can't drift.
 *
 * Two pages: what the app is, then how it fits around a YCE-46 session.
 * The header and footer are built once and only the body is re-rendered
 * on a page turn, so the primary button keeps its focus and position.
 */
async function showAboutModal({ firstRun = false } = {}) {
  const modal = document.getElementById("about-modal");
  const box = modal.querySelector(".modal-box");

  if (!aboutCopy) {
    try {
      aboutCopy = await (await api("/api/about")).json();
    } catch {
      return; // nothing worth showing an empty dialog for
    }
  }

  let page = 1;

  box.innerHTML = "";
  box.appendChild(modalHeader("FTA-850 Frequency Manager"));

  // modal-scroll is what sits between the pinned header and footer.
  const body = document.createElement("div");
  body.className = "modal-scroll about-body";
  box.appendChild(body);

  const footer = document.createElement("div");
  footer.className = "modal-footer";
  const actionsRow = document.createElement("div");
  actionsRow.className = "modal-actions";

  const closeBtn = document.createElement("button");
  closeBtn.className = "btn btn-primary";
  // On a first run this is the step before the load screen, so it reads
  // as moving forward rather than dismissing something.
  closeBtn.textContent = firstRun ? "Get started" : "Close";
  closeBtn.addEventListener("click", () => {
    modal.classList.add("hidden");
    if (!aboutAcknowledged) acknowledgeAbout();
  });

  const nav = document.createElement("div");
  nav.className = "about-nav";
  const prev = document.createElement("button");
  prev.className = "about-arrow";
  prev.type = "button";
  prev.textContent = "←";
  prev.setAttribute("aria-label", "Previous page");
  const indicator = document.createElement("span");
  indicator.className = "about-page-count";
  const next = document.createElement("button");
  next.className = "about-arrow";
  next.type = "button";
  next.textContent = "→";
  next.setAttribute("aria-label", "Next page");
  nav.append(prev, indicator, next);

  actionsRow.append(closeBtn, nav);
  footer.appendChild(actionsRow);
  box.appendChild(footer);

  function turnTo(n) {
    page = Math.min(ABOUT_PAGES, Math.max(1, n));
    renderAboutPage(body, page);
    // Back to the top: a page turn is new content, and leaving it
    // scrolled to wherever the last page ended hides the beginning.
    body.scrollTop = 0;
    indicator.textContent = `${page} / ${ABOUT_PAGES}`;
    prev.disabled = page === 1;
    next.disabled = page === ABOUT_PAGES;
  }
  prev.addEventListener("click", () => turnTo(page - 1));
  next.addEventListener("click", () => turnTo(page + 1));

  turnTo(1);
  modal.classList.remove("hidden");
  closeBtn.focus();
}

function renderAboutPage(body, page) {
  body.innerHTML = "";
  if (page === 1) appendAboutOverview(body);
  else appendAboutWorkflow(body);
}

/** A green section heading, the same rank the FILTERS header uses --
 * green marks a major section of the app wherever it appears. Written
 * in sentence case; the stylesheet does the uppercasing.
 */
function aboutHeading(text) {
  const h3 = document.createElement("h3");
  h3.textContent = text;
  return h3;
}

function appendAboutOverview(body) {
  body.appendChild(aboutHeading("What it does"));

  for (const text of aboutCopy.intro) {
    const p = document.createElement("p");
    appendLinkedText(p, text, aboutCopy.intro_links || []);
    body.appendChild(p);
  }

  body.appendChild(aboutHeading("How it does it"));

  const ul = document.createElement("ul");
  ul.className = "about-features";
  for (const feature of aboutCopy.features) {
    const li = document.createElement("li");
    const b = document.createElement("b");
    b.textContent = feature.lead;
    li.append(b, document.createTextNode(" " + feature.text));
    ul.appendChild(li);
  }
  body.appendChild(ul);

  const meta = document.createElement("div");
  meta.className = "about-meta";
  const build = document.createElement("div");
  build.textContent = `Version ${aboutCopy.app_version} — ${aboutCopy.release_date}`;
  const author = document.createElement("div");
  author.textContent = `Created by ${aboutCopy.author}`;
  const contact = document.createElement("div");
  contact.append(document.createTextNode("Questions, comments or suggestions: "));
  const mail = document.createElement("a");
  mail.href = `mailto:${aboutCopy.contact_email}`;
  mail.textContent = aboutCopy.contact_email;
  contact.appendChild(mail);
  meta.append(build, author, contact);
  body.appendChild(meta);
}

function appendAboutWorkflow(body) {
  body.appendChild(aboutHeading("Workflow"));

  // Same links as the intro paragraphs: this line names the programming
  // software too, and a phrase that links on page 1 should link here.
  const lead = document.createElement("p");
  appendLinkedText(lead, aboutCopy.workflow_intro, aboutCopy.intro_links || []);
  body.appendChild(lead);

  const ol = document.createElement("ol");
  ol.className = "about-workflow";
  for (const step of aboutCopy.workflow_steps) {
    const li = document.createElement("li");
    appendWorkflowStep(li, step, aboutCopy.workflow_actions || []);
    ol.appendChild(li);
  }
  body.appendChild(ol);
}

/** Appends `text` to `el`, rendering **double-asterisk** runs in bold.
 * The markers travel in the copy so the emphasis lives with the words
 * rather than being reconstructed from positions here.
 */
function appendWorkflowStep(el, text, actions) {
  const parts = text.split("**");
  parts.forEach((part, i) => {
    if (!part) return;
    // Odd indices are what sat between a pair of markers.
    if (i % 2 === 1) {
      const b = document.createElement("b");
      b.textContent = part;
      el.appendChild(b);
    } else {
      // Only the unmarked runs are scanned for actions: a phrase that
      // is already emphasised is describing a YCE-46 menu, not naming
      // something in this app.
      appendActionText(el, part, actions);
    }
  });
}

/** What each action name in the copy actually opens. */
const ABOUT_ACTIONS = {
};

/** Appends `text`, turning any of `actions`' phrases into a button that
 * opens the thing it names.
 *
 * A button rather than an anchor: it goes nowhere, and the group-setup
 * modal opens over the About one -- it sits later in the document, so it
 * stacks on top and closing it leaves the reader back on this step.
 */
function appendActionText(el, text, actions) {
  let rest = text;
  while (rest) {
    let best = null;
    for (const entry of actions) {
      const at = rest.indexOf(entry.phrase);
      if (at !== -1 && (best === null || at < best.at)) best = { at, entry };
    }
    const handler = best && ABOUT_ACTIONS[best.entry.action];
    if (!best || !handler) break;

    if (best.at > 0) el.appendChild(document.createTextNode(rest.slice(0, best.at)));
    const button = document.createElement("button");
    button.type = "button";
    button.className = "text-link";
    button.textContent = best.entry.phrase;
    button.addEventListener("click", handler);
    el.appendChild(button);
    rest = rest.slice(best.at + best.entry.phrase.length);
  }
  if (rest) el.appendChild(document.createTextNode(rest));
}

/** Appends `text` to `el`, turning any of `links`' phrases into anchors.
 *
 * The paragraphs arrive as plain text and the links are described
 * separately, so the copy stays free of markup. Takes the earliest match
 * on each pass so several links in one paragraph still come out in order.
 */
function appendLinkedText(el, text, links) {
  let rest = text;
  while (rest) {
    let best = null;
    for (const link of links) {
      const at = rest.indexOf(link.phrase);
      if (at !== -1 && (best === null || at < best.at)) best = { at, link };
    }
    if (!best) break;

    if (best.at > 0) el.appendChild(document.createTextNode(rest.slice(0, best.at)));
    const a = document.createElement("a");
    a.href = best.link.url;
    a.target = "_blank";
    // Without this the opened page can reach back through window.opener.
    a.rel = "noopener noreferrer";
    a.textContent = best.link.phrase;
    el.appendChild(a);
    rest = rest.slice(best.at + best.link.phrase.length);
  }
  if (rest) el.appendChild(document.createTextNode(rest));
}

async function acknowledgeAbout() {
  // Remembered server-side beside the group-setup flag, so it survives a
  // reinstall of the app and a cleared webview store alike.
  aboutAcknowledged = true;
  try {
    await api("/api/about/acknowledge", { method: "POST" });
  } catch {
    // Worst case it shows once more next launch -- not worth surfacing.
  }
}

/** Pinned modal header. The body between this and the footer scrolls,
 * so the title and the buttons stay reachable at any window size. */
function modalHeader(title, subtitle) {
  const head = document.createElement("div");
  head.className = "modal-head";
  const h2 = document.createElement("h2");
  h2.textContent = title;
  head.appendChild(h2);
  if (subtitle) {
    const sub = document.createElement("p");
    sub.className = "modal-sub";
    sub.textContent = subtitle;
    head.appendChild(sub);
  }
  return head;
}


// ---------- the radius map, in a window of its own ----------
//
// The map is a separate document (/map) in a separate window, so none
// of its drawing lives here. What is left is opening it, and keeping
// this window's filters in step with edits made over there.

let mapWindow = null; // the browser-mode popup, when there is one

function inDesktopShell() {
  return !!(window.pywebview && window.pywebview.api && window.pywebview.api.open_map_window);
}

/** Resolves once pywebview's bridge exists, or false if it never does.
 *
 * `inDesktopShell()` is enough for a button, which is clicked long after
 * the page settles. It is not enough at load: pywebview injects the api
 * object and then fires `pywebviewready`, and a check that runs first
 * reads the desktop app as a browser. The timeout is what makes the
 * same code answer in a real browser, where the event never comes.
 */
function pywebviewReady(timeoutMs = 3000) {
  if (inDesktopShell()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const settle = () => {
      clearTimeout(timer);
      window.removeEventListener("pywebviewready", settle);
      resolve(inDesktopShell());
    };
    const timer = setTimeout(settle, timeoutMs);
    window.addEventListener("pywebviewready", settle, { once: true });
  });
}

// Once per page load. initWorkspace() also runs after a cycle is
// fetched mid-session, and a second restore there would raise the map
// window over the main one just as the new cycle finished loading.
let mapRestoreAttempted = false;

/** Reopens the map window if it was open when the app last closed.
 *
 * Deliberately here rather than at startup in the shell: the map has
 * nothing to draw until a cycle is loaded, and on a fresh install it
 * would open over the About screen. This runs at the end of
 * initWorkspace(), which is the first moment both are true.
 *
 * Desktop only. A browser blocks window.open outside a user gesture, so
 * in browser mode the map is always opened by the button.
 */
async function restoreRadiusMap() {
  if (mapRestoreAttempted) return;
  mapRestoreAttempted = true;
  if (!aboutAcknowledged) return;
  if (!(await pywebviewReady())) return;
  if (!window.pywebview.api.restore_map_window) return;
  try {
    await window.pywebview.api.restore_map_window();
  } catch {
    // The window not coming back is not worth a message: the button is
    // right there in the rail.
  }
}

/** Opens the map window, or brings back the one already open.
 *
 * Deliberately not a toggle. The window has its own close button, and
 * the user can close it there -- which this side is never told about,
 * so a toggle would sit on "Close map" pointing at a window that is
 * already gone. "Open map" is true either way.
 */
async function openRadiusMap() {
  if (inDesktopShell()) {
    try {
      await window.pywebview.api.open_map_window();
    } catch {
      showMessage("Map window", "The map window could not be opened.");
    }
    return;
  }

  // Naming the window is what makes a second click raise the first one
  // rather than open another.
  mapWindow = window.open("/map", "afp-radius-map", "popup,width=900,height=700");
  if (!mapWindow) {
    // Nothing to fall back to: the map has no docked placement any
    // more, so the only way through is for the user to allow it.
    showMessage(
      "Map window",
      "Your browser blocked the map window. Allow pop-ups for this page and try again."
    );
    return;
  }
  mapWindow.focus();
}

// ---------- staying in step with the map window ----------
//
// Both windows write filters to the server and poll for what changed.
// The one rule that keeps them from fighting: a change this window
// caused comes back on the next poll, and applying it again would
// re-persist it and bounce it back forever. So every write carries
// CLIENT_ID and every poll ignores anything stamped with it.

const CLIENT_ID = `main-${Math.random().toString(36).slice(2, 10)}`;
// Polled whether or not a map window is open. Whether one is cannot be
// known from here -- a reload of this window loses the handle, and the
// desktop shell owns its windows -- and a poll that finds nothing is
// two integers over localhost. Guessing wrong would mean the two
// windows silently stop talking, which is far worse than the request.
const SYNC_POLL_MS = 400;

let filtersRevision = -1;
let uiRevision = -1;

/** Replaces the rail's rules with the map window's, keeping what the
 * server does not store.
 *
 * Only the radius rules are taken. Everything else in the rail is
 * edited here and nowhere else, and replacing all of `selected` would
 * close an open accordion group and lose the scroll position for a
 * change that never touched it.
 */
function applyRemoteRadiusFilters(incoming) {
  const positions = new Map(selected.radiusFilters.map((r) => [r.id, r]));
  selected.radiusFilters = (incoming || []).map((r) => {
    const rule = { ...r };
    if (!rule.id) rule.id = newRadiusId();
    // lat/lon are this window's cache for drawing; the server neither
    // stores nor returns them.
    const had = positions.get(rule.id);
    if (had && had.center === rule.center) {
      rule.lat = had.lat;
      rule.lon = had.lon;
    }
    return rule;
  });
}

async function pollForRemoteChanges() {
  try {
    const res = await fetch(`/api/sync?filters_since=${filtersRevision}&ui_since=${uiRevision}`);
    if (!res.ok) return;
    const body = await res.json();

    let changed = false;
    filtersRevision = body.filters_revision;
    if (body.filters && body.filters_source !== CLIENT_ID) {
      applyRemoteRadiusFilters(body.filters.radius_filters);
      changed = true;
    }

    uiRevision = body.ui_revision;
    if (body.ui && body.ui_source !== CLIENT_ID) {
      const next = body.ui.active_radius_id;
      if (next !== activeRadiusId) {
        activeRadiusId = next;
        changed = true;
      }
    }

    if (changed) {
      renderFilters();
      // Applied, not made here: re-persisting it is what starts the loop.
      runQuery({ persist: false });
    }
  } catch {
    // The map window or the server went away. Nothing useful to do;
    // the next tick tries again.
  }
}

setInterval(pollForRemoteChanges, SYNC_POLL_MS);

// ---------- memory groups ----------
//
// The radio has 9 group slots. Six carry whichever naming scheme is
// active and the app fills them; three are the user's own, named here
// and filled by copying rows into them.
//
// The export declares all of these in a <GROUPS> block, which is what
// removed the old "go and rename six groups in YCE-46 first" step.

let groupsState = null;

async function loadGroups() {
  // Checked rather than assumed: a non-ok response still parses as JSON
  // -- an error body -- and assigning that produced a groupsState with
  // no schemes on it, which threw mid-render and took the rest of the
  // workspace down with it.
  try {
    const res = await api("/api/groups");
    groupsState = res.ok ? await res.json() : null;
  } catch {
    groupsState = null;
  }
  renderGroupsBar();
}

const SCHEME_LABELS = {
  alphabetical: "By airport ID",
  category: "By frequency type",
};

function renderGroupsBar() {
  const bar = document.getElementById("groups-bar");
  bar.innerHTML = "";
  bar.classList.toggle("hidden", !groupsState);
  if (!groupsState) return;

  // Two rows, each answering the same question about a different half
  // of the radio's nine slots: who names these. Yours first, because
  // your entries are the first rows in the results below.
  const yours = document.createElement("div");
  yours.className = "groups-row";
  const app = document.createElement("div");
  app.className = "groups-row";

  const yoursLabel = document.createElement("span");
  yoursLabel.className = "groups-kicker yours";
  yoursLabel.textContent = "Your groups";
  yours.appendChild(yoursLabel);

  groupsState.custom_slots.forEach((slot, offset) => {
    const wrap = document.createElement("span");
    wrap.className = "slot-field";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "slot-input";
    input.value = slot.name || "";
    input.placeholder = `Group ${slot.slot + 1}`;
    input.maxLength = groupsState.max_group_name_length;
    input.title = slot.entry_count
      ? `${slot.entry_count} ${slot.entry_count === 1 ? "entry" : "entries"}`
      : "Empty -- right-click rows in the table to copy frequencies in";
    input.addEventListener("change", () => renameSlot(offset, input.value));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") input.blur();
    });
    wrap.appendChild(input);

    if (slot.entry_count) {
      const count = document.createElement("span");
      count.className = "slot-count";
      count.textContent = slot.entry_count;
      wrap.appendChild(count);
    }
    yours.appendChild(wrap);
  });

  yours.appendChild(helpIcon(
    "Three slots that are yours to name. Right-click rows in the table to " +
    "copy frequencies into one, or import your radio's own export to bring " +
    "its groups in. All nine group names are written into the XML, so " +
    "nothing needs renaming in YCE-46.",
    "your groups",
  ));

  // Pushed right, against the import that is the other way of filling
  // these slots.
  // Counts what is held, not what was imported: these slots fill by
  // copying rows in as well, so "imported" would misdescribe half of
  // the ways an entry gets here.
  const held = document.createElement("span");
  held.className = "groups-held";
  held.textContent = customEntries.length
    ? `${customEntries.length} ${customEntries.length === 1 ? "entry" : "entries"} held`
    : "No entries yet";
  yours.appendChild(held);

  const importBtn = document.createElement("button");
  importBtn.className = "btn btn-small";
  importBtn.textContent = "Import XML";
  importBtn.title = "Read a memory-book export from your radio and keep its own groups";
  importBtn.addEventListener("click", () =>
    document.getElementById("custom-import-input").click()
  );
  yours.appendChild(importBtn);

  const appLabel = document.createElement("span");
  appLabel.className = "groups-kicker";
  appLabel.textContent = "App groups";
  app.appendChild(appLabel);

  // Segmented pair rather than a dropdown: two options and both fit, so
  // hiding one behind a click buys nothing.
  const seg = document.createElement("div");
  seg.className = "seg";
  for (const name of Object.keys(groupsState.schemes)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "seg-btn" + (name === groupsState.scheme ? " on" : "");
    btn.textContent = SCHEME_LABELS[name] || name;
    btn.title = groupsState.schemes[name].join("  ");
    btn.addEventListener("click", () => setScheme(name));
    seg.appendChild(btn);
  }
  app.appendChild(seg);

  // The one element allowed to give way: a preview of names that appear
  // in full in the table's Group column, so an ellipsis costs nothing.
  const presets = document.createElement("span");
  presets.className = "groups-preview";
  presets.textContent = groupsState.preset_names.join("  ");
  presets.title = presets.textContent;
  app.appendChild(presets);

  bar.append(yours, app);
}

async function setScheme(scheme) {
  if (!groupsState || scheme === groupsState.scheme) return;
  const res = await api("/api/groups/scheme", {
    method: "PUT",
    body: JSON.stringify({ scheme }),
  });
  if (!res.ok) return;
  groupsState = await res.json();
  renderGroupsBar();
  // The entries do not move; the names they are filed under do. Re-run
  // so the Group column and the breakdown agree with the new scheme.
  await runQuery();
}

async function renameSlot(offset, name) {
  const res = await api(`/api/groups/custom/${offset}`, {
    method: "PUT",
    body: JSON.stringify({ name }),
  });
  if (!res.ok) return;
  const before = groupsState.custom_slots[offset].name;
  groupsState = await res.json();
  const after = groupsState.custom_slots[offset].name;
  renderGroupsBar();
  // A name colliding with a scheme's or another slot's is suffixed
  // rather than refused, so say so -- silently showing something other
  // than what was typed reads as the field having eaten the input.
  if (after && name.trim() && after !== name.trim()) {
    flashGroupsNote(`"${name.trim()}" is reserved -- used "${after}" instead.`);
  }
  if (before !== after) await runQuery();
}

function flashGroupsNote(text) {
  const bar = document.getElementById("groups-bar");
  bar.querySelectorAll(".groups-note").forEach((n) => n.remove());
  const note = document.createElement("div");
  note.className = "groups-note";
  note.textContent = text;
  bar.appendChild(note);
  setTimeout(() => note.remove(), 6000);
}




// ---------- confirmations the app draws itself ----------
//
// window.confirm and window.alert are not usable in this app. The Edge
// WebView2 backend pywebview uses on Windows suppresses native JS
// dialogs, so confirm() returned false immediately without the user
// ever being asked -- the action was correctly cancelled, but nobody
// had cancelled it. alert() went the same way, silently: an import
// failure reported nothing at all.
//
// Both are replaced by the modal the rest of the app already uses.

/** Resolves true if the user confirms, false on cancel, Escape or an
 * outside click. */
function askConfirm({ title, message, confirmLabel = "Confirm", danger = false }) {
  return new Promise((resolve) => {
    const modal = document.getElementById("confirm-modal");
    const box = modal.querySelector(".modal-box");
    box.innerHTML = "";
    box.appendChild(modalHeader(title));

    const body = document.createElement("div");
    body.className = "modal-scroll confirm-body";
    body.textContent = message;
    box.appendChild(body);

    let settled = false;
    const finish = (answer) => {
      if (settled) return; // a double-fire must not resolve twice
      settled = true;
      modal.classList.add("hidden");
      document.removeEventListener("keydown", onKeydown);
      modal.removeEventListener("click", onBackdrop);
      resolve(answer);
    };
    function onKeydown(event) {
      if (event.key === "Escape") finish(false);
    }
    function onBackdrop(event) {
      if (event.target === modal) finish(false);
    }

    const footer = document.createElement("div");
    footer.className = "modal-footer";
    const actions = document.createElement("div");
    actions.className = "modal-actions";

    const cancel = document.createElement("button");
    cancel.className = "btn";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => finish(false));

    const go = document.createElement("button");
    go.className = "btn btn-primary" + (danger ? " btn-danger" : "");
    go.textContent = confirmLabel;
    go.addEventListener("click", () => finish(true));

    actions.append(cancel, go);
    footer.appendChild(actions);
    box.appendChild(footer);

    document.addEventListener("keydown", onKeydown);
    modal.addEventListener("click", onBackdrop);
    modal.classList.remove("hidden");
    // Cancel takes focus, not the destructive button: Enter should not
    // complete something irreversible the user has not read yet.
    cancel.focus();
  });
}

/** A notice with nothing to decide. */
function showMessage(title, message) {
  return askConfirm({ title, message, confirmLabel: "OK" });
}


// ---------- row selection and the copy menu ----------
//
// Rows are picked with checkboxes and acted on from a right-click menu.
// Selection is by tag name rather than row index: the table re-renders
// on every query, and an index would then point at a different
// frequency than the one that was ticked.

let selectedTags = new Set();
// The rows currently rendered, keyed so the menu can act on a selection
// without reading it back out of the DOM.
let renderedByTag = new Map();

/** A key that identifies one row.
 *
 * Not the tag name: tag names are only unique *within* a group, which
 * is the rule the XML writer enforces, so a frequency copied into a
 * custom group shares its tag with the generated row it came from. Keyed
 * on the tag alone those two rows collided in the map -- one of them
 * vanished from the selection, ticking either ticked both, and delete
 * could resolve to the wrong one of the pair.
 *
 * Custom rows key on their index in the held entries, which is what
 * delete addresses anyway; generated rows on group plus tag, which the
 * uniqueness rule makes safe.
 */
function rowKey(e) {
  return e.is_custom ? `c:${e.custom_index}` : `g:${e.group}:${e.tag_name}`;
}

function selectionEntries() {
  return [...selectedTags].map((t) => renderedByTag.get(t)).filter(Boolean);
}

function updateSelectionUi() {
  const rows = document.querySelectorAll("#results-body tr");
  for (const tr of rows) {
    const on = selectedTags.has(tr.dataset.key);
    tr.classList.toggle("row-selected", on);
    const cb = tr.querySelector(".row-check");
    if (cb) cb.checked = on;
  }
  const all = document.getElementById("select-all-rows");
  const total = renderedByTag.size;
  const picked = [...selectedTags].filter((t) => renderedByTag.has(t)).length;
  all.checked = total > 0 && picked === total;
  all.indeterminate = picked > 0 && picked < total;
}

// The last row ticked without shift. Shift-clicking selects from here
// to wherever was clicked, and this deliberately does not move when it
// does -- so a range can be resized by shift-clicking again rather than
// having to start over.
let anchorKey = null;

function toggleRow(key, on) {
  if (on) selectedTags.add(key);
  else selectedTags.delete(key);
  anchorKey = key;
  updateSelectionUi();
}

/** Selects every row between the anchor and `key`, inclusive.
 *
 * Replaces the selection rather than adding to it, which is what
 * Explorer and Gmail do and what makes a mis-aimed range recoverable by
 * shift-clicking somewhere else instead of undoing row by row.
 *
 * Order comes from renderedByTag, which is a Map built in render order,
 * so "between" means what it looks like on screen -- including after a
 * re-sort, with no separate index to keep in step.
 */
function selectRangeTo(key) {
  const keys = [...renderedByTag.keys()];
  const from = keys.indexOf(anchorKey);
  const to = keys.indexOf(key);
  if (from === -1 || to === -1) {
    // The anchor has scrolled out of the result set since it was set.
    toggleRow(key, true);
    return;
  }
  const [lo, hi] = from <= to ? [from, to] : [to, from];
  selectedTags = new Set(keys.slice(lo, hi + 1));
  updateSelectionUi();
}

function clearSelection() {
  selectedTags.clear();
  anchorKey = null;
  updateSelectionUi();
}

/** The menu opened by right-clicking a row. */
function openRowMenu(event, key) {
  event.preventDefault();
  // Right-clicking outside the selection acts on the row under the
  // cursor instead -- matching what every file manager does, and
  // avoiding a copy that silently used a selection made minutes ago.
  if (!selectedTags.has(key)) {
    selectedTags = new Set([key]);
    updateSelectionUi();
  }

  const menu = document.getElementById("row-menu");
  menu.innerHTML = "";
  const chosen = selectionEntries();
  const count = chosen.length;
  const plural = count === 1 ? "frequency" : "frequencies";

  const head = document.createElement("div");
  head.className = "row-menu-head";
  head.textContent = `${count} ${plural} selected`;
  menu.appendChild(head);

  // Copy to... -- one row per custom slot, named or not.
  const copyLabel = document.createElement("div");
  copyLabel.className = "row-menu-label";
  copyLabel.textContent = "Copy to";
  menu.appendChild(copyLabel);

  for (const slot of (groupsState ? groupsState.custom_slots : [])) {
    const offset = slot.slot - 6;
    const item = document.createElement("button");
    item.type = "button";
    item.className = "row-menu-item";
    const name = document.createElement("span");
    name.textContent = slot.name || `Group ${slot.slot + 1}`;
    if (!slot.name) name.className = "row-menu-unnamed";
    item.appendChild(name);
    if (slot.entry_count) {
      const n = document.createElement("span");
      n.className = "row-menu-count";
      n.textContent = slot.entry_count;
      item.appendChild(n);
    }
    item.addEventListener("click", () => {
      closeRowMenu();
      copySelectionTo(offset, chosen);
    });
    menu.appendChild(item);
  }

  // Delete -- only ever offered for the user's own entries. A generated
  // one would reappear on the next query, so removing it would look
  // broken rather than protective.
  const deletable = chosen.filter((e) => e.custom_index !== null && e.custom_index !== undefined);
  if (deletable.length) {
    menu.appendChild(Object.assign(document.createElement("div"), { className: "row-menu-sep" }));
    const del = document.createElement("button");
    del.type = "button";
    del.className = "row-menu-item row-menu-danger";
    del.textContent = `Delete ${deletable.length} custom ${deletable.length === 1 ? "entry" : "entries"}`;
    del.addEventListener("click", () => {
      closeRowMenu();
      deleteCustomEntries(deletable);
    });
    menu.appendChild(del);
  }

  // Positioned at the cursor, then pulled back inside the window if it
  // would hang off the edge.
  menu.classList.remove("hidden");
  const { innerWidth: w, innerHeight: h } = window;
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(event.clientX, w - rect.width - 8)}px`;
  menu.style.top = `${Math.min(event.clientY, h - rect.height - 8)}px`;
}

function closeRowMenu() {
  document.getElementById("row-menu").classList.add("hidden");
}

async function copySelectionTo(offset, entries) {
  const res = await api("/api/groups/copy", {
    method: "POST",
    body: JSON.stringify({ slot: offset, entries }),
  });
  if (!res.ok) {
    flashGroupsNote("Copy failed.");
    return;
  }
  const result = await res.json();
  await loadGroups();
  await loadCustomEntries();
  await runQuery();

  // Collisions are reported rather than silently dropped: the tag name
  // has to be unique within a group, and the user is the only one who
  // can decide what to rename.
  if (result.skipped.length) {
    const names = result.skipped.slice(0, 3).join(", ");
    const more = result.skipped.length > 3 ? ` and ${result.skipped.length - 3} more` : "";
    flashGroupsNote(
      `Copied ${result.copied} to ${result.group}. Skipped ${result.skipped.length} ` +
      `already there: ${names}${more}. Rename to copy them in.`
    );
  } else {
    flashGroupsNote(`Copied ${result.copied} to ${result.group}.`);
  }
}

async function deleteCustomEntries(entries) {
  const n = entries.length;
  const ok = await askConfirm({
    title: `Delete ${n} custom ${n === 1 ? "entry" : "entries"}?`,
    message:
      "These were preserved from your radio or copied in here. Deleting them " +
      "removes them from every future export. This cannot be undone.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  // Highest index first, so each removal cannot shift the next one.
  const indexes = entries.map((e) => e.custom_index).sort((a, b) => b - a);
  for (const i of indexes) {
    await api(`/api/custom-entries/${i}`, { method: "DELETE" }).catch(() => {});
  }
  clearSelection();
  await loadGroups();
  await loadCustomEntries();
  await runQuery();
}

document.getElementById("select-all-rows").addEventListener("change", (e) => {
  if (e.target.checked) selectedTags = new Set(renderedByTag.keys());
  else selectedTags.clear();
  // No anchor: this did not come from a row, so there is no sensible
  // place for a following shift-click to measure from.
  anchorKey = null;
  updateSelectionUi();
});

document.addEventListener("click", (e) => {
  if (!e.target.closest("#row-menu")) closeRowMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeRowMenu();
});


// ---------- query + results ----------

const scheduleQuery = debounce(runQuery, 200);

/** Runs the filters and repaints the counter, the table and the button.
 *
 * `persist` is what separates a change made here from one applied from
 * the map window. A remote change has to be re-run -- the counter and
 * the table are stale until it is -- but writing it back would bump the
 * revision and bounce it to the other window, which would apply it,
 * write it back, and so on for as long as both are open.
 */
async function runQuery({ persist = true } = {}) {
  const payload = buildFilterPayload();
  // Every filter change funnels through here, so this is the one place
  // that has to remember them -- including "Clear all", which calls
  // runQuery directly rather than through the debounce.
  if (persist) persistFilters(payload);
  const res = await api("/api/query", { method: "POST", body: JSON.stringify(payload) });
  if (!res.ok) {
    // The wording stays, because "adjust your filters" is still the
    // useful advice. What was missing is any trace of why: a 500 from
    // one unexpected row read exactly like a filter combination that
    // happened to match nothing, and the report that reached us was
    // this sentence and nothing else.
    const detail = await res
      .json()
      .then((body) => (typeof body.detail === "string" ? body.detail : ""))
      .catch(() => "");
    console.error(`/api/query failed: HTTP ${res.status}`, detail || "(no detail)");
    document.getElementById("counter").textContent =
      "Query failed -- adjust filters and try again." + (detail ? ` (${detail})` : "");
    return;
  }
  const result = await res.json();
  lastQueryResult = result;
  renderCounter(result);
  renderResults(result);
  updateGenerateButton(result);
}

// ---------- the live counter, and the dial it spins on ----------
//
// The number rolls to its new value rather than snapping, and the bar
// and the colour travel with it. All three are driven by one tween: the
// colour changes as the *shown* number crosses the cap, so a CSS
// transition running the bar alongside would drift out of step with it.

/** How long a roll takes, by how far it has to travel.
 *
 * A fixed duration is wrong at both ends: 395 to 396 over a second
 * reads as lag, and a jump across the whole cap in the same time reads
 * as a flicker. Tune the feel here -- perEntryMs is the dial's speed,
 * the other two are the floor and ceiling it is held between.
 */
const COUNT_TWEEN = {
  minMs: 180,
  maxMs: 1000,
  perEntryMs: 2.4,
};

function countTweenDuration(from, to) {
  const distance = Math.abs(to - from);
  return Math.min(
    COUNT_TWEEN.maxMs,
    Math.max(COUNT_TWEEN.minMs, distance * COUNT_TWEEN.perEntryMs)
  );
}

/** Ease-out cubic: quick away, settling at the end -- a dial coming to
 * rest rather than a value being set. */
function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

/** The value shown `elapsed` ms into a roll from `from` to `to`.
 *
 * Pure, so the feel of the thing can be tested without a browser.
 * Rounded, since the counter is a whole number of entries at every
 * frame, not a fraction of one.
 */
function countAt(from, to, elapsed, duration) {
  if (duration <= 0 || elapsed >= duration) return to;
  if (elapsed <= 0) return from;
  return Math.round(from + (to - from) * easeOutCubic(elapsed / duration));
}

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// What is on screen right now, which is where the next roll starts from.
// Not the last result's count: a new result arriving mid-roll has to
// pick up from where the dial actually is, or the number jumps back
// before running forward again.
let shownCount = null;
let countFrame = null;
let counterEls = null;

/** Builds the counter's parts once. Rebuilding them per query is what
 * made this impossible to animate: a fresh element has no previous
 * value to travel from, so every change simply appeared.
 */
function buildCounter(el) {
  el.innerHTML = "";

  const line = document.createElement("div");
  line.className = "counter-line";
  const num = document.createElement("span");
  num.className = "count-number";
  const cap = document.createElement("span");
  cap.className = "cap-text";
  line.append(num, cap);
  el.appendChild(line);

  const bar = document.createElement("div");
  bar.className = "counter-bar";
  const fill = document.createElement("span");
  bar.appendChild(fill);
  el.appendChild(bar);

  const slots = document.createElement("div");
  slots.className = "counter-slots";
  el.appendChild(slots);

  return { el, num, cap, fill, slots };
}

/** Paints the counter for one value -- the one being shown this frame,
 * not the one being travelled to.
 */
function paintCounter(value, result) {
  const { el, num, fill, slots } = counterEls;
  num.textContent = value.toLocaleString();

  // Clamped so an over-cap result fills the bar rather than overflowing
  // it; the count and the slots line below carry the actual overage.
  fill.style.width = `${Math.min(100, (value / result.cap) * 100)}%`;

  // Recoloured from the value on screen, so the colour and the number
  // always agree: the counter turns red as the digits cross the cap,
  // not before they get there.
  const level =
    value > result.cap ? "red"
    : value >= result.cap * result.amber_threshold ? "amber"
    : "";
  el.className = "counter " + level;

  const remaining = result.cap - value;
  slots.textContent = remaining >= 0
    ? `${remaining.toLocaleString()} slots remaining`
    : `${(-remaining).toLocaleString()} over the cap`;
}

function renderCounter(result) {
  const el = document.getElementById("counter");
  if (!counterEls || counterEls.el !== el || !el.firstChild) {
    counterEls = buildCounter(el);
    shownCount = null;
  }
  counterEls.cap.textContent = `entries (cap ${result.cap.toLocaleString()})`;

  const target = result.total_count;
  // The first result has nothing to travel from, and rolling up from
  // zero on load would be decoration rather than feedback.
  if (shownCount === null || prefersReducedMotion()) {
    shownCount = target;
    paintCounter(target, result);
    renderBreakdown(result);
    return;
  }

  if (countFrame !== null) cancelAnimationFrame(countFrame);
  const from = shownCount;
  const duration = countTweenDuration(from, target);
  const started = performance.now();

  const step = (now) => {
    const elapsed = now - started;
    shownCount = countAt(from, target, elapsed, duration);
    paintCounter(shownCount, result);
    countFrame = elapsed < duration ? requestAnimationFrame(step) : null;
  };
  countFrame = requestAnimationFrame(step);

  renderBreakdown(result);
}

function renderBreakdown(result) {
  const el = document.getElementById("breakdown");
  el.innerHTML = "";
  const counts = result.category_counts || [];
  if (counts.length === 0) return;

  const label = document.createElement("div");
  label.className = "breakdown-label";
  label.textContent = "Frequency Category";
  el.appendChild(label);

  const chips = document.createElement("div");
  chips.className = "breakdown-chips";
  for (const c of counts) {
    const chip = document.createElement("span");
    chip.className = "breakdown-chip";
    // Short label on screen, full name on hover: 17 categories at full
    // length filled 15 rows and half the window.
    chip.setAttribute("data-tip", c.label);
    chip.tabIndex = 0;
    const n = document.createElement("b");
    n.textContent = c.count;
    chip.append(n, document.createTextNode(" " + (c.short_label || c.label)));
    chips.appendChild(chip);
  }
  el.appendChild(chips);
}

function renderResults(result) {
  const note = document.getElementById("results-note");
  // total_count, not count: the table lists the filtered FAA entries and
  // the held custom ones together, which is what total_count measures and
  // what the counter above the table already shows.
  const shown = result.total_count;
  note.textContent = result.truncated
    ? `Showing first ${result.entries.length} of ${shown} entries.`
    : (shown > 0 ? `Showing all ${shown} entries.` : "No entries match the current filters.");

  const body = document.getElementById("results-body");
  body.innerHTML = "";
  // Rebuilt every render, and the selection is intersected with it
  // below -- a tag that filtered out stops being selectable, and a copy
  // must never act on a row the user can no longer see.
  renderedByTag = new Map(result.entries.map((e) => [rowKey(e), e]));
  for (const e of result.entries) {
    const tr = document.createElement("tr");
    if (e.is_custom) tr.className = "row-custom";
    tr.dataset.key = rowKey(e);

    const checkTd = document.createElement("td");
    checkTd.className = "col-select";
    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "row-check";
    check.setAttribute("aria-label", `Select ${e.tag_name}`);
    // click rather than change: a change event carries no shiftKey, and
    // by the time it fires the modifier is gone. A checkbox's checked
    // property is already updated when click runs, so the plain path
    // reads exactly the same.
    check.addEventListener("click", (ev) => {
      if (ev.shiftKey && anchorKey !== null) selectRangeTo(rowKey(e));
      else toggleRow(rowKey(e), check.checked);
    });
    // Shift-clicking otherwise drags a text selection across the rows it
    // spans, which is both ugly and hard to clear.
    check.addEventListener("mousedown", (ev) => {
      if (ev.shiftKey) ev.preventDefault();
    });
    checkTd.appendChild(check);
    tr.appendChild(checkTd);

    tr.addEventListener("contextmenu", (ev) => openRowMenu(ev, rowKey(e)));

    tr.appendChild(cell("cell-tag", e.tag_name));
    tr.appendChild(cell("cell-freq", e.freq_mhz.toFixed(3)));

    const groupTd = document.createElement("td");
    const pill = document.createElement("span");
    // Amber marks a group the user owns. Without this a copied or
    // imported entry's group read exactly like one of the app's own,
    // which is the one distinction this column exists to make.
    pill.className = "group-pill" + (e.is_custom ? " custom" : "");
    pill.textContent = e.group;
    groupTd.appendChild(pill);
    tr.appendChild(groupTd);

    // Truncated columns carry the full text as a tooltip, since the
    // ellipsis hides real content rather than decoration.
    // A custom entry has no airport behind it, so the column says where
    // the row came from instead of rendering an empty " - ".
    const airport = e.is_custom ? "From your radio" : `${e.airport_id} - ${e.airport_name}`;
    const airportTd = cell(e.is_custom ? "cell-apt cell-custom-note" : "cell-apt", airport);
    airportTd.title = e.is_custom
      ? "Preserved from the file you imported -- not from FAA data."
      : airport;
    tr.appendChild(airportTd);

    // City and state are separate elements so only the city truncates --
    // the state code is two characters and identifies the region, so
    // losing it to an ellipsis would cost more than the city name does.
    const cityTd = document.createElement("td");
    cityTd.className = "cell-city";
    const cityName = document.createElement("span");
    cityName.className = "city-name";
    cityName.textContent = e.city;
    const cityState = document.createElement("span");
    cityState.className = "city-state";
    cityState.textContent = e.state ? `, ${e.state}` : "";
    cityTd.append(cityName, cityState);
    cityTd.title = e.state ? `${e.city}, ${e.state}` : e.city;
    tr.appendChild(cityTd);

    body.appendChild(tr);
  }

  // Drop anything no longer on screen, then repaint the ticks. The
  // brief calls for selection to survive re-sorting and re-filtering,
  // which it does for every row that is still there.
  selectedTags = new Set([...selectedTags].filter((t) => renderedByTag.has(t)));
  if (anchorKey !== null && !renderedByTag.has(anchorKey)) anchorKey = null;
  updateSelectionUi();
}

function cell(className, text) {
  const td = document.createElement("td");
  td.className = className;
  td.textContent = text;
  return td;
}

function updateGenerateButton(result) {
  const btn = document.getElementById("generate-btn");
  const hint = document.getElementById("generate-hint");
  document.getElementById("generate-errors").classList.add("hidden");

  if (result.total_count === 0) {
    btn.disabled = true;
    hint.textContent = "No entries match the current filters.";
  } else if (result.level === "red") {
    btn.disabled = true;
    hint.textContent = `Over the ${result.cap}-entry cap -- narrow your filters to generate.`;
  } else {
    btn.disabled = false;
    hint.textContent = "";
  }
}

document.getElementById("generate-btn").addEventListener("click", async () => {
  const btn = document.getElementById("generate-btn");
  const errorsEl = document.getElementById("generate-errors");
  errorsEl.classList.add("hidden");

  btn.disabled = true;
  try {
    const res = await api("/api/generate", { method: "POST", body: JSON.stringify(buildFilterPayload()) });
    if (res.status === 422) {
      const body = await res.json();
      const problems = (body.detail && body.detail.problems) || [];
      errorsEl.innerHTML = `<strong>Cannot generate XML -- ${problems.length} problem(s):</strong><ul>${problems
        .slice(0, 20)
        .map((p) => `<li>${p}</li>`)
        .join("")}</ul>`;
      errorsEl.classList.remove("hidden");
      return;
    }
    if (!res.ok) {
      errorsEl.textContent = "Generation failed unexpectedly.";
      errorsEl.classList.remove("hidden");
      return;
    }
    const blob = await res.blob();
    const disposition = res.headers.get("Content-Disposition") || "";
    const match = disposition.match(/filename="(.+)"/);
    const filename = match ? match[1] : "airport_frequencies.xml";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } finally {
    btn.disabled = lastQueryResult ? lastQueryResult.level === "red" || lastQueryResult.total_count === 0 : false;
  }
});

init();
