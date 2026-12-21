const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require("node:path").join(__dirname, "../js/public-data.js"), "utf8");

async function load(fetch, backend = true) {
  const ctx = vm.createContext({ fetch, URLSearchParams, AbortController, setTimeout: () => 1, clearTimeout: () => {}, document: { querySelector: () => backend ? {} : null } });
  vm.runInContext(source, ctx);
  await vm.runInContext("PublicData.load()", ctx);
  return vm.runInContext("PublicData", ctx);
}
test("静态预览 404 保留演示模式，真实后台故障进入明确空状态", async () => {
  const staticData = await load(async () => ({ status: 404 }), false);
  assert.equal(staticData.live, false);
  const unavailable = await load(async () => ({ status: 500, ok: false }));
  assert.equal(unavailable.live, true);
  assert.equal(unavailable.failed, true);
  assert.equal(unavailable.reports.length, 0);
});
test("后台的空数组是有效数据，不能用模拟报告补齐", async () => {
  const data = await load(async () => ({ status: 200, ok: true, json: async () => ({ mode: "live", reports: [], stations: [], announcements: [], ads: [] }) }));
  assert.equal(data.live, true);
  assert.equal(data.failed, false);
  assert.equal(data.reports.length, 0);
});

test("概览请求使用精简数据，默认请求仍保留完整报告", async () => {
  for (const summary of [false, true]) {
    let url;
    const ctx = vm.createContext({ URLSearchParams, fetch: async (value) => { url = value; return { ok: true, json: async () => ({ mode: "live", reports: [], stations: [] }) }; }, AbortController, setTimeout: () => 1, clearTimeout() {}, document: { querySelector: () => ({}) } });
    vm.runInContext(source, ctx);
    await vm.runInContext(`PublicData.load(${summary})`, ctx);
    assert.equal(url, "/api/public/bootstrap" + (summary ? "?summary=true" : ""));
  }
});

test("独立页面只请求公告与广告配置", async () => {
  let url;
  const ctx = vm.createContext({ URLSearchParams, location: { search: "?view=stability&id=unused" }, fetch: async (value) => { url = value; return { ok: true, json: async () => ({ mode: "live", reports: [], stations: [], announcements: [], ads: [{ placement: "hero" }] }) }; }, AbortController, setTimeout: () => 1, clearTimeout() {}, document: { querySelector: () => ({}) } });
  vm.runInContext(source, ctx);
  await vm.runInContext("PublicData.load(false, true)", ctx);
  assert.equal(url, "/api/public/bootstrap?content_only=true");
  assert.equal(vm.runInContext("PublicData.ads[0].placement", ctx), "hero");
});

test("请求未完成时明确标记加载中，禁止回退演示报告", async () => {
  let resolve;
  let calls = 0;
  const ctx = vm.createContext({ URLSearchParams, fetch: () => { calls++; return new Promise((done) => { resolve = done; }); }, AbortController, setTimeout: () => 1, clearTimeout: () => {}, document: { querySelector: () => ({}) } });
  vm.runInContext(source, ctx);
  const pending = vm.runInContext("PublicData.load()", ctx);
  const same = vm.runInContext("PublicData.load()", ctx);
  const data = vm.runInContext("PublicData", ctx);
  assert.equal(data.loading, true);
  assert.equal(data.live, true);
  assert.equal(data.failed, false);
  assert.equal(data.reports.length, 0);
  assert.equal(calls, 1);
  resolve({ status: 200, ok: true, json: async () => ({ mode: "live", reports: [], stations: [] }) });
  await Promise.all([pending, same]);
  assert.equal(data.loading, false);
});

test("请求失败和静态预览 404 均结束加载状态", async () => {
  const failed = await load(async () => { throw new Error("offline"); });
  assert.equal(failed.loading, false);
  assert.equal(failed.live, true);
  assert.equal(failed.failed, true);
  const preview = await load(async () => ({ status: 404 }), false);
  assert.equal(preview.loading, false);
  assert.equal(preview.live, false);
});

test("滚动公告保留展示范围、转义文本和颜色边界，重复内容不进入朗读与键盘导航", () => {
  const ctx = vm.createContext({ UI: {
    icon: () => "",
    esc: (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
  } });
  vm.runInContext(source, ctx);
  const data = vm.runInContext("PublicData", ctx);
  data.announcements = [
    { title: "首页专用", content: "仅首页", placement: "home", tone: "info" },
    { title: "这是弹窗", content: "不进入横条", display_mode: "popup", placement: "all" },
    { title: "<script>", content: "a & b", link: "https://example.com", placement: "all", tone: "success", background_color: "#aabbcc", text_color: 'red;\" onclick=\"bad' }
  ];
  const other = data.notices(false);
  assert.doesNotMatch(other, /首页专用|<script>|onclick/);
  assert.doesNotMatch(other, /这是弹窗|不进入横条/);
  assert.match(other, /--announcement-bg:#aabbcc/);
  assert.match(other, /&lt;script&gt;/);
  assert.match(other, /a &amp; b/);
  assert.match(other, /aria-hidden="true"/);
  assert.match(other, /tabindex="-1"/);
  assert.match(other, /type="checkbox"/);
  assert.match(data.notices(true), /首页专用/);
});


test("报告详情仅请求当前 ID，避免下载所有报告明细", async () => {
  let url;
  const ctx = vm.createContext({ URLSearchParams, location: { search: "?id=report-123" }, fetch: async (value) => { url = value; return { ok: true, json: async () => ({ mode: "live", reports: [], stations: [] }) }; }, AbortController, setTimeout: () => 1, clearTimeout() {}, document: { querySelector: () => ({}) } });
  vm.runInContext(source, ctx);
  await vm.runInContext("PublicData.load(false)", ctx);
  assert.equal(url, "/api/public/bootstrap?report_id=report-123");
});

test("广告配置独立去重，报告请求不更新广告或签发统计凭据", async () => {
  const requests = new Map();
  const ctx = vm.createContext({ URLSearchParams, AbortController, setTimeout: () => 1, clearTimeout() {}, document: { querySelector: () => ({}) },
    fetch: url => new Promise(done => { assert.equal(requests.has(url), false); requests.set(url, done); }) });
  vm.runInContext(source, ctx);
  const content = vm.runInContext("PublicData.loadContent()", ctx);
  const duplicate = vm.runInContext("PublicData.loadContent()", ctx);
  const reports = vm.runInContext("PublicData.load(true, false, true)", ctx);
  assert.equal(requests.size, 2);
  requests.get("/api/public/bootstrap?content_only=true")({ ok: true, json: async () => ({ mode: "live", ads: [{ id: "live-ad" }], announcements: [] }) });
  await Promise.all([content, duplicate]);
  assert.equal(vm.runInContext("PublicData.loading && PublicData.contentReady", ctx), true);
  requests.get("/api/public/bootstrap?summary=true&reports_only=true")({ ok: true, json: async () => ({ mode: "live", reports: [{ id: "report" }], stations: [], ads: [], announcements: [] }) });
  await reports;
  assert.equal(vm.runInContext("PublicData.ads[0].id", ctx), "live-ad");
  assert.equal(vm.runInContext("PublicData.reports[0].id", ctx), "report");
});
