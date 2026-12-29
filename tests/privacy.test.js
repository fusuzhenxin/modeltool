const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function runtime(cookie = '') {
  const scripts = [], listeners = {}, requests = [];
  const document = { cookie, readyState: 'loading', addEventListener: (name, cb) => { listeners[name] = cb; },
    getElementById: () => null, createElement: () => ({ dataset: {} }), head: { appendChild: el => scripts.push(el) } };
  const context = vm.createContext({ document, window: {}, location: { pathname: '/privacy.html', protocol: 'https:', hostname: 'www.modeltool.cn' },
    fetch: async (...args) => { requests.push(args); return { ok: true }; }, console });
  vm.runInContext(fs.readFileSync('js/privacy.js', 'utf8'), context);
  return { context, scripts, document, requests, api: vm.runInContext('Privacy', context), listeners };
}

test('正常加载原有统计且不再依赖旧版弹窗选择', () => {
  for (const cookie of ['', 'modeltool_privacy=necessary-v1', 'modeltool_privacy=optional-v0', 'modeltool_privacy=%zz']) {
    const r = runtime(cookie);
    r.api.loadAnalytics();
    assert.equal(r.scripts.length, 3);
    assert.equal(r.requests.length, 0);
    assert.equal(r.document.cookie, cookie);
  }
});

test('原有统计脚本只加载一次，不增加新的第三方服务', () => {
  const r = runtime('other=1; modeltool_privacy=optional-v1');
  r.api.loadAnalytics(); r.api.loadAnalytics();
  assert.equal(r.scripts.length, 3);
  assert.equal(r.scripts[2].dataset.websiteId, 'c0a6b700-a6a3-4e75-a29f-de5b110ec9aa');
  assert.deepEqual(r.scripts.map(script => new URL(script.src).hostname), ['www.googletagmanager.com', 'www.googletagmanager.com', 'un.howtoken.tech']);
});

test('隐私说明脚本挂载时不创建弹窗或修改用户选择', () => {
  const r = runtime();
  r.document.body = { appendChild() { throw new Error('no banner or consent dialog should be created'); } };
  r.listeners.DOMContentLoaded();
  assert.equal(r.scripts.length, 3);
  assert.equal(r.document.cookie, '');
  assert.equal(r.requests.length, 0);
});

test('所有前台页面保留隐私入口和正常统计加载器，不提供统计选择弹窗', () => {
  for (const name of fs.readdirSync('.').filter(name => name.endsWith('.html'))) {
    const html = fs.readFileSync(name, 'utf8');
    if (!html.includes('js/pages.js')) continue;
    assert.match(html, /href="privacy\.html"/, name);
    assert.match(html, /src="js\/privacy\.js\?/, name);
    assert.doesNotMatch(html, /data-privacy-settings|data-privacy-choice/, name);
    assert.doesNotMatch(html, /<script[^>]*src="https:\/\/(?:www\.googletagmanager\.com|un\.howtoken\.tech)/, name);
  }
});

test('清除本机数据只删除本站记录，取消时不操作任何数据', async () => {
  const r = runtime();
  function storage() {
    const values = new Map([['model-eval-endpoint-v1', 'encrypted-key'], ['modeltool-trace-last', 'summary'], ['unrelated-widget', 'keep']]);
    return { values, get length() { return values.size; }, key: index => [...values.keys()][index], removeItem: key => values.delete(key) };
  }
  const local = storage(), session = storage(), messages = [], deleted = [];
  r.context.localStorage = local;
  r.context.sessionStorage = session;
  r.context.window.confirm = () => false;
  r.document.getElementById = id => id === 'privacy-status' ? { set textContent(value) { messages.push(value); } } : null;
  r.context.indexedDB = { deleteDatabase(name) { deleted.push(name); const request = {}; queueMicrotask(() => request.onsuccess()); return request; } };
  await r.api.clearLocalData();
  assert.equal(local.length, 3);
  assert.equal(deleted.length, 0);
  r.context.window.confirm = () => true;
  await r.api.clearLocalData();
  assert.deepEqual([...local.values.keys()], ['unrelated-widget']);
  assert.deepEqual([...session.values.keys()], ['unrelated-widget']);
  assert.deepEqual(deleted, ['model-eval-seal-v1', 'modeltool-trace-detector']);
  assert.match(messages.at(-1), /服务器数据未删除/);
});

test('加密数据库被其他标签页占用时不误报完全删除', async () => {
  const r = runtime(), messages = [];
  r.context.window.confirm = () => true;
  r.context.localStorage = r.context.sessionStorage = { length: 0 };
  r.document.getElementById = id => id === 'privacy-status' ? { set textContent(value) { messages.push(value); } } : null;
  r.context.indexedDB = { deleteDatabase() { const request = {}; queueMicrotask(() => request.onblocked()); return request; } };
  await r.api.clearLocalData();
  assert.match(messages.at(-1), /其他标签页占用/);
});
