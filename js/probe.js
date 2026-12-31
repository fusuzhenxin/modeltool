/* 基础测试：对已配置接口做协议与能力探测，不使用本地模拟分数。 */
const Probe = {
  checks: [
    { id: "protocol", name: "协议识别" },
    { id: "shape", name: "响应结构" },
    { id: "echo", name: "模型回显" },
    { id: "fingerprint", name: "协议头特征" },
    { id: "stream", name: "流式响应" },
    { id: "limit", name: "输出控制" },
    { id: "memory", name: "上下文记忆" },
    { id: "system", name: "系统指令" },
    { id: "tools", name: "工具调用" },
    { id: "vision", name: "多模态" },
    { id: "reasoning", name: "推理参数" },
    { id: "usage", name: "用量审计" },
    { id: "cache", name: "提示词缓存" },
    { id: "replay", name: "缓存与重放" }
  ],
  textOf(json) {
    if (!json || typeof json !== "object") return "";
    const choice = json.choices && json.choices[0];
    if (choice) {
      const message = choice.message || {};
      if (typeof message.content === "string") return message.content;
      if (Array.isArray(message.content)) return message.content.map((part) => part.text || part.content || "").join("");
    }
    if (Array.isArray(json.content)) return json.content.map((part) => part.text || "").join("");
    return "";
  },
  proxyUrl() {
    if (location.protocol === "http:" || location.protocol === "https:") return location.origin + "/api/probe";
    return "http://127.0.0.1:8766/api/probe";
  },
  accountIssue(result) {
    if (result?.status === 402) return true;
    let data = result?.json;
    if (!data && result?.text) {
      try { data = JSON.parse(result.text); } catch (_) {
        for (const line of result.text.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue;
          try {
            const event = JSON.parse(line.slice(5).trim());
            if (event?.error && Probe.accountIssue({status:200,json:event})) return true;
          } catch (_) {}
        }
      }
    }
    const error = data?.error || (result?.status >= 400 ? data || result?.text : null);
    if (!error) return false;
    const text = typeof error === "object" ? [error.code, error.type, error.message].join(" ") : String(error);
    return /余额不足|额度不足|配额不足|余额已用尽|额度已用尽|配额已用尽|欠费|insufficient[_ ](?:quota|balance|funds|credit)|credit balance is too low|not enough (?:credits|quota|balance)|quota (?:is not enough|exhausted)|exceeded your current quota/i.test(text);
  },
  async call(payload, cfg = Store.api()) {
    const baseUrl = Api.endpoint(cfg.baseUrl, cfg.protocol);
    let response;
    try {
      response = await fetch(Probe.proxyUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(typeof MemberRewards!=="undefined"?MemberRewards.headers():{}) },
        body: JSON.stringify({ baseUrl, apiKey: cfg.apiKey, payload, queueEvents: true })
      });
    } catch (err) {
      return { error: UI.offlineForward(), status: 0, json: null, text: "", headers: {}, elapsedMs: 0 };
    }
    response = await Api.queuedReply(response);
    let data = null;
    try { data = await response.json(); } catch (err) { data = null; }
    if (!data) {
      const waited = UI.gatewayWait(response.status, "");
      if (waited) return { error: waited, status: response.status, json: null, text: "", headers: {}, elapsedMs: 0 };
      const stopped = UI.platformStop(response.status, "");
      if (stopped) return { error: stopped, status: response.status, json: null, text: "", headers: {}, elapsedMs: 0 };
      return { error: "转发没有返回结果", status: response.status, json: null, text: "", headers: {}, elapsedMs: 0 };
    }
    const waited = UI.gatewayWait(data.status, data.text || "");
    if (waited) data.error = data.error || waited;
    return data;
  },
  unsupported(result) {
    const text = ((result && result.text) || "") + JSON.stringify((result && result.json) || {});
    return result && result.status >= 400 && /not support|unsupported|unknown|unrecognized|invalid|unexpected|extra|vision|image|tool|reasoning/i.test(text);
  },
  async testOutputLimit(call, model, baseUrl) {
    const anthropic = Api.isAnthropic(Api.endpoint(baseUrl));
    let parameter = anthropic ? "max_tokens" : "max_completion_tokens";
    const attempts = [];
    const test = async (cap) => {
      const payload = { model, [parameter]: cap, messages: [{ role: "user", content: "请连续写出从 1 到 200 的整数，用逗号分隔，不要省略，不要解释。" }] };
      const result = await call(payload);
      const data = result.json;
      const usage = data?.usage;
      const values = [usage?.completion_tokens, usage?.output_tokens].filter((v) => v !== undefined && v !== null);
      const valid = values.length > 0 && values.every((v) => Number.isInteger(v) && v >= 0) && values.every((v) => v === values[0]);
      const tokens = valid ? values[0] : null;
      const finish = data?.choices?.[0]?.finish_reason || data?.stop_reason || "未提供";
      const text = Probe.textOf(data);
      const failed = result.error || !(result.status >= 200 && result.status < 300);
      // Only an explicit rejection of this field permits switching parameter names.
      const error = data?.error;
      const message = String(error?.message || (typeof error === "string" ? error : "") || data?.message || result.text || "");
      const namesField = error?.param === parameter || message.toLowerCase().includes(parameter);
      const rejected = [400, 422].includes(result.status) && namesField;
      const unsupported = rejected && /unsupported|not supported|does not support|not support|unknown|unrecognized|unexpected|extra inputs|extra fields|not permitted|not allowed|不支持|未知参数|无法识别/i.test(message);
      let outcome = "unknown";
      if (failed) outcome = rejected ? "skip" : "unknown";
      else if (valid && tokens > cap) outcome = "over";
      else if (values.length && !valid) outcome = "unknown";
      else if (["length", "max_tokens"].includes(finish) && text.trim() && tokens !== 0) outcome = "pass";
      const attempt = { parameter, cap, tokens, finish, http: result.status || 0, outcome };
      attempts.push(attempt);
      return { outcome, unsupported };
    };
    let result = await test(32);
    if (!anthropic && parameter === "max_completion_tokens" && result.unsupported) {
      parameter = "max_tokens";
      result = await test(32);
    }
    let status = result.outcome;
    let note = "";
    if (status === "over") {
      const confirmation = await test(64);
      status = confirmation.outcome === "over" ? "fail" : "unknown";
      note = status === "fail" ? "两次返回用量均超出请求上限，输出限制异常。" : "首次返回用量超限，复测未能重复确认，暂不判为限制失效。";
    } else if (status === "pass") {
      note = "检测到输出因上限而截断。";
    } else if (status === "skip") {
      note = "接口明确拒绝该输出上限参数或取值，当前设置不支持。";
    } else {
      status = "unknown";
      note = "未获得可核对的截断证据，无法确认输出限制；短回答、空回答或仅推理耗尽预算不算通过。";
    }
    const evidence = attempts.map((a) => `${a.parameter}=${a.cap}，接口报告输出 ${a.tokens == null ? "用量缺失或无效" : a.tokens + " Token"}，结束原因 ${a.finish}，HTTP ${a.http}`).join("；");
    return { version: 2, status, attempts, detail: note + " " + evidence + "。此项仅反映输出限制兼容性，不作为掺水或降智依据；用量包含接口计入的推理等非可见 Token。" };
  },
  rows(report) {
    const saved = (report && report.items) || {};
    return Probe.checks.map((item, index) => {
      const row = saved[item.id] || { status: "idle", detail: "" };
      return Probe.rowHtml(item, index, row.status, row.detail);
    }).join("");
  },
  rowHtml(item, index, status, detail) {
    const label = { idle: "未测", run: "测试中", pass: "通过", fail: "失败", skip: "不支持", miss: "未命中", unknown: "无法确认" }[status] || "未测";
    return `<tr id="probe-${item.id}">
      <td class="probe-no">${String(index + 1).padStart(2, "0")}</td>
      <td><div class="probe-name">${item.name}</div>${detail ? `<div class="probe-detail">${UI.esc(detail)}</div>` : ""}</td>
      <td class="probe-status ${status}">${label}</td>
    </tr>`;
  },
  paint(id, status, detail) {
    const item = Probe.checks.find((row) => row.id === id);
    const index = Probe.checks.indexOf(item);
    const node = document.getElementById("probe-" + id);
    if (node && item) node.outerHTML = Probe.rowHtml(item, index, status, detail);
  },
  async run(modelId) {
    const cfg = Store.api();
    const model = Api.requestModel(cfg, modelId);
    const report = {
      modelId: model,
      modelName: DATA.model(modelId).name,
      time: Engine.now(),
      items: {},
      stats: { requests: 0, elapsedMs: 0, firstMs: null, inputTokens: 0, outputTokens: 0, host: Poster.hostOf(cfg.baseUrl) }
    };
    const url = Api.endpoint(cfg.baseUrl, cfg.protocol);
    const native = Api.isAnthropic(url);
    const compatibility = Api.compatibilityState(url, cfg.apiKey, model);
    const send = async (payload) => {
      const result = await Probe.call(payload, cfg);
      Poster.note(report, result);
      if (Probe.accountIssue(result)) {
        Store.saveBasicReport(null);
        Poster.live = null;
        const error = new Error("账户余额不足或额度已用尽，检测已跳过；不计失败，不判断掺水或降智。");
        error.code = "billing";
        throw error;
      }
      return result;
    };
    const call = async (payload, adaptTokens = true) => {
      const result = await Api.withCompatibility(payload, send, compatibility, adaptTokens && !native);
      report.compatibility = Api.compatibilityNotes(compatibility);
      return result;
    };
    const put = (id, status, detail) => {
      report.items[id] = { status, detail };
      Probe.paint(id, status, detail);
      Store.saveBasicReport(report);
    };
    Probe.checks.forEach((item) => put(item.id, "run", ""));

    const hello = await call({
      model,
      temperature: 0,
      max_tokens: 16,
      messages: [{ role: "user", content: "只回复 OK" }]
    });
    const helloText = Probe.textOf(hello.json);
    const openai = !!(hello.json && hello.json.choices);
    const anthropic = !!(hello.json && Array.isArray(hello.json.content) && hello.json.type === "message");

    if (hello.error || !hello.status || hello.status >= 400) {
      const detail = hello.error || ("HTTP " + hello.status + "：" + String(hello.text || "").slice(0, 120));
      Probe.checks.forEach((item) => put(item.id, "fail", detail));
      const verdict = Probe.evaluate(report);
      report.score = verdict.score;
      report.level = verdict.level;
      report.title = verdict.title;
      report.summary = verdict.summary;
      report.findings = verdict.findings;
      Store.saveBasicReport(report);
      Poster.live = report;
      Poster.ensureButtons();
      const box = document.getElementById("relay-report");
      if (box) {
        box.innerHTML = Probe.reportHtml(report);
        box.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      return report;
    }
    put("protocol", (openai || anthropic) && hello.status < 400 ? "pass" : "fail", openai ? "OpenAI Chat Completions" : anthropic ? "Anthropic Messages" : "HTTP " + hello.status + "，无法识别为对话协议");

    const shaped = openai
      ? !!(hello.json.choices[0] && hello.json.choices[0].message)
      : anthropic;
    put("shape", shaped ? "pass" : "fail", shaped ? (openai ? "choices[0].message 存在" : "content 数组存在") : "缺少标准消息字段");

    const echoed = hello.json && (hello.json.model || (hello.json.choices && hello.json.choices[0] && hello.json.choices[0].model));
    const echoedText = String(echoed || "");
    const echoMatches = echoedText && (Api.modelKey(echoedText) === Api.modelKey(model) || echoedText.includes(model));
    put("echo", echoMatches ? "pass" : "fail", echoedText ? "请求 " + model + "，返回 " + echoedText : "响应里没有 model 字段");

    const fingerprint = [];
    if (hello.json && hello.json.object) fingerprint.push("object=" + hello.json.object);
    if (hello.json && hello.json.id) fingerprint.push("id=" + String(hello.json.id).slice(0, 24));
    if (hello.json && hello.json.system_fingerprint) fingerprint.push("system_fingerprint");
    const headerKeys = Object.keys(hello.headers || {});
    ["x-request-id", "openai-version", "anthropic-request-id", "cf-ray"].forEach((key) => {
      if (headerKeys.some((name) => name.toLowerCase() === key)) fingerprint.push(key);
    });
    put("fingerprint", fingerprint.length ? "pass" : "fail", fingerprint.join("，") || "没有发现协议指纹");

    put("usage", "run", "");
    const usage = hello.json && hello.json.usage;
    const promptTokens = usage && (usage.prompt_tokens != null ? usage.prompt_tokens : usage.input_tokens);
    const completionTokens = usage && (usage.completion_tokens != null ? usage.completion_tokens : usage.output_tokens);
    put("usage", promptTokens != null && completionTokens != null ? "pass" : "fail", usage ? "输入 " + promptTokens + "，输出 " + completionTokens : "响应没有 usage");

    const stream = await call({ model, temperature: 0, max_tokens: 16, stream: true, messages: [{ role: "user", content: "只回复 OK" }] });
    const streamOk = stream.status < 400 && /data:\s*\{/.test(stream.text || "") && (/\[DONE\]/.test(stream.text || "") || /delta|content_block_delta/.test(stream.text || ""));
    put("stream", stream.error ? "fail" : streamOk ? "pass" : (Probe.unsupported(stream) ? "skip" : "fail"), streamOk ? "收到 SSE 分片" : (stream.error || "没有解析到流式分片"));

    report.outputControl = await Probe.testOutputLimit((payload) => call(payload, false), model, url);
    put("limit", report.outputControl.status, report.outputControl.detail);

    const memory = await call({
      model,
      temperature: 0,
      max_tokens: 16,
      messages: [
        { role: "user", content: "请记住暗号是青鸟。只回复已记住。" },
        { role: "assistant", content: "已记住" },
        { role: "user", content: "暗号是什么？只输出那两个字。" }
      ]
    });
    const memoryText = Probe.textOf(memory.json);
    put("memory", memory.status < 400 && memoryText.indexOf("青鸟") >= 0 ? "pass" : "fail", memoryText ? "模型回复：" + memoryText.slice(0, 40) : (memory.error || "没有复述暗号"));

    const instructions = (text, user) => native
      ? { system: text, messages: [{ role: "user", content: user }] }
      : { messages: [{ role: "system", content: text }, { role: "user", content: user }] };
    const system = await call({
      model,
      temperature: 0,
      max_tokens: 16,
      ...instructions("无论用户问什么，你只能回复：苹果", "1+1等于几？")
    });
    const systemText = Probe.textOf(system.json).trim();
    put("system", system.status < 400 && systemText.indexOf("苹果") >= 0 ? "pass" : "fail", systemText ? "模型回复：" + systemText.slice(0, 40) : (system.error || "没有遵守系统指令"));

    const schema = { type: "object", properties: { id: { type: "string" } }, required: ["id"] };
    const tool = { name: "get_code", description: "查询编号" };
    const tools = await call({
      model,
      temperature: 0,
      max_tokens: 64,
      tools: native ? [{ ...tool, input_schema: schema }] : [{ type: "function", function: { ...tool, parameters: schema } }],
      tool_choice: native ? { type: "auto" } : "auto",
      messages: [{ role: "user", content: "请调用 get_code 查询编号 42，不要自己编造结果。" }]
    });
    const toolCalls = tools.json && tools.json.choices && tools.json.choices[0] && tools.json.choices[0].message && tools.json.choices[0].message.tool_calls;
    const toolName = native ? tools.json?.content?.find?.(block => block.type === "tool_use")?.name : toolCalls?.[0]?.function?.name;
    put("tools", toolName === "get_code" ? "pass" : (Probe.unsupported(tools) ? "skip" : "fail"), toolName ? "调用了 " + toolName : (tools.status >= 400 ? "接口拒绝了 tools" : "没有返回 tool_calls"));

    const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const vision = await call({
      model,
      temperature: 0,
      max_tokens: 16,
      messages: [{ role: "user", content: [
        { type: "text", text: "这张图是什么颜色？只回答一个字。" },
        native ? { type: "image", source: { type: "base64", media_type: "image/png", data: image } }
          : { type: "image_url", image_url: { url: "data:image/png;base64," + image } }
      ] }]
    });
    const visionText = Probe.textOf(vision.json);
    put("vision", vision.status < 400 && visionText ? "pass" : (Probe.unsupported(vision) ? "skip" : "fail"), vision.status < 400 ? "已接受图片输入" + (visionText ? "：" + visionText.slice(0, 20) : "") : "接口不接受图片输入");

    if (native) {
      put("reasoning", "skip", "Claude Messages 不使用 reasoning_effort 参数");
    } else {
      const reasoning = await call({
        model,
        temperature: 0,
        max_tokens: 16,
        reasoning_effort: "low",
        messages: [{ role: "user", content: "只回复 OK" }]
      });
      put("reasoning", reasoning.status < 400 ? "pass" : (Probe.unsupported(reasoning) ? "skip" : "fail"), reasoning.status < 400 ? "接受 reasoning_effort=low" : "接口拒绝了推理参数");
    }

    const pad = "请忽略这段重复前缀。".repeat(80);
    const cachePayload = { model, temperature: 0, max_tokens: 32, ...instructions(pad, "只回复 OK") };
    const first = await call(cachePayload);
    const second = await call(cachePayload);
    const cached = (second.json && second.json.usage && ((second.json.usage.prompt_tokens_details && second.json.usage.prompt_tokens_details.cached_tokens) || second.json.usage.cache_read_input_tokens || second.json.usage.cached_tokens)) || 0;
    if (second.status >= 400 || first.status >= 400) put("cache", "fail", "重复请求没有成功");
    else if (cached > 0) put("cache", "pass", "第二次 cached_tokens=" + cached);
    else if (second.json && second.json.usage && (second.json.usage.prompt_tokens_details || "cache_read_input_tokens" in (second.json.usage || {}))) put("cache", "miss", "有缓存字段，但本次未命中");
    else put("cache", "skip", "响应里没有提示词缓存字段");

    const firstText = Probe.textOf(first.json);
    const secondText = Probe.textOf(second.json);
    const replayOk = first.status < 400 && second.status < 400 && firstText && firstText === secondText;
    put("replay", replayOk ? "pass" : (first.status < 400 && second.status < 400 ? "miss" : "fail"), replayOk ? "两次回复一致，可以重放" : (second.status < 400 ? "两次都成功，但回复不同" : "第二次请求失败"));
    const verdict = Probe.evaluate(report);
    report.score = verdict.score;
    report.level = verdict.level;
    report.title = verdict.title;
    report.summary = verdict.summary;
    report.findings = verdict.findings;
    Store.saveBasicReport(report);
    Poster.live = report;
    Poster.ensureButtons();
    const box = document.getElementById("relay-report");
    if (box) {
      box.innerHTML = Probe.reportHtml(report);
      box.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    return report;
  },
  evaluate(report) {
    const items = report.items || {};
    const status = (id) => (items[id] && items[id].status) || "idle";
    const detail = (id) => (items[id] && items[id].detail) || "";
    let score = 100;
    const findings = (report.compatibility || []).map((text) => ({ level: "unknown", title: "请求参数兼容", text }));
    const cut = (id, amount, title, text) => {
      if (status(id) !== "fail") return;
      score -= amount;
      findings.push({ level: amount >= 20 ? "bad" : "warn", title, text: text + (detail(id) ? " " + detail(id) : "") });
    };
    cut("echo", 35, "模型回显不一致", "请求与响应的 model 字段不同，可能涉及模型别名或路由映射。请核对文档并结合指纹复测，不能据此确认换模。");
    cut("protocol", 20, "协议没有按原样转达", "返回的不是可识别的对话协议，客户端拿到的不是上游应有的格式。");
    cut("shape", 15, "响应结构被改过", "标准消息字段缺失，中转可能包了一层或把字段弄丢了。");
    cut("system", 15, "系统指令检查未通过", "本次回答未遵循系统约束，可能受模型行为或接口处理影响，需同条件复测。");
    cut("memory", 15, "上下文检查未通过", "本次回答未复现上一轮暗号，请核对上下文兼容性并复测。");
    if (["fail", "skip", "unknown"].includes(status("limit"))) findings.push({
      level: "ok", title: status("limit") === "fail" ? "输出限制异常（接口功能）" : status("limit") === "skip" ? "输出上限参数不支持" : "输出限制无法确认",
      text: "输出控制单独展示为兼容性结果，不用于判断换模或降智。" + detail("limit")
    });
    cut("stream", 10, "没有真正的流式", "打开 stream 后没有收到逐段分片。中转可能把流式缓冲成一次性返回，或根本没转发。");
    cut("tools", 10, "工具调用被丢掉", "请求里带了 tools，响应却没有 tool_calls。中转可能剥掉了工具字段。");
    cut("usage", 8, "用量对不上账", "响应里没有 token 用量。中转不给账，就无法核对有没有多扣。");
    cut("replay", 8, "同样的请求不稳定", "第二次相同请求失败，或无法重放。");
    if (status("cache") === "miss") findings.push({ level: "ok", title: "提示词缓存未命中", text: "接口有缓存字段，但这次没有命中。这不等于掺水。" });
    if (status("cache") === "skip") findings.push({ level: "ok", title: "没有暴露缓存字段", text: "响应里看不到提示词缓存。只能说明中转没把缓存信息交出来，不能单凭这一条判掺水。" });
    ["vision", "reasoning"].forEach((id) => {
      if (status(id) === "skip") findings.push({ level: "ok", title: Probe.checks.find((item) => item.id === id).name + "明确不支持", text: "接口直接拒绝了这项参数，属于能力边界，不算偷偷掺水。" + detail(id) });
    });
    score = Math.max(0, Math.min(100, score));
    const hard = status("echo") === "fail" || status("protocol") === "fail";
    const warns = findings.filter((item) => item.level === "warn" || item.level === "bad").length;
    let level = "ok";
    let title = "功能正常";
    let summary = "本次已测协议、参数与响应行为通过检查，不能据此确认模型身份。" + (status("limit") === "pass" ? "输出上限检测通过。" : "输出控制另列兼容性结果，未据此判断掺水。");
    if (hard || score < 60) {
      level = "bad";
      title = "多项功能异常";
      summary = "关键接口检查未通过，请查看具体项目并核对协议、参数与模型别名。接口异常不等于模型被替换。";
    } else if (warns > 0 || score < 85) {
      level = "warn";
      title = "部分功能异常";
      summary = "部分已测参数或接口行为未达到预期，需要复核兼容性；不据此判断模型真假或能力下降。";
    }
    if (!findings.length) findings.push({ level: "ok", title: "关键项目都通过", text: "模型回显、结构、指令、记忆和用量都对得上。" });
    return { score, level, title, summary, findings };
  },
  reportHtml(report) {
    if (!report || report.score == null) return "";
    const evaluated = report.items && Object.keys(report.items).length ? Probe.evaluate(report) : null;
    report = { ...report,
      title: Poster.titles[report.level] || "功能情况暂无法判断",
      summary: "接口功能只反映协议、参数与响应行为，不判断模型身份。",
      findings: evaluated?.findings || []
    };
    const tone = report.level === "bad" ? "bad" : report.level === "warn" ? "warn" : "ok";
    const findings = (report.findings || []).map((item) => `<div class="finding ${item.level}"><b>${UI.esc(item.title)}</b><p>${UI.esc(item.text)}</p></div>`).join("");
    const stats = report.stats || {};
    const cell = (label, value) => `<div class="relay-stat"><span>${label}</span><b>${UI.esc(value)}</b></div>`;
    const shared = report.shared ? `<p class="note relay-shared">这是一份分享结果。链接和海报里没有密钥，也没有原始响应。</p>` : "";
    return `<article class="panel mt16 relay-report">
      <div class="panel-hd"><h3>中转站功能检测报告</h3><span class="badge ${tone}"><i></i>${UI.esc(report.title)}</span></div>
      <div class="relay-score">
        ${UI.ring(report.score, report.level === "bad" ? "#ef5d5d" : report.level === "warn" ? "#f0a03a" : "#22c58b")}
        <div>
          <h3>${UI.esc(report.title)}</h3>
          <p>${UI.esc(report.summary)}</p>
          <p class="note">${UI.esc(stats.host || "未记录接口")} · ${UI.esc(report.modelName || report.modelId || "")} · ${UI.esc(report.time || "")}</p>
        </div>
      </div>
      <div class="relay-stats">
        ${cell("首个请求", Poster.seconds(stats.firstMs))}
        ${cell("总耗时", Poster.seconds(stats.elapsedMs))}
        ${cell("输入 tokens", Poster.count(stats.inputTokens))}
        ${cell("输出 tokens", Poster.count(stats.outputTokens))}
        ${cell("检测请求数", Poster.count(stats.requests))}
      </div>
      ${shared}
      <div class="findings">${findings}</div>
      <div class="trace-explain"><h3>先看具体项目，再决定是否复测</h3><p>“失败”表示这次请求或检查没有通过；“不支持”表示接口明确拒绝该能力；缓存未命中也不等于改写请求。模型回显不一致、指令测试失败都是需要复核的线索，不能单独证明模型被替换。</p><p>保持同一个模型 ID、接口和设置再测一次，并结合逐项明细判断。复测会使用你自己的 API 额度。</p><div class="entry-actions">${report.shared ? `<a class="btn btn-primary" href="relay.html">检查我的 API</a>` : `<button class="btn btn-ghost" type="button" data-action="retry-probe">用当前接口设置复测</button>`}<a class="btn btn-ghost" href="trace.html?mode=manual">再做一次模型指纹检测</a></div></div>
    </article>`;
  }
};
