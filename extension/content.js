// Runs in ISOLATED world, relays captured JWT token from page_hook.js to background.js
(function () {
  if (window.__ELEKTROLEARN_CONTENT_HOOKED__) return;
  window.__ELEKTROLEARN_CONTENT_HOOKED__ = true;
  const MSG_TYPE = "ELEKTROLEARN_TOKEN_CAPTURED";
  const SCAN_REQ = "ELEKTROLEARN_SCAN_TOKEN";

  function sendTokenToBackground(token) {
    if (!token) return;
    chrome.runtime.sendMessage({ type: "SET_TOKEN", token }).catch(() => {});
  }

  const pendingRequests = new Map();
  let reqCounter = 0;

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === MSG_TYPE && event.data.token) {
      sendTokenToBackground(event.data.token);
      return;
    }
    if (event.data.type === "ELEKTROLEARN_API_RES" && event.data.requestId) {
      const resolver = pendingRequests.get(event.data.requestId);
      if (resolver) {
        pendingRequests.delete(event.data.requestId);
        resolver(event.data);
      }
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "SCAN_PAGE_TOKEN") {
      window.postMessage({ type: SCAN_REQ }, "*");
      sendResponse({ ok: true });
      return false;
    }

    if (msg && msg.type === "PAGE_FETCH") {
      const requestId = `req_${Date.now()}_${++reqCounter}`;
      pendingRequests.set(requestId, (res) => {
        sendResponse(res);
      });
      window.postMessage({
        type: "ELEKTROLEARN_API_REQ",
        requestId,
        url: msg.url,
        method: msg.method || "GET",
        headers: msg.headers || {},
        body: msg.body ?? null,
        omitAuth: Boolean(msg.omitAuth)
      }, "*");
      return true;
    }

    return false;
  });
})();
