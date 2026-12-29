const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");
const pages = fs.readFileSync(path.join(root, "js/pages.js"), "utf8");
const publicSource = fs.readFileSync(path.join(root, "js/public-data.js"), "utf8");
const engineSource = fs.readFileSync(path.join(root, "js/engine.js"), "utf8");
const turn = () => new Promise(setImmediate);

function client({ manualContent = false } = {}) {
  let resolve, resolveContent;
  const writes = [], mounted = [], requests = [];
  const overview = { innerHTML: "loading" }, notices = {};
  const element = { set innerHTML(value) { writes.push(value); } };
  const ctx = vm.createContext({
    window: { __vdVisit: true }, Store: { init: async () => {} },
    UI: { bind() {}, shell: (page, body) => `navigation:${page}:${body}` },
    document: {
      querySelector: (selector) => selector.includes("modeltool-backend") ? {} : null,
      getElementById: (id) => ({ app: element, "home-public-overview": overview, "public-notices": notices })[id] || null
    },
    location: { search: "" }, URLSearchParams,
    fetch: (url) => {
      requests.push(url);
      if (url.includes("content_only=true")) return manualContent
        ? new Promise(done => { resolveContent = done; })
        : Promise.resolve({ ok: true, json: async () => ({ mode: "live", ads: [], announcements: [] }) });
      return new Promise((done) => { resolve = done; });
    },
    AbortController, setTimeout: () => 1, clearTimeout() {}, clearInterval() {}, applyHead() {}
  });
  vm.runInContext(publicSource, ctx);
  vm.runInContext(pages.slice(0, pages.indexOf("function qs()")), ctx);
  vm.runInContext(pages.slice(pages.indexOf("const Pages = {"), pages.indexOf("  home() {")) + "};", ctx);
  const realPages = vm.runInContext("Pages", ctx);
  Object.assign(realPages, {
    home: () => `homepage:${vm.runInContext("PublicData.loading", ctx) ? "loading" : "ready"}`,
    setup: () => "editable form", relays: () => "reports:ready",
    mount: Object.fromEntries(["home", "setup", "relays"].map((page) => [page, () => mounted.push(page)]))
  });
  ctx.RelayDirectory = { overview: () => "real public overview" };
  return { ctx, writes, mounted, overview, notices, requests,
    finishContent: response => resolveContent(response || { ok: true, json: async () => ({ mode: "live", ads: [], announcements: [] }) }),
    finish: (response) => resolve(response || { status: 200, ok: true, json: async () => ({ mode: "live", reports: [], stations: [], days: {}, groups: [], page_size: 6, counts: {}, latest: [] }) }) };
}

test("独立工具和静态案例只加载公告广告，指纹检测仍加载指纹库", async () => {
  for (const page of ["trace", "traceHistory", "detect", "relay", "basic", "pelican", "candy", "setup",
    "run", "result", "works", "work", "status", "claude", "prompts", "guide", "compare", "cooperate",
    "records", "tasks", "points", "lottery", "login", "relayApply", "proposals", "examples", "newTool"]) {
    const c = client();
    c.ctx.location.search = page === "examples" ? "?id=claude-opus-5" : "?id=local";
    vm.runInContext("Pages", c.ctx)[page] = () => page;
    let bankLoads = 0;
    c.ctx.Trace = { loadBank: async () => { bankLoads++; } };
    const ready = vm.runInContext(`App.start("${page}")`, c.ctx);
    await turn();
    assert.deepEqual(c.requests, ["/api/public/bootstrap?content_only=true"], page);
    await ready;
    assert.equal(bankLoads, page === "trace" ? 1 : 0);
    assert.deepEqual(c.writes, [page]);
  }
});

test("首页、日报、单条报告和统计页按用途选择请求", async () => {
  for (const [page, search, expected] of [
    ["home", "", "home-overview"],
    ["relays", "?station=a.test&page=2", "daily-reports?station=a.test&page=2"],
    ["relays", "?id=one", "bootstrap?reports_only=true&report_id=one"],
    ["relays", "?view=stability", null],
    ["relays", "?view=artworks", "artworks"],
    ["relays", "?view=artworks&q=abc&mode=svg&page=2", "artworks?mode=svg&q=abc&page=2"],
    ["stations", "", "station-directory"],
    ["stations", "?page=2&date=2026-12-10&q=a&category=warn", "station-directory?date=2026-12-10&category=warn&q=a&page=2"],
    ["examples", "", "example-reports"]
  ]) {
    const c = client();
    c.ctx.location.search = search;
    vm.runInContext("Pages", c.ctx)[page] = () => page;
    const ready = vm.runInContext(`App.start("${page}")`, c.ctx);
    await turn();
    const urls = ["/api/public/bootstrap?content_only=true"];
    if (expected) urls.push("/api/public/" + expected);
    assert.deepEqual(c.requests, urls, page + search);
    if (expected?.startsWith("artworks")) c.finish({ ok: true, json: async () =>
      ({ reports: [], stations: [], page: 1, pages: 1, total: 0, page_size: 8 }) });
    else if (expected) c.finish();
    await ready;
    assert.equal(c.writes.at(-1), page);
    assert.equal(vm.runInContext("PublicData.failed", c.ctx), false);
  }
});

test("前台启动后所有模型默认不发送输出上限，不增加个人配置入口", async () => {
  const c = client();
  c.ctx.location = { protocol: "https:", origin: "https://fixture.invalid", search: "" };
  c.ctx.URL = URL;
  vm.runInContext(engineSource, c.ctx);
  const forwarded = c.ctx.fetch;
  const sent = [];
  c.ctx.fetch = async (url, options) => {
    if (!url.endsWith("/api/chat")) return forwarded(url, options);
    sent.push(JSON.parse(options.body).payload);
    return { status: 200, ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: "A" } }] }) };
  };
  const ready = vm.runInContext('App.start("setup")', c.ctx);
  await turn();
  assert.equal(vm.runInContext("Api.outputTokenLimit", c.ctx), 0);
  for (const model of ["gpt-6-astra", "claude-sonnet-5", "deepseek-reasoner", "custom-thinking-alias"]) {
    c.ctx.testModel = model;
    assert.equal(await vm.runInContext('Api.complete({baseUrl:"https://upstream.invalid/v1",apiKey:"fixture-key",model:testModel,system:"只回复字母",user:"选择题"})', c.ctx), "A");
  }
  assert.equal(sent.length, 4);
  assert.ok(sent.every(payload => !("max_tokens" in payload) && !("max_completion_tokens" in payload)));
  assert.doesNotMatch(pages, /api-output-limit/);
  await ready;
});

test("稳定性观察先挂载统计，赞助配置返回后独立展示且不重建页面", async () => {
  const c = client({ manualContent: true });
  c.ctx.location = { search: "?view=stability" };
  const ads = [];
  c.ctx.Ads = { mount: () => ads.push(vm.runInContext("PublicData.ads.length", c.ctx)) };
  const startup = vm.runInContext('App.start("relays")', c.ctx);
  await turn();
  assert.deepEqual(c.writes, ["reports:ready"]);
  assert.deepEqual(c.mounted, ["relays"]);
  assert.deepEqual(ads, [0]);
  c.finishContent({ ok: true, json: async () => ({ mode: "live", reports: [], stations: [], announcements: [], ads: [{ placement: "hero" }, { placement: "footer" }] }) });
  await startup;
  assert.deepEqual(ads, [0, 2]);
  assert.deepEqual(c.writes, ["reports:ready"]);
  assert.deepEqual(c.mounted, ["relays"]);
});

test("慢接口未返回时首页与状态组件已经挂载，数据返回仅更新统计", async () => {
  const c = client();
  const startup = vm.runInContext('App.start("home")', c.ctx);
  await turn();
  assert.deepEqual(c.writes, ["homepage:loading"]);
  assert.deepEqual(c.mounted, ["home"]);
  assert.match(vm.runInContext("Pages.publicOverview()", c.ctx), /正在加载公开检测数据/);
  c.finish(); await startup;
  assert.deepEqual(c.writes, ["homepage:loading"]);
  assert.equal(c.overview.innerHTML, "real public overview");
  assert.deepEqual(c.mounted, ["home"]);
});

test("表单先可操作，后台返回不会重建表单或重复挂载", async () => {
  const c = client({ manualContent: true });
  const startup = vm.runInContext('App.start("setup")', c.ctx);
  await turn();
  assert.deepEqual(c.writes, ["editable form"]);
  assert.deepEqual(c.mounted, ["setup"]);
  c.finishContent(); await startup;
  assert.deepEqual(c.writes, ["editable form"]);
  assert.deepEqual(c.mounted, ["setup"]);
});

test("数据页先显示可用导航，返回前不渲染任何报告", async () => {
  const c = client();
  const startup = vm.runInContext('App.start("relays")', c.ctx);
  await turn();
  assert.equal(c.writes.length, 1);
  assert.match(c.writes[0], /navigation:relays:.*正在加载页面数据/);
  assert.deepEqual(c.mounted, []);
  c.finish(); await startup;
  assert.equal(c.writes[1], "reports:ready");
  assert.deepEqual(c.mounted, ["relays"]);
});

test("较早启动的慢请求不能覆盖随后选择的页面", async () => {
  const c = client();
  const home = vm.runInContext('App.start("home")', c.ctx);
  await turn();
  const relays = vm.runInContext('App.start("relays")', c.ctx);
  await turn();
  c.finish(); await Promise.all([home, relays]);
  assert.equal(c.writes.at(-1), "reports:ready");
  assert.deepEqual(c.mounted, ["home", "relays"]);
  assert.equal(c.overview.innerHTML, "loading");
});

test("接口失败保留可用首页，并显示失败提示而非零统计", async () => {
  const c = client();
  const startup = vm.runInContext('App.start("home")', c.ctx);
  await turn(); c.finish({ status: 503, ok: false }); await startup;
  assert.equal(c.writes.length, 1);
  assert.equal(vm.runInContext("PublicData.failed && PublicData.live && !PublicData.loading", c.ctx), true);
  assert.match(c.overview.innerHTML, /暂时无法加载/);
  assert.match(c.notices.innerHTML, /当前不显示检测统计/);
  assert.doesNotMatch(c.overview.innerHTML, /real public overview/);
});

test("广告先于慢报告显示，报告完成不会清空或重新挂载广告", async () => {
  const c = client({ manualContent: true });
  const ads = [];
  c.ctx.Ads = { mount: () => ads.push(vm.runInContext("PublicData.ads.length", c.ctx)) };
  const startup = vm.runInContext('App.start("home")', c.ctx);
  await turn();
  c.finishContent({ ok: true, json: async () => ({ mode: "live", ads: [{ placement: "hero" }], announcements: [] }) });
  await turn();
  assert.equal(vm.runInContext("PublicData.loading", c.ctx), true);
  assert.deepEqual(ads, [0, 1]);
  assert.deepEqual(c.writes, ["homepage:loading"]);
  c.finish(); await startup;
  assert.deepEqual(ads, [0, 1]);
  assert.equal(vm.runInContext("PublicData.ads.length", c.ctx), 1);
  assert.equal(c.overview.innerHTML, "real public overview");
});

test("首页统计故障不阻止广告和公告独立显示，页面不重建", async () => {
  const c = client({ manualContent: true });
  const ads = [];
  c.ctx.Ads = { mount: () => ads.push(vm.runInContext("PublicData.ads.length", c.ctx)) };
  const startup = vm.runInContext('App.start("home")', c.ctx);
  await turn();
  c.finish({ status: 503, ok: false });
  await turn();
  c.finishContent({ ok: true, json: async () => ({ mode: "live", ads: [{ placement: "hero" }], announcements: [] }) });
  await startup;
  assert.deepEqual(c.writes, ["homepage:loading"]);
  assert.deepEqual(ads, [0, 1]);
  assert.equal(vm.runInContext("PublicData.contentReady && PublicData.failed", c.ctx), true);
});
