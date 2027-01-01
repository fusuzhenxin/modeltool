/* Classic scripts also work in local previews and shared report pages. */
const PageAssets = (() => {
  const loading = new Map();
  function load(src, ready) {
    if (ready()) return Promise.resolve();
    if (!loading.has(src)) {
      const script = document.createElement("script");
      script.src = src;
      const pending = new Promise((resolve, reject) => {
        script.onload = () => ready() ? resolve() : reject(new Error("资源未初始化"));
        script.onerror = () => reject(new Error("资源下载失败"));
        document.head.appendChild(script);
      }).finally(() => {
        loading.delete(src);
        script.remove();
      });
      loading.set(src, pending);
    }
    return loading.get(src);
  }
  const qr = () => load("js/qr.js?v=20261217-all", () => typeof QR !== "undefined");
  const poster = () => Promise.all([qr(), load("js/poster-render.js?v=be5b91ff366d", () => typeof Poster.drawRelay === "function")]);
  const legacyTrace = () => load("js/vendor/modeltrace-core.js?v=20261217-all", () => typeof ModelTraceCore !== "undefined");
  const tokenTrace = () => load("js/vendor/token-fingerprint-core.js?v=20261217-all", () => typeof TokenFingerprintCore !== "undefined");
  return {qr, poster, legacyTrace, tokenTrace};
})();
