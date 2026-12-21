/* Popup announcement editor and shared, non-interactive public preview. */
const AdminAnnouncements = {
  today() { return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); },
  fields(row, input, area, select, check, timedFields, imageField) {
    const popup = row.display_mode === "popup";
    const tones = { info: ["#eef2ff", "#4338ca"], warning: ["#fff7e6", "#92400e"], success: ["#eafaf2", "#166534"] };
    const colors = popup ? ["#65a30d", "#ffffff"] : tones[row.tone || "info"];
    return `<div class="announcement-editor-layout"><div class="announcement-editor-fields">`
      + select("display_mode", "展示方式", [["banner", "滚动横条"], ["popup", "弹窗公告"]], row.display_mode || "banner")
      + input("title", "公告标题", row.title, "text", "", 'required maxlength="100"')
      + area("content", "公告正文", row.content, "支持换行，以纯文本显示。", 'required maxlength="1500"')
      + `<div data-popup-fields>${imageField("icon", "公告图标", row.icon)}<button type="button" class="text-btn announcement-default-icon" data-notice-default-icon>使用默认图标</button>${input("display_date", "公告日期", row.display_date || (row.id ? "" : AdminAnnouncements.today()), "date")}${input("button_text", "按钮文字", row.button_text || "查看详情", "text", "填写跳转链接后显示，留空链接则只显示“知道了”。", 'maxlength="30"')}</div>`
      + input("link", "跳转链接（可选）", row.link, "text", "支持 https:// 开头的完整地址，或 /points 这样的站内路径。", 'maxlength="500"')
      + `<div class="field-row">${select("placement", "展示范围", [["all", "全站"], ["home", "仅首页"]], row.placement || "all")}${select("tone", "公告配色", [["info", "普通通知"], ["warning", "注意提醒"], ["success", "更新消息"]], row.tone || "info")}</div>`
      + `<div class="field-row">${input("background_color", "主题颜色", row.background_color || colors[0], "color", "横条背景，或弹窗标题区与跳转按钮的颜色。")}${input("text_color", "主题文字颜色", row.text_color || colors[1], "color")}</div>`
      + check("pinned", "置顶公告", row.pinned) + timedFields(row)
      + `</div><section class="announcement-editor-preview" data-notice-preview-panel><div class="announcement-preview-heading"><strong>前台效果预览</strong><span class="chip" data-notice-preview-status></span></div><p class="announcement-preview-hint">关闭后同一版不再弹出，内容更新后再次显示。</p><div class="announcement-preview-stage" data-notice-preview></div><p class="announcement-preview-hint" data-notice-preview-link></p></section></div>`;
  },
  update(form) {
    if (!form?.querySelector("[data-notice-preview]")) return;
    const values = Object.fromEntries(new FormData(form));
    const popup = values.display_mode === "popup";
    form.closest("dialog").classList.toggle("announcement-popup-editor", popup);
    form.querySelector("[data-popup-fields]").hidden = !popup;
    form.querySelector("[data-notice-preview-panel]").hidden = !popup;
    form.querySelector("[data-notice-preview]").innerHTML = SiteAnnouncements.card(values, true);
    const enabled = form.elements.namedItem("enabled").checked;
    const status = form.querySelector("[data-notice-preview-status]");
    status.textContent = enabled ? "已启用" : "已关闭";
    status.classList.toggle("green", enabled);
    form.querySelector("[data-notice-preview-link]").textContent = values.link ? "按钮跳转：" + values.link : "未设置链接，仅显示“知道了”按钮。";
  },
  enhance(editor) {
    const form = editor.querySelector('form[data-kind="announcements"]');
    editor.classList.toggle("announcement-editor-dialog", !!form);
    editor.classList.remove("announcement-popup-editor");
    if (!form) return;
    form.addEventListener("click", event => {
      if (event.target.closest("[data-notice-default-icon]")) {
        form.elements.namedItem("icon").value = "";
        AdminAnnouncements.update(form);
      }
    });
    form.addEventListener("input", () => AdminAnnouncements.update(form));
    form.addEventListener("change", event => {
      if (event.target.name === "display_mode") {
        const popup = event.target.value === "popup";
        const colors = popup ? ["#65a30d", "#ffffff"] : { info: ["#eef2ff", "#4338ca"], warning: ["#fff7e6", "#92400e"], success: ["#eafaf2", "#166534"] }[form.elements.namedItem("tone").value];
        form.elements.namedItem("background_color").value = colors[0];
        form.elements.namedItem("text_color").value = colors[1];
      }
      // Document-level palette handlers finish before refreshing the preview.
      setTimeout(() => AdminAnnouncements.update(form), 0);
    });
    AdminAnnouncements.update(form);
  }
};
