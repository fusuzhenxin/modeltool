const AdminTestUsage = (() => {
  let day = "";
  const number = n => n.toLocaleString("zh-CN");
  function resultCells({success, failed, cancelled, runs}) {
    const counted = success + failed;
    return [success, failed, cancelled, runs - counted - cancelled,
      counted ? (100 * success / counted).toFixed(1) + "%" : "—"];
  }
  function render(data, esc, queueCard) {
    const metric = (title, value) => `<section class="card"><span>${title}</span><strong>${number(value)}</strong></section>`;
    const grid = (title, headers, rows) => `<section class="card"><div class="card-head"><h2>${title}</h2></div><div class="relay-metrics-scroll"><table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.length ? rows.map(cells=>`<tr>${cells.map(value=>`<td>${esc(value)}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${headers.length}" class="relay-metrics-empty">这一天还没有测试记录</td></tr>`}</tbody></table></div></section>`;
    return `<div class="relay-metrics"><div class="relay-metrics-heading"><div><h1>测试统计</h1><p>按北京时间统计访客启动的测试，累计自 ${esc(data.started)} 起。</p></div></div>
      <div class="relay-metrics-totals usage-totals">${metric("今日测试人数",data.today_people)}${metric("今日测试次数",data.today_runs)}${metric("累计测试次数",data.total)}</div>
      <div class="card usage-day-picker"><label>查看日期 <input type="date" min="${esc(data.started)}" max="${esc(data.today)}" value="${esc(data.day)}" data-usage-day></label><span>${esc(data.day)} 共 <b>${number(data.overall.people)}</b> 人启动了 <b>${number(data.overall.runs)}</b> 次测试，其中 API 检测 <b>${number(data.day_api_runs)}</b> 次</span><span>累计 API 检测 <b>${number(data.api_total)}</b> 次</span></div>
      <div class="usage-health">
        <section class="card usage-outcome"><div class="card-head"><h2>所选日期 · 检测成功率</h2><button class="btn" data-usage-refresh>刷新统计</button></div>
          <div class="card-body"><strong>${resultCells({...data.outcomes, runs:data.overall.runs})[4]}</strong>
          <div>成功 ${number(data.outcomes.success)} · 失败 ${number(data.outcomes.failed)} · 取消 ${number(data.outcomes.cancelled)} · 未回传 ${number(data.overall.runs - data.outcomes.success - data.outcomes.failed - data.outcomes.cancelled)}</div>
          <p>成功率按成功与失败的合计计算。未回传含进行中、中途离开和旧版记录。取消和未回传不计入分母。</p></div>
        </section>
        <div data-usage-queues>${queueCard(data.queues)}</div>
      </div>
      ${grid("各测试使用情况",["测试项目","测试人数","启动次数","成功","失败","取消","未回传","成功率"],data.kinds.map(r=>[r.label,r.people,r.runs,...resultCells(r)]))}
      <div class="relay-metrics-groups">${grid("截至所选日期的近七天",["日期","全站人数","总次数"],data.trend.slice().reverse().map(r=>[r.day,r.people,r.runs]))}
      ${grid("所选日期的测试来源",["来源","文章标记","测试人数","启动次数"],data.sources.map(r=>[r.source || "未标记",r.article || "—",r.people,r.runs]))}</div>
      <p class="relay-metrics-scope">成功指检测正常完成，与模型得分、指纹是否相符无关。暂停后续测成功会更新原记录。并发数据始终显示当前状态。</p>
      <p class="relay-metrics-scope">同一账号当天跨设备合并，游客按浏览器估算。全站人数跨项目去重。综合检测按实际启动的子项目计次。</p></div>`;
  }
  function mount(root, refresh) {
    root.querySelector("[data-usage-refresh]").addEventListener("click", () => refresh());
    root.querySelector("[data-usage-day]").addEventListener("change", e => {
      if (!e.target.validity.valid) return;
      day = e.target.value;
      refresh();
    });
  }
  return {render, mount, query: () => day ? "?day="+encodeURIComponent(day) : ""};
})();
