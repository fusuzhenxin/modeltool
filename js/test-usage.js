/* One event per user-started run. Keep model calls independent of usage reporting. */
const TestUsage = (() => {
  const sessionKey = "modeltool-usage-campaign";
  let browserId, campaign = {};
  try {
    const query = new URLSearchParams(location.search);
    if (query.has("utm_source") || query.has("utm_content")) {
      const tag = value => /^[a-z\d_-]{1,48}$/i.test(value || "") ? value : "";
      campaign = {source: tag(query.get("utm_source")), article: tag(query.get("utm_content"))};
      sessionStorage.setItem(sessionKey, JSON.stringify(campaign));
    } else campaign = JSON.parse(sessionStorage.getItem(sessionKey)) || {};
  } catch { /* Storage is optional. */ }

  function browser() {
    if (browserId) return browserId;
    browserId = crypto.randomUUID();
    try {
      const key = "modeltool-usage-browser";
      const saved = localStorage.getItem(key);
      if (saved && /^[0-9a-f-]{36}$/i.test(saved)) browserId = saved;
      else localStorage.setItem(key, browserId);
    } catch { /* Use this page's identifier when storage is unavailable. */ }
    return browserId;
  }

  const pending = new Map();
  async function report(action, data) {
    try {
      const body = JSON.stringify({ ...data, browser: browser() });
      const send = () => fetch("/api/public/test-usage/" + action, {
        method: "POST", credentials: "same-origin", headers: {"Content-Type":"application/json"}, body, keepalive: true
      });
      const response = await send().catch(() => null);
      if (!response || response.status >= 500) await send();
    } catch { /* Reporting must never interrupt a test. */ }
  }

  function start(kind, run) {
    if (!run) {
      try { run = crypto.randomUUID(); } catch { return null; }
    }
    // Serialize only the metrics for a given run. Never wait in the test or result UI.
    if (!pending.has(run)) {
      const sent = report("start", {kind, run, ...campaign}).finally(() => pending.delete(run));
      pending.set(run, sent);
    }
    return run;
  }

  async function finish(run, outcome) {
    if (!run) return;
    if (pending.has(run)) await pending.get(run);
    await report("finish", {run, outcome});
  }

  return {start, finish};
})();
