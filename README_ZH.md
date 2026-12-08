# opencode-provider-proxy

[English](./README.md)

一个 [OpenCode](https://opencode.ai) 插件，按**域名（host）**把 AI provider 的 API 请求路由到代理。适用于部分 provider 端点（如 `api.githubcopilot.com`）只能通过公司 / 区域代理访问，而其余流量需要直连的场景。

插件在 **OpenCode CLI 2.4.6** 上运行，并转发 OpenCode 给模型请求设置的请求头，包括 API 密钥和动态 Bearer token。

## 本地安装

本地项目已包含编译好的服务端插件 `dist/index.js`。修改源码后可用 Bun 重新构建：

```bash
bun install --frozen-lockfile
bun run --bun bundle
```

在 `~/.config/opencode/opencode.json` 的 `plugins` 中加入本地项目的绝对路径：

```json
{
  "plugins": ["file:///absolute/path/to/opencode-provider-proxy"]
}
```

按下文配置代理，然后用 `opencode run --standalone --print-logs -m provider/model "Hello"` 验证插件加载和代理路由。使用后台服务时，重新构建后运行 `opencode service restart`。环境变量需要对服务端进程可见。

## 配置

插件按以下优先级读取 host → 代理 的映射：

1. 环境变量 `OPENCODE_PROVIDER_PROXY`（JSON 字符串），或
2. `~/.config/opencode/provider-proxy.json`（遵循 XDG：会读取 `$XDG_CONFIG_HOME`）。

schema 是扁平的 `{ "域名": "代理URL" }` 对象，**key 为域名**，value 为代理 URL：

```json
{
  "api.githubcopilot.com": "http://user:pass@proxy.example.com:18080",
  "api.deepseek.com": "socks5://127.0.0.1:1080"
}
```

当请求的 **host** 命中某个配置 key（精确匹配）时走代理；其余请求遵循 OpenCode 的默认路由。配置仅在启动时读取一次，**修改后需重启 OpenCode**。

等价的环境变量写法：

```bash
export OPENCODE_PROVIDER_PROXY='{"api.githubcopilot.com":"http://user:pass@proxy.example.com:18080"}'
```

### 认证

直接把代理凭证写进代理 URL：

```
http://username:password@proxy.example.com:18080
socks5://username:password@127.0.0.1:1080
```

用户名 / 密码中的特殊字符需做 URL 编码（如 `@` → `%40`，`:` → `%3A`）。

### 支持的代理类型

| 协议 | 说明 |
| --- | --- |
| `http` / `https` | HTTP `CONNECT` 隧道代理 |
| `socks5` / `socks5h` | SOCKS5（`socks5h` 由代理端解析 DNS） |
| `socks4` / `socks4a` | SOCKS4 / SOCKS4a |
| `socks` | SOCKS5 别名 |

### 可选的调试日志

日志**默认关闭**。把 `OPENCODE_PROVIDER_PROXY_LOG_DIR` 设为某个目录即可开启：插件会（递归）创建该目录并写入 `<dir>/opencode-provider-proxy-debug.log`。未设置或为空 → 不写任何日志文件。日志记录请求类型、主机名、是否包含 `Authorization` 请求头，以及响应状态或失败。代理凭证和请求内容不会写入日志。

```bash
export OPENCODE_PROVIDER_PROXY_LOG_DIR="$HOME/.cache/opencode-provider-proxy"
```

## 工作原理

服务端插件通过 OpenCode 的 `http.request` 会话钩子处理模型请求。带端口的规则优先于同一主机名的规则。未匹配的请求遵循 OpenCode 的默认路由。匹配的请求如果无法连接代理，将返回错误。插件把重定向响应交给 OpenCode，且不会自动跟随。

HTTP 和 HTTPS 代理使用 Bun 原生 `fetch`。SOCKS 代理使用 `socks-proxy-agent` 流式返回响应。该钩子涵盖模型 HTTP 请求，包括会话标题和上下文压缩请求。服务商登录、模型发现和 WebSocket 流量使用独立路径。

## 许可证

MIT
