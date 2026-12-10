# opencode-provider-proxy

[English](./README.md)

按目标主机名为 [OpenCode](https://opencode.ai) 的 AI provider HTTP 请求选择 SOCKS 或 HTTP CONNECT 代理。代理仅在 OpenCode 服务端生效。本插件的 2.x 版本使用 OpenCode V2 插件 API，已在 **OpenCode 2.5.1** 上测试。OpenCode V1 请继续使用原版插件。

## 安装

如果使用本地仓库，先在仓库中运行 `npm ci`，再把**仓库目录**加入全局或项目的 `opencode.json(c)`：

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

若从 GitHub fork 安装，可把本地路径换成 `github:YOUR-GITHUB-USER/opencode-provider-proxy#COMMIT_SHA`，OpenCode 会安装插件及其运行依赖。替换上一版插件的配置项，保留其他插件。在 TUI 中运行 `/reload`，并用 `opencode plugin list` 查看插件状态。

`transport: "http"` 让请求走 HTTP 流式传输（SSE）。插件识别到 OpenAI 端点有代理配置时也会默认选择 HTTP，但显式 provider 配置可覆盖它。如果配置了其他使用 WebSocket 的 provider，也需对该 provider 设置 `transport: "http"`。

## 配置

沿用原来的 `{ "主机名": "代理URL" }` 格式。将代理映射写入 `~/.config/opencode/provider-proxy.json`（如果设置了 `$XDG_CONFIG_HOME`，则使用 `$XDG_CONFIG_HOME/opencode/`）。也可通过 OpenCode **服务端进程**的 `OPENCODE_PROVIDER_PROXY` 环境变量传入 JSON，环境变量优先。

```json
{
  "api.openai.com": "socks5h://127.0.0.1:1080",
  "auth.openai.com": "socks5h://127.0.0.1:1080",
  "chatgpt.com": "socks5h://127.0.0.1:1080"
}
```

API key 只需 `api.openai.com`。使用 **Sign in with ChatGPT** 时，`auth.openai.com` 用于服务端获取和刷新令牌；`chatgpt.com` 是旧版 Codex 登录所用的模型端点。浏览器内的登录页面仍使用浏览器自己的网络设置。

主机名精确匹配，忽略字母大小写。带端口的键优先于仅主机名的键。修改代理文件后可运行 `/reload`。文件和环境变量在插件初始化时读取；在终端里设置变量不会改变已经运行的后台服务的环境。

| 协议 | 行为 |
| --- | --- |
| `http`、`https` | HTTP CONNECT，可选 Basic 代理认证 |
| `socks5`、`socks5h`、`socks` | SOCKS5；`socks5` 本地解析 DNS，后两者由代理解析 |
| `socks4`、`socks4a` | SOCKS4（本地 IPv4 DNS）或 SOCKS4a（代理 DNS） |

认证信息可写入代理 URL，例如 `http://username:password@proxy.example.com:3128`。特殊字符需做 URL 编码（如 `@` → `%40`）。

## 工作原理和诊断

V2 HTTP hook 转发已构建好的请求，保留 provider 认证、请求体和流式响应。全局 `fetch` 拦截器额外覆盖直接调用该函数的服务端请求，例如 OpenAI 服务端令牌交换。浏览器、子进程、WebSocket 及已提前绑定其他 HTTP transport 的后台请求不在覆盖范围内。

未匹配的请求沿用 OpenCode 的默认传输。代理出错时不会直连重试，也不会自动跟随重定向。设置 `OPENCODE_PROVIDER_PROXY_LOG_DIR` 可开启日志 `opencode-provider-proxy-debug.log`；其中只记录路由活动、目标主机和状态，不记录凭证、请求或响应正文。

## 开发

```sh
npm ci
npm run typecheck
npm test
```

先将 `OPENCODE_BIN` 设为本地 OpenCode V2 可执行文件的绝对路径，可同时运行端到端测试。该测试需要 `openssl`（也可通过 `OPENSSL_BIN` 指定路径）生成临时 TLS 证书，并使用临时配置、两个本地代理和模拟 OpenAI 端点，无须真实账号。提交代码前运行 `npm run build` 并包含更新后的 `dist/index.js`。

## 许可证

MIT
