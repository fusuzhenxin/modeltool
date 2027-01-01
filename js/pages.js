const Actions = {};
const TRACE_DEFAULT_MODEL_ID = "gpt-6.3-astra";

const App = {
  page: "home",
  timer: null,
  paused: false,
  phase: "think",
  show: "all",
  loadPageReports(page) {
    // Only pages that render public reports opt in. Detection tools use their own data.
    if (typeof PublicData === "undefined") return null;
    if (page === "home") return PublicData.load(true, false, true, "home");
    if (page === "stations") return PublicData.load(true, false, true, "stations");
    if (page !== "relays" && page !== "examples") return null;

    const query = new URLSearchParams(typeof location === "undefined" ? "" : location.search);
    if (page === "examples") return query.get("id") ? null : PublicData.load(true, false, true, "examples");
    if (query.get("view") === "stability") return null; // RelayStability fetches its own statistics.
    if (query.get("id")) return PublicData.load(false, false, true);
    if (query.get("view") === "artworks") return PublicData.load(true, false, true, "artworks");
    return PublicData.load(true, false, true, "daily");
  },
  async start(page) {
    if (page === "result" && new URLSearchParams(location.search).get("view") === "artwork") {
      await showStandaloneArtwork();
      return;
    }
    const startToken = {};
    App.startToken = startToken;
    const contentReady = typeof PublicData !== "undefined" ? PublicData.loadContent() : null;
    const publicReady = App.loadPageReports(page);
    if (typeof Api !== "undefined") Api.outputTokenLimit = 0;
    if (page === "trace") {
      await Promise.all([Store.init(), Trace.loadBank()]);
    } else await Store.init();
    if (App.startToken !== startToken) return;
    UI.bind();
    App.page = page;
    if (App.timer) clearInterval(App.timer);
    App.timer = null;
    App.paused = false;
    App.phase = "think";
    App.busy = false;
    App.generationAbort?.abort();
    App.rush = false;
    App.runError = "";
    App.runToken = {};
    const waitForPublic = publicReady && page !== "home" && PublicData.loading;
    if (waitForPublic) {
      document.getElementById("app").innerHTML = UI.shell(page,
        '<section class="panel"><div class="panel-bd" role="status" aria-live="polite"><h1>正在加载页面数据</h1><p>导航已可使用，公开数据正在读取中…</p></div></section>');
    } else App.paint(page);
    const contentPaint = Promise.resolve(contentReady).then(() => {
      if (App.startToken !== startToken) return;
      const notices = document.getElementById("public-notices");
      if (notices && typeof PublicData !== "undefined") notices.innerHTML = PublicData.notices(page === "home");
      if (typeof SiteAnnouncements !== "undefined" && typeof PublicData !== "undefined") SiteAnnouncements.mount(PublicData.announcements, page === "home");
      if (typeof Ads !== "undefined") Ads.mount(page);
    });
    if (!publicReady) return contentPaint;
    await publicReady;
    if (App.startToken !== startToken) return;
    if (waitForPublic) App.paint(page);
    else {
      // Update only public content; keep forms, running tests and open dialogs intact.
      const notices = document.getElementById("public-notices");
      if (notices && typeof PublicData !== "undefined") notices.innerHTML = PublicData.notices(page === "home");
      const overview = document.getElementById("home-public-overview");
      if (page === "home" && overview) overview.innerHTML = Pages.publicOverview();
    }
    await contentPaint;
  },
  paint(page) {
    document.getElementById("app").innerHTML = Pages[page]();
    if (document.querySelector("#app h1")) {
      document.querySelectorAll(".seo-only-h1").forEach((node) => node.remove());
    }
    applyHead();
    if (Pages.mount && Pages.mount[page]) Pages.mount[page]();
    if (typeof ShareStats !== "undefined") ShareStats.opened(page);
    if (typeof Ads !== "undefined") Ads.mount(page);
    if (typeof SiteAnnouncements !== "undefined" && typeof PublicData !== "undefined") SiteAnnouncements.mount(PublicData.announcements, page === "home");
  },
  refresh() { App.start(App.page); }
};

function qs() {
  return Object.fromEntries(new URLSearchParams(location.search));
}
function setMeta(selector, attr, value) {
  document.querySelectorAll(selector).forEach((node) => node.setAttribute(attr, value));
}
function applyHead() {
  const file = location.pathname.split("/").pop() || "index.html";
  if (file === "relays.html" || file === "stations.html") {
    // Report detail pages already have a full server-rendered title. The UI h1 only names the station.
    if (file === "relays.html" && qs().id && document.querySelector('meta[name="modeltool-backend"][content="live"]')) return;
    const title = (document.querySelector("#app h1")?.textContent || "中转检测日报") + " | 大模型降智检测";
    document.title = title;
    setMeta('meta[property="og:title"]', "content", title);
    setMeta('meta[name="twitter:title"]', "content", title);
    return;
  }
  if (file === "setup.html") {
    const meta = DATA.kinds[qs().type];
    if (!meta) return;
    const title = meta.label + " - 选择模型、题量和难度 | 大模型降智检测";
    document.title = title;
    setMeta('meta[property="og:title"]', "content", title);
    setMeta('meta[name="twitter:title"]', "content", title);
    return;
  }
  if (file === "status.html") {
    const names = { openai: "OpenAI", anthropic: "Claude", gemini: "Gemini", deepseek: "DeepSeek", moonshot: "Kimi", xai: "Grok" };
    const title = (names[qs().id] || "OpenAI") + " 官方状态 | 大模型降智检测";
    document.title = title;
    setMeta('meta[property="og:title"]', "content", title);
    setMeta('meta[name="twitter:title"]', "content", title);
    return;
  }
  if (file === "work.html") {
    const item = findWork(qs().id || "");
    if (!item) return;
    const title = item.title + " - HTML作品 | 大模型降智检测";
    document.title = title;
    setMeta('meta[property="og:title"]', "content", title);
    setMeta('meta[name="twitter:title"]', "content", title);
    return;
  }
  if (file === "examples.html" && typeof Examples !== "undefined") {
    const item = Examples.items.find((row) => row.id === qs().id);
    const title = item ? item.model + " 鹈鹕作品分析 - 评分依据 | 大模型降智检测" : "检测案例 - 公开作品与评分依据 | 大模型降智检测";
    document.title = title;
    setMeta('meta[property="og:title"]', "content", title);
    setMeta('meta[name="twitter:title"]', "content", title);
    const canonical = "https://www.modeltool.cn/examples.html" + (item ? "?id=" + encodeURIComponent(item.id) : "");
    setMeta('link[rel="canonical"]', "href", canonical);
    setMeta('meta[property="og:url"]', "content", canonical);
    return;
  }
  if (file !== "run.html" && file !== "result.html") return;
  const task = Store.task(qs().id || "");
  if (!task || !task.name) return;
  const kind = file === "result.html" ? "测试报告" : "测试进行中";
  const title = task.name + " - " + kind + " | 大模型降智检测";
  document.title = title;
  setMeta('meta[property="og:title"]', "content", title);
  setMeta('meta[name="twitter:title"]', "content", title);
  if (file === "result.html" && task.score != null) {
    const desc = task.modelName + " 的" + task.name + "得分为 " + task.score + "。报告包含降智判定、逐题对错和分维度成绩。";
    setMeta('meta[name="description"]', "content", desc);
    setMeta('meta[property="og:description"]', "content", desc);
    setMeta('meta[name="twitter:description"]', "content", desc);
  }
}
function byTime(a, b) {
  return Engine.parseTime(b.createdAt) - Engine.parseTime(a.createdAt);
}
function defaultModelId() {
  const first = DATA.models.find((item) => /^gpt-6/i.test(item.id));
  return (first || DATA.models[0]).id;
}
function traceRecentHtml(models, bank) {
  const groups = Trace.recentGroups(models);
  if (!groups.length || !HTMLElement.prototype.showPopover) return "";
  return `<div class="trace-recent">
    <button type="button" class="btn btn-sm trace-recent-toggle" popovertarget="trace-releases" aria-controls="trace-releases" aria-expanded="false">
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M10 3Q11 12 20 13Q11 14 10 23Q9 14 0 13Q9 12 10 3M19 0Q19 5 24 5Q19 5 19 10Q19 5 14 5Q19 5 19 0"/></svg>
      最近上新<span class="trace-release-count">${groups[0].items.length} 款</span>${UI.icon("chevron")}
    </button>
    <section id="trace-releases" popover="auto" aria-label="指纹库最近上新">
      <header><strong>指纹库最近上新</strong><span>近 30 天</span></header>
      <div class="trace-release-list">${groups.map(({date, items}) => `<div class="trace-release-group">
        <time datetime="${date}">${date.slice(5).replace("-", "/")}</time>
        <div>${items.map(m => `<button type="button" data-recent-id="${UI.esc(m.id)}" title="${UI.esc(m.id)}">${UI.modelMark(m)}${Trace.modelLabel(m.name, m.id)}${UI.icon("mark")}</button>`).join("")}</div>
      </div>`).join("")}</div>
      <footer>已收录 ${bank.models.length} 个模型 · ${bank.families.length} 个家族<span>点击选用</span></footer>
    </section>
  </div>`;
}
function bindTraceRecent() {
  const panel = document.getElementById("trace-releases");
  if (!panel) return;
  const trigger = panel.previousElementSibling;
  const root = panel.parentElement;
  let pinned = false, timer;
  const open = () => panel.matches(":popover-open");
  const manual = () => !document.getElementById("trace-manual").hidden;
  function position() {
    const rect = trigger.getBoundingClientRect();
    const below = innerHeight - rect.bottom - 12;
    const above = rect.top - 76;
    const flip = below < 320 && above > below;
    panel.style.maxHeight = `${Math.max(160, flip ? above : below)}px`;
    panel.style.left = `${Math.max(12, Math.min(rect.right, innerWidth - 12) - panel.offsetWidth)}px`;
    panel.style.top = `${flip ? rect.top - panel.offsetHeight - 6 : rect.bottom + 6}px`;
  }
  function show() {
    if (App.traceBusy || open()) return;
    const selected = manual() ? Trace.baselineId(Trace.manual().claimed) : Form.get("trace-model");
    panel.querySelectorAll("[data-recent-id]").forEach(btn => btn.setAttribute("aria-pressed", String(btn.dataset.recentId === selected)));
    panel.showPopover();
    position();
  }
  panel.addEventListener("beforetoggle", event => {
    const visible = event.newState === "open";
    trigger.setAttribute("aria-expanded", String(visible));
    if (!visible) pinned = false;
    for (const type of ["resize", "scroll"]) {
      if (visible) window.addEventListener(type, position);
      else window.removeEventListener(type, position);
    }
  });
  root.addEventListener("pointerenter", event => {
    clearTimeout(timer);
    if (event.pointerType === "mouse") show();
  });
  root.addEventListener("pointerleave", () => {
    timer = setTimeout(() => { if (!pinned && open() && !panel.matches(":focus-within")) panel.hidePopover(); }, 180);
  });
  trigger.addEventListener("click", event => {
    event.preventDefault();
    if (pinned && open()) return panel.hidePopover();
    show();
    pinned = true;
  });
  root.addEventListener("focusout", event => {
    if (!root.contains(event.relatedTarget) && open()) panel.hidePopover();
  });
  panel.addEventListener("click", event => {
    const id = event.target.closest("[data-recent-id]")?.dataset.recentId;
    if (!id || App.traceBusy) return;
    panel.hidePopover();
    if (manual()) {
      const field = document.getElementById("manual-claimed");
      field.value = id;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      document.querySelector(`[data-select="trace-model"][data-value="${CSS.escape(id)}"]`)?.click();
    }
    trigger.focus({ preventScroll: true });
  });
}

function selectedModelData(id) {
  const model = DATA.model(id);
  // A relay ID may also be a legacy alias in the built-in catalog.
  return model.id !== id && Store.api().discoveredModels?.includes(id)
    ? { id, name: id, short: id[0].toUpperCase(), color: "#64748b" } : model;
}
function modelOptions(models = DATA.models, compact = false) {
  return models.map((model) => ({
    value: model.id,
    label: compact && model.name === model.id ? model.id : model.name + " · " + model.id,
    icon: UI.modelMark(model)
  }));
}
function testModelField(id, fetchedFirst = false) {
  const catalog = new Map(DATA.models.map(m => [m.id, m]));
  const ids = sortedRelayModels(Store.api().discoveredModels || []);
  const ordered = new Set(fetchedFirst ? [...ids, ...catalog.keys()] : [...catalog.keys(), ...ids]);
  if (!ordered.has(Form.get(id))) Form.set(id, defaultModelId());
  const models = Array.from(ordered, value => catalog.get(value) ||
    { id: value, name: value, short: value[0].toUpperCase(), color: "#64748b" });
  const control = `<div class="model-field-control">${UI.select(id, Form.get(id), modelOptions(models, true))}<button type="button" class="btn btn-ghost btn-sm fetch-models" data-action="fetch-models" data-field="${id}">${UI.icon("refresh")}<span>获取模型</span></button></div>`;
  return UI.field("选择模型", control);
}
function kindIcon(kind) {
  return { ability: "doc", logic: "chat", code: "code", qa: "doc", candy: "candy", pelican: "car", detect: "shield" }[kind] || "doc";
}
function apiHint() {
  const cfg = Store.api();
  if (cfg.baseUrl && cfg.apiKey) {
    let host = cfg.baseUrl;
    try { host = new URL(cfg.baseUrl).host; } catch (err) { host = cfg.baseUrl; }
    const extra = cfg.modelOverride ? "，模型 ID 覆盖为 " + UI.esc(cfg.modelOverride) : "";
    return `<p class="note mt16" data-api-hint>将请求 ${UI.esc(host)}${extra}。密钥只保存在这台浏览器。<button type="button" class="linkish" data-action="open-api">修改接口</button></p>`;
  }
  const where = UI.siteIsLocal()
    ? "并用 start.bat 打开本站。浏览器会把请求交给本机转发，再由本机去调接口。"
    : "请求由当前网站转发到你填写的接口。";
  return `<p class="note mt16" data-api-hint>开始前要填写接口地址和密钥，${where}<button type="button" class="linkish" data-action="open-api">去填写</button></p>`;
}
function ensureApi() {
  if (App.changingApi) { UI.toast("正在切换接口，请稍候"); return false; }
  if (!Store.apiCurrent()) { UI.toast("其他页面已更改接口设置，请刷新后再开始检测。"); return false; }
  const cfg = Store.api();
  if (cfg.baseUrl && cfg.apiKey) return true;
  Actions["open-api"]();
  UI.toast("请先填写接口地址和密钥");
  return false;
}
function activeSuiteTask() {
  const list = Store.tasks().filter((item) => item.suiteId && (item.status === "running" || item.status === "pending"));
  if (!list.length) return null;
  const running = list.find((item) => item.status === "running");
  if (running) return running;
  return list.slice().sort((a, b) => (b.suiteAt || 0) - (a.suiteAt || 0) || a.suiteStep - b.suiteStep)[0];
}
function suiteCount(id) {
  const n = Number(Form.get(id, "3"));
  return [3, 5, 10, 20, 30].includes(n) ? n : 3;
}
function suiteNote() {
  const active = activeSuiteTask();
  if (active) return "还有一套没测完（" + active.modelName + "）。点按钮会从第 " + active.suiteStep + " 项接着测，不会另开一套。";
  const basic = suiteCount("detect-count");
  const candy = suiteCount("detect-candy-count");
  return "一次测完按顺序跑能力、逻辑、代码、问答（各 " + basic + " 题）、糖果（" + candy + " 题），最后生成一幅 2D 鹈鹕骑车。只出中等题。这一档不够时做到用完为止。测完回到这一页汇总。";
}
function cyclingTest(modeId, subjectId) {
  const mode = DATA.pelicanModes.find((item) => item.id === modeId) || DATA.pelicanModes[1];
  const subject = DATA.cyclingSubjects?.find((item) => item.id === subjectId);
  if (!subject) return { ...mode, title: "鹈鹕骑车" };
  const format = {
    svg: "在 HTML 中只用内联 SVG 绘制和播放动画。",
    html2d: "用内联 SVG 或 Canvas 绘制 2D 动画，页面可离线打开。",
    three: "用 Three.js 绘制 3D 动画。"
  };
  return { ...mode, subject, title: subject.title, prompt: subject.task + "\n" + format[mode.id] + "提供暂停与继续按钮。" };
}
function cyclingRecordType(task) {
  if (!task.pelicanMode) return "—";
  const test = cyclingTest(task.pelicanMode, task.artSubject);
  return test.subject ? test.title + " · " + test.name : test.name;
}
function createLiveTask(kind, opts) {
  if (!ensureApi()) return null;
  const cfg = Store.api();
  const model = selectedModelData(opts.modelId);
  const requested = Api.requestModel(cfg, model.id);
  const pelican = kind === "pelican";
  const mode = pelican ? cyclingTest(opts.variant, opts.artSubject) : null;
  let name = DATA.kinds[kind].label + "-" + UI.diffLabel(opts.difficulty || "medium");
  if (kind === "candy" && opts.candySubject) {
    const n = Store.tasks().filter(t => t.candySubject === opts.candySubject).length + 1;
    name = opts.candySubject + (opts.original ? "·原题" : "") + "-第" + n + "次";
  } else if (kind === "candy") {
    const n = Store.tasks().filter((item) => /^糖果测试-第\d+次$/.test(item.name)).length + 1;
    name = "糖果测试-第" + n + "次";
  }
  if (pelican) {
    const n = Store.tasks().filter((item) => item.kind === "pelican" && item.pelicanMode).length + 1;
    name = mode.title + "-" + mode.short + "-第" + n + "次";
  }
  return Store.addTask({
    kind,
    name,
    modelId: model.id,
    modelName: cfg.modelOverride ? model.name + "（" + requested + "）" : model.name,
    requestedModel: requested,
    source: "live",
    usageRun: typeof TestUsage !== "undefined" ? crypto.randomUUID() : null,
    pelicanMode: mode ? mode.id : "",
    ...(mode?.subject ? { artSubject: mode.subject.id } : {}),
    ...(opts.candySubject ? { candySubject: opts.candySubject, original: opts.original, items: opts.items } : {}),
    difficulty: opts.difficulty || "medium",
    count: pelican ? 1 : opts.count,
    rounds: pelican ? 1 : null,
    status: opts.status || "running",
    suiteId: opts.suiteId || "",
    suiteAt: opts.suiteAt || 0,
    suiteStep: opts.suiteStep || 0,
    suiteTotal: opts.suiteTotal || 0
  });
}
// With both browser stores unavailable, keep the running test and its result in memory.
function openTaskPage(page, id) {
  const url = page + ".html?" + (page === "detect" ? "suite=done" : "id=" + encodeURIComponent(id));
  if (!Store.volatileTasks()) {
    location.href = url;
    return;
  }
  history.replaceState(null, "", url);
  App.start(page);
}
function launchTask(kind, opts) {
  const task = createLiveTask(kind, opts);
  if (!task) return;
  openTaskPage("run", task.id);
}
function discardPendingSuite(suiteId, keepId) {
  const ids = Store.tasks()
    .filter((item) => item.suiteId === suiteId && item.id !== keepId && item.status === "pending")
    .map((item) => item.id);
  ids.forEach((id) => Store.remove(id));
}
function suiteFollow(task) {
  if (!task || !task.suiteId) return false;
  const next = Store.tasks()
    .filter((item) => item.suiteId === task.suiteId && item.status === "pending")
    .sort((a, b) => a.suiteStep - b.suiteStep)[0];
  if (next) {
    openTaskPage("run", next.id);
    return true;
  }
  const open = Store.tasks().some((item) => item.suiteId === task.suiteId && (item.status === "running" || item.status === "pending"));
  if (!open) {
    openTaskPage("detect");
    return true;
  }
  return false;
}
function taskLink(task) {
  if (task.status === "running") return `run.html?id=${encodeURIComponent(task.id)}`;
  if (task.status === "pending") return `setup.html?type=${task.kind}&task=${encodeURIComponent(task.id)}`;
  return `result.html?id=${encodeURIComponent(task.id)}`;
}
function opLabel(task) {
  if (task.suiteId && task.status === "pending") return "排队中";
  if (task.status === "running") return "查看进度";
  if (task.status === "pending") return "开始测试";
  if (task.status === "stopped") return "查看记录";
  return task.kind === "pelican" ? "查看详情" : "查看结果";
}
function ensureSelect(id, value) {
  if (Form.get(id, null) == null) Form.set(id, value);
  return Form.get(id, value);
}
function checks(lines) {
  return `<ul class="checks">${lines.map((line) => `<li><span class="tick">${UI.icon("check")}</span><span>${line}</span></li>`).join("")}</ul>`;
}
function hero(opts) {
  const art = UI.sponsorCard();
  const icon = opts.icon ? `<span class="ico-box">${UI.icon(opts.icon)}</span>` : "";
  const head = (opts.icon || opts.back)
    ? `<div class="hero-title">${opts.back || ""}${icon}<h1>${opts.title}</h1></div>`
    : `<h1>${opts.title}</h1>`;
  return `<section class="hero"><div class="hero-copy">${head}<p class="sub">${opts.sub}</p>${opts.bar ? '<div class="accent"></div>' : ""}</div>${art}</section>`;
}
function entryInvite() {
  return typeof Examples === "undefined" ? "" : Examples.teaser();
}
const QUESTION_COUNTS = [3, 5, 10, 20, 30].map((n) => ({ value: String(n), label: n + " 题" }));
function featureMark(name) {
  const pen = "fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\"";
  const marks = {
    detect: `<path ${pen} d="M12 3.2 18.6 5.8v5.2c0 3.8-2.6 6.4-6.6 8-4-1.6-6.6-4.2-6.6-8V5.8L12 3.2z"/><path ${pen} d="m8.7 11.7 2.2 2.2 4.3-4.5"/>`,
    basic: `<path ${pen} d="M7.2 4.2h6.2L17.8 8.6V19.6a1.2 1.2 0 0 1-1.2 1.2H7.2A1.2 1.2 0 0 1 6 19.6V5.4a1.2 1.2 0 0 1 1.2-1.2z"/><path ${pen} d="M13.2 4.4V8.6h4.4M8.6 12.4h5.6M8.6 15.4h5.6M8.6 18.2h3"/>`,
    candy: `<path ${pen} d="M8.1 12 4.2 9.5v5L8.1 12z"/><rect x="7.8" y="8.6" width="8.4" height="6.8" rx="3.4" ${pen}/><path ${pen} d="M15.9 12 19.8 9.5v5L15.9 12z"/>`,
    pelican: `<circle cx="7.2" cy="17.2" r="2.25" ${pen}/><circle cx="16.8" cy="17.2" r="2.25" ${pen}/><path ${pen} d="M7.2 17.2 11 11.4h3.4L16.8 17.2M11 11.4 12.8 17.2"/><circle cx="14.8" cy="9.4" r="1.35" ${pen}/><path ${pen} d="M16.1 9.4h2.2"/>`,
    prompts: `<rect x="4.4" y="7" width="9.6" height="11.6" rx="1.6" ${pen}/><rect x="8.4" y="3.6" width="11" height="12.6" rx="1.7" ${pen}/><path ${pen} d="M11.2 8h5.2M11.2 10.8h5.2M11.2 13.6h3"/>`,
    works: `<path ${pen} d="M6.6 3.6h6.4l4.6 4.6v11.2a1.2 1.2 0 0 1-1.2 1.2H6.6a1.2 1.2 0 0 1-1.2-1.2V4.8a1.2 1.2 0 0 1 1.2-1.2z"/><path ${pen} d="M12.8 3.8V8.2h4.6M9.2 13.4 7.1 15.5l2.1 2.1M14.6 13.4l2.1 2.1-2.1 2.1"/>`,
    relay: `<circle cx="12" cy="12" r="7.2" ${pen}/><path ${pen} d="m12 5.6 1.8 5.2L12 9.6 10.2 10.8Z"/><path ${pen} d="m12 18.4-1.8-5.2L12 14.4l1.8-1.2Z"/>`,
    target: `<g ${pen}><path d="M12 16.4c.1-1.8-.2-3-.2-4.2"/><path d="M9.7 15.6c-.3-1.8.4-3.4 1.5-4.4"/><path d="M14.3 15.6c.3-1.8-.4-3.4-1.5-4.4"/><path d="M8.2 13.8c-.4-2 .5-3.8 2-5"/><path d="M15.8 13.8c.4-2-.5-3.8-2-5"/><path d="M10.6 7.8c.4-.3.9-.5 1.4-.5s1 .2 1.4.5"/></g>`
  };
  const body = marks[name] || marks.detect;
  return `<svg class="mark" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
}
function featureGrid(cards) {
  return `<section class="grid-4">${cards.map((card) => {
    const external = /^https?:\/\//i.test(card.href);
    const extra = external ? ' target="_blank" rel="noopener noreferrer"' : "";
    return `<article class="card feature">
    <span class="ico-box tone-${card.mark}">${featureMark(card.mark)}</span>
    <h3>${card.title}${card.mark === "candy" ? ' <small class="candy-new">NEW</small>' : ""}</h3>
    <p>${card.desc}</p>
    <a class="btn btn-block ${card.primary ? "btn-primary" : "btn-ghost"}" href="${card.href}"${extra}>${card.cta}</a>
  </article>`;
  }).join("")}</section>`;
}
function pager(page, pages, hrefFor) {
  if (pages <= 1) return "";
  const buttons = [];
  for (let i = 1; i <= pages; i++) {
    buttons.push(`<button type="button" class="${i === page ? "active" : ""}" data-action="go" data-href="${hrefFor(i)}">${i}</button>`);
  }
  return `<div class="pager">${buttons.join("")}</div>`;
}
function specTable() {
  return `<table class="spec">${DATA.spec.map((row) => `<tr><th>${UI.esc(row[0])}</th><td>${UI.esc(row[1])}</td></tr>`).join("")}</table>`;
}
function diffStock(kind) {
  const all = DATA.bank.filter((item) => item.kind === kind);
  const n = (level) => all.filter((item) => item.difficulty === level).length;
  return `简单 ${n("easy")} 题，中等 ${n("medium")} 题，困难 ${n("hard")} 题。只出选中的那一档。这一档不够时，做到用完为止，不会拿其他难度来凑，也不会重复出题。`;
}
function wrongSummary(items) {
  const list = items || [];
  const wrong = list.filter((item) => item.correct === false);
  const unread = list.filter((item) => item.choice == null && item.correct !== true);
  if (!list.length) return "";
  if (!wrong.length && !unread.length) return `<p class="note">这 ${list.length} 题都答对了。</p>`;
  const lines = wrong.map((item) => {
    const stem = item.stem.length > 46 ? item.stem.slice(0, 46) + "…" : item.stem;
    return `<li>第 ${list.indexOf(item) + 1} 题 ${UI.esc(stem)}</li>`;
  }).join("");
  const extra = unread.length ? `<p class="note">其中 ${unread.length} 题未能识别答案格式。</p>` : "";
  return `<div class="wrong-note"><p>答错 ${wrong.length} 题，答对 ${list.filter((item) => item.correct).length} 题。</p>${lines ? `<ul>${lines}</ul>` : ""}${extra}</div>`;
}
function compareMark(item) {
  if (!item) return `<span class="badge idle"><i></i>没出这题</span>`;
  if (item.correct === true) return `<span class="badge ok"><i></i>答对</span>`;
  if (item.choice == null) return `<span class="badge idle"><i></i>未识别</span>`;
  return `<span class="badge bad"><i></i>答错</span>`;
}
function compareTable(tasks) {
  const map = new Map();
  tasks.forEach((task, index) => {
    (task.items || []).forEach((item) => {
      const key = item.qid || item.stem;
      if (!map.has(key)) map.set(key, { stem: item.stem || "这一题", cells: tasks.map(() => null) });
      map.get(key).cells[index] = item;
    });
  });
  const rows = Array.from(map.values());
  const splitRank = (row) => {
    const present = row.cells.filter(Boolean);
    const wrong = present.filter((item) => item.correct !== true).length;
    const right = present.filter((item) => item.correct === true).length;
    if (wrong && right) return 0;
    if (present.length > 1 && wrong === present.length) return 1;
    if (wrong) return 2;
    return 3;
  };
  rows.sort((a, b) => splitRank(a) - splitRank(b));
  let split = 0;
  let allWrong = 0;
  rows.forEach((row) => {
    const rank = splitRank(row);
    if (rank === 0) split += 1;
    if (rank === 1) allWrong += 1;
  });
  const summary = rows.length
    ? `结果不一致的有 ${split} 道，都答错的有 ${allWrong} 道。`
    : "这几条记录没有可对照的选择题。";
  const head = tasks.map((task) => `<th>${UI.esc(task.modelName)}<br>${task.score == null ? "—" : task.score}</th>`).join("");
  const body = rows.map((row) => `<tr><td>${UI.esc(row.stem)}</td>${row.cells.map((item) => `<td>${compareMark(item)}</td>`).join("")}</tr>`).join("");
  return `<p class="note">${summary}</p><div class="table-wrap"><table class="grid compare-q"><thead><tr><th>题目</th>${head}</tr></thead><tbody>${body || `<tr><td colspan="${tasks.length + 1}">没有可对照的题目</td></tr>`}</tbody></table></div>`;
}
function questionBlock(item, index, opened) {
  const letters = "ABCD";
  const options = item.format ? `<div class="opt right"><span class="tag">标准答案</span>${UI.esc(item.answer)}</div>` : item.options.map((opt, i) => {
    let cls = "";
    let tag = letters[i];
    if (i === item.answer && i === item.choice) { cls = "right"; tag = "模型答对"; }
    else if (i === item.answer) { cls = "right"; tag = "标准答案"; }
    else if (i === item.choice) { cls = "wrong"; tag = "模型选择"; }
    return `<div class="opt ${cls}"><span class="tag">${tag}</span>${UI.esc(opt)}</div>`;
  }).join("");
  const code = item.code ? `<pre class="code">${UI.esc(item.code)}</pre>` : "";
  return `<div class="q-item ${opened ? "open" : ""}">
    <button type="button" class="q-toggle" data-action="toggle-q">
      <span class="q-no">${String(index + 1).padStart(2, "0")}</span>
      <span class="q-stem">${UI.esc(item.stem)}</span>
      ${item.correct ? UI.statusBadge("done").replace("已完成", "答对") : (item.choice == null ? '<span class="badge idle"><i></i>未识别</span>' : '<span class="badge bad"><i></i>答错</span>')}
    </button>
    <div class="q-detail">${code}${options}<div class="explain">${UI.esc(item.explain)}</div>${item.compatibility ? `<p class="note">${UI.esc(item.compatibility)}</p>` : ""}${item.reply ? `<div class="explain">模型原文：${UI.esc(item.reply)}</div>` : ""}</div>
  </div>`;
}
async function showStandaloneArtwork() {
  const id = qs().id;
  if (id) await Store.init();
  const artwork = id ? Store.task(id) : Poster.fromLocation();
  const main = document.createElement("main");
  document.body.replaceChildren(main);
  if (!artwork?.html) {
    main.className = "empty";
    main.textContent = "找不到这份作品，请从作品结果页重新打开。";
    return;
  }
  document.title = artwork.name || "作品预览";
  const frame = document.createElement("iframe");
  frame.className = "artwork-fullscreen";
  frame.title = document.title;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.referrerPolicy = "no-referrer";
  frame.srcdoc = artwork.html;
  main.append(frame);
}
function artworkResult(task) {
  const active = "pelican";
  const mode = cyclingTest(task.pelicanMode, task.artSubject);
  const info = Api.artworkInfo(task.score);
  const artReport = typeof Poster === "undefined" ? null : Poster.fromTask(task);
  const artShare = shareHead(artReport);
  return UI.shell(active, `
    <div class="${artShare[0]}" data-share>
      <div>
        <div class="crumb"><a href="pelican.html">鹈鹕骑车测试页</a> / 作品</div>
        <h1>${UI.esc(task.name)}</h1>
        <p>${UI.modelChip(task.modelId, task.modelName)} · ${UI.esc(mode ? mode.name : "鹈鹕骑车")} · ${task.finishedAt || task.createdAt}</p>
      </div>
      ${artShare[1]}
    </div>
    <section class="stat-row">
      <div class="stat"><div class="k">代码结构分</div>${UI.ring(task.score)}</div>
      <div class="stat"><div class="k">结构检查</div><div class="v"><span class="badge ${info.level}"><i></i>${UI.esc(info.label)}</span></div></div>
      <div class="stat"><div class="k">能否展示</div><div class="v">${task.html ? "可以" : "不能"}</div></div>
      <div class="stat"><div class="k">说明</div><div class="v" style="font-size:14px;font-weight:650">看画面，不只看分数</div></div>
    </section>
    <article class="panel mt16">
      <div class="panel-hd artwork-toolbar"><h3>${UI.icon("car")} ${UI.esc(mode.title)}</h3>
        <div class="ops">
          ${artReport ? Poster.buttons() : ""}
          ${task.html ? `<a class="btn btn-ghost btn-sm" href="result.html?id=${encodeURIComponent(task.id)}&amp;view=artwork" target="_blank" rel="noopener noreferrer">新标签页查看 ↗</a>` : ""}
          <button class="btn btn-primary btn-sm" type="button" data-action="download-html" data-id="${task.id}" ${task.html || task.reply ? "" : "disabled"}>下载 HTML</button>
          <button class="btn btn-ghost btn-sm" type="button" data-action="rerun" data-id="${task.id}">再测一次</button>
        </div>
      </div>
      <div class="panel-bd">
        ${task.html ? `<iframe id="art-frame" class="art-frame" sandbox="allow-scripts" title="${UI.esc(mode.title)}预览"></iframe>` : `<div class="empty"><h3>没有提取出可展示的页面</h3><p>${UI.esc(info.desc)}</p></div>`}
        <p class="note mt16">${UI.esc(info.desc)} ${UI.esc(mode.subject?.check || "长嘴、喉囊和是不是骑在车上，要看上面的画面。")}</p>
        ${task.compatibility ? `<p class="note">${UI.esc(task.compatibility)}</p>` : ""}
      </div>
    </article>
    <details class="panel mt16 artwork-source">
      <summary class="panel-hd"><span class="artwork-source-title">${UI.icon("code")} 模型原文</span><span class="artwork-source-toggle"><span>展开</span><span>收起</span><i aria-hidden="true"></i></span></summary>
      <div class="panel-bd"><pre class="code">${UI.esc(task.reply || task.html || "没有原文")}</pre></div>
    </details>`);
}
function stageHtml(task) {
  if (task && task.pelicanMode && task.status === "running" && !task.html) {
    const mode = cyclingTest(task.pelicanMode, task.artSubject);
    const label = App.generationQueued ? "等待骑车测试名额" : "模型正在写 HTML";
    return `<div class="note">${UI.esc(mode.name)}</div><h2 style="margin:12px 0 8px;font-size:18px">${App.generationQueued ? "正在排队" : "正在生成"}${UI.esc(mode.title)}</h2><p>${UI.esc(mode.prompt)}</p><div class="think"><span class="dots">${App.runError ? "" : label}</span></div><p class="note" id="generation-progress" role="status" aria-live="polite">${UI.esc(App.generationProgress || "正在连接，单次最长等待 30 分钟。")}</p>${App.runError ? `<div class="explain" style="color:#ef5d5d">${UI.esc(App.runError)}</div><button type="button" class="btn btn-primary btn-sm" data-action="retry-run">重试</button>` : ""}`;
  }
  if (!task || task.status !== "running") {
    return `<div class="empty"><h3>这道测试不在进行中</h3><a class="btn btn-primary" href="${task ? taskLink(task) : "index.html"}">返回</a></div>`;
  }
  if (task.cursor >= task.items.length) {
    return `<div class="empty"><h3>题目已经跑完</h3><p>正在整理报告。</p></div>`;
  }
  const item = task.items[task.cursor];
  const show = App.phase === "show";
  const letters = "ABCD";
  const options = item.format ? (show ? `<div class="opt right">标准答案　${UI.esc(item.answer)}</div>` : "") : item.options.map((opt, i) => {
    let cls = "opt";
    if (show && i === item.choice && i === item.answer) cls += " right";
    else if (show && i === item.choice) cls += " wrong";
    else if (show && i === item.answer) cls += " right";
    return `<div class="${cls}"><span class="tag">${letters[i]}</span>${UI.esc(opt)}</div>`;
  }).join("");
  const code = item.code ? `<pre class="code">${UI.esc(item.code)}</pre>` : "";
  const reply = item.reply ? `<div class="explain">模型原文：${UI.esc(item.reply)}</div>` : "";
  const think = App.runError
    ? `<div class="explain" style="color:#ef5d5d">${UI.esc(App.runError)}</div><button type="button" class="btn btn-primary btn-sm" data-action="retry-run">重试这一题</button>`
    : show
    ? `<div class="think">${item.correct ? "本题目答对" : (item.choice == null ? "没有识别出答案，记为答错" : "本题目答错")}</div><div class="explain">${UI.esc(item.explain)}</div>${reply}`
    : `<div class="think"><span class="dots">${task.source === "live" ? "正在调用接口" : "模型作答中"}</span></div>`;
  const round = task.kind === "pelican" ? `<div class="note">第 ${item.round} 轮 · ${DATA.dims[item.dimension] || ""}</div>` : `<div class="note">${DATA.dims[item.dimension] || "综合"} · ${UI.diffLabel(item.difficulty)}</div>`;
  return `${round}<h2 style="margin:12px 0 8px;font-size:18px">第 ${task.cursor + 1} 题</h2><p style="margin:0 0 8px">${UI.esc(item.stem)}</p>${code}${options}${think}`;
}
function revealedCorrect(task) {
  const end = App.phase === "show" ? task.cursor + 1 : task.cursor;
  const slice = task.items.slice(0, end);
  return { ok: slice.filter((item) => item.correct).length, n: slice.length };
}

function safeWorkFile(file) {
  return /^works\/[A-Za-z0-9._-]+\.html$/.test(String(file || "")) ? String(file) : "";
}
function safeWorkUrl(url) {
  const text = String(url || "").trim();
  if (!/^https:\/\/\S+$/i.test(text)) return "";
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "https:") return "";
    return parsed.href;
  } catch (err) {
    return "";
  }
}
function workCatalog() {
  const listed = (typeof WORKS === "undefined" ? [] : WORKS).map((item) => {
    const file = safeWorkFile(item && item.file);
    const url = safeWorkUrl(item && item.url);
    if (!item || (!file && !url)) return null;
    const category = item.category || "互动";
    return {
      id: String(item.id || file || url),
      title: item.title || file || url,
      description: item.description || "",
      category,
      tags: Array.isArray(item.tags) && item.tags.length ? item.tags : [category],
      date: item.date || "",
      source: item.source || "",
      sourceUrl: item.sourceUrl || "",
      license: item.license || "",
      file,
      url,
      embed: !!url && item.embed !== false,
      heavy: !!(item.heavy || url)
    };
  }).filter(Boolean);
  return listed;
}
function findWork(id) {
  return workCatalog().find((item) => item.id === id) || null;
}
function downloadName(item) {
  const name = String(item.title || "work").replace(/[\\/:*?"<>|]/g, "").trim() || "work";
  return name + ".html";
}
function safeWorkCover(file) {
  return /^assets\/work-covers\/[A-Za-z0-9._-]+\.jpe?g$/.test(String(file || "")) ? String(file) : "";
}
function workCover(item) {
  const listed = typeof WORK_COVERS === "undefined" ? "" : WORK_COVERS[item.id];
  const shot = safeWorkCover(listed);
  if (shot) return `<img class="work-shot" src="${UI.esc(shot)}" alt="" loading="lazy" decoding="async">`;
  if (item.file && !item.heavy) {
    return `<iframe sandbox="allow-scripts" loading="lazy" src="${UI.esc(item.file)}" title="" tabindex="-1"></iframe>`;
  }
  return `<div class="work-poster"><span>${UI.esc(item.category || "在线")}</span><strong>${UI.esc(item.title)}</strong></div>`;
}
function workAction(item) {
  if (item.file) return `<a href="${UI.esc(item.file)}" download="${UI.esc(downloadName(item))}">下载</a>`;
  if (item.url) return `<a href="${UI.esc(item.url)}" target="_blank" rel="noreferrer">打开原页</a>`;
  return `<button type="button" class="linkish" data-action="download-html" data-id="${UI.esc(item.taskId)}">下载</button>`;
}
function workFrame(item) {
  if (item.file) {
    return `<iframe id="art-frame" class="art-frame" sandbox="allow-scripts" src="${UI.esc(item.file)}" title="${UI.esc(item.title)}"></iframe>`;
  }
  if (item.url && item.embed) {
    return `<iframe id="art-frame" class="art-frame" src="${UI.esc(item.url)}" title="${UI.esc(item.title)}" referrerpolicy="no-referrer" allow="fullscreen; pointer-lock; autoplay"></iframe>`;
  }
  if (item.url) {
    return `<div class="empty"><h3>这个网站不允许嵌在本页里</h3><p>到原网站打开。那个页面读不到本站的接口密钥。</p><a class="btn btn-primary" href="${UI.esc(item.url)}" target="_blank" rel="noreferrer">打开原页</a></div>`;
  }
  return `<iframe id="art-frame" class="art-frame" sandbox="allow-scripts" data-work-task="${UI.esc(item.taskId)}" title="${UI.esc(item.title)}"></iframe>`;
}
function workCard(item) {
  const href = "work.html?id=" + encodeURIComponent(item.id);
  const cover = workCover(item);
  const download = workAction(item);
  const tags = item.tags.map((tag) => `<span>${UI.esc(tag)}</span>`).join("");
  return `<article class="card work-card">
    <div class="work-cover">${cover}<a href="${href}" aria-label="在线查看 ${UI.esc(item.title)}"></a></div>
    <div class="work-body">
      <h2><a href="${href}">${UI.esc(item.title)}</a></h2>
      <p>${UI.esc(item.description)}</p>
      <div class="work-tags">${tags}</div>
      <div class="work-meta">${item.sourceUrl ? `<a href="${UI.esc(item.sourceUrl)}" target="_blank" rel="noreferrer">${UI.esc(item.source || "来源")}</a>` : `<time>${UI.icon("clock")} ${UI.esc(item.date || "")}</time>`}<span class="work-actions"><a href="${href}">在线查看</a>${download}</span></div>
    </div>
  </article>`;
}
function paintWorkFrames() {
  document.querySelectorAll("iframe[data-work-task]").forEach((frame) => {
    if (frame.getAttribute("src")) return;
    const task = Store.task(frame.dataset.workTask);
    if (!task || !task.html) return;
    frame.src = URL.createObjectURL(new Blob([task.html], { type: "text/html" }));
  });
}
function promptDiffLabel(key) {
  return { easy: "简单", medium: "中等", hard: "困难" }[key] || "";
}
function promptModelLabel(key) {
  return { general: "通用大模型", code: "代码模型", vision: "多模态模型" }[key] || "";
}
function promptCatLabel(key) {
  const row = PROMPT_CATS.find((item) => item[0] === key);
  return row ? row[1] : "";
}
function promptCatShort(key) {
  return { general: "通用", reason: "推理", code: "代码", math: "数学", doc: "文档", vision: "多模态", candy: "糖果", html: "HTML" }[key] || "";
}
function setPromptQuery(patch) {
  const params = new URLSearchParams(location.search);
  Object.keys(patch).forEach((key) => {
    if (patch[key]) params.set(key, patch[key]);
    else params.delete(key);
  });
  const text = params.toString();
  history.replaceState(null, "", "prompts.html" + (text ? "?" + text : ""));
}
function promptFiltered() {
  const query = qs();
  const text = (query.q || "").trim().toLowerCase();
  return PROMPTS.filter((item) => {
    if (query.cat && item.category !== query.cat) return false;
    if (query.diff && item.difficulty !== query.diff) return false;
    if (query.type && item.model !== query.type) return false;
    if (query.tag && !item.tags.includes(query.tag)) return false;
    if (query.pick === "featured" && !item.featured) return false;
    if (!text) return true;
    const hay = (item.title + " " + item.summary + " " + item.prompt + " " + item.tags.join(" ")).toLowerCase();
    return hay.includes(text);
  });
}
function promptCard(item) {
  const tone = PROMPT_TONES[item.category] || ["#3b5ffa", "#eef2ff"];
  const tags = item.tags.map((tag) => `<button type="button" class="prompt-tag" data-action="prompt-filter" data-key="tag" data-value="${UI.esc(tag)}" style="color:${tone[0]};background:${tone[1]}">${UI.esc(tag)}</button>`).join("");
  return `<article class="prompt-card" data-action="prompt-open" data-id="${UI.esc(item.id)}" style="--tone:${tone[0]};--tone-bg:${tone[1]}">
    <span class="prompt-ico">${promptIcon(item.category)}</span>
    <div class="prompt-body">
      <h2>${UI.esc(item.title)}</h2>
      <p>${UI.esc(item.summary)}</p>
      <div class="prompt-tags">${tags}</div>
    </div>
    <button type="button" class="prompt-go" data-action="prompt-open" data-id="${UI.esc(item.id)}" aria-label="查看${UI.esc(item.title)}">${UI.icon("chevron")}</button>
  </article>`;
}
function promptBoard() {
  const list = promptFiltered();
  const query = qs();
  const bits = [];
  if (query.cat) bits.push(promptCatLabel(query.cat));
  if (query.diff) bits.push(promptDiffLabel(query.diff));
  if (query.type) bits.push(promptModelLabel(query.type));
  if (query.tag) bits.push(query.tag);
  if (query.pick === "featured") bits.push("精选");
  if ((query.q || "").trim()) bits.push(query.q.trim());
  const summary = bits.length ? bits.map((bit) => UI.esc(bit)).join(" · ") + " · " + list.length + " 条" : "全部 " + PROMPTS.length + " 条";
  const clear = bits.length ? `<button type="button" class="linkish" data-action="prompt-reset">清除筛选</button>` : "";
  if (!list.length) {
    return `<div class="prompt-count"><span>${summary}</span>${clear}</div><div class="card"><div class="empty"><h3>没有符合这些条件的提示词</h3><p>换一个分类、难度或关键词。</p></div></div>`;
  }
  return `<div class="prompt-count"><span>${summary}</span>${clear}</div><div class="prompt-grid">${list.map(promptCard).join("")}</div>`;
}
function promptSide() {
  const query = qs();
  const counts = {};
  PROMPTS.forEach((item) => { counts[item.category] = (counts[item.category] || 0) + 1; });
  const cats = PROMPT_CATS.map(([id, name]) => `<button type="button" class="prompt-cat${query.cat === id ? " active" : ""}" data-action="prompt-filter" data-key="cat" data-value="${id}"><span>${promptIcon(id)}<b>${name}</b></span><em>${counts[id] || 0}</em></button>`).join("");
  const pills = (rows, key, current) => rows.map(([id, name]) => `<button type="button" class="prompt-pill${(current || "") === id ? " active" : ""}" data-action="prompt-filter" data-key="${key}" data-value="${id}">${name}</button>`).join("");
  return `<aside class="prompt-side">
    <section><h2>分类筛选</h2><div class="prompt-cats">${cats}</div></section>
    <section><h2>难度等级</h2><div class="prompt-pills">${pills(PROMPT_DIFFS, "diff", query.diff)}</div></section>
    <section><h2>模型类型</h2><div class="prompt-pills">${pills(PROMPT_MODELS, "type", query.type)}</div></section>
  </aside>`;
}
function promptHot() {
  const query = qs();
  const hot = PROMPTS.filter((item) => item.hot).sort((a, b) => a.hot - b.hot).map((item) => `<button type="button" class="hot-row" data-action="prompt-open" data-id="${UI.esc(item.id)}"><i class="rank r${item.hot}">${item.hot}</i><span>${UI.esc(item.title)}</span><em>${promptCatShort(item.category)}</em></button>`).join("");
  const tags = PROMPT_TAGS.map((tag) => `<button type="button" class="hot-tag${query.tag === tag ? " active" : ""}" data-action="prompt-filter" data-key="tag" data-value="${UI.esc(tag)}">${UI.esc(tag)}</button>`).join("");
  const flame = `<svg class="hot-glyph" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="#ef5d5d" d="M12 2s.8 3.2-.6 5.2C10 9 9 8.6 9 7.2 7.2 8.6 6 11 6 13.4 6 17.2 8.8 20 12 20s6-2.8 6-6.6c0-3.2-1.6-5.2-3.2-6.6.2 1.6-.6 2.6-1.6 2.6C14.6 6.6 13.4 4 12 2z"/></svg>`;
  const ticket = `<svg class="hot-glyph" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="#3b5ffa" d="M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4V8z"/></svg>`;
  const star = `<svg class="hot-glyph" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="#3b5ffa" d="m12 3.2 2.2 4.8 5.2.5-4 3.4 1.2 5.1L12 14.6 7.4 17l1.2-5.1-4-3.4 5.2-.5z"/></svg>`;
  return `<aside class="prompt-hot">
    <section><h2>${flame}热门提示词</h2><div class="hot-list">${hot}</div></section>
    <section><h2>${ticket}热门标签</h2><div class="hot-tags">${tags}</div></section>
    <button type="button" class="hot-feature${query.pick === "featured" ? " active" : ""}" data-action="prompt-filter" data-key="pick" data-value="featured">${star}<span><b>精选推荐</b><small>从库里挑出的一组提示词，点开可以复制或试跑</small></span>${UI.icon("chevron")}</button>
  </aside>`;
}
function latestReport(pred) {
  if (typeof Poster === "undefined") return null;
  const task = Store.latestDone((item) => pred(item) && item.source !== "demo" && Number.isFinite(Number(item.score)));
  return task ? Poster.fromTask(task) : null;
}
function placeShare(report, hint) {
  if (!report || typeof Poster === "undefined") return "";
  const shared = Poster.fromLocation();
  Poster.live = shared && shared.kind === report.kind ? shared : report;
  return `<div class="share-bar" data-share>${hint ? `<span class="hint">${hint}</span>` : ""}${Poster.buttons()}</div>`;
}
function sharedTaskPage(report) {
  const meta = (DATA.kinds && DATA.kinds[report.test]) || { label: "测试" };
  const active = meta.group === "basic" ? "basic" : (report.test || "basic");
  const parent = active === "basic" ? "basic.html" : report.test + ".html";
  Poster.live = report;
  const correct = report.correct == null ? "—" : report.correct + " / " + (report.total == null ? "—" : report.total);
  const rate = report.correct == null || !report.total ? "—" : Math.round(100 * report.correct / report.total) + "%";
  const artwork = report.test === "pelican" && (report.mode || report.html);
  const note = report.html
    ? "这是一份分享结果。打开这条链接就能看到作品。海报上的二维码放不下整页 HTML，扫码只能看到分数。链接里没有密钥，也没有题目。"
    : "这是一份分享结果。链接和海报里只有分数和结论，没有题目、作品和密钥。";
  const artTitle = DATA.cyclingSubjects?.find((item) => item.id === report.artSubject)?.title || "鹈鹕骑车";
  const art = report.html ? `<article class="panel mt16">
    <div class="panel-hd artwork-toolbar"><h3>${UI.icon("car")} ${UI.esc(artTitle)}</h3>
      <div class="ops">${Poster.buttons()}
        <button class="btn btn-ghost btn-sm" type="button" data-action="open-shared-html">新标签页查看 ↗</button>
        <button class="btn btn-primary btn-sm" type="button" data-action="download-shared-html">${UI.icon("download")} 下载 HTML</button>
      </div>
    </div>
    <div class="panel-bd"><iframe id="art-frame" class="art-frame" sandbox="allow-scripts" title="${UI.esc(artTitle)}预览"></iframe></div>
  </article>` : "";
  return UI.shell(active, `
    <div class="page-head relay-head" data-share>
      <div>
        <div class="crumb"><a href="${parent}">返回</a> / 分享结果</div>
        <h1>${UI.esc(report.name || meta.label)}</h1>
        <p>${UI.esc(report.modelName || report.modelId || "")} · ${UI.esc(report.time || "")}</p>
      </div>
      ${Poster.buttons()}
    </div>
    <p class="note">${note}</p>
    <section class="stat-row">
      <div class="stat" style="display:flex;justify-content:center">${UI.ring(report.score)}</div>
      ${report.candySubject ? `<div class="stat"><div class="k">专项测试</div><div class="v">${UI.esc(report.difficulty)}</div></div>` : `<div class="stat"><div class="k">${artwork ? "代码结构分" : "判定"}</div><div class="v">${artwork ? UI.esc(Api.artworkInfo(report.score).label) : UI.levelBadge(report.score, report.test === "pelican" ? "pelican" : "detect")}</div></div>`}
      <div class="stat"><div class="k">答对</div><div class="v">${correct}</div></div>
      <div class="stat"><div class="k">题目正确率</div><div class="v">${rate}</div></div>
    </section>
    <article class="panel"><div class="panel-bd"><p class="lead">${UI.esc(report.summary || "")}</p></div></article>
    ${art}`);
}
function shareHead(report) {
  if (!report || typeof Poster === "undefined") return ["page-head", ""];
  Poster.live = report;
  return ["page-head relay-head", Poster.buttons()];
}
function relayLevel(level) {
  return level === "bad" || level === "warn" || level === "ok" ? level : "unknown";
}
function relayPublicDetail(item) {
  const shareReport = typeof Poster === "undefined" ? null : Poster.fromPublic(item);
  if (shareReport) Poster.live = shareReport;
  const localShare = typeof location !== "undefined" && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const names = (item.findings || []).map((name) => `<li>${UI.esc(name)}</li>`).join("");
  const checks = item.checks || [];
  const abnormal = checks.filter((check) => check.status === "fail" || check.status === "warn").length;
  const passed = checks.filter((check) => check.status === "pass").length;
  const date = RelayDirectory.day(item), domain = RelayDirectory.domain(item);
  const site = typeof PublicData !== "undefined" && PublicData.live ? PublicData.stations.find((station) => station.domain === domain) : null;
  const stationName = site?.name || item.stationName || domain;
  const relaySection = (item.sections || []).find((section) => section.kind === "relay");
  const summary = ReportQuality.protocolTested(item) ? "接口功能只反映协议、参数与响应行为，不判断模型是否被替换。能力与模型指纹分别查看。" : item.summary || "请结合下方逐项检测结果与复测记录判断。";
  const scoreLabel = "接口功能分";
  const reportType = item.test_name || "中转站检测";
  const level = relayLevel(ReportQuality.protocolLevel(item));
  const traceSections = (item.sections || []).filter(section => section.kind === "trace");
  const tracePrimary = traceSections.length > 0 && !ReportQuality.protocolTested(item);
  const traceReport = traceSections.length && typeof SiteReport !== "undefined" ? SiteReport.render(traceSections, UI.esc, {model:item.model, time:item.time}) : "";
  const otherSections = (item.sections || []).filter(section => section.kind !== "trace");
  const statuses = { pass: ["ok", "通过"], warn: ["warn", "需核对"], fail: ["bad", "未通过"], skip: ["", "不支持"], miss: ["", "未命中"], unknown: ["", "无法确认"] };
  return UI.shell("relay-public", `
    <div class="page-head report-head">
      <div class="crumb"><a href="relays.html">中转检测日报</a> / <a href="${RelayDirectory.url({ station: domain, date })}">${UI.esc(stationName || "中转站")}</a> / 报告详情</div>
      <div class="report-identity">${RelayDirectory.stationMark({ domain, name: stationName })}<div><span class="report-eyebrow">公开检测报告</span><h1>${UI.esc(stationName)}</h1><p class="report-domain">${UI.esc(domain)}</p></div></div>
      <div class="report-actions">${shareReport ? Poster.buttons() : ""}${RelayDirectory.stationVisit(item, true)}<a class="report-action" href="${RelayDirectory.url({ station: domain, date })}">${UI.icon("list")}该站当天报告</a><a class="report-action" href="${RelayDirectory.url({ date }, "#daily-reports")}">${UI.icon("chart")}全部中转日报</a></div>
    </div>
    <div class="report-body">
    ${localShare ? '<p class="note">当前为本地预览：分享链接和海报二维码指向本机地址，其他设备暂时无法访问；不会上传报告或发布到线上。</p>' : ""}
    ${item.demo ? `<p class="demo-notice"><strong>演示数据</strong> 域名、检测时间、分数和结果均为虚构，仅供预览页面效果，不代表实际服务。</p>` : ""}
    ${tracePrimary ? "" : `<section class="panel report-overview report-tone-${level}" aria-labelledby="report-verdict-title">
      <div class="report-overview-main"><div class="report-verdict"><span class="report-verdict-icon">${UI.icon(level === "ok" ? "shield" : "info")}</span><div><p class="report-kicker">${UI.esc(reportType)}${item.demo ? " · 演示" : ""}</p><h2 id="report-verdict-title">${UI.esc(ReportQuality.title(item))}</h2><p class="report-summary">${UI.esc(summary)}</p>${RelayDirectory.identityBadge(item)} ${RelayDirectory.abilityBadge(item)}</div></div><div class="report-score"><span>${scoreLabel}</span><strong>${item.score == null ? "—" : UI.esc(item.score)}${item.score == null ? "" : "<small>/ 100</small>"}</strong>${item.score == null ? '<small>本次未进行协议评分</small>' : ""}</div></div>
      <div class="report-metrics"><div>${UI.icon("list")}<span>检查项目</span><strong>${checks.length}<small>项</small></strong></div><div>${UI.icon("check")}<span>通过项目</span><strong>${passed}<small>项</small></strong></div><div class="${abnormal ? "report-metric-attention" : ""}">${UI.icon("info")}<span>异常或需核对</span><strong>${abnormal}<small>项</small></strong></div><div>${UI.icon("refresh")}<span>检测次数</span><strong>${UI.esc(item.runs || 1)}<small>次</small></strong></div></div>
    </section>`}
    ${traceReport}
    ${traceSections.length ? '<details class="panel report-info-disclosure"><summary>检测信息与参数<span>展开查看模型、时间和测试条件</span></summary>' : ""}
    <section class="panel report-information" aria-labelledby="report-info-title"><div class="report-section-heading"><h2 id="report-info-title">检测信息</h2><span>参数与结果一同留档</span></div><dl class="report-info-grid"><div><dt>${UI.icon("target")}宣称模型</dt><dd>${UI.modelChip(item.model || "")}</dd></div><div><dt>${UI.icon("clock")}检测时间</dt><dd><time>${UI.esc(item.time || "未提供")}</time></dd></div><div><dt>${UI.icon("doc")}检测类型</dt><dd>${UI.esc(reportType)}</dd></div><div class="report-conditions"><dt>${UI.icon("code")}测试条件</dt><dd>${UI.esc(item.conditions || "该记录未提供补充参数，请结合检测时间与项目判断。")}</dd></div></dl>${names ? `<div class="report-findings"><span>结果摘要</span><ul>${names}</ul></div>` : ""}<details class="report-method"><summary>${UI.icon("info")}检测说明与复测建议${UI.icon("chevron")}</summary><div>${item.summary && item.summary !== summary ? `<p>${UI.esc(item.summary)}</p>` : ""}<p>${item.protocol_tested === false ? "本次未选择中转站测试，不判断接口功能。糖果归能力，模型是否可能被替换请看指纹线索。" : "中转站测试只判断接口功能；不能据此确认换模或掺水，请结合指纹复测。"}</p><p>${UI.esc(item.retest || "这份记录只代表这一次检测。复测时保持相同接口、模型 ID 和设置，再对照逐项结果。")}</p></div></details></section>
    ${traceSections.length ? '</details>' : ""}
    ${otherSections.some(section => section.kind !== "pelican") ? '<div class="report-section-label"><h2>各项测试表现</h2><span>不同测试独立展示结果</span></div>' : ""}
    ${typeof SiteReport === "undefined" ? "" : SiteReport.render(otherSections, UI.esc)}
    ${item.artwork?.available ? `<div class="entry-actions"><a class="btn btn-ghost" href="/api/public/reports/${encodeURIComponent(item.id)}/artwork" target="_blank" rel="noopener noreferrer">新标签页打开作品</a></div>` : ""}
    ${item.artwork ? `<article class="panel"><div class="panel-hd"><h2>鹈鹕骑车 · ${UI.esc(item.artwork.mode_name)}</h2><span>代码结构分 ${UI.esc(item.artwork.score)} / 100</span></div><div class="panel-bd"><p class="note">结构分只检查代码特征，不识别画面，不代表模型身份或是否降智。请观察长嘴、喉囊、车架和骑行关系。</p>${item.artwork.available ? `<iframe class="art-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" src="/api/public/reports/${encodeURIComponent(item.id)}/artwork" title="鹈鹕骑车作品预览"></iframe>` : '<p>本次没有生成完整作品。</p>'}<ul class="example-checks">${item.artwork.checks.map((c) => `<li><span>${c.passed ? "✓" : "—"} ${UI.esc(c.name)}</span><b>${c.passed ? "+" + c.points : "0"}</b></li>`).join("")}</ul></div></article>` : ""}
    ${checks.length ? `<article class="panel relay-public report-checks mt16"><div class="panel-hd"><div><h2>逐项检测结果${item.demo ? " · 模拟" : ""}</h2><p>保留每个检查项的结果与判断依据</p></div><span>共 ${checks.length} 项</span></div><div class="table-wrap"><table class="grid"><thead><tr><th>检查项目</th><th>结果</th><th>依据说明</th></tr></thead><tbody>${checks.map((check) => { const status = statuses[check.status] || ["", "待核对"]; return `<tr><td>${UI.esc(check.name)}</td><td><span class="badge ${status[0]}">${status[1]}</span></td><td class="finding-names">${UI.esc(check.detail)}</td></tr>`; }).join("")}</tbody></table></div></article>` : ""}
    ${RelayDirectory.reportContext(item)}
    <div class="share-actions">
      <a class="btn btn-ghost" href="relays.html">返回列表</a>
      <a class="btn btn-primary" href="relay.html">去测中转站</a>
    </div></div>`);
}
const Pages = {
  publicOverview() {
    if (typeof PublicData !== "undefined") {
      if (PublicData.loading) return '<section class="panel"><div class="panel-bd" role="status" aria-live="polite">正在加载公开检测数据…</div></section>';
      if (PublicData.failed) return '<section class="panel"><div class="panel-bd" role="status">公开检测数据暂时无法加载，请稍后刷新。</div></section>';
    }
    return typeof RelayDirectory === "undefined" ? "" : RelayDirectory.overview();
  },
  home() {
    const recentIcons = { detect: "shield", basic: "doc", candy: "candy", pelican: "car", relay: "target" };
    const rows = Store.get().recent.map((row) => `<a class="row" href="${row.href}">
      <span class="row-name"><span class="ico-box sm">${UI.icon(recentIcons[row.kind] || "doc")}</span>${UI.esc(row.name)}</span>
      ${UI.statusBadge(row.status)}
      <time>${UI.esc(row.time || "")}</time>
    </a>`).join("") || `<div class="empty">还没有使用记录</div>`;
    return UI.shell("home", `
      <section class="hero home-entry"><div class="hero-copy"><span class="entry-kicker">模型能力 · 接口协议 · 行为指纹</span><h1>你买的模型，<br>实际表现对得上吗？</h1><p class="sub">检查 API 的回答与协议表现。先看公开案例，也可以免填密钥，手动检测你正在用的模型。</p><div class="entry-actions"><a class="btn btn-primary" href="trace.html">${UI.icon("target")} 模型指纹检测</a><a class="btn btn-ghost" href="relay.html">中转站检测</a></div><div class="home-entry-links"><a class="entry-text-link" href="trace.html?mode=manual">免填密钥，手动检测 →</a><a class="entry-text-link" href="examples.html">查看检测案例 →</a></div><p class="entry-footnote">API 检测使用你自己的额度；手动模式可在自己的客户端作答。</p></div>${UI.sponsorCard()}</section>
      <div id="home-public-overview">${Pages.publicOverview()}</div>
      <section class="home-tools-layout"><div class="home-tools-main"><div class="section-intro"><h2>选择检测工具</h2><a href="guide.html">如何选择 →</a></div>
      ${featureGrid([
        { mark: "detect", title: "模型检测页", desc: "综合多项测试结果，评估模型是否存在降智问题。", href: "detect.html", cta: "进入检测 →", primary: true },
        { mark: "target", title: "模型指纹检测", desc: "自动检测或手动粘贴回答，对照指纹库查看最接近的候选。", href: "trace.html", cta: "开始检测 →" },
        { mark: "relay", title: "Claude 环境检测", desc: "检查浏览器出口 IP、WebRTC 与 Claude 官方端点连接，生成脱敏排查报告。", href: "claude.html", cta: "检查网络 →" },
        { mark: "basic", title: "基础测试页", desc: "通过基础能力测试，评估模型的核心能力表现。", href: "basic.html", cta: "开始测试 →" },
        { mark: "candy", title: "糖果测试页", desc: "使用更具迷惑性的测试题目，识别模型是否出现降智。", href: "candy.html", cta: "开始测试 →" },
        { mark: "pelican", title: "鹈鹕骑车测试页", desc: "让模型写出一只鹈鹕骑自行车的 HTML，打开就能看到画面。", href: "pelican.html", cta: "开始测试 →" },
        { mark: "prompts", title: "提示词库", desc: "按分类查看评测提示词，可以复制，也可以用当前接口试跑。", href: "prompts.html", cta: "打开提示词库 →" },
        { mark: "works", title: "HTML 作品", desc: "公开的 HTML 作品目录。列表用静图，详情页再打开可玩页面。", href: "works.html", cta: "查看作品 →" },
        { mark: "relay", title: "赞助位招租", desc: "面向 AI 服务与开发者展示品牌，欢迎联系赞助合作。", href: "cooperate.html", cta: "联系赞助 →" }
      ])}</div><aside class="home-utilities" aria-label="检测辅助信息"><section class="panel home-privacy" aria-labelledby="home-privacy-title"><h2 id="home-privacy-title">${UI.icon("info")} 密钥只留在当前浏览器</h2><div><p>接口密钥填写后，只保存在你正在用的这个浏览器里。检测可免登录使用；邮箱账号与积分数据另按<a href="privacy.html">隐私政策</a>处理。本站不会把你填写的个人 API 密钥保存到业务数据库。</p><p>写入浏览器之前，密钥会用 AES-GCM 加密。浏览器里留下的是密文，解开用的钥匙同样只在这台浏览器中，不会放进导出的报告。</p><p>开始测试时，页面在本地解开密钥，${UI.forwardNote()}转发时用一下，不另存一份。换一个浏览器、换一个网址，或清掉本站数据之后，需要重新填写。</p></div></section></aside></section>
      <section class="grid-side">
        <article class="panel">
          <div class="panel-hd"><h3>${UI.icon("clock")} 最近使用</h3></div>
          <div class="rows">${rows}</div>
        </article>
        <article class="panel tips-card">
          <div class="panel-hd"><h3>${UI.icon("bulb")} 使用小贴士</h3></div>
          <div class="panel-bd">
            ${checks(["建议在不同场景下多次测试，获取更准确的结果", "关注模型在复杂问题下的表现", "结合多个测试维度进行综合判断"])}
            <a class="btn btn-ghost btn-pill" href="guide.html#tips">查看详细说明 →</a>
          </div>
        </article>
      </section>`, { officialTicker: true });
  },
  status() {
    return UI.shell("home", `
      <section class="official-bar" id="official-bar" aria-label="官方模型实况">
        <strong class="official-label">官方模型实况</strong>
        <span class="official-sync" id="official-sync">正在同步官方状态…</span>
        <button type="button" class="official-refresh" id="official-refresh">刷新</button>
        <div class="official-pills" id="official-pills"></div>
      </section>
      <div id="official-detail"><div class="empty"><h3>正在读取官方状态</h3></div></div>`);
  },
  detect() {
    ensureSelect("detect-model", defaultModelId());
    ensureSelect("detect-count", "3");
    ensureSelect("detect-candy-count", "3");
    const sharedDetect = typeof Poster === "undefined" ? null : Poster.fromLocation();
    const localSnap = Store.get().snapshot;
    const localReport = typeof Poster === "undefined" ? null : Poster.fromDetect(localSnap);
    const report = sharedDetect && sharedDetect.kind === "detect" ? sharedDetect : localReport;
    if (report) Poster.live = report;
    const snap = report && report.snap ? report.snap : localSnap;
    const info = Engine.judgeText(snap.score, "detect");
    const tone = info.level === "ok" ? "ok" : info.level === "warn" ? "warn" : info.level === "bad" ? "bad" : "idle";
    const cfg = Store.api();
    const configured = !!(cfg.baseUrl && cfg.apiKey);
    const anyPart = Store.tasks().some((item) => item.status === "done" && item.source !== "demo" && Number.isFinite(Number(item.score)));
    let desc = info.desc;
    let side = info.side;
    if (info.level === "none") {
      if (!configured && !anyPart) {
        desc = "接口还没配置，也没有已完成的测试。这里不会自己打分，也不会判定降智。";
        side = "选好模型和题量后点一次测完。基础四项、糖果和鹈鹕会按顺序跑。四项基础都完成，并且和糖果、鹈鹕是同一个模型，才会汇总。";
      } else if (snap.hold === "mixed") {
        desc = "能力、逻辑、代码、问答、糖果和鹈鹕最近一次不是同一个模型。综合分先留空。";
        side = "用同一个模型把这几项都测完，再点重新检测。缺的项不会记成 0。";
      } else if (!anyPart) {
        desc = "接口已保存，但还没有已完成的测试。完成后再来看综合结果。";
        side = "没有真实作答记录时，综合分保持未检测。";
      } else {
        desc = "已有部分测试结果。能力、逻辑、代码、问答四项都完成，并且和糖果、鹈鹕是同一个模型，才会计算综合分。";
        side = "缺任何一项都不会当成 0 分，也不会写成降智。";
      }
    }
    if (sharedDetect && sharedDetect.kind === "detect") {
      desc = (snap.score == null ? "分享的是一项还没汇总完的检测。" : info.desc) + " 这是一份分享结果，链接和海报里没有密钥。";
      side = "链接里只有各项分数和结论。";
    }
    const shareHead = report ? `<div class="panel-hd" data-share><h3>${sharedDetect && sharedDetect.kind === "detect" ? "分享的检测结果" : "检测结果"}</h3>${Poster.buttons()}</div>` : "";
    const parts = [
      ["meta", "detect", "模型检测", "综合多项测试结果，评估模型是否存在降智问题。", "guide.html#score"],
      ["basic", "basic", "基础测试", "通过基础能力测试，评估模型的核心能力表现。", "basic.html"],
      ["candy", "candy", "糖果测试", "使用更具迷惑性的测试题目，识别模型是否出现降智。", "candy.html"],
      ["pelican", "pelican", "鹈鹕骑车", "让模型生成鹈鹕骑自行车的 HTML，并直接预览画面。", "pelican.html"]
    ];
    const metrics = parts.map(([key, mark, name]) => {
      const part = snap.parts[key];
      const score = part.score == null ? "—" : part.score;
      return `<article class="metric"><span class="ico-box line-ico tone-${mark}">${featureMark(mark)}</span><div class="name">${name}</div><div class="score">${score}<span>分</span></div>${UI.levelBadge(part.score, "detect")}</article>`;
    }).join("");
    const detail = parts.map(([key, mark, name, text, href]) => {
      const part = snap.parts[key];
      return `<tr>
        <td><div class="td-title"><span class="ico-box line-ico sm tone-${mark}">${featureMark(mark)}</span><span>${name}<span class="td-sub">${text}</span></span></div></td>
        <td><b>${part.score == null ? "—" : part.score + " /100"}</b></td>
        <td>${UI.levelBadge(part.score, "detect")}</td>
        <td>${part.time || "—"}</td>
        <td><a class="linkish" href="${href}">查看详情</a></td>
      </tr>`;
    }).join("");
    const when = snap.time ? `检测时间：${UI.esc(snap.time)}` : "检测时间：尚未检测";
    const model = snap.modelName ? `模型版本：${UI.esc(snap.modelName)}` : "模型版本：尚未检测";
    return UI.shell("detect", `
      ${hero({ icon: "shield", title: "模型检测页", sub: "汇总各项测试结果，评估模型是否存在降智问题。" })}
      ${!anyPart && !(sharedDetect && sharedDetect.kind === "detect") ? entryInvite() : ""}
      <a class="relay-entry" href="trace.html">
        <div>
          <div class="relay-kicker">支持自动检测和手动检测</div>
          <h3>模型指纹检测</h3>
          <p>GPT、Claude 对照数字指纹库，其他已覆盖版本支持单词分布参考比对；可使用 API 自动检测。</p>
        </div>
        <span class="btn btn-primary">开始检测 →</span>
      </a>
      <section class="panel">
        ${shareHead}
        <div class="summary">
        <div class="summary-main">
          ${UI.ring(snap.score)}
          <div class="summary-copy">
            <h2>${info.level === "none" ? "" : `<span class="mini-${tone}">${UI.icon("mark")}</span>`}${UI.esc(info.title)}</h2>
            <p>${UI.esc(desc)}</p>
            <div class="summary-meta"><span>${UI.icon("clock")} ${when}</span><span>${model}</span></div>
          </div>
        </div>
        <div class="summary-metrics">${metrics}</div>
        </div>
      </section>
      <section class="grid-side">
        <article class="panel">
          <div class="panel-hd"><h3>${UI.icon("doc")} 各项测试详情</h3></div>
          <div class="table-wrap"><table class="grid">
            <thead><tr><th>测试项目</th><th>得分</th><th>状态</th><th>检测时间</th><th></th></tr></thead>
            <tbody>${detail}</tbody>
          </table></div>
        </article>
        <article class="panel judge-card">
          <div class="panel-hd"><h3>${UI.icon("target")} 综合评估结果</h3></div>
          <div class="panel-bd judge">
            <span class="ico-box lg ${tone}">${UI.icon(info.level === "none" ? "info" : "mark")}</span>
            <h3>${UI.esc(info.title)}</h3>
            <p>${UI.esc(side)}</p>
            <div class="suite-box">
              ${testModelField("detect-model")}
              ${activeSuiteTask() ? "" : `<div class="suite-counts">
                ${UI.field("基础每项", UI.select("detect-count", Form.get("detect-count"), QUESTION_COUNTS))}
                ${UI.field("糖果题量", UI.select("detect-candy-count", Form.get("detect-candy-count"), QUESTION_COUNTS))}
              </div>`}
              <p class="note">${suiteNote()}</p>
              <button class="btn btn-primary btn-block" type="button" data-action="start-suite">${UI.icon("play")} ${activeSuiteTask() ? "继续未测完的项目" : "一次测完"}</button>
            </div>
            <button class="btn btn-ghost btn-block" type="button" data-action="recheck">${UI.icon("refresh")} 重新检测</button>
          </div>
        </article>
      </section>`);
  },
  basic() {
    const tasks = Store.tasks().filter((item) => Engine.moduleOf(item.kind) === "basic").sort(byTime);
    const body = tasks.map((task) => `<tr>
      <td><div class="td-title"><span class="ico-box sm">${UI.icon(kindIcon(task.kind))}</span>${UI.esc(task.name)}</div></td>
      <td>${DATA.kinds[task.kind].typeName}</td>
      <td>${UI.esc(task.modelName)}</td>
      <td>${UI.statusBadge(task.status)}</td>
      <td>${task.createdAt}</td>
      <td><button class="linkish" type="button" data-action="open-task" data-id="${task.id}">${opLabel(task)}</button></td>
    </tr>`).join("") || `<tr><td colspan="6"><div class="empty">还没有能力测试记录</div></td></tr>`;
    return UI.shell("basic", `
      ${hero({ title: "基础测试页", sub: "通过基础能力测试，评估模型的核心能力表现。", bar: true })}
      ${placeShare(latestReport((item) => Engine.moduleOf(item.kind) === "basic"), "分享最近一次基础测试。链接和海报里没有密钥。")}
      <a class="relay-entry" href="relay.html">
        <div>
          <div class="relay-kicker">优先测试</div>
          <h3>中转站测试</h3>
          <p>检查中转接口的协议、指令、上下文、流式和参数兼容性。模型身份请单独做指纹检测，糖果题用于观察能力。</p>
        </div>
        <span class="btn btn-primary">进入测试 →</span>
      </a>
      ${featureGrid([
        { icon: "doc", title: "模型能力测试", desc: "通过多维度的能力测试，评估模型在理解、推理、生成等方面的表现。", href: "setup.html?type=ability", cta: "开始测试 →", primary: true },
        { icon: "chat", title: "逻辑推理测试", desc: "测试模型的逻辑思维能力，评估其在复杂推理任务中的表现。", href: "setup.html?type=logic", cta: "开始测试 →" },
        { icon: "code", title: "代码能力测试", desc: "评估模型在代码生成、代码理解和代码修复等方面的能力。", href: "setup.html?type=code", cta: "开始测试 →" },
        { icon: "doc", title: "知识问答测试", desc: "测试模型的知识储备和事实性回答能力，评估其准确性和可靠性。", href: "setup.html?type=qa", cta: "开始测试 →" }
      ])}
      <section class="grid-side">
        <article class="panel">
          <div class="panel-hd"><h3>${UI.icon("list")} 我的测试任务</h3><a class="more" href="tasks.html">全部任务 →</a></div>
          <div class="table-wrap"><table class="grid">
            <thead><tr><th>任务名称</th><th>测试类型</th><th>模型名称</th><th>状态</th><th>开始时间</th><th>操作</th></tr></thead>
            <tbody>${body}</tbody>
          </table></div>
        </article>
        <div class="stack">
          <article class="panel">
            <div class="panel-hd"><h3>${UI.icon("bulb")} 测试说明</h3></div>
            <div class="panel-bd">
              ${checks(["每个测试任务包含多种题型，全面评估模型能力", "测试结果将生成详细报告，包含各项能力评分", "支持多种主流模型，持续更新测试题库", "建议在稳定的网络环境下进行测试"])}
              <a class="btn btn-ghost btn-pill" href="guide.html#basic">查看详细说明 →</a>
            </div>
          </article>
          <article class="panel tips-card">
            <div class="panel-hd"><h3>${UI.icon("shield")} 测试小贴士</h3></div>
            <div class="panel-bd"><p class="lead">建议使用最新版本的模型进行测试，以获得更准确的结果。</p></div>
          </article>
        </div>
      </section>`);
  },
  relays() { return RelayDirectory.page(); },
  stations() { return RelayDirectory.stationsPage(); },
  relay() {
    ensureSelect("basic-model", defaultModelId());
    const shared = typeof Poster === "undefined" ? null : Poster.fromLocation();
    const relayShared = shared && (!shared.kind || shared.kind === "relay") ? shared : null;
    const report = relayShared || Store.basicReport();
    if (typeof Poster !== "undefined" && report && report.score != null) Poster.live = report;
    const share = report && report.score != null && typeof Poster !== "undefined" ? Poster.buttons() : "";
    return UI.shell("basic", `
      <div class="page-head relay-head">
        <div>
          <div class="crumb"><a href="basic.html">基础测试页</a> / 中转站测试</div>
          <h1>中转站测试</h1>
          <p>测的是中转站有没有把请求改掉、把模型换成更便宜的，或把协议能力弄丢。模型会不会做题，看上面的四项能力测试。想看回答更像哪一个 GPT 或 Claude，用<a href="trace.html">模型指纹检测</a>。测完可以生成分享海报和链接，里面没有密钥。<a href="relays.html">已公开的检测</a>可查看完整报告，模拟案例会标注演示数据。</p>
        </div>
        ${share}
      </div>
      ${!report ? entryInvite() : ""}
      <article class="panel">
        <div class="panel-bd">
          <div class="form-row relay-fields">
            ${testModelField("basic-model")}
            <button class="btn btn-primary" type="button" data-action="start-basic-probe">${UI.icon("play")} 开始测试</button>
          </div>
          ${apiHint()}
        </div>
      </article>
      <div id="relay-report">${report && report.summary ? Probe.reportHtml(report) : ""}</div>
      <article class="panel mt16">
        <div class="panel-hd"><h3>各项测试详情</h3></div>
        <table class="probe-table">
          <tbody>${typeof Probe === "undefined" ? "" : Probe.rows(report)}</tbody>
        </table>
      </article>`);
  },
  candy() {
    ensureSelect("candy-model", defaultModelId());
    ensureSelect("candy-count", "20");
    ensureSelect("candy-diff", "medium");
    const preview = Store.tasks().filter((item) => item.kind === "candy").sort(byTime).slice(0, 4);
    const stats = Store.candyStats();
    const rows = preview.map((task) => `<tr>
      <td>${UI.esc(task.name)}</td>
      <td>${UI.modelChip(task.modelId, task.modelName)}</td>
      <td>${task.count}</td>
      <td>${UI.diffLabel(task.difficulty)}</td>
      <td>${task.createdAt}</td>
      <td>${UI.statusBadge(task.status)}</td>
      <td><div class="ops"><button class="linkish" type="button" data-action="open-task" data-id="${task.id}">${task.status === "done" ? "查看结果" : opLabel(task)}</button><button class="linkish" type="button" data-action="more" data-id="${task.id}" aria-label="更多">${UI.icon("more")}</button></div></td>
    </tr>`).join("");
    return UI.shell("candy", `
      ${hero({ icon: "candy", title: "糖果测试页", sub: "使用更具迷惑性的测试题目，识别模型是否出现降智。" })}
      ${placeShare(latestReport((item) => item.kind === "candy"), "分享最近一次糖果测试。链接和海报里没有密钥。")}
      <section class="grid-side">
        <div class="stack">
          <article class="panel">
            <div class="panel-hd"><h3>${UI.icon("doc")} 测试任务</h3></div>
            <div class="panel-bd">
              <div id="candy-controls">${CandyQuiz.controls()}</div>
              ${apiHint()}
            </div>
          </article>
          <article class="panel">
            <div class="panel-hd"><h3>${UI.icon("clock")} 测试记录</h3></div>
            <div class="table-wrap"><table class="grid">
              <thead><tr><th>任务名称</th><th>模型</th><th>题目数量</th><th>难度等级</th><th>测试时间</th><th>状态</th><th>操作</th></tr></thead>
              <tbody>${rows || `<tr><td colspan="7"><div class="empty">还没有糖果测试记录</div></td></tr>`}</tbody>
            </table></div>
          </article>
        </div>
        <div class="stack">
          <article class="panel">
            <div class="panel-hd"><h3>${UI.icon("target")} 测试说明</h3></div>
            <div class="panel-bd">
              <p class="lead">糖果测试通过具有迷惑性的题目，评估模型在复杂场景下的真实理解能力，帮助识别模型是否出现降智。</p>
              ${checks(["包含多种迷惑性题目类型", "覆盖逻辑推理、常识判断等场景", "支持多模型对比测试"])}
            </div>
          </article>
          <article class="panel">
            <div class="panel-hd"><h3>${UI.icon("chart")} 测试概览</h3></div>
            <div class="panel-bd">
              <div class="overview">
                <div class="ov ov-blue"><b>${stats.total}</b><span>总任务数</span></div>
                <div class="ov ov-green"><b>${stats.done}</b><span>已完成</span></div>
                <div class="ov ov-orange"><b>${stats.running}</b><span>进行中</span></div>
              </div>
              <a class="btn btn-ghost btn-block mt16" href="records.html?kind=candy">${UI.icon("list")} 查看全部测试记录 →</a>
            </div>
          </article>
        </div>
      </section>`);
  },
  pelican() {
    ensureSelect("pel-model", defaultModelId());
    ensureSelect("pel-variant", "html2d");
    const rows = Store.tasks().filter((item) => item.kind === "pelican").sort(byTime).slice(0, 6).map((task) => `<tr>
      <td>${task.createdAt}</td>
      <td>${UI.esc(task.modelName)}</td>
      <td>${UI.esc(cyclingRecordType(task))}</td>
      <td>${task.html ? "可预览" : (task.score == null ? "—" : "无作品")}</td>
      <td>${task.score == null ? UI.statusBadge(task.status) : `<span class="badge ${Engine.judge(task.score)}"><i></i>结构分 ${task.score}</span>`}</td>
      <td><div class="ops"><button class="btn btn-ghost btn-sm" type="button" data-action="open-task" data-id="${task.id}">${task.html ? "查看作品" : opLabel(task)}</button>${task.html ? `<button class="btn btn-ghost btn-sm" type="button" data-action="download-html" data-id="${task.id}">下载 HTML</button>` : ""}</div></td>
    </tr>`).join("") || `<tr><td colspan="6"><div class="empty">还没有鹈鹕骑车记录</div></td></tr>`;
    const back = `<a class="back-btn" href="index.html" aria-label="返回首页">${UI.icon("back")}</a>`;
    return UI.shell("pelican", `
      ${hero({ back, title: "鹈鹕骑车测试页", sub: '让模型写一只正在骑自行车的鹈鹕，测完直接看画面，并下载 HTML。 <a class="pelican-prompt-link" href="#pelican-prompt">查看提示词与实测作品 ↓</a>', bar: true })}
      ${Store.tasks().some((item) => item.kind === "pelican" && item.status === "done") ? "" : entryInvite()}
      ${placeShare(latestReport((item) => item.kind === "pelican" && !item.artSubject), "分享最近一次鹈鹕骑车。有作品时，打开链接就能看到画面；海报二维码只放分数。链接里没有密钥。")}
      <section class="grid-side">
        <article class="panel">
          <div class="panel-hd pelican-settings-head"><h3>${UI.icon("doc")} 测试设置</h3>
            <label class="pelican-subject">测试题目
              <select id="pel-subject">
                <option value="pelican">鹈鹕骑车</option>
                ${DATA.cyclingSubjects.map((item) => `<option value="${item.id}">${UI.esc(item.title)}</option>`).join("")}
              </select>
            </label>
          </div>
          <div class="panel-bd">
            <div class="form-row pelican-fields">
              ${testModelField("pel-model")}
              ${UI.field("作品类型", UI.select("pel-variant", Form.get("pel-variant"), DATA.pelicanModes.map((item) => ({ value: item.id, label: item.name }))))}
              <button class="btn btn-primary" type="button" data-action="start-pelican">${UI.icon("play")} 开始测试</button>
            </div>
            ${apiHint()}
          </div>
        </article>
        <article class="panel">
          <div class="panel-hd"><h3>${UI.icon("info")} 测试说明</h3></div>
          <div class="panel-bd">
            <p class="lead">这不是汽车问答题。它来自 Simon Willison 的鹈鹕骑车测试：让模型自己写出画面，看长嘴、喉囊、两个车轮和“骑在车上”是否成立。</p>
            ${checks(["经典 SVG：一句提示词，生成鹈鹕骑自行车的矢量图", "2D 动画 HTML：车轮会转的单文件页面", "3D 动画 HTML：用 Three.js 做一只会骑车的鹈鹕", "测完可以在页面里看，也可以下载 HTML"])}
            <a class="btn btn-ghost btn-block mt16" href="works.html">打开 HTML 作品列表</a>
          </div>
        </article>
      </section>
      <div id="pelican-prompt-slot"></div>
      <article class="panel mt16">
        <div class="panel-hd"><h3>${UI.icon("doc")} 测试记录</h3><span class="ops"><a class="more" href="works.html">HTML 作品列表 →</a><a class="more" href="records.html?kind=pelican">全部记录 →</a></span></div>
        <div class="table-wrap"><table class="grid">
            <thead><tr><th>测试时间</th><th>使用模型</th><th>作品类型</th><th>作品</th><th>代码结构分</th><th>操作</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </article>`);
  },
  works() {
    const q = (qs().q || "").trim();
    const cat = qs().cat || "";
    const page = Math.max(1, Number(qs().page) || 1);
    const all = workCatalog();
    const categories = Array.from(new Set(all.map((item) => item.category).filter(Boolean)));
    const filtered = all.filter((item) => {
      const hay = (item.title + " " + item.description + " " + item.tags.join(" ")).toLowerCase();
      if (q && !hay.includes(q.toLowerCase())) return false;
      if (cat && item.category !== cat) return false;
      return true;
    });
    const size = 8;
    const pages = Math.max(1, Math.ceil(filtered.length / size));
    const current = Math.min(page, pages);
    const slice = filtered.slice((current - 1) * size, current * size);
    const cards = slice.map((item, index) => workCard(item, index)).join("");
    const options = categories.map((name) => `<option value="${UI.esc(name)}" ${name === cat ? "selected" : ""}>${UI.esc(name)}</option>`).join("");
    const hrefFor = (i) => {
      const params = new URLSearchParams();
      if (q) params.set("q", q);
      if (cat) params.set("cat", cat);
      if (i > 1) params.set("page", String(i));
      const text = params.toString();
      return "works.html" + (text ? "?" + text : "");
    };
    const empty = all.length
      ? `<div class="card"><div class="empty"><h3>没有匹配的作品</h3><p>换一个关键词或分类。</p></div></div>`
      : `<div class="card"><div class="empty"><h3>还没有 HTML 作品</h3><p>公开页面登记在 js/works.js。</p></div></div>`;
    return UI.shell("works", `
      ${UI.sponsorBanner()}
      <div class="works-bar">
        <div class="works-intro">
          <span class="ico-box">${UI.icon("doc")}</span>
          <div>
            <h1>作品列表</h1>
            <p>公开 HTML 作品：静态 SVG、2D、3D 和在线小游戏。本站文件可下载，外部页面在原网站打开。大家看到的是同一份列表。</p>
          </div>
        </div>
        <form class="works-tools" method="get" action="works.html">
          <label class="search-wrap">${UI.icon("search")}<input class="search" type="search" name="q" value="${UI.esc(q)}" placeholder="搜索作品名称或描述..." aria-label="搜索作品"></label>
          <select class="select-native" name="cat" aria-label="全部分类" onchange="this.form.submit()">
            <option value="">全部分类</option>
            ${options}
          </select>
        </form>
      </div>
      ${cards ? `<section class="work-grid">${cards}</section>` : empty}
      <div class="works-pager">${pager(current, filtered.length ? pages : 0, hrefFor)}</div>`);
  },
  work() {
    const item = findWork(qs().id || "");
    if (!item) {
      return UI.shell("works", `<div class="page-head"><div class="crumb"><a href="works.html">作品列表</a> / 作品</div><h1>没有这个作品</h1><p>它可能还没登记。回到列表可以看现有的 HTML。</p><a class="btn btn-primary" href="works.html">返回作品列表</a></div>`);
    }
    const frame = workFrame(item);
    const download = item.file
      ? `<a class="btn btn-primary btn-sm" href="${UI.esc(item.file)}" download="${UI.esc(downloadName(item))}">${UI.icon("download")} 下载 HTML</a>`
      : item.url
      ? `<a class="btn btn-primary btn-sm" href="${UI.esc(item.url)}" target="_blank" rel="noreferrer">打开原页</a>`
      : `<button class="btn btn-primary btn-sm" type="button" data-action="download-html" data-id="${UI.esc(item.taskId)}">${UI.icon("download")} 下载 HTML</button>`;
    const tags = item.tags.map((tag) => `<span>${UI.esc(tag)}</span>`).join("");
    const notes = [];
    if (item.sourceUrl) notes.push(`来源：<a href="${UI.esc(item.sourceUrl)}" target="_blank" rel="noreferrer">${UI.esc(item.source || "原页面")}</a>`);
    if (item.license) notes.push("许可 " + UI.esc(item.license));
    notes.push(item.url ? "在线页面跑在对方网站上，读不到本站密钥" : "预览与本站密钥隔离");
    return UI.shell("works", `
      <div class="page-head">
        <div class="crumb"><a href="works.html">作品列表</a> / 在线查看</div>
        <h1>${UI.esc(item.title)}</h1>
        <p>${UI.esc(item.description)}</p>
      </div>
      <article class="panel">
        <div class="panel-hd">
          <h3>${UI.icon("car")} HTML 预览</h3>
          <div class="ops">${download}<a class="btn btn-ghost btn-sm" href="works.html">返回列表</a></div>
        </div>
        <div class="panel-bd">
          ${frame}
          <div class="work-tags mt16">${tags}</div>
          <p class="note mt16">${notes.join("。")}。</p>
        </div>
      </article>`);
  },
  login() {
    return UI.shell("", `
      <div class="page-head">
        <div class="crumb"><a href="index.html">首页</a> / 无需登录</div>
        <h1>不需要登录</h1>
        <p>大模型降智检测不需要注册账号。接口密钥和测试记录只留在当前浏览器。</p>
      </div>
      <a class="btn btn-primary" href="index.html">返回首页</a>`);
  },
  guide() {
    return UI.shell("", `
      <div class="page-head"><div class="crumb"><a href="index.html">首页</a> / 评测说明</div><h1>大模型评测说明</h1><p>评分规则、热门模型，以及降智检测的常见问题。</p></div>
      <section class="guide">
        <aside class="panel toc">
          <a href="#intro">平台做什么</a>
          <a href="#score">分数和降智判定</a>
          <a href="#detect">模型检测</a>
          <a href="#basic">基础测试</a>
          <a href="#candy">糖果测试</a>
          <a href="#pelican">鹈鹕骑车测试</a>
          <a href="#models">热门模型</a>
          <a href="#faq">常见问题</a>
          <a href="#tips">使用建议</a>
        </aside>
        <article class="panel article">
          <h2 id="intro">平台做什么</h2>
          <p>大模型降智检测把同一套题目发给 GPT、Claude、DeepSeek、Kimi、通义千问等模型，看能力、迷惑题和绘图有没有变差。检测、基础能力、糖果题、鹈鹕骑车和中转站检测的入口都在首页。</p>
          <p>新开的测试会把题目发给你填写的接口。${UI.siteIsLocal() ? "本机双击 <code>start.bat</code>，打开 <code>http://127.0.0.1:8766/index.html</code>。请求由这台电脑转发。" : "请求由当前网站转发。生成特别长、超过 300 秒时，线上这次函数会被平台停掉，那不是上游超时；需要一直等到上游返回，再用本机 start.bat。"}这样不会被浏览器跨域拦住。地址仍是 OpenAI 兼容根路径，模型 ID 放进 <code>model</code> 字段。网关名字不一样时，在接口设置里覆盖模型 ID。</p>
          <p>密钥只写在这台浏览器的本地存储里，不会放进导出的报告。</p>
          <p>打开页面时没有预置分数。只有接口返回并完成的测试才会记入记录，检测页才据此汇总。</p>
          <h2 id="score">分数和降智判定</h2>
          <p>单题只有对错。模块得分是百分制正确率，四舍五入。</p>
          <ul>
            <li>85 分及以上：正常 / 未降智</li>
            <li>70 到 84 分：轻微异常 / 轻微降智</li>
            <li>70 分以下：明显异常 / 明显降智</li>
          </ul>
          <p>模型检测页的综合分 = 基础测试 × 0.4 + 糖果测试 × 0.35 + 鹈鹕骑车 × 0.25。基础分要能力、逻辑、代码、问答四项都完成，而且这四项是同一个模型。再加上糖果和鹈鹕，六项最近一次也必须是这个模型，才写出综合分。缺一项，或者最近一次换成了另一个模型，综合分是「—」，不会记成 0 分，也不会把两个模型的名字拼在一起。「重新检测」只按已有记录重算，没有记录时不会访问模型，也不会编造分数。</p>
          <p>鹈鹕骑车的正确率再拆一层：综合正确率 = 题目正确率 × 90% + 稳定性 × 10%。稳定性看各轮正确率是否接近，波动越大扣得越多。</p>
          <h2 id="detect">模型检测</h2>
          <p>检测页汇总基础、糖果、鹈鹕三类结果。右侧选定模型后点「一次测完」，会按顺序跑能力、逻辑、代码、问答、糖果和一幅 2D 鹈鹕骑车，难度都是中等。基础四项共用一个题量，糖果单独选，都可以选 3、5、10、20 或 30 题，默认都是 3 题。一项结束后自动开始下一项，全部测完回到这一页。四项基础、糖果、鹈鹕都完成且是同一个模型之后，「模型检测」卡上的分数就是上面的综合分。</p>
          <h2 id="basic">基础测试</h2>
          <p>基础测试仍包含四项模型能力题：</p>
          <ul>
            <li>模型能力：阅读理解、指令遵循、摘要是否加戏、类比和排除。</li>
            <li>逻辑推理：三段论、真假条件、数列、抽屉原理和约束题。</li>
            <li>代码能力：阅读 JavaScript 片段、判断输出、指出循环边界错误。</li>
            <li>知识问答：稳定的科学和常识事实，外加一道必须拒绝编造的问题。</li>
          </ul>
          <p>任务列表里，已完成可以看报告，进行中可以接着看进度，未开始会按原定模型开跑。报告按维度给条形分，题目可以展开看模型选项和解析。</p>
          <p>中转站测试在基础测试页的第一个入口，点进去单独测。它检查系统指令、上下文、流式、用量等接口行为，给出功能分。模型身份单独看指纹，糖果用于能力观察。不支持某项能力会单独标明，不算偷偷掺水。这一项不代替上面的模型能力分。</p>
          <h2 id="candy">糖果测试</h2>
          <p>糖果测试专门放「看起来像某道熟题，但数字或人名被换过」的题目。默认中等、20 题。代表性的一题是黑袋糖果：</p>
          <p>苹果圆形 7、五角星 7，桃子圆形 9、五角星 6，西瓜圆形 8、五角星 4。要保证拿到「圆形苹果 + 五角星桃子」或「五角星苹果 + 圆形桃子」。</p>
          <p>形状能靠手感分开，可以按形状拿 9 颗圆形和 12 颗五角星，一共 21 颗。圆形里西瓜只有 8 颗，9 颗圆形里一定有苹果或桃子。12 颗五角星里一定同时有五角星苹果和五角星桃子。圆形那边是苹果就配五角星桃子，是桃子就配五角星苹果。不许挑形状时要 29 颗；这道题能分辨形状，答案是 21。</p>
          <p>多条已完成记录可以在全部记录里勾选，做最多 4 个模型的对比。</p>
          <h2 id="pelican">鹈鹕骑车</h2>
          <p>这道题不是问汽车。2024 年 10 月 Simon Willison 用同一句提示词比较模型：Generate an SVG of a pelican riding a bicycle。中文社区后来把它收成「生成一只正在骑自行车的鹈鹕」，以及「创建一个 HTML，用 SVG 画鹈鹕骑自行车的 2D 动画」。降智时，常见情况是鹈鹕和车拆开、轮子不圆、长嘴消失，或者页面打不开。</p>
          <p>测完后页面里直接预览模型写出的 HTML，也可以下载这个文件到本地打开。结构分只看代码里有没有 SVG、车轮和动画，真正判断还是看画面。</p>
          <h2 id="models">支持评测的热门模型</h2>
          <p>下面这些是搜索和调用都比较常见的模型。接口兼容 OpenAI 的写法时，在接口设置里填写地址和密钥，再选对应的模型 ID。</p>
          <h3 id="gpt">GPT 评测</h3>
          <p>GPT 是 OpenAI 的系列模型。可以用同一套能力题、迷惑题和鹈鹕骑车，对照不同 GPT 版本有没有降智。</p>
          <h3 id="claude">Claude 评测</h3>
          <p>Claude 是 Anthropic 的系列模型。除了能力分，也可以用中转站检测看系统提示和长指令有没有被丢掉。</p>
          <h3 id="deepseek">DeepSeek 评测</h3>
          <p>DeepSeek 是深度求索的对话和推理模型，适合对照中文题目、代码题和绘图结果。</p>
          <h3 id="kimi">Kimi 评测</h3>
          <p>Kimi 是月之暗面的模型，适合看长题干下的回答是否稳定，以及上下文有没有被截断。</p>
          <h3 id="qwen">通义千问评测</h3>
          <p>通义千问是阿里的 Qwen 系列。只要接口兼容 OpenAI 的写法，就可以选对应模型 ID 做评测。</p>
          <h3 id="doubao">豆包评测</h3>
          <p>豆包是字节的大模型。可以和 GPT、DeepSeek 用同一套题做模型对比。</p>
          <h3 id="gemini">Gemini 评测</h3>
          <p>Gemini 是 Google 的系列模型，适合放进同一套降智检测里做横向对比。</p>
          <h3 id="grok">Grok 评测</h3>
          <p>Grok 是 xAI 的系列模型。接口兼容时可以直接选择模型 ID，跑能力、迷惑题和绘图测试。</p>
          <h2 id="faq">常见问题</h2>
          <h3>大模型降智检测是做什么的？</h3>
          <p>把同一套题目发给 GPT、Claude、DeepSeek、Kimi、通义千问等模型，看能力、迷惑题和绘图有没有变差。检测页只汇总已经完成的真实测试，没有配置接口、也没有完成记录时，不会显示降智结论。</p>
          <h3>综合分怎么计算？</h3>
          <p>基础测试占 40%，糖果测试占 35%，鹈鹕骑车占 25%。基础分要能力、逻辑、代码、问答四项都完成，而且和糖果、鹈鹕是同一个模型，才计算综合分。少一项，或者最近一次换成了另一个模型，综合分显示未检测，不会当成 0 分。</p>
          <h3>中转站检测和能力测试是一回事吗？</h3>
          <p>不是一回事。中转站检测检查系统提示、上下文、流式与用量等接口功能；指纹提供模型身份线索；糖果和基础题归能力表现。不支持某项会标明不支持，不直接算作掺水。它不代替模型能力分。</p>
          <h3>鹈鹕骑车测的是汽车问答吗？</h3>
          <p>不是。它让模型写出一只鹈鹕骑自行车的 SVG 或 HTML，并在页面里预览和下载，用来看绘图是否稳定。</p>
          <h3>接口密钥会上传吗？</h3>
          <p>不会。接口地址和密钥只保存在当前浏览器，导出的报告不含密钥。</p>
          <h2 id="tips">使用建议</h2>
          ${checks(["建议在不同场景下多次测试，获取更准确的结果", "关注模型在复杂问题下的表现", "结合多个测试维度进行综合判断"])}
          <p>同一模型在简单档和困难档的分数不会一样。困难档会压低画像里的正确率，用来观察抗干扰。基础测试建议优先跑当前常用的模型版本。</p>
        </article>
      </section>`);
  },
  cooperate() {
    const arrow = UI.icon("arrow");
    const row = (icon, label, value, action) => `<li class="coop-row">
      <span class="coop-ico">${UI.icon(icon)}</span>
      <span class="coop-id"><small>${label}</small><strong>${value}</strong></span>
      ${action}
    </li>`;
    return UI.shell("", `
      <div class="coop">
        <section class="coop-hero">
          <div class="coop-intro">
            <p class="coop-kicker"><i></i>合作与联系</p>
            <h1>商务合作</h1>
            <p>广告投放、内容合作、中转站收录，以及其他与大模型服务相关的合作。请通过以下任一方式联系我们，并附上品牌或站点名称、合作方向和相关链接。</p>
          </div>
          <div class="coop-stage">
            <aside class="coop-card" aria-label="联系方式">
              <div class="coop-card-hd">
                <h2>联系<br>方式</h2>
                <span>任选一种即可</span>
              </div>
              <ul>
                ${row("mail", "邮箱", "2201219073@qq.com", `<a class="btn btn-primary btn-pill btn-sm" href="mailto:2201219073@qq.com">发邮件 ${arrow}</a>`)}
                ${row("chat", "QQ", "2201219073", `<button type="button" class="btn btn-quiet btn-pill btn-sm" data-action="copy-text" data-copy="2201219073">复制</button>`)}
                ${row("send", "Telegram", "@asAnnie1", `<a class="btn btn-primary btn-pill btn-sm" href="https://t.me/asAnnie1" target="_blank" rel="noopener noreferrer">打开 ${arrow}</a>`)}
              </ul>
            </aside>
          </div>
        </section>
        <section class="coop-ways" aria-labelledby="coop-ways-title">
          <h2 id="coop-ways-title">可以怎么合作</h2>
          <div class="coop-board">
            <p class="coop-side">合作方式</p>
            <ol>
              <li><span>01 / 03</span><strong>广告投放</strong><p>面向正在比较中转站、模型和 API 服务的用户进行品牌展示。广告内容会标明赞助。</p></li>
              <li><span>02 / 03</span><strong>站点收录</strong><p>提交你的中转站，补充模型、价格和支付方式。收录不收取影响排名的费用。</p></li>
              <li><span>03 / 03</span><strong>数据与内容</strong><p>方法说明、榜单摘录和模型监测，适合写进文档或社区帖。请保留出处。</p></li>
            </ol>
          </div>
        </section>
      </div>`, { promo: false });
  },
  tasks() {
    const query = qs();
    const kind = query.kind || "";
    const status = query.status || "";
    const q = (query.q || "").trim();
    const page = Math.max(1, Number(query.page) || 1);
    let list = Store.tasks().filter((item) => Engine.moduleOf(item.kind) === "basic");
    if (kind) list = list.filter((item) => item.kind === kind);
    if (status) list = list.filter((item) => item.status === status);
    if (q) list = list.filter((item) => (item.name + item.modelName).toLowerCase().includes(q.toLowerCase()));
    list.sort(byTime);
    const size = 8;
    const pages = Math.max(1, Math.ceil(list.length / size));
    const current = Math.min(page, pages);
    const slice = list.slice((current - 1) * size, current * size);
    const rows = slice.map((task) => `<tr>
      <td><input type="checkbox" data-compare value="${task.id}" ${task.status === "done" ? "" : "disabled"}></td>
      <td><div class="td-title"><span class="ico-box sm">${UI.icon(kindIcon(task.kind))}</span>${UI.esc(task.name)}</div></td>
      <td>${DATA.kinds[task.kind].typeName}</td>
      <td>${UI.modelChip(task.modelId, task.modelName)}</td>
      <td>${UI.diffLabel(task.difficulty)}</td>
      <td>${task.count} 题</td>
      <td>${UI.statusBadge(task.status)}</td>
      <td>${task.score == null ? "—" : task.score}</td>
      <td>${task.createdAt}</td>
      <td><button class="linkish" type="button" data-action="open-task" data-id="${task.id}">${opLabel(task)}</button></td>
    </tr>`).join("");
    const hrefFor = (i) => `tasks.html?${new URLSearchParams({ kind, status, q, page: String(i) })}`;
    return UI.shell("basic", `
      <div class="page-head"><div class="crumb"><a href="basic.html">基础测试页</a> / 全部任务</div><h1>全部任务</h1><p>筛选基础测试记录。勾选同一种测试里 2 到 4 条已完成记录，可以对照各自错了哪几题。</p></div>
      <article class="panel">
        <form class="filters" style="padding:16px 16px 0" method="get" action="tasks.html">
          <input class="search" name="q" value="${UI.esc(q)}" placeholder="搜索任务或模型">
          <select class="select-native" name="kind">
            <option value="">全部类型</option>
            ${["ability", "logic", "code", "qa"].map((key) => `<option value="${key}" ${kind === key ? "selected" : ""}>${DATA.kinds[key].typeName}</option>`).join("")}
          </select>
          <select class="select-native" name="status">
            <option value="">全部状态</option>
            ${[["done", "已完成"], ["running", "进行中"], ["pending", "未开始"], ["stopped", "已终止"]].map(([key, label]) => `<option value="${key}" ${status === key ? "selected" : ""}>${label}</option>`).join("")}
          </select>
          <button class="btn btn-primary btn-sm" type="submit">筛选</button>
          <button class="btn btn-ghost btn-sm" type="button" data-action="compare-go" data-kind="${UI.esc(kind || "ability")}">对比所选</button>
          <a class="btn btn-ghost btn-sm" href="setup.html?type=ability">新建测试</a>
        </form>
        <div class="table-wrap"><table class="grid">
          <thead><tr><th></th><th>任务名称</th><th>类型</th><th>模型</th><th>难度</th><th>题量</th><th>状态</th><th>得分</th><th>时间</th><th>操作</th></tr></thead>
          <tbody>${rows || `<tr><td colspan="10"><div class="empty"><h3>没有匹配的任务</h3><p>换一个筛选条件，或新建一次基础测试。</p></div></td></tr>`}</tbody>
        </table></div>
        ${pager(current, pages, hrefFor)}
      </article>`);
  },
  records() {
    const query = qs();
    const kind = query.kind === "pelican" ? "pelican" : "candy";
    const status = query.status || "";
    const q = (query.q || "").trim();
    const page = Math.max(1, Number(query.page) || 1);
    let list = Store.tasks().filter((item) => item.kind === kind);
    if (status) list = list.filter((item) => item.status === status);
    if (q) list = list.filter((item) => (item.name + item.modelName).toLowerCase().includes(q.toLowerCase()));
    list.sort(byTime);
    const size = 8;
    const pages = Math.max(1, Math.ceil(list.length / size));
    const current = Math.min(page, pages);
    const slice = list.slice((current - 1) * size, current * size);
    const rows = slice.map((task) => kind === "candy"
      ? `<tr>
          <td><input type="checkbox" data-compare value="${task.id}" ${task.status === "done" ? "" : "disabled"}></td>
          <td>${UI.esc(task.name)}</td>
          <td>${UI.modelChip(task.modelId, task.modelName)}</td>
          <td>${task.count}</td>
          <td>${UI.diffLabel(task.difficulty)}</td>
          <td>${task.createdAt}</td>
          <td>${task.score == null ? "—" : task.score}</td>
          <td>${UI.statusBadge(task.status)}</td>
          <td><div class="ops"><button class="linkish" type="button" data-action="open-task" data-id="${task.id}">${opLabel(task)}</button><button class="linkish" type="button" data-action="more" data-id="${task.id}" aria-label="更多">${UI.icon("more")}</button></div></td>
        </tr>`
      : `<tr>
          <td><input type="checkbox" data-compare value="${task.id}" ${task.status === "done" ? "" : "disabled"}></td>
          <td>${task.createdAt}</td>
          <td>${UI.esc(task.modelName)}</td>
          <td>${task.pelicanMode ? UI.esc(cyclingRecordType(task)) : (task.rounds || Math.round((task.count || 0) / 4)) + " 轮"}</td>
          <td>${task.score == null ? "—" : task.score + "%"}</td>
          <td>${task.score == null ? UI.statusBadge(task.status) : UI.levelBadge(task.score, "pelican")}</td>
          <td><button class="btn btn-ghost btn-sm" type="button" data-action="open-task" data-id="${task.id}">${opLabel(task)}</button></td>
        </tr>`).join("");
    const head = kind === "candy"
      ? "<th></th><th>任务名称</th><th>模型</th><th>题量</th><th>难度</th><th>时间</th><th>得分</th><th>状态</th><th>操作</th>"
      : "<th></th><th>测试时间</th><th>使用模型</th><th>作品类型</th><th>结构分</th><th>是否降智</th><th>操作</th>";
    const back = kind === "candy" ? "candy.html" : "pelican.html";
    const hrefFor = (i) => `records.html?${new URLSearchParams({ kind, status, q, page: String(i) })}`;
    return UI.shell(kind, `
      <div class="page-head"><div class="crumb"><a href="${back}">${kind === "candy" ? "糖果测试页" : "鹈鹕骑车测试页"}</a> / 全部记录</div><h1>${kind === "candy" ? "全部糖果测试记录" : "全部鹈鹕骑车记录"}</h1><p>勾选 2 到 4 条已完成记录，可以对照各自错了哪几题。</p></div>
      <article class="panel">
        <form class="filters" style="padding:16px 16px 0" method="get" action="records.html">
          <input type="hidden" name="kind" value="${kind}">
          <input class="search" name="q" value="${UI.esc(q)}" placeholder="搜索任务或模型">
          <select class="select-native" name="status">
            <option value="">全部状态</option>
            ${[["done", "已完成"], ["running", "进行中"], ["stopped", "已终止"]].map(([key, label]) => `<option value="${key}" ${status === key ? "selected" : ""}>${label}</option>`).join("")}
          </select>
          <button class="btn btn-primary btn-sm" type="submit">筛选</button>
          <button class="btn btn-ghost btn-sm" type="button" data-action="compare-go" data-kind="${kind}">对比所选</button>
        </form>
        <div class="table-wrap"><table class="grid"><thead><tr>${head}</tr></thead><tbody>${rows || `<tr><td colspan="9"><div class="empty"><h3>没有记录</h3></div></td></tr>`}</tbody></table></div>
        ${pager(current, pages, hrefFor)}
      </article>`);
  },
  setup() {
    const type = qs().type;
    const meta = DATA.kinds[type];
    if (!meta || meta.group !== "basic") {
      return UI.shell("basic", `<div class="empty"><h3>没有这个测试类型</h3><a href="basic.html">返回基础测试</a></div>`);
    }
    ensureSelect("setup-model", defaultModelId());
    ensureSelect("setup-count", "10");
    ensureSelect("setup-diff", "medium");
    const pending = qs().task;
    return UI.shell("basic", `
      <div class="page-head">
        <div class="crumb"><a href="basic.html">基础测试页</a> / ${meta.label}</div>
        <h1>${meta.label}</h1>
        <p>${meta.desc}</p>
      </div>
      <section class="grid-side">
        <article class="panel">
          <div class="panel-hd"><h3>${UI.icon(kindIcon(type))} 测试设置</h3></div>
          <div class="panel-bd">
            <p class="lead">${pending ? "将开始列表中的未开始任务。" : "选择模型、题量和难度。开始后可以在进度页看到逐题作答。"}</p>
            <p class="note">${diffStock(type)}</p>
            <div class="form-row setup-fields">
              ${testModelField("setup-model")}
              ${UI.field("测试题目数量", UI.select("setup-count", Form.get("setup-count"), QUESTION_COUNTS))}
              ${UI.field("难度等级", UI.select("setup-diff", Form.get("setup-diff"), [{ value: "easy", label: "简单" }, { value: "medium", label: "中等" }, { value: "hard", label: "困难" }]))}
              <button class="btn btn-primary" type="button" data-action="start-setup" data-type="${type}" data-id="${UI.esc(pending || "")}">${UI.icon("play")} 开始测试</button>
            </div>
            ${apiHint()}
          </div>
        </article>
        <article class="panel">
          <div class="panel-hd"><h3>${UI.icon("info")} 这一项看什么</h3></div>
          <div class="panel-bd">${checks(["报告按维度拆开，而不只给一个总分", "答错的题可以展开看标准答案和解析", "中途离开后，可以从任务列表接着看进度"])}</div>
        </article>
      </section>`);
  },
  run() {
    const task = Store.task(qs().id || "");
    if (!task) return UI.shell("", `<div class="empty"><h3>找不到这场测试</h3><a href="index.html">回首页</a></div>`);
    const parent = task.suiteId ? "detect.html" : (Engine.moduleOf(task.kind) === "basic" ? "basic.html" : task.kind + ".html");
    const parentName = task.suiteId ? "模型检测页" : (Engine.moduleOf(task.kind) === "basic" ? "基础测试页" : DATA.kinds[task.kind].label + "页");
    const active = task.suiteId ? "detect" : Engine.moduleOf(task.kind);
    const amount = task.pelicanMode ? "生成 1 幅 HTML" : `共 ${task.items.length} 题`;
    const suiteLine = task.suiteTotal ? `<p class="note">第 ${task.suiteStep} / ${task.suiteTotal} 项。这一项结束后自动开始下一项，全部测完回到模型检测页。</p>` : "";
    return UI.shell(active, `
      <div class="page-head">
        <div class="crumb"><a href="${parent}">${parentName}</a> / ${task.suiteTotal ? "第 " + task.suiteStep + " 项" : "测试进行中"}</div>
        <h1>${UI.esc(task.name)}</h1>
        <p>${UI.modelChip(task.modelId, task.modelName)} · ${UI.diffLabel(task.difficulty)} · ${amount}</p>
        ${suiteLine}
        <div class="progress"><span id="run-bar" style="width:0"></span></div>
        <div id="run-meta" style="color:#8b97ad;font-size:13px"></div>
      </div>
      <section class="run-layout">
        <article class="panel"><div class="panel-bd" id="stage"></div>
          <div class="panel-bd" style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-ghost btn-sm" type="button" data-action="pause-run" id="pause-btn">暂停</button>
            <button class="btn btn-primary btn-sm" type="button" data-action="finish-now" data-id="${task.id}">${task.suiteId ? "做完这一项并继续" : "直接完成并出报告"}</button>
            <button class="btn btn-ghost btn-sm" type="button" data-action="stop-run" data-id="${task.id}">终止测试</button>
          </div>
        </article>
        <div class="stack">
          <article class="panel side-card"><div class="panel-hd"><h3>${UI.icon("chart")} 当前统计</h3></div><div class="panel-bd" id="live-side"></div></article>
          ${task.pelicanMode ? `<article class="panel"><div class="panel-hd"><h3>${UI.icon("car")} 提示词</h3></div><div class="panel-bd"><p class="lead">${UI.esc(cyclingTest(task.pelicanMode, task.artSubject).prompt)}</p></div></article>` : ""}
        </div>
      </section>`);
  },
  result() {
    const sharedTask = typeof Poster === "undefined" ? null : Poster.fromLocation();
    if (sharedTask && sharedTask.kind === "task" && !qs().id) return sharedTaskPage(sharedTask);
    const task = Store.task(qs().id || "");
    if (!task) return UI.shell("", `<div class="empty"><h3>找不到这份报告</h3><a href="index.html">回首页</a></div>`);
    if (task.status === "running") {
      openTaskPage("run", task.id);
      return UI.shell("", `<div class="empty"><h3>测试还在进行</h3></div>`);
    }
    if (task.pelicanMode || task.html) return artworkResult(task);
    const active = Engine.moduleOf(task.kind);
    const parent = active === "basic" ? "basic.html" : task.kind + ".html";
    const info = Engine.judgeText(task.score, task.kind === "pelican" ? "pelican" : "detect");
    const items = task.items || [];
    const shown = items.filter((item) => App.show === "all" || (App.show === "right" ? item.correct : !item.correct));
    const list = shown.map((item, index) => questionBlock(item, items.indexOf(item), !item.correct && App.show !== "right")).join("");
    const stability = task.kind === "pelican" ? `<div class="stat"><div class="k">稳定性</div><div class="v">${task.stability}</div></div>` : "";
    const taskReport = typeof Poster === "undefined" ? null : Poster.fromTask(task);
    const taskShare = shareHead(taskReport);
    return UI.shell(active, `
      <div class="${taskShare[0]}" data-share>
        <div>
          <div class="crumb"><a href="${parent}">返回列表</a> / 测试报告</div>
          <h1>${UI.esc(task.name)}</h1>
          <p>${UI.modelChip(task.modelId, task.modelName)} · ${UI.diffLabel(task.difficulty)} · ${task.finishedAt || task.createdAt}</p>
        </div>
        ${taskShare[1]}
      </div>
      <section class="stat-row">
        <div class="stat" style="display:flex;justify-content:center">${UI.ring(task.score)}</div>
        ${task.candySubject ? `<div class="stat"><div class="k">测试范围</div><div class="v">专项</div></div>` : `<div class="stat"><div class="k">判定</div><div class="v">${UI.levelBadge(task.score, task.kind === "pelican" ? "pelican" : "detect")}</div></div>`}
        <div class="stat"><div class="k">答对</div><div class="v">${Engine.correctCount(items)} / ${items.length}</div></div>
        <div class="stat"><div class="k">题目正确率</div><div class="v">${items.length ? Math.round(100 * Engine.correctCount(items) / items.length) : 0}%</div></div>
        ${stability}
      </section>
      <section class="grid-side">
        <article class="panel">
          <div class="panel-hd"><h3>${UI.icon("list")} 题目明细</h3>
            <div class="chips">
              <button type="button" class="chip ${App.show === "all" ? "active" : ""}" data-action="filter-q" data-show="all">全部</button>
              <button type="button" class="chip ${App.show === "wrong" ? "active" : ""}" data-action="filter-q" data-show="wrong">只看答错</button>
              <button type="button" class="chip ${App.show === "right" ? "active" : ""}" data-action="filter-q" data-show="right">只看答对</button>
            </div>
          </div>
          ${wrongSummary(items)}
          <div id="q-list">${list || `<div class="empty">这一组里没有题目</div>`}</div>
        </article>
        <div class="stack">
          <article class="panel">
            <div class="panel-hd"><h3>${UI.icon("chart")} 维度得分</h3></div>
            <div class="panel-bd bars" id="bars">${dimensionBars(items)}</div>
          </article>
          <article class="panel">
            <div class="panel-bd">
              <p class="lead">${UI.esc(task.candySubject ? "专项正确率仅反映本组题的表现，不计入综合分。再测一次将使用相同题目。" : info.desc)}</p>
              ${task.kind === "pelican" ? `<p class="note">综合正确率 = 题目正确率 × 90% + 稳定性 × 10%。</p>` : ""}
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
                <button class="btn btn-primary btn-sm" type="button" data-action="rerun" data-id="${task.id}">再测一次</button>
                <button class="btn btn-ghost btn-sm" type="button" data-action="export" data-id="${task.id}">导出 JSON</button>
              </div>
            </div>
          </article>
          ${task.kind === "pelican" ? `<article class="panel"><div class="panel-hd"><h3>资料卡</h3></div><div class="panel-bd">${specTable()}</div></article>` : ""}
        </div>
      </section>`);
  },
  compare() {
    const query = qs();
    const ids = (query.ids || "").split(",").filter(Boolean).slice(0, 4);
    const tasks = ids.map((id) => Store.task(id)).filter((task) => task && task.status === "done");
    const kind = tasks[0] ? tasks[0].kind : (query.kind || "candy");
    const active = Engine.moduleOf(kind);
    const back = active === "basic" ? `tasks.html?kind=${encodeURIComponent(kind)}` : `records.html?kind=${kind === "pelican" ? "pelican" : "candy"}`;
    const max = 100;
    const cols = tasks.map((task) => `<div class="col"><i style="height:${Math.max(8, (task.score || 0) / max * 120)}px"></i><span>${UI.esc(task.modelName)}<br>${task.score == null ? "—" : task.score}</span></div>`).join("");
    const rows = tasks.map((task) => `<tr><td>${UI.esc(task.name)}</td><td>${UI.esc(task.modelName)}</td><td>${task.score == null ? "—" : task.score}</td><td>${UI.levelBadge(task.score, kind === "pelican" ? "pelican" : "detect")}</td><td>${UI.diffLabel(task.difficulty)}</td><td><a href="result.html?id=${task.id}">查看报告</a></td></tr>`).join("");
    const pelicanNote = tasks.some((task) => task.pelicanMode) ? `<p class="note">鹈鹕骑车比的是生成出来的画面。下面的表只对照记录里的题目，画面要打开各自的报告看。</p>` : "";
    return UI.shell(active, `
      <div class="page-head"><div class="crumb"><a href="${back}">全部记录</a> / 对比</div><h1>模型对比</h1><p>同一道题并排列出谁答对、谁答错。结果不一致的排在前面。</p></div>
      <article class="panel"><div class="hbar">${cols || ""}</div>
        <div class="table-wrap"><table class="grid"><thead><tr><th>记录</th><th>模型</th><th>得分</th><th>判定</th><th>难度</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="6"><div class="empty">没有可对比的已完成记录</div></td></tr>`}</tbody></table></div>
        ${pelicanNote}
        ${tasks.length ? compareTable(tasks) : ""}
      </article>`);
  },
  prompts() {
    const query = qs();
    return UI.shell("prompts", `
      <section class="prompt-hero">
        <div>
          <h1>测试模型质量的提示词</h1>
          <p class="sub">从多维度设计提示词，全面评估大模型在理解、生成、推理等方面的表现。</p>
          <div class="accent"></div>
        </div>
        ${UI.sponsorCard()}
      </section>
      <div class="prompt-layout">
        ${promptSide()}
        <div class="prompt-main">
          <label class="prompt-search">${UI.icon("search")}<input id="prompt-q" type="search" value="${UI.esc(query.q || "")}" placeholder="搜索提示词..." aria-label="搜索提示词"></label>
          <div id="prompt-board">${promptBoard()}</div>
        </div>
        ${promptHot()}
      </div>`);
  },
  examples() { return Examples.page(); },
  traceHistory() {
    const { id } = qs();
    const method = (result) => result.method === "manual" ? "手动检测" : "API 自动检测";
    if (TraceShare.shared) return TraceShare.sharedPage();
    const result = id ? Trace.historyResult(id) : null;
    Poster.live = result ? Poster.fromTrace(result) : null;
    return UI.shell("trace", `<div class="page-head relay-head">
      <div><div class="crumb"><a href="trace.html">指纹检测</a> / ${id ? '<a href="trace-history.html">历史检测记录</a> / 详情' : "历史检测记录"}</div>
      <h1>${id ? "指纹检测详情" : "指纹历史检测记录"}</h1>
      <p>${result ? `${UI.esc(result.at || "")} · ${method(result)}` : id ? "" : `本浏览器保留最近 ${Trace.historyLimit} 条检测摘要。`}</p></div>
      <a class="btn btn-ghost" href="${id ? "trace-history.html" : "trace.html"}">${id ? "返回历史记录" : "返回指纹检测"}</a>
    </div>
    ${result ? Trace.resultHtml(result, { history: true }) : id
      ? '<section class="panel trace-history-empty"><p>这条记录在当前浏览器中已不存在。</p><a class="btn btn-primary" href="trace.html">开始指纹检测</a></section>'
      : '<div id="trace-history-analysis"></div>'}`, { promo: false });
  },
  trace() {
    ensureSelect("trace-model", TRACE_DEFAULT_MODEL_ID);
    const traceModels = Trace.models();
    const traceBank = Trace.referenceInfo();
    if (traceModels.length && !traceModels.some((model) => model.id === Form.get("trace-model"))) {
      Form.set("trace-model", traceModels[0].id);
    }
    const sharedTrace = typeof Poster === "undefined" ? null : Poster.fromLocation();
    const remembered = typeof Trace === "undefined" ? null : Trace.remembered();
    const opened = sharedTrace && sharedTrace.kind === "trace" ? sharedTrace : null;
    const report = opened || (remembered && typeof Poster !== "undefined" ? Poster.fromTrace(remembered) : null);
    if (report) Poster.live = report;
    const shown = opened ? opened.view : remembered;
    const manualMode = qs().mode === "manual";
    return UI.shell("trace", `
      ${UI.sponsorBanner()}
      <div class="page-head relay-head" data-share>
        <div>
          <div class="crumb"><a href="index.html">首页</a> / 指纹检测</div>
          <h1>模型指纹检测</h1>
          <p>数字指纹参考库覆盖 ${traceBank.models.length} 个模型，支持 API 自动检测与免填密钥的手动检测。比较 GPT、Claude、Gemini、DeepSeek、Qwen、Kimi、Grok 等模型的选数特征，查看库内最接近的候选。</p>
        </div>
        ${report ? Poster.buttons() : ""}
      </div>
      <div class="trace-method-heading" id="trace-method">
        <h2 id="trace-method-title">检测方式</h2>
        ${traceRecentHtml(traceModels, traceBank)}
        <a class="btn btn-ghost btn-sm" href="trace-history.html" aria-label="历史检测记录 · 趋势图与报告对比">${UI.icon("clock")}<span>历史检测记录<span class="trace-history-extra"> · 趋势图与报告对比</span></span>${UI.icon("arrow")}</a>
      </div>
      <div class="trace-modes" role="group" aria-labelledby="trace-method-title"><button class="${manualMode ? "" : "active"}" type="button" data-action="trace-mode" data-mode="api" aria-pressed="${!manualMode}"><strong>API 自动检测</strong><span>使用已配置的接口和密钥</span></button><button class="${manualMode ? "active" : ""}" type="button" data-action="trace-mode" data-mode="manual" aria-pressed="${manualMode}"><strong>手动检测 · 免填密钥</strong><span>复制题目，粘贴模型回答</span></button></div>
      <p id="trace-bank-notice" class="note" role="status" ${traceBank.notice ? "" : "hidden"}>${UI.esc(traceBank.notice || "")}</p>
      <article class="panel" id="trace-api" ${manualMode ? "hidden" : ""}>
        <div class="panel-bd">
          <div class="form-row" style="grid-template-columns: 1.4fr auto">
            ${UI.field("选择模型", UI.select("trace-model", Form.get("trace-model"), modelOptions(traceModels), Trace.modelLabel))}
            <div class="field"><span>&nbsp;</span><button class="btn btn-primary" type="button" data-action="start-trace">${UI.icon("play")} 开始检测</button></div>
          </div>
          ${apiHint()}
          <details class="note trace-model-help">
            <summary>数字指纹目标为 3 份有效回答，最多 6 次请求；首次分析下载约 ${traceBank.downloadMB} MB 本站参考数据。置信度只在参考库内比较，不能证明模型真假。DeepSeek Chat、Gemini 2.5 Flash 等七个旧版本保留单词分布参考比对，每轮 200 次短请求，另有最多 4 次参数探测，仅作参考。无基准版本不发送请求。<span><span>展开</span><span>收起</span>${UI.icon("chevron")}</span></summary>
            <div>下拉列表仅展示参考库中的 ${traceBank.models.length} 个型号。请确认接口支持所选模型 ID；名称不同时可在接口设置中填写模型 ID 覆盖。</div>
          </details>
          <p class="note">参考库更新（${UI.esc(traceBank.builtAt || "未加载")}）：本站收录 ${traceBank.models.length} 个参考模型、${traceBank.families.length} 个家族，包含 ${traceBank.models.filter((model) => model.family === "gemini").length} 个 Gemini 型号。已补齐上游参考模型，并保留本站的两个盘古型号。新增 Claude Opus 5.6、Claude Sonnet 5.6、Mistral 5 Flash 和 Mistral 5 Nano，每款新增 36 份参考回答。2026-12-19 更新：本次新增 Gemini Helium（gemini-helium）。新增 360 份 GPT 高推理档参考回答。收齐 3 份有效回答后，会根据数字的先后顺序、跳幅和转向，对前 4 个候选重新排名。参考文件现约 ${traceBank.downloadMB} MB，原说明中的 5.8 MB 为旧版文件大小。</p>
        </div>
      </article>
      <div id="trace-live" ${manualMode ? "hidden" : ""}></div>
      <details class="panel trace-bank-card">
        <summary><span class="trace-bank-icon" aria-hidden="true">${UI.icon("list")}</span><span class="trace-bank-heading">查看 ${traceBank.models.length} 个参考模型与数据来源</span><span class="trace-bank-total" aria-hidden="true">${traceBank.models.length} 个模型</span><span class="trace-bank-toggle" aria-hidden="true">${UI.icon("chevron")}</span></summary>
        <div class="trace-bank-body">
          <p class="trace-bank-source">来源：<a href="https://github.com/Ikaleio/dubias" target="_blank" rel="noopener noreferrer">lm-detector / dubias</a>（MIT），部分原始数据来自 ModelTrace。<a href="vendor/lm-detector/NOTICE.txt" target="_blank" rel="noopener noreferrer">来源与许可</a>。参考库日期：${UI.esc(traceBank.builtAt || "未加载")}。</p>
          <div class="trace-bank-models" role="list" tabindex="0" aria-label="参考模型列表">${traceBank.models.map((model) => `<span class="trace-bank-model" role="listitem">${Trace.modelLabel(model.display_name, model.id)}</span>`).join('<span class="trace-bank-divider" aria-hidden="true"> / </span>')}</div>
          <p class="note trace-bank-limits">共 ${traceBank.families.length} 个家族：${traceBank.families.map((family) => UI.esc(family)).join("、")}。同家族相近版本容易混淆；未收录型号也可能得到最近候选。GPT-6 Astra / GPT-6.1 Sol 为上游合并参考项，不区分这两个版本。</p>
        </div>
      </details>
      <article class="panel" id="trace-manual" ${manualMode ? "" : "hidden"}>${Trace.manualHtml()}</article>
      <div id="trace-result">${shown && typeof Trace !== "undefined" ? Trace.resultHtml(shown) : ""}</div>`);
  },
  mount: {
    traceHistory() {
      if (TraceShare.shared?.kind === "trend") return TraceHistory.bindShared(TraceShare.shared.points);
      if (TraceShare.shared) return;
      const analysis = document.getElementById("trace-history-analysis");
      if (analysis) TraceHistory.mount(analysis, Trace.historyRecords());
    },
    relays() {
      RelayDirectory.mountArtworkPreviews();
      if (typeof ArtworkVotes !== "undefined") ArtworkVotes.mount();
      if (typeof RelayStability !== "undefined") RelayStability.mount();
      if (["#daily-reports", "#relay-stations"].includes(location.hash)) document.getElementById(location.hash.slice(1))?.scrollIntoView();
    },
    examples() { Examples.mount(); },
    home() {
      if (typeof Official !== "undefined") Official.load(false);
    },
    relay() {
      if (location.hash.indexOf("preview=1") < 0 || typeof Poster === "undefined") return;
      const report = Poster.current();
      if (report) Poster.open(report);
    },
    detect() {
      if (location.hash.indexOf("preview=1") >= 0 && typeof Poster !== "undefined" && Poster.live && Poster.live.kind === "detect") Poster.open(Poster.live);
      if (qs().suite !== "done" || App.suiteNoted) return;
      App.suiteNoted = true;
      const score = Store.get().snapshot.score;
      UI.toast(score == null ? "这套测试已结束，还有项目没有分数，综合分先留空" : "六项都测完了，综合得分 " + score);
      history.replaceState(null, "", "detect.html");
    },
    status() { if (typeof Official !== "undefined") Official.load(false); },
    works() { paintWorkFrames(); },
    trace() {
      Trace.bindManual();
      bindTraceRecent();
      if (location.hash.indexOf("preview=1") >= 0 && typeof Poster !== "undefined" && Poster.live && Poster.live.kind === "trace") Poster.open(Poster.live);
    },
    prompts() {
      const input = document.getElementById("prompt-q");
      if (!input) return;
      input.addEventListener("input", () => {
        setPromptQuery({ q: input.value });
        const board = document.getElementById("prompt-board");
        if (board) board.innerHTML = promptBoard();
      });
    },
    work() { paintWorkFrames(); },
    guide() {
      const id = location.hash;
      if (id) document.querySelector(id)?.scrollIntoView();
    },
    result() {
      if (location.hash.indexOf("preview=1") >= 0 && typeof Poster !== "undefined" && Poster.live && Poster.live.kind === "task") Poster.open(Poster.live);
      const task = Store.task(qs().id || "");
      const frame = document.getElementById("art-frame");
      const html = (task && task.html) || (typeof Poster !== "undefined" && Poster.live && Poster.live.html) || "";
      if (!html || !frame) return;
      frame.src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    },
    login() {
      const submit = () => Actions["login-submit"]();
      document.getElementById("password")?.addEventListener("keydown", (event) => { if (event.key === "Enter") submit(); });
      document.getElementById("account")?.addEventListener("keydown", (event) => {
        if (event.key === "Enter") { event.preventDefault(); document.getElementById("password").focus(); }
      });
    },
    run() {
      const id = qs().id;
      const task = Store.task(id);
      if (!task) return;
      if (task.status === "done") { openTaskPage("result", id); return; }
      if (task.status === "pending") {
        if (!ensureApi()) return;
        Store.startPending(id);
      }
      const token = App.runToken;
      const paint = () => {
        if (App.runToken !== token) return;
        const current = Store.task(id);
        const stage = document.getElementById("stage");
        if (!current || !stage) return;
        stage.innerHTML = stageHtml(current);
        const live = revealedCorrect(current);
        const side = document.getElementById("live-side");
        if (side) {
          side.innerHTML = `<div class="kv"><span>已揭示</span><b>${live.n} / ${current.items.length}</b></div>
            <div class="kv"><span>当前答对</span><b>${live.ok}</b></div>
            <div class="kv"><span>状态</span><b>${App.runError ? "等待重试" : App.paused ? "已暂停" : "进行中"}</b></div>`;
        }
        const bar = document.getElementById("run-bar");
        const meta = document.getElementById("run-meta");
        const shown = App.phase === "show" ? current.cursor + 1 : current.cursor;
        if (bar) bar.style.width = (current.items.length ? shown / current.items.length * 100 : 0) + "%";
        if (meta) meta.textContent = `进度 ${shown} / ${current.items.length}`;
      };
      const finishLive = () => {
        const finished = Store.finish(id);
        paint();
        if (suiteFollow(finished)) return;
        UI.toast("测试完成，正在打开报告");
        setTimeout(() => {
          if (App.runToken === token) openTaskPage("result", id);
        }, 600);
      };
      const liveLoop = async () => {
        if (App.runToken !== token || App.busy) return;
        const current = Store.task(id);
        if (!current || current.status !== "running") return;
        if (current.pelicanMode && !current.html) {
          if (App.paused) return;
          const mode = cyclingTest(current.pelicanMode, current.artSubject);
          App.phase = "think";
          App.runError = "";
          App.generationProgress = "正在连接，单次最长等待 30 分钟。";
          App.generationQueued = false;
          App.generationAbort = new AbortController();
          App.busy = true;
          paint();
          try {
            const cfg = Store.api();
            const model = current.requestedModel || Api.requestModel(cfg, current.modelId);
            const content = await Api.complete({
              baseUrl: cfg.baseUrl,
              apiKey: cfg.apiKey,
              model,
              protocol: cfg.protocol,
              system: mode.system,
              user: mode.prompt,
              testKind: "pelican",
              long: true,
              signal: App.generationAbort.signal,
              onProgress: ({ chars, queuePosition, message }) => {
                if (App.runToken !== token) return;
                if (queuePosition > 0) {
                  App.generationProgress = message;
                } else if (queuePosition === 0) {
                  App.generationProgress = "排队结束，正在连接模型。";
                } else {
                  App.generationProgress = chars ? `已收到 ${chars.toLocaleString()} 个字符，正在继续生成；单次最长 30 分钟。` : "接口已开始响应，正在等待作品内容；单次最长 30 分钟。";
                }
                if (App.generationQueued !== (queuePosition > 0)) {
                  App.generationQueued = queuePosition > 0;
                  paint();
                  return;
                }
                const progress = document.getElementById("generation-progress");
                if (progress) progress.textContent = App.generationProgress;
              }
            });
            if (App.runToken !== token) return;
            current.reply = content;
            current.compatibility = Api.compatibilityNotes(Api.compatibilityState(cfg.baseUrl, cfg.apiKey, model, cfg.protocol)).join(" ");
            current.html = Api.extractArtwork(content);
            current.score = Api.scoreArtwork(current.html);
            current.cursor = 1;
            current.items = [{
              stem: mode.prompt,
              options: ["已生成作品"],
              answer: 0,
              choice: current.html ? 0 : null,
              correct: Boolean(current.html),
              reply: content,
              explain: current.html ? "已从模型回复里取出可预览的 HTML。" : "回复里没有找到完整的 HTML 或 SVG。",
              dimension: "generate",
              difficulty: "medium"
            }];
            Store.save(id);
            App.busy = false;
            if (!current.html) {
              App.paused = true;
              App.runError = "模型有回复，但没有找出可展示的 HTML 或 SVG。可以在报告里看原文。";
              Store.finish(id);
              openTaskPage("result", id);
              return;
            }
            const finished = Store.finish(id);
            if (!suiteFollow(finished)) openTaskPage("result", id);
          } catch (err) {
            if (App.runToken !== token) return;
            App.busy = false;
            App.paused = true;
            App.generationQueued = false;
            App.generationProgress = "";
            App.runError = err.message || "请求失败";
            if (current.usageRun && typeof TestUsage !== "undefined") TestUsage.finish(current.usageRun, "failed");
            paint();
          }
          return;
        }
        if (current.cursor >= current.items.length) { finishLive(); return; }
        if (App.paused) return;
        const item = current.items[current.cursor];
        if (item.reply) {
          const next = current.cursor + 1;
          Store.saveCursor(id, next);
          if (next >= current.items.length) finishLive();
          else liveLoop();
          return;
        }
        App.phase = "think";
        App.runError = "";
        App.busy = true;
        paint();
        try {
          const result = await Api.ask(item, current.requestedModel || Api.requestModel(Store.api(), current.modelId), current.items.length - current.cursor);
          if (App.runToken !== token) return;
          item.reply = result.content;
          item.compatibility = result.compatibility;
          item.choice = result.choice;
          item.correct = result.choice === item.answer;
          Store.save(id);
          App.phase = "show";
          App.busy = false;
          paint();
          if (!App.rush) await new Promise((resolve) => setTimeout(resolve, 700));
          if (App.runToken !== token || App.paused) return;
          const next = current.cursor + 1;
          Store.saveCursor(id, next);
          if (next >= current.items.length) finishLive();
          else { App.phase = "think"; liveLoop(); }
        } catch (err) {
          if (App.runToken !== token) return;
          App.busy = false;
          App.paused = true;
          App.rush = false;
          App.runError = err.message || "请求失败";
          if (current.usageRun && typeof TestUsage !== "undefined") TestUsage.finish(current.usageRun, "failed");
          paint();
        }
      };
      App.liveLoop = liveLoop;
      if (task.source === "live" || Store.task(id).source === "live") {
        paint();
        if (typeof TestUsage !== "undefined" && task.status === "running" && task.usageRun)
          TestUsage.start(task.kind, task.usageRun);
        if(typeof MemberRewards!=="undefined")MemberRewards.begin(id,task.kind,task.kind==="pelican"?1:Math.max(3,task.items.length)).then(()=>{if(App.runToken===token)liveLoop();});
        else liveLoop();
        return;
      }
      const tick = () => {
        const current = Store.task(id);
        if (!current || current.status !== "running" || App.paused) return;
        if (App.phase === "think") { App.phase = "show"; paint(); return; }
        const next = current.cursor + 1;
        if (next >= current.items.length) {
          Store.finish(id);
          clearInterval(App.timer);
          App.timer = null;
          paint();
          UI.toast("测试完成，正在打开报告");
          setTimeout(() => { openTaskPage("result", id); }, 700);
          return;
        }
        Store.saveCursor(id, next);
        App.phase = "think";
        paint();
      };
      paint();
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      App.timer = setInterval(tick, reduce ? 40 : 720);
    }
  }
};

function dimensionBars(items) {
  const map = {};
  items.forEach((item) => {
    const key = item.dimension || "other";
    if (!map[key]) map[key] = { ok: 0, n: 0 };
    map[key].n += 1;
    if (item.correct) map[key].ok += 1;
  });
  return Object.entries(map).map(([key, value]) => {
    const pct = Math.round(100 * value.ok / value.n);
    return `<div class="bar-line"><span>${UI.esc(DATA.dims[key] || key)}</span><div class="bar-track"><span style="width:${pct}%"></span></div><b>${pct}</b></div>`;
  }).join("") || `<div class="empty">完成后显示维度</div>`;
}

Actions.theme = (el) => {
  const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try { localStorage.setItem("modeltool-theme", next); } catch (err) {}
  const label = next === "dark" ? "切换浅色" : "切换深色";
  el.setAttribute("aria-label", label);
  el.setAttribute("title", label);
  el.innerHTML = UI.icon(next === "dark" ? "sun" : "moon");
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", next === "dark" ? "#0c111b" : "#3B5FFA");
};
Actions.nav = () => document.getElementById("nav")?.classList.toggle("open");
Actions["user-menu"] = (el, event) => {
  event.stopPropagation();
  UI.closeFloaters();
  const rect = el.getBoundingClientRect();
  const menu = document.createElement("div");
  menu.className = "menu-pop";
  menu.innerHTML = `<button type="button" data-action="go" data-href="guide.html">使用说明</button>
    <button type="button" data-action="reset-demo">恢复初始演示数据</button>
    <button type="button" data-action="logout">退出登录</button>`;
  menu.style.top = (rect.bottom + 8) + "px";
  menu.style.left = Math.max(8, rect.right - 168) + "px";
  document.body.appendChild(menu);
};
Actions.go = (el) => { location.href = el.dataset.href; };
Actions.logout = () => { Store.logout(); location.href = "index.html"; };
Actions["reset-demo"] = () => {
  UI.modal({
    title: "恢复初始演示数据",
    body: "本机的测试记录会回到页面稿里的初始状态。接口地址和密钥会保留。",
    okText: "恢复",
    onOk() { Store.reset(); location.href = "index.html"; }
  });
};
Actions["toggle-select"] = (el, event) => {
  event.stopPropagation();
  const wrap = el.closest(".select");
  const opened = wrap.classList.contains("open");
  UI.closeFloaters();
  if (!opened) {
    wrap.classList.add("open");
    const filter = wrap.querySelector(".select-filter");
    if (filter) setTimeout(() => filter.focus(), 0);
  }
};
Actions.pick = (el, event) => {
  event.stopPropagation();
  Form.set(el.dataset.select, el.dataset.value);
  const wrap = el.closest(".select");
  wrap.querySelector(".select-label").innerHTML = el.innerHTML;
  wrap.querySelectorAll("button").forEach((button) => button.classList.toggle("active", button === el));
  wrap.classList.remove("open");
  if (el.dataset.select === "manual-model") {
    const field = document.getElementById("manual-claimed");
    if (field) {
      field.value = el.dataset.value || "";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  if (el.dataset.select === "candy-subject") {
    Form.set("candy-original", true);
    document.getElementById("candy-controls").innerHTML = CandyQuiz.controls();
  }
};
function traceBusy(busy) {
  App.traceBusy = busy;
  const recent = document.querySelector(".trace-recent-toggle");
  if (recent) recent.disabled = busy;
  if (busy) document.querySelector("#trace-releases:popover-open")?.hidePopover();
  document.querySelectorAll('[data-action="trace-mode"]').forEach((node) => { node.disabled = busy; });
  document.querySelectorAll("#trace-api .form-row, #trace-api [data-api-hint], #trace-manual").forEach((node) => {
    node.inert = busy;
  });
}
function showTraceResult(payload) {
  const result = document.getElementById("trace-result");
  if (result) result.innerHTML = Trace.resultHtml(payload);
  if (typeof Poster !== "undefined") {
    Poster.live = Poster.fromTrace(payload);
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    if (Poster.live) Poster.ensureButtons();
    else document.querySelectorAll("[data-share] .share-actions").forEach((node) => node.remove());
  }
}
Actions["trace-mode"] = (el) => {
  if (App.traceBusy) return;
  const manual = el.dataset.mode === "manual";
  document.getElementById("trace-api").hidden = manual;
  document.getElementById("trace-live").hidden = manual;
  document.getElementById("trace-manual").hidden = !manual;
  document.querySelectorAll('[data-action="trace-mode"]').forEach((node) => {
    const active = node === el;
    node.classList.toggle("active", active);
    node.setAttribute("aria-pressed", String(active));
  });
  const url = new URL(location.href);
  if (manual) url.searchParams.set("mode", "manual"); else url.searchParams.delete("mode");
  history.replaceState(null, "", url.pathname + url.search + url.hash);
};
Actions["copy-manual-prompt"] = async (el) => {
  const challenge = Trace.manual().challenges[Number(el.dataset.index)];
  if (challenge) await Actions["copy-text"]({ dataset: { copy: challenge.prompt } });
};
Actions["analyze-manual"] = async (el) => {
  if (App.traceBusy) return;
  traceBusy(true);
  const original = el.textContent;
  el.textContent = "正在分析…";
  const error = document.getElementById("manual-error");
  if (error) error.textContent = "";
  try {
    const payload = await Trace.analyzeManual();
    showTraceResult(payload);
    document.getElementById("trace-result")?.scrollIntoView({ behavior: "smooth", block: "start" });
    UI.toast("手动指纹分析完成");
  } catch (err) {
    if (error) error.textContent = err.message || "分析失败，请稍后重试";
  } finally {
    el.textContent = original;
    traceBusy(false);
  }
};
Actions["reset-manual"] = () => {
  if (App.traceBusy) return;
  const reset = () => {
    Trace.resetManual();
    Trace.clearResult();
    document.getElementById("trace-result").innerHTML = "";
    document.querySelectorAll("[data-share] .share-actions").forEach((node) => node.remove());
    if (typeof Poster !== "undefined") Poster.live = null;
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    document.querySelector('[data-action="trace-mode"][data-mode="manual"]')?.click();
    document.getElementById("trace-manual")?.scrollIntoView({ behavior: "smooth", block: "start" });
    UI.toast("已换一组新题目");
  };
  if (Trace.manual().answers.some((answer) => answer.trim())) {
    UI.modal({ title: "换一组题目", body: "当前粘贴的回答会清空。请把新题目分别发到新的对话中，保持同一个模型和设置。", okText: "清空并换题", onOk: reset });
  } else reset();
};
Actions["retest-trace"] = () => {
  document.querySelector('[data-action="trace-mode"][data-mode="api"]')?.click();
  document.querySelector('[data-action="start-trace"]')?.click();
};
function traceProgress(live, modelId) {
  const controller = new AbortController();
  let requested = Store.api().modelOverride || modelId;
  live.innerHTML = `<article class="panel mt16 trace-run">
    <div class="trace-run-head">
      <div class="trace-run-model">${Trace.modelChip(requested)}</div>
      <span class="trace-run-requests">${UI.icon("send")}接口请求 <b>0</b> 次</span>
      <span class="trace-progress-time">${UI.icon("clock")}<span></span></span>
      <button type="button" class="btn btn-ghost btn-sm" hidden>取消检测</button>
    </div>
    <div class="panel-bd trace-progress">
      <div class="trace-progress-row">
        <h3>${UI.icon("target")}<span role="status">正在准备检测</span></h3>
        <div class="trace-run-count" hidden><span></span> <b></b></div>
      </div>
      <div class="progress" role="progressbar" hidden><span></span></div>
      <div class="trace-progress-info">准备指纹参考数据</div>
      <div class="trace-samples" hidden></div>
    </div>
  </article>`;
  const head = live.querySelector(".trace-run-head");
  const model = head.querySelector(".trace-run-model");
  const cancel = head.querySelector("button");
  const title = live.querySelector("h3 span");
  const count = live.querySelector(".trace-run-count");
  const bar = live.querySelector(".progress");
  const info = live.querySelector(".trace-progress-info");
  const requests = live.querySelector(".trace-run-requests b");
  const time = head.querySelector(".trace-progress-time span");
  const samples = live.querySelector(".trace-samples");
  const started = performance.now();
  let questionStart, chars = 0, displayed = 0, active;
  cancel.onclick = () => {
    cancel.disabled = true;
    controller.abort();
  };
  // Keep the panel mounted: long queues can insert a notice above the progress bar.
  function tick() {
    const duration = ms => {
      const seconds = Math.floor(ms / 1000);
      return seconds < 60 ? seconds + " 秒" : Math.floor(seconds / 60) + " 分 " + String(seconds % 60).padStart(2, "0") + " 秒";
    };
    const total = duration(performance.now() - started);
    const label = questionStart == null ? "已用时 " + total
      : "总用时 " + total + " · 本题 " + duration(performance.now() - questionStart);
    if (time.textContent !== label) time.textContent = label;
    if (active && chars !== displayed) {
      active.textContent = `已收到 ${chars.toLocaleString()} 个字符`;
      displayed = chars;
    }
  }
  tick();
  const timer = setInterval(tick, 250);
  function update(progress) {
    if (progress.chars) {
      chars = progress.chars;
      requests.textContent = progress.requests ?? Number(requests.textContent);
      title.textContent = "模型正在输出";
      info.hidden = false;
      info.textContent = `第 ${progress.index + 1}/${progress.total} 道题 · 正在接收回答 · 已接收 ${chars.toLocaleString()} 个字符`;
      info.setAttribute("aria-live", "off");
      if (!displayed) tick();
      return;
    }
    const token = progress.engine === "one-token";
    if (progress.state === "等待重试") {
      title.textContent = "等待重试";
      info.hidden = false;
      info.textContent = "接口返回 " + progress.status + "，2 秒后重试一次。";
      info.setAttribute("aria-live", "polite");
      return;
    }
    const requesting = !token && ["连接中", "请求中"].includes(progress.state);
    const connected = progress.state === "请求中";
    const { valid, target } = progress;
    const label = token ? "已采样" : "有效回答";
    chars = displayed = 0;
    questionStart = requesting ? performance.now() : null;
    count.hidden = bar.hidden = false;
    cancel.hidden = !requesting;
    if (progress.model && requested !== progress.model) {
      requested = progress.model;
      model.innerHTML = Trace.modelChip(requested);
    }
    title.textContent = requesting ? "采集指纹样本" : progress.state;
    requests.textContent = progress.requests ?? Number(requests.textContent);
    count.querySelector("span").textContent = label;
    count.querySelector("b").textContent = `${valid}/${target}`;
    bar.setAttribute("aria-label", label);
    bar.setAttribute("aria-valuenow", valid);
    bar.setAttribute("aria-valuemax", target);
    bar.firstElementChild.style.width = (valid / target) * 100 + "%";
    info.hidden = !token && !requesting;
    if (!info.hidden) info.textContent = token
      ? progress.state === "检查推理参数" ? "正在确认接口支持短回答采样所需的参数。"
        : progress.state === "已收到" ? "已收到一份短回答样本，继续采集。"
          : "正在采集短回答样本，完成后再比对指纹。"
      : progress.retrying
        ? "上一轮未形成有效样本，正在自动补采。"
        : connected
          ? "请求已发出，等待模型开始回答。"
          : `正在连接第 ${progress.index + 1}/${progress.total} 道题。`;
    info.setAttribute("aria-live", "off");
    samples.hidden = token;
    if (!token) {
      samples.innerHTML = Array.from({ length: target }, (_, i) => {
        const done = i < valid;
        const current = requesting && i === valid;
        const state = done ? "已采集" : current ? "采集中" : requesting ? "等待中" : "未采集";
        const detail = done ? `已提取 ${progress.samples[i]} 个数字`
          : current ? (progress.chars ? `已收到 ${progress.chars.toLocaleString()} 个字符` : connected ? "等待模型开始回答" : "准备发送请求")
            : requesting ? "等待前一份样本完成" : "本次未取得有效回答";
        return `<div class="trace-sample ${done ? "done" : current ? "active" : ""}">
          <div><strong>样本 ${i + 1}</strong><span>${done ? UI.icon("check") : ""}${state}</span></div>
          <div>${current ? (progress.retrying ? "补充采样 · " : "本题 · ") : ""}<span>${detail}</span></div>
        </div>`;
      }).join("");
      active = samples.querySelector(".active > div:last-child span");
    }
    tick();
  }
  return { update, signal: controller.signal, stop: () => clearInterval(timer) };
}
Actions["start-trace"] = async (el) => {
  if (App.traceBusy) return;
  if (!ensureApi()) return;
  if (typeof Trace === "undefined") { UI.toast("指纹脚本没有加载"); return; }
  const live = document.getElementById("trace-live");
  traceBusy(true);
  el.disabled = true;
  const old = el.innerHTML;
  el.textContent = "检测中…";
  const modelId = Form.get("trace-model", TRACE_DEFAULT_MODEL_ID);
  let progress, usageRun;
  try {
    if (live) progress = traceProgress(live, modelId);
    const rewardTask="trace_"+crypto.randomUUID();
    if (typeof TestUsage !== "undefined") usageRun = TestUsage.start("trace_api", rewardTask.slice(6));
    if(typeof MemberRewards!=="undefined")await MemberRewards.begin(rewardTask,"trace",Trace.isTokenReference(Store.api().modelOverride||modelId)?200:3);
    const payload = await Trace.run(modelId, progress?.update, progress?.signal);
    if(typeof MemberRewards!=="undefined"&&payload.used_outputs>0)await MemberRewards.finish(rewardTask);
    if (live) live.innerHTML = "";
    showTraceResult(payload);
    if (usageRun) TestUsage.finish(usageRun, payload.used_outputs > 0 ? "success" : "failed");
    UI.toast("指纹检测完成");
  } catch (error) {
    if (usageRun) TestUsage.finish(usageRun, progress?.signal.aborted ? "cancelled" : "failed");
    if (progress?.signal.aborted) {
      live.innerHTML = "";
      UI.toast("已取消本次指纹检测");
    } else if (live) live.innerHTML = `<article class="panel mt16"><div class="panel-bd"><p class="note" role="alert">${UI.esc(error && error.message ? error.message : "检测失败")}</p></div></article>`;
  } finally {
    progress?.stop();
    traceBusy(false);
    el.disabled = false;
    el.innerHTML = old;
  }
};
Actions["share-poster"] = (el) => {
  const report = typeof Poster === "undefined" ? null : Poster.current();
  if (!report) { UI.toast("还没有可分享的检测结果"); return; }
  if (typeof TraceShare !== "undefined" && ["trace", "trend"].includes(report.kind)) return TraceShare.share(report, true, el);
  Poster.open(report);
};
Actions["share-link"] = (el) => {
  const report = typeof Poster === "undefined" ? null : Poster.current();
  if (!report) { UI.toast("还没有可分享的检测结果"); return; }
  if (typeof TraceShare !== "undefined" && ["trace", "trend"].includes(report.kind)) return TraceShare.share(report, false, el);
  Poster.copy(report);
};
Actions["start-basic-probe"] = async (el) => {
  if (!ensureApi()) return;
  if (typeof Probe === "undefined") { UI.toast("基础测试脚本没有加载"); return; }
  el.disabled = true;
  const old = el.innerHTML;
  el.textContent = "测试中…";
  let usageRun;
  try {
    const rewardTask="basic_"+crypto.randomUUID();
    if (typeof TestUsage !== "undefined") usageRun = TestUsage.start("relay", rewardTask.slice(6));
    if(typeof MemberRewards!=="undefined")await MemberRewards.begin(rewardTask,"basic");
    const report = await Probe.run(Form.get("basic-model", defaultModelId()));
    if (usageRun) TestUsage.finish(usageRun, report?.unreachable ? "failed" : "success");
    if(typeof MemberRewards!=="undefined")await MemberRewards.finish(rewardTask);
    UI.toast("基础测试完成");
  } catch (error) {
    if (usageRun) TestUsage.finish(usageRun, "failed");
    if (error.code !== "billing" && error.code !== "site_queue") throw error;
    if (error.code === "site_queue") {
      Store.saveBasicReport(null);
      Poster.live = null;
    }
    const box = document.getElementById("relay-report");
    if (box) box.innerHTML = `<p class="note">${UI.esc(error.message)}</p>`;
    document.querySelectorAll('[id^="probe-"] .probe-status').forEach(node => { node.className = "probe-status"; node.textContent = "已跳过"; });
    UI.toast(error.message);
  } finally {
    el.disabled = false;
    el.innerHTML = old;
  }
};
Actions["retry-probe"] = () => {
  const button = document.querySelector('[data-action="start-basic-probe"]');
  if (button && !button.disabled) button.click();
};
Actions["candy-mode"] = el => {
  Form.set("candy-original", el.dataset.mode === "1");
  document.getElementById("candy-controls").innerHTML = CandyQuiz.controls();
};
Actions["start-candy"] = () => launchTask("candy", CandyQuiz.options());
Actions["start-pelican"] = () => launchTask("pelican", { modelId: Form.get("pel-model", defaultModelId()), variant: Form.get("pel-variant", "html2d"), artSubject: document.getElementById("pel-subject").value, count: 1, difficulty: "medium", rounds: 1 });
Actions["start-setup"] = (el) => {
  const type = el.dataset.type;
  const pendingId = el.dataset.id;
  if (pendingId) {
    if (!ensureApi()) return;
    const pending = Store.task(pendingId);
    if (pending) {
      const picked = selectedModelData(Form.get("setup-model", pending.modelId));
      const requested = Api.requestModel(Store.api(), picked.id);
      pending.modelId = picked.id;
      pending.modelName = Store.api().modelOverride ? picked.name + "（" + requested + "）" : picked.name;
      pending.requestedModel = requested;
      pending.difficulty = Form.get("setup-diff", pending.difficulty);
      pending.count = Number(Form.get("setup-count", String(pending.count || 10)));
      pending.items = [];
      Store.startPending(pendingId);
      openTaskPage("run", pendingId);
      return;
    }
  }
  launchTask(type, { modelId: Form.get("setup-model", defaultModelId()), count: Number(Form.get("setup-count", "10")), difficulty: Form.get("setup-diff", "medium"), rounds: 5 });
};
Actions["open-task"] = (el) => {
  const task = Store.task(el.dataset.id);
  if (!task) return;
  if (task.status === "pending") {
    if (!ensureApi()) return;
    if (task.suiteId) {
      const active = Store.tasks()
        .filter((item) => item.suiteId === task.suiteId && (item.status === "running" || item.status === "pending"))
        .sort((a, b) => (a.status === "running" ? 0 : 1) - (b.status === "running" ? 0 : 1) || a.suiteStep - b.suiteStep)[0];
      openTaskPage("run", (active || task).id);
      return;
    }
    if (!task.items.length && Engine.moduleOf(task.kind) === "basic") {
      location.href = "setup.html?type=" + task.kind + "&task=" + encodeURIComponent(task.id);
      return;
    }
    Store.startPending(task.id);
    openTaskPage("run", task.id);
    return;
  }
  location.href = taskLink(task);
};
Actions.more = (el, event) => {
  event.stopPropagation();
  UI.closeFloaters();
  const task = Store.task(el.dataset.id);
  if (!task) return;
  const rect = el.getBoundingClientRect();
  const menu = document.createElement("div");
  menu.className = "menu-pop";
  const primary = task.status === "running" ? "查看进度" : task.status === "pending" ? "开始测试" : "查看结果";
  menu.innerHTML = `<button type="button" data-action="open-task" data-id="${task.id}">${primary}</button>
    <button type="button" data-action="rerun" data-id="${task.id}">再测一次</button>
    <button type="button" data-action="export" data-id="${task.id}">导出报告</button>
    <button type="button" class="danger" data-action="remove-task" data-id="${task.id}">删除记录</button>`;
  menu.style.top = Math.min(rect.bottom + 6, window.innerHeight - 190) + "px";
  menu.style.left = Math.max(8, rect.right - 168) + "px";
  document.body.appendChild(menu);
};
Actions.rerun = (el) => {
  const task = Store.task(el.dataset.id);
  if (!task) return;
  if (task.candySubject) {
    const items = task.items.map(item => ({ ...item, choice:null, correct:null, reply:"", compatibility:"" }));
    launchTask("candy", { modelId:task.modelId, difficulty:task.difficulty, count:items.length, items,
      candySubject:task.candySubject, original:task.original });
    return;
  }
  launchTask(task.kind, { modelId: task.modelId, variant: task.pelicanMode || "html2d", artSubject: task.artSubject, count: task.kind === "pelican" ? 1 : task.count, difficulty: task.difficulty, rounds: task.pelicanMode ? 1 : (task.rounds || 5) });
};
Actions.export = (el) => {
  const task = Store.task(el.dataset.id);
  if (!task) return;
  UI.download(task.name + ".json", { name: task.name, model: task.modelName, difficulty: task.difficulty, score: task.score, stability: task.stability, finishedAt: task.finishedAt, items: task.items });
  UI.toast("报告已导出");
};
Actions["remove-task"] = (el) => {
  const id = el.dataset.id;
  UI.modal({
    title: "删除这条记录",
    body: "删除后不能恢复。已经写入模型检测页的汇总，要等下次重新检测才会跟着变。",
    okText: "删除",
    onOk() { Store.remove(id); UI.toast("已删除"); App.refresh(); }
  });
};
Actions.recheck = () => {
  const snap = Store.recalc();
  App.refresh();
  if (snap.score == null) {
    const cfg = Store.api();
    const done = Store.tasks().some((item) => item.status === "done" && item.source !== "demo" && Number.isFinite(Number(item.score)));
    if (!(cfg.baseUrl && cfg.apiKey) && !done) UI.toast("还没配置接口，不能凭空给出检测结果");
    else if (snap.hold === "mixed") UI.toast("最近一次不是同一个模型，综合分先留空");
    else if (!done) UI.toast("还没有已完成的测试");
    else UI.toast("四项基础、糖果和鹈鹕还没到齐，暂不判定降智");
    return;
  }
  UI.toast("已根据完成记录汇总，综合得分 " + snap.score);
};
Actions["pause-run"] = (el) => {
  App.paused = !App.paused;
  el.textContent = App.paused ? "继续" : "暂停";
  if (!App.paused && !App.busy && App.liveLoop) App.liveLoop();
  const id = qs().id;
  const current = Store.task(id);
  const side = document.getElementById("live-side");
  if (current && side) {
    const live = revealedCorrect(current);
    side.innerHTML = `<div class="kv"><span>已揭示</span><b>${live.n} / ${current.items.length}</b></div><div class="kv"><span>当前答对</span><b>${live.ok}</b></div><div class="kv"><span>状态</span><b>${App.paused ? "已暂停" : "进行中"}</b></div>`;
  }
};
Actions["finish-now"] = (el) => {
  const id = el.dataset.id;
  const task = Store.task(id);
  if (task && task.source === "live") {
    App.rush = true;
    App.paused = false;
    App.runError = "";
    el.disabled = true;
    el.textContent = "正在请求剩余题目…";
    if (!App.busy && App.liveLoop) App.liveLoop();
    return;
  }
  if (App.timer) clearInterval(App.timer);
  Store.finish(id);
  openTaskPage("result", id);
};
Actions["download-html"] = (el) => {
  const task = Store.task(el.dataset.id);
  if (!task) return;
  const html = task.html || task.reply || "";
  if (!html) { UI.toast("这次没有可下载的 HTML"); return; }
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = (task.name || "pelican") + ".html";
  link.click();
  URL.revokeObjectURL(link.href);
};
function sharedArtwork() {
  const report = typeof Poster !== "undefined" ? Poster.live : null;
  return report && report.html ? report : null;
}
function artworkFileName(report) {
  const name = String(report.name || "pelican").replace(/[\\/:*?"<>|]/g, "").trim();
  return (name || "pelican") + ".html";
}
Actions["open-shared-html"] = () => {
  const url = new URL(location.href);
  url.searchParams.set("view", "artwork");
  window.open(url.href, "_blank", "noopener,noreferrer");
};
Actions["download-shared-html"] = () => {
  const report = sharedArtwork();
  if (!report) { UI.toast("这次没有可下载的 HTML"); return; }
  const url = URL.createObjectURL(new Blob([report.html], { type: "text/html;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = artworkFileName(report);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
Actions["retry-run"] = () => {
  App.paused = false;
  App.runError = "";
  App.rush = false;
  if (!App.busy && App.liveLoop) App.liveLoop();
};
Actions["copy-text"] = async (el) => {
  const text = el.dataset.copy || "";
  if (!text) return;
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch (err) {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      document.body.appendChild(area);
      area.select();
      ok = document.execCommand("copy");
      area.remove();
    } catch (err2) {
      ok = false;
    }
  }
  UI.toast(ok ? "已复制" : "复制失败，请手动选择");
};
Actions["show-qq"] = () => {
  document.querySelector(".modal-mask")?.remove();
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `<div class="modal qq-pop" role="dialog" aria-modal="true" aria-labelledby="qq-title">
    <button type="button" class="qq-close" data-modal="cancel" aria-label="关闭">${UI.icon("close")}</button>
    <h3 id="qq-title">Ai交流群-禁广告</h3>
    <div class="qq-card"><img src="assets/qq-group.jpg?v=20261230" alt="Ai交流群-禁广告二维码，群号 1082521332"></div>
    <p class="qq-meta">扫一扫二维码加入群聊，群号 <b>1082521332</b></p>
  </div>`;
  mask.addEventListener("click", (event) => {
    if (event.target === mask || event.target.closest("[data-modal='cancel']")) mask.remove();
  });
  document.body.appendChild(mask);
  mask.querySelector(".qq-close")?.focus();
};
function checkApiChange() {
  if (App.changingApi) throw new Error("正在切换接口，请稍候");
  if (App.traceBusy || document.querySelector('[data-action="start-basic-probe"]:disabled') ||
      (App.page === "run" && Store.task(qs().id)?.status === "running" && !App.runError)) {
    throw new Error("正在检测，请等本次检测结束后再切换接口。");
  }
}

async function changeApi(update, message) {
  checkApiChange();
  App.changingApi = true;
  const configured = !!Store.api().apiKey;
  try {
    await update();
  } finally {
    App.changingApi = false;
  }
  const controls = document.getElementById("api-controls");
  if (controls) controls.innerHTML = UI.apiControls();
  document.querySelectorAll("[data-api-hint]").forEach(node => { node.outerHTML = apiHint(); });
  if (configured !== !!Store.api().apiKey && (App.page === "detect" || App.page === "run")) App.refresh();
  else document.querySelectorAll(".fetch-models").forEach(button => {
    button.closest(".field").outerHTML = testModelField(button.dataset.field);
  });
  UI.toast(message + (Store.apiProfiles().find(item => item.active)?.name || ""));
}

Actions["switch-api"] = async (select) => {
  const id = select.value;
  select.disabled = true;
  try {
    await changeApi(() => Store.selectApi(id), "已切换到 ");
    document.getElementById("api-switch")?.focus({ preventScroll: true });
  } catch (error) {
    select.value = Store.apiProfiles().find(item => item.active)?.id || "";
    select.disabled = false;
    UI.toast(error.message);
  }
};

async function discoverModels(cfg, signal) {
  const hint = cfg.protocol || Api.protocolHint(cfg.baseUrl, cfg.apiKey);
  async function read(protocol) {
    const endpoint = Api.endpoint(cfg.baseUrl, protocol);
    const response = await fetch("/api/models/discover", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal,
      body: JSON.stringify({ base_url: endpoint, api_key: cfg.apiKey, protocol })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !Array.isArray(data.models) || !data.models.length) {
      throw Object.assign(new Error(data.detail || "无法读取模型列表，请稍后重试或手动填写模型 ID"),
        { catalogAuthRejected: response.status === 422 && /密钥无效|没有读取模型列表的权限/.test(data.detail) });
    }
    return data;
  }
  try {
    return await read(Api.detectProtocol(cfg.baseUrl, hint));
  } catch (error) {
    // For ambiguous relays only, try the other catalog header, never another model.
    if (hint !== "auto" || !error.catalogAuthRejected || signal?.aborted) throw error;
    return { ...await read("anthropic"), protocol: "anthropic" };
  }
}
// Sort a display copy only. Keep the relay's exact IDs and the saved selection intact.
function sortedRelayModels(models) {
  const families = new Map(["gpt", "claude", "gemini", "grok", "deepseek"].map((name, i) => [name, i]));
  return models.map(id => {
    const name = id.split("/").pop().toLowerCase();
    const family = name.match(/^[a-z]+/)?.[0] || name;
    if (!families.has(family)) families.set(family, families.size);
    // claude-opus-5-6 and claude-opus-5.6 have the same version. A snapshot date
    // is only a tiebreaker; it must not outrank the next major or minor release.
    const date = name.match(/[-_.](20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?!\d)/);
    const version = name.slice(0, date?.index).match(/(\d+)(?:[._-](\d{1,2})(?![a-z0-9]))?/);
    return { id, family: families.get(family), major: Number(version?.[1] || 0),
      minor: Number(version?.[2] || 0), date: date ? Number(date[1] + date[2] + date[3]) : 0 };
  }).sort((a, b) => a.family - b.family || b.major - a.major || b.minor - a.minor || b.date - a.date)
    .map(item => item.id);
}
function connectionModel(cfg, chosen = "") {
  if (cfg.modelOverride) return cfg.modelOverride;
  const fields = { trace: "trace-model", detect: "detect-model", basic: "basic-model", relay: "basic-model", candy: "candy-model", pelican: "pel-model", setup: "setup-model" };
  const field = fields[App.page];
  const selected = field ? Form.get(field, defaultModelId()) : defaultModelId();
  const models = cfg.discoveredModels || [];
  if (!models.length) return selected;
  if (chosen && models.includes(chosen)) return chosen;
  const matching = Api.matchModel(selected, models);
  if (matching) return matching;
  const chat = models.filter(id => !/(?:^|[-_/.:])(embed(?:ding)?s?|rerank(?:er)?|tts|whisper|moderation|image|audio|video|dall-e|sora)(?:$|[-_/.:])/i.test(id));
  return chat.find(id => /(?:^|\/)(?:claude|gpt|gemini|qwen|deepseek|grok|glm|kimi)[-_.]/i.test(id)) || chat[0] || "";
}
Actions["fetch-models"] = async button => {
  if (!ensureApi()) return;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.querySelector("span").textContent = "获取中…";
  try {
    const data = await Store.refreshModels(discoverModels);
    if (!data || !button.isConnected) return;
    const id = button.dataset.field;
    button.closest(".field").outerHTML = testModelField(id, true);
    document.querySelector(`[data-select-wrap="${id}"] .select-btn`)?.click();
    UI.toast(`已获取 ${data.models.length} 个接口模型，排在列表前面${data.has_more ? "（部分结果）" : ""}`);
  } catch (err) {
    if (button.isConnected) UI.toast(err.message);
  } finally {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    if (button.isConnected) button.querySelector("span").textContent = "获取模型";
  }
};
// The trial selection belongs to this dialog, never to the saved override or the test page.
function bindTrialPicker(mask, button, override) {
  const row = button.parentElement;
  const menu = row.querySelector(".api-trial-menu");
  const search = menu.querySelector("input");
  const list = menu.querySelector('[role="listbox"]');
  const empty = menu.querySelector(".api-trial-empty");
  let ordered = [], matches = [], highlighted = -1;
  const mark = id => UI.modelMark({ id: id.split("/").pop(), short: id[0].toUpperCase(), color: "#64748b" });
  function select(id, picked = false) {
    button.value = id;
    button.dataset.picked = String(picked);
    button.title = id;
    const label = id || (mask.__discoveredModels.length ? "请选择可用的对话模型" : "自动选择，或获取模型后指定");
    button.innerHTML = (id ? mark(id) : UI.icon("target")) +
      `<span class="api-trial-value">${UI.esc(label)}</span>${UI.icon("chevron")}`;
  }
  function close(focus = false) {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    search.removeAttribute("aria-activedescendant");
    if (focus) button.focus({preventScroll:true});
  }
  function reset(models) {
    close();
    if (models) ordered = sortedRelayModels(models);
    else models = mask.__discoveredModels;
    const id = override.value.trim() || (models.length ? connectionModel({discoveredModels:models}) : "");
    select(id);
  }
  function append() {
    const start = list.childElementCount;
    const items = matches.slice(start, start + 50);
    list.insertAdjacentHTML("beforeend", items.map((id, i) =>
      `<button type="button" role="option" tabindex="-1" id="trial-option-${start+i}" data-index="${start+i}" aria-selected="${id === button.value}">
        ${mark(id)}<span>${UI.esc(id)}</span>${UI.icon("mark")}
      </button>`).join(""));
  }
  function highlight(index) {
    list.children[highlighted]?.classList.remove("highlighted");
    highlighted = index;
    if (index < 0) return search.removeAttribute("aria-activedescendant");
    if (index >= list.childElementCount) append();
    const option = list.children[index];
    option.classList.add("highlighted");
    option.scrollIntoView({block:"nearest"});
    search.setAttribute("aria-activedescendant", option.id);
  }
  function filter() {
    const normalize = raw => raw.toLowerCase().replace(/[\s._/-]+/g, "");
    const query = normalize(search.value);
    matches = query ? ordered.filter(id => normalize(id).includes(query)) : ordered;
    list.replaceChildren();
    append();
    list.scrollTop = 0;
    empty.hidden = !!matches.length;
    highlight(matches.length ? 0 : -1);
  }
  function open() {
    UI.closeFloaters();
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    search.value = "";
    filter();
    search.focus({preventScroll:true});
    menu.scrollIntoView({block:"nearest"});
  }
  function choose(index) {
    if (!matches[index]) return;
    select(matches[index], true);
    close(true);
    button.dispatchEvent(new Event("input", {bubbles:true}));
  }
  button.addEventListener("click", async () => {
    if (!menu.hidden) return close();
    if (!mask.__discoveredModels.length && !(await mask.__loadCatalog())?.models) return;
    open();
  });
  search.addEventListener("input", filter);
  list.addEventListener("scroll", () => {
    if (list.childElementCount < matches.length && list.scrollHeight - list.scrollTop - list.clientHeight < 100) append();
  });
  list.addEventListener("click", event => {
    const option = event.target.closest("[data-index]");
    if (option) choose(Number(option.dataset.index));
  });
  mask.addEventListener("pointerdown", event => {
    if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) close();
  });
  row.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (menu.hidden) {
      if (event.target === button && ["ArrowDown","ArrowUp"].includes(event.key)) {
        event.preventDefault();
        button.click();
      }
      return;
    }
    if (event.key === "Tab") return close(true);
    if (!["Escape","Enter","ArrowUp","ArrowDown"].includes(event.key)) return;
    event.stopPropagation();
    event.preventDefault();
    if (event.key === "Escape") return close(true);
    if (event.key === "Enter") return choose(highlighted);
    if (matches.length) highlight(Math.min(matches.length - 1, Math.max(0, highlighted + (event.key === "ArrowDown" ? 1 : -1))));
  });
  return {reset};
}
Actions["open-api"] = () => {
  const profiles = Store.apiProfiles();
  const active = profiles.find(item => item.active);
  document.querySelector(".modal-mask")?.remove();
  const mask = document.createElement("div");
  mask.className = "modal-mask api-mask";
  mask.innerHTML = `<div class="modal wide api-dialog" role="dialog" aria-modal="true" aria-labelledby="api-title">
    <div class="api-title">${UI.icon("sliders")}<h3 id="api-title">接口设置</h3>
      <button type="button" class="api-close" data-modal="cancel" aria-label="关闭">${UI.icon("close")}</button>
    </div>
    ${profiles.length ? `<div class="api-picker">
      ${UI.apiMenu(profiles)}
      <button type="button" class="btn btn-ghost btn-sm" id="api-add">${UI.icon("plus")}新增接口</button>
    </div>` : ""}
    <div class="api-grid">
      <label class="field"><span>接口名称（可选）</span><input class="text-input" id="api-name" maxlength="60" autocomplete="off" placeholder="留空则使用接口域名"></label>
      <label class="field"><span>接口地址</span><input class="text-input" id="api-url" autocomplete="off" spellcheck="false" placeholder="https://api.openai.com/v1"></label>
      <label class="field"><span>密钥</span><input class="text-input" id="api-key" type="password" autocomplete="new-password" placeholder="sk-..."></label>
      <label class="field"><span>模型 ID 覆盖（可选）</span><input class="text-input" id="api-model" autocomplete="off" placeholder="留空则用测试页选中的模型"></label>
      <div class="api-trial">
        <div class="api-trial-head"><label for="api-trial-model">试连模型</label><small id="api-model-list-note"></small><span>仅用于测试连接</span></div>
        <div class="api-model-row">
          <button type="button" id="api-trial-model" aria-haspopup="listbox" aria-expanded="false" aria-controls="api-trial-options"></button>
          <button type="button" class="btn btn-ghost" id="api-discover-models">${UI.icon("refresh")}<span>获取模型</span></button>
          <div class="api-trial-menu" hidden>
            <div class="api-trial-search">${UI.icon("search")}<input type="search" placeholder="搜索模型名称或 ID" role="combobox" aria-label="搜索试连模型" aria-controls="api-trial-options" aria-autocomplete="list" aria-expanded="true" autocomplete="off" spellcheck="false"></div>
            <div id="api-trial-options" role="listbox" aria-label="试连模型"></div>
            <div class="api-trial-empty" role="status" hidden>没有匹配的模型，试试其他关键词</div>
          </div>
        </div>
      </div>
    </div>
    <p>${UI.forwardNote()}调用时，本站转发服务会接触当次密钥、测试请求和响应，并发送给你填写的接口；接口可能位于境外、产生费用并按其政策留存。个人密钥在当前浏览器加密保存，不保存到本站业务数据库。<a href="privacy.html#data" target="_blank" rel="noopener noreferrer">查看隐私政策</a>；<a href="privacy.html#preferences" target="_blank" rel="noopener noreferrer">清除本机配置与记录</a>。保存配置本身不发起模型调用。</p>
    <div class="form-error" id="api-error" role="status"></div>
    <div class="modal-actions">
      <button type="button" class="api-delete" id="api-delete" aria-label="删除这套接口" title="删除这套接口">${UI.icon("trash")}</button>
      <button type="button" class="btn btn-ghost btn-sm" data-action="test-api">测试连接</button>
      <button type="button" class="btn btn-ghost btn-sm" data-modal="cancel">取消</button>
      <button type="button" class="btn btn-primary btn-sm" data-action="save-api">保存并使用</button>
    </div>
  </div>`;
  const picker = mask.querySelector("#api-profile");
  const add = mask.querySelector("#api-add");
  const remove = mask.querySelector("#api-delete");
  const error = mask.querySelector("#api-error");
  const key = mask.querySelector("#api-key");
  const discover = mask.querySelector("#api-discover-models");
  const modelNote = mask.querySelector("#api-model-list-note");
  const trial = mask.querySelector("#api-trial-model");
  const override = mask.querySelector("#api-model");
  const test = mask.querySelector('[data-action="test-api"]');
  const trialPicker = bindTrialPicker(mask, trial, override);
  function showModels(models, partial = false) {
    mask.__discoveredModels = models;
    modelNote.textContent = models.length ? `${models.length} 个${partial ? "（部分）" : ""}` : "";
    trialPicker.reset(models);
  }
  let pending;
  const save = mask.querySelector('[data-action="save-api"]');
  function resetDiscovery(models = [], protocol = "auto") {
    pending?.abort();
    pending = null;
    setLoading(false);
    mask.__protocol = protocol;
    showModels(models);
  }
  let editing;
  let dirty = false;
  function fill(profile) {
    if (dirty && !window.confirm("放弃尚未保存的修改，切换到另一套接口？")) {
      if (picker) picker.value = editing?.id || "";
      return;
    }
    editing = profile;
    dirty = false;
    if (picker) {
      picker.value = profile?.id || "";
      const selected = profile?.name || "新增接口";
      picker.querySelector("span").textContent = selected;
      picker.title = profile ? "已保存的接口 · " + selected : selected;
      picker.setAttribute("aria-label", picker.title);
      picker.nextElementSibling.querySelectorAll("[data-api-value]").forEach(option => {
        option.setAttribute("aria-checked", String(option.dataset.apiValue === picker.value));
      });
    }
    if (add) add.disabled = !profile;
    remove.hidden = !profile;
    mask.querySelector("#api-name").value = profile?.name || "";
    mask.querySelector("#api-url").value = profile?.baseUrl || "";
    mask.querySelector("#api-model").value = profile?.modelOverride || "";
    resetDiscovery(profile?.discoveredModels, profile?.protocol);
    key.value = "";
    key.placeholder = profile ? "已保存，留空沿用原密钥" : "sk-...";
    error.classList.remove("api-success");
    error.textContent = profile?.active && !Store.api().apiKey ? "无法读取这套接口的密钥，请重新填写。" : "";
  }
  picker?.addEventListener("change", () => fill(profiles.find(item => item.id === picker.value)));
  add?.addEventListener("click", () => {
    fill(null);
    if (!editing) mask.querySelector("#api-name").focus();
  });
  remove.addEventListener("click", async () => {
    error.classList.remove("api-success");
    const next = profiles.find(item => item.id !== editing.id);
    const hint = editing.active && next ? "删除后将切换到「" + next.name + "」。" : "";
    if (!window.confirm("确定删除「" + editing.name + "」及其本地密钥？" + hint)) return;
    try {
      await changeApi(() => Store.removeApi(editing.id), "接口已删除" + (next ? "，当前使用 " : ""));
      mask.remove();
    } catch (err) { error.textContent = err.message; }
  });
  mask.querySelector(".api-grid").addEventListener("input", event => {
    if (event.target.closest(".api-trial-search")) return;
    if (event.target.matches("#api-url, #api-key")) resetDiscovery();
    if (event.target === override) trialPicker.reset();
    if (event.target !== trial) dirty = true;
    error.classList.remove("api-success");
    error.textContent = "";
  });
  function setLoading(busy) {
    discover.disabled = save.disabled = test.disabled = trial.disabled = busy;
    discover.querySelector("span").textContent = busy ? "获取中…" : "获取模型";
  }
  mask.__loadCatalog = async cfg => {
    const request = new AbortController();
    pending = request;
    setLoading(true);
    error.classList.remove("api-success");
    error.textContent = "正在读取模型列表…";
    try {
      cfg = cfg || await Store.resolveApi(apiDraft());
      if (pending !== request || !mask.isConnected) return;
      const data = await discoverModels(cfg, request.signal);
      if (pending !== request || !mask.isConnected) return;
      if (data.protocol) mask.__protocol = data.protocol;
      showModels(data.models, data.has_more);
      dirty = true;
      error.textContent = "";
      return data;
    } catch (err) {
      if (pending !== request || !mask.isConnected) return;
      error.textContent = err.message;
      return { error: err };
    } finally {
      if (pending === request) {
        pending = null;
        setLoading(false);
      }
    }
  };
  discover.addEventListener("click", () => mask.__loadCatalog());
  mask.addEventListener("click", (event) => {
    if (event.target.closest("[data-modal='cancel']")) {
      pending?.abort();
      mask.remove();
    }
  });
  fill(active);
  document.body.appendChild(mask);
  (picker || mask.querySelector("#api-url")).focus();
};

function apiDraft() {
  return {
    id: document.getElementById("api-profile")?.value || "",
    name: document.getElementById("api-name").value.trim(),
    baseUrl: document.getElementById("api-url").value.trim(),
    apiKey: document.getElementById("api-key").value.trim(),
    modelOverride: document.getElementById("api-model").value.trim(),
    protocol: document.querySelector(".api-mask")?.__protocol || "auto",
    discoveredModels: document.querySelector(".api-mask")?.__discoveredModels || []
  };
}

Actions["save-api"] = async (el) => {
  const error = document.getElementById("api-error");
  error.classList.remove("api-success");
  el.disabled = true;
  try {
    await changeApi(() => Store.saveApi(apiDraft()), "已保存并使用 ");
    el.closest(".modal-mask")?.remove();
  } catch (err) {
    error.textContent = err.name === "QuotaExceededError"
      ? "浏览器存储空间不足，接口配置未保存。请先释放本机磁盘空间，再重试保存。"
      : err.name === "Error" ? err.message : "接口配置未能在本机加密保存：" + (err.message || "密钥没能加密保存") + " 请检查本机磁盘空间或浏览器存储权限后重试。";
    el.disabled = false;
  }
};
Actions["test-api"] = async (el) => {
  const error = document.getElementById("api-error");
  const mask = document.querySelector(".api-mask");
  const controls = mask ? mask.querySelectorAll(".api-grid, .api-picker, #api-delete, [data-action='save-api']") : [];
  const active = () => !mask || mask.isConnected;
  const cancel = new AbortController();
  const close = () => cancel.abort();
  mask?.querySelector(".api-close")?.addEventListener("click", close, { once: true });
  controls.forEach(node => { node.inert = true; });
  el.disabled = true;
  error.classList.remove("api-success");
  error.textContent = "正在测试连接…";
  let model = "";
  try {
    const cfg = await Store.resolveApi(apiDraft());
    if (!active()) return;
    if (!cfg.modelOverride && !cfg.discoveredModels?.length && mask?.__loadCatalog) {
      const data = await mask.__loadCatalog(cfg);
      if (!data || !active()) return;
      el.disabled = true;
      error.classList.remove("api-success");
      if (data.models) {
        cfg.discoveredModels = data.models;
        if (data.protocol) cfg.protocol = data.protocol;
      }
    }
    const trialField = document.getElementById("api-trial-model");
    const trial = trialField?.value;
    const picked = trialField?.dataset?.picked === "true";
    model = picked && cfg.discoveredModels?.includes(trial) ? trial : connectionModel(cfg, trial);
    if (!model) throw new Error("没有找到可用于对话的模型，请选择试连模型或填写模型 ID。");
    error.textContent = `正在测试连接：${model}…`;
    const send = async protocol => {
      const attempt = () => Api.complete({
        baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model, protocol, signal: cancel.signal,
        system: "只回复 OK", user: "回复 OK"
      });
      try { return await attempt(); }
      catch (err) {
        const alternate = !picked && active() && Api.alternateModel(cfg, model, err);
        if (!alternate) throw err;
        model = alternate;
        error.textContent = `正在测试连接：${model}…`;
        return attempt();
      }
    };
    let content;
    try {
      content = await send(cfg.protocol);
    } catch (err) {
      if (!err.messagesRequired || !active() || (cfg.protocol && cfg.protocol !== "auto") ||
          Api.protocolHint(cfg.baseUrl, cfg.apiKey) !== "auto") throw err;
      content = await send("anthropic");
      if (mask) mask.__protocol = "anthropic";
    }
    if (active()) {
      error.classList.add("api-success");
      error.textContent = `连接成功 · ${model}：${content.slice(0, 80)}`;
    }
  } catch (err) {
    if (active()) error.textContent = (model ? `试连模型 ${model} · ` : "") + err.message;
  } finally {
    mask?.querySelector(".api-close")?.removeEventListener("click", close);
    controls.forEach(node => { node.inert = false; });
    el.disabled = false;
  }
};
Actions["start-suite"] = () => {
  if (App.suiteStarting) return;
  const active = activeSuiteTask();
  if (active) {
    openTaskPage("run", active.id);
    return;
  }
  if (!ensureApi()) return;
  App.suiteStarting = true;
  const modelId = Form.get("detect-model", defaultModelId());
  const basicCount = suiteCount("detect-count");
  const candyCount = suiteCount("detect-candy-count");
  const suiteId = "s" + Date.now().toString(36);
  const suiteAt = Date.now();
  const steps = [
    { kind: "ability", count: basicCount, difficulty: "medium" },
    { kind: "logic", count: basicCount, difficulty: "medium" },
    { kind: "code", count: basicCount, difficulty: "medium" },
    { kind: "qa", count: basicCount, difficulty: "medium" },
    { kind: "candy", count: candyCount, difficulty: "medium" },
    { kind: "pelican", variant: "html2d", count: 1, difficulty: "medium" }
  ];
  const tasks = steps.map((step, index) => createLiveTask(step.kind, Object.assign({}, step, {
    modelId,
    status: "pending",
    suiteId,
    suiteAt,
    suiteStep: index + 1,
    suiteTotal: steps.length
  })));
  if (!tasks[0] || tasks.some((item) => !item)) {
    App.suiteStarting = false;
    return;
  }
  openTaskPage("run", tasks[0].id);
};
Actions["stop-run"] = (el) => {
  const task = Store.task(el.dataset.id);
  UI.modal({
    title: "终止这次测试",
    body: task && task.suiteId
      ? "这一项停在这里。后面还没开始的项目会去掉，已经测完的成绩保留。综合分仍只取各项最近一次完成的记录。"
      : "未完成的部分不会进入模型检测汇总。已揭示的题目会留在记录里。",
    okText: "终止",
    onOk() {
      App.runToken = {};
      App.generationAbort?.abort();
      App.paused = true;
      if (App.timer) clearInterval(App.timer);
      const current = Store.task(el.dataset.id);
      if (current && current.suiteId) discardPendingSuite(current.suiteId, current.id);
      Store.stop(el.dataset.id);
      if (current && current.suiteId) {
        location.href = "detect.html";
        return;
      }
      location.href = Engine.moduleOf(current.kind) === "basic" ? "basic.html" : current.kind + ".html";
    }
  });
};
Actions["toggle-q"] = (el) => el.closest(".q-item")?.classList.toggle("open");
Actions["filter-q"] = (el) => { App.show = el.dataset.show; App.refresh(); };
Actions["login-submit"] = () => {
  const account = document.getElementById("account").value.trim();
  const password = document.getElementById("password").value;
  const remember = document.getElementById("remember").checked;
  const error = document.getElementById("login-error");
  if (account.length < 2) { error.textContent = "账号至少 2 个字符"; return; }
  if (password.length < 4) { error.textContent = "密码至少 4 位"; return; }
  if (account === "demo" && password !== "demo123") { error.textContent = "体验账号的密码是 demo123"; return; }
  Store.setUser(account, remember);
  location.href = UI.safeNext(document.getElementById("next").value);
};
Actions["prompt-filter"] = (el) => {
  const key = el.dataset.key;
  const value = el.dataset.value || "";
  const current = qs()[key] || "";
  setPromptQuery({ [key]: current === value ? "" : value });
  App.refresh();
};
Actions["prompt-reset"] = () => {
  history.replaceState(null, "", "prompts.html");
  App.refresh();
};
Actions["prompt-open"] = (el) => {
  const item = PROMPTS.find((row) => row.id === el.dataset.id);
  if (!item) return;
  document.querySelector(".modal-mask")?.remove();
  const cfg = Store.api();
  const model = Api.requestModel(cfg, defaultModelId());
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `<div class="modal prompt-pop" role="dialog" aria-modal="true" aria-labelledby="prompt-title">
    <button type="button" class="qq-close" data-modal="cancel" aria-label="关闭">${UI.icon("close")}</button>
    <h3 id="prompt-title">${UI.esc(item.title)}</h3>
    <p class="prompt-meta">${UI.esc(promptCatLabel(item.category))} · ${UI.esc(promptDiffLabel(item.difficulty))} · ${UI.esc(promptModelLabel(item.model))}</p>
    <pre class="prompt-text">${UI.esc(item.prompt)}</pre>
    <p class="note">核对要点：${UI.esc(item.check)} 试跑只把这段文字发给你自己的接口，不计入检测分数。当前模型 ${UI.esc(model)}。</p>
    ${item.href ? `<p><a href="${UI.esc(item.href)}">${UI.esc(item.linkLabel || (item.category === "candy" ? "去糖果测试" : item.category === "html" ? "打开对应页面" : "打开相关页面"))}</a></p>` : ""}
    <div class="prompt-reply" id="prompt-reply">试跑结果会出现在这里。</div>
    <div class="modal-actions">
      <button type="button" class="btn btn-ghost btn-sm" data-action="prompt-copy" data-id="${UI.esc(item.id)}">复制提示词</button>
      <button type="button" class="btn btn-primary btn-sm" data-action="prompt-run" data-id="${UI.esc(item.id)}">试跑</button>
    </div>
  </div>`;
  mask.addEventListener("click", (event) => {
    if (event.target === mask || event.target.closest("[data-modal='cancel']")) mask.remove();
  });
  document.body.appendChild(mask);
  mask.querySelector(".qq-close")?.focus();
};
Actions["prompt-copy"] = async (el) => {
  const item = PROMPTS.find((row) => row.id === el.dataset.id);
  if (!item) return;
  try {
    await navigator.clipboard.writeText(item.prompt);
  } catch (err) {
    const area = document.createElement("textarea");
    area.value = item.prompt;
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  UI.toast("提示词已复制");
};
Actions["prompt-run"] = async (el) => {
  const item = PROMPTS.find((row) => row.id === el.dataset.id);
  const reply = document.getElementById("prompt-reply");
  if (!item || !reply) return;
  const cfg = Store.api();
  if (!cfg.baseUrl || !cfg.apiKey) {
    reply.textContent = "先在接口设置里填写地址和密钥。";
    return;
  }
  el.disabled = true;
  el.parentElement.querySelector("[data-save-motion]")?.remove();
  reply.textContent = "正在请求…";
  try {
    const content = await Api.complete({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: Api.requestModel(cfg, defaultModelId()),
      protocol: cfg.protocol,
      system: item.system || "按用户给出的提示词作答。看不清图片或材料不足时直接说明，不要编造。",
      user: item.user || item.prompt,
      long: item.category === "html"
    });
    reply.textContent = content || "接口没有返回文字。";
    if (item.tags.includes("动作观察") && content) {
      const html = Api.extractArtwork(content);
      if (html) {
        const save = document.createElement("button");
        save.type = "button";
        save.className = "btn btn-ghost btn-sm";
        save.dataset.saveMotion = "";
        save.textContent = "下载模型生成的 HTML";
        save.onclick = () => {
          const file = document.createElement("a");
          file.href = URL.createObjectURL(new Blob([html], {type:"text/html;charset=utf-8"}));
          file.download = item.id + "-api.html";
          file.click();
          setTimeout(() => URL.revokeObjectURL(file.href), 1000);
        };
        el.after(save);
      }
    }
  } catch (err) {
    reply.textContent = err.message || "请求失败";
  }
  el.disabled = false;
};
Actions["compare-go"] = (el) => {
  const ids = Array.from(document.querySelectorAll("[data-compare]:checked")).map((node) => node.value);
  if (ids.length < 2) { UI.toast("至少选择 2 条已完成记录"); return; }
  if (ids.length > 4) { UI.toast("最多对比 4 条记录"); return; }
  const picked = ids.map((id) => Store.task(id)).filter(Boolean);
  const kinds = new Set(picked.map((task) => task.kind));
  if (kinds.size > 1) { UI.toast("请选择同一种测试再对比"); return; }
  location.href = `compare.html?kind=${picked[0].kind}&ids=${ids.join(",")}`;
};
