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

  async function start(kind, run) {
    try {
      const body = JSON.stringify({kind, run: run || crypto.randomUUID(), browser: browser(), ...campaign});
      const send = () => fetch("/api/public/test-usage/start", {
        method: "POST", credentials: "same-origin", headers: {"Content-Type":"application/json"}, body, keepalive: true
      });
      const response = await send().catch(() => null);
      if (!response || response.status >= 500) await send();
    } catch { /* A reporting error must not interrupt the test. */ }
  }

  return {start};
})();
