/* The operations service owns live public content. Static previews retain labeled fixtures. */
const PublicData = {
  live: false, failed: false, loading: false, reports: [], stations: [], announcements: [], ads: [], pending: null,
  contentPending: null, contentReady: false, contentFailed: false,
  async loadContent() {
    if (PublicData.contentPending) return PublicData.contentPending;
    PublicData.live = true;
    PublicData.contentPending = (async () => {
      const backend = !!document.querySelector('meta[name="modeltool-backend"]');
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 20000);
      try {
        const res = await fetch("/api/public/bootstrap?content_only=true", { signal: abort.signal, cache: "no-store" });
        if (res.status === 404 && !backend) { PublicData.live = false; return; }
        if (!res.ok) throw new Error("Public content unavailable");
        const data = await res.json();
        if (data.mode !== "live" || !Array.isArray(data.ads) || !Array.isArray(data.announcements)) throw new Error("Invalid public content");
        Object.assign(PublicData, { live: true, ads: data.ads, announcements: data.announcements, contentReady: true });
      } catch (_) {
        PublicData.contentFailed = true;
      } finally { clearTimeout(timer); }
    })();
    return PublicData.contentPending;
  },
  async load(summary = false, contentOnly = false, reportsOnly = false, feed = "") {
    if (contentOnly) return PublicData.loadContent();
    if (PublicData.pending) return PublicData.pending;
    // Until the service responds, never substitute preview fixtures for live data.
    PublicData.loading = true;
    PublicData.live = true;
    PublicData.pending = (async () => {
      const backend = !!document.querySelector('meta[name="modeltool-backend"]');
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 20000);
      try {
        const query = new URLSearchParams();
        if (summary) query.set("summary", "true");
        if (reportsOnly) query.set("reports_only", "true");
        const id = typeof location !== "undefined" ? new URLSearchParams(location.search).get("id") : null;
        if (!summary && !contentOnly && id) query.set("report_id", id);
        let url = "/api/public/bootstrap" + (query.size ? "?" + query : "");
        if (feed === "home") url = "/api/public/home-overview";
        if (feed === "examples") url = "/api/public/example-reports";
        if (feed === "artworks" || feed === "stations") {
          const gallery = feed === "artworks";
          if (gallery) {
            const initial = document.getElementById("artwork-data");
            if (initial) {
              try {
                PublicData.useArtworks(JSON.parse(initial.textContent));
                return;
              } catch (_) { /* Fall back to the paged endpoint. */ }
            }
          }
          const params = new URLSearchParams(location.search);
          const filters = new URLSearchParams();
          for (const key of ["date", gallery ? "mode" : "category", "q"]) if (params.get(key)) filters.set(key, params.get(key));
          const page = Number(params.get("page"));
          if (Number.isSafeInteger(page) && page > 1) filters.set("page", page);
          url = (gallery ? "/api/public/artworks" : "/api/public/station-directory") + (filters.size ? "?" + filters : "");
        }
        if (feed === "daily") {
          const params = new URLSearchParams(location.search);
          const daily = new URLSearchParams();
          for (const key of ["date", "station"]) if (params.get(key)) daily.set(key, params.get(key));
          const page = Number(params.get("page"));
          if (Number.isSafeInteger(page) && page > 1) daily.set("page", page);
          url = "/api/public/daily-reports" + (daily.size ? "?" + daily : "");
        }
        const res = await fetch(url, { signal: abort.signal, cache: "no-store" });
        if (res.status === 404 && !backend) { PublicData.live = false; return; }
        if (!res.ok) throw new Error("Public data unavailable");
        const data = await res.json();
        if (feed === "artworks") return PublicData.useArtworks(data);
        if (feed === "examples") {
          if (!Array.isArray(data.reports)) throw new Error("Invalid examples");
          PublicData.reports = data.reports;
          return;
        }
        if (feed === "stations") {
          if (!Array.isArray(data.groups) || !Array.isArray(data.stations) || !data.page_size) throw new Error("Invalid station directory");
          Object.assign(PublicData, { directory: data, stations: data.stations });
          return;
        }
        if (feed === "home") {
          if (!Array.isArray(data.latest) || !data.counts) throw new Error("Invalid homepage summary");
          PublicData.homeOverview = data;
          return;
        }
        if (feed === "daily") {
          if (!Array.isArray(data.groups) || !Array.isArray(data.reports) || !Array.isArray(data.stations) || !data.days) throw new Error("Invalid daily reports");
          Object.assign(PublicData, { dailyReports: data, reports: data.reports, stations: data.stations });
          return;
        }
        if (data.mode !== "live" || !Array.isArray(data.reports) || !Array.isArray(data.stations)) throw new Error("Invalid public data");
        Object.assign(PublicData, { live: true, reports: data.reports, stations: data.stations });
        if (!reportsOnly && !PublicData.contentReady) {
          Object.assign(PublicData, { announcements: data.announcements || [], ads: data.ads || [] });
        }
      } catch (_) {
        // A live service failure must never replace measurements with fixture reports.
        PublicData.live = true; PublicData.failed = true;
      } finally { clearTimeout(timer); PublicData.loading = false; }
    })();
    return PublicData.pending;
  },
  useArtworks(data) {
    if (!Array.isArray(data.reports) || !Array.isArray(data.stations) || !data.page || !data.pages ||
        !Number.isInteger(data.total) || data.page_size !== 8) throw new Error("Invalid artwork page");
    Object.assign(PublicData, { artworkPage: data, reports: data.reports, stations: data.stations });
  },
  notices(home) {
    const error = PublicData.failed ? '<div class="announcement-error" role="status"><div class="container"><strong>公开数据暂时无法加载</strong> · 请稍后刷新，当前不显示检测统计。</div></div>' : "";
    return error + PublicData.announcements.filter((r) => r.display_mode !== "popup" && (home || r.placement === "all")).slice(0, 3).map((r, index) => {
      const tone = ["info", "warning", "success"].includes(r.tone) ? r.tone : "info";
      const colors = [["background_color", "--announcement-bg"], ["text_color", "--announcement-ink"]].filter(([key]) => /^#[0-9a-f]{6}$/i.test(r[key] || "")).map(([key, variable]) => `${variable}:${r[key]}`).join(";");
      const duration = Math.max(24, Math.min(180, (r.title.length + r.content.length) / 4));
      const copy = (duplicate) => `<span class="announcement-copy"${duplicate ? ' aria-hidden="true"' : ""}><strong>${UI.esc(r.title)}</strong><span>${UI.esc(r.content)}</span>${r.link ? `<a href="${UI.esc(r.link)}" target="_blank" rel="noopener noreferrer"${duplicate ? ' tabindex="-1"' : ""}>查看详情 →</a>` : ""}</span>`;
      return `<aside class="site-announcement tone-${tone}" aria-label="网站公告" style="${colors}"><div class="container announcement-inner"><span class="announcement-label">${UI.icon("info")}公告</span><input class="announcement-toggle" type="checkbox" id="announcement-pause-${index}" aria-label="暂停公告滚动"><div class="announcement-viewport" tabindex="0" role="group" aria-label="公告内容，悬停或聚焦暂停滚动"><div class="announcement-track" style="--announcement-duration:${duration}s">${copy(false)}${copy(true)}</div></div><label class="announcement-control" for="announcement-pause-${index}"><span class="announcement-pause-text">暂停</span><span class="announcement-play-text">继续</span></label></div></aside>`;
    }).join("");
  },
  ad(slot, single = false) {
    const ads = PublicData.ads.filter((r) => r.placement === slot).slice(0, single ? 1 : 2);
    return ads.map((r) => `<a class="${slot === "hero" ? "hero-promo managed-ad-hero" : "managed-ad"}" href="${UI.esc(r.link)}" target="_blank" rel="noopener noreferrer sponsored">${r.image ? `<img class="${slot === "hero" ? "hero-promo-logo" : "managed-ad-image"}" src="${UI.esc(r.image)}" alt="" loading="lazy">` : ""}<span class="hero-promo-copy"><strong>${UI.esc(r.title)}</strong><em>${UI.esc(r.description)}</em></span><span class="managed-ad-label">推广 ↗</span></a>`).join("");
  }
};
