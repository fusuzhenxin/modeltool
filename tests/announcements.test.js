const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync("js/announcements.js", "utf8");
const row = (changes = {}) => ({ id: "notice-1", display_mode: "popup", placement: "all", title: "奖品上新", content: "额度清零前兑换\n第二行", link: "/points", button_text: "去兑换", display_date: "2026-12-01", ...changes });
function setup(storage = new Map(), blocked = false) {
  const dialogs = [], timers = [];
  const document = {
    otherOpen: false,
    querySelector: () => document.otherOpen || dialogs.some(dialog => dialog.open),
    addEventListener() {},
    body: { appendChild: dialog => dialogs.push(dialog) },
    createElement() {
      const handlers = {};
      return { open: false, handlers, setAttribute() {}, addEventListener(type, fn) { handlers[type] = fn; },
        showModal() { this.open = true; }, close() { this.open = false; handlers.close(); },
        remove() { dialogs.splice(dialogs.indexOf(this), 1); } };
    }
  };
  const ctx = vm.createContext({ document, URL, setTimeout: fn => timers.push(fn), localStorage: {
    getItem(key) { if (blocked) throw Error("blocked"); return storage.get(key); },
    setItem(key, value) { if (blocked) throw Error("blocked"); storage.set(key, value); }
  } });
  vm.runInContext(source, ctx);
  return { api: vm.runInContext("SiteAnnouncements", ctx), dialogs, storage, document,
    flush() { while (timers.length) timers.shift()(); },
    dismiss(type = "click") { const event = { preventDefault() {}, target: { closest: () => true } }; dialogs[0].handlers[type](event); this.flush(); } };
}

test("弹窗转义文本、保留换行和日期，过滤危险链接、图标与颜色", () => {
  const { api } = setup();
  const html = api.card(row({ title: '<img src=x onerror="bad">', content: "a & b\n下一行", icon: 'javascript:alert(1)', background_color: 'red;bad', link: '//evil.example' }));
  assert.match(html, /&lt;img/);
  assert.match(html, /a &amp; b\n下一行/);
  assert.match(html, /2026-12-01/);
  assert.match(html, /--notice-accent:#65a30d/);
  assert.doesNotMatch(html, /<img src=x|javascript:|href=|red;bad|evil.example/);
  assert.match(api.card(row()), /href="\/points"/);
  assert.match(api.card(row()), /去兑换/);
  assert.doesNotMatch(api.card(row(), true), /href=|autofocus/);
  for (const url of ['javascript:alert(1)', '//evil.example', '/\\evil.example', 'https://user:pass@example.com', '/\t/evil.example']) assert.equal(api.safeURL(url), "");
});

test("关闭后跨刷新与页面不重复弹出，内容更新后重新显示，排期与排序不触发重弹", () => {
  const first = setup();
  first.api.mount([row()], true);
  first.api.mount([row()], true);
  assert.equal(first.dialogs.length, 1);
  first.dismiss();
  const second = setup(first.storage);
  second.api.mount([row({ order: 9, pinned: true, starts_at: "2030-01-01" })], false);
  assert.equal(second.dialogs.length, 0);
  second.api.mount([row({ content: "更新内容" })], false);
  assert.equal(second.dialogs.length, 1);
  second.dismiss("cancel");
  second.api.mount([row({ content: "更新内容" })], true);
  assert.equal(second.dialogs.length, 0);
});

test("弹窗按顺序逐条展示，遵守展示范围和启停；无存储权限时保留页内记忆", () => {
  const env = setup(new Map(), true);
  const rows = [row({ display_mode: "banner" }), row({ id: "home", placement: "home" }), row({ id: "disabled", enabled: false }), row(), row({ id: "second" })];
  env.api.mount(rows, false);
  assert.equal(env.dialogs.length, 1);
  env.dismiss();
  assert.equal(env.dialogs.length, 1);
  env.dismiss();
  assert.equal(env.dialogs.length, 0);
  env.api.mount(rows, false);
  assert.equal(env.dialogs.length, 0);
  env.api.mount(rows, true);
  assert.equal(env.dialogs.length, 1);
});

test("其他对话框打开时延后展示，且未关闭公告不会提前记为已读", () => {
  const env = setup();
  env.document.otherOpen = true;
  env.api.mount([row()], true);
  assert.equal(env.dialogs.length, 0);
  env.document.otherOpen = false;
  env.api.mount([row()], true);
  assert.equal(env.dialogs.length, 1);
  assert.equal(env.storage.size, 0);
  assert.equal(setup(env.storage).api.version(row()), env.api.version(row()));
  const refreshed = setup(env.storage);
  refreshed.api.mount([row()], true);
  assert.equal(refreshed.dialogs.length, 1);
});
