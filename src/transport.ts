import { lookup } from "node:dns/promises";
// Bun intercepts bare "undici" imports and returns a shim whose fetch ignores dispatchers.
import { Agent, buildConnector, fetch, ProxyAgent, type Dispatcher } from "opencode-proxy-undici";
import { SocksClient } from "socks";

const CONNECT_TIMEOUT = 15_000;

function failureCode(error: unknown): string {
  const cause = (error as { cause?: unknown } | null)?.cause;
  const code = (cause as NodeJS.ErrnoException | undefined)?.code ?? (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && /^[A-Z][A-Z_0-9]{1,60}$/.test(code) ? ` (${code})` : "";
}

function makeDispatcher(proxy: URL): Dispatcher {
  const username = decodeURIComponent(proxy.username);
  const password = decodeURIComponent(proxy.password);
  if (proxy.protocol === "http:" || proxy.protocol === "https:") {
    const token = username || password
      ? `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
      : undefined;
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
            password,
          },
          destination: { host, port: Number(target.port || (target.protocol === "https:" ? 443 : 80)) },
          timeout: CONNECT_TIMEOUT,
        });
        if (target.protocol === "https:") {
          connectTLS({ ...target, hostname, httpSocket: socket }, done);
        } else {
          done(null, socket);
        }
      } catch (error) {
        done(error as Error, null);
      }
    },
  });
}

export function makeTransport(routes: Map<string, URL | null>, log: (line: string) => void) {
  const dispatchers = new Map<string, Dispatcher>();
  let closed = false;

  function proxyFor(url: URL) {
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    const withPort = `${url.hostname}:${port}`;
    return routes.has(withPort) ? routes.get(withPort) : routes.get(url.hostname);
  }

  return {
    matches: (url: URL) => !closed && proxyFor(url) !== undefined,
    async send(url: URL, request: Request, signal: AbortSignal, source: "session" | "fetch"): Promise<Response> {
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
          redirect: request.redirect === "manual" ? "manual" : "error",
        });
        log(`${tag} → ${response.status}`);
        return response as unknown as Response; // Undici exposes the same streaming Web Response API.
      } catch (error) {
        const code = failureCode(error);
        log(`${tag} → failed${code}`);
        signal.throwIfAborted();
        throw new Error(`[opencode-provider-proxy] Proxy request to ${url.host} failed${code}`);
      }
    },
    async close() {
      closed = true;
      await Promise.allSettled(Array.from(dispatchers.values(), (dispatcher) => dispatcher.destroy()));
      dispatchers.clear();
    },
  };
}
