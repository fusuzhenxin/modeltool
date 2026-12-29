/* Only public fingerprint data belongs here. Browser storage is optional. */
const TraceCache = (() => {
  const name = "modeltool-trace-detector";

  function access(mode, operation) {
    return new Promise((resolve) => {
      let db, tx, finished = false;
      const timer = setTimeout(() => finish(false), 2000);
      function finish(success, value) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (!success && tx) {
          try { tx.abort(); } catch (_) { /* already finished */ }
        }
        db?.close();
        resolve(success ? value : null);
      }
      try {
        const open = indexedDB.open(name, 1);
        open.onblocked = open.onerror = () => finish(false);
        open.onupgradeneeded = () => {
          if (finished) return open.transaction.abort();
          open.result.createObjectStore("files");
        };
        open.onsuccess = () => {
          db = open.result;
          if (finished) return db.close();
          try {
            tx = db.transaction("files", mode);
            tx.onabort = () => finish(false);
            const request = operation(tx.objectStore("files"));
            tx.oncomplete = () => finish(true, request.result);
          } catch (_) { finish(false); }
        };
      } catch (_) { finish(false); }
    });
  }

  // Serialize first downloads across tabs. A stalled tab must not block a test.
  async function exclusive(task) {
    let started = false;
    try {
      if (navigator.locks?.request && typeof AbortSignal.timeout === "function") {
        return await navigator.locks.request(name, { signal: AbortSignal.timeout(30000) }, () => {
          started = true;
          return task();
        });
      }
    } catch (error) {
      if (started) throw error;
    }
    return task();
  }

  return {
    exclusive,
    read: hash => access("readonly", store => store.get(hash)),
    remove: hash => access("readwrite", store => store.delete(hash)),
    // Backfill the manifest when an older binary cache passes verification.
    rememberBank: bank => access("readwrite", store => {
      const key = store.getKey(bank.detector_sha256);
      key.onsuccess = () => { if (key.result) store.put(bank, "bank"); };
      return key;
    }),
    replace: (hash, bytes, bank) => access("readwrite", store => {
      // Quota failure rolls back the entire pair, preserving the last working version.
      store.clear();
      store.put(bank, "bank");
      return store.put(bytes, hash);
    })
  };
})();
