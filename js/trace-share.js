/* Share only the current summary. The browser's full history and API configuration stay local. */
const TraceShare = (() => {
  const links = new Map();
  const snapshot = document.getElementById("trace-snapshot");
  const shared = snapshot ? JSON.parse(snapshot.textContent) : null;

  function pick(obj, fields) {
    return Object.fromEntries(fields.split(" ").filter(k => ["string","number","boolean"].includes(typeof obj?.[k]))
      .map(k => [k, obj[k]]));
  }

  function summary(report) {
    const view = report.view;
    const result = pick(view, "method engine claimed known prediction prediction_name probability family_prediction_name family_probability decision accepted_model baseline_model built_at model_count reference_only reference_model coverage used_outputs target_outputs unknown_probability split_half_jsd reject_reason_zh");
    result.at = report.time || "";
    result.diagnostics = view.diagnostics.slice(0, 6).map(row => pick(row, "index parsed_numbers accepted"));
    result.results = view.results.slice(0, result.engine === "one-token" ? 7 : 5).map(row => {
      const item = pick(row, "model display_name family_name probability jsd");
      if (row.comparison) item.comparison = pick(row.comparison, "comparableCellCount");
      return item;
    });
    if (view.reference_comparison) result.reference_comparison = pick(view.reference_comparison, "verdict meanJsd comparableCellCount");
    return { kind: "trace", result };
  }

  async function createLink(body) {
    const response = await fetch("/api/trace-shares", {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
      signal: AbortSignal.timeout(12000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !/^[\w-]{14}$/.test(data.code || "")) {
      throw new Error(typeof data.detail === "string" ? data.detail : "暂时无法生成短链，请稍后重试。");
    }
    return { url: location.origin + "/s/" + data.code, expires: data.expires * 1000 };
  }

  async function shortUrl(report) {
    if (shared) return location.origin + location.pathname;
    const body = JSON.stringify(report.kind === "trend" ? { kind: "trend", points: report.points } : summary(report));
    if (/https?:\/\/|sk-[a-z0-9_-]{12,}|bearer\s|api[_-]?key\s*[=:]/i.test(body)) {
      throw new TypeError("摘要中可能含有密钥或接口地址，请检查填写的模型 ID。");
    }
    let pending = links.get(body);
    if (!pending || (await pending).expires <= Date.now()) {
      pending = createLink(body);
      links.set(body, pending);
      if (links.size > 60) links.delete(links.keys().next().value);
    }
    try { return (await pending).url; }
    catch (err) { links.delete(body); throw err; }
  }

  async function share(report, poster, button) {
    if (button) button.disabled = true;
    try {
      const url = await shortUrl(report);
      if (poster) return await Poster.open({ ...report, shortUrl: url });
      try {
        await navigator.clipboard.writeText(url);
      } catch (_) {
        const input = document.createElement("textarea");
        input.value = url;
        document.body.appendChild(input);
        input.select();
        let copied = false;
        try { copied = document.execCommand("copy"); } catch (_) { /* manual copy below */ }
        input.remove();
        if (!copied) return window.prompt("请复制分享短链", url);
      }
      if (typeof ShareStats !== "undefined") ShareStats.track("copy", {kind: report.kind, shortUrl: url});
      UI.toast(UI.siteIsLocal() ? "短链已复制，仅限本机访问" : "分享短链已复制");
    } catch (err) {
      if (err instanceof TypeError && err.message.includes("模型 ID")) {
        UI.toast(err.message);
      } else if (poster) {
        await Poster.open({ ...report, withoutLink: true });
        UI.toast("短链暂不可用，已生成不含二维码的海报");
      } else {
        UI.toast(err.name === "Error" ? err.message : "生成短链失败，请检查网络后重试。");
      }
    } finally {
      if (button) button.disabled = false;
    }
  }

  function sharedPage() {
    const trend = shared.kind === "trend";
    const result = trend ? null : { ...shared.result, shared: true };
    Poster.live = trend ? shared : Poster.fromTrace(result);
    const title = trend ? "指纹检测趋势" : "指纹检测详情";
    const header = '<div class="page-head relay-head"><div><div class="crumb"><a href="trace.html">指纹检测</a> / 分享摘要</div><h1>' +
      title + '</h1><p>' + (trend ? "中转站名称已匿名处理" : UI.esc(result.at) + " · " + (result.method === "manual" ? "手动检测" : "API 自动检测")) +
      ' · 用户主动分享，结果未经本站核验</p></div><a class="btn btn-ghost" href="trace.html">开始指纹检测</a></div>';
    return UI.shell("trace", header + (trend ? TraceHistory.sharedTrend(shared.points) : Trace.resultHtml(result, { history: true })), { promo: false });
  }

  function seriesName(n) {
    return n === 0 ? "手动检测" : n === 51 ? "未记录中转站" : "中转站 " + n;
  }
  const colors = ["#3860ed", "#008778", "#9863ce", "#c07924", "#cb527b", "#497da7"];
  const seriesColor = n => colors[n === 0 ? 2 : (n - 1 + (n >= 3 ? 1 : 0)) % colors.length];

  async function drawTrend(report) {
    const pts = report.points;
    const series = [...new Set(pts.map(p => p.series))];
    const models = [...new Set(pts.map(p => p.claimed || "未填型号"))];
    const model = models.length === 1 ? models[0] : models.length + " 个型号";
    const days = [...new Set([pts[0], pts.at(-1)].map(p => p.at.slice(0,10)))].join(" — ");
    const missing = pts.filter(p => p.score == null).length;
    const width = 800, graphTop = 240 + Math.ceil(series.length / 5) * 32;
    const bottom = graphTop + 280, foot = bottom + 113;
    const canvas = document.createElement("canvas");
    canvas.width = width * 2;
    canvas.height = (foot + 212) * 2;
    const ctx = canvas.getContext("2d");
    ctx.scale(2, 2);
    const bg = ctx.createLinearGradient(0,0,0,300);
    bg.addColorStop(0,"#f0f5ff");
    bg.addColorStop(1,"#ffffff");
    ctx.fillStyle = bg;
    ctx.fillRect(0,0,width,foot+212);
    await Poster.paintBrand(ctx, width, "指纹检测趋势");
    const text = (s,x,y,size,color,align="left",weight=500,max=730) => {
      ctx.font = weight + " " + size + "px 'Microsoft YaHei', 'PingFang SC', sans-serif";
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.fillText(s,x,y,max);
    };
    const ink = "#192b50", muted = "#536788", blue = colors[0];
    text("所选型号候选占比",36,126,32,ink,"left",700);
    text(pts.length + " 次检测",764,126,23,blue,"right",700);
    text(days + "   ·   " + model,36,164,17,muted);
    const dot = (x,y,r,color) => {
      ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fillStyle = color; ctx.fill();
    };
    series.forEach((n,i) => {
      const x = 46 + (i % 5)*145, y = 203 + Math.floor(i/5)*32;
      dot(x,y,6,seriesColor(n));
      text(seriesName(n),x+14,y+6,16,ink);
    });
    const line = (x1,y1,x2,y2,color,weight=1,dash=false) => {
      ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2);
      ctx.strokeStyle=color; ctx.lineWidth=weight; ctx.setLineDash(dash ? [7,5] : []); ctx.stroke(); ctx.setLineDash([]);
    };
    for (let j=0; j<=4; j++) {
      const y = graphTop + j*70;
      line(97,y,748,y,"#dce5f6");
      text((100-j*25)+"%",79,y+5,15,muted,"right");
    }
    const coords = pts.map((p,i) => ({ ...p, x: pts.length === 1 ? 422 : 105 + i*625/(pts.length-1), y: bottom - 280*p.score }));
    coords.forEach((p,i) => {
      const prev = coords[i-1];
      if (p.score != null && prev && prev.score != null) line(prev.x,prev.y,p.x,p.y,blue,3,p.changed);
    });
    coords.forEach((p,i) => {
      const color = seriesColor(p.series);
      const label = pts.length <= 9 || i === 0 || i === pts.length-1;
      if (p.score == null) text("×",p.x,bottom+5,19,color,"center",700);
      else {
        dot(p.x,p.y,pts.length > 30 ? 5 : 8,"#fff");
        dot(p.x,p.y,pts.length > 30 ? 3.5 : 6,color);
        if (label) text((p.score*100).toFixed(1)+"%",p.x,p.y-14,15,ink,"center",700);
      }
      if (label) text(p.at.match(/[T ](\d\d:\d\d)/)?.[1] || "#"+(i+1),p.x,bottom+32,14,muted,"center");
    });
    text("虚线表示检测条件变化" + (missing ? "     ×  无占比 " + missing + " 次" : ""),36,bottom+70,15,muted);
    text("候选占比仅反映参考库内的相对结果，不能证明模型身份。",36,bottom+96,15,muted);
    await Poster.paintFoot(ctx,width,foot,{ ...report, modelName:model, time: days });
    return canvas;
  }

  return { shared, sharedPage, share, seriesName, seriesColor, drawTrend };
})();
