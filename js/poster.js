/* 各项检测的分享链接和海报。链接里没有密钥，也没有题目和模型原文。
   鹈鹕骑车的作品 HTML 放在链接的 h 参数里；海报二维码放不下整页时只带分数。 */
const Poster = {
  titles: { ok: "功能正常", warn: "部分功能异常", bad: "多项功能异常" },
  summaries: {
    ok: "本次已测接口行为通过检查，不能据此确认模型身份。",
    warn: "协议大体能通，但有些参数没有按原样生效。",
    bad: "关键接口检查未通过，需结合逐项结果复测。"
  },
  hostOf(baseUrl) {
    const text = String(baseUrl || "").trim();
    if (!text) return "";
    try { return new URL(text).host; } catch (err) { return text.replace(/^[a-z]+:\/\//i, "").split("/")[0]; }
  },
  note(report, result) {
    const stats = report.stats;
    if (!stats) return;
    stats.requests += 1;
    const ms = Number(result && result.elapsedMs) || 0;
    stats.elapsedMs += ms;
    if (stats.firstMs == null) stats.firstMs = ms;
    const usage = result && result.json && result.json.usage;
    if (!usage) return;
    const input = usage.prompt_tokens != null ? usage.prompt_tokens : usage.input_tokens;
    const output = usage.completion_tokens != null ? usage.completion_tokens : usage.output_tokens;
    if (input != null) stats.inputTokens += Number(input) || 0;
    if (output != null) stats.outputTokens += Number(output) || 0;
  },
  statusCode(status) {
    return { pass: "p", fail: "f", skip: "s", miss: "m", run: "r", idle: "i" }[status] || "i";
  },
  statusFrom(code) {
    return { p: "pass", f: "fail", s: "skip", m: "miss", r: "idle", i: "idle" }[code] || "idle";
  },
  field(value) {
    return String(value == null ? "" : value).replace(/[|\r\n]/g, " ");
  },
  encode(fields) {
    return btoa(unescape(encodeURIComponent(fields.map((item) => Poster.field(item)).join("|")))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  },
  decode(token) {
    const pad = token.replace(/-/g, "+").replace(/_/g, "/");
    const text = decodeURIComponent(escape(atob(pad + "===".slice((pad.length + 3) % 4))));
    return text.split("|");
  },
  num(value) {
    return value == null || value === "" || Number.isNaN(Number(value)) ? null : Number(value);
  },
  named(id) {
    if (!id) return "";
    if (typeof DATA !== "undefined" && DATA.model) return DATA.model(id).name || id;
    return id;
  },
  blankScore(value) {
    return value == null || Number.isNaN(Number(value)) ? "" : String(value);
  },
  scoreText(value) {
    return value == null || Number.isNaN(Number(value)) ? "—" : String(value);
  },
  htmlLimit: 180000,
  htmlToken(html) {
    const text = String(html || "");
    if (!text || text.length > Poster.htmlLimit) return "";
    return btoa(unescape(encodeURIComponent(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  },
  htmlText(token) {
    if (!token) return "";
    try {
      const pad = String(token).replace(/-/g, "+").replace(/_/g, "/");
      const text = decodeURIComponent(escape(atob(pad + "===".slice((pad.length + 3) % 4))));
      if (!text || text.length > Poster.htmlLimit) return "";
      return text;
    } catch (err) {
      return "";
    }
  },
  pack(report) {
    if (report.kind === "detect") return Poster.packDetect(report);
    if (report.kind === "trace") return Poster.packTrace(report);
    if (report.kind === "task") return Poster.packTask(report);
    const stats = report.stats || {};
    const codes = (typeof Probe === "undefined" ? [] : Probe.checks).map((item) => Poster.statusCode((report.items[item.id] || {}).status)).join("");
    return Poster.encode([
      "1",
      Poster.blankScore(report.score),
      report.level || "ok",
      report.modelId || report.modelName || "",
      stats.host || "",
      report.time || "",
      stats.requests == null ? "" : String(stats.requests),
      stats.elapsedMs == null ? "" : String(stats.elapsedMs),
      stats.firstMs == null ? "" : String(stats.firstMs),
      stats.inputTokens == null ? "" : String(stats.inputTokens),
      stats.outputTokens == null ? "" : String(stats.outputTokens),
      codes
    ]);
  },
  packDetect(report) {
    const parts = report.parts || {};
    return Poster.encode([
      "2", Poster.blankScore(report.score), report.modelId || report.modelName || "", report.time || "",
      Poster.blankScore(parts.basic), Poster.blankScore(parts.candy), Poster.blankScore(parts.pelican),
      parts.basicTime || "", parts.candyTime || "", parts.pelicanTime || ""
    ]);
  },
  packTrace(report) {
    const top = (report.top || []).slice(0, 5).map((item) => {
      const name = Poster.field(item.name).replace(/[@,]/g, "·");
      const letter = Poster.field(item.family || "").replace(/[@,]/g, "·");
      const prob = item.probability == null ? "" : String(Math.round(Number(item.probability) * 1000));
      return name + "@" + prob + "@" + letter;
    }).join(",");
    const digits = (report.digits || []).map((item) => (item.ok ? "" : "!") + (item.n == null ? "0" : String(item.n))).join(",");
    return Poster.encode([
      "3", report.claimed || "", report.known ? "1" : "0", report.prediction || "",
      report.probability == null ? "" : String(Math.round(Number(report.probability) * 1000)),
      report.familyName || "", report.familyProbability == null ? "" : String(Math.round(Number(report.familyProbability) * 1000)),
      report.used == null ? "" : String(report.used), report.time || "", top, digits,
      report.method === "manual" ? "manual" : "api", report.modelCount || "", report.builtAt || "",
      JSON.stringify(report.traceMeta || {})
    ]);
  },
  packTask(report) {
    return Poster.encode([
      "4", report.test || "", Poster.blankScore(report.score), report.modelId || report.modelName || "", report.time || "",
      report.correct == null ? "" : String(report.correct), report.total == null ? "" : String(report.total),
      report.stability == null ? "" : String(report.stability), report.difficulty || "", Poster.field(report.name).slice(0, 40),
      report.mode || "", ...(report.candySubject ? [report.candySubject] : report.artSubject ? [report.artSubject] : [])
    ]);
  },
  unpack(token) {
    if (!token) return null;
    try {
      const parts = Poster.decode(token);
      if (parts[0] === "2") return Poster.unpackDetect(parts);
      if (parts[0] === "3") return Poster.unpackTrace(parts);
      if (parts[0] === "4") return Poster.unpackTask(parts);
      return Poster.unpackRelay(parts);
    } catch (err) {
      return null;
    }
  },
  unpackRelay(parts) {
    if (parts[0] !== "1" || parts.length < 12) return null;
    const level = Poster.titles[parts[2]] ? parts[2] : "ok";
    const items = {};
    const codes = parts[11] || "";
    (typeof Probe === "undefined" ? [] : Probe.checks).forEach((item, index) => {
      items[item.id] = { status: Poster.statusFrom(codes[index] || "i"), detail: "" };
    });
    return {
      kind: "relay",
      shared: true,
      score: Poster.num(parts[1]),
      level,
      title: Poster.titles[level],
      summary: Poster.summaries[level],
      modelId: parts[3],
      modelName: Poster.named(parts[3]),
      time: parts[5],
      items,
      stats: {
        host: parts[4],
        requests: Poster.num(parts[6]),
        elapsedMs: Poster.num(parts[7]),
        firstMs: Poster.num(parts[8]),
        inputTokens: Poster.num(parts[9]),
        outputTokens: Poster.num(parts[10])
      }
    };
  },
  detectSnap(report) {
    const parts = report.parts || {};
    const timed = (score, time) => ({ score, time: score == null ? "" : (time || report.time || "") });
    return {
      score: report.score,
      time: report.time || "",
      modelName: report.modelName || "",
      hold: report.score == null ? "incomplete" : "",
      parts: {
        meta: { score: report.score, time: report.time || "" },
        basic: timed(parts.basic, parts.basicTime),
        candy: timed(parts.candy, parts.candyTime),
        pelican: timed(parts.pelican, parts.pelicanTime)
      }
    };
  },
  finishDetect(report) {
    const info = typeof Engine === "undefined" ? { level: "none", title: "检测结果", desc: "" } : Engine.judgeText(report.score, "detect");
    report.level = info.level;
    report.title = info.title;
    report.summary = info.desc;
    report.snap = Poster.detectSnap(report);
    return report;
  },
  unpackDetect(parts) {
    if (parts.length < 7) return null;
    const report = {
      kind: "detect",
      shared: true,
      score: Poster.num(parts[1]),
      modelId: parts[2] || "",
      modelName: Poster.named(parts[2]),
      time: parts[3] || "",
      parts: {
        basic: Poster.num(parts[4]),
        candy: Poster.num(parts[5]),
        pelican: Poster.num(parts[6]),
        basicTime: parts[7] || "",
        candyTime: parts[8] || "",
        pelicanTime: parts[9] || ""
      }
    };
    return Poster.finishDetect(report);
  },
  familyOf(letter, name) {
    if (letter === "c" || /^claude/i.test(String(name || ""))) return "Claude";
    if (letter && letter !== "g") return letter;
    return "GPT";
  },
  unpackTrace(parts) {
    if (parts.length < 10) return null;
    const claimed = parts[1] || "";
    const known = parts[2] === "1";
    const prediction = parts[3] || "";
    const probability = parts[4] === "" ? null : Number(parts[4]) / 1000;
    const top = String(parts[9] || "").split(",").filter(Boolean).map((item) => {
      const bits = item.split("@");
      const letter = bits[2] || "";
      const probText = bits[1] || "";
      return {
        name: bits[0],
        probability: probText === "" ? null : Number(probText) / 1000,
        family: Poster.familyOf(letter, bits[0])
      };
    });
    const digits = String(parts[10] || "").split(",").filter(Boolean).map((item) => ({
      ok: item[0] !== "!",
      n: Number(item[0] === "!" ? item.slice(1) : item) || 0
    }));
    const report = {
      kind: "trace",
      shared: true,
      claimed,
      known,
      prediction,
      predictionName: Poster.named(prediction),
      probability,
      familyName: parts[5] || Poster.familyOf("", prediction),
      familyProbability: parts[6] === "" ? null : Number(parts[6]) / 1000,
      used: Poster.num(parts[7]),
      time: parts[8] || "",
      method: parts[11] === "manual" ? "manual" : "api",
      modelCount: Poster.num(parts[12]),
      builtAt: parts[13] || "",
      traceMeta: parts[14] ? JSON.parse(parts[14]) : {},
      title: ReportQuality.fingerprint({ claimed, known, prediction, probability, used_outputs: Poster.num(parts[7]), method: parts[11] === "manual" ? "manual" : "api", runner_up: top[1]?.probability }).label,
      level: "none",
      top,
      digits
    };
    report.view = Poster.traceView(report);
    report.title = ReportQuality.fingerprint(report.view).label;
    return report;
  },
  traceView(report) {
    return {
      shared: true,
      method: report.method || "api",
      model_count: report.modelCount,
      claimed: report.claimed,
      known: report.known,
      prediction: report.prediction,
      prediction_name: report.predictionName,
      probability: report.probability,
      family_prediction_name: report.familyName,
      family_probability: report.familyProbability,
      used_outputs: report.used,
      built_at: report.builtAt || "",
      errors: [],
      diagnostics: (report.digits || []).map((item, index) => ({ index, parsed_numbers: item.n, accepted: item.ok })),
      results: (report.top || []).map((item) => ({
        display_name: item.name,
        family_name: item.family,
        probability: item.probability
      })),
      ...(report.traceMeta || {})
    };
  },
  unpackTask(parts) {
    if (parts.length < 10) return null;
    const test = parts[1] || "ability";
    const candySubject = test === "candy" ? parts[11] : "";
    const score = Poster.num(parts[2]);
    const scene = test === "pelican" ? "pelican" : "detect";
    const info = test === "pelican" && parts[10] && typeof Api !== "undefined" ? Api.artworkInfo(score)
      : typeof Engine === "undefined" ? { level: "none", title: "检测结果", label: "未检测", desc: "" } : Engine.judgeText(score, scene);
    const mode = parts[10] || "";
    let modeName = "";
    if (mode && typeof DATA !== "undefined" && DATA.pelicanModes) {
      const found = DATA.pelicanModes.find((item) => item.id === mode);
      modeName = found ? (found.short || found.name) : mode;
    }
    return {
      kind: "task",
      shared: true,
      test,
      score,
      level: info.level,
      title: test === "pelican" ? info.label : info.title,
      summary: info.desc,
      modelId: parts[3] || "",
      modelName: Poster.named(parts[3]),
      time: parts[4] || "",
      correct: Poster.num(parts[5]),
      total: Poster.num(parts[6]),
      stability: Poster.num(parts[7]),
      difficulty: parts[8] || "",
      name: parts[9] || "测试",
      ...(candySubject ? {candySubject, title:candySubject, summary:"专项正确率仅反映本组题的表现，不计入综合分。"} : {}),
      artSubject: parts[11] || "",
      mode,
      modeName
    };
  },
  fromDetect(snap) {
    if (!snap || !snap.parts) return null;
    const part = (key) => snap.parts[key] || {};
    const basic = part("basic").score;
    const candy = part("candy").score;
    const pelican = part("pelican").score;
    if (snap.score == null && basic == null && candy == null && pelican == null) return null;
    return Poster.finishDetect({
      kind: "detect",
      score: snap.score,
      modelId: "",
      modelName: snap.modelName || "",
      time: snap.time || "",
      parts: {
        basic, candy, pelican,
        basicTime: part("basic").time || "",
        candyTime: part("candy").time || "",
        pelicanTime: part("pelican").time || ""
      }
    });
  },
  fromTrace(payload) {
    if (!payload || !payload.prediction) return null;
    const known = payload.known === true;
    const report = {
      kind: "trace",
      claimed: payload.claimed || "",
      method: payload.method || "api",
      modelCount: payload.model_count,
      builtAt: payload.built_at || "",
      traceMeta: Object.fromEntries(["engine", "decision", "accepted_model", "unknown_probability", "reject_reason", "reject_reason_zh",
        "reference_only", "coverage", "reference_model", "reference_comparison", "target_outputs", "split_half_jsd",
        "baseline_model", "source_revision", "model_version", "probability_scope", "probability_status", "detector_method", "evidence"]
        .filter((key) => payload[key] !== undefined).map((key) => [key, payload[key]])),
      known,
      prediction: payload.prediction || "",
      predictionName: payload.prediction_name || payload.prediction || "",
      probability: payload.probability,
      familyName: payload.family_prediction_name || "",
      familyProbability: payload.family_probability,
      used: payload.used_outputs,
      time: payload.at || "",
      title: ReportQuality.fingerprint(payload).label,
      level: "none",
      top: (payload.results || []).slice(0, 5).map((item) => ({
        name: item.display_name || item.model || "",
        probability: item.probability,
        family: item.family_name || ""
      })),
      digits: (payload.diagnostics || []).map((item) => ({ n: item.parsed_numbers, ok: !!item.accepted }))
    };
    if (payload.engine === "one-token") report.traceMeta.results = (payload.results || []).map((r) => ({
      model: r.model, display_name: r.display_name, jsd: r.jsd,
      comparison: { comparableCellCount: r.comparison?.comparableCellCount }
    }));
    report.view = Poster.traceView(report);
    report.view.shared = false;
    return report;
  },
  fromTask(task) {
    if (!task || task.status !== "done" || task.score == null || Number.isNaN(Number(task.score))) return null;
    const test = task.kind || "ability";
    const scene = test === "pelican" ? "pelican" : "detect";
    const info = task.pelicanMode || task.html ? Api.artworkInfo(Number(task.score)) : Engine.judgeText(Number(task.score), scene);
    const items = task.items || [];
    const mode = task.pelicanMode || "";
    const found = mode && typeof DATA !== "undefined" ? DATA.pelicanModes.find((item) => item.id === mode) : null;
    const report = {
      kind: "task",
      test,
      score: Number(task.score),
      level: info.level,
      title: test === "pelican" ? info.label : info.title,
      summary: info.desc,
      modelId: task.requestedModel || task.modelId || "",
      modelName: task.modelName || "",
      time: task.finishedAt || task.createdAt || "",
      correct: items.length ? Engine.correctCount(items) : null,
      total: items.length || null,
      stability: test === "pelican" && task.stability != null ? task.stability : null,
      difficulty: typeof UI !== "undefined" ? UI.diffLabel(task.difficulty) : (task.difficulty || ""),
      name: task.name || ((DATA.kinds[test] || {}).label || "测试"),
      ...(task.candySubject ? {candySubject:task.candySubject, title:task.candySubject, summary:"专项正确率仅反映本组题的表现，不计入综合分。"} : {}),
      artSubject: task.artSubject || "",
      mode,
      modeName: found ? (found.short || found.name) : ""
    };
    if (test === "pelican" && typeof task.html === "string" && task.html) {
      if (task.html.length <= Poster.htmlLimit) report.html = task.html;
      else report.htmlOmitted = true;
    }
    return report;
  },
  fromPublic(item) {
    if (!item || !item.id) return null;
    return {
      kind: "public-report", id: String(item.id),
      name: item.test_name || "中转站检测", stationName: item.stationName || item.domain || "",
      modelName: item.model || "", time: item.time || "", demo: !!item.demo,
      title: ReportQuality.title(item), summary: ReportQuality.protocolTested(item) ? "接口功能、模型指纹与能力表现独立展示。" : item.summary || "",
      identity: ReportQuality.identity(item),
      level: item.level || "none", score: item.score ?? null,
      sections: (item.sections || []).filter((s) => s.kind !== "pelican").map((s) => ({
        name: s.name || s.kind || "测试", score: s.score ?? null,
        detail: s.kind === "trace" ? "候选：" + (s.prediction_name || "未确定") : ""
      })),
      artwork: item.artwork ? { score: item.artwork.score ?? null, modeName: item.artwork.mode_name || "" } : null
    };
  },
  fromLocation() {
    const hash = location.hash.replace(/^#/, "");
    const params = new URLSearchParams(hash);
    const report = Poster.unpack(params.get("r"));
    if (!report) return report;
    const html = Poster.htmlText(params.get("h"));
    if (html && report.kind === "task" && report.test === "pelican") report.html = html;
    return report;
  },
  buttons() {
    return `<div class="share-actions">
      <button class="btn btn-ghost btn-sm" type="button" data-action="share-poster"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 15l2.5-2.5 2 2L16 11"/></svg>分享海报</button>
      <button class="btn btn-ghost btn-sm" type="button" data-action="share-link"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.1.1l1.4-1.4a5 5 0 0 0-7.1-7.1l-.8.8"/><path d="M14 11a5 5 0 0 0-7.1-.1L5.5 12.3a5 5 0 0 0 7.1 7.1l.8-.8"/></svg>分享链接</button>
    </div>`;
  },
  ensureButtons() {
    const head = document.querySelector("[data-share]") || document.querySelector(".relay-head");
    if (head && !head.querySelector(".share-actions")) head.insertAdjacentHTML("beforeend", Poster.buttons());
  },
  current() {
    if (Poster.live) return Poster.live;
    const shared = Poster.fromLocation();
    if (shared && (!shared.kind || shared.kind === "relay")) return shared;
    const saved = typeof Store === "undefined" ? null : Store.basicReport();
    return saved && saved.score != null ? saved : null;
  },
  hashFor(report, withHtml) {
    let hash = "r=" + Poster.pack(report);
    if (withHtml && report.html) {
      const token = Poster.htmlToken(report.html);
      if (token) hash += "&h=" + token;
    }
    return hash;
  },
  link(report, withHtml) {
    if (report.kind === "public-report") {
      const url = new URL("/relays.html", location.href);
      url.searchParams.set("id", report.id);
      return url.toString();
    }
    const url = new URL(location.href);
    url.search = "";
    const page = { detect: "detect.html", trace: "trace.html", task: "result.html" }[report.kind] || "relay.html";
    url.pathname = url.pathname.replace(/[^/]*$/, page);
    url.hash = Poster.hashFor(report, withHtml);
    return url.toString();
  },
  shareTarget(url, report, qr) {
    return typeof ShareStats === "undefined" ? url : ShareStats.target(url, report, qr);
  },
  qrTarget(report) {
    if (report.shortUrl) return { link: Poster.shareTarget(report.shortUrl, report, true), caption: report.kind === "trend" ? "扫码查看检测趋势" : "扫码查看指纹摘要" };
    const score = Poster.shareTarget(Poster.link(report, false), report, true);
    if (!report.html) return { link: score, caption: "扫码看完整报告" };
    const full = Poster.link(report, true);
    if (full.length > 2400 || !QR.versionFor(QR.bytes(full).length)) return { link: score, caption: "扫码看分数" };
    return { link: Poster.shareTarget(full, report, true), caption: "扫码看完整报告" };
  },
  async copy(report) {
    const url = Poster.shareTarget(Poster.link(report, true), report, false);
    try {
      await navigator.clipboard.writeText(url);
    } catch (err) {
      const input = document.createElement("textarea");
      input.value = url;
      document.body.appendChild(input);
      input.select();
      let copied = false;
      try { copied = document.execCommand("copy"); } catch (_) {}
      input.remove();
      if (!copied) return window.prompt("请复制分享链接", url);
    }
    if (typeof ShareStats !== "undefined") ShareStats.track("copy", report);
    if (report.html) UI.toast("分享链接已复制，打开后可以直接看作品");
    else if (report.htmlOmitted) UI.toast("作品太大，分享链接里只保留了分数");
    else UI.toast("分享链接已复制");
  },
  seconds(ms) {
    if (ms == null || Number.isNaN(Number(ms))) return "—";
    return (Number(ms) / 1000).toFixed(1) + "s";
  },
  count(value) {
    if (value == null || Number.isNaN(Number(value))) return "—";
    return String(value);
  },
  async draw(report) {
    if (typeof Poster.drawRelay !== "function" || typeof QR === "undefined") await PageAssets.poster();
    if (report?.kind === "trend") return TraceShare.drawTrend(report);
    if (report && report.kind === "public-report") return Poster.drawPublic(report);
    if (report && report.kind === "trace") return Poster.drawTrace(report);
    if (report && (report.kind === "detect" || report.kind === "task")) return Poster.drawScore(report);
    return Poster.drawRelay(report);
  },
  fileName(report) {
    const named = { relay: "中转站检测海报", detect: "模型检测海报", trace: "指纹检测海报", trend: "指纹检测趋势海报" }[report.kind];
    const base = named || ((report.name || "测试报告") + "海报");
    return base.replace(/[\\/:*?"<>|]/g, "") + ".png";
  },
  async open(report) {
    document.querySelectorAll(".poster-mask").forEach((node) => node.remove());
    let canvas;
    try { canvas = await Poster.draw(report); }
    catch (error) {
      UI.toast("海报生成失败，请检查网络后重试");
      return;
    }
    const mask = document.createElement("div");
    mask.className = "poster-mask";
    mask.innerHTML = `<div class="poster-dialog" role="dialog" aria-modal="true">
      <button type="button" class="poster-x" data-poster="close" aria-label="关闭">×</button>
      <img alt="检测分享海报">
      <div class="poster-actions">
        <button type="button" class="btn btn-ghost btn-sm" data-poster="close">关闭</button>
        <button type="button" class="btn btn-primary btn-sm" data-poster="save">下载海报</button>
      </div>
    </div>`;
    const image = mask.querySelector("img");
    image.src = canvas.toDataURL("image/png");
    mask.addEventListener("click", (event) => {
      if (event.target === mask || event.target.closest("[data-poster='close']")) mask.remove();
      const save = event.target.closest("[data-poster='save']");
      if (!save) return;
      const link = document.createElement("a");
      link.href = image.src;
      link.download = Poster.fileName(report);
      link.click();
      if (typeof ShareStats !== "undefined") ShareStats.track("download", report);
    });
    document.body.appendChild(mask);
    if (typeof ShareStats !== "undefined") ShareStats.track("poster", report);
  }
};

if (typeof module !== "undefined" && module.exports) module.exports = Poster;
