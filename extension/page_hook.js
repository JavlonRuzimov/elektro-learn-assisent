// Runs in MAIN world on ElektroLearn page to capture Bearer JWT from fetch/XHR and Web Storage
(function () {
  if (window.__ELEKTROLEARN_HOOKED__) return;
  window.__ELEKTROLEARN_HOOKED__ = true;
  const MSG_TYPE = "ELEKTROLEARN_TOKEN_CAPTURED";
  const SCAN_REQ = "ELEKTROLEARN_SCAN_TOKEN";
  let lastToken = "";
  const capturedHeaders = {};

  function recordHeader(name, value) {
    if (!name || !value) return;
    const lower = String(name).toLowerCase();
    if (["content-length", "host", "origin", "referer", "cookie", "user-agent"].includes(lower)) {
      return;
    }
    capturedHeaders[name] = value;
  }

  function isJwt(val) {
    if (typeof val !== "string") return false;
    const cleaned = val.replace(/^Bearer\s+/i, "").trim();
    const parts = cleaned.split(".");
    return parts.length === 3 && cleaned.startsWith("eyJ") && cleaned.length > 40;
  }

  function extractJwt(val) {
    if (typeof val !== "string") return "";
    const cleaned = val.replace(/^Bearer\s+/i, "").trim();
    if (isJwt(cleaned)) return cleaned;
    // Try JSON parse in case token is nested inside an auth object
    if (val.trim().startsWith("{")) {
      try {
        const obj = JSON.parse(val);
        for (const key of ["accessToken", "access_token", "token", "jwt"]) {
          if (typeof obj[key] === "string" && isJwt(obj[key])) {
            return obj[key].replace(/^Bearer\s+/i, "").trim();
          }
        }
      } catch (_) {}
    }
    return "";
  }

  function emitToken(token) {
    if (!token || token === lastToken) return;
    lastToken = token;
    window.postMessage({ type: MSG_TYPE, token }, "*");
  }

  function scanStorage() {
    for (const store of [window.localStorage, window.sessionStorage]) {
      try {
        for (let i = 0; i < store.length; i++) {
          const key = store.key(i);
          const val = store.getItem(key);
          const tok = extractJwt(val);
          if (tok) {
            emitToken(tok);
            return tok;
          }
        }
      } catch (_) {}
    }
    return "";
  }

  // Hook window.fetch
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function (input, init) {
      try {
        const headers = (init && init.headers) || (input && input.headers);
        if (headers) {
          let auth = "";
          if (typeof headers.forEach === "function") {
            headers.forEach((v, k) => recordHeader(k, v));
          } else if (typeof headers === "object") {
            for (const [k, v] of Object.entries(headers)) {
              recordHeader(k, v);
            }
          }
          if (typeof headers.get === "function") {
            auth = headers.get("Authorization") || headers.get("authorization") || "";
          } else if (typeof headers === "object") {
            auth = headers.Authorization || headers.authorization || "";
          }
          const tok = extractJwt(auth);
          if (tok) emitToken(tok);
        }
      } catch (_) {}
      return origFetch.apply(this, arguments);
    };
  }

  // Hook XMLHttpRequest.setRequestHeader
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try {
      recordHeader(name, value);
      if (typeof name === "string" && name.toLowerCase() === "authorization") {
        const tok = extractJwt(value);
        if (tok) emitToken(tok);
      }
    } catch (_) {}
    return origSetHeader.apply(this, arguments);
  };

  window.addEventListener("message", async (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === SCAN_REQ) {
      const tok = scanStorage();
      if (tok) {
        window.postMessage({ type: MSG_TYPE, token: tok }, "*");
      }
      return;
    }

    if (event.data.type === "ELEKTROLEARN_API_REQ") {
      const { requestId, url, method, headers, body, omitAuth } = event.data;
      try {
        const fetchFn = origFetch || window.fetch;
        const mergedHeaders = Object.assign({}, capturedHeaders, headers || {});
        if (omitAuth) {
          delete mergedHeaders.Authorization;
          delete mergedHeaders.authorization;
        }
        const opts = {
          method: method || "GET",
          headers: mergedHeaders,
          credentials: omitAuth ? "omit" : "include"
        };
        if (body !== null && body !== undefined) {
          opts.body = body;
        }
        const resp = await fetchFn(url, opts);
        const text = await resp.text();
        window.postMessage({
          type: "ELEKTROLEARN_API_RES",
          requestId,
          ok: resp.ok,
          status: resp.status,
          text
        }, "*");
      } catch (err) {
        window.postMessage({
          type: "ELEKTROLEARN_API_RES",
          requestId,
          ok: false,
          status: 0,
          error: err ? err.message : "Fetch error",
          text: ""
        }, "*");
      }
    }
  });

  // Initial scan once DOM/storage is ready
  scanStorage();
  document.addEventListener("DOMContentLoaded", scanStorage);
})();
