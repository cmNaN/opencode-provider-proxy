# opencode-provider-proxy

[中文文档](./README_ZH.md)

An [OpenCode](https://opencode.ai) plugin that routes AI provider API requests through a proxy, matched **by hostname**. Useful when some provider endpoints (e.g. `api.githubcopilot.com`) are only reachable through a corporate / regional proxy, while everything else should go direct.

The plugin runs on **OpenCode CLI 2.4.6**. It forwards the headers OpenCode puts on each model request, including API keys and dynamic bearer tokens.

## Install locally

This checkout includes the compiled server plugin in `dist/index.js`. To rebuild it after editing the source, run:

```bash
bun install --frozen-lockfile
bun run --bun bundle
```

Add the absolute path to your checkout to `plugins` in `~/.config/opencode/opencode.json`:

```json
{
  "plugins": ["file:///absolute/path/to/opencode-provider-proxy"]
}
```

Create the proxy configuration below and run `opencode run --standalone --print-logs -m provider/model "Hello"` to verify plugin loading and routing. When using the background server, run `opencode service restart` after rebuilding. Environment variables must be available to the server process.

## Configuration

The plugin reads its host → proxy map from (in order of precedence):

1. The `OPENCODE_PROVIDER_PROXY` environment variable (a JSON string), or
2. `~/.config/opencode/provider-proxy.json` (XDG-aware: honors `$XDG_CONFIG_HOME`).

The schema is a flat `{ "hostname": "proxyUrl" }` object. **Keys are hostnames**, values are proxy URLs:

```json
{
  "api.githubcopilot.com": "http://user:pass@proxy.example.com:63128",
  "api.deepseek.com": "socks5://127.0.0.1:1080"
}
```

A request is proxied when its **host** matches a configured key (exact host match). Every other request follows OpenCode’s normal routing. The config is read once at startup, so **restart OpenCode after changing it**.

Equivalent environment-variable form:

```bash
export OPENCODE_PROVIDER_PROXY='{"api.githubcopilot.com":"http://user:pass@proxy.example.com:63128"}'
```

### Authentication

Embed proxy credentials directly in the proxy URL:

```
http://username:password@proxy.example.com:63128
socks5://username:password@127.0.0.1:1080
```

URL-encode special characters in the username/password (e.g. `@` → `%40`, `:` → `%3A`).

### Supported proxy types

| Scheme | Description |
| --- | --- |
| `http` / `https` | HTTP `CONNECT` tunneling proxy |
| `socks5` / `socks5h` | SOCKS5 (with `socks5h` resolving DNS at the proxy) |
| `socks4` / `socks4a` | SOCKS4 / SOCKS4a |
| `socks` | Alias for SOCKS5 |

### Optional debug logging

Logging is **off by default**. To enable it, set `OPENCODE_PROVIDER_PROXY_LOG_DIR` to a directory; the plugin creates it (recursively) and writes `<dir>/opencode-provider-proxy-debug.log`. Unset or empty → no log file is written. Each entry records the request kind, hostname, whether an `Authorization` header is present, and the status or failure. Proxy credentials and request contents are omitted.

```bash
export OPENCODE_PROVIDER_PROXY_LOG_DIR="$HOME/.cache/opencode-provider-proxy"
```

## How it works

The server plugin handles model requests in OpenCode's `http.request` session hook. A per-port entry takes precedence over the corresponding hostname. Unmatched requests follow OpenCode's normal routing. A matched request that fails to reach its proxy reports an error. Redirects are returned to OpenCode without an automatic follow by the plugin.

HTTP and HTTPS proxies use Bun's native `fetch`. SOCKS proxies use `socks-proxy-agent` with a streamed response body. The hook covers model HTTP traffic, including the requests OpenCode makes for session titles and compaction. Provider sign-in, model discovery, and WebSocket traffic use separate paths.

## License

MIT
