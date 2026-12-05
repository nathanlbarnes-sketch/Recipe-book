/* The Barnes Family Scratch Kitchen Ledger — v1.0 */
const state = {
  meta: null,
  recipes: [],
  currentIndex: 0,
  mode: "book", // "book" | "preflight" | "cook"
  unit: "us",   // "us" | "grams"
  scale: 1,     // 0.5 | 1 | 2
  preflightChecked: new Set(),
  timers: [],   // { id, label, remaining, total, running, done }
  wakeLock: null
};

const STORAGE_KEY = "barnes_ledger_progress_v1";

// ---------- Formatting Helpers ----------
function formatFraction(num) {
  if (num === null || num === undefined || isNaN(num)) return "";
  const whole = Math.floor(num + 1e-6);
  const rem = num - whole;
  const fracs = [
    [0, ""],
    [0.125, "1/8"],
    [0.25, "1/4"],
    [1 / 3, "1/3"],
    [0.375, "3/8"],
    [0.5, "1/2"],
    [0.625, "5/8"],
    [2 / 3, "2/3"],
    [0.75, "3/4"],
    [0.875, "7/8"],
    [1, ""]
  ];
  let best = fracs[0];
  let bestDiff = Infinity;
  for (const f of fracs) {
    const diff = Math.abs(rem - f[0]);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = f;
    }
  }
  if (best[0] === 1) return String(whole + 1);
  if (best[1] === "") return whole > 0 ? String(whole) : String(Math.round(num * 10) / 10);
  return whole > 0 ? `${whole} ${best[1]}` : best[1];
}

function formatIngredientQty(item, scale = state.scale, unitMode = state.unit) {
  if (unitMode === "grams" && item.grams !== null && item.grams !== undefined) {
    const g = Math.round(item.grams * scale);
    return `${g} g`;
  }
  if (item.amount === null || item.amount === undefined) {
    return item.unit ? item.unit : "";
  }
  const scaled = item.amount * scale;
  const numStr = formatFraction(scaled);
  return item.unit ? `${numStr} ${item.unit}` : numStr;
}

function getIngredientMap(recipe) {
  const map = {};
  for (const grp of recipe.ingredientGroups) {
    for (const item of grp.items) {
      map[item.id] = item;
    }
  }
  return map;
}

function renderStepText(text, recipe) {
  const map = getIngredientMap(recipe);
  return text.replace(/\{\{([^}]+)\}\}/g, (_, id) => {
    const item = map[id.trim()];
    if (!item) return "";
    const qty = formatIngredientQty(item);
    return `<span class="inline-qty">${qty}</span>`;
  });
}

function formatClock(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

// ---------- Progress Persistence ----------
function loadProgress() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveRecipeProgress(recipeId, data) {
  const all = loadProgress();
  all[recipeId] = data;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {}
}

function getRecipeProgress(recipeId) {
  const all = loadProgress();
  return all[recipeId] || { cookIngs: [], doneSteps: [] };
}

function resetCurrentProgress() {
  const recipe = state.recipes[state.currentIndex];
  saveRecipeProgress(recipe.id, { cookIngs: [], doneSteps: [] });
  renderCookView();
}

// ---------- Wake Lock ----------
async function enableWakeLock() {
  const badge = document.getElementById("wake-badge");
  if (!("wakeLock" in navigator)) return;
  try {
    state.wakeLock = await navigator.wakeLock.request("screen");
    badge.classList.remove("hidden");
    state.wakeLock.addEventListener("release", () => {
      badge.classList.add("hidden");
    });
  } catch {
    badge.classList.add("hidden");
  }
}

async function releaseWakeLock() {
  const badge = document.getElementById("wake-badge");
  if (state.wakeLock) {
    try { await state.wakeLock.release(); } catch {}
    state.wakeLock = null;
  }
  badge.classList.add("hidden");
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && (state.mode === "cook" || state.mode === "preflight")) {
    enableWakeLock();
  }
});

// ---------- Web Audio Chime for Timers ----------
function playTimerChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const notes = [587.33, 880, 1174.66]; // D5, A5, D6
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, ctx.currentTime + idx * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.22, ctx.currentTime + idx * 0.18 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + idx * 0.18 + 0.65);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + idx * 0.18);
      osc.stop(ctx.currentTime + idx * 0.18 + 0.7);
    });
  } catch {}
}

// ---------- Named Timers ----------
function startTimer(label, seconds) {
  const existing = state.timers.find(t => t.label === label && !t.done);
  if (existing) {
    existing.running = true;
    renderTimers();
    return;
  }
  state.timers.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    label,
    remaining: seconds,
    total: seconds,
    running: true,
    done: false
  });
  renderTimers();
}

setInterval(() => {
  let changed = false;
  for (const t of state.timers) {
    if (t.running && !t.done) {
      t.remaining -= 1;
      changed = true;
      if (t.remaining <= 0) {
        t.remaining = 0;
        t.running = false;
        t.done = true;
        playTimerChime();
      }
    }
  }
  if (changed) renderTimers();
}, 1000);

function renderTimers() {
  const bar = document.getElementById("timer-bar");
  const list = document.getElementById("timer-list");
  if (state.timers.length === 0) {
    bar.classList.add("hidden");
    return;
  }
  bar.classList.remove("hidden");
  list.innerHTML = "";
  for (const t of state.timers) {
    const chip = document.createElement("div");
    chip.className = `timer-chip${t.done ? " done" : ""}`;
    chip.innerHTML = `
      <span class="timer-chip-label">${t.label}</span>
      <span class="timer-chip-time">${t.done ? "DONE!" : formatClock(t.remaining)}</span>
      ${!t.done ? `<button data-action="toggle">${t.running ? "Pause" : "Resume"}</button>` : ""}
      <button data-action="reset">Reset</button>
      <button data-action="dismiss">&times;</button>
    `;
    chip.querySelectorAll("button").forEach(btn => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.action;
        if (act === "toggle") t.running = !t.running;
        if (act === "reset") { t.remaining = t.total; t.done = false; t.running = true; }
        if (act === "dismiss") state.timers = state.timers.filter(x => x.id !== t.id);
        renderTimers();
      });
    });
    list.appendChild(chip);
  }
}

// ---------- Mode Switching ----------
function setMode(mode) {
  state.mode = mode;
  document.getElementById("view-book").classList.toggle("hidden", mode !== "book");
  document.getElementById("view-preflight").classList.toggle("hidden", mode !== "preflight");
  document.getElementById("view-cook").classList.toggle("hidden", mode !== "cook");
  document.getElementById("btn-exit-cook").classList.toggle("hidden", mode === "book");

  if (mode === "book") {
    releaseWakeLock();
    renderBookView();
  } else if (mode === "preflight") {
    enableWakeLock();
    state.preflightChecked = new Set();
    renderPreflightView();
  } else if (mode === "cook") {
    enableWakeLock();
    renderCookView();
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// ---------- VIEW 1: BOOK MODE ----------
function renderBookView() {
  const recipe = state.recipes[state.currentIndex];
  if (!recipe) return;

  const left = document.getElementById("book-left");
  const right = document.getElementById("book-right");

  const heroHtml = recipe.heroPhoto
    ? `<img src="${recipe.heroPhoto}" alt="${recipe.title}" />`
    : `<div class="hero-placeholder">
         <div class="hero-placeholder-badge">B</div>
         <p>${recipe.heroCaption || "Drop your dish photo into /photos and link it in recipes.json"}</p>
       </div>`;

  const communityHtml = recipe.communityPhotos && recipe.communityPhotos.length > 0
    ? recipe.communityPhotos.map(p => `
        <div class="community-thumb" data-src="${p.src}" data-cap="Made by @${p.username}${p.caption ? " — " + p.caption : ""}">
          <img src="${p.src}" alt="Made by ${p.username}" />
          <span>@${p.username}</span>
        </div>
      `).join("")
    : `<p class="muted-text" style="font-size:0.86rem;margin:0;">No family photos yet — be the first to share your version!</p>`;

  left.innerHTML = `
    <div>
      <p class="eyebrow">${recipe.category}</p>
      <h1 class="serif-title book-recipe-title">${recipe.title}</h1>
      <p class="muted-text">${recipe.tagline}</p>
    </div>

    <div class="hero-frame" id="book-hero-frame">
      ${heroHtml}
    </div>

    <div class="stats-strip">
      <div class="stat-item"><span class="stat-label">Prep</span><span class="stat-value">${recipe.stats.prep}</span></div>
      <div class="stat-item"><span class="stat-label">Cook</span><span class="stat-value">${recipe.stats.cook}</span></div>
      <div class="stat-item"><span class="stat-label">Yield</span><span class="stat-value">${recipe.stats.yield}</span></div>
      <div class="stat-item"><span class="stat-label">Heat</span><span class="stat-value">${recipe.stats.temp}</span></div>
    </div>

    <button id="btn-lets-make-it" class="btn-brass btn-large btn-full">
      Let's Make It &rarr;
    </button>

    <div class="community-box">
      <div class="community-header">
        <span class="eyebrow" style="margin:0;">Made by You</span>
        <button id="btn-add-photo" class="btn-outline btn-sm">+ Add My Photo</button>
      </div>
      <div class="community-grid">${communityHtml}</div>
    </div>
  `;

  // Right Page: Ingredients + Method Overview
  const ingGroupsHtml = recipe.ingredientGroups.map(grp => `
    <h4 class="book-group-title">${grp.name}</h4>
    <ul class="book-ing-list">
      ${grp.items.map(item => {
        const qty = formatIngredientQty(item, 1, state.unit);
        return `<li>${qty ? `<span class="qty-strong">${qty}</span> ` : ""}${item.name}</li>`;
      }).join("")}
    </ul>
  `).join("");

  const methodHtml = recipe.steps.map(step => {
    if (step.type === "parallel") {
      return `<li><span class="sync-mini-tag">Run Together</span><strong>${step.title}:</strong> ${step.offsetNote}</li>`;
    }
    return `<li><strong>${step.title}:</strong> ${renderStepText(step.text, recipe)}</li>`;
  }).join("");

  right.innerHTML = `
    <div>
      <h2 class="book-section-heading">Ingredients</h2>
      ${ingGroupsHtml}
    </div>
    <div>
      <h2 class="book-section-heading">Method Overview</h2>
      <ol class="book-method-list">${methodHtml}</ol>
    </div>
  `;

  document.getElementById("page-indicator").textContent =
    `Recipe ${state.currentIndex + 1} of ${state.recipes.length}`;

  // Bind buttons
  document.getElementById("btn-lets-make-it").addEventListener("click", () => setMode("preflight"));
  document.getElementById("btn-add-photo").addEventListener("click", () => openSubmitModal("photo", recipe));

  if (recipe.heroPhoto) {
    document.getElementById("book-hero-frame").addEventListener("click", () => {
      openLightbox(recipe.heroPhoto, recipe.heroCaption || recipe.title);
    });
  }
  left.querySelectorAll(".community-thumb").forEach(el => {
    el.addEventListener("click", () => openLightbox(el.dataset.src, el.dataset.cap));
  });
}

// ---------- VIEW 2: PRE-FLIGHT CHECK ----------
function renderPreflightView() {
  const recipe = state.recipes[state.currentIndex];
  document.getElementById("pf-title").textContent = `Let's Verify Ingredients`;
  document.getElementById("pf-subtitle").textContent =
    `${recipe.title} — Check off each item and quantity on your counter before starting.`;

  // Equipment Box
  const eqWrap = document.getElementById("pf-equipment-wrap");
  if (recipe.equipment && recipe.equipment.length > 0) {
    eqWrap.classList.remove("hidden");
    eqWrap.innerHTML = `
      <h3>Equipment Needed</h3>
      <div class="equipment-pills">
        ${recipe.equipment.map(e => `<span class="equipment-pill">${e}</span>`).join("")}
      </div>
    `;
  } else {
    eqWrap.classList.add("hidden");
  }

  // Ingredients Checkboxes
  const ingWrap = document.getElementById("pf-ingredients-wrap");
  const allItems = recipe.ingredientGroups.flatMap(g => g.items);

  ingWrap.innerHTML = recipe.ingredientGroups.map(grp => `
    <div>
      <h3 class="pf-group-title">${grp.name}</h3>
      <div class="pf-list">
        ${grp.items.map(item => {
          const checked = state.preflightChecked.has(item.id);
          const qty = formatIngredientQty(item);
          return `
            <div class="check-row${checked ? " checked" : ""}" data-ing-id="${item.id}" role="checkbox" aria-checked="${checked}">
              <div class="check-box">${checked ? "&#10003;" : ""}</div>
              <div class="check-text">${qty ? `<span class="qty-strong">${qty}</span> ` : ""}${item.name}</div>
            </div>
          `;
        }).join("")}
      </div>
    </div>
  `).join("");

  ingWrap.querySelectorAll(".check-row").forEach(row => {
    row.addEventListener("click", () => {
      const id = row.dataset.ingId;
      if (state.preflightChecked.has(id)) state.preflightChecked.delete(id);
      else state.preflightChecked.add(id);
      renderPreflightView();
    });
  });

  const count = state.preflightChecked.size;
  const total = allItems.length;
  document.getElementById("pf-progress-text").textContent = `${count} of ${total} verified`;
  const startBtn = document.getElementById("btn-start-cooking");
  startBtn.disabled = count < total;
}

// ---------- VIEW 3: SPLIT COUNTER VIEW ----------
function renderCookView() {
  const recipe = state.recipes[state.currentIndex];
  const progress = getRecipeProgress(recipe.id);
  const cookIngs = new Set(progress.cookIngs);
  const doneSteps = new Set(progress.doneSteps);

  document.getElementById("cook-category").textContent = recipe.category;
  document.getElementById("cook-title").textContent = recipe.title;

  // Left Pinned Ingredients
  const ingCol = document.getElementById("cook-ingredients");
  ingCol.innerHTML = `
    <h2>Ingredients</h2>
    ${recipe.ingredientGroups.map(grp => `
      <div class="cook-ing-group">
        <h3>${grp.name}</h3>
        <div class="cook-ing-list">
          ${grp.items.map(item => {
            const checked = cookIngs.has(item.id);
            const qty = formatIngredientQty(item);
            return `
              <div class="check-row${checked ? " checked" : ""}" data-cook-ing="${item.id}">
                <div class="check-box">${checked ? "&#10003;" : ""}</div>
                <div class="check-text">${qty ? `<span class="qty-strong">${qty}</span> ` : ""}${item.name}</div>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    `).join("")}
  `;

  ingCol.querySelectorAll(".check-row").forEach(row => {
    row.addEventListener("click", () => {
      const id = row.dataset.cookIng;
      if (cookIngs.has(id)) cookIngs.delete(id);
      else cookIngs.add(id);
      saveRecipeProgress(recipe.id, { cookIngs: [...cookIngs], doneSteps: [...doneSteps] });
      renderCookView();
    });
  });

  // Right Oversized Steps
  const stepsCol = document.getElementById("cook-steps");
  let stepCounter = 0;

  const stepsHtml = recipe.steps.map(step => {
    stepCounter += 1;

    if (step.type === "parallel") {
      const allTracksDone = step.tracks.every(tr => doneSteps.has(tr.id));
      const allTimers = step.tracks.flatMap(tr => tr.timers || []);
      return `
        <div class="sync-block${allTracksDone ? " done" : ""}">
          <div class="sync-header">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <span class="sync-badge">Run Together</span>
              <h3 class="step-title">${stepCounter}. ${step.title}</h3>
            </div>
            ${allTimers.length >= 2 ? `<button class="btn-brass btn-sm" data-start-both="${step.id}">Start Both Timers</button>` : ""}
          </div>
          <p class="sync-offset">${step.offsetNote}</p>
          <div class="sync-tracks">
            ${step.tracks.map(tr => {
              const tDone = doneSteps.has(tr.id);
              const timersHtml = (tr.timers || []).map(tm => `
                <button class="btn-timer-pill" data-tlabel="${tm.label}" data-tsec="${tm.seconds}">
                  &#9201; ${tm.label} (${formatClock(tm.seconds)})
                </button>
              `).join("");
              return `
                <div class="sync-track${tDone ? " done" : ""}">
                  <div class="sync-track-header" data-toggle-step="${tr.id}">
                    <h4>${tr.label}</h4>
                    <div class="check-box" style="width:24px;height:24px;">${tDone ? "&#10003;" : ""}</div>
                  </div>
                  <p class="step-body" style="font-size:1.08rem;">${renderStepText(tr.text, recipe)}</p>
                  ${timersHtml ? `<div class="timer-pill-row">${timersHtml}</div>` : ""}
                </div>
              `;
            }).join("")}
          </div>
        </div>
      `;
    }

    const isDone = doneSteps.has(step.id);
    const timersHtml = (step.timers || []).map(tm => `
      <button class="btn-timer-pill" data-tlabel="${tm.label}" data-tsec="${tm.seconds}">
        &#9201; ${tm.label} (${formatClock(tm.seconds)})
      </button>
    `).join("");

    return `
      <article class="step-card${isDone ? " done" : ""}">
        <div class="step-header" data-toggle-step="${step.id}">
          <div class="step-title-wrap">
            <div class="step-num">${isDone ? "&#10003;" : stepCounter}</div>
            <h3 class="step-title">${step.title}</h3>
          </div>
          <span class="muted-text" style="font-size:0.82rem;margin:0;">${isDone ? "Done" : "Tap to check"}</span>
        </div>
        <p class="step-body">${renderStepText(step.text, recipe)}</p>
        ${step.tip ? `<div class="step-tip"><strong>Kitchen Tip:</strong> ${step.tip}</div>` : ""}
        ${timersHtml ? `<div class="timer-pill-row">${timersHtml}</div>` : ""}
      </article>
    `;
  }).join("");

  const notesHtml = recipe.notes && recipe.notes.length
    ? `<div class="cook-notes-box">
         <h3>Chef's Notes &amp; Variations</h3>
         <ul>${recipe.notes.map(n => `<li>${n}</li>`).join("")}</ul>
       </div>`
    : "";

  stepsCol.innerHTML = stepsHtml + notesHtml;

  // Bind step check-offs
  stepsCol.querySelectorAll("[data-toggle-step]").forEach(el => {
    el.addEventListener("click", () => {
      const id = el.dataset.toggleStep;
      if (doneSteps.has(id)) doneSteps.delete(id);
      else doneSteps.add(id);
      saveRecipeProgress(recipe.id, { cookIngs: [...cookIngs], doneSteps: [...doneSteps] });
      renderCookView();
    });
  });

  // Bind individual timers
  stepsCol.querySelectorAll(".btn-timer-pill").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      startTimer(btn.dataset.tlabel, Number(btn.dataset.tsec));
    });
  });

  // Bind "Start Both Timers"
  stepsCol.querySelectorAll("[data-start-both]").forEach(btn => {
    btn.addEventListener("click", () => {
      const syncStep = recipe.steps.find(s => s.id === btn.dataset.startBoth);
      if (!syncStep) return;
      syncStep.tracks.forEach(tr => {
        if (tr.timers && tr.timers[0]) {
          startTimer(tr.timers[0].label, tr.timers[0].seconds);
        }
      });
    });
  });
}

// ---------- Table of Contents Drawer ----------
function renderTOC() {
  const list = document.getElementById("toc-list");
  const groups = {};
  state.recipes.forEach((r, idx) => {
    if (!groups[r.category]) groups[r.category] = [];
    groups[r.category].push({ recipe: r, idx });
  });

  list.innerHTML = Object.entries(groups).map(([cat, items]) => `
    <div class="toc-category">
      <h3>${cat}</h3>
      ${items.map(({ recipe, idx }) => `
        <button class="toc-item${idx === state.currentIndex ? " active" : ""}" data-idx="${idx}">
          <span>${recipe.title}</span>
          <span style="color:var(--brass-bright);">&rsaquo;</span>
        </button>
      `).join("")}
    </div>
  `).join("");

  list.querySelectorAll(".toc-item").forEach(btn => {
    btn.addEventListener("click", () => {
      state.currentIndex = Number(btn.dataset.idx);
      closeTOC();
      setMode("book");
    });
  });
}

function openTOC() {
  renderTOC();
  document.getElementById("toc-backdrop").classList.remove("hidden");
  document.getElementById("toc-drawer").classList.remove("hidden");
}

function closeTOC() {
  document.getElementById("toc-backdrop").classList.add("hidden");
  document.getElementById("toc-drawer").classList.add("hidden");
}

// ---------- Lightbox & Community Modals ----------
function openLightbox(src, caption) {
  document.getElementById("lightbox-img").src = src;
  document.getElementById("lightbox-caption").textContent = caption || "";
  document.getElementById("lightbox").classList.remove("hidden");
}

function closeLightbox() {
  document.getElementById("lightbox").classList.add("hidden");
}

function openSubmitModal(type, recipe = null) {
  const modal = document.getElementById("submit-modal");
  const eyebrow = document.getElementById("submit-eyebrow");
  const title = document.getElementById("submit-title");
  const desc = document.getElementById("submit-desc");
  const body = document.getElementById("submit-body");
  const forms = (state.meta && state.meta.forms) || {};

  if (type === "photo") {
    eyebrow.textContent = "Made by You";
    title.textContent = `Share Your Photo — ${recipe.title}`;
    desc.textContent = "Tag your dish with a username only (no email or real name required). Photos are reviewed for family safety before going live.";
    if (forms.photoSubmitUrl) {
      body.innerHTML = `
        <a href="${forms.photoSubmitUrl}" target="_blank" rel="noopener" class="btn-brass btn-full" style="text-align:center;text-decoration:none;">
          Open Photo Submission Form &rarr;
        </a>
      `;
    } else {
      body.innerHTML = `
        <div class="submit-notice">
          <strong>Setup Step (One-Time):</strong> Create a free Google Form with fields for <em>Username</em>, <em>Recipe Name</em>, and <em>Photo Upload</em>, then paste the form link into <code>meta.forms.photoSubmitUrl</code> inside <code>recipes.json</code>.
        </div>
      `;
    }
  } else {
    eyebrow.textContent = "Community Ledger";
    title.textContent = "I Have a New Recipe";
    desc.textContent = "Submit a favorite scratch recipe with a username only. Master recipes stay protected; approved submissions join the ledger.";
    if (forms.recipeSubmitUrl) {
      body.innerHTML = `
        <a href="${forms.recipeSubmitUrl}" target="_blank" rel="noopener" class="btn-brass btn-full" style="text-align:center;text-decoration:none;">
          Open New Recipe Form &rarr;
        </a>
      `;
    } else {
      body.innerHTML = `
        <div class="submit-notice">
          <strong>Setup Step (One-Time):</strong> Create a free Google Form for <em>Username</em>, <em>Recipe Title</em>, <em>Ingredients</em>, <em>Steps</em>, and optional <em>Photo</em>, then paste the link into <code>meta.forms.recipeSubmitUrl</code> inside <code>recipes.json</code>.
        </div>
      `;
    }
  }

  modal.classList.remove("hidden");
}

function closeSubmitModal() {
  document.getElementById("submit-modal").classList.add("hidden");
}

// ---------- Page Navigation & Swipe ----------
function nextRecipe() {
  state.currentIndex = (state.currentIndex + 1) % state.recipes.length;
  renderBookView();
}

function prevRecipe() {
  state.currentIndex = (state.currentIndex - 1 + state.recipes.length) % state.recipes.length;
  renderBookView();
}

let touchStartX = 0;
let touchStartY = 0;
const bookSpreadEl = document.getElementById("book-spread");
bookSpreadEl.addEventListener("touchstart", (e) => {
  touchStartX = e.changedTouches[0].clientX;
  touchStartY = e.changedTouches[0].clientY;
}, { passive: true });

bookSpreadEl.addEventListener("touchend", (e) => {
  if (state.mode !== "book") return;
  const dx = e.changedTouches[0].clientX - touchStartX;
  const dy = e.changedTouches[0].clientY - touchStartY;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) {
    if (dx < 0) nextRecipe();
    else prevRecipe();
  }
}, { passive: true });

// ---------- Global Event Wiring ----------
document.getElementById("btn-toc").addEventListener("click", openTOC);
document.getElementById("btn-close-toc").addEventListener("click", closeTOC);
document.getElementById("toc-backdrop").addEventListener("click", closeTOC);
document.getElementById("btn-submit-recipe").addEventListener("click", () => {
  closeTOC();
  openSubmitModal("recipe");
});
document.getElementById("brand-home").addEventListener("click", () => setMode("book"));
document.getElementById("btn-exit-cook").addEventListener("click", () => setMode("book"));
document.getElementById("btn-prev-page").addEventListener("click", prevRecipe);
document.getElementById("btn-next-page").addEventListener("click", nextRecipe);
document.getElementById("btn-pf-skip").addEventListener("click", () => setMode("cook"));
document.getElementById("btn-start-cooking").addEventListener("click", () => setMode("cook"));
document.getElementById("btn-reset-progress").addEventListener("click", resetCurrentProgress);
document.getElementById("btn-close-lightbox").addEventListener("click", closeLightbox);
document.getElementById("lightbox").addEventListener("click", (e) => {
  if (e.target.id === "lightbox") closeLightbox();
});
document.getElementById("btn-close-submit").addEventListener("click", closeSubmitModal);
document.getElementById("submit-modal").addEventListener("click", (e) => {
  if (e.target.id === "submit-modal") closeSubmitModal();
});

// Unit Toggle (US / Grams)
document.querySelectorAll(".unit-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    state.unit = btn.dataset.unit;
    document.querySelectorAll(".unit-btn").forEach(b => b.classList.toggle("active", b.dataset.unit === state.unit));
    if (state.mode === "book") renderBookView();
    if (state.mode === "preflight") renderPreflightView();
    if (state.mode === "cook") renderCookView();
  });
});

// Scale Toggle (0.5x / 1x / 2x)
document.querySelectorAll(".scale-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    state.scale = Number(btn.dataset.scale);
    document.querySelectorAll(".scale-btn").forEach(b => b.classList.toggle("active", Number(b.dataset.scale) === state.scale));
    if (state.mode === "preflight") renderPreflightView();
    if (state.mode === "cook") renderCookView();
  });
});

// ---------- Boot ----------
async function init() {
  try {
    const res = await fetch("recipes.json", { cache: "no-store" });
    const data = await res.json();
    state.meta = data.meta;
    state.recipes = data.recipes;
    renderBookView();
  } catch (err) {
    document.getElementById("book-left").innerHTML =
      `<p class="muted-text">Could not load <code>recipes.json</code>. Serve this folder via GitHub Pages or a local web server.</p>`;
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

init();
