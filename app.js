(function () {
  "use strict";

  const APP_VERSION = "v3";
  const CONFIG = Object.assign(
    {
      privateRepoMode: true,
      githubOwner: "",
      githubRepo: "printstock-inventory",
      githubBranch: "main",
      inventoryPath: "inventory.json",
      actualOutputPath: "inventoryactual.json",
      defaultCurrency: "GBP",
      sameBarcodeCooldownMs: 1800,
      differentBarcodeCooldownMs: 450
    },
    window.STOCKTAKE_CONFIG || {}
  );

  // Share credential storage key with the scanner when on the same GitHub Pages origin
  const STORAGE_KEY = "printstock_private_github_v1";
  const SESSION_KEY = "printstock_stocktake_session_v1";
  const ZOOM_STORAGE_KEY = "printstock_stocktake_zoom_v1";
  const SOUND_STORAGE_KEY = "printstock_stocktake_sound_v1";

  const els = {
    syncStatus: document.getElementById("sync-status"),
    soundBtn: document.getElementById("sound-btn"),
    soundIconOn: document.getElementById("sound-icon-on"),
    soundIconOff: document.getElementById("sound-icon-off"),
    settingsBtn: document.getElementById("settings-btn"),
    refreshBtn: document.getElementById("refresh-btn"),
    scannerFrame: document.getElementById("scanner-frame"),
    scannerReticle: document.getElementById("scanner-reticle"),
    cameraVideo: document.getElementById("camera-video"),
    liveTotalScanned: document.getElementById("live-total-scanned"),
    scannerOverlay: document.getElementById("scanner-overlay"),
    scannerOverlayMsg: document.getElementById("scanner-overlay-msg"),
    startCameraBtn: document.getElementById("start-camera-btn"),
    scannerStateLabel: document.getElementById("scanner-state-label"),
    zoomBtn: document.getElementById("zoom-btn"),
    torchBtn: document.getElementById("torch-btn"),
    toggleCameraBtn: document.getElementById("toggle-camera-btn"),
    audioUnlockBanner: document.getElementById("audio-unlock-banner"),
    lastScannedCard: document.getElementById("last-scanned-card"),
    authPanel: document.getElementById("auth-panel"),
    authForm: document.getElementById("auth-form"),
    authOwner: document.getElementById("auth-owner"),
    authRepo: document.getElementById("auth-repo"),
    authToken: document.getElementById("auth-token"),
    authError: document.getElementById("auth-error"),
    authSaveBtn: document.getElementById("auth-save-btn"),
    authCancelBtn: document.getElementById("auth-cancel-btn"),
    authDisconnectBtn: document.getElementById("auth-disconnect-btn"),
    errorBanner: document.getElementById("error-banner"),
    statusBanner: document.getElementById("status-banner"),
    statUnits: document.getElementById("stat-units"),
    statVariants: document.getElementById("stat-variants"),
    statDiffs: document.getElementById("stat-diffs"),
    exportCsvBtn: document.getElementById("export-csv-btn"),
    pushGithubBtn: document.getElementById("push-github-btn"),
    resetSessionBtn: document.getElementById("reset-session-btn"),
    searchInput: document.getElementById("search-input"),
    clearSearchBtn: document.getElementById("clear-search-btn"),
    reviewTabs: document.getElementById("review-tabs"),
    tabCountScanned: document.getElementById("tab-count-scanned"),
    tabCountUncounted: document.getElementById("tab-count-uncounted"),
    tabCountDiffs: document.getElementById("tab-count-diffs"),
    listArea: document.getElementById("list-area"),
    inventoryMeta: document.getElementById("inventory-meta")
  };

  const state = {
    inventory: null,
    remoteSha: "",
    flatVariants: [],
    byBarcode: new Map(),
    session: {
      startedAt: new Date().toISOString(),
      counts: {}, // barcode -> { qty, lastScannedAt }
      unknown: {} // barcode -> { qty, lastScannedAt }
    },
    activeTab: "scanned",
    showAllRows: false,
    pendingScan: null,
    lastScanned: null,
    soundEnabled: true,
    audioCtx: null,
    audioUnlocked: false,
    mediaStream: null,
    scanTimer: null,
    scanCanvas: null,
    scanCtx: null,
    isDecodingFrame: false,
    isStarting: false,
    isCameraRunning: false,
    isScannerPaused: false,
    userManuallyPaused: false,
    torchSupported: false,
    torchOn: false,
    zoomSteps: [],
    zoomIndex: 0,
    lastBarcodeValue: "",
    lastBarcodeAt: 0,
    lastAnyScanAt: 0,
    unknownCandidateCode: "",
    unknownCandidateCount: 0,
    unknownCandidateAt: 0,
    decodeErrorShown: false
  };

  const FALLBACK_THUMB =
    "data:image/svg+xml;charset=UTF-8," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="#e5e7eb"/><path d="M24 88 L48 58 L68 80 L84 62 L98 88 Z" fill="#9ca3af"/><circle cx="42" cy="40" r="9" fill="#cbd5e1"/></svg>'
    );

  // ---------- Utility Helpers ----------

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalizeBarcode(code) {
    return String(code || "").trim().toUpperCase();
  }

  function formatPrice(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num)) return "£0.00";
    try {
      return new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency: (state.inventory && state.inventory.currency) || CONFIG.defaultCurrency || "GBP"
      }).format(num);
    } catch {
      return `£${num.toFixed(2)}`;
    }
  }

  function showStatus(msg) {
    els.statusBanner.textContent = msg;
    els.statusBanner.hidden = false;
    setTimeout(() => {
      if (els.statusBanner.textContent === msg) {
        els.statusBanner.hidden = true;
      }
    }, 4500);
  }

  function showError(msg) {
    els.errorBanner.textContent = msg;
    els.errorBanner.hidden = false;
  }

  function clearError() {
    els.errorBanner.hidden = true;
  }

  // ---------- Loud Audible iPhone Safari Beep Engine ----------

  function loadSoundPreference() {
    try {
      const saved = window.localStorage.getItem(SOUND_STORAGE_KEY);
      if (saved === "0") state.soundEnabled = false;
    } catch {
      // Ignore
    }
    updateSoundUI();
  }

  function updateSoundUI() {
    els.soundBtn.classList.toggle("is-sound-on", state.soundEnabled);
    els.soundIconOn.hidden = !state.soundEnabled;
    els.soundIconOff.hidden = state.soundEnabled;
    if (!state.soundEnabled || state.audioUnlocked) {
      els.audioUnlockBanner.hidden = true;
    } else {
      els.audioUnlockBanner.hidden = false;
    }
  }

  function ensureAudioUnlocked() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      if (!state.audioCtx) {
        state.audioCtx = new AudioCtx();
      }
      if (state.audioCtx.state === "suspended") {
        state.audioCtx.resume().catch(() => {});
      }
      // Play a silent 1-sample buffer to permanently unlock Web Audio on iOS Safari
      if (!state.audioUnlocked) {
        const buffer = state.audioCtx.createBuffer(1, 1, 22050);
        const source = state.audioCtx.createBufferSource();
        source.buffer = buffer;
        source.connect(state.audioCtx.destination);
        source.start(0);
        state.audioUnlocked = true;
        updateSoundUI();
      }
      return true;
    } catch {
      return false;
    }
  }

  function playSuccessBeep() {
    if (!state.soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!state.audioCtx) state.audioCtx = new AudioCtx();
      const ctx = state.audioCtx;
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.001, now);
      master.gain.linearRampToValueAtTime(0.45, now + 0.008);
      master.gain.setValueAtTime(0.45, now + 0.095);
      master.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      master.connect(ctx.destination);

      // Crisp supermarket-scanner dual-harmonic tone (1850 Hz + 3700 Hz)
      const osc1 = ctx.createOscillator();
      osc1.type = "sine";
      osc1.frequency.setValueAtTime(1850, now);
      osc1.connect(master);
      osc1.start(now);
      osc1.stop(now + 0.145);

      const osc2 = ctx.createOscillator();
      const harmGain = ctx.createGain();
      osc2.type = "triangle";
      osc2.frequency.setValueAtTime(3700, now);
      harmGain.gain.setValueAtTime(0.18, now);
      osc2.connect(harmGain);
      harmGain.connect(master);
      osc2.start(now);
      osc2.stop(now + 0.145);
    } catch {
      // Ignore if audio is blocked
    }
  }

  function playErrorBeep() {
    if (!state.soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!state.audioCtx) state.audioCtx = new AudioCtx();
      const ctx = state.audioCtx;
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;
      [0, 0.15].forEach((offset) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(340, now + offset);
        gain.gain.setValueAtTime(0.001, now + offset);
        gain.gain.linearRampToValueAtTime(0.28, now + offset + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.11);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.12);
      });
    } catch {
      // Ignore
    }
  }

  function flashScanner(isOk) {
    els.scannerFrame.classList.remove("scan-flash-ok", "scan-flash-warn");
    void els.scannerFrame.offsetWidth;
    els.scannerFrame.classList.add(isOk ? "scan-flash-ok" : "scan-flash-warn");
  }

  // ---------- Persistent Stock-Take Session ----------

  function loadSession() {
    try {
      const raw = window.localStorage.getItem(SESSION_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        state.session = {
          startedAt: parsed.startedAt || new Date().toISOString(),
          counts: parsed.counts && typeof parsed.counts === "object" ? parsed.counts : {},
          unknown: parsed.unknown && typeof parsed.unknown === "object" ? parsed.unknown : {}
        };
      }
    } catch {
      // Ignore corrupt storage
    }
  }

  function saveSession() {
    try {
      window.localStorage.setItem(SESSION_KEY, JSON.stringify(state.session));
    } catch {
      // Ignore quota errors
    }
  }

  // ---------- Triple-Layer Private GitHub Credentials ----------

  const IDB_NAME = "printstock_auth_db";
  const IDB_STORE = "creds";

  function openCredsDb() {
    return new Promise((resolve) => {
      if (!window.indexedDB) {
        resolve(null);
        return;
      }
      try {
        const req = window.indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function readCredsFromIdb() {
    const db = await openCredsDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).get(STORAGE_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function writeCredsToIdb(creds) {
    const db = await openCredsDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(creds, STORAGE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async function deleteCredsFromIdb() {
    const db = await openCredsDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).delete(STORAGE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  function readCredsFromCookie() {
    try {
      const prefix = `${STORAGE_KEY}=`;
      for (const part of (document.cookie || "").split(";")) {
        const trimmed = part.trim();
        if (trimmed.startsWith(prefix)) {
          const parsed = JSON.parse(decodeURIComponent(trimmed.slice(prefix.length)));
          if (parsed && parsed.token && parsed.owner && parsed.repo) return parsed;
        }
      }
    } catch {
      // Ignore
    }
    return null;
  }

  function writeCredsToCookie(creds) {
    try {
      const encoded = encodeURIComponent(JSON.stringify(creds));
      const secureFlag = window.location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${STORAGE_KEY}=${encoded}; Max-Age=31536000; Path=/; SameSite=Strict${secureFlag}`;
    } catch {
      // Ignore
    }
  }

  function deleteCredsCookie() {
    try {
      const secureFlag = window.location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${STORAGE_KEY}=; Max-Age=0; Path=/; SameSite=Strict${secureFlag}`;
    } catch {
      // Ignore
    }
  }

  function loadStoredCreds() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.token && parsed.owner && parsed.repo) return parsed;
      }
    } catch {
      // Ignore
    }
    const fromCookie = readCredsFromCookie();
    if (fromCookie) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fromCookie));
      } catch {
        // Ignore
      }
      return fromCookie;
    }
    return null;
  }

  async function hydrateStoredCredsFromIdb() {
    if (loadStoredCreds()) return;
    const fromIdb = await readCredsFromIdb();
    if (fromIdb && fromIdb.token && fromIdb.owner && fromIdb.repo) {
      saveStoredCreds(fromIdb);
    }
  }

  function saveStoredCreds(creds) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(creds));
    } catch {
      // Ignore
    }
    writeCredsToCookie(creds);
    writeCredsToIdb(creds);
  }

  function clearStoredCreds() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore
    }
    deleteCredsCookie();
    deleteCredsFromIdb();
  }

  function inferOwnerFromPagesHost() {
    const host = window.location.hostname || "";
    if (host.endsWith(".github.io")) {
      return host.slice(0, -".github.io".length);
    }
    return "";
  }

  function openAuthPanel(message = "") {
    const stored = loadStoredCreds();
    els.authOwner.value = (stored && stored.owner) || CONFIG.githubOwner || inferOwnerFromPagesHost();
    els.authRepo.value = (stored && stored.repo) || CONFIG.githubRepo || "printstock-inventory";
    els.authToken.value = (stored && stored.token) || "";

    if (message) {
      els.authError.textContent = message;
      els.authError.hidden = false;
    } else {
      els.authError.hidden = true;
    }

    const hasExisting = Boolean(stored);
    els.authDisconnectBtn.hidden = !hasExisting;
    els.authCancelBtn.hidden = !hasExisting;
    els.authPanel.hidden = false;
  }

  function closeAuthPanel() {
    els.authPanel.hidden = true;
    els.authError.hidden = true;
  }

  // ---------- GitHub Inventory Fetch & Optional Save ----------

  function decodeBase64Utf8(base64Str) {
    const clean = base64Str.replace(/\s/g, "");
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  function encodeUtf8Base64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  async function fetchInventoryFromGitHub(owner, repo, token) {
    const path = encodeURIComponent(CONFIG.inventoryPath).replace(/%2F/g, "/");
    const branch = encodeURIComponent(CONFIG.githubBranch || "main");
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
      repo
    )}/contents/${path}?ref=${branch}&_=${Date.now()}`;

    const res = await fetch(url, {
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json"
      }
    });

    if (res.status === 401 || res.status === 403) {
      const err = new Error("Token rejected or expired. Check your GitHub token.");
      err.isAuthExpired = true;
      throw err;
    }
    if (res.status === 404) {
      throw new Error(`Could not find '${CONFIG.inventoryPath}' in ${owner}/${repo} (branch: ${branch}).`);
    }
    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`);
    }

    const payload = await res.json();
    const data = JSON.parse(decodeBase64Utf8(payload.content));
    return { sha: payload.sha, data };
  }

  function indexInventory(data) {
    state.inventory = data;
    state.flatVariants = [];
    state.byBarcode = new Map();

    for (const print of data.prints || []) {
      const isPrintTracked = print.trackInventory !== false;
      for (const variant of print.variants || []) {
        const barcode = normalizeBarcode(variant.barcode);
        const item = {
          printId: print.id || "",
          variantId: variant.id || "",
          printName: print.name || "Untitled",
          collection: print.collection || "",
          thumbnail: variant.thumbnail || print.thumbnail || "",
          size: variant.size || "Standard",
          sku: variant.sku || "",
          barcode,
          price: Number(variant.price) || 0,
          expectedQty: Number(variant.qty) || 0,
          trackInventory: isPrintTracked && variant.trackInventory !== false
        };
        state.flatVariants.push(item);
        if (barcode) {
          state.byBarcode.set(barcode, item);
        }
      }
    }
  }

  function setSyncPill(text, mode) {
    els.syncStatus.textContent = text;
    els.syncStatus.classList.remove("is-live", "is-error");
    if (mode === "live") els.syncStatus.classList.add("is-live");
    if (mode === "error") els.syncStatus.classList.add("is-error");
  }

  async function loadInventory() {
    const creds = loadStoredCreds();
    if (!creds) {
      setSyncPill("Setup needed", "error");
      els.inventoryMeta.textContent = `Connect your private GitHub repo above · ${APP_VERSION}`;
      openAuthPanel();
      return;
    }

    els.refreshBtn.classList.add("is-spinning");
    setSyncPill("Syncing…");
    clearError();

    try {
      const { sha, data } = await fetchInventoryFromGitHub(creds.owner, creds.repo, creds.token);
      if (!data || !Array.isArray(data.prints)) {
        throw new Error("inventory.json is missing a 'prints' array.");
      }
      state.remoteSha = sha;
      indexInventory(data);
      closeAuthPanel();

      const timeStr = new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      setSyncPill(`Synced · ${timeStr}`, "live");
      els.inventoryMeta.textContent = `${data.prints.length} prints (${state.flatVariants.length} sizes) · ${creds.owner}/${creds.repo} · ${APP_VERSION}`;
      renderAll();
    } catch (err) {
      console.error("Inventory load failed:", err);
      setSyncPill(err.isAuthExpired ? "Token needed" : "Sync failed", "error");
      if (err.isAuthExpired) {
        openAuthPanel(err.message);
      } else {
        showError(`Could not load inventory: ${err.message}`);
      }
    } finally {
      els.refreshBtn.classList.remove("is-spinning");
    }
  }

  // ---------- Stock-Take Counting Logic ----------

  function lookupVariant(rawCode) {
    const needle = normalizeBarcode(rawCode);
    if (!needle) return null;
    if (state.byBarcode.has(needle)) return state.byBarcode.get(needle);
    const stripped = needle.replace(/^0+/, "");
    if (stripped.length >= 8) {
      for (const [k, v] of state.byBarcode.entries()) {
        if (k.replace(/^0+/, "") === stripped) return v;
      }
    }
    return null;
  }

  function getCountedQty(barcode) {
    const key = normalizeBarcode(barcode);
    const entry = state.session.counts[key] || state.session.unknown[key];
    return entry ? Number(entry.qty) || 0 : 0;
  }

  function adjustCount(barcode, delta, isUnknown = false, withBeep = false) {
    const key = normalizeBarcode(barcode);
    if (!key) return;
    const bucket = isUnknown ? state.session.unknown : state.session.counts;
    const existing = bucket[key] || { qty: 0, lastScannedAt: 0 };
    const nextQty = Math.max(0, (Number(existing.qty) || 0) + delta);

    if (nextQty === 0) {
      delete bucket[key];
    } else {
      bucket[key] = { qty: nextQty, lastScannedAt: Date.now() };
    }

    if (withBeep && delta > 0) {
      playSuccessBeep();
    }

    saveSession();
    if (state.lastScanned && state.lastScanned.barcode === key) {
      state.lastScanned.countedQty = nextQty;
    }
    renderAll();
  }

  function recordBarcodeScan(rawCode) {
    if (state.pendingScan) return; // Wait until user taps Accept or Cancel

    const code = normalizeBarcode(rawCode);
    if (!code) return;

    const now = Date.now();
    // Grace cooldown after accepting/cancelling so moving the camera away doesn't immediately re-trigger
    if (code === state.lastBarcodeValue && now - state.lastBarcodeAt < CONFIG.sameBarcodeCooldownMs) {
      return;
    }
    if (code !== state.lastBarcodeValue && now - state.lastAnyScanAt < CONFIG.differentBarcodeCooldownMs) {
      return;
    }

    const variant = lookupVariant(code);

    // Ignore 1-frame glare misreads for unknown codes; require 3 consistent frames
    if (!variant && state.flatVariants.length > 0) {
      if (code === state.unknownCandidateCode && now - state.unknownCandidateAt < 1800) {
        state.unknownCandidateCount += 1;
      } else {
        state.unknownCandidateCode = code;
        state.unknownCandidateCount = 1;
      }
      state.unknownCandidateAt = now;
      if (state.unknownCandidateCount < 3) {
        return;
      }
    }

    state.unknownCandidateCode = "";
    state.unknownCandidateCount = 0;

    // Pause camera immediately so the barcode cannot scan twice while held in place
    if (state.isCameraRunning && !state.isScannerPaused) {
      pauseScanner(false);
    }

    if (variant) {
      const key = variant.barcode;
      const alreadyCounted = state.session.counts[key] ? Number(state.session.counts[key].qty) || 0 : 0;
      playSuccessBeep();
      flashScanner(true);

      state.pendingScan = {
        isUnknown: false,
        barcode: key,
        printName: variant.printName,
        size: variant.size,
        thumbnail: variant.thumbnail,
        expectedQty: variant.expectedQty,
        alreadyCounted,
        addQty: 1
      };
    } else {
      const alreadyCounted = state.session.unknown[code] ? Number(state.session.unknown[code].qty) || 0 : 0;
      playErrorBeep();
      flashScanner(false);

      state.pendingScan = {
        isUnknown: true,
        barcode: code,
        printName: "Unknown Barcode",
        size: "Not in inventory.json",
        thumbnail: "",
        expectedQty: 0,
        alreadyCounted,
        addQty: 1
      };
    }

    renderAll();
  }

  function acceptPendingScan() {
    if (!state.pendingScan) return;
    const pending = state.pendingScan;
    const now = Date.now();
    const qtyToAdd = Math.max(1, Number(pending.addQty) || 1);

    const bucket = pending.isUnknown ? state.session.unknown : state.session.counts;
    const prev = bucket[pending.barcode] ? Number(bucket[pending.barcode].qty) || 0 : 0;
    const nextQty = prev + qtyToAdd;
    bucket[pending.barcode] = { qty: nextQty, lastScannedAt: now };
    saveSession();

    state.lastBarcodeValue = pending.barcode;
    state.lastBarcodeAt = now;
    state.lastAnyScanAt = now;

    state.lastScanned = {
      isUnknown: pending.isUnknown,
      barcode: pending.barcode,
      printName: pending.printName,
      size: pending.size,
      thumbnail: pending.thumbnail,
      expectedQty: pending.expectedQty,
      countedQty: nextQty
    };
    state.pendingScan = null;

    renderAll();
    resumeScanner();
  }

  function cancelPendingScan() {
    if (!state.pendingScan) return;
    const now = Date.now();
    state.lastBarcodeValue = state.pendingScan.barcode;
    state.lastBarcodeAt = now;
    state.lastAnyScanAt = now;
    state.pendingScan = null;
    renderAll();
    resumeScanner();
  }

  // ---------- Rendering ----------

  function computeMetrics() {
    let totalUnits = 0;
    let variantsScanned = 0;

    for (const entry of Object.values(state.session.counts)) {
      if (entry.qty > 0) {
        totalUnits += entry.qty;
        variantsScanned += 1;
      }
    }
    for (const entry of Object.values(state.session.unknown)) {
      if (entry.qty > 0) {
        totalUnits += entry.qty;
        variantsScanned += 1;
      }
    }

    const uncounted = [];
    const diffs = [];

    for (const v of state.flatVariants) {
      if (!v.trackInventory) continue;
      const counted = state.session.counts[v.barcode] ? state.session.counts[v.barcode].qty : 0;
      if (counted === 0 && v.expectedQty > 0) {
        uncounted.push(v);
      }
      if (counted !== v.expectedQty) {
        diffs.push({ variant: v, counted, diff: counted - v.expectedQty });
      }
    }

    return { totalUnits, variantsScanned, uncounted, diffs };
  }

  function renderLastScanned() {
    // Pending confirmation card takes priority over last accepted summary
    if (state.pendingScan) {
      const item = state.pendingScan;
      const thumb = item.thumbnail ? escapeHtml(item.thumbnail) : FALLBACK_THUMB;
      els.lastScannedCard.classList.add("is-pending");
      els.lastScannedCard.classList.toggle("is-unknown", Boolean(item.isUnknown));
      els.lastScannedCard.hidden = false;

      const subLine = item.isUnknown
        ? `Barcode ${escapeHtml(item.barcode)} · Already counted: ${item.alreadyCounted}`
        : `${escapeHtml(item.size)} · Counted: ${item.alreadyCounted} / Expected: ${item.expectedQty}`;

      els.lastScannedCard.innerHTML = `
        <div class="last-scanned-row">
          <img
            class="thumb-sm"
            src="${thumb}"
            alt="${escapeHtml(item.printName)}"
            onerror="this.onerror=null;this.src='${FALLBACK_THUMB}';"
          />
          <div class="last-scanned-body">
            <div class="last-scanned-kicker">${item.isUnknown ? "Unlisted Barcode — Confirm?" : "Scanned — Tap Accept"}</div>
            <div class="last-scanned-title">${escapeHtml(item.printName)}</div>
            <div class="last-scanned-sub">${subLine}</div>
          </div>
          <div class="stepper">
            <button type="button" class="step-btn" data-pending-step="-1" aria-label="Decrease quantity to add">&minus;</button>
            <span class="step-count">+${item.addQty}</span>
            <button type="button" class="step-btn is-plus" data-pending-step="1" aria-label="Increase quantity to add">+</button>
          </div>
        </div>
        <div class="pending-actions">
          <button type="button" class="btn-secondary" data-action="cancel-scan">Cancel</button>
          <button type="button" class="btn-primary-emerald" data-action="accept-scan">Accept (+${item.addQty})</button>
        </div>
      `;
      return;
    }

    els.lastScannedCard.classList.remove("is-pending");
    if (!state.lastScanned) {
      els.lastScannedCard.hidden = true;
      return;
    }
    const item = state.lastScanned;
    const thumb = item.thumbnail ? escapeHtml(item.thumbnail) : FALLBACK_THUMB;
    els.lastScannedCard.classList.toggle("is-unknown", Boolean(item.isUnknown));
    els.lastScannedCard.hidden = false;

    els.lastScannedCard.innerHTML = `
      <div class="last-scanned-row">
        <img
          class="thumb-sm"
          src="${thumb}"
          alt="${escapeHtml(item.printName)}"
          onerror="this.onerror=null;this.src='${FALLBACK_THUMB}';"
        />
        <div class="last-scanned-body">
          <div class="last-scanned-kicker">${item.isUnknown ? "Recorded (Unlisted)" : "Accepted In Stock"}</div>
          <div class="last-scanned-title">${escapeHtml(item.printName)}</div>
          <div class="last-scanned-sub">
            ${escapeHtml(item.size)} · ${item.isUnknown ? escapeHtml(item.barcode) : `Expected ${item.expectedQty}`}
          </div>
        </div>
        <div class="stepper">
          <button type="button" class="step-btn" data-step="-1" data-barcode="${escapeHtml(item.barcode)}" data-unknown="${item.isUnknown ? "1" : "0"}" aria-label="Decrease count">&minus;</button>
          <span class="step-count">${item.countedQty}</span>
          <button type="button" class="step-btn is-plus" data-step="1" data-barcode="${escapeHtml(item.barcode)}" data-unknown="${item.isUnknown ? "1" : "0"}" aria-label="Increase count">+</button>
        </div>
      </div>
    `;
  }

  function renderVariantRowHtml(v, counted, isUnknown = false) {
    const diff = counted - v.expectedQty;
    let pillHtml = "";
    if (isUnknown) {
      pillHtml = `<span class="var-pill is-short">Unlisted</span>`;
    } else if (diff === 0) {
      pillHtml = `<span class="var-pill is-match">Matches (${v.expectedQty})</span>`;
    } else if (diff < 0) {
      pillHtml = `<span class="var-pill is-short">Exp ${v.expectedQty} (${diff})</span>`;
    } else {
      pillHtml = `<span class="var-pill is-over">Exp ${v.expectedQty} (+${diff})</span>`;
    }

    const thumb = v.thumbnail ? escapeHtml(v.thumbnail) : FALLBACK_THUMB;
    return `
      <article class="count-row">
        <img
          class="thumb-sm"
          src="${thumb}"
          alt="${escapeHtml(v.printName)}"
          onerror="this.onerror=null;this.src='${FALLBACK_THUMB}';"
        />
        <div class="count-row-info">
          <h3 class="count-row-title">${escapeHtml(v.printName)}</h3>
          <p class="count-row-size">${escapeHtml(v.size)}</p>
          <div class="count-row-meta">
            ${pillHtml}
            <span>${escapeHtml(v.barcode)}</span>
          </div>
        </div>
        <div class="stepper">
          <button type="button" class="step-btn" data-step="-1" data-barcode="${escapeHtml(v.barcode)}" data-unknown="${isUnknown ? "1" : "0"}" aria-label="Decrease count">&minus;</button>
          <span class="step-count">${counted}</span>
          <button type="button" class="step-btn is-plus" data-step="1" data-barcode="${escapeHtml(v.barcode)}" data-unknown="${isUnknown ? "1" : "0"}" aria-label="Increase count">+</button>
        </div>
      </article>
    `;
  }

  function renderList(metrics) {
    const query = els.searchInput.value.trim().toLowerCase();

    // Manual Search Mode
    if (query) {
      const tokens = query.split(/\s+/).filter(Boolean);
      const matches = state.flatVariants.filter((v) => {
        const hay = `${v.printName} ${v.size} ${v.barcode} ${v.sku}`.toLowerCase();
        return tokens.every((t) => hay.includes(t));
      });

      if (matches.length === 0) {
        els.listArea.innerHTML = `<div class="empty-note">No prints matched “${escapeHtml(query)}”.</div>`;
        return;
      }

      const slice = matches.slice(0, 60);
      els.listArea.innerHTML = slice
        .map((v) => renderVariantRowHtml(v, getCountedQty(v.barcode), false))
        .join("");
      return;
    }

    // Tabbed Review Mode
    if (state.activeTab === "scanned") {
      const rows = [];
      for (const [barcode, entry] of Object.entries(state.session.counts)) {
        if (entry.qty <= 0) continue;
        const v = state.byBarcode.get(barcode) || {
          printName: "Removed from catalog",
          size: "Standard",
          barcode,
          thumbnail: "",
          expectedQty: 0
        };
        rows.push({ v, counted: entry.qty, ts: entry.lastScannedAt || 0, isUnknown: false });
      }
      for (const [barcode, entry] of Object.entries(state.session.unknown)) {
        if (entry.qty <= 0) continue;
        rows.push({
          v: {
            printName: "Unknown Barcode",
            size: "Not in inventory.json",
            barcode,
            thumbnail: "",
            expectedQty: 0
          },
          counted: entry.qty,
          ts: entry.lastScannedAt || 0,
          isUnknown: true
        });
      }

      rows.sort((a, b) => b.ts - a.ts);
      if (rows.length === 0) {
        els.listArea.innerHTML = `<div class="empty-note">Ready to scan. Point your iPhone upright at a vertical barcode — it will beep and pause for you to tap Accept.</div>`;
        return;
      }
      els.listArea.innerHTML = rows
        .map((r) => renderVariantRowHtml(r.v, r.counted, r.isUnknown))
        .join("");
      return;
    }

    if (state.activeTab === "uncounted") {
      const list = metrics.uncounted;
      if (list.length === 0) {
        els.listArea.innerHTML = `<div class="empty-note">Every expected print variant has been counted!</div>`;
        return;
      }
      const limit = state.showAllRows ? list.length : 80;
      let html = list
        .slice(0, limit)
        .map((v) => renderVariantRowHtml(v, 0, false))
        .join("");
      if (list.length > limit) {
        html += `<button type="button" class="btn-secondary" data-action="show-all">Show all ${list.length} uncounted variants</button>`;
      }
      els.listArea.innerHTML = html;
      return;
    }

    if (state.activeTab === "diffs") {
      const list = metrics.diffs;
      if (list.length === 0) {
        els.listArea.innerHTML = `<div class="empty-note">No differences yet — counted stock matches expected stock!</div>`;
        return;
      }
      // Show scanned differences first, then uncounted differences
      const sorted = [...list].sort((a, b) => {
        if (a.counted > 0 && b.counted === 0) return -1;
        if (a.counted === 0 && b.counted > 0) return 1;
        return a.variant.printName.localeCompare(b.variant.printName);
      });
      const limit = state.showAllRows ? sorted.length : 80;
      let html = sorted
        .slice(0, limit)
        .map((d) => renderVariantRowHtml(d.variant, d.counted, false))
        .join("");
      if (sorted.length > limit) {
        html += `<button type="button" class="btn-secondary" data-action="show-all">Show all ${sorted.length} differences</button>`;
      }
      els.listArea.innerHTML = html;
    }
  }

  function renderAll() {
    const metrics = computeMetrics();
    els.liveTotalScanned.textContent = `${metrics.totalUnits} counted`;
    els.statUnits.textContent = String(metrics.totalUnits);
    els.statVariants.textContent = String(metrics.variantsScanned);
    els.statDiffs.textContent = String(metrics.diffs.length);

    els.tabCountScanned.textContent = String(metrics.variantsScanned);
    els.tabCountUncounted.textContent = String(metrics.uncounted.length);
    els.tabCountDiffs.textContent = String(metrics.diffs.length);

    renderLastScanned();
    renderList(metrics);
  }

  // ---------- CSV Export (iPhone Share Sheet + Download Fallback) ----------

  function csvEscape(val) {
    const str = String(val ?? "");
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  async function exportStockTakeCsv() {
    const lines = [
      ["Item Name", "Size", "Barcode", "SKU", "Price (GBP)", "Expected Qty", "Counted Qty", "Variance", "Status"]
        .map(csvEscape)
        .join(",")
    ];

    for (const v of state.flatVariants) {
      const counted = state.session.counts[v.barcode] ? state.session.counts[v.barcode].qty : 0;
      if (!v.trackInventory && counted === 0) continue;
      const variance = counted - v.expectedQty;
      let status = "Uncounted";
      if (counted > 0 && variance === 0) status = "Matched";
      else if (counted > 0 && variance !== 0) status = "Variance";

      lines.push(
        [
          v.printName,
          v.size,
          v.barcode,
          v.sku,
          v.price.toFixed(2),
          v.expectedQty,
          counted,
          variance,
          status
        ]
          .map(csvEscape)
          .join(",")
      );
    }

    for (const [barcode, entry] of Object.entries(state.session.unknown)) {
      if (entry.qty <= 0) continue;
      lines.push(
        ["Unknown Barcode", "", barcode, "", "", 0, entry.qty, entry.qty, "Unknown Barcode"]
          .map(csvEscape)
          .join(",")
      );
    }

    const csvContent = "\uFEFF" + lines.join("\r\n") + "\r\n";
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `printstock-stocktake-${stamp}.csv`;
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });

    // Use native iPhone Share Sheet (AirDrop / Save to Files / Mail) when available
    try {
      const file = new File([blob], filename, { type: "text/csv" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: `PrintStock Stock Take (${stamp})`
        });
        showStatus("CSV stock-take report shared.");
        return;
      }
    } catch (err) {
      if (err && err.name === "AbortError") return; // User closed Share Sheet
    }

    // Fallback direct download
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showStatus(`Downloaded ${filename}`);
  }

  // ---------- Save Actual Stock Take to Separate inventoryactual.json on GitHub ----------

  async function fetchFileSha(owner, repo, token, filePath) {
    const safePath = encodeURIComponent(filePath).replace(/%2F/g, "/");
    const branch = encodeURIComponent(CONFIG.githubBranch || "main");
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
      repo
    )}/contents/${safePath}?ref=${branch}&_=${Date.now()}`;

    const res = await fetch(url, {
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json"
      }
    });

    if (res.status === 404) return null; // File doesn't exist yet — GitHub will create it
    if (res.status === 401 || res.status === 403) {
      const err = new Error("Your saved token lacks access. Tap the padlock icon to enter your Read & Write token.");
      err.isAuthExpired = true;
      throw err;
    }
    if (!res.ok) {
      throw new Error(`GitHub check failed (HTTP ${res.status})`);
    }
    const payload = await res.json();
    return payload.sha || null;
  }

  function buildActualInventoryPayload() {
    const metrics = computeMetrics();
    const items = [];

    for (const v of state.flatVariants) {
      const entry = state.session.counts[v.barcode];
      const actualQty = entry ? Number(entry.qty) || 0 : 0;
      const scanned = Boolean(entry && actualQty > 0);
      if (!v.trackInventory && !scanned) continue;

      const variance = actualQty - v.expectedQty;
      let status = "uncounted";
      if (scanned && variance === 0) status = "matched";
      else if (scanned && variance !== 0) status = "variance";

      items.push({
        printId: v.printId || "",
        variantId: v.variantId || "",
        name: v.printName,
        size: v.size,
        sku: v.sku || "",
        barcode: v.barcode,
        price: v.price,
        expectedQty: v.expectedQty,
        actualQty,
        variance,
        status,
        scanned,
        lastScannedAt: entry && entry.lastScannedAt ? new Date(entry.lastScannedAt).toISOString() : null
      });
    }

    const unknownBarcodes = Object.entries(state.session.unknown)
      .filter(([, e]) => e && Number(e.qty) > 0)
      .map(([barcode, e]) => ({
        barcode,
        actualQty: Number(e.qty) || 0,
        lastScannedAt: e.lastScannedAt ? new Date(e.lastScannedAt).toISOString() : null
      }));

    return {
      currency: (state.inventory && state.inventory.currency) || CONFIG.defaultCurrency || "GBP",
      stockTakeStartedAt: state.session.startedAt,
      savedAt: new Date().toISOString(),
      sourceInventoryUpdatedAt: (state.inventory && state.inventory.updatedAt) || "",
      summary: {
        totalUnitsCounted: metrics.totalUnits,
        variantsScanned: metrics.variantsScanned,
        trackedVariantsTotal: items.length,
        variantsWithVariance: metrics.diffs.length,
        unknownBarcodesCount: unknownBarcodes.length
      },
      items,
      unknownBarcodes
    };
  }

  async function saveCountsToGitHub() {
    const creds = loadStoredCreds();
    if (!creds) {
      openAuthPanel("Connect your private repo first.");
      return;
    }

    const metrics = computeMetrics();
    if (metrics.totalUnits === 0) {
      showError("Scan at least one print before saving inventoryactual.json to GitHub.");
      return;
    }

    const targetPath = CONFIG.actualOutputPath || "inventoryactual.json";
    const confirmed = window.confirm(
      `Save this stock take (${metrics.totalUnits} units across ${metrics.variantsScanned} scanned variants) to ${targetPath} in ${creds.owner}/${creds.repo}?\n\nYour live inventory.json will NOT be modified.`
    );
    if (!confirmed) return;

    els.pushGithubBtn.disabled = true;
    els.pushGithubBtn.textContent = "Saving…";
    clearError();

    try {
      const actualPayload = buildActualInventoryPayload();
      const contentB64 = encodeUtf8Base64(JSON.stringify(actualPayload, null, 2) + "\n");
      const safePath = encodeURIComponent(targetPath).replace(/%2F/g, "/");
      const url = `https://api.github.com/repos/${encodeURIComponent(creds.owner)}/${encodeURIComponent(
        creds.repo
      )}/contents/${safePath}`;

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const existingSha = await fetchFileSha(creds.owner, creds.repo, creds.token, targetPath);
        const body = {
          message: `Save stock take to ${targetPath} (${metrics.totalUnits} units counted)`,
          content: contentB64,
          branch: CONFIG.githubBranch || "main"
        };
        if (existingSha) {
          body.sha = existingSha;
        }

        const res = await fetch(url, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${creds.token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "Content-Type": "application/json"
          },
          body: JSON.stringify(body)
        });

        if (res.ok) {
          showStatus(`Saved ${targetPath} (${metrics.totalUnits} units) to GitHub!`);
          return;
        }
        if (res.status === 409 && attempt < 3) {
          continue;
        }
        if (res.status === 403 || res.status === 401) {
          throw new Error(
            "Your saved token is Read-Only. Tap the padlock icon to enter your Read & Write token, or use Export CSV instead."
          );
        }
        throw new Error(`GitHub save failed (HTTP ${res.status})`);
      }
    } catch (err) {
      showError(err.message || "Could not save inventoryactual.json to GitHub.");
    } finally {
      els.pushGithubBtn.disabled = false;
      els.pushGithubBtn.textContent = "Save to GitHub";
    }
  }

  // ---------- Direct Vertical Camera + ZXing-WASM Rapid Scanner ----------

  const BARCODE_READER_OPTIONS = {
    formats: ["EAN-13", "EAN-8", "UPC-A", "UPC-E", "Code128"],
    tryRotate: true,
    tryHarder: true,
    tryDownscale: true,
    maxNumberOfSymbols: 1
  };

  function loadPreferredZoom() {
    try {
      const val = parseFloat(window.localStorage.getItem(ZOOM_STORAGE_KEY) || "");
      return Number.isFinite(val) ? val : 0;
    } catch {
      return 0;
    }
  }

  function savePreferredZoom(z) {
    try {
      window.localStorage.setItem(ZOOM_STORAGE_KEY, String(z));
    } catch {
      // Ignore
    }
  }

  function getActiveVideoTrack() {
    if (!state.mediaStream) return null;
    const tracks = state.mediaStream.getVideoTracks();
    return tracks && tracks.length ? tracks[0] : null;
  }

  async function applyTrackEnhancements(track) {
    if (!track) return;
    state.zoomSteps = [];
    state.zoomIndex = 0;
    state.torchSupported = false;
    els.torchBtn.hidden = true;
    els.zoomBtn.hidden = true;
    els.zoomBtn.classList.remove("is-active");

    try {
      const caps = typeof track.getCapabilities === "function" ? track.getCapabilities() : null;
      if (!caps) return;

      if (caps.torch) {
        state.torchSupported = true;
        els.torchBtn.hidden = false;
      }

      if (
        caps.zoom &&
        typeof caps.zoom.min === "number" &&
        typeof caps.zoom.max === "number" &&
        caps.zoom.max > caps.zoom.min
      ) {
        const minZ = caps.zoom.min;
        const maxZ = caps.zoom.max;
        const candidates = [1, 1.5, 2, 3].filter((z) => z >= minZ && z <= maxZ);
        if (!candidates.length) {
          candidates.push(minZ);
          if (maxZ >= minZ * 1.5) candidates.push(Number(Math.min(maxZ, minZ * 2).toFixed(1)));
        } else if (candidates.length === 1 && maxZ > candidates[0]) {
          candidates.push(Number(Math.min(maxZ, candidates[0] * 1.5).toFixed(1)));
        }

        if (candidates.length > 1) {
          state.zoomSteps = candidates;
          const savedZoom = loadPreferredZoom();
          const savedIdx = savedZoom ? candidates.indexOf(savedZoom) : -1;
          state.zoomIndex = savedIdx >= 0 ? savedIdx : 0;

          if (state.zoomIndex > 0) {
            try {
              await track.applyConstraints({ advanced: [{ zoom: candidates[state.zoomIndex] }] });
            } catch {
              state.zoomIndex = 0;
            }
          }
          updateZoomButton();
        }
      }
    } catch {
      // Ignore
    }
  }

  function updateZoomButton() {
    if (state.zoomSteps.length < 2) {
      els.zoomBtn.hidden = true;
      return;
    }
    const z = state.zoomSteps[state.zoomIndex];
    els.zoomBtn.textContent = `${z}×`;
    els.zoomBtn.classList.toggle("is-active", state.zoomIndex > 0);
    els.zoomBtn.hidden = false;
  }

  async function cycleZoom() {
    if (state.zoomSteps.length < 2) return;
    const track = getActiveVideoTrack();
    if (!track || track.readyState !== "live") return;
    const nextIdx = (state.zoomIndex + 1) % state.zoomSteps.length;
    const targetZoom = state.zoomSteps[nextIdx];
    try {
      await track.applyConstraints({ advanced: [{ zoom: targetZoom }] });
      state.zoomIndex = nextIdx;
      savePreferredZoom(targetZoom);
      updateZoomButton();
    } catch {
      // Ignore
    }
  }

  function stopDecodeLoop() {
    if (state.scanTimer) {
      clearTimeout(state.scanTimer);
      state.scanTimer = null;
    }
    state.isDecodingFrame = false;
  }

  async function stopScannerCleanly() {
    stopDecodeLoop();
    if (state.mediaStream) {
      try {
        state.mediaStream.getTracks().forEach((t) => t.stop());
      } catch {
        // Ignore
      }
      state.mediaStream = null;
    }
    if (els.cameraVideo) {
      try {
        els.cameraVideo.pause();
        els.cameraVideo.srcObject = null;
      } catch {
        // Ignore
      }
    }
    state.isCameraRunning = false;
    state.isScannerPaused = false;
    state.torchOn = false;
    state.torchSupported = false;
    els.torchBtn.classList.remove("is-active");
    els.torchBtn.textContent = "Flash";
    els.torchBtn.hidden = true;
    els.zoomBtn.hidden = true;
  }

  function updateScannerUI({ scanning, paused, overlayText, showStartBtn }) {
    els.scannerFrame.classList.toggle("is-scanning", Boolean(scanning && !paused));
    if (overlayText) {
      els.scannerOverlayMsg.textContent = overlayText;
      els.scannerOverlay.hidden = false;
    } else {
      els.scannerOverlay.hidden = true;
    }
    els.startCameraBtn.hidden = !showStartBtn;

    if (scanning && !paused) {
      els.scannerStateLabel.textContent = "Ready to scan…";
      els.toggleCameraBtn.textContent = "Pause";
    } else if (scanning && paused) {
      els.scannerStateLabel.textContent = state.pendingScan ? "Tap Accept or Cancel" : "Paused";
      els.toggleCameraBtn.textContent = "Resume";
    } else {
      els.scannerStateLabel.textContent = "Camera off";
      els.toggleCameraBtn.textContent = "Start";
    }
  }

  async function decodeImageDataWithWasm(imageData) {
    if (typeof ZXingWASM === "undefined") return [];
    if (typeof ZXingWASM.readBarcodes === "function") {
      return ZXingWASM.readBarcodes(imageData, BARCODE_READER_OPTIONS);
    }
    if (typeof ZXingWASM.readBarcodesFromImageData === "function") {
      return ZXingWASM.readBarcodesFromImageData(imageData, BARCODE_READER_OPTIONS);
    }
    return [];
  }

  function computeReticleCrop(video) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const videoRect = video.getBoundingClientRect();
    const reticleRect = els.scannerReticle ? els.scannerReticle.getBoundingClientRect() : null;

    if (!reticleRect || !videoRect.width || !videoRect.height) {
      const cropW = Math.floor(vw * 0.55);
      const cropH = Math.floor(vh * 0.75);
      return {
        sx: Math.floor((vw - cropW) / 2),
        sy: Math.floor((vh - cropH) / 2),
        sw: cropW,
        sh: cropH
      };
    }

    const coverScale = Math.max(videoRect.width / vw, videoRect.height / vh);
    const visW = videoRect.width / coverScale;
    const visH = videoRect.height / coverScale;
    const visX = (vw - visW) / 2;
    const visY = (vh - visH) / 2;

    const relLeft = (reticleRect.left - videoRect.left) / videoRect.width;
    const relTop = (reticleRect.top - videoRect.top) / videoRect.height;
    const relW = reticleRect.width / videoRect.width;
    const relH = reticleRect.height / videoRect.height;

    const padX = relW * 0.25;
    const padY = relH * 0.2;

    const sx = Math.max(0, Math.floor(visX + (relLeft - padX) * visW));
    const sy = Math.max(0, Math.floor(visY + (relTop - padY) * visH));
    const ex = Math.min(vw, Math.ceil(visX + (relLeft + relW + padX) * visW));
    const ey = Math.min(vh, Math.ceil(visY + (relTop + relH + padY) * visH));

    return {
      sx,
      sy,
      sw: Math.max(64, ex - sx),
      sh: Math.max(64, ey - sy)
    };
  }

  function scheduleNextFrameScan(delayMs = 100) {
    stopDecodeLoop();
    if (!state.isCameraRunning || state.isScannerPaused) return;
    state.scanTimer = setTimeout(scanSingleFrame, delayMs);
  }

  async function scanSingleFrame() {
    if (!state.isCameraRunning || state.isScannerPaused || state.isDecodingFrame) return;

    const video = els.cameraVideo;
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      scheduleNextFrameScan(150);
      return;
    }

    state.isDecodingFrame = true;
    try {
      const { sx, sy, sw, sh } = computeReticleCrop(video);
      const maxLong = 800;
      const scale = Math.min(1, maxLong / Math.max(sw, sh));
      const dstW = Math.max(160, Math.round(sh * scale));
      const dstH = Math.max(120, Math.round(sw * scale));

      if (!state.scanCanvas) {
        state.scanCanvas = document.createElement("canvas");
        state.scanCtx = state.scanCanvas.getContext("2d", { willReadFrequently: true });
      }
      if (state.scanCanvas.width !== dstW || state.scanCanvas.height !== dstH) {
        state.scanCanvas.width = dstW;
        state.scanCanvas.height = dstH;
      }

      const ctx = state.scanCtx;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.translate(dstW, 0);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, dstH, dstW);
      ctx.restore();

      const imageData = ctx.getImageData(0, 0, dstW, dstH);
      const results = await decodeImageDataWithWasm(imageData);
      if (Array.isArray(results) && results.length > 0 && results[0] && results[0].text) {
        recordBarcodeScan(results[0].text);
      }
    } catch (err) {
      console.warn("Frame decode error:", err);
      if (!state.decodeErrorShown) {
        state.decodeErrorShown = true;
        showError(`Scanner decoder issue: ${err && err.message ? err.message : String(err)}`);
      }
    } finally {
      state.isDecodingFrame = false;
      if (state.isCameraRunning && !state.isScannerPaused) {
        scheduleNextFrameScan(100);
      }
    }
  }

  async function startScanner() {
    if (state.isStarting) return;

    if (typeof ZXingWASM === "undefined") {
      updateScannerUI({
        scanning: false,
        paused: false,
        overlayText: "Scanner engine unavailable offline. Use the manual search box below.",
        showStartBtn: false
      });
      return;
    }

    const isSecure =
      window.isSecureContext ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";

    if (!isSecure || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      updateScannerUI({
        scanning: false,
        paused: false,
        overlayText: "iPhone Safari requires HTTPS for camera access.",
        showStartBtn: false
      });
      return;
    }

    const existingTrack = getActiveVideoTrack();
    if (state.isCameraRunning && existingTrack && existingTrack.readyState === "live") {
      resumeScanner();
      return;
    }
    if (state.isCameraRunning) {
      await stopScannerCleanly();
    }

    state.isStarting = true;
    state.userManuallyPaused = false;
    updateScannerUI({
      scanning: false,
      paused: false,
      overlayText: "Starting rear camera…",
      showStartBtn: false
    });

    try {
      let stream = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1920 },
            height: { ideal: 1080 }
          },
          audio: false
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false
        });
      }

      state.mediaStream = stream;
      const video = els.cameraVideo;
      video.srcObject = stream;
      video.setAttribute("playsinline", "true");
      video.setAttribute("webkit-playsinline", "true");
      video.muted = true;
      const p = video.play();
      if (p && typeof p.catch === "function") p.catch(() => {});

      state.isCameraRunning = true;
      state.isScannerPaused = false;
      state.isStarting = false;

      const track = getActiveVideoTrack();
      if (track) {
        track.addEventListener("ended", () => {
          if (state.isCameraRunning) {
            stopScannerCleanly();
            updateScannerUI({
              scanning: false,
              paused: false,
              overlayText: "Camera stopped by iOS. Tap below to resume stock take.",
              showStartBtn: true
            });
          }
        });
      }

      updateScannerUI({ scanning: true, paused: false, overlayText: "", showStartBtn: false });
      await applyTrackEnhancements(track);
      scheduleNextFrameScan(140);

      setTimeout(() => {
        const t = getActiveVideoTrack();
        if (
          state.isCameraRunning &&
          !state.isScannerPaused &&
          (!t || t.readyState !== "live" || !video.videoWidth)
        ) {
          stopScannerCleanly();
          updateScannerUI({
            scanning: false,
            paused: false,
            overlayText: "Tap below to start rapid camera scanning & beep.",
            showStartBtn: true
          });
        }
      }, 1800);
    } catch (err) {
      state.isStarting = false;
      await stopScannerCleanly();
      const errText = String(err || "");
      let msg = "Tap below to allow camera access and enable beep sound.";
      if (/NotAllowedError|Permission/i.test(errText)) {
        msg = "Camera access was denied. Enable Camera in Safari Settings, then tap below.";
      }
      updateScannerUI({ scanning: false, paused: false, overlayText: msg, showStartBtn: true });
    }
  }

  function pauseScanner(manual = true) {
    if (!state.isCameraRunning || state.isScannerPaused) return;
    if (manual) state.userManuallyPaused = true;
    stopDecodeLoop();
    state.isScannerPaused = true;
    try {
      els.cameraVideo.pause();
    } catch {
      // Ignore
    }
    updateScannerUI({ scanning: true, paused: true, overlayText: "", showStartBtn: false });
  }

  function resumeScanner() {
    const track = getActiveVideoTrack();
    if (!state.isCameraRunning || !track || track.readyState !== "live") {
      startScanner();
      return;
    }
    state.userManuallyPaused = false;
    if (!state.isScannerPaused) return;
    state.isScannerPaused = false;
    const p = els.cameraVideo.play();
    if (p && typeof p.catch === "function") p.catch(() => {});
    updateScannerUI({ scanning: true, paused: false, overlayText: "", showStartBtn: false });
    scheduleNextFrameScan(100);
  }

  async function toggleTorch() {
    const track = getActiveVideoTrack();
    if (!track || !state.torchSupported) return;
    try {
      state.torchOn = !state.torchOn;
      await track.applyConstraints({ advanced: [{ torch: state.torchOn }] });
      els.torchBtn.classList.toggle("is-active", state.torchOn);
      els.torchBtn.textContent = state.torchOn ? "Flash On" : "Flash";
    } catch {
      state.torchOn = false;
    }
  }

  // ---------- Event Listeners ----------

  // Unlock iPhone Safari Web Audio automatically on the very first touch/click anywhere
  ["touchstart", "pointerdown", "click"].forEach((evtName) => {
    document.addEventListener(
      evtName,
      () => {
        ensureAudioUnlocked();
      },
      { passive: true, once: true }
    );
  });

  els.audioUnlockBanner.addEventListener("click", () => {
    ensureAudioUnlocked();
    state.soundEnabled = true;
    updateSoundUI();
    playSuccessBeep();
  });

  els.soundBtn.addEventListener("click", () => {
    ensureAudioUnlocked();
    state.soundEnabled = !state.soundEnabled;
    try {
      window.localStorage.setItem(SOUND_STORAGE_KEY, state.soundEnabled ? "1" : "0");
    } catch {
      // Ignore
    }
    updateSoundUI();
    if (state.soundEnabled) {
      playSuccessBeep();
    }
  });

  els.refreshBtn.addEventListener("click", () => {
    loadInventory();
  });

  els.settingsBtn.addEventListener("click", () => {
    if (els.authPanel.hidden) {
      openAuthPanel();
    } else if (loadStoredCreds()) {
      closeAuthPanel();
    }
  });

  els.authForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    ensureAudioUnlocked();
    const owner = els.authOwner.value.trim();
    const repo = els.authRepo.value.trim();
    const token = els.authToken.value.trim();
    if (!owner || !repo || !token) return;

    els.authSaveBtn.disabled = true;
    els.authSaveBtn.textContent = "Checking…";
    els.authError.hidden = true;

    try {
      await fetchInventoryFromGitHub(owner, repo, token);
      saveStoredCreds({ owner, repo, token });
      closeAuthPanel();
      await loadInventory();
    } catch (err) {
      els.authError.textContent = err.message || "Could not connect. Check username, repo name, and token.";
      els.authError.hidden = false;
    } finally {
      els.authSaveBtn.disabled = false;
      els.authSaveBtn.textContent = "Connect";
    }
  });

  els.authCancelBtn.addEventListener("click", () => closeAuthPanel());

  els.authDisconnectBtn.addEventListener("click", () => {
    clearStoredCreds();
    openAuthPanel("Disconnected. Enter a token to reconnect.");
    setSyncPill("Disconnected", "error");
  });

  els.startCameraBtn.addEventListener("click", () => {
    ensureAudioUnlocked();
    playSuccessBeep();
    startScanner();
  });

  els.toggleCameraBtn.addEventListener("click", () => {
    ensureAudioUnlocked();
    if (!state.isCameraRunning) startScanner();
    else if (state.isScannerPaused) resumeScanner();
    else pauseScanner(true);
  });

  els.zoomBtn.addEventListener("click", () => {
    ensureAudioUnlocked();
    cycleZoom();
  });

  els.torchBtn.addEventListener("click", () => {
    ensureAudioUnlocked();
    toggleTorch();
  });

  els.exportCsvBtn.addEventListener("click", () => {
    exportStockTakeCsv();
  });

  els.pushGithubBtn.addEventListener("click", () => {
    saveCountsToGitHub();
  });

  els.resetSessionBtn.addEventListener("click", () => {
    const confirmed = window.confirm("Clear all counted quantities and start a fresh stock take?");
    if (!confirmed) return;
    state.session = { startedAt: new Date().toISOString(), counts: {}, unknown: {} };
    state.pendingScan = null;
    state.lastScanned = null;
    state.lastBarcodeValue = "";
    saveSession();
    renderAll();
    resumeScanner();
    showStatus("Stock take reset — ready for a fresh count.");
  });

  els.searchInput.addEventListener("input", () => {
    els.clearSearchBtn.hidden = els.searchInput.value.length === 0;
    renderAll();
  });

  els.clearSearchBtn.addEventListener("click", () => {
    els.searchInput.value = "";
    els.clearSearchBtn.hidden = true;
    renderAll();
  });

  els.reviewTabs.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-tab]");
    if (!btn) return;
    state.activeTab = btn.getAttribute("data-tab");
    state.showAllRows = false;
    els.reviewTabs.querySelectorAll(".tab-btn").forEach((b) => {
      b.classList.toggle("is-active", b === btn);
    });
    renderAll();
  });

  // Delegated clicks on both the Pending/Last Scanned card and List Area
  function handleStepperClick(event) {
    const actionEl = event.target.closest("[data-action]");
    if (actionEl) {
      ensureAudioUnlocked();
      const action = actionEl.getAttribute("data-action");
      if (action === "accept-scan") {
        acceptPendingScan();
        return;
      }
      if (action === "cancel-scan") {
        cancelPendingScan();
        return;
      }
      if (action === "show-all") {
        state.showAllRows = true;
        renderAll();
        return;
      }
    }

    const pendingStepBtn = event.target.closest("[data-pending-step]");
    if (pendingStepBtn && state.pendingScan) {
      ensureAudioUnlocked();
      const delta = parseInt(pendingStepBtn.getAttribute("data-pending-step"), 10) || 0;
      state.pendingScan.addQty = Math.max(1, (Number(state.pendingScan.addQty) || 1) + delta);
      renderLastScanned();
      return;
    }

    const stepBtn = event.target.closest("[data-step]");
    if (stepBtn) {
      ensureAudioUnlocked();
      const delta = parseInt(stepBtn.getAttribute("data-step"), 10) || 0;
      const barcode = stepBtn.getAttribute("data-barcode");
      const isUnknown = stepBtn.getAttribute("data-unknown") === "1";
      adjustCount(barcode, delta, isUnknown, delta > 0);
    }
  }

  els.lastScannedCard.addEventListener("click", handleStepperClick);
  els.listArea.addEventListener("click", handleStepperClick);

  // Cleanly stop/restart camera on iOS Home Screen PWA background/resume
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (state.isCameraRunning) stopScannerCleanly();
    } else if (document.visibilityState === "visible") {
      if (!state.userManuallyPaused && !state.pendingScan) startScanner();
    }
  });

  // In-app portrait lock when phone turns sideways
  function syncInAppPortraitLock() {
    const isPhoneLandscape =
      window.innerWidth > window.innerHeight &&
      window.innerHeight <= 560 &&
      ("ontouchstart" in window || navigator.maxTouchPoints > 0);

    if (!isPhoneLandscape) {
      document.documentElement.removeAttribute("data-portrait-lock");
      return;
    }

    let angle = 90;
    if (window.screen && window.screen.orientation && typeof window.screen.orientation.angle === "number") {
      angle = window.screen.orientation.angle;
    } else if (typeof window.orientation === "number") {
      angle = window.orientation;
    }
    document.documentElement.setAttribute(
      "data-portrait-lock",
      angle === 270 || angle === -90 ? "right" : "left"
    );
  }

  window.addEventListener("orientationchange", syncInAppPortraitLock);
  window.addEventListener("resize", syncInAppPortraitLock);
  if (window.screen && window.screen.orientation) {
    if (typeof window.screen.orientation.addEventListener === "function") {
      window.screen.orientation.addEventListener("change", syncInAppPortraitLock);
    }
    if (typeof window.screen.orientation.lock === "function") {
      window.screen.orientation.lock("portrait").catch(() => {});
    }
  }
  syncInAppPortraitLock();

  // ---------- Bootstrap ----------

  loadSoundPreference();
  loadSession();
  renderAll();

  (async () => {
    await hydrateStoredCredsFromIdb();
    loadInventory();
    startScanner();
  })();
})();
