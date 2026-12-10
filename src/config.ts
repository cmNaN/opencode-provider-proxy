import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const protocols = new Set(["http:", "https:", "socks:", "socks4:", "socks4a:", "socks5:", "socks5h:"]);

function hostKey(raw: string): string | undefined {
  const parts = /^(\[[^\]]+\]|[^:[\]/\\?#@%\s]+)(?::(\d+))?$/u.exec(raw.trim());
  if (!parts) return;
  const url = URL.parse(`http://${parts[1]}`);
  if (!url) return;
  const port = parts[2] === undefined ? undefined : Number(parts[2]);
  if (port !== undefined && (port < 1 || port > 65535)) return;
  return port === undefined ? url.hostname : `${url.hostname}:${port}`;
}

function proxyURL(raw: unknown): URL | null {
  if (typeof raw !== "string") return null;
  const url = URL.parse(raw);
  if (!url?.hostname || !protocols.has(url.protocol)) return null;
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash || url.port === "0") return null;
  try {
    // Validate percent encoding without leaking the original value in an error.
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
  } catch {
    return null;
  }
  return url;
}

// Keep invalid proxy values for recognizable hosts so requests to those hosts fail closed.
export function readRoutes(): Map<string, URL | null> {
  const file = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode", "provider-proxy.json");
  const env = process.env.OPENCODE_PROVIDER_PROXY?.trim();
  const source = env ? "OPENCODE_PROVIDER_PROXY" : "provider-proxy.json";
  let raw: string;
  try {
    raw = env || readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw new Error(`[opencode-provider-proxy] Cannot read ${source}`);
  }

  let config: unknown;
  try {
    config = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(`[opencode-provider-proxy] Invalid JSON in ${source}`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`[opencode-provider-proxy] ${source} must contain a host-to-proxy JSON object`);
  }

  const routes = new Map<string, URL | null>();
  for (const [rawHost, value] of Object.entries(config)) {
    const host = hostKey(rawHost);
    if (!host) throw new Error(`[opencode-provider-proxy] Invalid hostname key in ${source}`);
    const proxy = proxyURL(value);
    if (!proxy) console.warn(`[opencode-provider-proxy] Invalid proxy URL for ${host}; matching requests will fail`);
    routes.set(host, proxy);
  }
  return routes;
}

export function makeDebugLog(): (line: string) => void {
  const dir = process.env.OPENCODE_PROVIDER_PROXY_LOG_DIR?.trim();
  return (line) => {
    if (!dir) return;
    try {
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, "opencode-provider-proxy-debug.log"), `[${new Date().toISOString()}] ${line}\n`);
    } catch {
      // Optional diagnostics must never prevent a request.
    }
  };
}
