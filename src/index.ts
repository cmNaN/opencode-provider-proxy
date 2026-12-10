import { Plugin } from "@opencode/plugin/effect";
import { Effect } from "effect";
import { makeDebugLog, readRoutes } from "./config.js";
import { registerFetchFallback } from "./fetch-fallback.js";
import { makeTransport } from "./transport.js";

export default Plugin.define({
  id: "opencode-provider-proxy",
  effect: (ctx) =>
    Effect.gen(function* () {
      const routes = readRoutes();
      if (routes.size === 0) return;

      const log = makeDebugLog();
      const transport = makeTransport(routes, log);
      yield* Effect.addFinalizer(() => Effect.promise(transport.close));

      // The native HTTP hook sees the final request, including headers from the provider's auth.
      // Supplying a response keeps OpenCode's response hooks and streaming parser in the loop.
      yield* ctx.session.hook("http.request", (event) => {
        const url = new URL(event.request.url);
        if (event.response || !transport.matches(url)) return Effect.void;
        return Effect.promise(async (signal) => {
          try {
            const requestSignal = AbortSignal.any([signal, event.request.signal]);
            event.response = await transport.send(url, event.request, requestSignal, "session");
          } catch (error) {
            // Report the proxy error through the regular provider error path without retrying direct.
            event.response = Response.json(
              { error: { message: (error as Error).message } },
              { status: 502 },
            );
          }
        });
      });

      // OpenAI can default to WebSocket. Route it into the HTTP hook for the configured
      // endpoint; explicit OpenCode config is applied after provider plugins.
      yield* ctx.provider.transform((editor) => {
        const info = editor.get("openai")?.provider;
        if (!info) return;
        const baseURL = info.settings?.baseURL;
        const endpoints = typeof baseURL === "string"
          ? [baseURL]
          : ["https://api.openai.com", "https://chatgpt.com"];
        if (!endpoints.some((endpoint) => {
          const url = URL.parse(endpoint);
          return url && transport.matches(url);
        })) return;

        editor.update("openai", (provider) => {
          provider.settings = { ...provider.settings, transport: "http" };
        });
      });

      // Server-side OAuth and some SDKs also call global fetch outside the session hook.
      const disposeFetchFallback = registerFetchFallback(transport);
      yield* Effect.addFinalizer(() => Effect.sync(disposeFetchFallback));
      log(`loaded ${routes.size} host mapping(s)`);
    }),
});
