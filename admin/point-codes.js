"use strict";

const AdminPointCodes = (() => {
  const path = "admin/members/point-codes";
  const filters = { status: "all", batch_id: "", q: "", page: 1, page_size: 20 };
  const states = { all: "全部", unused: "未使用", used: "已使用", disabled: "已禁用" };
  const labels = { copy: "复制", disable: "禁用", enable: "启用", delete: "删除" };
  const time = t => new Date(t * 1000).toLocaleString("sv-SE", {timeZone: "Asia/Shanghai"});
  const batchLabel = b => `${time(b.created).slice(5)} · ${b.points} 积分 · ${b.size} 个`;
  const query = () => new URLSearchParams(filters).toString();

  function render(d, esc, icon) {
    filters.page = d.page;
    const batch = d.batches.find(b => b.batch_id === filters.batch_id);
    const pages = Math.max(1, Math.ceil(d.total / d.page_size));
    const actions = (list, id = "") => list.map(key =>
      `<button type="button" class="text-btn ${key === "delete" ? "danger" : ""}" data-pc="${key}" data-id="${esc(id)}">${labels[key]}</button>`
    ).join("");
    const rows = d.items.map(item => {
      const active = item.status === "unused", used = item.used;
      const account = used ? `<strong>${esc(item.member_name || item.used_by)}</strong><span class="sub">${esc(item.member_email)}</span>` : "—";
      return `<tr>
        <td class="pc-check">${used ? "" : `<input type="checkbox" data-pc-id="${esc(item.id)}" aria-label="选择尾号 ${esc(item.code.slice(-4))}">`}</td>
        <td class="pc-code" data-label="兑换码"><button type="button" data-pc="view" data-id="${esc(item.id)}" aria-label="查看完整兑换码 ${esc(item.code)}" title="查看完整兑换码">
          <code>${esc(item.code)}</code><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
        </button></td>
        <td data-label="面值"><b>${item.points.toLocaleString()}</b> 积分</td>
        <td data-label="状态"><span class="pc-state ${item.status}">${states[item.status]}</span></td>
        <td data-label="生成时间"><button type="button" class="pc-date" data-pc="batch" data-id="${esc(item.batch_id)}" title="筛选同批兑换码">${time(item.created)}</button></td>
        <td data-label="兑换人" class="pc-account ${used ? "" : "pc-blank"}">${account}</td>
        <td data-label="使用时间" class="${used ? "" : "pc-blank"}">${used ? time(item.used_at) : "—"}</td>
        <td class="pc-row-actions"><div>${used ? `<button class="text-btn" data-pc="view" data-id="${esc(item.id)}">查看详情</button>` :
          actions(active ? ["copy", "disable", "delete"] : ["enable","delete"], item.id)}</div></td>
      </tr>`;
    }).join("");
    return `<section class="pc-page">
      <header class="page-heading"><div><div class="eyebrow">POINT CODES</div><h1>积分兑换码</h1><p>每个兑换码仅可使用一次。点击码或右侧眼睛查看完整内容。</p></div>
        <div class="heading-actions"><button type="button" class="btn" data-action="refresh">${icon("refresh")}刷新</button>
          <button type="button" class="btn primary" data-pc="generate">${icon("plus")}生成兑换码</button></div>
      </header>
      <div class="card">
        <div class="pc-states" role="group" aria-label="按兑换状态筛选">${Object.entries(states).map(([key, label]) =>
          `<button type="button" data-pc="status" data-id="${key}" aria-pressed="${filters.status === key}"><span class="pc-state ${key}">${label}</span><b>${d.counts[key].toLocaleString()}</b></button>`
        ).join("")}</div>
        <div class="pc-tools">
          <form id="pc-find">
            <label class="pc-search">${icon("search")}<input type="search" name="q" autocomplete="off" maxlength="100" value="${esc(filters.q)}" placeholder="前缀、末 4 位、积分或兑换人" aria-label="搜索兑换码或兑换人"></label>
            <select id="pc-batch" aria-label="生成批次"><option value="">全部生成批次</option>
              ${d.batches.map(b => `<option value="${esc(b.batch_id)}" ${b === batch ? "selected" : ""}>${batchLabel(b)}</option>`).join("")}
            </select>
            <button type="submit" class="btn">搜索</button>
            ${filters.batch_id || filters.q || filters.status !== "all" ? '<button type="button" data-pc="reset" class="text-btn">重置</button>' : ""}
          </form>
          ${batch && !filters.q && ["all", "unused"].includes(filters.status) ? `<button class="btn pc-batch-copy" data-pc="copy-batch" data-id="${esc(batch.batch_id)}" ${batch.unused ? "" : "disabled"}>复制本批可用码（${batch.unused}）</button>` : ""}
        </div>
        <div class="pc-selection" hidden><span></span>${actions(["copy","disable","enable","delete"])}<button class="text-btn" data-pc="clear">取消选择</button></div>
        <div class="table-scroll"><table>
          <thead><tr><th class="pc-check"><input type="checkbox" aria-label="选择本页未兑换的码" id="pc-all"></th>
          <th>兑换码</th><th>面值</th><th>状态</th><th>生成时间 / 批次</th><th>兑换人</th><th>使用时间</th><th>操作</th></tr></thead>
          <tbody>${rows || `<tr><td class="pc-empty" colspan="8">${filters.batch_id || filters.q || filters.status !== "all" ? "未找到符合条件的兑换码" : "暂时没有兑换码，点击右上角生成第一批。"}</td></tr>`}</tbody>
        </table></div>
        <div class="table-footer"><span>共 ${d.total} 条记录</span><div class="pager">
          <select id="pc-size" data-native aria-label="每页兑换码数量">${[20,30,50,100,200].map(n=>`<option value="${n}" ${n === d.page_size ? "selected" : ""}>${n} 条 / 页</option>`).join("")}</select>
          <button data-pc="prev" aria-label="上一页" ${d.page <= 1 ? "disabled" : ""}>←</button>
          <span>${d.page} / ${pages}</span><button data-pc="next" aria-label="下一页" ${d.page >= pages ? "disabled" : ""}>→</button>
        </div></div>
      </div></section>`;
  }

  function dialog(c, title, body, label, onSubmit) {
    c.openDialog(title, body, "point-code-form", label, "data-point-code-dialog");
    const form = document.getElementById("point-code-form");
    const submit = form.querySelector('[type="submit"]');
    form.addEventListener("submit", async event => {
      event.preventDefault();
      event.stopPropagation();
      if (submit.disabled) return;
      const error = form.querySelector(".error-box");
      error.textContent = "";
      submit.disabled = true;
      try {
        await onSubmit(form);
      } catch (e) {
        error.textContent = e.message;
      } finally {
        submit.disabled = false;
      }
    });
    return form;
  }

  function showCodes(c, codes, title, note, allowCopy = true) {
    const form = dialog(c, title, `<p class="pc-note"></p><textarea class="point-code-output" rows="${Math.min(12, codes.length + 1)}" readonly aria-label="完整兑换码"></textarea>`,
      "完成", f => f.closest("dialog").close());
    form.querySelector(".pc-note").textContent = note;
    const output = form.querySelector("textarea");
    output.value = codes.join("\n");
    const copy = form.querySelector('.dialog-foot [data-action="close"]');
    if (!allowCopy) copy.remove();
    else {
      copy.removeAttribute("data-action");
      copy.textContent = codes.length === 1 ? "复制兑换码" : "复制全部";
      copy.addEventListener("click", async () => {
        output.select();
        try {
          await navigator.clipboard.writeText(output.value);
          copy.textContent = "已复制";
        } catch {
          form.querySelector(".error-box").textContent = "已选中兑换码，请按 Ctrl+C 或长按复制。";
        }
      });
    }
    output.select();
  }

  function setBatch(id) {
    Object.assign(filters, { batch_id: id, status: "all", q: "", page: 1 });
  }

  function generate(c) {
    const fields = '<div class="field-row">' +
      c.input("points","每个兑换码赠送积分",100,"number","","required min=1 max=1000000") +
      c.input("count","生成数量",10,"number","","required min=1 max=500") + "</div>" +
      c.input("prefix","兑换码前缀","MT","text","支持字母、数字、下划线和短横线，可留空。",'maxlength="12" pattern="[A-Za-z0-9_\\-]*"') +
      '<p class="pc-note">每次最多生成 500 个。关闭后，可在「积分兑换码」中按批次查看和复制。</p>';
    dialog(c, "生成积分兑换码", fields, "生成兑换码", async form => {
      const f = form.elements;
      const data = await c.api(path, "POST", {points: Number(f.points.value), count: Number(f.count.value), prefix: f.prefix.value.trim()});
      setBatch(data.batch_id);
      if (form.isConnected && form.closest("dialog").open) {
        showCodes(c, data.codes, "生成成功", `本批共 ${data.count} 个兑换码，每个 ${data.points} 积分。以后可在「积分兑换码」中再次复制。`);
      }
      if (location.hash === "#point-codes") await c.refresh();
    });
  }

  async function perform(c, button, items, batch) {
    const action = button.dataset.pc;
    const ids = items.map(row => row.id);
    const send = () => c.api(path + "/actions", "POST", {action, ids});
    if (action === "view" || action === "copy" || action === "copy-batch") {
      const data = action === "copy-batch"
        ? await c.api(path + "/batches/" + encodeURIComponent(button.dataset.id) + "/copy", "POST", {})
        : await send();
      if (!button.isConnected || document.getElementById("editor").open) return;
      if (action === "view") {
        const row = items[0];
        const recipient = row.used ? ` · ${row.member_name || ""} ${row.member_email || ""} 于 ${time(row.used_at)} 兑换` : "";
        showCodes(c, data.codes, "兑换码详情", `${row.points} 积分 · ${states[row.status]}${recipient}`, row.status === "unused");
      } else {
        try {
          await navigator.clipboard.writeText(data.codes.join("\n"));
          c.toast(`已复制 ${data.count} 个可用兑换码`);
        } catch {
          showCodes(c, data.codes, "复制兑换码", "浏览器未允许自动复制，请选中后手动复制。");
        }
      }
      return;
    }
    const explanation = {
      disable: "禁用后立即停止兑换，稍后可以重新启用。",
      enable: "启用后，持有这些码的用户可以立即兑换。",
      delete: "删除后无法恢复，已发出的码也将失效。仅想暂停兑换时，可以选择禁用。"
    };
    const label = labels[action];
    const points = items.reduce((sum, row) => sum + row.points, 0);
    const form = dialog(c, label + "兑换码", `<p class="pc-confirm">确定${label} ${ids.length} 个兑换码（共 ${points.toLocaleString()} 积分）？</p><p class="pc-note">${explanation[action]}</p>`,
      "确认" + label, async f => {
        await send();
        f.closest("dialog")?.close();
        if (action === "delete" && batch && batch.size === ids.length && batch.batch_id === filters.batch_id) setBatch("");
        c.toast(`已${label} ${ids.length} 个兑换码`);
        await c.refresh();
      });
    if (action === "delete") form.querySelector('[type="submit"]').className = "btn danger";
  }

  function mount(root, data, c) {
    const page = root.querySelector(".pc-page");
    const batch = data.batches.find(b => b.batch_id === filters.batch_id);
    root.querySelector('.side-nav a.active')?.scrollIntoView({block: "center"});
    const find = selector => page.querySelector(selector);
    const all = find("#pc-all");
    const checks = [...page.querySelectorAll("[data-pc-id]")];
    const bar = find(".pc-selection");
    const selected = () => {
      const ids = new Set(checks.filter(box => box.checked).map(box => box.dataset.pcId));
      return data.items.filter(item => ids.has(item.id));
    };
    function syncSelection() {
      const rows = selected();
      const unused = rows.filter(item => item.status === "unused").length;
      all.checked = !!rows.length && rows.length === checks.length;
      all.indeterminate = !!rows.length && !all.checked;
      all.disabled = checks.length === 0;
      bar.hidden = rows.length === 0;
      bar.querySelector("span").textContent = `已选 ${rows.length} 个`;
      bar.querySelector('[data-pc="copy"]').hidden = unused === 0;
      bar.querySelector('[data-pc="disable"]').hidden = unused === 0;
      bar.querySelector('[data-pc="enable"]').hidden = unused === rows.length;
      bar.querySelector('[data-pc="copy"]').textContent = `复制可用码（${unused}）`;
    }
    function choose(checked) {
      checks.forEach(box => { box.checked = checked; });
      syncSelection();
    }
    syncSelection();
    page.addEventListener("change", e => {
      const el = e.target;
      if (el === all) choose(all.checked);
      if (el.hasAttribute("data-pc-id")) syncSelection();
      if (el.id === "pc-size") {
        filters.page_size = Number(el.value);
        filters.page = 1;
        c.refresh();
      } else if (el.id === "pc-batch") {
        setBatch(el.value);
        c.refresh();
      }
    });
    const search = find("#pc-find");
    search.addEventListener("submit", e => {
      e.preventDefault();
      e.stopPropagation();
      let q = search.elements.q.value.trim();
      // Keep full codes out of query strings and access logs.
      if (/^(?:[\w-]{1,12}-)?[a-f0-9]{8}-[a-f0-9]{8}$/i.test(q)) q = q.slice(-4);
      filters.q = q;
      filters.page = 1;
      c.refresh();
    });
    page.addEventListener("click", async event => {
      const button = event.target.closest("[data-pc]");
      if (!button || button.disabled) return;
      const {pc, id} = button.dataset;
      if (pc === "clear") return choose(false);
      if (pc === "generate") return generate(c);
      if (pc === "status") Object.assign(filters, {status: id, page: 1});
      else if (pc === "reset" || pc === "batch") setBatch(id || "");
      else if (pc === "prev" || pc === "next") filters.page += pc === "prev" ? -1 : 1;
      else {
        let rows = id ? data.items.filter(row => row.id === id) : selected();
        if (pc === "copy" || pc === "disable") rows = rows.filter(row => row.status === "unused");
        if (pc === "enable") rows = rows.filter(row => row.status === "disabled");
        button.disabled = true;
        try { await perform(c, button, rows, batch); }
        catch (error) { c.toast(error.message, true); }
        finally { button.disabled = false; }
        return;
      }
      c.refresh();
    });
  }

  return { query, render, mount, generate };
})();
