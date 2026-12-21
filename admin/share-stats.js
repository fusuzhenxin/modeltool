"use strict";

const AdminShareStats = (() => {
  const kinds = {all:"全部分享", trace:"指纹报告", trend:"指纹趋势", report:"其他检测报告", public:"公开报告", network:"Claude 环境检测"};
  const metrics = {
    poster: ["生成海报", "#7455ce"], download: ["下载点击", "#b05b9a"], copy: ["复制成功", "#4262ed"],
    short: ["生成短链", "#477da9"], link_view: ["链接访问", "#087f72"], qr_view: ["二维码访问", "#ba7511"]
  };
  const entries = Object.entries(metrics);
  const number = n => Number(n).toLocaleString("zh-CN");
  let days = 7, kind = "all", selected = "";
  function size(n) {
    let unit = 0;
    while (n >= 1024 && unit < 3) { unit++; n /= 1024; }
    return n.toLocaleString("zh-CN", {maximumFractionDigits: 2}) + " " + ["B","KB","MB","GB"][unit];
  }
  const sum = (rows, key) => rows.reduce((acc, row) => acc + row[key], 0);
  const available = (row, key, started) => key === "short" || row.day >= started;

  function chart(data, key) {
    const rows = data.trend;
    const [label, color] = metrics[key];
    const peak = Math.max(1, ...rows.map(r => r[key]));
    const dates = new Set([0, 1, 2, 3].map(i => Math.round(i * (rows.length - 1) / 3)));
    const bars = rows.map((r, i) => {
      const visible = available(r, key, data.started);
      const desc = r.day + " · " + (visible ? number(r[key]) + " 次" : "尚未启用");
      return `<button type="button" class="ss-day" data-index="${i}" aria-label="${desc}" tabindex="${i === rows.length-1 ? 0 : -1}">
        <i style="height:${100 * r[key] / peak}%" class="${visible ? "" : "pending"}"></i>
        ${dates.has(i) ? `<small>${r.day.slice(5).replace("-", "/")}</small>` : ""}
      </button>`;
    }).join("");
    return `<div class="ss-chart" style="--series:${color}">
      <div class="ss-readout"><span>近 ${data.days} 天 · ${label} <b>${number(sum(rows,key))}</b> 次</span>
      <output data-readout>${rows.at(-1).day} · ${number(rows.at(-1)[key])} 次</output></div>
      <div class="ss-graph"><div class="ss-axis"><span>${number(peak)}</span>${peak % 2 === 0 ? `<span>${number(peak/2)}</span>` : "<span></span>"}<span>0</span></div>
      <div class="ss-bars" role="group" aria-label="${label}逐日趋势，可用左右方向键查看">${bars}</div></div>
      ${sum(rows,key) ? "" : '<span class="ss-no-records">所选时段暂无记录</span>'}
    </div>`;
  }

  function ranking(data, esc) {
    const first = data.ranking[0];
    if (!first) return `<div class="ss-empty">${data.kind === "network" ? "环境检测不涉及模型排行" : "这段时间还没有已收录型号的分享"}</div>`;
    return `<ol class="ss-rank">${data.ranking.map((r, i) => `<li>
      <span>${i+1}</span><div><b>${esc(r.model)}</b><small>海报 ${number(r.poster)} · 复制 ${number(r.copy)}</small>
      <i style="width:${100*(r.poster+r.copy)/(first.poster+first.copy)}%"></i></div>
      <strong>${number(r.poster + r.copy)}</strong></li>`).join("")}</ol>`;
  }

  function render(data, esc, refresh) {
    const s = data.storage, rows = data.trend;
    const key = selected || ["copy","poster","short","link_view","qr_view","download"].find(k => sum(rows,k)) || "copy";
    const cell = (row,k) => available(row,k,data.started) ? number(row[k]) : '<span title="尚未启用统计">—</span>';
    return `<div class="share-stats">
      <div class="page-heading"><div><h1>分享数据</h1><p>按北京时间统计分享操作和访问次数，同一人多次操作会分别计数。</p></div>
        <div class="ss-tools"><select aria-label="报告类型" data-ss-kind>${Object.entries(kinds).map(([id,name]) =>
          `<option value="${id}" ${id === data.kind ? "selected" : ""}>${name}</option>`).join("")}</select>${refresh}</div></div>
      <div class="ss-columns">
        <section class="card"><div class="card-head"><h2>分享概览</h2><span>${rows.at(-1).day} · 次</span></div>
          <table><thead><tr><th>统计项目</th><th>今日</th><th>昨日</th><th>累计</th></tr></thead>
            <tbody>${entries.map(([k,[name,color]]) => `<tr><td><i style="background:${color}"></i>${name}</td>
              <td>${cell(rows.at(-1),k)}</td><td>${cell(rows.at(-2),k)}</td><td>${number(data.total[k])}</td></tr>`).join("")}</tbody>
          </table>
        </section>
        <section class="card"><div class="card-head"><h2>分享存储</h2><span>全站 · 不随筛选变化</span></div>
          <div class="ss-store"><div>数据库占用</div><strong>${size(s.bytes)}</strong>
            <div>有效短链 <b>${number(s.active)} / ${number(s.limit)}</b></div>
            <progress value="${s.active}" max="${s.limit}" aria-label="有效短链数量"></progress>
            <div>短链有效期 <b>${s.lifetime_days} 天</b></div>
            <p>包含指纹摘要、统计汇总、索引及可复用空间。海报图片在浏览器生成，不占用服务器存储。</p>
          </div>
        </section>
      </div>
      <div class="ss-range"><h2>分享趋势与排行</h2><div role="group" aria-label="趋势与排行时间范围">${[7,30,90].map(n =>
        `<button type="button" data-days="${n}" aria-pressed="${data.days === n}">近 ${n} 天</button>`).join("")}</div></div>
      <div class="ss-columns">
        <section class="card"><div class="card-head"><h2>每日趋势</h2><span>${rows[0].day} 至 ${rows.at(-1).day}</span></div>
          <div class="ss-series" role="group" aria-label="趋势指标">${entries.map(([k,[name,color]]) =>
            `<button type="button" data-series="${k}" style="--series:${color}" aria-pressed="${k === key}">${name}</button>`).join("")}</div>
          <div data-chart>${chart(data,key)}</div>
        </section>
        <section class="card"><div class="card-head"><h2>模型分享排行</h2><span>海报生成 + 复制成功</span></div>
          ${ranking(data,esc)}
        </section>
      </div>
      <details class="card ss-notes"><summary>统计说明 · ${data.started} 起记录，短链生成数含仍可回填的历史记录</summary>
        <p>仅指纹报告和指纹趋势生成短链。重复使用同一短链时，复制和海报各自计次。下载仅记录点击，手动复制和实际转发人数无法统计。</p>
        <p>二维码访问按新海报中的来源标记识别。旧版无标记二维码可能归入链接访问。重复打开和刷新可重复计次，预览、拦截或网络异常可能影响结果。</p>
        <p>排行列出前 10 个已收录的所选型号。每次分享趋势，同一型号最多计一次。自填的未收录型号不进入排行。短链过期后仍保留每日汇总。</p>
      </details>
    </div>`;
  }

  function mount(root, refresh, data) {
    const panel = root.querySelector(".share-stats");
    panel.querySelector("[data-ss-kind]").onchange = e => { kind = e.target.value; refresh(); };
    panel.querySelectorAll("[data-days]").forEach(btn => btn.onclick = () => {
      days = Number(btn.dataset.days);
      refresh();
    });
    const plot = panel.querySelector("[data-chart]");
    const series = panel.querySelectorAll("[data-series]");
    series.forEach(btn => btn.onclick = () => {
      selected = btn.dataset.series;
      series.forEach(b => b.setAttribute("aria-pressed", b === btn));
      plot.innerHTML = chart(data, selected);
    });
    function read(e) {
      const bar = e.target.closest("[data-index]");
      if (bar) plot.querySelector("[data-readout]").textContent = bar.getAttribute("aria-label");
    }
    plot.addEventListener("pointerover", read);
    plot.addEventListener("focusin", read);
    plot.addEventListener("keydown", e => {
      if (!e.target.matches("[data-index]") || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
      const next = e.key === "ArrowLeft" ? e.target.previousElementSibling : e.target.nextElementSibling;
      if (next) {
        e.preventDefault();
        e.target.tabIndex = -1;
        next.tabIndex = 0;
        next.focus();
      }
    });
  }
  return {render, mount, query: () => "?days=" + days + "&kind=" + encodeURIComponent(kind)};
})();
