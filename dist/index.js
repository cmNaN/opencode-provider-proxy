// src/index.ts
import { Plugin } from "@opencode/plugin/effect";
import { Effect } from "effect";

// src/config.ts
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
var protocols = /* @__PURE__ */ new Set(["http:", "https:", "socks:", "socks4:", "socks4a:", "socks5:", "socks5h:"]);
function hostKey(raw) {
  const parts = /^(\[[^\]]+\]|[^:[\]/\\?#@%\s]+)(?::(\d+))?$/u.exec(raw.trim());
  if (!parts) return;
  const url = URL.parse(`http://${parts[1]}`);
  if (!url) return;
  const port = parts[2] === void 0 ? void 0 : Number(parts[2]);
  if (port !== void 0 && (port < 1 || port > 65535)) return;
  return port === void 0 ? url.hostname : `${url.hostname}:${port}`;
}
function proxyURL(raw) {
  if (typeof raw !== "string") return null;
  const url = URL.parse(raw);
  if (!url?.hostname || !protocols.has(url.protocol)) return null;
  if (url.pathname && url.pathname !== "/" || url.search || url.hash || url.port === "0") return null;
  try {
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
  } catch {
    return null;
  }
  return url;
}
function readRoutes() {
  const file = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode", "provider-proxy.json");
  const env = process.env.OPENCODE_PROVIDER_PROXY?.trim();
  const source = env ? "OPENCODE_PROVIDER_PROXY" : "provider-proxy.json";
  let raw;
  try {
    raw = env || readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return /* @__PURE__ */ new Map();
    throw new Error(`[opencode-provider-proxy] Cannot read ${source}`);
  }
  let config;
  try {
    config = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(`[opencode-provider-proxy] Invalid JSON in ${source}`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`[opencode-provider-proxy] ${source} must contain a host-to-proxy JSON object`);
  }
  const routes = /* @__PURE__ */ new Map();
  for (const [rawHost, value] of Object.entries(config)) {
    const host = hostKey(rawHost);
    if (!host) throw new Error(`[opencode-provider-proxy] Invalid hostname key in ${source}`);
    const proxy = proxyURL(value);
    if (!proxy) console.warn(`[opencode-provider-proxy] Invalid proxy URL for ${host}; matching requests will fail`);
    routes.set(host, proxy);
  }
  return routes;
}
function makeDebugLog() {
  const dir = process.env.OPENCODE_PROVIDER_PROXY_LOG_DIR?.trim();
  return (line) => {
    if (!dir) return;
    try {
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, "opencode-provider-proxy-debug.log"), `[${(/* @__PURE__ */ new Date()).toISOString()}] ${line}
`);
    } catch {
    }
  };
}

// src/fetch-fallback.ts
var registrationKey = /* @__PURE__ */ Symbol.for("opencode-provider-proxy.fetch-fallback");
var runtime = globalThis;
function registerFetchFallback(transport) {
  const state = runtime[registrationKey] ??= install();
  state.transports.add(transport);
  return () => {
    state.transports.delete(transport);
    if (state.transports.size > 0 || globalThis.fetch !== state.wrapped) return;
    globalThis.fetch = state.original;
    delete runtime[registrationKey];
  };
}
function install() {
  const original = globalThis.fetch;
  const transports = /* @__PURE__ */ new Set();
  const wrapped = new Proxy(original, {
    apply(target, receiver, args) {
      const [input, init] = args;
      const url = URL.parse(input instanceof Request ? input.url : String(input));
      const transport = url && Array.from(transports).findLast((candidate) => candidate.matches(url));
      if (!url || !transport) return Reflect.apply(target, receiver, args);
      return (async () => {
        let options = init;
        if (input instanceof Request && init?.headers) {
          const headers = new Headers(input.headers);
          new Headers(init.headers).forEach((value, name) => headers.set(name, value));
          options = { ...init, headers };
        }
        const request = new Request(input, { duplex: "half", ...options });
        const explicit = init;
        if (explicit?.proxy !== void 0 || explicit?.dispatcher !== void 0 || explicit?.tls !== void 0) {
          throw new Error(`[opencode-provider-proxy] Explicit fetch proxy/dispatcher/TLS options conflict for ${url.host}`);
        }
        return transport.send(url, request, request.signal, "fetch");
      })();
    }
  });
  globalThis.fetch = wrapped;
  return { original, wrapped, transports };
}

// src/transport.ts
import { lookup } from "node:dns/promises";
import { Agent, buildConnector, fetch, ProxyAgent } from "opencode-proxy-undici";
import { SocksClient } from "socks";
var CONNECT_TIMEOUT = 15e3;
function failureCode(error) {
  const cause = error?.cause;
  const code = cause?.code ?? error?.code;
  return typeof code === "string" && /^[A-Z][A-Z_0-9]{1,60}$/.test(code) ? ` (${code})` : "";
}
function makeDispatcher(proxy) {
  const username = decodeURIComponent(proxy.username);
  const password = decodeURIComponent(proxy.password);
  if (proxy.protocol === "http:" || proxy.protocol === "https:") {
    const token = username || password ? `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` : void 0;
    return new ProxyAgent({ uri: proxy.origin, token, proxyTls: { timeout: CONNECT_TIMEOUT } });
  }
  const type = proxy.protocol.startsWith("socks4") ? 4 : 5;
  const localDNS = proxy.protocol === "socks4:" || proxy.protocol === "socks5:";
  const connectTLS = buildConnector({ timeout: CONNECT_TIMEOUT });
  return new Agent({
    connect: async (target, done) => {
      try {
        const hostname = target.hostname.replace(/^\[|\]$/g, "");
        const host = localDNS ? (await lookup(hostname, { family: type === 4 ? 4 : 0 })).address : hostname;
        const { socket } = await SocksClient.createConnection({
          command: "connect",
          proxy: {
            host: proxy.hostname.replace(/^\[|\]$/g, ""),
            port: Number(proxy.port || 1080),
            type,
            userId: username,
            password
          },
          destination: { host, port: Number(target.port || (target.protocol === "https:" ? 443 : 80)) },
          timeout: CONNECT_TIMEOUT
        });
        if (target.protocol === "https:") {
          connectTLS({ ...target, hostname, httpSocket: socket }, done);
        } else {
          done(null, socket);
        }
      } catch (error) {
        done(error, null);
      }
    }
  });
}
function makeTransport(routes, log) {
  const dispatchers = /* @__PURE__ */ new Map();
  let closed = false;
  function proxyFor(url) {
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    const withPort = `${url.hostname}:${port}`;
    return routes.has(withPort) ? routes.get(withPort) : routes.get(url.hostname);
  }
  return {
    matches: (url) => !closed && proxyFor(url) !== void 0,
    async send(url, request, signal, source) {
      const proxy = proxyFor(url);
      const tag = `${source} ${request.method} ${url.host}`;
      if (closed || !proxy) throw new Error(`[opencode-provider-proxy] No usable proxy for ${url.host}`);
      try {
        let dispatcher = dispatchers.get(proxy.href);
        if (!dispatcher) {
          dispatcher = makeDispatcher(proxy);
          if (typeof dispatcher.dispatch !== "function") throw new Error("Missing proxy dispatcher");
          dispatchers.set(proxy.href, dispatcher);
        }
        const response = await fetch(url.href, {
          dispatcher,
          method: request.method,
          headers: Array.from(request.headers.entries()),
          body: request.body,
          duplex: "half",
          signal,
          // Do not forward a redirect to a destination that hasn't passed host matching.
          redirect: request.redirect === "manual" ? "manual" : "error"
        });
        log(`${tag} \u2192 ${response.status}`);
        return response;
      } catch (error) {
        const code = failureCode(error);
        log(`${tag} \u2192 failed${code}`);
        signal.throwIfAborted();
        throw new Error(`[opencode-provider-proxy] Proxy request to ${url.host} failed${code}`);
      }
    },
    async close() {
      closed = true;
      await Promise.allSettled(Array.from(dispatchers.values(), (dispatcher) => dispatcher.destroy()));
      dispatchers.clear();
    }
  };
}

// src/index.ts
var index_default = Plugin.define({
  id: "opencode-provider-proxy",
  effect: (ctx) => Effect.gen(function* () {
    const routes = readRoutes();
    if (routes.size === 0) return;
    const log = makeDebugLog();
    const transport = makeTransport(routes, log);
    yield* Effect.addFinalizer(() => Effect.promise(transport.close));
    yield* ctx.session.hook("http.request", (event) => {
      const url = new URL(event.request.url);
      if (event.response || !transport.matches(url)) return Effect.void;
      return Effect.promise(async (signal) => {
        try {
          const requestSignal = AbortSignal.any([signal, event.request.signal]);
          event.response = await transport.send(url, event.request, requestSignal, "session");
        } catch (error) {
          event.response = Response.json(
            { error: { message: error.message } },
            { status: 502 }
          );
        }
      });
    });
    yield* ctx.provider.transform((editor) => {
      const info = editor.get("openai")?.provider;
      if (!info) return;
      const baseURL = info.settings?.baseURL;
      const endpoints = typeof baseURL === "string" ? [baseURL] : ["https://api.openai.com", "https://chatgpt.com"];
      if (!endpoints.some((endpoint) => {
        const url = URL.parse(endpoint);
        return url && transport.matches(url);
      })) return;
      editor.update("openai", (provider) => {
        provider.settings = { ...provider.settings, transport: "http" };
      });
    });
    const disposeFetchFallback = registerFetchFallback(transport);
    yield* Effect.addFinalizer(() => Effect.sync(disposeFetchFallback));
    log(`loaded ${routes.size} host mapping(s)`);
  })
});
export {
  index_default as default
};
