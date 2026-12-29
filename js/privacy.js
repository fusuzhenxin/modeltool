/* Normal site analytics; privacy information and local data tools do not interrupt browsing. */
const Privacy = (() => {
  const analytics = [
    { src: "https://www.googletagmanager.com/gtm.js?id=GTM-NZQCMHPP" },
    { src: "https://www.googletagmanager.com/gtm.js?id=GTM-W9NRQXSR" },
    { src: "https://un.howtoken.tech/script.js", website: "c0a6b700-a6a3-4e75-a29f-de5b110ec9aa" }
  ];
  let loaded = false;
  function loadAnalytics() {
    if (loaded) return;
    loaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag("js", new Date());
    for (const item of analytics) {
      const script = document.createElement("script");
      script.src = item.src;
      script.async = true;
      script.dataset.siteAnalytics = "true";
      if (item.website) script.dataset.websiteId = item.website;
      document.head.appendChild(script);
    }
  }
  function status(message) {
    const target = document.getElementById("privacy-status");
    if (target) target.textContent = message;
  }
  async function clearLocalData() {
    if (!window.confirm("清除这台浏览器中本站的接口地址、密钥、检测记录及显示偏好？此操作无法恢复，不会删除服务器上的账号、积分、公开报告或其他浏览器的数据。")) return;
    try {
      for (const storage of [localStorage, sessionStorage]) {
        for (let index = storage.length - 1; index >= 0; index--) {
          const key = storage.key(index);
          if (/^(model-eval-|modeltool-|modeltrace-)/.test(key || "")) storage.removeItem(key);
        }
      }
      const removeDatabase = name => new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => resolve(true);
        request.onerror = () => reject(request.error);
        request.onblocked = () => resolve(false);
      });
      const [removed, cacheRemoved] = await Promise.all([
        removeDatabase("model-eval-seal-v1"), removeDatabase("modeltool-trace-detector")
      ]);
      if (removed && !cacheRemoved) return status("本机接口配置、密钥和检测记录已清除。指纹库缓存仍被其他标签页占用，请关闭本站其他标签页后重试。");
      status(removed ? "本机接口配置、密钥和检测记录已清除。其他已打开的检测页可能仍有内存数据，请关闭或刷新。服务器数据未删除。" : "本机记录和密钥密文已清除；加密钥匙仍被其他标签页占用，请关闭本站其他标签页后重试。服务器数据未删除。");
    } catch (_) { status("部分本机数据未能清除。请通过浏览器的网站数据设置清除本站数据后重试。"); }
  }
  function mount() {
    document.addEventListener("click", event => {
      if (event.target.closest("[data-privacy-clear]")) clearLocalData();
    });
    loadAnalytics();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
  return { loadAnalytics, clearLocalData };
})();
