/* Loaded on the first poster request. Shared URLs only need the report codec. */
Object.assign(Poster, {
  tone(level) {
    if (level === "bad") return "#ef5d5d";
    if (level === "warn") return "#f07a3a";
    if (level === "none") return "#3b5ffa";
    return "#1faf73";
  },
  logo() {
    return new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = "assets/favicon-32.png";
    });
  },
  roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  },
  async drawRelay(report) {
    const checks = typeof Probe === "undefined" ? [] : Probe.checks;
    const rows = Math.ceil(checks.length / 2);
    const width = 750;
    const height = 620 + rows * 56 + 210;
    const canvas = document.createElement("canvas");
    canvas.width = width * 2;
    canvas.height = height * 2;
    const ctx = canvas.getContext("2d");
    ctx.scale(2, 2);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    const wash = ctx.createLinearGradient(0, 0, width, 280);
    wash.addColorStop(0, "#fff7f2");
    wash.addColorStop(1, "#ffffff");
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, 280);

    const logo = await Poster.logo();
    if (logo) ctx.drawImage(logo, 36, 36, 36, 36);
    else {
      Poster.roundRect(ctx, 36, 36, 36, 36, 8);
      ctx.fillStyle = "#3b5ffa";
      ctx.fill();
    }
    ctx.fillStyle = "#1c2744";
    ctx.font = "700 22px 'Microsoft YaHei', 'PingFang SC', sans-serif";
    ctx.fillText("大模型降智检测", 82, 62);
    const pill = "中转站实测";
    ctx.font = "600 14px 'Microsoft YaHei', sans-serif";
    const pillWidth = ctx.measureText(pill).width + 28;
    Poster.roundRect(ctx, width - 36 - pillWidth, 40, pillWidth, 30, 15);
    ctx.fillStyle = "#fff1e8";
    ctx.fill();
    ctx.fillStyle = "#e07a2f";
    ctx.fillText(pill, width - 36 - pillWidth + 14, 61);

    const tone = Poster.tone(report.level);
    const cx = width / 2;
    const cy = 196;
    ctx.lineWidth = 14;
    ctx.strokeStyle = "#f3e4dc";
    ctx.beginPath();
    ctx.arc(cx, cy, 62, 0, Math.PI * 2);
    ctx.stroke();
    const ratio = Math.max(0, Math.min(100, Number(report.score) || 0)) / 100;
    ctx.strokeStyle = tone;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(cx, cy, 62, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio);
    ctx.stroke();
    ctx.fillStyle = "#1c2744";
    ctx.font = "700 42px 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(String(report.score), cx, 204);
    ctx.font = "600 14px 'Microsoft YaHei', sans-serif";
    ctx.fillStyle = "#98a2b3";
    ctx.fillText("/100", cx, 228);
    ctx.textAlign = "left";

    const title = report.title || Poster.titles[report.level] || "检测结果";
    ctx.font = "700 28px 'Microsoft YaHei', sans-serif";
    const titleWidth = ctx.measureText(title).width;
    const groupX = cx - (28 + titleWidth) / 2;
    ctx.save();
    ctx.translate(groupX + 12, 296);
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(12, -8);
    ctx.lineTo(12, 3);
    ctx.quadraticCurveTo(12, 13, 0, 17);
    ctx.quadraticCurveTo(-12, 13, -12, 3);
    ctx.lineTo(-12, -8);
    ctx.closePath();
    ctx.fillStyle = tone;
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(-5, 1);
    ctx.lineTo(-1, 5);
    ctx.lineTo(6, -4);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = "#1c2744";
    ctx.textAlign = "left";
    ctx.fillText(title, groupX + 32, 308);
    ctx.textAlign = "center";
    ctx.font = "700 18px 'Microsoft YaHei', sans-serif";
    ctx.fillText((report.stats && report.stats.host) || "未记录接口", cx, 348);
    ctx.font = "500 13px 'Microsoft YaHei', sans-serif";
    ctx.fillStyle = "#98a2b3";
    ctx.fillText("modeltool.cn", cx, 370);
    ctx.textAlign = "left";

    const stats = report.stats || {};
    const cards = [
      ["首个请求", Poster.seconds(stats.firstMs)],
      ["总耗时", Poster.seconds(stats.elapsedMs)],
      ["输入 tokens", Poster.count(stats.inputTokens)],
      ["输出 tokens", Poster.count(stats.outputTokens)]
    ];
    const gap = 12;
    const cardW = (width - 72 - gap * 3) / 4;
    cards.forEach((card, index) => {
      const x = 36 + index * (cardW + gap);
      Poster.roundRect(ctx, x, 400, cardW, 86, 14);
      ctx.fillStyle = "#f6f8fb";
      ctx.fill();
      ctx.fillStyle = "#98a2b3";
      ctx.font = "500 13px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(card[0], x + cardW / 2, 432);
      ctx.fillStyle = "#1c2744";
      ctx.font = "700 22px 'Microsoft YaHei', sans-serif";
      ctx.fillText(card[1], x + cardW / 2, 464);
    });
    ctx.textAlign = "left";

    checks.forEach((item, index) => {
      const col = index % 2;
      const row = Math.floor(index / 2);
      const x = 36 + col * 348;
      const y = 516 + row * 56;
      const status = ((report.items || {})[item.id] || {}).status;
      const pass = status === "pass";
      const fail = status === "fail";
      ctx.beginPath();
      ctx.arc(x + 14, y + 16, 11, 0, Math.PI * 2);
      ctx.fillStyle = pass ? "#e7f8f0" : fail ? "#fdecec" : "#f2f4f7";
      ctx.fill();
      ctx.strokeStyle = pass ? "#1faf73" : fail ? "#ef5d5d" : "#c5cedd";
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (fail) {
        ctx.moveTo(x + 9, y + 11);
        ctx.lineTo(x + 19, y + 21);
        ctx.moveTo(x + 19, y + 11);
        ctx.lineTo(x + 9, y + 21);
      } else if (pass) {
        ctx.moveTo(x + 8, y + 16);
        ctx.lineTo(x + 12, y + 20);
        ctx.lineTo(x + 20, y + 11);
      } else {
        ctx.moveTo(x + 9, y + 16);
        ctx.lineTo(x + 19, y + 16);
      }
      ctx.stroke();
      ctx.fillStyle = "#24324d";
      ctx.font = "600 16px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(item.name, x + 34, y + 22);
      const label = pass ? "100" : fail ? "0" : "未测";
      ctx.fillStyle = pass ? "#f07a3a" : fail ? "#ef5d5d" : "#98a2b3";
      ctx.font = "700 18px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "right";
      ctx.fillText(label, x + 320, y + 22);
    });

    const foot = 516 + rows * 56 + 24;
    ctx.strokeStyle = "#eef2f6";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(36, foot);
    ctx.lineTo(width - 36, foot);
    ctx.stroke();
    ctx.textAlign = "left";
    ctx.fillStyle = "#98a2b3";
    ctx.font = "500 13px 'Microsoft YaHei', sans-serif";
    ctx.fillText("检测模型", 36, foot + 36);
    ctx.fillText("检测时间", 36, foot + 78);
    ctx.fillStyle = "#1c2744";
    ctx.font = "700 16px 'Microsoft YaHei', sans-serif";
    ctx.fillText(report.modelName || report.modelId || "—", 108, foot + 36);
    ctx.font = "600 15px 'Microsoft YaHei', sans-serif";
    ctx.fillText(report.time || "—", 108, foot + 78);
    ctx.fillStyle = "#8b97ad";
    ctx.font = "500 13px 'Microsoft YaHei', sans-serif";
    ctx.fillText("modeltool.cn  逐项实测可复现", 36, foot + 112);

    const link = Poster.shareTarget(Poster.link(report), report, true);
    let modules = null;
    try { modules = QR.matrix(link); } catch (err) { modules = null; }
    const qrSize = 150;
    const qx = width - 36 - qrSize;
    const qy = foot + 16;
    Poster.roundRect(ctx, qx - 8, qy - 8, qrSize + 16, qrSize + 16, 12);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.strokeStyle = "#eef2f6";
    ctx.stroke();
    if (modules) {
      const quiet = 4;
      const cell = qrSize / (modules.length + quiet * 2);
      ctx.fillStyle = "#1c2744";
      modules.forEach((line, row) => line.forEach((bit, col) => {
        if (!bit) return;
        ctx.fillRect(qx + (col + quiet) * cell, qy + (row + quiet) * cell, cell + 0.4, cell + 0.4);
      }));
    }
    ctx.fillStyle = "#98a2b3";
    ctx.font = "500 12px 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("扫码看完整报告", qx + qrSize / 2, qy + qrSize + 28);
    ctx.textAlign = "left";
    return canvas;
  },
  async paintBrand(ctx, width, pill) {
    const logo = await Poster.logo();
    if (logo) ctx.drawImage(logo, 36, 36, 36, 36);
    else {
      Poster.roundRect(ctx, 36, 36, 36, 36, 8);
      ctx.fillStyle = "#3b5ffa";
      ctx.fill();
    }
    ctx.fillStyle = "#1c2744";
    ctx.font = "700 22px 'Microsoft YaHei', 'PingFang SC', sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("大模型降智检测", 82, 62);
    ctx.font = "600 14px 'Microsoft YaHei', sans-serif";
    const pillWidth = ctx.measureText(pill).width + 28;
    Poster.roundRect(ctx, width - 36 - pillWidth, 40, pillWidth, 30, 15);
    ctx.fillStyle = "#fff1e8";
    ctx.fill();
    ctx.fillStyle = "#e07a3a";
    ctx.fillText(pill, width - 36 - pillWidth + 14, 61);
  },
  paintRing(ctx, cx, cy, text, sub, tone, ratio) {
    ctx.lineWidth = 14;
    ctx.strokeStyle = "#f3e4dc";
    ctx.beginPath();
    ctx.arc(cx, cy, 62, 0, Math.PI * 2);
    ctx.stroke();
    if (ratio > 0) {
      ctx.strokeStyle = tone;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(cx, cy, 62, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0, Math.min(1, ratio)));
      ctx.stroke();
    }
    ctx.fillStyle = "#1c2744";
    ctx.font = "700 42px 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(String(text), cx, sub ? 204 : 212, 98);
    if (sub) {
      ctx.font = "600 14px 'Microsoft YaHei', sans-serif";
      ctx.fillStyle = "#98a2b3";
      ctx.fillText(sub, cx, 228);
    }
  },
  paintHeading(ctx, cx, y, title, tone, mark) {
    ctx.font = "700 26px 'Microsoft YaHei', sans-serif";
    let size = 26;
    let titleWidth = ctx.measureText(title).width;
    if (titleWidth > 520) {
      size = 22;
      ctx.font = "700 22px 'Microsoft YaHei', sans-serif";
      titleWidth = ctx.measureText(title).width;
    }
    const groupX = cx - (28 + titleWidth) / 2;
    ctx.save();
    ctx.translate(groupX + 12, y - 12);
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(12, -8);
    ctx.lineTo(12, 3);
    ctx.quadraticCurveTo(12, 13, 0, 17);
    ctx.quadraticCurveTo(-12, 13, -12, 3);
    ctx.lineTo(-12, -8);
    ctx.closePath();
    ctx.fillStyle = tone;
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    if (mark === "bad") {
      ctx.moveTo(-5, -4);
      ctx.lineTo(5, 6);
      ctx.moveTo(5, -4);
      ctx.lineTo(-5, 6);
    } else if (mark === "warn") {
      ctx.moveTo(0, -5);
      ctx.lineTo(0, 3);
      ctx.moveTo(0, 7);
      ctx.lineTo(0.2, 7);
    } else {
      ctx.moveTo(-5, 1);
      ctx.lineTo(-1, 5);
      ctx.lineTo(6, -4);
    }
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = "#1c2744";
    ctx.textAlign = "left";
    ctx.font = "700 " + size + "px 'Microsoft YaHei', sans-serif";
    ctx.fillText(title, groupX + 32, y);
  },
  paintCards(ctx, width, y, cards) {
    const gap = 12;
    const cardW = (width - 72 - gap * (cards.length - 1)) / cards.length;
    cards.forEach((card, index) => {
      const x = 36 + index * (cardW + gap);
      Poster.roundRect(ctx, x, y, cardW, 86, 14);
      ctx.fillStyle = "#f6f8fb";
      ctx.fill();
      ctx.fillStyle = "#98a2b3";
      ctx.font = "500 13px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(card[0], x + cardW / 2, y + 32);
      ctx.fillStyle = "#1c2744";
      ctx.font = "700 22px 'Microsoft YaHei', sans-serif";
      if (ctx.measureText(card[1]).width > cardW - 16) ctx.font = "700 15px 'Microsoft YaHei', sans-serif";
      ctx.fillText(card[1], x + cardW / 2, y + 64);
    });
    ctx.textAlign = "left";
  },
  paintRows(ctx, rows, top) {
    rows.forEach((item, index) => {
      const col = index % 2;
      const row = Math.floor(index / 2);
      const x = 36 + col * 348;
      const y = top + row * 56;
      ctx.beginPath();
      ctx.arc(x + 14, y + 16, 11, 0, Math.PI * 2);
      ctx.fillStyle = item.tone === "bad" ? "#fdecec" : item.tone === "idle" ? "#f2f4f7" : "#e7f8f0";
      ctx.fill();
      ctx.fillStyle = "#24324d";
      ctx.font = "600 16px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(item.name, x + 34, y + 22);
      ctx.fillStyle = item.tone === "bad" ? "#ef5d5d" : item.tone === "idle" ? "#98a2b3" : "#f07a3a";
      ctx.font = "700 18px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "right";
      ctx.fillText(item.value, x + 320, y + 22);
    });
    ctx.textAlign = "left";
  },
  async paintFoot(ctx, width, foot, report) {
    ctx.strokeStyle = "#eef2f6";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(36, foot);
    ctx.lineTo(width - 36, foot);
    ctx.stroke();
    ctx.textAlign = "left";
    ctx.fillStyle = "#98a2b3";
    ctx.font = "500 13px 'Microsoft YaHei', sans-serif";
    ctx.fillText("检测模型", 36, foot + 36);
    ctx.fillText("检测时间", 36, foot + 78);
    ctx.fillStyle = "#1c2744";
    ctx.font = "700 16px 'Microsoft YaHei', sans-serif";
    let model = report.modelName || report.modelId || report.claimed || "—";
    while (model.length > 1 && ctx.measureText(model).width > 300) model = model.slice(0, -2) + "…";
    ctx.fillText(model, 108, foot + 36);
    ctx.font = "600 15px 'Microsoft YaHei', sans-serif";
    ctx.fillText(report.time || "—", 108, foot + 78);
    ctx.fillStyle = "#8b97ad";
    ctx.font = "500 13px 'Microsoft YaHei', sans-serif";
    const local = typeof location !== "undefined" && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
    const source = report.kind === "public-report" && local ? "本地预览 · 二维码仅指向本机" : report.demo ? "演示数据 · 不代表实际服务" : report.kind === "trace" && report.method === "manual" ? "手动粘贴 · 未核验回答来源" : "逐项实测可复现";
    const caption = report.shortUrl && local ? "本地预览 · 二维码仅指向本机" : report.kind === "trend" ? "中转站已匿名 · 检测趋势摘要" : source;
    ctx.fillText("modeltool.cn  " + caption, 36, foot + 112);
    if (report.withoutLink) return;
    const qr = Poster.qrTarget(report);
    let modules = null;
    try { modules = QR.matrix(qr.link); } catch (err) { modules = null; }
    const qrSize = 150;
    const qx = width - 36 - qrSize;
    const qy = foot + 16;
    Poster.roundRect(ctx, qx - 8, qy - 8, qrSize + 16, qrSize + 16, 12);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.strokeStyle = "#eef2f6";
    ctx.stroke();
    if (modules) {
      const quiet = 4;
      const cell = qrSize / (modules.length + quiet * 2);
      ctx.fillStyle = "#1c2744";
      modules.forEach((line, row) => line.forEach((bit, col) => {
        if (!bit) return;
        ctx.fillRect(qx + (col + quiet) * cell, qy + (row + quiet) * cell, cell + 0.4, cell + 0.4);
      }));
    }
    ctx.fillStyle = "#98a2b3";
    ctx.font = "500 12px 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(qr.caption, qx + qrSize / 2, qy + qrSize + 28);
    ctx.textAlign = "left";
  },
  async drawScore(report) {
    const width = 750;
    const height = 760;
    const canvas = document.createElement("canvas");
    canvas.width = width * 2;
    canvas.height = height * 2;
    const ctx = canvas.getContext("2d");
    ctx.scale(2, 2);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    const wash = ctx.createLinearGradient(0, 0, width, 280);
    wash.addColorStop(0, "#fff7f2");
    wash.addColorStop(1, "#ffffff");
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, 280);
    const pills = { ability: "能力测试", logic: "逻辑测试", code: "代码测试", qa: "问答测试", candy: "糖果测试", pelican: "鹈鹕骑车" };
    await Poster.paintBrand(ctx, width, report.kind === "detect" ? "模型检测" : (pills[report.test] || "测试结果"));
    const tone = Poster.tone(report.level);
    const cx = width / 2;
    const ratio = report.score == null ? 0 : Math.max(0, Math.min(100, Number(report.score))) / 100;
    Poster.paintRing(ctx, cx, 196, report.score == null ? "—" : String(report.score), "/100", tone, ratio);
    const mark = report.level === "bad" ? "bad" : report.level === "warn" || report.level === "none" ? "warn" : "ok";
    Poster.paintHeading(ctx, cx, 308, report.title || "检测结果", tone, mark);
    ctx.textAlign = "center";
    ctx.font = "700 18px 'Microsoft YaHei', sans-serif";
    ctx.fillStyle = "#1c2744";
    ctx.fillText(report.modelName || report.modelId || "未记录模型", cx, 348);
    ctx.font = "500 13px 'Microsoft YaHei', sans-serif";
    ctx.fillStyle = "#98a2b3";
    ctx.fillText("modeltool.cn", cx, 370);
    let cards;
    if (report.kind === "detect") {
      const label = typeof Engine === "undefined" ? "—" : Engine.judgeText(report.score, "detect").label;
      const parts = report.parts || {};
      cards = [
        ["基础测试", Poster.scoreText(parts.basic)],
        ["糖果测试", Poster.scoreText(parts.candy)],
        ["鹈鹕骑车", Poster.scoreText(parts.pelican)],
        ["判定", label || "—"]
      ];
    } else {
      const rate = report.correct == null || !report.total ? "—" : Math.round(100 * report.correct / report.total) + "%";
      let fourth = ["题量", report.total == null ? "—" : String(report.total)];
      if (report.test === "pelican" && report.modeName) fourth = ["作品", report.modeName];
      else if (report.stability != null) fourth = ["稳定性", String(report.stability)];
      cards = [
        ["答对", report.correct == null ? "—" : report.correct + "/" + (report.total || "—")],
        ["正确率", rate],
        ["难度", report.difficulty || "—"],
        fourth
      ];
    }
    Poster.paintCards(ctx, width, 400, cards);
    await Poster.paintFoot(ctx, width, 520, report);
    return canvas;
  },
  async drawTrace(report) {
    const count = (report.top || []).length;
    const rows = Math.ceil(count / 2);
    const width = 750;
    const foot = 516 + rows * 56 + (rows ? 24 : 0);
    const height = foot + 210;
    const canvas = document.createElement("canvas");
    canvas.width = width * 2;
    canvas.height = height * 2;
    const ctx = canvas.getContext("2d");
    ctx.scale(2, 2);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    const wash = ctx.createLinearGradient(0, 0, width, 280);
    wash.addColorStop(0, "#f4f7ff");
    wash.addColorStop(1, "#ffffff");
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, 280);
    await Poster.paintBrand(ctx, width, "指纹检测");
    const tone = Poster.tone(report.level);
    const cx = width / 2;
    const percent = report.probability == null ? null : report.probability * 100;
    const tokenMode = report.traceMeta?.engine === "one-token";
    const distance = report.traceMeta?.reference_comparison?.meanJsd;
    Poster.paintRing(ctx, cx, 196, tokenMode ? (typeof distance === "number" ? distance.toFixed(3) : "—") : percent == null ? "—" : percent.toFixed(1), tokenMode ? "参考距离 JSD" : "归因占比", tone, percent == null ? 0 : percent / 100);
    Poster.paintHeading(ctx, cx, 308, report.title || "指纹检测", tone, report.level === "ok" ? "ok" : "warn");
    ctx.textAlign = "center";
    ctx.font = "700 18px 'Microsoft YaHei', sans-serif";
    ctx.fillStyle = "#1c2744";
    ctx.fillText((report.traceMeta?.decision === "reject" ? "未匹配 · 最近候选：" : "") + (report.predictionName || report.prediction || "—"), cx, 348, width - 72);
    ctx.font = "500 13px 'Microsoft YaHei', sans-serif";
    ctx.fillStyle = "#98a2b3";
    ctx.fillText(tokenMode ? "示例基准 · 采样协议不同 · 不作身份判定" : report.method === "manual" ? "手动粘贴回答 · 不是身份认证" : "API 自动检测 · 不是身份认证", cx, 370);
    const familyPct = report.familyProbability == null ? "—" : (report.familyProbability * 100).toFixed(1) + "%";
    Poster.paintCards(ctx, width, 400, [
      ["请求模型", report.claimed || "—"],
      ["家族", report.familyName || "—"],
      ["有效回答", report.used == null ? "—" : report.used + (tokenMode ? "/200" : "/3")],
      ["家族概率", familyPct]
    ]);
    Poster.paintRows(ctx, (report.top || []).map((item, index) => ({
      name: (index + 1) + "  " + item.name,
      value: item.probability == null ? "—" : (item.probability * 100).toFixed(1) + "%",
      tone: index === 0 ? "ok" : "idle"
    })), 516);
    await Poster.paintFoot(ctx, width, foot, report);
    return canvas;
  },
  async drawPublic(report) {
    const rows = report.sections.map((s) => [s.name, s.score == null ? (s.detail || "详见报告") : s.score + " / 100"]);
    if (report.artwork) rows.push(["作品结构分 · " + report.artwork.modeName, report.artwork.score == null ? "—" : report.artwork.score + " / 100"]);
    if (!rows.length) rows.push(["接口功能分", report.score == null ? "本次未评分" : report.score + " / 100"]);
    rows.unshift(["模型指纹", report.identity?.label || "未测指纹"]);
    const width = 760, foot = 365 + rows.length * 48, height = foot + 205;
    const canvas = document.createElement("canvas");
    canvas.width = width * 2; canvas.height = height * 2;
    const ctx = canvas.getContext("2d");
    ctx.scale(2, 2); ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, width, height);
    await Poster.paintBrand(ctx, width, report.demo ? "演示报告" : "公开测试报告");
    const line = (value, y, size = 18, color = "#1c2744") => {
      ctx.fillStyle = color; ctx.font = "600 " + size + "px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left"; ctx.fillText(String(value || "—"), 36, y, width - 72);
    };
    line(report.stationName, 125, 26); line(report.name, 164, 20);
    line(report.title, 210, 24);
    line(report.demo ? "演示数据，不代表实际服务" : "各项独立展示，不合并为模型身份或降智结论", 244, 14, "#8b97ad");
    line(report.summary, 282, 14, "#536179");
    line("测试项目 / 结果", 330, 16);
    rows.forEach((row, index) => line(row[0] + "：" + row[1], 372 + index * 48, 17));
    line("结构分不识别画面；指纹候选不等于身份认证。", foot - 10, 13, "#8b97ad");
    await Poster.paintFoot(ctx, width, foot, report);
    return canvas;
  },
});
