/* Shared popup markup for the public site and the operations preview. */
const SiteAnnouncements = (() => {
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value || "") ? value : fallback;
  const safeURL = (value) => {
    if (!value || /[\\\x00-\x20\x7f]/.test(value)) return "";
    if (value.startsWith("/") && !value.startsWith("//")) return value;
    try {
      const url = new URL(value);
      return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? value : "";
    } catch (_) { return ""; }
  };
  function card(row, preview = false) {
    const icon = safeURL(row.icon) || "/assets/favicon-32.png";
    const link = safeURL(row.link);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(row.display_date || "") ? row.display_date : "";
    const style = `--notice-accent:${color(row.background_color, "#65a30d")};--notice-heading:${color(row.text_color, "#ffffff")}`;
    return `<article class="notice-popup-card" style="${style}">
      <header class="notice-popup-header">
        <button type="button" class="notice-popup-close" data-notice-dismiss aria-label="关闭公告" ${preview ? 'disabled tabindex="-1"' : ""}>×</button>
        <span class="notice-popup-icon"><img src="${esc(icon)}" alt="" referrerpolicy="no-referrer"></span>
        <p class="notice-popup-label">站点公告</p>
        <h2 id="${preview ? "notice-preview-title" : "site-notice-title"}">${esc(row.title || "公告标题")}</h2>
        ${date ? `<time datetime="${date}">${date}</time>` : ""}
      </header>
      <div class="notice-popup-body">
        <p class="notice-popup-content">${esc(row.content || "公告正文将在这里显示。")}</p>
        <div class="notice-popup-actions"><button type="button" class="notice-popup-ack" data-notice-dismiss ${preview ? 'disabled tabindex="-1"' : "autofocus"}>知道了</button>
        ${link ? preview ? `<span class="notice-popup-primary">${esc(row.button_text || "查看详情")}</span>` : `<a class="notice-popup-primary" href="${esc(link)}" data-notice-dismiss>${esc(row.button_text || "查看详情")}</a>` : ""}</div>
      </div>
    </article>`;
  }
  // Store the visible content, not scheduling/order metadata, as the dismissed version.
  const version = row => JSON.stringify([row.title, row.content, row.icon || "", row.display_date || "", row.button_text || "查看详情", row.link || "", row.background_color || "", row.text_color || ""]);
  const dismissed = new Map();
  const storageKey = row => "modeltool:announcement:" + row.id;
  function wasDismissed(row) {
    if (dismissed.get(row.id) === version(row)) return true;
    try { return localStorage.getItem(storageKey(row)) === version(row); } catch (_) { return false; }
  }
  let queue = [], active = null, listening = false;
  function next() {
    if (active || document.querySelector("dialog[open]")) return;
    const row = queue.find(row => !wasDismissed(row));
    if (!row) return;
    const dialog = document.createElement("dialog");
    dialog.className = "site-announcement-dialog";
    dialog.setAttribute("aria-labelledby", "site-notice-title");
    dialog.innerHTML = card(row);
    const revision = version(row);
    function dismiss() {
      dismissed.set(row.id, revision);
      try { localStorage.setItem(storageKey(row), revision); } catch (_) { /* Memory still prevents repeats in this page. */ }
      dialog.close();
    }
    dialog.addEventListener("click", event => { if (event.target.closest("[data-notice-dismiss]")) dismiss(); });
    dialog.addEventListener("cancel", event => { event.preventDefault(); dismiss(); });
    dialog.addEventListener("close", () => { active = null; dialog.remove(); setTimeout(next, 0); }, { once: true });
    document.body.appendChild(dialog);
    active = dialog;
    dialog.showModal();
  }
  function mount(rows, home) {
    queue = rows.filter(row => row.id && row.display_mode === "popup" && row.enabled !== false && (home || row.placement === "all"));
    if (!listening) {
      document.addEventListener("close", () => setTimeout(next, 0), true);
      listening = true;
    }
    next();
  }
  return { card, mount, version, safeURL };
})();
