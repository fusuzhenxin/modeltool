/* Local number-fingerprint client. New tests use pinned lm-detector / dubias MIT sources.
   ModelTrace remains available for legacy analysis. See vendor/README.md for provenance. */
const Trace = (() => {
  let bankPromise = null;
  let detectorSlot = null;
  let loadedBank = null;
  let manualDraft = null;
  const historyPrefix = "modeltool-trace-history:";
  const historyLimit = 50;

  function manual() {
    if (!manualDraft) manualDraft = { challenges: generateChallenges(3), answers: ["", "", ""], claimed: "" };
    return manualDraft;
  }

  function manualHtml() {
    const draft = manual();
    const selectedModel = baselineId(draft.claimed.trim());
    const modelChoices = models().map((model) => ({
      value: model.id,
      label: model.name,
      icon: UI.modelMark(model)
    }));
    modelChoices.unshift({ value: "", label: "请选择参考模型（可选）" });
    return `<div class="panel-bd">
      <div class="manual-intro"><div class="manual-heading"><div><span class="entry-kicker">不需要接口或密钥</span><h2>复制题目，把回答贴回来</h2></div><button class="btn btn-ghost btn-sm" type="button" data-action="reset-manual">${UI.icon("refresh")} 换一组题目</button></div><p>每道题都新开一个对话，使用同一个模型，关闭工具、联网和代码执行。题目会混合使用不同语言，请保持原文，不要翻译。只粘贴模型的数字回答。</p></div>
      <div class="manual-model-fields">
        <label class="field"><span>选择参考模型（可选）</span>${UI.select("manual-model", selectedModel, modelChoices, modelLabel)}</label>
        <label class="field manual-claimed"><span>手动输入模型 ID（可选）</span><input id="manual-claimed" maxlength="120" autocomplete="off" placeholder="例如 gpt-6.1-sol，不确定可以留空" value="${UI.esc(draft.claimed)}"></label>
      </div>
      <div class="manual-steps">${draft.challenges.map((challenge, index) => `<section class="manual-step">
        <div class="manual-step-head"><h3><span>${index + 1}</span> 第 ${index + 1} 道数字题</h3><button class="btn btn-ghost btn-sm" type="button" data-action="copy-manual-prompt" data-index="${index}">${UI.icon("doc")} 复制题目</button></div>
        <details><summary>查看完整题目 · 要求 ${challenge.expected_count} 个数字</summary><p class="prompt-text">${UI.esc(challenge.prompt)}</p></details>
        <label class="field"><span>粘贴第 ${index + 1} 题的模型回答</span><textarea id="manual-answer-${index}" data-manual-answer="${index}" rows="5" maxlength="60000" placeholder="把数字序列粘贴到这里…" aria-describedby="manual-count-${index}">${UI.esc(draft.answers[index])}</textarea></label>
        <p class="manual-count" id="manual-count-${index}" aria-live="polite">尚未粘贴回答</p>
      </section>`).join("")}</div>
      <p class="note">建议完成 3 题，至少 1 题有效才可查看候选；不足 3 题不计算置信度。首次分析会从本站下载约 ${referenceInfo().downloadMB} MB 参考数据，数字回答在浏览器本地分析。原始回答只留在当前页面，刷新后清空；摘要结果会留在本次浏览会话中。</p>
      <p class="note">参考库更新（${UI.esc(referenceInfo().builtAt || "未加载")}）：当前为 ${referenceInfo().models.length} 个参考模型，包含 ${referenceInfo().models.filter((model) => model.family === "gemini").length} 个 Gemini 型号；参考文件约 ${referenceInfo().downloadMB} MB。原说明中的 5.8 MB 为旧版文件大小。</p>
      <p class="note">检测摘要也会保存在本浏览器的历史检测记录中。</p>
      <div id="manual-error" role="alert"></div><div class="entry-actions"><button class="btn btn-primary" type="button" data-action="analyze-manual">分析已粘贴的回答</button><button class="btn btn-ghost" type="button" data-action="reset-manual">换一组题目</button></div>
    </div>`;
  }

  function updateManualCount(index) {
    const draft = manual();
    const node = document.getElementById("manual-count-" + index);
    if (!node || !draft.challenges[index]) return;
    const numbers = parseNumbers(draft.answers[index]);
    const minimum = minimumCount(draft.challenges[index].expected_count);
    const accepted = numbers.length >= minimum;
    node.textContent = !draft.answers[index].trim() ? "尚未粘贴回答" : `已识别 ${numbers.length} 个有效数字 · ${accepted ? "可以计入" : "至少需要 " + minimum + " 个，请补全回答"}`;
    node.classList.toggle("ready", accepted);
  }

  function syncManualModel(panel) {
    const claimed = manual().claimed.trim();
    const id = baselineId(claimed);
    const picker = panel.querySelector('[data-select-wrap="manual-model"]');
    const selected = claimed && !id ? null : picker.querySelector(`[data-value="${CSS.escape(id)}"]`);
    Form.set("manual-model", id);
    picker.querySelector(".select-menu .active")?.classList.remove("active");
    selected?.classList.add("active");
    const label = picker.querySelector(".select-label");
    if (selected) label.replaceChildren(...Array.from(selected.childNodes, node => node.cloneNode(true)));
    else label.textContent = "自定义模型";
  }

  function bindManual() {
    const panel = document.getElementById("trace-manual");
    if (!panel) return;
    syncManualModel(panel);
    panel.addEventListener("input", (event) => {
      const draft = manual();
      if (event.target.id === "manual-claimed") {
        draft.claimed = event.target.value;
        syncManualModel(panel);
      } else if (event.target.matches("[data-manual-answer]")) {
        const index = Number(event.target.dataset.manualAnswer);
        draft.answers[index] = event.target.value;
        updateManualCount(index);
      } else return;
      const error = document.getElementById("manual-error");
      if (error) error.textContent = "";
      const result = document.getElementById("trace-result");
      if (result && result.querySelector(".panel")) {
        clearResult();
        if (location.hash) history.replaceState(null, "", location.pathname + location.search);
        result.innerHTML = `<p class="note">输入已更改，请重新分析回答。</p>`;
        if (typeof Poster !== "undefined") Poster.live = null;
        document.querySelectorAll("[data-share] .share-actions").forEach((node) => node.remove());
      }
    });
    manual().challenges.forEach((_, index) => updateManualCount(index));
  }

  function resetManual() {
    const claimed = manual().claimed;
    manualDraft = null;
    manual().claimed = claimed;
    const panel = document.getElementById("trace-manual");
    if (panel) {
      panel.innerHTML = manualHtml();
      syncManualModel(panel);
      manual().challenges.forEach((_, index) => updateManualCount(index));
    }
  }

  async function makePayload(outputs, bank, claimed, method, detector) {
    return Object.assign({}, await analyze(outputs, bank, detector), {
      engine: "lm-detector-v2",
      claimed,
      known: !!baselineId(claimed, bank),
      baseline_model: baselineId(claimed, bank),
      source_revision: bank.source.revision,
      built_at: String(bank.built_at || "").slice(0, 10),
      cached_bank: bank.cached === true,
      model_count: bank.models.length,
      errors: [], method, at: Engine.now()
    });
  }

  async function analyzeManual() {
    const draft = manual();
    const outputs = draft.challenges.map((challenge, index) => ({ text: draft.answers[index], expected_count: challenge.expected_count }));
    if (!outputs.some((item) => parseNumbers(item.text).length >= minimumCount(item.expected_count))) {
      throw new Error("请先粘贴至少一道有效回答。每道题下方会显示已识别的数字数量。");
    }
    const claimed = draft.claimed.trim();
    const run = typeof TestUsage !== "undefined" && TestUsage.start("trace_manual");
    try {
      const payload = await makePayload(outputs, await loadBank(true), claimed, "manual");
      remember(payload);
      if (run) TestUsage.finish(run, "success");
      return payload;
    } catch (error) {
      if (run) TestUsage.finish(run, "failed");
      throw error;
    }
  }

  function generateChallenges(count) { return LMFingerprintCore.generateChallenges(count || 3); }
  function parseNumbers(text) { return LMFingerprintCore.parseNumbers(text); }

  function minimumCount(expected) {
    return expected ? Math.max(80, Math.ceil(expected * 0.55)) : 80;
  }

  async function analyze(outputs, bank, pinnedDetector) {
    if (!bank.detector_file) {
      if (typeof ModelTraceCore === "undefined") await PageAssets.legacyTrace();
      return ModelTraceCore.analyzeGlobalOutputs(outputs, bank);
    }
    const detector = pinnedDetector || await loadDetector(bank);
    const result = LMFingerprintCore.analyzeSharedOutputs(outputs, bank, detector, { allowPartial: true });
    const familyProbability = typeof result.probability === "number"
      ? result.results.filter((item) => item.family === result.family_prediction).reduce((sum, item) => sum + item.probability, 0) : null;
    return { ...result, decision: result.decision || "ranking", detector_method: result.method,
      family_probability: familyProbability, runner_up: result.results[1]?.probability ?? null };
  }

  function baselineId(claimed, bank = loadedBank) {
    if (!bank || typeof claimed !== "string") return "";
    if (bank.models.some((model) => model.id === claimed)) return claimed;
    const alias = Object.prototype.hasOwnProperty.call(bank.aliases || {}, claimed) ? bank.aliases[claimed] : "";
    return alias && bank.models.some((model) => model.id === alias) ? alias : "";
  }

  function isTokenReference(claimed) {
    return !baselineId(claimed) && typeof TokenTrace !== "undefined" && !!TokenTrace.referenceId(claimed);
  }

  function compatible(bank, detector) {
    if (detector.source_reference_sha256 !== bank.source.reference_sha256 ||
        detector.rerank_version !== bank.rerank_version ||
        !LMFingerprintCore.supportsSharedDetector(bank, detector)) {
      throw new Error("指纹库与检测器版本不一致，请刷新页面重试");
    }
    return detector;
  }

  async function decodeVerified(bytes, hash) {
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      value => value.toString(16).padStart(2, "0")).join("");
    if (digest !== hash) throw new Error("指纹参考数据校验失败，请刷新页面重试");
    return LMFingerprintCore.decodeDetector(bytes);
  }

  async function readDetector(bank, cache) {
    const hash = bank.detector_sha256;
    const saved = await cache?.read(hash);
    if (saved != null) {
      let detector;
      try { detector = await decodeVerified(saved, hash); }
      catch (_) { await cache.remove(hash); }
      if (detector) {
        compatible(bank, detector);
        if (!bank.cached) await cache.rememberBank?.(bank);
        return detector;
      }
    }
    if (bank.cached) throw new Error("浏览器中没有完整且可用的指纹库，请联网重试");
    let bytes;
    try {
      const response = await fetch(bank.detector_file + "?v=" + hash.slice(0, 12), {
        signal: globalThis.AbortSignal?.timeout?.(180000)
      });
      if (!response.ok) throw new Error();
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch (_) {
      throw new Error("指纹参考数据下载失败，请检查网络后重试");
    }
    const detector = compatible(bank, await decodeVerified(bytes, hash));
    await cache?.replace(hash, bytes, bank);
    return detector;
  }

  function loadDetector(bank) {
    const hash = bank.detector_sha256;
    if (detectorSlot?.hash === hash) {
      return detectorSlot.ready.then(detector => compatible(bank, detector));
    }
    const ready = typeof TraceCache === "undefined" ? readDetector(bank)
      : TraceCache.exclusive(() => readDetector(bank, TraceCache));
    detectorSlot = { hash, ready };
    ready.catch(() => { if (detectorSlot?.ready === ready) detectorSlot = null; });
    return ready;
  }

  function validBank(bank) {
    return Array.isArray(bank?.models) && bank.models.length &&
      bank.models.every(model => typeof model?.id === "string" && model.id) &&
      typeof bank.built_at === "string" && bank.source?.reference_sha256 &&
      bank.detector_file === "data/lm-fingerprint-detector.bin" && /^[a-f0-9]{64}$/.test(bank.detector_sha256 || "");
  }

  async function fetchBank() {
    // Keep both checks within the original 15s budget. Never retry a model request.
    for (const timeout of [8000, 7000]) {
      try {
        const response = await fetch("data/lm-fingerprint-bank.json?check=" + Date.now(), {
          cache: "no-store", signal: globalThis.AbortSignal?.timeout?.(timeout)
        });
        if (!response.ok) continue;
        const bank = await response.json();
        if (validBank(bank)) return { ...bank, cached: false };
      } catch (_) { /* A timeout or truncated response can be transient. */ }
    }
    const saved = loadedBank || (typeof TraceCache !== "undefined" && await TraceCache.read("bank"));
    if (!validBank(saved)) throw new Error("无法确认最新指纹库版本，浏览器暂无可用缓存，请联网重试");
    const fallback = { ...saved, cached: true };
    // Check the binary and the exact model list before offering a cached bank.
    await loadDetector(fallback);
    return fallback;
  }

  function bankNotice() {
    return loadedBank?.cached
      ? "暂时无法检查更新，正在使用已校验的本地指纹库（" + loadedBank.built_at.slice(0, 10) + "）。"
      : "";
  }

  function loadBank(refresh = false) {
    if (!refresh && loadedBank) return Promise.resolve(loadedBank);
    if (!bankPromise) bankPromise = fetchBank().then(bank => {
      loadedBank = bank;
      const notice = document.getElementById("trace-bank-notice");
      if (notice) {
        notice.textContent = bankNotice();
        notice.hidden = !bank.cached;
      }
      return bank;
    }).finally(() => { bankPromise = null; });
    return bankPromise;
  }

  // Site enrollment dates (Beijing time), independent of upstream retraining dates.
  const releases = [
    ["2026-12-21", "claude-opus-5.6", "claude-sonnet-5.6", "mistral-5-flash", "mistral-5-nano"],
    ["2026-12-19", "gemini-helium"],
    ["2026-12-17", "deepseek-v4.1-flash-1214"],
    ["2026-12-12", "gpt-6.3-astra", "muse-ember-1.1"],
    ["2026-12-07", "step-5", "ergo-1.0", "minimax-m4", "qwen4-35b-a3b"]
  ];
  const releasePresets = {
    "claude-opus-5.6": { name: "Claude Opus 5.6" },
    "claude-sonnet-5.6": { name: "Claude Sonnet 5.6" },
    "mistral-5-flash": { name: "Mistral 5 Flash", color: "#e66916" },
    "mistral-5-nano": { name: "Mistral 5 Nano", color: "#e66916" },
    "deepseek-v4.1-flash-1214": { name: "DeepSeek V4.1 Flash 1214" },
    "gemini-helium": { name: "Gemini Helium", short: "Ge", color: "#1d4ed8" }
  };
  const addedAt = new Map(releases.flatMap(([date, ...ids]) =>
    ids.map(id => [id, Date.parse(date + "T00:00:00+08:00")])));
  function recent(id, days) {
    const age = Date.now() - addedAt.get(id);
    return age >= 0 && age < days * 86400000;
  }
  function recentGroups(options) {
    const available = new Map(options.map(model => [model.id, model]));
    return releases.map(([date, ...ids]) => ({ date,
      items: ids.filter(id => recent(id, 30) && available.has(id)).map(id => available.get(id))
    })).filter(group => group.items.length);
  }

  function models() {
    const entries = (loadedBank?.models || []).map((model) => ({ id: model.id, name: model.display_name || model.id, family: model.family }));
    const order = new Map(DATA.models.map((model, index) => [model.id, index]));
    const modelOrder = (a, b) => (order.get(a.id) ?? 10000) - (order.get(b.id) ?? 10000);
    entries.sort(modelOrder);
    const preferredFamilies = ["gpt", "claude", "gemini", "grok", "deepseek"];
    const otherFamilies = [...new Set(entries.map((model) => model.family))].filter((family) => !preferredFamilies.includes(family));
    const families = new Map([...preferredFamilies, ...otherFamilies].map((family, index) => [family, index]));
    const version = (model) => model.id.match(/\d+(?:\.\d+)*/)?.[0] || "0";
    // Helium 没有数字版本号，仅在下拉列表的 Gemini 组内置顶。
    const familyPriority = (model) => model.id === "gemini-helium" ? 0 : 1;
    return entries.sort((a, b) => families.get(a.family) - families.get(b.family)
      || familyPriority(a) - familyPriority(b)
      || version(b).localeCompare(version(a), undefined, { numeric: true }) || modelOrder(a, b)).map((entry) => {
      const preset = releasePresets[entry.id] || DATA.models.find((model) => model.id === entry.id);
      return { ...preset, ...entry, name: preset?.name || entry.name,
        short: preset?.short || entry.id[0].toUpperCase(), color: preset?.color || "#64748b" };
    });
  }

  function modelLabel(label, id) {
    const name = UI.esc(label);
    return recent(id, 14)
      ? name + ' <span class="trace-new-badge" title="新收录的指纹模型">NEW</span>'
      : name;
  }

  function modelChip(id, name = id, deferIcon = false) {
    const key = String(id || name || "").split("/").pop();
    const attr = deferIcon ? ` data-trace-icon="${UI.esc(key)}"` : "";
    const mark = deferIcon ? "" : UI.modelMark?.(DATA.model(key)) || "";
    return `<span class="model-chip trace-model-chip"${attr}>${mark}<span>${modelLabel(name || key, key)}</span></span>`;
  }

  // Only the first five candidates are visible when a report opens.
  globalThis.document?.addEventListener?.("toggle", ({ target }) => {
    if (!target.open || !target.classList.contains("trace-more")) return;
    target.querySelectorAll("[data-trace-icon]").forEach(chip => {
      chip.insertAdjacentHTML("afterbegin", UI.modelMark(DATA.model(chip.dataset.traceIcon)));
      delete chip.dataset.traceIcon;
    });
  }, true);

  function referenceInfo() {
    return { models: loadedBank?.models || [], builtAt: String(loadedBank?.built_at || "").slice(0, 10), notice: bankNotice(),
      downloadMB: loadedBank?.detector_bytes ? (loadedBank.detector_bytes / 1000000).toFixed(1) : "—",
      families: [...new Set((loadedBank?.models || []).map((model) => model.family_name))] };
  }

  function percent(value) {
    return typeof value === "number" && Number.isFinite(value) ? (value * 100).toFixed(1) + "%" : "—";
  }

  function remembered() {
    try {
      const raw = sessionStorage.getItem("modeltool-trace-last");
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      return null;
    }
  }

  function remember(payload, baseUrl) {
    if (payload.coverage !== "unsupported") {
      try { saveHistory(payload, baseUrl); }
      catch (_) { payload.historyUnsaved = true; }
    }
    try { sessionStorage.setItem("modeltool-trace-last", JSON.stringify(payload)); }
    catch (_) { clearResult(); }
  }

  function saveHistory(payload, baseUrl) {
    const id = Date.now() + "-" + crypto.randomUUID();
    const fields = ["engine", "method", "at", "claimed", "requested_model", "known", "baseline_model", "coverage", "reference_only",
      "prediction", "prediction_name", "probability", "family_prediction_name", "family_probability", "decision",
      "used_outputs", "target_outputs", "model_count", "built_at", "cached_bank", "source_revision", "reference_model", "split_half_jsd",
      "unknown_probability", "runner_up_probability"];
    const pick = (item, keys) => Object.fromEntries(keys
      .filter((key) => item[key] === null || ["string", "number", "boolean"].includes(typeof item[key]))
      .map((key) => [key, item[key]]));
    const result = pick(payload, fields);
    if (result.method === "api" && baseUrl) {
      try {
        const url = new URL(baseUrl);
        if (["http:", "https:"].includes(url.protocol) && url.host) result.relay_host = url.host;
      } catch (_) { /* Older or incomplete configurations have no source label. */ }
    }
    result.results = payload.results.map((row) => ({
      ...pick(row, ["model", "display_name", "family", "family_name", "probability", "jsd"]),
      comparison: pick(row.comparison || {}, ["comparableCellCount"])
    }));
    result.diagnostics = (payload.diagnostics || []).map((row) => pick(row, ["index", "parsed_numbers", "accepted"]));
    if (payload.reference_comparison) {
      result.reference_comparison = pick(payload.reference_comparison, ["verdict", "meanJsd", "comparableCellCount"]);
    }
    if (payload.evidence) result.evidence = pick(payload.evidence, ["reason"]);
    result.omittedCount = payload.errors?.length || 0;
    localStorage.setItem(historyPrefix + id, JSON.stringify(result));
    try {
      historyIds().slice(historyLimit).forEach((oldId) => localStorage.removeItem(historyPrefix + oldId));
    } catch (_) { /* The new record was saved even if trimming old records failed. */ }
  }

  function historyIds() {
    return Object.keys(localStorage).filter((key) => key.startsWith(historyPrefix))
      .map((key) => key.slice(historyPrefix.length)).sort().reverse();
  }

  function historyResult(id) {
    try {
      const result = JSON.parse(localStorage.getItem(historyPrefix + id));
      return result && Array.isArray(result.results) ? result : null;
    } catch (_) { return null; }
  }

  function historyRecords() {
    try {
      return historyIds().slice(0, historyLimit).map((id) => ({ id, result: historyResult(id) }))
        .filter(({ result }) => result);
    } catch (_) { return []; }
  }
  function clearResult() {
    try { sessionStorage.removeItem("modeltool-trace-last"); } catch (err) { /* 会话存储不可用时无需清理。 */ }
  }

  function resultHtml(payload, { history = false } = {}) {
    if (!payload || !payload.results) return "";
    const buttons = payload.prediction && typeof Poster !== "undefined" ? Poster.buttons() : "";
    const warning = payload.historyUnsaved && !history && !payload.shared
      ? '<p class="panel trace-note mt16" role="alert"><strong>本次结果未写入历史记录。</strong>浏览器存储空间不足或写入受限，请在离开前下载海报或截图保存。</p>' : "";
    if (payload.engine === "one-token" || payload.coverage === "unsupported") return warning + TokenTrace.resultHtml(payload, UI.esc, buttons);
    const known = payload.known === true;
    const identity = ReportQuality.fingerprint(payload);
    const headline = identity.label;
    const explanation = identity.explanation;
    const resultRows = payload.results.map((item, index) => `
      <tr class="${index === 0 ? "winner" : ""}">
        <td>${index + 1}</td>
        <td>${modelChip(item.model || item.display_name, item.display_name, index >= 5)}</td>
        <td>${UI.esc(item.family_name)}</td>
        <td><div class="trace-prob"><i><span style="width:${Math.max(0, item.probability * 100)}%"></span></i><b>${percent(item.probability)}</b></div></td>
      </tr>`);
    const rows = resultRows.slice(0, 5).join("");
    const checks = (payload.diagnostics || []).map((item) => {
      const state = item.accepted ? "done" : "bad";
      const label = item.accepted ? "计入" : "忽略";
      return `<span class="trace-step ${state}">题 ${item.index + 1} · ${item.parsed_numbers} 个数字 · ${label}</span>`;
    }).join("");
    const limit = known
      ? "概率是指纹库候选之间的相对结果，不代表身份认证的准确率。"
      : "没有提供模型 ID，或该 ID 不在库中。下面只列出库内最接近的候选，不能单独作为模型被替换的证据。";
    return warning + `
      <article class="panel mt16">
        <div class="panel-hd trace-result-head"><h3>${UI.icon("target")} 指纹对比结果</h3>${buttons}<span>${payload.method === "manual" ? "手动粘贴回答" : payload.shared ? "分享摘要" : "API 自动检测"}</span></div>
        ${buttons && !payload.shared ? '<p class="trace-share-info">生成海报或短链时，本站保存包含模型 ID、时间和前五名候选的检测摘要，持链接者可在短链生成后一年（365 天）内查看。</p>' : ""}
        ${payload.shared ? `<p class="trace-note">这是一份分享结果。链接和海报里没有密钥，也没有原始回答，候选只保留前几名。</p>` : ""}
        ${payload.cached_bank ? `<p class="trace-note">本次使用已校验的本地指纹库（${UI.esc(payload.built_at)}），未能确认是否为最新版。</p>` : ""}
        <div class="trace-summary">
          <div class="trace-identity-${identity.status} ${ReportQuality.identityColor(identity)}"><span>判断</span><strong>${UI.esc(headline)}</strong></div>
          <div><span>${payload.decision === "reject" ? "未匹配 · 仅列最近候选" : "最接近的模型"}</span><strong>${UI.esc(payload.prediction_name)} · ${percent(payload.probability)}</strong></div>
          <div><span>家族</span><strong>${UI.esc(payload.family_prediction_name)} · ${percent(payload.family_probability)}</strong></div>
        </div>
        <p class="trace-note">${payload.method === "manual" ? "你填写的" : "标注的"}模型 ID：${UI.esc(payload.claimed || "未填写")}。${payload.requested_model && payload.requested_model !== payload.claimed ? `实际请求 ID：${UI.esc(payload.requested_model)}。` : ""}有效回答 ${payload.used_outputs}/3。${UI.esc(limit)}</p>
        ${explanation ? `<p class="trace-note">${UI.esc(explanation)}</p>` : ""}
        ${payload.errors && payload.errors.length ? `<p class="trace-note">有 ${payload.errors.length} 次没有计入：${UI.esc(payload.errors[0])}</p>` : ""}
        ${payload.omittedCount ? `<p class="trace-note">有 ${UI.esc(payload.omittedCount)} 次回答未计入本次检测。</p>` : ""}
        ${payload.engine === "modeltrace-v6" ? `<p class="trace-note">${payload.decision === "accept" ? "ModelTrace 已通过归因阈值" : "ModelTrace 未通过归因阈值"}；未知 / 库外概率 ${percent(payload.unknown_probability || 0)}。${UI.esc(payload.reject_reason_zh || "")}</p>` : ""}
        ${payload.engine === "lm-detector-v2" ? `<p class="trace-note">${UI.esc(payload.evidence?.reason || "本次仅对参考库内候选进行排名，无法排除真实模型不在库中的情况。")}${payload.baseline_model && payload.baseline_model !== payload.claimed ? ` 宣称型号对应参考项：${UI.esc(payload.baseline_model)}；合并参考项不区分其内部版本。` : ""}置信度不是身份准确率；不足三份有效回答时不提供置信度。</p>` : ""}
        <div class="trace-steps">${checks}</div>
        <div class="table-wrap"><table class="grid">
          <thead><tr><th>排序</th><th>候选模型</th><th>家族</th><th>候选占比</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
        ${resultRows.length > 5 ? `<details class="trace-more"><summary>查看其余 ${resultRows.length - 5} 个候选</summary><div class="table-wrap"><table class="grid"><thead><tr><th>排序</th><th>候选模型</th><th>家族</th><th>候选占比</th></tr></thead><tbody>${resultRows.slice(5).join("")}</tbody></table></div></details>` : ""}
        <div class="trace-explain"><h3>这个结果怎么理解？</h3><p>${UI.esc(ReportQuality.identityNote)} ${UI.esc(ReportQuality.ruleNote)}</p><p>算法比较回答中的数字分布与顺序特征，不读取模型的自我介绍。${payload.engine === "lm-detector-v2" ? "当前检测器只对库内模型排名，不能识别所有库外模型，也不能证明模型真假或是否量化。" : "ModelTrace 同时评估未知模型，未达阈值时拒绝归因。"}上下文、隐藏系统提示和推理设置都可能影响结果。</p><p>复测时保持同一个模型和设置，每题新开对话。多次结果一致时，再结合协议检测和真实任务表现判断。</p>${payload.used_outputs < 3 ? `<p>本次只有 ${payload.used_outputs} 道有效回答，建议补足三题后再比较。</p>` : ""}</div>
        ${history ? "" : payload.shared ? `<div class="entry-actions trace-note"><a class="btn btn-primary" href="trace.html?mode=manual">检测我正在用的模型</a><a class="btn btn-ghost" href="trace.html">使用 API 自动检测</a></div>` : `<div class="entry-actions trace-note"><button class="btn btn-ghost" type="button" data-action="${payload.method === "manual" ? "reset-manual" : "retest-trace"}">${UI.icon("refresh")} ${payload.method === "manual" ? "换一组题目复测" : "用当前接口设置复测"}</button></div>`}
        <p class="trace-note">${payload.engine === "lm-detector-v2" ? `算法和参考库来自 <a href="https://github.com/Ikaleio/dubias" target="_blank" rel="noopener noreferrer">lm-detector / dubias</a>（MIT），部分原始数据来自 ModelTrace。<a href="vendor/lm-detector/NOTICE.txt" target="_blank" rel="noopener noreferrer">来源与许可</a>` : `算法和指纹库来自 <a href="https://github.com/xqy2006/ModelTrace" target="_blank" rel="noopener noreferrer">ModelTrace</a>`}${payload.model_count ? `，库内共 ${payload.model_count} 个模型` : ""}${payload.built_at ? `，建库时间 ${UI.esc(payload.built_at)}` : ""}。${payload.method === "manual" ? "本次回答由用户粘贴，本站未核验其来源。" : ""}</p>
      </article>`;
  }

  function waitForRetry(signal) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", cancel);
        resolve();
      }, 2000);
      function cancel() {
        clearTimeout(timer);
        reject(signal.reason);
      }
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }

  async function run(modelId, onProgress, signal) {
    const cfg = Store.api();
    const claimed = (cfg.modelOverride || modelId || "").trim();
    const bank = await loadBank(true);
    if (isTokenReference(claimed)) {
      if (typeof TokenFingerprintCore === "undefined") await PageAssets.tokenTrace();
      signal?.throwIfAborted();
      const payload = await TokenTrace.run(claimed, cfg, onProgress, signal);
      remember(payload, cfg.baseUrl);
      return payload;
    }
    if (!baselineId(claimed, bank)) {
      const payload = { engine: "unsupported", coverage: "unsupported", claimed, known: false,
        method: "api", used_outputs: 0, results: [], diagnostics: [], errors: [], at: Engine.now() };
      remember(payload);
      return payload;
    }
    // Keep this pair together even if a newer version arrives during API calls.
    const detector = await loadDetector(bank);
    let requested = Api.requestModel(cfg, claimed);
    const challenges = generateChallenges(6);
    const outputs = [];
    const attempts = [];
    const errors = [];
    const target = 3;
    let requestCount = 0, retried = false;
    const samples = () => attempts.filter(item => item.accepted).map(item => item.parsed_numbers);
    for (let index = 0; index < challenges.length && requestCount < 6 && outputs.length < target; index += 1) {
      const challenge = challenges[index];
      signal?.throwIfAborted();
      onProgress?.({ index, total: challenges.length, valid: outputs.length, target,
        state: "连接中", model: requested, samples: samples(), requests: requestCount,
        retrying: attempts.length > outputs.length });
      try {
        const text = await Api.complete({
          baseUrl: cfg.baseUrl,
          apiKey: cfg.apiKey,
          model: requested,
          protocol: cfg.protocol,
          user: challenge.prompt,
          testKind: "fingerprint",
          remaining: target - outputs.length,
          bare: true,
          long: true,
          requireComplete: true,
          signal,
          onRequest: () => {
            signal?.throwIfAborted();
            if (requestCount >= 6) throw new Error("本轮已达到 6 次请求上限");
            requestCount += 1;
            onProgress?.({ index, total: challenges.length, valid: outputs.length,
              target, state: "请求中", model: requested, samples: samples(), requests: requestCount,
              retrying: attempts.length > outputs.length });
          },
          onProgress: ({ chars }) => {
            if (chars > 0) onProgress?.({ index, total: challenges.length, valid: outputs.length,
              target, state: "接收中", chars, requests: requestCount });
          }
        });
        signal?.throwIfAborted();
        const numbers = parseNumbers(text);
        const minimum = minimumCount(challenge.expected_count);
        const accepted = numbers.length >= minimum;
        attempts.push({ index: attempts.length, parsed_numbers: numbers.length, minimum_numbers: minimum, accepted });
        if (accepted) outputs.push({ text, expected_count: challenge.expected_count });
        else errors.push("第 " + (index + 1) + " 次只有 " + numbers.length + " 个有效数字，需要至少 " + minimum + " 个");
      } catch (error) {
        signal?.throwIfAborted();
        if (error?.code === "site_queue") throw error;
        if (error?.code === "model_unsupported") {
          // Only the first rejection may change spelling. Keep it within the six-request budget.
          const alternate = index === 0 && Api.alternateModel(cfg, requested, error);
          if (alternate) {
            requested = alternate;
            continue;
          }
          if (!outputs.length) throw error;
          errors.push("第 " + (index + 1) + " 次：" + error.message);
          break;
        }
        const message = error && error.message ? error.message : "请求失败";
        errors.push("第 " + (index + 1) + " 次：" + message);
        attempts.push({ index: attempts.length, parsed_numbers: 0, minimum_numbers: minimumCount(challenge.expected_count), accepted: false });
        // A short but valid reply can be resampled. A rejected request is not a short reply.
        const transient = error?.code !== "billing" && [408, 429, 500, 502, 503, 504].includes(error?.status);
        if (!transient || retried || requestCount >= 6 || index + 1 === challenges.length) {
          if (!outputs.length) throw error;
          break;
        }
        retried = true;
        onProgress?.({ index, total: challenges.length, valid: outputs.length, target,
          state: "等待重试", status: error.status, samples: samples(), requests: requestCount });
        await waitForRetry(signal);
      }
    }
    if (!outputs.length) throw new Error(errors[0] || "没有获得可分析的数字序列");
    onProgress?.({ valid: outputs.length, target, state: "正在比对指纹", samples: samples(), requests: requestCount });
    const payload = await makePayload(outputs, bank, claimed, "api", detector);
    payload.requested_model = requested;
    payload.errors = errors;
    payload.diagnostics = attempts;
    remember(payload, cfg.baseUrl);
    return payload;
  }

  return { generateChallenges, parseNumbers, analyze, loadBank, baselineId, isTokenReference, models, modelLabel, modelChip, recentGroups, referenceInfo, resultHtml, remembered, clearResult, run, minimumCount, manual, manualHtml, bindManual, resetManual, analyzeManual, historyRecords, historyResult, historyLimit };
})();
