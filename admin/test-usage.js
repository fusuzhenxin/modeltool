const AdminTestUsage = (() => {
  let day = "";
  const number = n => n.toLocaleString("zh-CN");
  function render(data, esc) {
    const metric = (title, value) => `<section class="card"><span>${title}</span><strong>${number(value)}</strong></section>`;
    const grid = (title, headers, rows) => `<section class="card"><div class="card-head"><h2>${title}</h2></div><div class="relay-metrics-scroll"><table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.length ? rows.map(cells=>`<tr>${cells.map(value=>`<td>${esc(value)}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${headers.length}" class="relay-metrics-empty">这一天还没有测试记录</td></tr>`}</tbody></table></div></section>`;
    return `<div class="relay-metrics"><div class="relay-metrics-heading"><div><h1>测试统计</h1><p>按北京时间统计访客启动的测试，累计自 ${esc(data.started)} 起。</p></div></div>
      <div class="relay-metrics-totals usage-totals">${metric("今日测试人数",data.today_people)}${metric("今日测试次数",data.today_runs)}${metric("累计测试次数",data.total)}</div>
      <div class="card usage-day-picker"><label>查看日期 <input type="date" min="${esc(data.started)}" max="${esc(data.today)}" value="${esc(data.day)}" data-usage-day></label><span>${esc(data.day)} 共 <b>${number(data.overall.people)}</b> 人启动了 <b>${number(data.overall.runs)}</b> 次测试，其中 API 检测 <b>${number(data.day_api_runs)}</b> 次</span><span>累计 API 检测 <b>${number(data.api_total)}</b> 次</span></div>
      <div class="relay-metrics-groups">${grid("各测试使用情况",["测试项目","测试人数","启动次数"],data.kinds.map(r=>[r.label,r.people,r.runs]))}
      <div class="usage-tables">${grid("截至所选日期的近七天",["日期","全站人数","总次数"],data.trend.slice().reverse().map(r=>[r.day,r.people,r.runs]))}
      ${grid("所选日期的测试来源",["来源","文章标记","测试人数","启动次数"],data.sources.map(r=>[r.source || "未标记",r.article || "—",r.people,r.runs]))}</div></div>
      <p class="relay-metrics-scope">同一账号当天跨设备合并，游客按浏览器估算。全站人数跨项目去重。综合检测按实际启动的子项目计次。</p></div>`;
  }
  function mount(root, refresh) {
    root.querySelector("[data-usage-day]").addEventListener("change", e => {
      if (!e.target.validity.valid) return;
      day = e.target.value;
      refresh();
    });
  }
  return {render, mount, query: () => day ? "?day="+encodeURIComponent(day) : ""};
})();
