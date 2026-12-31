const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const legacyKey = "model-eval-endpoint-v1";
const endpointKey = "model-eval-profiles-v3";
const source = fs.readFileSync(path.join(__dirname, "../js/store.js"), "utf8");
const first = { baseUrl: "https://a.example/v1", apiKey: "test-only-first", modelOverride: "model-a" };
const second = { baseUrl: "https://b.example/v1", apiKey: "test-only-second", modelOverride: "model-b" };

// Share storage and a real browser-style encryption key across simulated page loads.
async function browser() {
  const storage = new Map();
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value)
  };
  const key = await webcrypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  function request(result) {
    const req = { result };
    queueMicrotask(() => req.onsuccess());
    return req;
  }
  const indexedDB = { open: () => request({
    transaction: () => ({ objectStore: () => ({ get: () => request(key) }) }),
    close() {}
  }) };
  async function open() {
    const store = vm.runInNewContext(source + "\nStore", {
      localStorage, indexedDB, crypto: webcrypto, URL, TextEncoder, TextDecoder, btoa, atob
    });
    await store.init();
    return store;
  }
  return { open, storage, localStorage };
}

test("旧版加密配置保留原密文，新增和切换后分别记住地址、密钥及模型", async () => {
  const { open, storage } = await browser();
  await (await open()).saveApi(first);
  const { apiKey } = JSON.parse(storage.get(endpointKey)).profiles[0];
  const legacy = JSON.stringify({ ...first, apiKey, v: 2 });
  storage.delete(endpointKey);
  storage.set(legacyKey, legacy);
  const store = await open();
  assert.equal(storage.get(legacyKey), legacy);
  assert.equal(storage.has(endpointKey), false);
  assert.deepEqual({ ...store.api() }, first);
  await store.saveApi({ ...second, id: "", name: "备用" });
  const [a, b] = store.apiProfiles();
  assert.equal(a.name, "a.example");
  assert.equal(b.active, true);
  assert.ok(!("apiKey" in a) && !("apiKey" in b));
  const raw = storage.get(endpointKey);
  assert.equal(storage.get(legacyKey), legacy);
  storage.set(legacyKey, JSON.stringify({ v: 2, baseUrl: "", apiKey: {} }));
  assert.deepEqual({ ...(await open()).api() }, second);
  assert.deepEqual(JSON.parse(raw).profiles[0].apiKey, apiKey);
  assert.ok(!raw.includes(first.apiKey) && !raw.includes(second.apiKey));
  await store.selectApi(a.id);
  const reload = await open();
  assert.deepEqual({ ...reload.api() }, first);
  await reload.selectApi(b.id);
  assert.deepEqual({ ...reload.api() }, second);
});

test("编辑保留密钥，另一个站点无法沿用，试连不会切换当前接口", async () => {
  const { open, storage } = await browser();
  storage.set(legacyKey, JSON.stringify(first));
  const store = await open();
  assert.ok(!storage.get(endpointKey).includes(first.apiKey));
  assert.ok(!storage.get(legacyKey).includes(first.apiKey));
  const [a] = store.apiProfiles();
  await store.saveApi({ ...a, name: "主力", modelOverride: "new-id" });
  assert.equal(store.api().apiKey, first.apiKey);
  assert.equal(store.api().modelOverride, "new-id");
  await assert.rejects(store.resolveApi({ ...a, baseUrl: second.baseUrl }), /新接口的密钥/);
  await assert.rejects(store.saveApi({ ...second, id: "", name: "主力" }), /已使用/);
  assert.deepEqual({ ...await store.resolveApi(second) }, second);
  assert.equal(store.api().apiKey, first.apiKey);
});

test("接口目录随配置保存，换站后迟到的旧响应不能替换新站的模型", async () => {
  const { open } = await browser();
  const store = await open();
  await store.saveApi({...first, protocol:"anthropic", discoveredModels:["a","a","b"]});
  const [a] = store.apiProfiles();
  let finish;
  const pending = store.refreshModels(() => new Promise(resolve => { finish = resolve; }));
  await store.saveApi({...second, id:"", discoveredModels:["c"]});
  finish({models:["stale"]});
  assert.equal(await pending, null);
  assert.deepEqual([...store.api().discoveredModels], ["c"]);
  await store.selectApi(a.id);
  assert.equal(store.api().protocol, "anthropic");
  assert.deepEqual([...store.api().discoveredModels], ["a","b"]);
  await store.saveApi({...first,id:a.id,baseUrl:first.baseUrl+"/new",discoveredModels:["d"]});
  assert.deepEqual([...(await open()).api().discoveredModels], ["d"]);
});

test("同域名可用不同密钥，删除当前配置后回退，最后一套删除后清空", async () => {
  const { open } = await browser();
  const store = await open();
  await store.saveApi(first);
  await store.saveApi({ ...second, baseUrl: first.baseUrl, id: "" });
  const [a, b] = store.apiProfiles();
  assert.notEqual(a.name, b.name);
  await store.removeApi(b.id);
  assert.deepEqual({ ...store.api() }, first);
  await store.removeApi(a.id);
  const reload = await open();
  assert.equal(reload.apiProfiles().length, 0);
  assert.equal(reload.api().apiKey, "");
});

test("保存失败或其他标签页已修改配置时，不能覆盖原有内容", async () => {
  const { open, localStorage, storage } = await browser();
  const store = await open();
  await store.saveApi(first);
  const stale = await open();
  await store.saveApi({ ...second, id: "" });
  const raw = storage.get(endpointKey);
  assert.equal(stale.apiCurrent(), false);
  await assert.rejects(stale.saveApi({ ...first, name: "旧页面" }), /刷新/);
  localStorage.setItem = () => { throw new Error("quota"); };
  await assert.rejects(store.selectApi(store.apiProfiles()[0].id), /quota/);
  assert.deepEqual({ ...store.api() }, second);
  assert.equal(storage.get(endpointKey), raw);
});
