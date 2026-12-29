const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const source = fs.readFileSync(require.resolve("../js/store.js"), "utf8");

function storage() {
  const entries = new Map();
  return {
    get length() { return entries.size; },
    key: i => [...entries.keys()][i],
    getItem: key => entries.get(key) ?? null,
    setItem(key, value) {
      if (this.full) throw new Error("QuotaExceededError");
      entries.set(key, value);
    },
    removeItem: key => entries.delete(key)
  };
}

async function open(localStorage, sessionStorage = storage(), notices = []) {
  const store = vm.runInNewContext(source + "\nStore", {
    localStorage, sessionStorage, crypto: webcrypto, UI: { toast: msg => notices.push(msg) },
    Engine: { moduleOf: k => k, now: () => "2026-12-24 10:00", parseTime: Date.parse, scoreOf: () => 90 }
  });
  await store.init();
  return store;
}

const create = store => store.addTask({ kind: "candy", items: [{ stem: "test" }] });

test("two tabs interleave test writes without overwriting tasks or reviving removed records", async () => {
  const local = storage();
  const a = await open(local), b = await open(local);
  assert.equal(local.length, 0);
  const first = create(a), second = create(b);
  a.finish(first.id);
  b.saveCursor(second.id, 1);
  const reader = await open(local);
  assert.equal(reader.task(first.id).status, "done");
  assert.equal(reader.task(second.id).cursor, 1);
  reader.remove(first.id);
  b.finish(second.id);
  assert.equal((await open(local)).task(first.id), null);
});

test("legacy records remain readable, updatable and removable without resetting API preferences", async () => {
  const local = storage();
  local.setItem("model-eval-site-v1", JSON.stringify({ version: 2, tasks: [
    { id: "legacy", kind: "candy", items: [], status: "running" }
  ], basicReport: { time: "2026-12-01" } }));
  const a = await open(local);
  a.finish("legacy");
  a.saveBasicReport(null);
  const b = await open(local);
  assert.equal(b.task("legacy").status, "done");
  assert.equal(b.basicReport(), null);
  b.remove("legacy");
  assert.equal((await open(local)).task("legacy"), null);
  create(b);
  local.setItem("model-eval-profiles-v3", "untouched");
  b.reset();
  assert.equal((await open(local)).tasks().length, 0);
  assert.equal(local.getItem("model-eval-profiles-v3"), "untouched");
});

test("full storage falls back to the current tab, then memory if both stores fail", async () => {
  const local = storage(), session = storage(), notices = [];
  const a = await open(local, session, notices);
  const t = create(a);
  local.full = true;
  a.finish(t.id);
  assert.equal((await open(local, session)).task(t.id).status, "done");
  assert.equal((await open(local)).task(t.id), null, "a fresh tab must not resume an obsolete checkpoint");
  assert.ok(notices.length);
  session.full = true;
  const b = await open(local, session);
  const current = create(b);
  b.finish(current.id);
  assert.ok(b.volatileTasks());
  assert.equal(b.task(current.id).score, 90);
});

test("a stale session cannot override a completed shared result", async () => {
  const local = storage(), oldSession = storage();
  const a = await open(local);
  const task = create(a);
  oldSession.setItem("model-eval-task:" + task.id, JSON.stringify(task));
  a.finish(task.id);
  assert.equal((await open(local, oldSession)).task(task.id).status, "done");
  assert.equal(oldSession.length, 0);
});

test("blocked storage does not prevent initialization or access to in-memory results", async () => {
  const blocked = new Proxy({}, { get() { throw new Error("Access denied"); } });
  const store = await open(blocked, blocked);
  assert.equal(store.apiCurrent(), true);
  assert.equal(store.api().apiKey, "");
  const t = create(store);
  store.finish(t.id);
  assert.equal(store.task(t.id).status, "done");
  assert.equal(store.volatileTasks(), true);
});
