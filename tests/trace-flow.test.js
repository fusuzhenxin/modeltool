const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const root = path.join(__dirname, "..");
const bank = JSON.parse(fs.readFileSync(path.join(root, "data/lm-fingerprint-bank.json"), "utf8"));

function client(fixedChallenges) {
  const storage = new Map();
  const requests = [];
  const context = vm.createContext({
    crypto: webcrypto, Uint32Array, URLSearchParams, URL, TextDecoder, TextEncoder, setTimeout, clearTimeout,
    sessionStorage: {
      getItem: (key) => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key)
    },
    fetch: async (url) => {
      requests.push(url);
      if (url.split("?")[0] === bank.detector_file) {
        const binary = fs.readFileSync(path.join(root, bank.detector_file));
        return { ok: true, arrayBuffer: async () => binary.buffer.slice(binary.byteOffset, binary.byteOffset + binary.byteLength) };
      }
      assert.equal(url.split("?")[0], "data/lm-fingerprint-bank.json", "手动分析不得请求模型转发接口");
      return { ok: true, json: async () => bank };
    },
    btoa: (text) => Buffer.from(text, "binary").toString("base64"),
    atob: (text) => Buffer.from(text, "base64").toString("binary"),
    escape, unescape,
    document: { getElementById: () => null },
    Store: { api: () => ({ baseUrl: "https://example.invalid/v1", apiKey: "test-only", modelOverride: "" }) },
    UI: { diffLabel: (value) => value, esc: (text) => String(text ?? "").replace(/[&<>"']/g, (value) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[value])), icon: () => "" }
  });
  for (const file of ["report-quality", "data", "engine", "vendor/modeltrace-core", "vendor/lm-fingerprint-core", "vendor/token-fingerprint-core", "token-trace", "trace-cache", "trace", "poster"]) {
    vm.runInContext(fs.readFileSync(path.join(root, "js/" + file + ".js"), "utf8"), context, { filename: file + ".js" });
  }
  if (fixedChallenges) {
    context.fixedChallenges = fixedChallenges;
    vm.runInContext("LMFingerprintCore = { ...LMFingerprintCore, generateChallenges: count => fixedChallenges.slice(0, count) }", context);
  }
  return { ...vm.runInContext("({ Trace, TraceCache, Api, Poster })", context), context, requests, storage };
}

// 人工构造的数字仅用于验证流程，不作为模型实测或公开案例。
function answer(seed = 0) {
  return Array.from({ length: 330 }, (_, index) => ((index * 73 + seed * 41) % 355) + 1).join(", ");
}

test("历史空间不足时保留指纹结果、明确提醒，恢复存储后正常写入", async () => {
  const c = client(Array.from({ length: 6 }, () => ({ prompt: "fixed", expected_count: 330 })));
  c.context.localStorage = { setItem() { throw new Error("QuotaExceededError"); } };
  Object.assign(c.Trace.manual(), { claimed: bank.models[0].id, answers: Array(3).fill(answer(1)) });
  const result = await c.Trace.analyzeManual();
  assert.ok(result.prediction);
  assert.match(c.Trace.resultHtml(c.Trace.remembered()), /未写入历史记录/);
  c.context.localStorage = { setItem(k, v) { this[k] = v; }, getItem(k) { return this[k]; } };
  c.Api.complete = async () => answer(1);
  const next = await c.Trace.run(bank.models[0].id);
  assert.doesNotMatch(c.Trace.resultHtml(next), /未写入历史记录/);
  assert.equal(c.Trace.historyRecords().length, 1);
});

test("刷新后复用已校验的检测器，缓存损坏自动恢复，并发分析只下载一次", async () => {
  const files = new Map();
  function open() {
    const c = client(Array.from({ length: 6 }, (_, i) => ({ prompt: "fixed-" + i, expected_count: 330 })));
    Object.assign(c.TraceCache, {
      read: key => files.get(key), remove: key => files.delete(key),
      replace: (key, data) => files.set(key, data)
    });
    c.Api.complete = async () => answer(1);
    Object.assign(c.Trace.manual(), { claimed: bank.models[0].id, answers: Array(3).fill(answer(1)) });
    c.downloads = () => c.requests.filter(url => url.startsWith(bank.detector_file)).length;
    return c;
  }
  const first = open();
  const [manual, api] = await Promise.all([first.Trace.analyzeManual(), first.Trace.run(bank.models[0].id)]);
  assert.equal(first.downloads(), 1);
  assert.equal(manual.prediction, api.prediction);
  assert.equal(files.get(bank.detector_sha256).byteLength, bank.detector_bytes);
  const next = open();
  await next.Trace.run(bank.models[0].id);
  assert.equal(next.downloads(), 0);
  files.get(bank.detector_sha256)[0] ^= 1;
  const damaged = open();
  const repaired = await damaged.Trace.analyzeManual();
  assert.equal(damaged.downloads(), 1);
  assert.equal(repaired.prediction, manual.prediction);
});

test("版本清单重试成功直接使用在线版本，不重复请求模型", async () => {
  const c = client();
  const normal = c.context.fetch;
  let checks = 0, calls = 0;
  c.context.fetch = async url => {
    if (url.includes("bank.json") && ++checks === 1) return { ok: false, status: 503 };
    return normal(url);
  };
  c.Api.complete = async () => { calls++; return answer(); };
  const result = await c.Trace.run(bank.models[0].id);
  assert.equal(checks, 2);
  assert.equal(calls, 3);
  assert.equal(result.cached_bank, false);
  assert.equal(c.Trace.referenceInfo().notice, "");
});

test("断网后刷新，手动与 API 复用完整缓存，恢复联网自动取消版本提示", async () => {
  const first = client();
  const files = new Map();
  first.TraceCache.replace = (key, data, meta) => {
    files.set(key, data);
    files.set("bank", meta);
  };
  first.Trace.manual().answers = [answer(1), answer(2), answer(3)];
  const expected = await first.Trace.analyzeManual();
  const c = client();
  const normal = c.context.fetch;
  let checks = 0;
  c.TraceCache.read = key => files.get(key);
  c.context.fetch = async url => { checks++; throw new Error("offline"); };
  await c.Trace.loadBank();
  assert.equal(checks, 2);
  assert.match(c.Trace.referenceInfo().notice, /已校验/);
  // Keep the requested sample lengths identical; only the bank source should vary.
  c.Trace.manual().challenges = first.Trace.manual().challenges;
  c.Trace.manual().answers = first.Trace.manual().answers;
  c.Api.complete = async () => answer(1);
  const [manual, api] = await Promise.all([c.Trace.analyzeManual(), c.Trace.run(bank.models[0].id)]);
  assert.equal(checks, 4);
  assert.equal(manual.prediction, expected.prediction);
  for (const result of [manual, api]) {
    assert.equal(result.cached_bank, true);
    assert.match(c.Trace.resultHtml(result), /本次使用已校验的本地指纹库/);
    assert.equal(result.built_at, bank.built_at.slice(0, 10));
  }
  c.context.fetch = normal;
  assert.equal((await c.Trace.analyzeManual()).cached_bank, false);
  assert.equal(c.Trace.referenceInfo().notice, "");
});

test("没有缓存、缓存损坏或型号不匹配时拒绝离线检测，不请求模型", async () => {
  const c = client();
  let calls = 0;
  c.Api.complete = async () => { calls++; return answer(); };
  c.context.fetch = async () => { throw new Error("timeout"); };
  const run = () => c.Trace.run(bank.models[0].id);
  await assert.rejects(run(), /暂无可用缓存/);
  c.TraceCache.read = key => key === "bank" ? bank : new Uint8Array([1, 2, 3]);
  await assert.rejects(run(), /没有完整/);
  c.TraceCache.read = key => key === "bank" ? { ...bank, models: bank.models.slice(1) }
    : fs.readFileSync(path.join(root, bank.detector_file));
  await assert.rejects(run(), /版本不一致/);
  assert.equal(calls, 0);
});

test("更新失败保留旧文件，成功后新检测切换版本，进行中的 API 仍使用原版本", async () => {
  const c = client();
  const previous = JSON.parse(fs.readFileSync(path.join(root, "vendor/lm-detector/previous-bank-b02a3f0ab6df.json")));
  let active = previous, stored, offline = false;
  const normal = c.context.fetch;
  c.context.fetch = async (url, opts) => {
    if (url.startsWith("data/lm-fingerprint-bank.json")) {
      assert.equal(opts.cache, "no-store");
      return { ok: true, json: async () => active };
    }
    if (url.endsWith(previous.detector_sha256.slice(0, 12))) {
      return { ok: true, arrayBuffer: async () => fs.readFileSync(path.join(root, "vendor/lm-detector/previous-detector-b02a3f0ab6df.bin")) };
    }
    if (offline) throw new Error("offline");
    return normal(url);
  };
  c.TraceCache.replace = key => { stored = key; };
  let resume, started;
  const wait = new Promise(resolve => { resume = resolve; });
  const pending = new Promise(resolve => { started = resolve; });
  c.Api.complete = async () => { started(); await wait; return answer(1); };
  const running = c.Trace.run(previous.models[0].id);
  await Promise.race([pending, running]);
  assert.equal(stored, previous.detector_sha256);
  active = bank;
  offline = true;
  Object.assign(c.Trace.manual(), { answers: Array(3).fill(answer(1)) });
  await assert.rejects(c.Trace.analyzeManual(), /下载失败/);
  assert.equal(stored, previous.detector_sha256);
  offline = false;
  const updated = await c.Trace.analyzeManual();
  assert.equal(updated.model_count, bank.models.length);
  assert.equal(stored, bank.detector_sha256);
  resume();
  assert.equal((await running).model_count, previous.models.length);
});

test("保留原有型号与顺序、GPT 高推理档样本和 Helium 独立路由", async () => {
  const { Trace, Api } = client();
  const core = vm.runInNewContext(fs.readFileSync(path.join(root, "js/vendor/lm-fingerprint-core.js"), "utf8") +
    "\nLMFingerprintCore", { TextDecoder });
  const previous = core.decodeDetector(fs.readFileSync(path.join(root, "vendor/lm-detector/previous-detector-6f3c24bc8493.bin")));
  await Trace.loadBank();
  assert.equal(previous.model_ids.length, 86);
  assert.deepEqual(bank.models.slice(0, previous.model_ids.length).map(m => m.id), Array.from(previous.model_ids));
  const additions = new Map([["gpt-6-astra", 144], ["gpt-6.2-astra", 72], ["gpt-6.2-sol", 72], ["gpt-6.3-astra", 72]]);
  bank.models.slice(0, previous.model_ids.length).forEach((model, i) => {
    assert.equal(model.response_count, previous.response_counts[i] + (additions.get(model.id) || 0), model.id);
  });
  assert.equal(bank.models.reduce((n, m) => n + m.response_count, 0), 4285);
  assert.equal(bank.sources.huaweicloud, 72);
  assert.equal(bank.models.length, 90);
  assert.equal(bank.models[85].id, "gemini-helium");
  assert.equal(bank.models[85].response_count, 144);
  assert.equal(Trace.baselineId("google/gemini-helium"), "gemini-helium");
  assert.equal(Trace.baselineId("gemini-helium-preview"), "");
  const calls = [];
  Api.complete = async ({ model }) => { calls.push(model); return answer(calls.length); };
  const result = await Trace.run("google/gemini-helium");
  assert.equal(result.baseline_model, "gemini-helium");
  assert.equal(result.model_count, bank.models.length);
  assert.deepEqual(calls, Array(3).fill("google/gemini-helium"));
});

test("四个新增型号在 API 和手动检测中使用同一份指纹库", async () => {
  const challenges = Array.from({ length: 6 }, (_, i) => ({ prompt: `probe-${i}`, expected_count: 300 + i }));
  const { Trace, Api } = client(challenges);
  await Trace.loadBank();
  const previous = JSON.parse(fs.readFileSync(path.join(root, "vendor/lm-detector/previous-bank-b02a3f0ab6df.json"), "utf8"));
  assert.deepEqual(bank.models.slice(0, previous.models.length), previous.models);
  const ids = ["claude-opus-5.6", "claude-sonnet-5.6", "mistral-5-flash", "mistral-5-nano"];
  assert.deepEqual(bank.models.slice(previous.models.length).map(m => m.id), ids);
  for (const id of ids) {
    assert.equal(bank.models.find(m => m.id === id).response_count, 36);
    assert.equal(Trace.baselineId(id.replace(".", "-")), id);
    const answers = [answer(1), answer(2), answer(3)];
    let calls = 0;
    Api.complete = async ({ model }) => { assert.equal(model, id); return answers[calls++]; };
    const api = await Trace.run(id);
    assert.equal(calls, 3);
    Object.assign(Trace.manual(), { claimed: id, answers });
    const manual = await Trace.analyzeManual();
    assert.equal(api.baseline_model, id);
    assert.equal(manual.baseline_model, id);
    assert.equal(api.prediction, manual.prediction);
    assert.equal(api.probability, manual.probability);
  }
});

test("请求名只适配唯一的同型号写法，不套用合并参考、日期版本或推理档位", () => {
  const { Api } = client();
  const resolve = (id, ...discoveredModels) => Api.requestModel({discoveredModels}, id);
  for (const [alias, id] of Object.entries(bank.aliases)) {
    if (alias === "gpt-6.1-sol" || alias.endsWith("-20251001")) {
      assert.equal(resolve(id, alias), id);
      assert.equal(resolve(alias, id), alias);
    } else {
      assert.equal(resolve(id, alias), alias);
      assert.equal(resolve(alias, id), id);
      assert.equal(resolve(id, alias, id), id);
    }
  }
  const id = "claude-sonnet-5.6";
  assert.equal(resolve(id, "claude-opus-5-6", "claude-sonnet-5-5", "claude-sonnet-5-6-thinking", "custom/claude-sonnet-5-6"), id);
  assert.equal(resolve(id, "claude-sonnet-5-6", "anthropic/claude-sonnet-5.6"), id);
  assert.equal(resolve(id, "anthropic/claude-sonnet-5-6"), "anthropic/claude-sonnet-5-6");
});

test("指纹 API 按目录适配，或在首次 404 明确给出同型号时纠正一次，三份样本始终同名", async () => {
  const id = "claude-sonnet-5.6", actual = "claude-sonnet-5-6";
  const c = client(Array.from({length:6}, () => ({prompt:"fixed", expected_count:330})));
  const cfg = c.context.Store.api();
  c.context.Store.api = () => cfg;
  c.context.localStorage = { setItem(k, v) { this[k] = v; }, getItem(k) { return this[k]; } };
  c.context.location = { protocol:"https:", origin:"https://fixture.invalid" };
  Object.assign(c.context.UI, {gatewayWait: () => "", platformStop: () => ""});
  const files = c.context.fetch, calls = [];
  let reply;
  c.context.fetch = async (url, options) => {
    if (!url.endsWith("/api/chat")) return files(url);
    calls.push(JSON.parse(options.body).payload.model);
    return reply(calls.length);
  };
  const rejected = () => new Response(JSON.stringify({error:{message:"当前分组不支持该模型，请检查模型名称或更换分组。可用模型示例：claude-opus-5-6、claude-sonnet-5-6、claude-haiku-5-5（请求编号：fixture）"}}), {status:404});
  const ok = () => new Response(JSON.stringify({choices:[{message:{content:answer(1)}}]}));
  for (const cached of [true, false]) {
    calls.length = 0;
    cfg.discoveredModels = cached ? ["claude-opus-5-6", actual] : [];
    reply = n => !cached && n === 1 ? rejected() : ok();
    const result = await c.Trace.run(id);
    assert.deepEqual(calls, [...(cached ? [] : [id]), actual, actual, actual]);
    assert.equal(result.claimed, id);
    assert.equal(result.baseline_model, id);
    assert.equal(result.used_outputs, 3);
    assert.equal(c.Trace.historyRecords()[0].result.requested_model, actual);
    assert.match(c.Trace.resultHtml(result), /实际请求 ID：claude-sonnet-5-6/);
  }
  calls.length = 0;
  reply = n => n === 1 ? ok() : rejected();
  const partial = await c.Trace.run(id);
  assert.deepEqual(calls, [id, id]);
  assert.equal(partial.used_outputs, 1);
  reply = rejected;
  for (const [selected, override, expected] of [
    ["claude-fable-5.2", "", ["claude-fable-5.2"]], [id, "", [id, actual]], [id, id, [id]]
  ]) {
    calls.length = 0;
    cfg.modelOverride = override;
    await assert.rejects(c.Trace.run(selected), /404：当前分组不支持该模型/);
    assert.deepEqual(calls, expected);
  }
});

test("鉴权、额度和参数错误立即停止，临时失败只重试一次，保留有效短答补采", async () => {
  const c = client(Array.from({length:6}, () => ({prompt:"fixed", expected_count:330})));
  c.context.location = { protocol:"https:", origin:"https://fixture.invalid" };
  Object.assign(c.context.UI, {gatewayWait: code => code === 524 ? "超时" : "", platformStop: () => ""});
  const files = c.context.fetch, waits = [];
  let calls, reply;
  // Warm the detector first so its storage timeouts are independent of retry timing.
  await c.Trace.loadBank();
  await c.Trace.analyze([{text: answer(), expected_count:330}], bank);
  c.context.setTimeout = (fn, ms) => { waits.push(ms); return setTimeout(fn, 0); };
  c.context.fetch = async (url, options) => url.endsWith("/api/chat") ? reply(++calls) : files(url);
  const failure = (status, code) => new Response(JSON.stringify({error:{code, message:"fixture"}}), {status});
  const ok = content => new Response(JSON.stringify({choices:[{message:{content}}]}));
  const run = (...args) => c.Trace.run(bank.models[0].id, ...args);
  for (const [status, code, expected] of [
    [400, "bad_input", 1], [401, "invalid_key", 1], [403, "denied", 1], [524, "timeout", 1],
    [429, "insufficient_quota", 1], [429, "rate_limit_exceeded", 2], [503, "busy", 2]
  ]) {
    calls = waits.length = 0;
    reply = () => failure(status, code);
    await assert.rejects(run(), err => err.status === status);
    assert.equal(calls, expected, code);
    assert.deepEqual(waits, expected === 2 ? [2000] : []);
  }
  calls = 0;
  reply = n => n === 1 ? failure(502, "busy") : ok(n === 2 ? "1,2" : answer(n));
  assert.equal((await run()).used_outputs, 3);
  assert.equal(calls, 5);
  calls = 0;
  reply = () => failure(503, "busy");
  const controller = new AbortController();
  await assert.rejects(run(p => {
    if (p.state === "等待重试") queueMicrotask(() => controller.abort());
  }, controller.signal), {name: "AbortError"});
  assert.equal(calls, 1);
});

test("三份回答启用前四候选重排及对应校准，部分回答保留初排且无概率", async () => {
  const core = vm.runInNewContext(fs.readFileSync(path.join(root, "js/vendor/lm-fingerprint-core.js"), "utf8") +
    "\nLMFingerprintCore", { TextDecoder, atob });
  const detector = core.decodeDetector(fs.readFileSync(path.join(root, bank.detector_file)));
  assert.equal(detector.rerank_version, 2);
  assert.equal(detector.rerank.length, bank.models.length);
  assert.ok(detector.rerank.every(group => group[0] > 0));
  assert.equal(detector.source_reference_sha256, bank.source.reference_sha256);
  const samples = [1, 2, 3].map(i => ({ text: answer(i), expected_count: 310 }));
  const analyze = (outputs, data) => core.analyzeSharedOutputs(outputs, bank, data, { allowPartial: true });
  const full = analyze(samples, detector);
  assert.equal(full.calibration.tau, detector.calibration.transition_tau);
  assert.ok(Math.abs(full.results.reduce((s, r) => s + r.probability, 0) - 1) < 1e-9);
  const base = analyze(samples, { ...detector, rerank: undefined });
  const score = new Map(full.results.map(r => [r.model, r.score]));
  assert.ok(base.results.slice(0, 4).some(r => score.get(r.model) !== r.score));
  assert.ok(base.results.slice(4).every(r => score.get(r.model) === r.score));
  for (const n of [1, 2]) {
    const partial = analyze(samples.slice(0, n), detector);
    assert.equal(partial.decision, "partial");
    assert.ok(partial.results.every(row => row.probability === null));
    assert.deepEqual(partial.results, analyze(samples.slice(0, n), { ...detector, rerank: undefined }).results);
  }
});

test("空白、拒答和过短回答被拒绝，不请求 API、不保存结果", async () => {
  const { Trace, requests, storage } = client();
  Trace.manual().answers = ["", "我不能回答", "1,2,3"];
  await assert.rejects(Trace.analyzeManual(), /至少一道有效回答/);
  assert.equal(requests.length, 0);
  assert.equal(storage.size, 0);
});

test("手动三题复用原分析算法，只读取指纹库并保存摘要", async () => {
  const { Trace, requests, storage } = client();
  const draft = Trace.manual();
  draft.answers = [answer(1), answer(2), answer(3)];
  draft.claimed = bank.models[0].id;
  await Trace.loadBank();
  const expected = await Trace.analyze(draft.challenges.map((item, index) => ({ expected_count: item.expected_count, text: draft.answers[index] })), bank);
  const result = await Trace.analyzeManual();
  assert.equal(result.prediction, expected.prediction);
  assert.equal(result.probability, expected.probability);
  assert.equal(result.used_outputs, 3);
  assert.equal(result.method, "manual");
  assert.equal(result.known, true);
  assert.equal(result.model_count, bank.models.length);
  assert.deepEqual(requests.map(url => url.split("?")[0]), [
    "data/lm-fingerprint-bank.json", bank.detector_file, "data/lm-fingerprint-bank.json"
  ]);
  assert.ok(requests[1].endsWith(bank.detector_sha256.slice(0, 12)));
  const saved = [...storage.values()].join("");
  assert.ok(!saved.includes(draft.answers[0]), "原始回答不得写入会话存储");
  assert.ok(!saved.includes(draft.challenges[0].prompt), "题目不得写入结果摘要");
});

test("只计入有效回答，未知型号仍明确标记为库外", async () => {
  const { Trace } = client();
  Trace.manual().answers = [answer(), "拒答", ""];
  Trace.manual().claimed = "unlisted-model";
  const result = await Trace.analyzeManual();
  assert.equal(result.used_outputs, 1);
  assert.equal(result.known, false);
  assert.equal(result.diagnostics[1].accepted, false);
  assert.equal(result.diagnostics[2].accepted, false);
  const html = Trace.resultHtml(result);
  assert.match(html, /建议补足三题/);
  assert.match(html, /未核验其来源/);
});

test("手动来源标识穿过分享链接，旧版指纹链接仍可读取", async () => {
  const { Trace, Poster } = client();
  Trace.manual().answers[0] = answer();
  const payload = await Trace.analyzeManual();
  const report = Poster.fromTrace(payload);
  const token = Poster.pack(report);
  const shared = Poster.unpack(token);
  assert.equal(shared.method, "manual");
  assert.equal(shared.view.method, "manual");
  assert.equal(shared.view.shared, true);
  assert.equal(shared.modelCount, bank.models.length);
  assert.equal(shared.prediction, payload.prediction);
  assert.ok(!Poster.decode(token).join("|").includes(Trace.manual().answers[0]));
  const old = Poster.encode(Poster.decode(token).slice(0, 11));
  assert.equal(Poster.unpack(old).method, "api");
});

test("作品评分拆解保持原有分数，不把结构分称为降智结论", () => {
  const { Api } = client();
  assert.equal(Api.scoreArtwork(""), 0);
  assert.equal(Api.scoreArtwork("<svg><circle/><path/></svg>"), 65);
  assert.equal(Api.scoreArtwork("<svg><circle/><path/><animate/></svg>" + "x".repeat(801)), 90);
  assert.ok(!Api.artworkInfo(90).label.includes("降智"));
  for (const id of ["claude-opus-5", "gpt-5.6-sol", "glm-5.2"]) {
    const html = fs.readFileSync(path.join(root, "works/" + id + ".html"), "utf8");
    const checks = Api.artworkChecks(html);
    assert.equal(Api.scoreArtwork(html), checks.reduce((total, check) => total + (check.passed ? check.points : 0), 0));
  }
});

test("结果摘要中的用户文本经过转义，清理结果不清除题目", async () => {
  const { Trace, storage } = client();
  Trace.manual().answers[0] = answer();
  Trace.manual().claimed = '<img src=x onerror="alert(1)">';
  const payload = await Trace.analyzeManual();
  assert.ok(!Trace.resultHtml(payload).includes('<img src=x'));
  Trace.clearResult();
  assert.equal(storage.size, 0);
  assert.equal(Trace.manual().answers[0], answer());
});

test("自动模式仍收集三份有效回答，并正确标注来源", async () => {
  const { Trace, Api } = client();
  const calls = [];
  Api.complete = async (options) => { calls.push(options); return answer(calls.length); };
  const result = await Trace.run(bank.models[0].id);
  assert.equal(result.method, "api");
  assert.equal(result.used_outputs, 3);
  assert.equal(result.known, true);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((item) => item.bare && item.model === bank.models[0].id));
});

test("换题清空回答并保留所填模型，作品分享保持结构评分表述", () => {
  const { Trace, Poster } = client();
  Trace.manual().claimed = "gpt-6.1-sol";
  Trace.manual().answers[0] = answer();
  const original = Trace.manual().challenges[0].id;
  Trace.resetManual();
  assert.notEqual(Trace.manual().challenges[0].id, original);
  assert.equal(Trace.manual().claimed, "gpt-6.1-sol");
  assert.ok(Trace.manual().answers.every((value) => value === ""));
  const report = Poster.fromTask({ status: "done", kind: "pelican", pelicanMode: "svg", score: 75, modelId: "gpt-5.6-sol", items: [], difficulty: "medium" });
  const shared = Poster.unpack(Poster.pack(report));
  assert.equal(shared.title, "包含部分结构特征");
  assert.ok(!shared.title.includes("降智"));
});
