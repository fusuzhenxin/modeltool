/* Task records stay on this device. The old combined key is read for compatibility. */
const Store = (() => {
  const KEY = "model-eval-site-v1";
  const TASK = "model-eval-task:";
  const BASIC = "model-eval-basic-report";
  const memoryOnly = new Set();
  const legacyIds = new Set();
  let warning = "";
  const USER = "model-eval-user-v1";
  const LEGACY_APIKEY = "model-eval-endpoint-v1";
  const APIKEY = "model-eval-profiles-v3";
  let state = null;

  function blank() {
    return {
      version: 2,
      tasks: [],
      recent: [],
      basicReport: null,
      snapshot: {
        frozen: false,
        score: null,
        time: "",
        modelName: "",
        hold: "",
        parts: {
          meta: { score: null, time: "" },
          basic: { score: null, time: "" },
          candy: { score: null, time: "" },
          pelican: { score: null, time: "" }
        }
      }
    };
  }

  function stripDemo(saved) {
    const demo = /^(b[1-4]|c[0-4]|cp\d+|p[1-4])$/;
    const next = blank();
    next.tasks = (saved.tasks || []).filter((item) => item && item.id && !demo.test(item.id));
    next.basicReport = saved.basicReport || null;
    return next;
  }

  function warn(message) {
    if (warning === message) return;
    warning = message;
    if (typeof UI !== "undefined") UI.toast?.(message);
  }

  function ended(item) {
    return item?.status === "done" || item?.status === "stopped";
  }

  // A previous checkpoint must not restart a finished test in another tab.
  function discardCheckpoint(name, key) {
    try {
      const storage = globalThis[name];
      const item = JSON.parse(storage.getItem(key));
      if (item && !ended(item)) storage.removeItem(key);
    } catch (_) { /* Storage access may be disabled. */ }
  }

  function writeRecord(key, value) {
    const raw = JSON.stringify(value);
    try {
      localStorage.setItem(key, raw);
      memoryOnly.delete(key);
      try { sessionStorage.removeItem(key); } catch (_) {}
    } catch (_) {
      try {
        sessionStorage.setItem(key, raw);
        memoryOnly.delete(key);
        warn("本机存储不可用，记录暂存在此标签页，关闭前请保存结果。");
      } catch (_) {
        memoryOnly.add(key);
        if (key.startsWith(TASK) && ended(value)) {
          discardCheckpoint("sessionStorage", key);
        }
        warn("浏览器无法保存记录，请在刷新或离开前保存结果。");
      }
      if (key.startsWith(TASK) && ended(value)) {
        discardCheckpoint("localStorage", key);
        removeLegacy(value.id);
      }
    }
  }

  function save(id) {
    const current = task(id);
    if (current) writeRecord(TASK + id, current);
  }

  function readRecords(storage, records, temporary) {
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key !== BASIC && !key?.startsWith(TASK)) continue;
      try {
        const value = JSON.parse(storage.getItem(key));
        if (key === BASIC) state.basicReport = value;
        else if (value?.id && key === TASK + value.id) {
          if (temporary && ended(records.get(value.id)) && !ended(value)) {
            storage.removeItem(key);
            continue;
          }
          records.set(value.id, value);
        }
        if (temporary) warn("有记录仅保存在此标签页，关闭前请保存结果。");
      } catch (_) { /* Skip a malformed entry without losing unrelated tasks. */ }
    }
  }

  function removeRecord(key) {
    memoryOnly.delete(key);
    try { localStorage.removeItem(key); } catch (_) { warn("无法删除本机记录，请检查浏览器存储权限。"); }
    try { sessionStorage.removeItem(key); } catch (_) {}
  }

  const emptyEndpoint = { baseUrl: "", apiKey: "", modelOverride: "", protocol: "auto", discoveredModels: [] };
  let endpoint = emptyEndpoint;
  let profiles = [];
  let activeId = "";
  let storedEndpoints = null;
  let opening = null;

  function init() {
    if (!opening) opening = openSite();
    return opening;
  }

  async function openSite() {
    if (!state) {
      try {
        const raw = localStorage.getItem(KEY);
        if (!raw) state = blank();
        else {
          const saved = JSON.parse(raw);
          state = !saved.version || saved.version < 2 ? stripDemo(saved) : saved;
        }
      } catch (err) {
        state = blank();
      }
      if (!state || !Array.isArray(state.tasks)) state = blank();
      const records = new Map();
      for (const item of state.tasks) {
        if (!item?.id) continue;
        legacyIds.add(item.id);
        records.set(item.id, item);
      }
      try { readRecords(localStorage, records, false); } catch (_) {}
      try { readRecords(sessionStorage, records, true); } catch (_) {}
      state.tasks = [...records.values()].sort((a, b) =>
        String(b.createdAt || "").localeCompare(String(a.createdAt || "")) || (b.createdMs || 0) - (a.createdMs || 0));
      recalc();
      globalThis.addEventListener?.("storage", syncCompletedTask);
    }
    await loadEndpoint();
    return state;
  }

  function syncCompletedTask(event) {
    if (!event.key?.startsWith(TASK) || event.storageArea !== localStorage) return;
    const id = event.key.slice(TASK.length);
    const current = task(id);
    if (!current || ended(current) || memoryOnly.has(event.key)) return;
    let saved;
    try { saved = JSON.parse(localStorage.getItem(event.key)); } catch (_) { return; }
    if (saved && (saved.id !== id || !ended(saved))) return;
    discardCheckpoint("sessionStorage", event.key);
    if (saved) Object.assign(current, saved);
    else state.tasks = state.tasks.filter(row => row.id !== id);
    recalc();
    if (typeof App !== "undefined" && ["tasks", "records"].includes(App.page)) App.paint(App.page);
  }

  function user() {
    try {
      const raw = sessionStorage.getItem(USER) || localStorage.getItem(USER);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      return null;
    }
  }

  function setUser(account, remember) {
    const name = account.trim();
    const record = { account: name, name };
    sessionStorage.removeItem(USER);
    localStorage.removeItem(USER);
    (remember ? localStorage : sessionStorage).setItem(USER, JSON.stringify(record));
    return record;
  }

  function logout() {
    sessionStorage.removeItem(USER);
    localStorage.removeItem(USER);
  }

  function api(cfg = endpoint) {
    const { baseUrl, apiKey, modelOverride, protocol, discoveredModels } = cfg;
    const mode = baseUrl && typeof Api !== "undefined" && Api.protocolHint && (!protocol || protocol === "auto")
      ? Api.protocolHint(baseUrl, apiKey) : protocol;
    return { baseUrl, apiKey, modelOverride,
      ...(mode && mode !== "auto" ? { protocol: mode } : {}),
      ...(discoveredModels?.length ? { discoveredModels: [...discoveredModels] } : {}) };
  }

  function bytesToB64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  function b64ToBytes(text) {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function sealDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("model-eval-seal-v1", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("keys");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function sealingKey() {
    if (!crypto.subtle) throw new Error("当前页面不能加密保存密钥");
    const db = await sealDb();
    try {
      const existing = await new Promise((resolve, reject) => {
        const request = db.transaction("keys", "readonly").objectStore("keys").get("aes");
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
      if (existing) return existing;
      const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      await new Promise((resolve, reject) => {
        const tx = db.transaction("keys", "readwrite");
        tx.objectStore("keys").put(key, "aes");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return key;
    } finally { db.close(); }
  }

  async function encryptText(text) {
    const key = await sealingKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text)));
    return { iv: bytesToB64(iv), data: bytesToB64(cipher) };
  }

  async function decryptText(box) {
    if (!box || !box.data) return "";
    const key = await sealingKey();
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(box.iv) }, key, b64ToBytes(box.data));
    return new TextDecoder().decode(plain);
  }

  function profileName(baseUrl) {
    try { return new URL(baseUrl).host; } catch (_) { return "已配置接口"; }
  }

  // Keep the list safe for rendering. Decrypt only the selected or explicitly tested key.
  function apiProfiles() {
    return profiles.map(({ id, name, baseUrl, modelOverride, protocol, discoveredModels }) =>
      ({ id, name, baseUrl, modelOverride, protocol: protocol || "auto",
        discoveredModels: Array.isArray(discoveredModels) ? discoveredModels : [], active: id === activeId }));
  }

  async function readEndpoint(profile) {
    if (!profile) return emptyEndpoint;
    const { baseUrl, modelOverride, protocol, discoveredModels } = profile;
    try {
      const apiKey = await decryptText(profile.apiKey);
      if (apiKey) return { baseUrl, apiKey, modelOverride, protocol: protocol || "auto",
        discoveredModels: Array.isArray(discoveredModels) ? discoveredModels : [] };
    } catch (_) { /* An unavailable browser key must not overwrite other profiles. */ }
    throw new Error("无法读取这套接口的密钥，请在接口设置中重新填写密钥。");
  }

  function storedApi() {
    // An older page rewrites any unknown format in its single-endpoint slot.
    return localStorage.getItem(APIKEY) ?? localStorage.getItem(LEGACY_APIKEY);
  }

  function apiCurrent() {
    try { return storedApi() === storedEndpoints; }
    catch (_) {
      // A browser that blocks storage must not be mistaken for a user changing profiles.
      return storedEndpoints === null;
    }
  }

  function commitProfiles(next, id, cfg) {
    // A stale tab must not silently overwrite edits or restore deleted credentials.
    if (!apiCurrent()) {
      throw new Error("其他页面已更改接口设置，请刷新后重试。");
    }
    const raw = JSON.stringify({ v: 3, activeId: id, profiles: next });
    localStorage.setItem(APIKEY, raw);
    storedEndpoints = raw;
    profiles = next;
    activeId = id;
    endpoint = cfg;
  }

  function normalizeModels(models) {
    if (!Array.isArray(models)) return [];
    return [...new Set(models.filter(id => typeof id === "string").map(id => id.trim())
      .filter(id => id && id.length <= 150 && !/[\x00-\x1f]/.test(id)))].slice(0, 5000);
  }

  async function resolveApi(cfg) {
    const baseUrl = String(cfg.baseUrl || "").trim();
    const modelOverride = String(cfg.modelOverride || "").trim();
    const protocol = ["auto", "openai", "anthropic"].includes(cfg.protocol) ? cfg.protocol : "auto";
    const discoveredModels = normalizeModels(cfg.discoveredModels);
    let apiKey = String(cfg.apiKey || "").trim();
    let url;
    try { url = new URL(baseUrl); } catch (_) { /* checked below */ }
    if (!url || !/^https?:\/\//i.test(baseUrl) || url.username || url.password) {
      throw new Error("请填写以 http:// 或 https:// 开头的有效接口地址，账号和密钥请勿放入地址中。");
    }
    if (url.search || url.hash) throw new Error("接口地址不能带查询参数或锚点");
    if (!apiKey && cfg.id) {
      const previous = profiles.find(item => item.id === cfg.id);
      if (!previous || new URL(previous.baseUrl).origin !== url.origin) {
        throw new Error("接口地址已更换，请填写新接口的密钥。");
      }
      apiKey = (await readEndpoint(previous)).apiKey;
    }
    if (!apiKey) throw new Error("请填写密钥");
    return api({ baseUrl, apiKey, modelOverride, protocol, discoveredModels });
  }

  async function saveApi(cfg) {
    const id = cfg.id ?? activeId;
    const previous = profiles.find(item => item.id === id);
    if (id && !previous) throw new Error("这套接口已不存在，请刷新后重试。");
    const next = await resolveApi({ ...cfg, id });
    let name = String(cfg.name ?? previous?.name ?? "").trim();
    if (previous && name === profileName(previous.baseUrl) && previous.baseUrl !== next.baseUrl) name = "";
    const taken = label => profiles.some(item => item.id !== id && item.name === label);
    if (!name) {
      const host = profileName(next.baseUrl);
      name = host;
      for (let n = 2; taken(name); n++) name = host + " (" + n + ")";
    } else if (taken(name)) {
      throw new Error("这个接口名称已使用，请换一个名称。");
    }
    const record = {
      id: id || crypto.randomUUID(), name, baseUrl: next.baseUrl, modelOverride: next.modelOverride,
      protocol: next.protocol || "auto", discoveredModels: next.discoveredModels || [],
      apiKey: previous && !cfg.apiKey?.trim() ? previous.apiKey : await encryptText(next.apiKey)
    };
    const list = previous ? profiles.map(item => item.id === id ? record : item) : [...profiles, record];
    commitProfiles(list, record.id, next);
  }

  async function refreshModels(load) {
    const current = endpoint;
    const id = activeId;
    if (!id || !current.apiKey) throw new Error("请先保存接口，再获取模型列表");
    const result = await load(api());
    if (activeId !== id || endpoint !== current) return null;
    const discoveredModels = normalizeModels(result.models);
    if (!discoveredModels.length) throw new Error("没有读取到可用模型");
    const protocol = result.protocol || current.protocol || "auto";
    const next = profiles.map(item => item.id === id ? { ...item, discoveredModels, protocol } : item);
    commitProfiles(next, id, { ...endpoint, discoveredModels, protocol });
    return result;
  }

  async function selectApi(id) {
    const selected = profiles.find(item => item.id === id);
    if (!selected) throw new Error("找不到这套接口，请刷新后重试。");
    const cfg = await readEndpoint(selected);
    commitProfiles(profiles, id, cfg);
  }

  async function removeApi(id) {
    const list = profiles.filter(item => item.id !== id);
    if (!id || list.length === profiles.length) throw new Error("找不到这套接口，请刷新后重试。");
    if (id !== activeId) return commitProfiles(list, activeId, endpoint);
    const cfg = await readEndpoint(list[0]);
    commitProfiles(list, list[0]?.id || "", cfg);
  }

  async function loadEndpoint() {
    try {
      storedEndpoints = storedApi();
      if (!storedEndpoints) return;
      const saved = JSON.parse(storedEndpoints);
      if (saved.v === 3) {
        if (!Array.isArray(saved.profiles) || saved.profiles.some(item => !item?.id || !item.name)) return;
        profiles = saved.profiles.map(item => ({ ...item, protocol: item.protocol || "auto",
          discoveredModels: normalizeModels(item.discoveredModels) }));
        activeId = saved.activeId;
      } else if (saved.v === 2) {
        // Reuse the original encrypted record. Upgrade on the first explicit change.
        const baseUrl = String(saved.baseUrl || "").trim();
        activeId = "original";
        profiles = [{ id: activeId, name: profileName(baseUrl), baseUrl,
          modelOverride: String(saved.modelOverride || "").trim(), protocol: "auto", discoveredModels: [], apiKey: saved.apiKey }];
      } else {
        await saveApi({ baseUrl: saved.baseUrl, apiKey: saved.apiKey, modelOverride: saved.modelOverride, protocol: "auto" });
        // Also upgrade the original plaintext slot to the format an old page understands.
        const { baseUrl, apiKey, modelOverride } = profiles[0];
        localStorage.setItem(LEGACY_APIKEY, JSON.stringify({ v: 2, baseUrl, apiKey, modelOverride }));
        return;
      }
      endpoint = await readEndpoint(profiles.find(item => item.id === activeId));
    } catch (_) {
      endpoint = emptyEndpoint;
    }
  }

  function tasks() { return state.tasks; }
  function task(id) { return state.tasks.find((item) => item.id === id) || null; }

  function recentHref(item) {
    if (item.status === "running") return "run.html?id=" + encodeURIComponent(item.id);
    if (item.status === "done") return "result.html?id=" + encodeURIComponent(item.id);
    if (item.status === "pending") return "setup.html?type=" + encodeURIComponent(item.kind) + "&task=" + encodeURIComponent(item.id);
    if (item.kind === "candy") return "candy.html";
    if (item.kind === "pelican") return "pelican.html";
    return "basic.html";
  }

  function syncRecent() {
    const rows = state.tasks.filter((item) => item.source !== "demo" && !(item.suiteId && item.status === "pending")).map((item) => {
      const meta = typeof DATA !== "undefined" && DATA.kinds ? DATA.kinds[item.kind] : null;
      const status = item.status === "running" || item.status === "pending" || item.status === "stopped" ? item.status : "done";
      return {
        kind: Engine.moduleOf(item.kind),
        name: item.modelName ? (item.name || (meta && meta.label) || "测试") + " · " + item.modelName : (item.name || (meta && meta.label) || "测试"),
        href: recentHref(item),
        status,
        time: item.finishedAt || item.createdAt || ""
      };
    });
    const report = state.basicReport;
    if (report && report.time) {
      const running = report.items && Object.keys(report.items).some((key) => report.items[key] && report.items[key].status === "run");
      rows.push({
        kind: "relay",
        name: report.modelName ? "中转站测试 · " + report.modelName : "中转站测试",
        href: "relay.html",
        status: running ? "running" : "done",
        time: report.time
      });
    }
    const snap = state.snapshot;
    if (snap && snap.score != null) {
      rows.push({
        kind: "detect",
        name: snap.modelName ? "模型检测 · " + snap.modelName : "模型检测",
        href: "detect.html",
        status: "done",
        time: snap.time || ""
      });
    }
    rows.sort((a, b) => Engine.parseTime(b.time) - Engine.parseTime(a.time));
    state.recent = rows.slice(0, 8);
  }

  function touchRecent() {
    syncRecent();
  }

  function addTask(partial) {
    const id = "t" + crypto.randomUUID().replaceAll("-", "");
    const task = Object.assign({
      id,
      items: [],
      cursor: 0,
      status: "running",
      score: null,
      stability: null,
      stabilityLocked: false,
      createdAt: Engine.now(),
      createdMs: Date.now()
    }, partial);
    task.source = task.source || "live";
    if (task.pelicanMode) {
      task.items = [];
      task.count = 1;
    } else if (!task.items.length) {
      task.items = Engine.makeItems({
        kind: task.kind,
        difficulty: task.difficulty,
        count: task.count,
        modelId: task.requestedModel || task.modelId,
        seed: id,
        live: task.source === "live"
      });
    }
    if (task.kind === "pelican") task.stability = Engine.roundStability(task.items);
    state.tasks.unshift(task);
    touchRecent(task.kind);
    save(task.id);
    return task;
  }

  function startPending(id) {
    const item = task(id);
    if (!item) return null;
    if (!item.items.length && !item.pelicanMode) {
      item.source = "live";
      item.items = Engine.makeItems({
        kind: item.kind,
        difficulty: item.difficulty,
        count: item.count,
        modelId: item.requestedModel || item.modelId,
        seed: item.seed || id,
        live: true
      });
    }
    if (item.status === "pending" && !item.usageRun && typeof TestUsage !== "undefined") item.usageRun = crypto.randomUUID();
    item.status = "running";
    item.cursor = item.cursor || 0;
    if (item.kind === "pelican" && item.stability == null) item.stability = Engine.roundStability(item.items);
    touchRecent(item.kind);
    save(id);
    return item;
  }

  function finish(id) {
    const item = task(id);
    if (!item) return null;
    item.cursor = item.items.length;
    item.status = "done";
    if (item.usageRun && typeof TestUsage !== "undefined")
      TestUsage.finish(item.usageRun, item.pelicanMode && !item.html ? "failed" : "success");
    item.finishedAt = Engine.now();
    if(item.source==="live"&&typeof MemberRewards!=="undefined")MemberRewards.finish(id);
    if (item.pelicanMode) {
      item.score = item.html ? Api.scoreArtwork(item.html) : 0;
    } else {
      if (item.kind === "pelican" && !item.stabilityLocked) item.stability = Engine.roundStability(item.items);
      item.score = Engine.scoreOf(item);
    }
    touchRecent(item.kind);
    save(id);
    recalc();
    return item;
  }

  function stop(id) {
    const item = task(id);
    if (!item || item.status !== "running") return;
    item.status = "stopped";
    if (item.usageRun && typeof TestUsage !== "undefined") TestUsage.finish(item.usageRun, "cancelled");
    touchRecent(item.kind);
    save(id);
  }

  function removeLegacy(id) {
    if (legacyIds.has(id)) {
      try {
        const original = JSON.parse(localStorage.getItem(KEY));
        if (original) {
          original.tasks = original.tasks.filter(row => row?.id !== id);
          original.recent = [];
          localStorage.setItem(KEY, JSON.stringify(original));
        }
        legacyIds.delete(id);
      } catch (_) { warn("无法删除旧记录，请检查浏览器存储权限。"); return false; }
    }
    return true;
  }

  function remove(id) {
    const item = task(id);
    if (!removeLegacy(id)) return;
    removeRecord(TASK + id);
    state.tasks = state.tasks.filter((row) => row.id !== id);
    if (item) touchRecent(item.kind);
    recalc();
  }

  function isScored(item) {
    return !!item && item.status === "done" && item.source !== "demo" && Number.isFinite(Number(item.score));
  }

  function saveCursor(id, cursor) {
    const item = task(id);
    if (!item) return;
    item.cursor = cursor;
    save(id);
  }

  function latestDone(pred) {
    return state.tasks
      .filter((item) => item.status === "done" && pred(item))
      .sort((a, b) => Engine.parseTime(b.finishedAt || b.createdAt) - Engine.parseTime(a.finishedAt || a.createdAt))[0] || null;
  }

  function modelKey(task) {
    return String((task && (task.requestedModel || task.modelId)) || "").trim();
  }

  function newest(list) {
    return list.filter(Boolean).sort((a, b) => Engine.parseTime(b.finishedAt || b.createdAt) - Engine.parseTime(a.finishedAt || a.createdAt))[0] || null;
  }

  function recalc() {
    const subtypes = ["ability", "logic", "code", "qa"];
    const basicTasks = subtypes.map((kind) => latestDone((item) => item.kind === kind && isScored(item)));
    const candyTask = latestDone((item) => item.kind === "candy" && !item.candySubject && isScored(item));
    const pelicanTask = latestDone((item) => item.kind === "pelican" && !item.artSubject && isScored(item));
    const basicKeys = basicTasks.map(modelKey);
    const basicSame = basicTasks.every(Boolean) && basicKeys.every((key) => key && key === basicKeys[0]);
    const basic = basicSame ? Math.round(basicTasks.reduce((sum, item) => sum + Number(item.score), 0) / basicTasks.length) : null;
    const basicTask = basicSame ? newest(basicTasks) : null;
    const candy = candyTask ? Number(candyTask.score) : null;
    const pelican = pelicanTask ? Number(pelicanTask.score) : null;
    const keys = basicSame ? [basicKeys[0], modelKey(candyTask), modelKey(pelicanTask)] : [];
    const sameModel = basicSame && candyTask && pelicanTask && keys.every((key) => key && key === keys[0]);
    const overall = sameModel ? Math.round(basic * 0.4 + candy * 0.35 + pelican * 0.25) : null;
    const latest = newest([basicTask, candyTask, pelicanTask]);
    const when = overall == null || !latest ? "" : (latest.finishedAt || latest.createdAt || "");
    const haveAll = basicTasks.every(Boolean) && candyTask && pelicanTask;
    state.snapshot = {
      frozen: false,
      score: overall,
      hold: overall != null ? "" : (haveAll ? "mixed" : "incomplete"),
      time: when,
      modelName: overall == null ? "" : (latest.modelName || ""),
      parts: {
        meta: { score: overall, time: when },
        basic: { score: basic, time: basicTask ? (basicTask.finishedAt || "") : "" },
        candy: { score: candy, time: candyTask ? (candyTask.finishedAt || "") : "" },
        pelican: { score: pelican, time: pelicanTask ? (pelicanTask.finishedAt || "") : "" }
      }
    };
    syncRecent();
    return state.snapshot;
  }

  function reset() {
    for (const name of ["localStorage", "sessionStorage"]) {
      try {
        const storage = globalThis[name];
        for (let i = storage.length - 1; i >= 0; i--) {
          const key = storage.key(i);
          if (key === KEY || key === BASIC || key?.startsWith(TASK)) storage.removeItem(key);
        }
      } catch (_) { warn("部分记录未能清除，请检查浏览器存储权限。"); }
    }
    memoryOnly.clear();
    legacyIds.clear();
    state = blank();
  }

  function basicReport() {
    return state.basicReport || null;
  }

  function saveBasicReport(report) {
    state.basicReport = report;
    syncRecent();
    writeRecord(BASIC, report);
  }

  function volatileTasks() { return [...memoryOnly].some(key => key.startsWith(TASK)); }

  function candyStats() {
    const list = state.tasks.filter((item) => item.kind === "candy");
    return {
      total: list.length,
      done: list.filter((item) => item.status === "done").length,
      running: list.filter((item) => item.status === "running").length
    };
  }

  return { init, save, volatileTasks, user, setUser, logout, api, apiCurrent, apiProfiles, resolveApi, saveApi, refreshModels, selectApi, removeApi, tasks, task, addTask, startPending, finish, stop, remove, saveCursor, recalc, reset, candyStats, basicReport, saveBasicReport, latestDone, get: () => state };
})();
