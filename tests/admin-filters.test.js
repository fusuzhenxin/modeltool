const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup() {
  const handlers = {};
  const list = { innerHTML: "" };
  const app = { addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; } };
  const context = vm.createContext({
    document: {
      getElementById(id) { return id === "admin-app" ? app : id === "list-content" ? list : id === "bulk-count" ? null : { addEventListener() {} }; },
      addEventListener(type, handler) { handlers[type] = handler; }
    },
    window: { addEventListener() {} }, setInterval() {}, setTimeout() {}, clearTimeout() {}, URLSearchParams,
    FormData: class { constructor(form) { return new Map(Object.entries(form.values)); } }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../admin/bulk.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/report-quality.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../admin/schedules.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../admin/announcements.js"), "utf8"), context);
  const source = fs.readFileSync(path.join(__dirname, "../admin/admin.js"), "utf8");
  const patched = source.replace(/  start\(\);\s+return \{ refresh: loadPage \};/, "  return { state, visibleRows, testFilters, listContent, listPage, settingsPage, settingsValues, historyQuery, listQuery, selectedRows, savePageSelection, serialize, announcementFields: row => AdminAnnouncements.fields(row, input, area, select, check, timedFields, imageField) };");
  assert.notEqual(patched, source);
  vm.runInContext(patched, context);
  const admin = vm.runInContext("Admin", context);
  admin.handlers = handlers;
  admin.renderedList = list;
  admin.state.tests = [{ id: "site_relay", label: "中转站测试" }, { id: "site_pelican", label: "骑车测试" }];
  admin.state.stations = [{ id: "s", name: "目标站点" }, { id: "other", name: "其他站点" }];
  admin.state.rows = [
    { id: "a", station_id: "s", model: "m", kind: "site_relay", status: "draft", enabled: true },
    { id: "b", station_id: "s", model: "m-extra", kind: "site_relay", status: "draft", enabled: true },
    { id: "c", station_id: "s", model: "m", kind: "site_pelican", status: "draft", enabled: true },
    { id: "d", station_id: "s", model: "m", kind: "site_relay", status: "published", enabled: false },
    { id: "e", station_id: "other", model: "m", kind: "site_relay", status: "draft", enabled: true }
  ];
  return admin;
}

test("公告编辑保留旧横条，提供弹窗字段与实时预览，保存完整配置并允许清空日期", () => {
  const admin = setup();
  const legacy = admin.announcementFields({ id: "old", title: "<公告>", content: "a & b" });
  assert.match(legacy, /value="banner" selected/);
  assert.match(legacy, /&lt;公告&gt;/);
  assert.match(legacy, /a &amp; b/);
  assert.match(legacy, /name="display_date"[^>]+value=""/);
  const values = { title: "更新", content: "第一行\n第二行", link: "/points", placement: "home", tone: "success", background_color: "#65a30d", text_color: "#ffffff", display_mode: "popup", icon: "https://example.com/icon.png", display_date: "2026-12-01", button_text: "去兑换", enabled: "on", pinned: "on", starts_at: "", ends_at: "", order: "5" };
  const fields = admin.announcementFields(values);
  for (const key of ["display_mode", "icon", "display_date", "button_text"]) assert.match(fields, new RegExp(`name="${key}"`));
  assert.match(fields, /data-notice-preview/);
  const saved = admin.serialize({ values }, "announcements");
  for (const key of ["display_mode", "icon", "display_date", "button_text", "link", "content"]) assert.equal(saved[key], values[key]);
  assert.equal(saved.order, 5);
  assert.equal(saved.enabled, true);
  assert.equal(saved.pinned, true);
  assert.equal(admin.serialize({ values: { ...values, display_date: "" } }, "announcements").display_date, null);
});

test("检测设置区分自动、单次无上限和每日额度，并正确保存 0", () => {
  const admin=setup();
  const html=admin.settingsPage({daily_calls:0,daily_tokens:0,output_token_limit:0,paused:false});
  assert.match(html,/name="output_token_limit"/);
  assert.match(html,/本站不发送输出长度限制/);
  for (const [value,expected] of [["",null],["0",0],["16384",16384]]) {
    const values=admin.settingsValues(new Map([["daily_calls","0"],["daily_tokens","0"],["output_token_limit",value]]));
    assert.equal(values.output_token_limit,expected);
    assert.equal(values.daily_tokens,0);
  }
});

test("三个页面支持模型、测试项、状态和搜索取交集，模型精确匹配", () => {
  for (const route of ["jobs", "schedules", "reports"]) {
    const admin = setup();
    Object.assign(admin.state, { route, modelFilter: "m", testFilter: "site_relay", search: "目标", filter: route === "schedules" ? "enabled" : "draft" });
    if (route === "schedules") assert.equal(JSON.stringify(admin.visibleRows().map(row => row.id)), '["a"]', route);
    else assert.deepEqual(Object.fromEntries(new URLSearchParams(admin.listQuery())),
      {page:"1", page_size:"20", model:"m", kind:"site_relay", status:"draft", q:"目标"});
    const html = admin.testFilters();
    assert.match(html, /id="model-filter"/);
    assert.match(html, /id="test-filter"/);
    assert.match(html, /value="m" selected/);
    assert.match(html, /value="site_relay" selected/);
  }
});

test("其他模块不显示或应用模型、测试项筛选", () => {
  const admin = setup();
  Object.assign(admin.state, { route: "stations", modelFilter: "missing", testFilter: "missing" });
  assert.equal(admin.visibleRows().length, 5);
  assert.equal(admin.testFilters(), "");
});

test("历史测试和旧骑车报告可分别筛选，明确 kind 优先", () => {
  const admin = setup();
  Object.assign(admin.state, { route: "reports", rows: [
    { id: "legacy" }, { id: "old-art", artwork: { mode: "svg" } },
    { id: "new-art", kind: "site_pelican", artwork: { mode: "svg" } }
  ] });
  for (const [kind, expected] of [["legacy", "legacy"], ["pelican", "old-art"], ["site_pelican", "new-art"]]) {
    admin.state.testFilter = kind;
    assert.equal(new URLSearchParams(admin.listQuery()).get("kind"), kind);
    assert.ok(admin.state.rows.some(row => row.id === expected));
  }
  assert.match(admin.testFilters(), /历史测试（未标注项目）/);
});

test("选项去重、转义，并保留刷新后暂时无记录的已选模型和测试项", () => {
  const admin = setup();
  Object.assign(admin.state, { route: "jobs", modelFilter: 'missing"<img>', testFilter: "retired", rows: [{ model: "m", kind: "retired" }, { model: "m", kind: "retired" }] });
  const html = admin.testFilters();
  assert.equal((html.match(/value="m"/g) || []).length, 1);
  assert.equal((html.match(/value="retired"/g) || []).length, 1);
  assert.match(html, /value="missing&quot;&lt;img&gt;" selected/);
  assert.doesNotMatch(html, /<img>/);
  admin.state.rows = [];
  assert.equal(new URLSearchParams(admin.listQuery()).get("model"), 'missing"<img>');
  assert.match(admin.listContent(), /没有符合条件的记录/);
});

test("过滤发生在分页之前，批量条数使用筛选结果", () => {
  const admin = setup();
  Object.assign(admin.state, { route: "schedules", modelFilter: "m", rows: Array.from({ length: 30 }, (_, i) => ({ id: "r" + i, station_id: "s", model: i % 2 ? "other" : "m", kind: "site_relay", status: "queued" })) });
  let html = admin.listContent();
  assert.equal((html.match(/data-bulk-id=/g) || []).length, 12);
  assert.doesNotMatch(html, /data-bulk-id="r1"/);
  admin.state.page = 2;
  html = admin.listContent();
  assert.equal((html.match(/data-bulk-id=/g) || []).length, 3);
  assert.match(html, /data-bulk-id="r24"/);
  assert.equal(admin.visibleRows().length, 15);
});

test("实际 change 事件更新筛选、回到首页并清空旧选择与批量结果", async () => {
  for (const route of ["jobs", "schedules", "reports"]) {
    for (const [id, key, value] of [["model-filter", "modelFilter", "m"], ["test-filter", "testFilter", "site_relay"], ["filter", "filter", route === "schedules" ? "enabled" : "draft"]]) {
      const admin = setup();
      Object.assign(admin.state, { route, page: 4, bulkResult: { count: 1 } });
      admin.state.selected.add("b");
      await admin.handlers.change({ target: { id, value, dataset: {}, hasAttribute() { return false; } } });
      assert.equal(admin.state[key], value);
      assert.equal(admin.state.page, 1);
      assert.equal(admin.state.selected.size, 0);
      assert.equal(admin.state.bulkResult, null);
      if (route === "schedules") assert.match(admin.renderedList.innerHTML, /共 \d+ 条记录/);
      else {
        assert.match(admin.renderedList.innerHTML, /正在查询/);
        assert.doesNotMatch(admin.renderedList.innerHTML, /data-bulk-id/);
      }
    }
  }
});

test("搜索事件保留模型与测试项条件，并重置分页和旧选择", () => {
  for (const route of ["jobs", "schedules", "reports"]) {
    const admin = setup();
    Object.assign(admin.state, { route, modelFilter: "m", testFilter: "site_relay", page: 3, bulkResult: { count: 1 } });
    admin.state.selected.add("b");
    admin.handlers.input({ target: { id: "search", value: "目标" } });
    assert.equal(admin.state.search, "目标");
    assert.equal(admin.state.modelFilter, "m");
    assert.equal(admin.state.testFilter, "site_relay");
    assert.equal(admin.state.page, 1);
    assert.equal(admin.state.selected.size, 0);
    assert.equal(admin.state.bulkResult, null);
    if (route === "schedules") {
      assert.equal(JSON.stringify(admin.visibleRows().map(row => row.id)), '["a","d"]');
      assert.match(admin.renderedList.innerHTML, /共 2 条记录/);
    } else {
      assert.equal(new URLSearchParams(admin.listQuery()).get("q"), "目标");
      assert.doesNotMatch(admin.renderedList.innerHTML, /data-bulk-id/);
    }
  }
});

test("全选筛选结果跨页且仅选择匹配记录，翻页保留筛选与勾选", async () => {
  for (const route of ["jobs", "schedules", "reports"]) {
    const admin = setup();
    Object.assign(admin.state, { route, modelFilter: "m", testFilter: "site_relay", rows: Array.from({ length: 50 }, (_, i) => ({ id: "r" + i, station_id: "s", model: i % 2 ? "other" : "m", kind: "site_relay", status: "draft" })) });
    const click = async (action) => {
      const button = { dataset: { action } };
      await admin.handlers.click({ target: { closest() { return button; } } });
    };
    if (route !== "schedules") {
      const matches = admin.state.rows.filter(row => row.model === "m");
      admin.state.rows = matches.slice(0, 20);
      await click("bulk-filter");
      admin.savePageSelection();
      admin.state.rows = matches.slice(20);
      await click("bulk-filter");
      assert.deepEqual(Array.from(admin.selectedRows(), row => row.id), matches.map(row => row.id));
      assert.match(admin.listContent(), /选择本页全部记录/);
      continue;
    }
    admin.state.selected.add("r1");
    await click("bulk-filter");
    assert.equal(JSON.stringify([...admin.state.selected]), JSON.stringify(Array.from({ length: 25 }, (_, i) => "r" + i * 2)));
    await click("next");
    assert.equal(admin.state.page, 2);
    assert.equal(admin.state.modelFilter, "m");
    assert.equal(admin.state.testFilter, "site_relay");
    assert.equal((admin.renderedList.innerHTML.match(/data-bulk-id=/g) || []).length, 12);
    assert.match(admin.renderedList.innerHTML, /data-bulk-id="r24"[^>]*checked/);
    assert.doesNotMatch(admin.renderedList.innerHTML, /data-bulk-id="r1"/);
    await click("prev");
    assert.equal(admin.state.page, 1);
    assert.match(admin.renderedList.innerHTML, /data-bulk-id="r0"[^>]*checked/);
    assert.equal(admin.state.selected.size, 25);
  }
});

test("三个页面的完整工具栏包含两个筛选，重新渲染保留已选条件", () => {
  for (const route of ["jobs", "schedules", "reports"]) {
    const admin = setup();
    Object.assign(admin.state, { route, modelFilter: "m", testFilter: "site_relay", rows: [] });
    const html = admin.listPage();
    assert.match(html, /test-filter-toolbar/);
    assert.match(html, /id="model-filter"/);
    assert.match(html, /id="test-filter"/);
    assert.match(html, /value="m" selected/);
    assert.match(html, /value="site_relay" selected/);
  }
});

test("历史明细按服务端总数翻页，返回第二页也展示全部当前记录", () => {
  const admin=setup();
  Object.assign(admin.state,{route:"jobs",historyMode:true,page:2,historyData:{total:305,pages:26,models:["old-model"],kinds:["site_trace"]},rows:[{id:"old-failure",station_id:"s",model:"old-model",kind:"site_trace",status:"failed",stat_outcome:"upstream",error:"HTTP 502",created:1}]});
  const html=admin.listContent();
  assert.match(html,/共 305 条记录/);
  assert.match(html,/2 \/ 26/);
  assert.match(html,/data-bulk-id="old-failure"/);
  assert.match(html,/计入接口失败/);
  assert.match(html,/选择本页全部记录/);
  assert.doesNotMatch(html,/全选筛选结果|展示最近 300 条/);
  const toolbar=admin.listPage();
  assert.match(toolbar,/id="station-filter"/);
  assert.match(toolbar,/id="exclusion-filter"/);
  assert.match(toolbar,/id="history-start"/);
  assert.match(toolbar,/value="old-model"/);
});

test("历史筛选包含精确模型、排除状态和北京时间日期，保留跨页勾选数据", () => {
  const admin=setup();
  Object.assign(admin.state,{route:"jobs",historyMode:true,page:3,modelFilter:"gpt 6",testFilter:"site_relay",stationFilter:"s",exclusionFilter:"included",filter:"failed",startDate:"2026-11-24",endDate:"2026-11-30",search:"HTTP 502"});
  const query=new URLSearchParams(admin.historyQuery());
  assert.deepEqual(Object.fromEntries(query),{page:"3",page_size:"20",station_id:"s",model:"gpt 6",kind:"site_relay",status:"failed",exclusion:"included",q:"HTTP 502",start:"2026-11-24",end:"2026-11-30"});
  admin.state.pageSelection.set("previous",{id:"previous",model:"old"});
  admin.state.pageSelection.set("unselected",{id:"unselected"});
  admin.state.rows=[{id:"current",model:"new"}];
  admin.state.selected=new Set(["previous","current"]);
  assert.equal(JSON.stringify(admin.selectedRows().map(row=>row.id)),JSON.stringify(["previous","current"]));
});

test("历史第二页勾选全页不会切片为空，已排除记录提供恢复入口", async () => {
  const admin=setup();
  const row={id:"old",model:"m",station_id:"s",kind:"site_relay",status:"failed",exclusion:{active:true,reason:"test_invalid"}};
  Object.assign(admin.state,{route:"jobs",historyMode:true,page:2,historyData:{pages:2,total:13},rows:[row]});
  await admin.handlers.change({target:{id:"",dataset:{},checked:true,hasAttribute:name=>name==="data-bulk-page"}});
  assert.equal(JSON.stringify([...admin.state.selected]),'["old"]');
  const html=admin.listContent();
  assert.match(html,/已排除统计/);
  assert.match(html,/data-action="restore-job"/);
  assert.match(html,/data-bulk-id="old"[^>]*checked/);
});
