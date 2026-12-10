# opencode-provider-proxy

[中文文档](./README_ZH.md)

Route selected AI provider hosts through a SOCKS or HTTP CONNECT proxy inside [OpenCode](https://opencode.ai), without changing your system proxy or VPN. Version 2 of this plugin uses the OpenCode V2 server plugin API and was tested with **OpenCode 2.5.1**. OpenCode V1 requires the original plugin.

## Install

For a local checkout, run `npm ci` in the repository. The built `dist/index.js` is committed, so rebuilding is needed only after modifying the source. Add the **repository directory** to `plugins` in your global or project `opencode.json(c)`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["C:/path/to/opencode-provider-proxy"],
  "providers": {
    "openai": {
      "settings": { "transport": "http" }
    }
  }
}
```

For a fork on GitHub, replace the local path with `github:YOUR-GITHUB-USER/opencode-provider-proxy#COMMIT_SHA`. OpenCode installs the package and its transport dependencies. Replace any previous V1 entry for this plugin; leave other plugin entries in place. Use `/reload` in the TUI and check `opencode plugin list` for `opencode-provider-proxy`.

The transport setting keeps OpenAI on HTTP (with SSE streaming), including when OpenCode would otherwise select WebSocket. The plugin also selects HTTP for the built-in OpenAI provider when it recognizes a mapped endpoint. Explicit provider configuration can override that default. If another provider you map uses WebSockets, configure `settings.transport: "http"` for it too.

## Configure a proxy

The same `{ "host": "proxyUrl" }` map as V1 is supported. Set `OPENCODE_PROVIDER_PROXY` to a JSON object in the **OpenCode server process's** environment, or write `provider-proxy.json` in `~/.config/opencode/` (`$XDG_CONFIG_HOME/opencode/` if set). The environment variable takes precedence. Run `opencode debug paths config` to locate the config directory.

For OpenAI with an API key:

```json
{
  "api.openai.com": "socks5h://127.0.0.1:1080"
}
```

The port is your existing local SOCKS proxy's listening port. For **Sign in with ChatGPT**, keep `api.openai.com` and add `auth.openai.com` for server-side token exchanges. If you use either **legacy Codex** sign-in, also add `chatgpt.com` for its model endpoint:

```json
{
  "api.openai.com": "socks5h://127.0.0.1:1080",
  "auth.openai.com": "socks5h://127.0.0.1:1080",
  "chatgpt.com": "socks5h://127.0.0.1:1080"
}
```

The login page opens in your browser and uses the browser's network settings. Temporary standalone verification in PowerShell:

```powershell
$env:OPENCODE_PROVIDER_PROXY = '{"api.openai.com":"socks5h://127.0.0.1:1080"}'
opencode --standalone
```

Use `/reload` after editing the proxy file. The file and environment are read when the plugin is initialized; setting a variable in a terminal does not change the environment of an already running background server.

Host matches are exact and case-insensitive. A key with a port takes precedence over a hostname-only key. To add other providers, use their actual API hostname, such as `api.deepseek.com` or the Copilot API hostname for your account.

| Proxy scheme | Behavior |
| --- | --- |
| `http`, `https` | HTTP CONNECT, optionally with Basic proxy authentication |
| `socks5`, `socks5h`, `socks` | SOCKS5; `socks5` resolves locally, `socks5h` and `socks` resolve at the proxy |
| `socks4`, `socks4a` | SOCKS4 with local IPv4 DNS, or SOCKS4a with proxy DNS |

Use `http://username:password@proxy.example.com:3128` or `socks5h://username:password@127.0.0.1:1080` for authenticated proxies. URL-encode special characters in credentials, for example `@` as `%40`.

### Coverage and diagnostics

The V2 session HTTP hook sends the finished request through the selected proxy with its original method, headers, body and provider credentials. It returns the streaming response to OpenCode. A narrow `fetch` interceptor additionally covers requests that call the server's global `fetch`, including OpenAI's server-side token exchanges. HTTP clients that hold an earlier transport reference (some background discovery), provider subprocesses, browser traffic and WebSockets are outside this coverage.

Unmatched requests keep OpenCode's normal transport. A failed proxy request doesn't retry directly, and the proxy transport doesn't follow redirects. Set `OPENCODE_PROVIDER_PROXY_LOG_DIR` to write `opencode-provider-proxy-debug.log` there. It records route activity, target hosts and status, without URLs containing paths/query strings, credentials, or request and response bodies.

## Develop

```sh
npm ci
npm run typecheck
npm test
```

To include the local end-to-end OpenCode test, set `OPENCODE_BIN` to the absolute path of an OpenCode V2 executable before running `npm test`. This test also needs `openssl` on `PATH` or an explicit `OPENSSL_BIN` to generate a temporary TLS certificate. It uses a temporary profile, two local proxies, a mock OpenAI server, and no real account. Run `npm run build` and include the updated `dist/index.js` when contributing changes.

## License

MIT
