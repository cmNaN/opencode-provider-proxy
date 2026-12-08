import type { Plugin } from "@opencode/plugin";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createProxyTransport } from "./transport";

function parseProxyConfig(raw: string): Map<string, string> {
  const config: unknown = JSON.parse(raw);
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new TypeError("Expected a JSON object mapping hosts to proxy URLs");
  }

  const routes = new Map<string, string>();
  for (const [host, proxy] of Object.entries(config)) {
    if (typeof proxy === "string") {
      routes.set(host.trim().toLowerCase(), proxy);
    } else {
      console.warn("[opencode-provider-proxy] Expected a proxy URL for", host);
    }
  }
  return routes;
}

function readProxyConfig(): Map<string, string> {
  const env = process.env.OPENCODE_PROVIDER_PROXY;
  if (env) {
    try {
      return parseProxyConfig(env);
    } catch {
      console.warn("[opencode-provider-proxy] Invalid OPENCODE_PROVIDER_PROXY");
    }
  }

  const file = join(
    process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
    "opencode",
    "provider-proxy.json",
  );
  try {
    return parseProxyConfig(readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn("[opencode-provider-proxy] Invalid or unreadable proxy config:", file);
    }
    return new Map();
  }
}

function makeDebugLog() {
  const dir = process.env.OPENCODE_PROVIDER_PROXY_LOG_DIR?.trim();
  if (!dir) return undefined;
  const file = join(dir, "opencode-provider-proxy-debug.log");
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return undefined;
  }
  return (message: string) => {
    try {
      appendFileSync(file, `[${new Date().toISOString()}] ${message}\n`, { mode: 0o600 });
    } catch {
      // Diagnostics must not interrupt a request.
    }
  };
}

const plugin: Plugin.Plugin = {
  id: "opencode-provider-proxy",
  async setup(ctx) {
    const routes = readProxyConfig();
    if (!routes.size) return;

    const log = makeDebugLog();
    const transports = new Map<string, ReturnType<typeof createProxyTransport>>();
    await ctx.session.hook("http.request", async (event) => {
      if (event.response) return;

      const request = event.request;
      const url = new URL(request.url);
      const proxy = routes.get(url.host) ?? routes.get(url.hostname);
      if (proxy === undefined) return;

      log?.(`${event.kind} ${url.host} authorization=${request.headers.has("authorization")}`);
      try {
        let send = transports.get(proxy);
        if (!send) {
          send = createProxyTransport(proxy);
          transports.set(proxy, send);
        }
        event.response = await send(request);
        log?.(`${event.kind} ${url.host} status=${event.response.status}`);
      } catch (error) {
        log?.(`${event.kind} ${url.host} proxy request failed`);
        throw error;
      }
    });
  },
};

export default plugin;
