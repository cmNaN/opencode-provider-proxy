import type { makeTransport } from "./transport.js";

type Transport = ReturnType<typeof makeTransport>;
type Fetch = typeof globalThis.fetch;
type FetchArguments = Parameters<Fetch>;

const registrationKey = Symbol.for("opencode-provider-proxy.fetch-fallback");
const runtime = globalThis as typeof globalThis & {
  [registrationKey]?: {
    original: Fetch;
    wrapped: Fetch;
    transports: Set<Transport>;
  };
};

export function registerFetchFallback(transport: Transport): () => void {
  // OpenCode can load this plugin in multiple locations or reload its module while the server is alive.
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
  const transports = new Set<Transport>();
  // Keep runtime-specific fetch properties (e.g. Bun's preconnect) available.
  const wrapped = new Proxy(original, {
    apply(target, receiver, args: FetchArguments) {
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
        // Node requires duplex for caller-provided ReadableStreams; Bun accepts this field too.
        const request = new Request(input, { duplex: "half", ...options } as RequestInit);
        const explicit = init as (RequestInit & { proxy?: unknown; dispatcher?: unknown; tls?: unknown }) | undefined;
        if (explicit?.proxy !== undefined || explicit?.dispatcher !== undefined || explicit?.tls !== undefined) {
          throw new Error(`[opencode-provider-proxy] Explicit fetch proxy/dispatcher/TLS options conflict for ${url.host}`);
        }
        return transport.send(url, request, request.signal, "fetch");
      })();
    },
  });
  globalThis.fetch = wrapped;
  return { original, wrapped, transports };
}
