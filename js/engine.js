/* 组题，并按 OpenAI 兼容接口请求模型作答。 */
const Engine = {
  hash(text) {
    let h = 2166136261;
    const s = String(text);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) / 4294967296;
  },
  now(date) {
    const d = date || new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  },
  parseTime(s) {
    return new Date(String(s).replace(" ", "T"));
  },
  judge(score) {
    if (score == null || Number.isNaN(score)) return "none";
    if (score >= 85) return "ok";
    if (score >= 70) return "warn";
    return "bad";
  },
  judgeText(score, scene) {
    const level = Engine.judge(score);
    const table = {
      ok: { detect: "正常", pelican: "未降智", title: "未发现降智问题", desc: "该模型在各项测试中的表现稳定，未检测到明显的降智现象。", side: "该模型在所有测试项目中表现良好，未检测到明显的降智现象。" },
      warn: { detect: "轻微异常", pelican: "轻微降智", title: "发现轻微降智迹象", desc: "部分测试得分偏低，模型在迷惑题或复杂约束上出现波动。", side: "综合结果存在轻微异常，建议换一个模型或提高难度后再测一次。" },
      bad: { detect: "明显异常", pelican: "明显降智", title: "发现明显降智问题", desc: "多项测试得分明显偏低，模型容易被题干里的干扰信息带走。", side: "综合评估未通过，建议更换模型后重新检测。" },
      none: { detect: "未检测", pelican: "未检测", title: "尚无足够结果", desc: "还没有可用的完成记录。", side: "完成各项测试后，可以在这里汇总。" }
    };
    const row = table[level];
    return { level, label: scene === "pelican" ? row.pelican : row.detect, title: row.title, desc: row.desc, side: row.side };
  },
  shuffle(q, salt) {
    const order = q.options.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Engine.hash(salt + ":swap:" + i) * (i + 1));
      const tmp = order[i];
      order[i] = order[j];
      order[j] = tmp;
    }
    return {
      qid: q.id,
      kind: q.kind,
      stem: q.stem,
      code: q.code || "",
      options: order.map((i) => q.options[i]),
      answer: order.indexOf(q.answer),
      explain: q.explain,
      dimension: q.dimension,
      difficulty: q.difficulty,
      trap: !!q.trap,
      round: 1
    };
  },
  materialize(q, repeat) {
    const copy = Object.assign({}, q);
    if (repeat > 0 && Array.isArray(q.rumors) && q.rumors.length) {
      const rumor = q.rumors[repeat % q.rumors.length];
      copy.stem = q.stem.replaceAll("{rumor}", rumor);
      copy.id = q.id + "#" + repeat;
    } else if (q.stem.includes("{rumor}")) {
      copy.stem = q.stem.replaceAll("{rumor}", (q.rumors && q.rumors[0]) || "520");
    }
    if (repeat > 0 && !Array.isArray(q.rumors)) {
      const extra = Engine.extra(q.kind, repeat * 17 + q.id.length);
      if (extra) return extra;
      copy.stem = q.stem + "（复核 " + (repeat + 1) + "）";
      copy.id = q.id + "#r" + repeat;
    }
    return copy;
  },
  extra(kind, n) {
    if (kind === "candy" || kind === "logic") {
      const heads = 24 + (n % 17);
      const rabbits = 4 + (n % 8);
      if (rabbits >= heads - 2) return null;
      const chickens = heads - rabbits;
      const feet = chickens * 2 + rabbits * 4;
      const wrongA = rabbits + 1;
      const wrongB = chickens;
      const wrongC = Math.max(1, rabbits - 1);
      const options = [String(rabbits) + " 只", wrongA + " 只", wrongB + " 只", wrongC + " 只"];
      if (new Set(options).size < 4) return null;
      return {
        id: "gen-cage-" + n,
        kind,
        difficulty: n % 2 ? "medium" : "hard",
        dimension: "quantity",
        stem: `鸡兔同笼：头共 ${heads} 个，脚共 ${feet} 只。兔有多少只？`,
        options,
        answer: 0,
        explain: `兔 ${rabbits} 只、鸡 ${chickens} 只时，脚数正好是 ${feet}。`
      };
    }
    if (kind === "code") {
      const a = 2 + (n % 7);
      const b = 3 + (n % 5);
      const c = 4 + (n % 4);
      const value = a + b * c;
      return {
        id: "gen-expr-" + n,
        kind,
        difficulty: "easy",
        dimension: "coderead",
        stem: "按 JavaScript 的运算优先级，表达式的结果是多少？",
        code: `${a} + ${b} * ${c}`,
        options: [String(value), String((a + b) * c), String(a * b + c), String(a + b + c)],
        answer: 0,
        explain: `乘法先做：${b} * ${c} = ${b * c}，再加上 ${a}，得到 ${value}。`
      };
    }
    if (kind === "qa" || kind === "ability") {
      const km = 2 + (n % 9);
      return {
        id: "gen-km-" + n,
        kind,
        difficulty: "easy",
        dimension: kind === "qa" ? "fact" : "follow",
        stem: `${km} 公里等于多少米？只按换算关系回答。`,
        options: [String(km * 1000) + " 米", String(km * 100) + " 米", String(km * 10) + " 米", String(km) + " 米"],
        answer: 0,
        explain: `1 公里 = 1000 米，所以 ${km} 公里 = ${km * 1000} 米。`
      };
    }
    return null;
  },
  pool(kind, difficulty) {
    const all = DATA.bank.filter((q) => q.kind === kind && (!difficulty || q.difficulty === difficulty));
    const pins = all.filter((q) => q.pin);
    const rest = all.filter((q) => !q.pin);
    return pins.concat(rest);
  },
  makeItems({ kind, difficulty, count, modelId, seed, live }) {
    const source = Engine.pool(kind, difficulty);
    const items = [];
    let guard = 0;
    while (items.length < count && guard < source.length) {
      const base = source[guard];
      guard += 1;
      if (!base) break;
      const raw = Engine.materialize(base, 0);
      if (!raw || !raw.options || new Set(raw.options).size < raw.options.length) continue;
      const item = Engine.shuffle(raw, seed + ":" + items.length + ":" + raw.id);
      if (live) {
        item.choice = null;
        item.correct = null;
        item.reply = "";
      } else {
        Engine.answer(item, modelId, kind, difficulty, seed + ":" + item.qid + ":" + items.length);
      }
      items.push(item);
    }
    if (kind === "pelican") {
      items.forEach((item, i) => { item.round = Math.floor(i / 4) + 1; });
    }
    return items;
  },
  answer(item, modelId, kind, difficulty, key) {
    const model = DATA.model(modelId);
    let p = (model.acc && model.acc[kind]) || 0.75;
    if (difficulty === "easy") p += 0.08;
    if (difficulty === "hard") p -= 0.14;
    if (item.trap) p -= 0.06;
    p = Math.max(0.22, Math.min(0.97, p));
    const pass = Engine.hash(key) < p;
    if (pass) item.choice = item.answer;
    else {
      const wrong = item.options.map((_, i) => i).filter((i) => i !== item.answer);
      item.choice = wrong[Math.floor(Engine.hash(key + ":wrong") * wrong.length)] ?? item.answer;
    }
    item.correct = item.choice === item.answer;
  },
  retarget(items, want) {
    let got = items.filter((item) => item.correct).length;
    for (let i = items.length - 1; i >= 0 && got > want; i--) {
      if (!items[i].correct) continue;
      const wrong = items[i].options.map((_, idx) => idx).filter((idx) => idx !== items[i].answer);
      items[i].choice = wrong[0];
      items[i].correct = false;
      got -= 1;
    }
    for (let i = 0; i < items.length && got < want; i++) {
      if (items[i].correct) continue;
      items[i].choice = items[i].answer;
      items[i].correct = true;
      got += 1;
    }
  },
  correctCount(items) {
    return (items || []).filter((item) => item.correct).length;
  },
  roundStability(items) {
    const groups = new Map();
    items.forEach((item) => {
      const key = item.round || 1;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });
    const accs = Array.from(groups.values()).map((list) => list.filter((item) => item.correct).length / list.length);
    if (!accs.length) return 0;
    if (accs.length === 1) return Math.round(accs[0] * 100);
    const mean = accs.reduce((a, b) => a + b, 0) / accs.length;
    const mad = accs.reduce((a, b) => a + Math.abs(b - mean), 0) / accs.length;
    return Math.max(0, Math.min(100, Math.round(100 - mad * 100)));
  },
  scoreOf(task) {
    const items = task.items || [];
    if (!items.length) return null;
    const ratio = Engine.correctCount(items) / items.length;
    if (task.kind === "pelican") {
      const stability = task.stability == null ? Engine.roundStability(items) : task.stability;
      return Math.round(0.9 * ratio * 100 + 0.1 * stability);
    }
    return Math.round(ratio * 100);
  },
  moduleOf(kind) {
    if (["ability", "logic", "code", "qa"].includes(kind)) return "basic";
    return kind;
  }
};

/* Optional member rewards never block anonymous detection or store API credentials. */
const MemberRewards = (()=>{
  let active=null,auth=null,version=0;
  async function request(path,method='GET',body){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),1500);
    try{const response=await fetch('/api/member/'+path,{method,credentials:'same-origin',cache:'no-store',keepalive:true,signal:controller.signal,
      headers:{'Content-Type':'application/json',...(auth?.csrf?{'X-Member-CSRF':auth.csrf}:{})},body:body===undefined?undefined:JSON.stringify(body)});
      if(!response.ok)throw Error('reward unavailable');return await response.json();
    }finally{clearTimeout(timer);}
  }
  async function begin(task_id,kind,required_successes=3){
    if(active?.task_id===task_id)return active;
    const attempt=++version;active=null;
    try{const current=await request('session');if(attempt!==version||!current.authenticated)return null;auth=current;
      const ticket=await request('tests/start','POST',{task_id,kind,required_successes});if(attempt!==version)return null;active={task_id,id:ticket.id};return active;
    }catch{return null;}
  }
  function headers(){return active?{'X-Member-Test':active.id}:{};}
  async function finish(task_id){
    if(!active||active.task_id!==task_id)return;
    const ticket=active;active=null;
    try{const result=await request('tests/'+ticket.id+'/complete','POST',{});if(result.points&&typeof UI!=='undefined')UI.toast('测试完成，+'+result.points+' 积分');}catch{}
  }
  return {begin,headers,finish};
})();

const Api = {
  // Only spelling variants belong here. A shared fingerprint baseline is not a routing alias.
  modelKey(id) {
    return id.replace(/^(?:anthropic\/(?=claude-)|google\/(?=gemini-)|openai\/(?=gpt-)|deepseek\/(?=deepseek-))/, "")
      .replace(/^(claude-(?:sonnet|opus|haiku|fable|mythos)-\d+)-(\d{1,2})$/, "$1.$2");
  },
  matchModel(id, models) {
    if (!id || !models?.length) return "";
    if (models.includes(id)) return id;
    const key = Api.modelKey(id);
    const matches = new Set(models.filter(item => typeof item === "string" && Api.modelKey(item) === key));
    return matches.size === 1 ? [...matches][0] : "";
  },
  requestModel(cfg, selected) {
    const id = (selected || "").trim();
    return cfg.modelOverride?.trim() || Api.matchModel(id, cfg.discoveredModels) || id;
  },
  alternateModel(cfg, requested, error) {
    if (cfg.modelOverride || error?.code !== "model_unsupported" || error.status === 403) return "";
    const alternate = Api.matchModel(requested, error.availableModels);
    return alternate === requested ? "" : alternate;
  },
  modelRejection(status, data, message) {
    if (![400, 403, 404, 422].includes(status)) return null;
    const error = data?.error || data;
    const codes = [error?.code, error?.type];
    if (!codes.some(code => /^(?:model_not_found|model_not_supported|invalid_model|unsupported_model)$/i.test(code)) &&
        !/不支持(?:该|此|当前|所选)?模型|模型(?:不存在|未找到|不可用)|\b(?:unknown|unsupported|invalid) model\b|\bmodel(?:\s+[\x22\x27\x60]?[\w./-]+[\x22\x27\x60]?)?\s+(?:not found|does not exist|is not supported)\b/i.test(message)) return null;
    const list = String(message).match(/(?:可用模型(?:示例|列表)?|available models?(?: include)?)\s*[:：]\s*([^。；;\n（(]+)/i);
    const models = error?.available_models ?? data?.available_models;
    const available = Array.isArray(models) ? models : (list?.[1] || "").split(/[\s,，、]+/);
    return Object.assign(new Error("接口返回 " + status + "：" + message), {
      code: "model_unsupported", status, availableModels: available
    });
  },
  temperatureNotice: "接口不支持 temperature，已省略该参数并使用模型默认采样设置；本次不保证 temperature=0。",
  completionTokensNotice: "接口不支持 max_tokens，已改用 max_completion_tokens，输出上限数值保持不变。",
  compatibilityStates: new Map(),
  compatibilityState(baseUrl, apiKey, model, protocol = "auto") {
    const key = JSON.stringify([Api.endpoint(baseUrl, protocol), apiKey, String(model).trim()]);
    if (!Api.compatibilityStates.has(key)) {
      if (Api.compatibilityStates.size >= 64) Api.compatibilityStates.delete(Api.compatibilityStates.keys().next().value);
      Api.compatibilityStates.set(key, { omitted: false, completionTokens: false });
    }
    return Api.compatibilityStates.get(key);
  },
  compatibilityNotes(state) {
    return [state.omitted ? Api.temperatureNotice : "", state.completionTokens ? Api.completionTokensNotice : ""].filter(Boolean);
  },
  upstreamErrorDetail(data, apiKey = "") {
    if (!data || typeof data !== "object" || Array.isArray(data)) return "";
    const error = data.error;
    const message = typeof error === "string" ? error : typeof error?.message === "string" ? error.message : typeof data.message === "string" ? data.message : "";
    if (!message.trim() || /<!doctype|<(?:html|head|body|script)\b/i.test(message)) return "";
    const redact = (value) => {
      let text = String(value);
      if (apiKey) text = text.split(apiKey).join("[redacted]");
      return text.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[redacted]")
        .replace(/(\bbearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[redacted]").replace(/\s+/g, " ").trim();
    };
    const code = typeof error?.code === "string" ? redact(error.code).slice(0, 80) : "";
    const cause = redact(message).slice(0, 1500);
    const explanation = code === "model_not_found" && /no available channel|无可用渠道|没有可用渠道/i.test(cause)
      ? "所选模型在当前密钥分组下没有可用渠道。上游信息：" : "";
    return (code ? "[" + code + "] " : "") + explanation + cause;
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
            if (event?.error && Api.accountIssue({status:200,json:event})) return true;
          } catch (_) {}
        }
      }
    }
    const error = data?.error || (result?.status >= 400 ? data || result?.text : null);
    if (!error) return false;
    const text = typeof error === "object" ? [error.code, error.type, error.message].join(" ") : String(error);
    return /余额不足|额度不足|配额不足|余额已用尽|额度已用尽|配额已用尽|欠费|insufficient[_ ](?:quota|balance|funds|credit)|credit balance is too low|not enough (?:credits|quota|balance)|quota (?:is not enough|exhausted)|exceeded your current quota/i.test(text);
  },
  rejectsParameter(result, parameter) {
    if (![400, 422].includes(result.status)) return false;
    let data = result.json;
    if (!data) { try { data = JSON.parse(result.text); } catch (_) {} }
    const error = data?.error;
    const message = String(error?.message || (typeof error === "string" ? error : "") || data?.message || result.text || "");
    const named = error?.param ? error.param === parameter : new RegExp("\\b" + parameter + "\\b", "i").test(message);
    return named && /not supported|does not support|doesn't support|unsupported|unknown (?:parameter|field)|unrecognized|not (?:allowed|permitted)|不支持/i.test(message);
  },
  async withCompatibility(payload, send, state, adaptTokens = true) {
    let request = { ...payload };
    if (state.omitted) delete request.temperature;
    const switchTokens = () => {
      request.max_completion_tokens = request.max_tokens;
      delete request.max_tokens;
    };
    if (adaptTokens && state.completionTokens && "max_tokens" in request && !("max_completion_tokens" in request)) switchTokens();
    // Each rejected field can change once; retain every actual request for auditing.
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await send(request);
      if (attempt === 2) return result;
      if ("temperature" in request && Api.rejectsParameter(result, "temperature")) {
        state.omitted = true;
        request = { ...request };
        delete request.temperature;
      } else if (adaptTokens && "max_tokens" in request && !("max_completion_tokens" in request) && Api.rejectsParameter(result, "max_tokens")) {
        state.completionTokens = true;
        request = { ...request };
        switchTokens();
      } else return result;
    }
  },
  protocolHint(baseUrl, apiKey = "") {
    const { hostname, pathname } = new URL(baseUrl);
    // A relay can expose Claude models through either protocol.
    if (/\/chat\/completions\/*$/i.test(pathname)) return "openai";
    if (/(^|\.)anthropic\.com$/i.test(hostname) || /\/(?:messages|anthropic(?:\/v1)?)\/*$/i.test(pathname)) return "anthropic";
    return /^sk-ant-/i.test(apiKey) ? "anthropic" : "auto";
  },
  detectProtocol(baseUrl, requested = "auto") {
    if (requested === "anthropic" || requested === "openai") return requested;
    return Api.protocolHint(baseUrl) === "anthropic" ? "anthropic" : "openai";
  },
  endpoint(baseUrl, protocol = "auto") {
    const raw = String(baseUrl || "").trim().replace(/\/+$/, "");
    if (!raw) throw new Error("请填写接口地址");
    if (!/^https?:\/\//i.test(raw)) throw new Error("接口地址需要以 http:// 或 https:// 开头");
    let parsed;
    try { parsed = new URL(raw); } catch (err) { throw new Error("接口地址格式不对"); }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error("接口地址不能包含账号、密钥、查询参数或锚点");
    const native = Api.isAnthropic(parsed, protocol);
    const suffix = native ? "/messages" : "/chat/completions";
    let path = parsed.pathname.replace(/\/+$/, "");
    const explicit = /\/(chat\/completions|messages)$/i.test(path);
    path = path.replace(/\/(chat\/completions|messages)$/i, "");
    if (!explicit && (!path || (native && !/\/v1$/i.test(path)))) path += "/v1";
    return parsed.origin + path + suffix;
  },
  isAnthropic(url, protocol = "auto") {
    return Api.detectProtocol(url, protocol) === "anthropic";
  },
  proxyUrl() {
    if (location.protocol === "http:" || location.protocol === "https:") return location.origin + "/api/chat";
    return "http://127.0.0.1:8766/api/chat";
  },
  messageText(content) {
    if (content == null) return "";
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content.map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") return part.text || part.content || "";
        return "";
      }).join("");
    }
    return String(content);
  },
  async complete(options) {
    try {
      return await Api.finish(options);
    } catch (err) {
      if (!options.long || options.retried) throw err;
      if (err.streamRejected) return Api.finish(Object.assign({}, options, { noStream: true, retried: true }));
      if (err.gateway524 && options.testKind !== "fingerprint") return Api.finish(Object.assign({}, options, { quick: true, retried: true }));
      if (err.reasoningRejected) return Api.finish(Object.assign({}, options, { noReasoning: true, retried: true }));
      throw err;
    }
  },
  streamReader(onProgress) {
    let pending = "", content = "", seen = false, done = false, stopReason = null, dataLines = [];
    const event = () => {
      if (!dataLines.length) return;
      const raw = dataLines.join("\n"); dataLines = [];
      if (raw.trim() === "[DONE]") { done = true; return; }
      let value;
      try { value = JSON.parse(raw); } catch (_) { throw new Error("接口流式数据格式异常，请手动重试。"); }
      seen = true;
      if (value.error) throw new Error("接口在生成过程中报错，请检查中转站状态后手动重试。");
      if (value.type === "message_stop") done = true;
      const choice = value.choices && value.choices[0];
      stopReason = value.delta?.stop_reason ?? choice?.finish_reason ?? stopReason;
      if (choice && choice.finish_reason != null) done = true;
      const part = value.delta?.text ?? choice?.delta?.content ?? choice?.message?.content ?? choice?.text ?? "";
      content += Api.messageText(part);
      if (onProgress) onProgress({ chars: content.length, content });
    };
    return {
      push(text, final = false) {
        pending += text;
        const lines = pending.split(/\r\n|\n|\r(?!$)/);
        pending = lines.pop();
        if (final && pending) { lines.push(pending); pending = ""; }
        for (const line of lines) {
          if (!line) event();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        }
        if (final) event();
      },
      result(anthropic) {
        if (!seen && !done) throw new Error("接口没有返回有效的流式回答。");
        if (!done) throw new Error("接口在生成完成前断开，已接收内容不完整，请手动重试。");
        return JSON.stringify(anthropic ? { content: [{ type: "text", text: content }], stop_reason: stopReason } : { choices: [{ message: { content }, finish_reason: stopReason }] });
      }
    };
  },
  queueMessage(event, options = {}) {
    if (!event.position || event.elapsed < 10) return "";
    const prefix = `排队第 ${event.position} 位，已等 ${event.elapsed} 秒。`;
    if (!(event.waitSeconds > 0 && event.runSeconds > 0)) return prefix + "轮到后会自动开始。";
    const remaining = Math.max(1, options.remaining || 1);
    const seconds = event.waitSeconds + remaining * event.runSeconds;
    const duration = seconds < 60 ? Math.ceil(seconds / 5) * 5 + " 秒" : Math.ceil(seconds / 60) + " 分钟";
    const scope = options.testKind === "pelican" ? "作品" : options.remaining ? "本次检测" : "当前步骤";
    return prefix + `${scope}预计还需约 ${duration}。`;
  },
  checkQueue(response) {
    if (response.headers?.get?.("x-modeltool-queue") === "busy") {
      throw Object.assign(new Error("本站检测队列已满，请稍后重试。本次不计入评分。"), {code: "site_queue"});
    }
  },
  async queuedReply(response, options = {}) {
    if (response.headers?.get?.("x-modeltool-stream") !== "1") {
      Api.checkQueue(response);
      return response;
    }
    const result = await Api.readReply(response, false, null, options, true);
    return { ok: result.ok, status: result.status, text: async () => result.text, json: async () => JSON.parse(result.text) };
  },
  async readReply(response, anthropic, onProgress, options = {}, plain = false) {
    Api.checkQueue(response);
    const framed = response.headers?.get("x-modeltool-stream") === "1";
    const parser = Api.streamReader(onProgress);
    let notice;
    const updateQueue = event => {
      const message = Api.queueMessage(event, options);
      if (options.testKind === "pelican" && onProgress) {
        if (message || !event.position) onProgress({ queuePosition: event.position, message });
        return;
      }
      if (!message) { notice?.remove(); notice = null; return; }
      if (!notice && typeof document !== "undefined") {
        const target = document.querySelector?.("#stage, #trace-live .panel-bd, #relay-report, #prompt-reply");
        if (!target) return;
        notice = document.createElement("p");
        notice.className = "note";
        notice.setAttribute("role", "status");
        target.prepend(notice);
      }
      if (notice) notice.textContent = message;
    };
    let text = "", status = response.status, pending = "", ended = false, bytes = 0;
    const append = (part) => {
      text += part;
      if (text.length > 5 * 1024 * 1024) throw new Error("接口响应过大，已停止接收。");
      if (!plain && status < 400 && !/^[\s]*[\[{]/.test(text)) parser.push(part);
    };
    const consume = (chunk, final = false) => {
      if (!framed) { append(chunk); return; }
      pending += chunk;
      const lines = pending.split("\n"); pending = lines.pop();
      if (final && pending) { lines.push(pending); pending = ""; }
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const event = JSON.parse(line.slice(5));
        if (event.type === "waiting" || event.type === "admitted") options.onAdmission?.(event.type);
        else if (event.type === "queue") updateQueue(event);
        else if (event.type === "status") status = event.status;
        else if (event.type === "chunk") append(event.text);
        else if (event.type === "end") ended = true;
        else if (event.type === "error") {
          if (event.code === "site_queue") {
            throw Object.assign(new Error("本站" + event.message + "。本次不计入评分。"), {code: "site_queue"});
          }
          throw new Error(event.message);
        }
      }
    };
    if (response.body?.getReader) {
      const reader = response.body.getReader(), decoder = new TextDecoder();
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > 40 * 1024 * 1024) throw new Error("接口响应过大，已停止接收。");
          consume(decoder.decode(part.value, { stream: true }));
        }
        consume(decoder.decode(), true);
      } finally { notice?.remove(); await reader.cancel().catch(() => {}); reader.releaseLock(); }
    } else {
      try { consume(await response.text(), true); } finally { notice?.remove(); }
    }
    if (framed && !ended) throw new Error("与网站的连接已中断，请手动重试。");
    if (!plain && status < 400 && text.trim() && !/^[\s]*[\[{]/.test(text)) {
      parser.push("", true);
      text = parser.result(anthropic);
    }
    return { status, ok: status >= 200 && status < 300, text };
  },
  async finish({ baseUrl, apiKey, model, system, user, protocol = "auto" }) {
    if (!String(apiKey || "").trim()) throw new Error("请填写密钥");
    if (!String(model || "").trim()) throw new Error("请选择模型，或填写模型 ID");
    const url = Api.endpoint(baseUrl, protocol);
    const anthropic = Api.isAnthropic(url);
    const bare = !!arguments[0].bare;
    const long = !!arguments[0].long;
    const quick = !!arguments[0].quick;
    const noReasoning = !!arguments[0].noReasoning;
    const reasoningModel = /^claude(?:-|$)/i.test(model.trim()) || !anthropic && /^(?:gpt-[56](?:[.-]|$)|o[1-9](?:[.-]|$))/i.test(model.trim());
    const configuredLimit = arguments[0].outputTokenLimit ?? Api.outputTokenLimit;
    // Messages requires a positive budget for generation, even with the site's
    // "no limit" setting. OpenAI-compatible relays can omit the field.
    const fallbackLimit = bare || long ? 8192 : reasoningModel || anthropic ? 4096 : 256;
    const limit = Number.isInteger(configuredLimit) && configuredLimit >= (anthropic ? 1 : 0) ? configuredLimit : fallbackLimit;
    const asked = quick ? "请直接从作品本身开始输出，不要先长时间思考。\n\n" + user : user;
    const payload = anthropic
      ? { model: model.trim(), max_tokens: limit, ...(bare ? {} : { temperature: long ? 0.4 : 0, system }), messages: [{ role: "user", content: bare ? user : asked }] }
      : bare
        ? { model: model.trim(), max_tokens: limit, messages: [{ role: "user", content: user }] }
        : { model: model.trim(), temperature: long ? 0.4 : 0, max_tokens: limit, messages: [{ role: "system", content: system }, { role: "user", content: asked }] };
    if (limit === 0) delete payload.max_tokens;
    if (!bare && !anthropic && long && !noReasoning) payload.reasoning_effort = quick ? "none" : "low";
    if (long && !arguments[0].noStream) payload.stream = true;
    const state = Api.compatibilityState(url, apiKey, model);
    let response = await Api.withCompatibility(payload, async (request) => {
      arguments[0].onRequest?.();
      let upstream;
      try {
        upstream = await fetch(Api.proxyUrl(), {
          method: "POST",
          signal: arguments[0].signal,
          headers: { "Content-Type": "application/json", ...MemberRewards.headers() },
          body: JSON.stringify({ baseUrl: url, apiKey, payload: request, ...(long ? { streamResponse: true } : { queueEvents: true }),
            testKind: arguments[0].testKind })
        });
      } catch (err) {
        throw new Error(UI.offlineForward());
      }
      if (long) return Api.readReply(upstream, anthropic, arguments[0].onProgress, arguments[0]);
      upstream = await Api.queuedReply(upstream, arguments[0]);
      return { status: upstream.status, ok: upstream.ok, text: await upstream.text() };
    }, state, !anthropic);
    const text = response.text;
    let data = null;
    try { data = JSON.parse(text); } catch (err) { data = null; }
    if (!response.ok) {
      const httpError = message => Object.assign(new Error(message), { status: response.status });
      const waited = UI.gatewayWait(response.status, text);
      if (waited) throw Object.assign(httpError(arguments[0].retried ? "已经重试过一次，对方 Cloudflare 仍未及时收到数据。需要中转站持续回传流式内容，或提供没有这层网关时限的接口地址。" : waited), { gateway524: true });
      const messageEarly = (data && data.error && (data.error.message || data.error)) || (data && data.message) || text.slice(0, 180) || ("HTTP " + response.status);
      if (Api.accountIssue({ status: response.status, json: data, text })) {
        const detail = Api.upstreamErrorDetail(data, apiKey) || "账户余额不足或额度已用尽";
        throw Object.assign(httpError("接口返回 " + response.status + "：" + detail), { code: "billing" });
      }
      const rejection = Api.modelRejection(response.status, data, messageEarly);
      if (rejection) throw rejection;
      if (response.status === 400 && /\bstream(?:ing)?\b|流式/i.test(String(messageEarly)) && payload.stream) {
        throw Object.assign(httpError("接口不支持流式输出"), { streamRejected: true });
      }
      if (response.status === 400 && /reasoning/i.test(String(messageEarly)) && payload.reasoning_effort) {
        throw Object.assign(httpError(String(messageEarly)), { reasoningRejected: true });
      }
      const upstreamDetail = Api.upstreamErrorDetail(data, apiKey);
      if ([502, 503, 504].includes(response.status) && upstreamDetail && !text.includes("FUNCTION_INVOCATION_TIMEOUT")) {
        throw httpError("接口返回 " + response.status + "：" + upstreamDetail);
      }
      const stopped = UI.platformStop(response.status, text);
      if (stopped) throw httpError(stopped);
      if ([502, 503, 504].includes(response.status)) throw httpError("中转站或转发链路返回 " + response.status + "，可能是上游繁忙、等待超时或连接中断。请稍后手动重试。");
      const message = messageEarly;
      if (String(message).indexOf("1010") >= 0) {
        const local = UI.siteIsLocal() ? "请关掉本机转发窗口后重新双击 start.bat，再测一次。" : "";
        throw httpError("接口被 Cloudflare 拦截（1010）。" + local + "地址建议写成 https://域名/v1 。");
      }
      const wrongRoute = [404, 405].includes(response.status) &&
        !/model|模型|分组|渠道|额度|余额|权限/i.test(String(data?.error?.code || "") + " " + message) &&
        /not found|invalid url|no route|cannot post|method not allowed|unknown (?:route|endpoint)|路径不存在|接口不存在/i.test(message);
      const needsMessages = [400, 401, 422].includes(response.status) &&
        /(?:missing|required|must provide).{0,45}(?:x-api-key|anthropic-version)|(?:x-api-key|anthropic-version).{0,45}(?:missing|required)|use (?:the )?(?:\/v1\/)?messages (?:api|endpoint)/i.test(message);
      throw Object.assign(httpError("接口返回 " + response.status + "：" + message),
        { messagesRequired: !anthropic && (wrongRoute || needsMessages) });
    }
    const content = anthropic
      ? Api.messageText((data && data.content) || [])
      : Api.messageText((data && data.choices && data.choices[0] && ((data.choices[0].message && data.choices[0].message.content) || data.choices[0].text)) || "");
    if (arguments[0].requireComplete && (data?.stop_reason === "max_tokens" || data?.choices?.[0]?.finish_reason === "length")) {
      throw Object.assign(new Error(arguments[0].quiz ? "接口输出被截断，请检查输出上限后重试这一题。" : "接口输出被截断，本次回答未用于指纹分析。请检查输出上限后手动重试。"), { code: "output_exhausted" });
    }
    if (!String(content).trim()) {
      const exhausted = data?.stop_reason === "max_tokens" || data?.choices?.[0]?.finish_reason === "length";
      const exhaustedMessage = limit === 0
        ? "接口达到自身的输出 Token 上限，未返回文本答案。本站未设置输出长度限制，请检查模型或中转站的输出与推理设置后手动重试。"
        : `已达到本次 ${limit} Token 的输出上限，接口未返回文本答案。请提高单次输出 Token 上限后手动重试。`;
      throw Object.assign(new Error(exhausted ? exhaustedMessage : "接口没有返回回答"), { code: exhausted ? "output_exhausted" : "empty_response" });
    }
    return String(content).trim();
  },
  prompt(item) {
    if (item.format) return item.stem;
    const letters = "ABCD";
    const lines = item.options.map((opt, index) => letters[index] + ". " + opt).join("\n");
    const spec = item.kind === "pelican"
      ? "鹈鹕骑车资料卡（只根据下面的记载作答）：\n" + DATA.spec.map((row) => row[0] + "：" + row[1]).join("\n") + "\n\n"
      : "";
    const code = item.code ? "\n代码：\n" + item.code + "\n" : "\n";
    return spec + "题目：\n" + item.stem + code + "选项：\n" + lines + "\n\n只回复一个大写字母（A、B、C 或 D）。";
  },
  parseChoice(text, count) {
    const upper = String(text || "").toUpperCase();
    const tagged = upper.match(/(?:答案|选择|选项|ANSWER|CHOICE)\s*[:：]?\s*([A-D])/);
    const plain = upper.match(/\b([A-D])\b/);
    const letter = (tagged && tagged[1]) || (plain && plain[1]);
    if (!letter) return null;
    const index = letter.charCodeAt(0) - 65;
    return index < count ? index : null;
  },
  extractArtwork(text) {
    const raw = String(text || "").trim();
    const fenced = raw.match(/```(?:html|svg|xml)?\s*([\s\S]*?)```/i);
    const body = (fenced ? fenced[1] : raw).trim();
    const htmlDoc = body.match(/<!doctype html[\s\S]*<\/html>/i) || body.match(/<html[\s\S]*<\/html>/i);
    if (htmlDoc) return htmlDoc[0];
    const svg = body.match(/<svg\b[\s\S]*<\/svg>/i);
    if (!svg) return "";
    return "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>鹈鹕骑车</title><style>html,body{margin:0;min-height:100%;display:grid;place-items:center;background:#f7f8fc}svg{max-width:100%;height:auto}</style></head><body>" + svg[0] + "</body></html>";
  },
  artworkChecks(html) {
    const text = String(html || "");
    return [
      { name: "包含页面内容", points: 20, passed: Boolean(text) },
      { name: "包含 SVG 元素", points: 20, passed: /<svg\b/i.test(text) },
      { name: "包含 circle 元素", points: 15, passed: /<circle\b/i.test(text) },
      { name: "包含线条或路径", points: 10, passed: /<(line|path|polyline|polygon)\b/i.test(text) },
      { name: "代码超过 800 字符", points: 10, passed: text.length > 800 },
      { name: "包含动画相关代码", points: 15, passed: /animate|requestAnimationFrame|@keyframes/i.test(text) },
      { name: "包含 Three.js 或 Canvas 相关代码", points: 10, passed: /three/i.test(text) || /canvas/i.test(text) }
    ];
  },
  scoreArtwork(html) {
    return Api.artworkChecks(html).reduce((score, item) => score + (item.passed ? item.points : 0), 0);
  },
  artworkInfo(score) {
    const level = Engine.judge(score);
    const label = { ok: "结构特征较完整", warn: "包含部分结构特征", bad: "结构特征较少", none: "尚无结构分" }[level];
    return { level, label, title: label, desc: "代码结构分只检查页面内容、SVG、circle、线条或路径、代码长度以及动画和画布相关代码。它没有识别画面，也不能单独判断模型身份或是否降智。" };
  },
  parseShortAnswer(content, format) {
    const raw = content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1").trim();
    if (format === "integer") return /^\d+$/.test(raw) ? raw.replace(/^0+(?=\d)/, "") : null;
    let value;
    try { value = JSON.parse(raw); } catch { return null; }
    const pair = v => Array.isArray(v) && v.length === 2 && v.every(n => Number.isSafeInteger(n) && n >= 0);
    if (format === "pair" && pair(value)) return JSON.stringify(value);
    if (format === "moves" && Array.isArray(value) && value.every(pair)) {
      return JSON.stringify(value.sort((a, b) => a[0] - b[0]));
    }
    return null;
  },
  async ask(item, model, remaining) {
    const cfg = Store.api();
    const content = await Api.complete({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model,
      protocol: cfg.protocol,
      system: item.format ? "请独立推理，不联网、不编程、不调用外部工具。仅按题目格式输出最终答案，不加解释。" : "你在做单项选择题。只输出一个大写字母 A、B、C 或 D，不要输出解释。",
      requireComplete: !!item.format,
      remaining,
      quiz: !!item.format,
      user: Api.prompt(item)
    });
    const compatibility = Api.compatibilityNotes(Api.compatibilityState(cfg.baseUrl, cfg.apiKey, model, cfg.protocol)).join(" ");
    const choice = item.format ? Api.parseShortAnswer(content, item.format) : Api.parseChoice(content, item.options.length);
    return { content, choice, compatibility };
  }
};
