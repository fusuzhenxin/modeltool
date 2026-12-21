/* Analysis of the fingerprint summaries already saved in this browser. */
const TraceHistory = (() => {
  const compareLimit = 6;
  const palette = ["var(--blue)", "#008778", "#9863ce", "#c07924", "#cb527b", "#497da7"];
  const method = (result) => result.method === "manual" ? "手动检测" : "API 自动检测";
  const isManual = (result) => result.method === "manual";
  const model = (result) => typeof result.claimed === "string" ? result.claimed.trim() : "";
  const relay = (result) => !isManual(result) && typeof result.relay_host === "string" ? result.relay_host : "";
  const relayLabel = (result) => relay(result) || "未记录中转站";
  const timestamp = (result) => result.at || "时间未知";
  const percent = (score) => score == null ? "—" : `${(score * 100).toFixed(1)}%`;
  const isProbability = (score) => typeof score === "number" && Number.isFinite(score) && score >= 0 && score <= 1;

  function reference(result) {
    return result.baseline_model || (model(result) === "gpt-6.1-sol" ? "gpt-6-astra" : model(result));
  }

  function score(result) {
    if (result.engine !== "lm-detector-v2" || result.decision !== "ranking" || result.used_outputs < 3 ||
        !Number.isInteger(result.used_outputs) || !result.known || !reference(result)) return null;
    const candidate = result.results.find((row) => row?.model === reference(result));
    const value = candidate?.probability ?? (reference(result) === result.prediction ? result.probability : null);
    return isProbability(value) ? value : null;
  }

  function comparable(a, b) {
    return a.engine === b.engine && a.method && a.method === b.method && model(a) === model(b) && reference(a) === reference(b) &&
      a.built_at && a.built_at === b.built_at && Number.isInteger(a.model_count) && a.model_count === b.model_count &&
      (!a.source_revision || !b.source_revision || a.source_revision === b.source_revision);
  }

  function identity(result) {
    const verdict = ReportQuality.fingerprint(result);
    return `<span class="trace-history-tag ${ReportQuality.identityColor(verdict)}">${UI.esc(verdict.label)}</span>`;
  }

  const source = (result) => isManual(result) ? "手动检测" : relayLabel(result);
  const slot = (index) => String.fromCharCode(65 + index);
  const modelLabel = (result) => model(result) || "未填写模型 ID";
  const firstCandidate = (result) => result.prediction_name || result.prediction || "—";

  function ranked(result) {
    return result.engine === "lm-detector-v2" && result.decision === "ranking" &&
      Number.isInteger(result.used_outputs) && result.used_outputs >= 3;
  }

  function samples(result) {
    if (!Number.isInteger(result.used_outputs)) return "—";
    const target = Number.isInteger(result.target_outputs) && result.target_outputs > 0
      ? result.target_outputs : (result.engine === "one-token" ? 200 : 3);
    return `${result.used_outputs} / ${target}`;
  }

  function lead(result) {
    const [first, second] = result.results;
    if (!ranked(result) || !isProbability(first?.probability) || !isProbability(second?.probability)) return "—";
    return `${((first.probability - second.probability) * 100).toFixed(1)} 个百分点`;
  }

  function candidateSummary(results) {
    const groups = new Map();
    results.forEach((r, index) => {
      if (score(r) == null || !r.prediction) return;
      const label = modelLabel(r);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push({ result: r, index });
    });
    const items = [...groups].map(([label, group]) => {
      const other = group.filter(({ result }) => result.prediction !== reference(result));
      const details = other.map(({ result, index }) =>
        `${slot(index)}（${source(result)}）第一候选为 ${firstCandidate(result)}`).join("；");
      return `<li><strong>${UI.esc(label)}</strong><span>所选型号的参考项在 ${group.length - other.length} / ${group.length} 份报告中排第一。${UI.esc(details)}</span></li>`;
    });
    return items.length ? `<ul class="trace-compare-findings" aria-label="所选型号的排名表现">${items.join("")}</ul>` : "";
  }

  function comparisonHtml(records) {
    const results = records.map(({ result }) => result);
    const first = results[0];
    const headers = records.map(({ id, result }, i) =>
      `<th scope="col"><span class="trace-slot">${slot(i)}</span><strong>${UI.esc(modelLabel(result))}</strong>
       <small>${UI.esc(source(result))}</small><small>${UI.esc(timestamp(result))}</small>
       <a href="trace-history.html?id=${encodeURIComponent(id)}">查看详情 ↗</a></th>`).join("");
    const row = (label, cell) => `<tr><th scope="row">${UI.esc(label)}</th>${results.map((r, i) => `<td>${cell(r, i)}</td>`).join("")}</tr>`;
    const delta = (r, i) => {
      if (!i) return "基准";
      if (!comparable(first, r)) return "条件不同";
      if (score(first) == null || score(r) == null) return "缺少占比";
      const diff = Math.round((score(r) - score(first)) * 1000) / 10;
      return `${diff > 0 ? "+" : ""}${diff.toFixed(1)} 个百分点`;
    };
    const candidates = new Map();
    for (const r of results.filter(ranked)) {
      for (const item of r.results.slice(0, 3)) {
        if (item?.model && isProbability(item.probability)) candidates.set(item.model, item.display_name || item.model);
      }
    }
    const candidateRows = [...candidates].map(([id, name]) => row(name, (r) => {
      const index = r.results.findIndex(item => item?.model === id);
      const value = r.results[index]?.probability;
      if (!ranked(r) || index < 0 || !isProbability(value)) return "—";
      return `<div class="trace-rank-cell"><span>#${index + 1}</span><b>${percent(value)}</b></div><div class="trace-rank-bar"><i style="width:${value * 100}%"></i></div>`;
    })).join("");
    const section = title => `<tr class="trace-matrix-section"><th colspan="${records.length + 1}">${title}</th></tr>`;
    const tokenRows = results.some(r => r.engine === "one-token") ? row("参考分布距离 JSD", r =>
      Number.isFinite(r.reference_comparison?.meanJsd) ? r.reference_comparison.meanJsd.toFixed(4) : "—") : "";
    return `${candidateSummary(results)}<div class="trace-matrix-scroll">
      <table class="trace-matrix" style="min-width:${120 + records.length * 166}px"><thead><tr><th scope="col">检测报告</th>${headers}</tr></thead>
      <tbody>${row("检测结论", identity)}${row("第一候选", r => UI.esc(firstCandidate(r)))}
      ${row("所选型号占比", r => `<strong class="trace-metric">${percent(score(r))}</strong>`)}
      ${row("占比较 A", delta)}${row("第一名领先第二名", lead)}${tokenRows}
      ${candidateRows ? section("候选排名与占比 · 各报告前三名的合集") + candidateRows : ""}
      ${section("采样与参考库")}${row("有效回答 / 目标", samples)}
      ${row("检测方式", method)}${row("参考库", r => UI.esc([r.built_at, Number.isInteger(r.model_count) ? `${r.model_count} 个模型` : ""].filter(Boolean).join(" · ") || "—"))}
      </tbody></table></div>`;
  }

  function pointInfo(result) {
    const value = score(result);
    return `<strong>${UI.esc(modelLabel(result))}</strong><span>${UI.esc(source(result))} · ${UI.esc(timestamp(result))}</span>
      <span>${value == null ? "无所选型号占比" : `所选型号占比 ${percent(value)}`} · ${UI.esc(ReportQuality.fingerprint(result).label)}</span>
      <span>第一候选 ${UI.esc(firstCandidate(result))} · 有效回答 ${samples(result)}</span>`;
  }

  function sameConditions(a, b) {
    return comparable(a, b) && (isManual(b) || (relay(b) && relay(a) === relay(b)));
  }

  function trendReport(records) {
    const stations = new Map();
    const points = records.map(({ result }, index) => {
      const host = relay(result);
      if (host && !stations.has(host)) stations.set(host, stations.size + 1);
      return {
        at: timestamp(result), claimed: model(result), score: score(result),
        series: isManual(result) ? 0 : stations.get(host) || 51,
        changed: index > 0 && !sameConditions(records[index - 1].result, result)
      };
    });
    return { kind: "trend", points };
  }

  function exportCsv(records) {
    const rows = [["检测时间","检测方式","中转站","所选型号","所选型号占比","第一候选","第一候选占比","判断","有效回答","参考库日期"]];
    for (const { result } of records) {
      rows.push([timestamp(result),method(result),relay(result),model(result),percent(score(result)),
        firstCandidate(result),percent(result.probability),ReportQuality.fingerprint(result).label,samples(result),result.built_at]);
    }
    const quote = value => {
      const text = String(value ?? "").replace(/[\r\n]/g, " ");
      return '"' + (/^\s*[=+@-]/.test(text) ? "'" : "") + text.replace(/"/g, '""') + '"';
    };
    const csv = rows.map(row => row.map(quote).join(",")).join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    link.download = "指纹检测记录-" + records.length + "条.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  }

  function trendHtml(recent, colors, shared = false) {
    if (!recent.length) return '<p class="trace-analysis-empty">没有符合筛选条件的检测记录。</p>';
    const sources = new Set();
    const lines = [], areas = [], buttons = [], ticks = [];
    let run = [];
    let previous = null;
    let mixed = false;
    let missing = 0;
    function finishArea() {
      if (run.length > 1) areas.push(`<polygon points="${run[0].x},100 ${run.map(p => `${p.x},${p.y}`).join(" ")} ${run.at(-1).x},100" fill="url(#trace-area)"/>`);
      run = [];
    }
    recent.forEach(({ result }, index) => {
      const label = shared ? TraceShare.seriesName(result.series) : source(result);
      sources.add(label);
      const color = colors.get(label);
      const value = shared ? result.score : score(result);
      const x = recent.length === 1 ? 50 : index * 100 / (recent.length - 1);
      const y = value == null ? 0 : (1 - value) * 100;
      if (value == null) {
        finishArea();
        previous = null;
        missing++;
      } else {
        if (previous) {
          const same = shared ? !result.changed : sameConditions(previous.result, result);
          if (!same) mixed = true;
          lines.push(`<line x1="${previous.x}" y1="${previous.y}" x2="${x}" y2="${y}" class="${same ? "same" : "changed"}" vector-effect="non-scaling-stroke"/>`);
        }
        previous = { x, y, result };
        run.push(previous);
      }
      const number = value == null ? "无占比" : percent(value);
      const time = String(timestamp(result));
      const axis = time.match(/(?:T| )(\d\d:\d\d)/)?.[1] || time.slice(0, 10);
      const aria = UI.esc(`${time}，${modelLabel(result)}，${label}，${number}`);
      buttons.push(`<button type="button" class="trace-trend-point${value == null ? " is-missing" : ""}" style="--x:${x}%;--y:${y}%;--series:${color}" aria-label="${aria}" data-trace-point="${index}"><b>${number}</b></button>`);
      ticks.push(`<span style="left:${x}%">${UI.esc(axis)}</span>`);
    });
    finishArea();
    const legend = [...sources].map(label => `<span><i style="background:${colors.get(label)}"></i>${UI.esc(label)}</span>`).join("");
    const dates = [...new Set([recent[0], recent.at(-1)].map(r => String(timestamp(r.result)).slice(0, 10)))].join(" — ");
    return `<div class="trace-legend">${legend}</div>
      <div class="trace-chart-frame"><div class="trace-chart-scale" aria-hidden="true">${[100,75,50,25,0].map(n => `<span>${n}%</span>`).join("")}</div>
      <div class="trace-chart-scroll" tabindex="0" aria-label="按检测顺序排列的型号占比"><div class="trace-chart-inner" style="min-width:${recent.length * 68}px">
      <div class="trace-chart-plot"><svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none"><defs><linearGradient id="trace-area" x1="0%" y1="0%" x2="0%" y2="100%"><stop stop-color="var(--blue)" stop-opacity=".14"/><stop offset="1" stop-color="var(--blue)" stop-opacity=".01"/></linearGradient></defs>${areas.join("")}${lines.join("")}</svg>${buttons.join("")}</div>
      <div class="trace-ticks${missing ? " with-missing" : ""}">${ticks.join("")}</div></div></div>
      <div class="trace-point-tip" data-trace-tip role="tooltip" id="trace-hover-detail" hidden></div></div>
      <div class="trace-chart-caption"><span>${UI.esc(dates)} · ${recent.length} 次检测${missing ? ` · ${missing} 次无占比` : ""}</span>${mixed ? '<span><i aria-hidden="true"></i>虚线表示检测条件变化</span>' : ""}</div>`;
  }

  function filterHtml(key, title) {
    return `<details class="trace-analysis-filter" data-filter="${key}"><summary><span>${title}</span><b></b><small></small></summary>
      <div class="trace-filter-menu" role="group" aria-label="${title}选项"></div></details>`;
  }

  function fillFilter(node, values, allLabel, emptyLabel) {
    const counts = new Map();
    values.forEach(value => counts.set(value, (counts.get(value) || 0) + 1));
    const keys = [...counts.keys()].sort((a, b) => Number(!a) - Number(!b) || a.localeCompare(b));
    const choices = [{ key: "*", label: allLabel, count: values.length },
      ...keys.map(v => ({ key: "v:" + v, label: v || emptyLabel, count: counts.get(v) }))];
    const chosen = choices.find(o => o.key === node.dataset.value) || choices[0];
    node.dataset.value = chosen.key;
    node.querySelector("summary b").textContent = chosen.label;
    node.querySelector("summary small").textContent = chosen.count;
    node.querySelector(".trace-filter-menu").innerHTML = choices.map(o =>
      `<button type="button" data-value="${UI.esc(o.key)}" aria-pressed="${chosen === o}"><span>${UI.esc(o.label)}</span><small>${o.count}</small></button>`).join("");
  }

  function reportRow({ id, result }) {
    const name = model(result) || "未填写模型 ID";
    const info = [timestamp(result), method(result)];
    if (!isManual(result)) info.push(relayLabel(result));
    return `<li class="trace-report-row">
      <label class="trace-report-check"><input type="checkbox" value="${UI.esc(id)}" aria-label="选择 ${UI.esc(name + "，" + info.join("，"))}"><span data-trace-slot aria-hidden="true"></span></label>
      <div class="trace-report-main"><strong>${UI.esc(name)}</strong><small>${UI.esc(info.join(" · "))}</small></div>
      <div class="trace-report-outcome">${identity(result)}<small>${UI.esc(result.prediction_name || result.prediction || "")}</small></div>
      <div class="trace-report-score"><span>${percent(score(result))}</span><small>所选型号占比</small></div>
      <a class="trace-history-view" href="trace-history.html?id=${encodeURIComponent(id)}">查看详情 ${UI.icon("arrow")}</a>
    </li>`;
  }

  function mount(root, records) {
    if (!records.length) {
      root.innerHTML = '<section class="panel trace-history-empty"><p>还没有指纹检测记录。完成一次检测后，结果会出现在这里。</p><a class="btn btn-primary" href="trace.html">开始指纹检测</a></section>';
      return;
    }
    const modes = [["all", "全部"], ["api", "API 自动"], ["manual", "手动检测"]];
    const matchesMode = (result, mode) => mode === "all" || isManual(result) === (mode === "manual");
    root.innerHTML = `<div class="trace-history-workspace">
      <section class="panel trace-history-filters" aria-label="历史筛选">
        <div class="trace-mode-filter" role="group" aria-label="检测方式">${modes.map(([value, label]) =>
          `<button type="button" data-trace-mode="${value}" aria-pressed="${value === "all"}">${label} <small>${records.filter(({ result }) => matchesMode(result, value)).length}</small></button>`).join("")}</div>
        <div class="trace-filter-group">
          ${filterHtml("model", "模型")}${filterHtml("relay", "中转站")}
        </div>
      </section>
      <section class="panel trace-analysis-panel" aria-labelledby="trace-trend-title">
        <div class="trace-analysis-head"><div><h2 id="trace-trend-title">检测趋势</h2><p>所选型号在指纹参考库里的候选占比</p></div>
          <div class="trace-tools"><span class="trace-series-label" data-trace-series hidden></span>
            <button type="button" class="btn btn-ghost btn-sm" data-trace-export title="导出当前筛选的检测摘要，包含中转站主机名">${UI.icon("download")} 导出 CSV</button>
            ${Poster.buttons()}
          </div>
        </div>
        <div data-trace-trend></div>
        <p class="trace-share-info">CSV 包含筛选后的检测摘要和中转站主机名。生成海报或短链时，本站仅保存匿名编号、模型 ID、时间和趋势数据，持链接者可在短链生成后一年（365 天）内查看。</p>
      </section>
      <section class="panel trace-report-panel" aria-labelledby="trace-report-title">
        <div class="trace-report-head"><div><h2 id="trace-report-title">检测报告 <span data-trace-count></span></h2><p>勾选 2 至 6 份报告，对照候选排名与采样结果。</p></div>
          <div class="trace-report-actions"><span data-trace-selection role="status"></span><button type="button" class="btn btn-ghost btn-sm" data-trace-clear hidden>清空</button><button type="button" class="btn btn-primary btn-sm" data-trace-open disabled>对比报告</button></div>
        </div>
        <ul class="trace-history-list" aria-label="检测记录" data-trace-reports></ul>
        <p class="trace-filter-empty" data-trace-empty hidden>没有符合筛选条件的报告。</p>
      </section>
      <dialog class="trace-compare-dialog" aria-labelledby="trace-compare-title">
        <div class="trace-dialog-main"><header class="trace-dialog-head"><div><h2 id="trace-compare-title">指纹报告对比</h2><p>同型号、同方式、同参考库的报告可与 A 比较占比差值。</p></div><button type="button" class="btn btn-ghost btn-sm" data-trace-close autofocus>关闭</button></header>
        <div data-trace-compare tabindex="0" role="region" aria-label="报告对比内容"></div></div>
      </dialog>
    </div>`;

    const picker = root.querySelector('[data-filter="model"]');
    const relayPicker = root.querySelector('[data-filter="relay"]');
    const trend = root.querySelector("[data-trace-trend]");
    const trendLabel = root.querySelector("[data-trace-series]");
    const list = root.querySelector("[data-trace-reports]");
    const compareButton = root.querySelector("[data-trace-open]");
    const clearButton = root.querySelector("[data-trace-clear]");
    const dialog = root.querySelector("dialog");
    const byId = new Map(records.map((record) => [record.id, record]));
    const selected = new Set();
    let activeMode = "all";
    let chronological = [];
    const colors = new Map([...new Set(records.map(({ result }) => source(result)))].map((label, i) => [label, palette[i % palette.length]]));

    const updateSelection = () => {
      const ids = [...selected];
      for (const input of list.querySelectorAll("input")) {
        const position = ids.indexOf(input.value);
        input.checked = position >= 0;
        input.disabled = ids.length >= compareLimit && position < 0;
        input.nextElementSibling.textContent = position < 0 ? "" : slot(position);
        input.closest("li").classList.toggle("is-selected", input.checked);
      }
      compareButton.disabled = ids.length < 2;
      clearButton.hidden = ids.length === 0;
      root.querySelector("[data-trace-selection]").textContent = `已选 ${ids.length} / ${compareLimit}`;
    };

    const draw = () => {
      const visible = records.filter(({ result }) => matchesMode(result, activeMode));
      const matchModel = r => picker.dataset.value === "*" || picker.dataset.value === `v:${model(r)}`;
      const matchRelay = r => relayPicker.dataset.value === "*" || (!isManual(r) && relayPicker.dataset.value === `v:${relay(r)}`);
      fillFilter(picker, visible.filter(({ result }) => matchRelay(result)).map(({ result }) => model(result)), "全部模型", "未填写模型 ID");
      const api = visible.filter(({ result }) => !isManual(result) && matchModel(result));
      fillFilter(relayPicker, api.map(({ result }) => relay(result)), "全部中转站", "未记录中转站");
      relayPicker.hidden = activeMode === "manual" || !api.length;
      const filtered = visible.filter(({ result }) => matchModel(result) && matchRelay(result));
      root.querySelector("[data-trace-count]").textContent = `共 ${filtered.length} 条`;
      root.querySelector("[data-trace-empty]").hidden = filtered.length > 0;
      list.innerHTML = filtered.map(reportRow).join("");
      chronological = filtered.slice().reverse();
      trendLabel.hidden = !filtered.length;
      trendLabel.textContent = `${new Set(filtered.map(({ result }) => model(result)).filter(Boolean)).size} 个型号 · ${new Set(filtered.map(({ result }) => relay(result)).filter(Boolean)).size} 个中转站`;
      trend.innerHTML = trendHtml(chronological, colors);
      Poster.live = filtered.length ? trendReport(chronological) : null;
      root.querySelectorAll(".trace-tools button").forEach(button => { button.disabled = !filtered.length; });
      const scroll = trend.querySelector(".trace-chart-scroll");
      if (scroll) scroll.scrollLeft = scroll.scrollWidth;
      updateSelection();
    };

    root.querySelector("[data-trace-export]").addEventListener("click", () => exportCsv(chronological));

    const changeMode = (mode) => {
      activeMode = mode;
      for (const filter of [picker, relayPicker]) { filter.open = false; filter.dataset.value = "*"; }
      for (const button of root.querySelectorAll("[data-trace-mode]")) button.setAttribute("aria-pressed", button.dataset.traceMode === mode);
      draw();
    };

    for (const button of root.querySelectorAll("[data-trace-mode]")) button.addEventListener("click", () => changeMode(button.dataset.traceMode));
    const filters = [picker, relayPicker];
    for (const filter of filters) {
      filter.addEventListener("toggle", () => {
        if (filter.open) filters.forEach(other => { if (other !== filter) other.open = false; });
      });
      filter.addEventListener("click", event => {
        const option = event.target.closest("button[data-value]");
        if (!option) return;
        filter.dataset.value = option.dataset.value;
        filter.open = false;
        filter.querySelector("summary").focus();
        draw();
      });
      filter.addEventListener("keydown", event => {
        if (event.key === "Escape" && filter.open) {
          event.preventDefault();
          filter.open = false;
          filter.querySelector("summary").focus();
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const options = [...filter.querySelectorAll("button")];
        const index = options.indexOf(document.activeElement);
        filter.open = true;
        const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 :
          index < 0 ? options.findIndex(o => o.getAttribute("aria-pressed") === "true") :
          (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
        options[next]?.focus();
      });
      filter.addEventListener("focusout", event => { if (!filter.contains(event.relatedTarget)) filter.open = false; });
    }
    document.addEventListener("pointerdown", event => {
      filters.forEach(filter => { if (!filter.contains(event.target)) filter.open = false; });
    });
    list.addEventListener("change", (event) => {
      const input = event.target.closest('input[type="checkbox"]');
      if (!input) return;
      if (!input.checked) selected.delete(input.value);
      else if (selected.size < compareLimit) selected.add(input.value);
      updateSelection();
    });
    clearButton.addEventListener("click", () => {
      selected.clear();
      updateSelection();
      list.querySelector("input")?.focus();
    });
    compareButton.addEventListener("click", () => {
      if (selected.size < 2) return;
      dialog.querySelector("[data-trace-compare]").innerHTML = comparisonHtml([...selected].map(id => byId.get(id)));
      dialog.showModal();
    });
    dialog.querySelector("[data-trace-close]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
    bindTrend(trend, index => pointInfo(chronological[index].result));
    changeMode("all");
  }

  function sharedTrend(points) {
    const colors = new Map(points.map(p => [TraceShare.seriesName(p.series), TraceShare.seriesColor(p.series)]));
    return `<section class="panel trace-analysis-panel"><div class="trace-analysis-head"><div><h2>检测趋势</h2>
      <p>所选型号在指纹参考库里的候选占比</p></div><div class="trace-tools">${Poster.buttons()}</div></div>
      <div data-trace-trend>${trendHtml(points.map(result => ({ result })), colors, true)}</div>
      <p class="trace-analysis-note">候选占比仅反映参考库内的相对结果，不能证明模型身份。</p></section>`;
  }

  function bindShared(points) {
    const trend = document.querySelector("[data-trace-trend]");
    bindTrend(trend, i => {
      const p = points[i];
      return `<strong>${UI.esc(modelLabel(p))}</strong><span>${TraceShare.seriesName(p.series)} · ${UI.esc(p.at)}</span>
        <span>${p.score == null ? "无所选型号占比" : "所选型号占比 " + percent(p.score)}</span>`;
    });
  }

  function bindTrend(trend, info) {
    function hidePoint() {
      const tip = trend.querySelector("[data-trace-tip]");
      if (tip) tip.hidden = true;
      trend.querySelector("[aria-describedby]")?.removeAttribute("aria-describedby");
    }
    function showPoint(event) {
      const point = event.target.closest("[data-trace-point]");
      if (!point) return;
      const tip = trend.querySelector("[data-trace-tip]");
      hidePoint();
      tip.innerHTML = info(Number(point.dataset.tracePoint));
      tip.hidden = false;
      point.setAttribute("aria-describedby", tip.id);
      const box = tip.parentElement.getBoundingClientRect();
      const dot = point.getBoundingClientRect();
      tip.style.left = `${Math.max(4, Math.min(dot.left - box.left + dot.width / 2 - tip.offsetWidth / 2, box.width - tip.offsetWidth - 4))}px`;
      tip.style.top = `${dot.bottom - box.top + 6}px`;
    }
    for (const type of ["pointerover", "focusin", "click"]) trend.addEventListener(type, showPoint);
    trend.addEventListener("pointerout", event => {
      const point = event.target.closest("[data-trace-point]");
      if (point && !point.contains(event.relatedTarget)) hidePoint();
    });
    trend.addEventListener("focusout", hidePoint);
    trend.addEventListener("scroll", hidePoint, true);
    trend.addEventListener("keydown", event => { if (event.key === "Escape") hidePoint(); });
  }

  return { mount, sharedTrend, bindShared };
})();
