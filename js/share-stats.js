/* Send aggregate actions only. Never serialize a report or a user-entered model name. */
const ShareStats = (() => {
  let viewed = false;
  function track(metric, report) {
    try {
      const kind = ({trace: "trace", trend: "trend", "public-report": "public", network: "network"})[report.kind] || "report";
      const data = {kind, metric};
      if (kind === "trace" || kind === "trend") {
        if (report.shortUrl) data.code = new URL(report.shortUrl).pathname.split("/").pop();
      } else if (kind !== "network" && (metric === "poster" || metric === "copy") && typeof DATA !== "undefined") {
        const model = DATA.models.find(m => m.id === report.modelId || m.id === report.modelName || m.name === report.modelName);
        if (model) data.model = model.id;
      }
      fetch("/api/public/share-stats", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data),
        keepalive: true, credentials: "omit", referrerPolicy: "no-referrer"
      }).catch(() => {});
    } catch (_) { /* Static previews and offline copies must still work. */ }
  }

  function target(url, report, qr) {
    if (report.shortUrl) return qr ? url + "?qr=1" : url;
    if (report.kind === "public-report") return url + (qr ? "#via=qr" : "#via=link");
    if (!qr) return url;
    const tagged = url + "&via=qr";
    // Keep the original QR usable if adding a source marker would exceed its capacity.
    return typeof QR !== "undefined" && QR.versionFor(QR.bytes(tagged).length) ? tagged : url;
  }

  function opened(page) {
    if (viewed || page === "traceHistory") return; // /s/ visits are counted by the server.
    const query = new URLSearchParams(location.search);
    let report, qr;
    if (page === "claude") {
      qr = query.get("via") === "qr";
      if (!qr && (typeof ClaudeNetworkShare === "undefined" || !ClaudeNetworkShare.fromLocation())) return;
      report = {kind: "network"};
    } else {
      report = typeof Poster !== "undefined" && Poster.live;
      if (!report) return;
      const hash = new URLSearchParams(location.hash.slice(1));
      qr = hash.get("via") === "qr";
      if (report.kind === "public-report") {
        if (!qr && hash.get("via") !== "link") return;
      } else if (!report.shared || !hash.has("r")) return;
    }
    viewed = true;
    const count = () => track(qr ? "qr_view" : "link_view", report);
    if (document.prerendering) document.addEventListener("prerenderingchange", count, {once: true});
    else count();
  }
  return {track, target, opened};
})();
