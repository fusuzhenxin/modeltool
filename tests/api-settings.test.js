const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function settings({ page = "trace", override = "", saveError } = {}) {
  const calls = [], saves = [], events = [];
  const fields = { "api-url": { value: "https://example.invalid" }, "api-key": { value: "fixture-only-key" },
    "api-model": { value: override }, "api-name": { value: "Demo" },
    "api-error": { textContent: "", classList: { add() {}, remove() {} } } };
  const context = vm.createContext({
    Actions: {}, App: { page, refresh: () => events.push("refresh") },
    Form: { get: () => "gemini-4-argon" }, defaultModelId: () => "gpt-6.2-astra",
    document: { getElementById: id => fields[id], querySelector: () => null, querySelectorAll: () => [] },
    UI: { toast: message => events.push(message) },
    Store: { api: () => ({}), apiProfiles: () => [{ name: "Demo", active: true }], resolveApi: async value => value,
      saveApi: async value => { saves.push(value); if (saveError) throw saveError; } },
    Api: { complete: async value => { calls.push(value); return "OK"; } }
  });
  const source = fs.readFileSync("js/pages.js", "utf8");
  vm.runInContext(source.slice(source.indexOf('function checkApiChange()'), source.indexOf('Actions["start-suite"] =')), context);
  const button = { closest: () => ({ remove: () => events.push("close") }) };
  return { actions: context.Actions, fields, calls, saves, events, button };
}

test("测试连接跟随当前测试页所选模型，显式覆盖仍然优先", async () => {
  for (const page of ["trace", "detect", "basic", "relay", "candy", "pelican", "setup"]) {
    const client = settings({page});
    const button = {disabled:false};
    await client.actions["test-api"](button);
    assert.equal(client.calls[0].model, "gemini-4-argon", page);
    assert.equal(client.fields["api-error"].textContent, "连接成功：OK");
    assert.equal(button.disabled, false);
    assert.equal(client.saves.length, 0);
  }
  const client = settings({override:" gemini-4-neon "});
  await client.actions["test-api"]({disabled:false});
  assert.equal(client.calls[0].model, "gemini-4-neon");
  const home = settings({page:"home"});
  await home.actions["test-api"]({disabled:false});
  assert.equal(home.calls[0].model, "gpt-6.2-astra");
});

test("本机加密或空间错误明确标注为保存失败，保留表单且不误报成功", async () => {
  for (const error of [new DOMException("Internal error.", "OperationError"), new DOMException("quota reached", "QuotaExceededError")]) {
    const client = settings({saveError:error});
    await client.actions["save-api"](client.button);
    assert.match(client.fields["api-error"].textContent, /本机|存储空间/);
    assert.match(client.fields["api-error"].textContent, /保存/);
    if (error.name !== "QuotaExceededError") assert.match(client.fields["api-error"].textContent, /Internal error/);
    assert.equal(client.events.length, 0);
    assert.equal(client.fields["api-key"].value, "fixture-only-key");
    assert.equal(client.calls.length, 0);
  }
  const client = settings();
  await client.actions["save-api"](client.button);
  assert.deepEqual(client.events, ["已保存并使用 Demo", "close"]);
  assert.equal(client.saves[0].name, "Demo");
  assert.equal(client.calls.length, 0);
});
