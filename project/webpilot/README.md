# WebPilot

**WebPilot — AI 的网页操作副驾：发送指令、观察反馈、验证结果**

WebPilot 是连接 AI 编码助手和本地 Vite 网页的 MCP 工具。AI 提出验证目标，WebPilot 负责观察页面、按步骤点击、检查断言并收集运行证据。它面向本地网页验证，不是完整的浏览器自动化框架。

## 当前支持的能力

- 提供 MCP stdio 服务，包含 `page_observe`、`page_act`、`page_expect` 和 `page_run` 工具。
- 在 `127.0.0.1` 启动本地 WebSocket 收集器，支持端口冲突回退和端口发现。
- Vite 开发服务器插件会在应用模块之前注入浏览器探针。
- 上报 JavaScript 错误、未处理的 Promise rejection、Console 数据、网络响应及失败资源等页面事件。
- 支持按无障碍 `role` + `name`（兼容 `data-testid`）点击元素、收集语义化页面快照、执行预先注册的文本/可见性断言，并输出三态测试结论。
- 页面快照中的输入框值会脱敏。

## 构建

```sh
npm install
npm run build
```

需要本地打包时可生成 npm tarball：

```sh
npm pack
# ninebot-webpilot-0.0.5-beta.1.tgz
```

`PAGE_PROBE_*` 环境变量和 `__PAGE_PROBE__` 目前仍作为运行时接口名称保留。

WebPilot 使用独立配置文件 `~/.config/webpilot/config.json`（遵循 `XDG_CONFIG_HOME`），与 OpenCode 解耦。文件权限应限制为仅当前用户可读：

```json
{
  "token": "替换为随机生成的共享 token"
}
```

MCP 服务和 Vite 插件按以下顺序解析 token：显式传入的 `token` 选项 → `WEBPILOT_TOKEN` 环境变量 → WebPilot 配置文件。可通过 `WEBPILOT_CONFIG` 环境变量指定其他配置文件路径。

运行 Vite 示例：

```sh
npm run demo
```

打开 Vite 地址（通常为 `http://localhost:5173`）。使用 OpenCode 时，它会自动启动 MCP 服务，不要再同时运行 `npm run dev`。

如果当前机器已经在 OpenCode 全局配置中启用了 WebPilot MCP，则新项目无需重复注册 MCP 服务；MCP 与 Vite 插件会读取同一个 WebPilot 配置文件。如果要为项目单独注册 MCP，命令可指向项目里的安装包入口：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "webpilot": {
      "type": "local",
      "command": ["node", "/项目绝对路径/node_modules/@ninebot/webpilot/dist/mcp/index.js"],
      "enabled": true
    }
  }
}
```

修改 OpenCode 配置后请重启 OpenCode。MCP 服务不是 OpenCode 专属的，任何支持 stdio MCP 的客户端都可以按相同命令启动。

## 接入其他 Vite 项目

从 Ninebot npm registry 安装已发布版本：

```sh
npm install --save-dev @ninebot/webpilot@0.0.5-beta.1 --registry=https://npm.ninebot.com
```

在 `vite.config.ts` 中直接添加插件即可，插件会自动读取 WebPilot 配置文件；如需覆盖，可显式传入 `token`：

```ts
import { defineConfig } from "vite";
import webPilot from "@ninebot/webpilot/vite";

export default defineConfig({
  plugins: [webPilot()],
});
```

启动 Vite 开发服务器并在 MCP 客户端中打开该项目。WebPilot 只注入 Vite 开发服务器（`serve` 模式），页面连接后就可以使用 `page_observe`、`page_run` 等工具。

### 端口如何分配

WebPilot 的 WebSocket 收集器默认优先使用 `8788`，**它不是固定端口**。如果被占用，MCP 服务会尝试后续 20 个端口，之后回退到系统分配的空闲端口。实际端口写入 `$TMPDIR/webpilot/collector-<token-hash>.json`（权限 `0600`）；Vite 插件根据共享 token 自动读取，所以通常不需要在项目里指定端口。

Vite 自己的 HTTP 端口（通常是 `5173`）与 WebPilot 收集器端口相互独立。需要指定首选端口时，可同时配置 MCP 进程的 `PAGE_PROBE_PORT` 和插件的 `webPilot({ port })`；发生冲突时仍会通过发现文件协调实际端口。发现文件位置可通过 MCP 环境变量 `PAGE_PROBE_DISCOVERY_FILE` 或插件选项 `discoveryFile` 修改。

## MCP 使用流程

1. 不传 `pageId` 调用 `page_observe`，列出当前连接的页面。
2. 使用 `action: "begin"` 调用 `page_run`，传入 `pageId`、`plannedSteps` 和 `expects`。
3. 对每个计划步骤调用 `page_act`，并传入返回的 `runId`、`epoch` 和目标 locator。
4. 对每条已注册断言调用 `page_expect`。
5. 使用 `page_observe` 携带 `pageId` 和 `afterSeq`，读取新的页面事件。
6. 使用 `action: "end"` 和 `runId` 调用 `page_run`，获取结论和证据。

点击目标优先使用无障碍角色和名称，无需修改业务代码：

```json
{
  "type": "click",
  "target": { "by": "role", "role": "button", "name": "立即创建" }
}
```

`name` 默认做不区分大小写的包含匹配，设置 `exact: true` 时要求完全一致。已有 `data-testid` 时也可使用 `{ "by": "testId", "testId": "..." }`。

断言示例：

```json
{
  "expectId": "cart-total",
  "target": { "by": "role", "role": "status", "name": "购物车合计" },
  "property": "text",
  "condition": { "op": "equals", "value": "$10.00" }
}
```

### 页面数据采集

可在 `page_run` 的 `capture` 参数中配置本次运行的数据采集。默认采集 `warn`/`error` Console 调用和网络响应摘要。响应 body 默认关闭，需按 URL 路径显式允许：

```json
{
  "capture": {
    "consoleLevels": ["log", "warn", "error"],
    "network": {
      "enabled": true,
      "bodyPaths": ["/api/orders", "/api/cart"],
      "maxBodyBytes": 4096
    }
  }
}
```

网络事件包含请求方法、状态码、内容类型、响应大小和耗时。允许路径下的同源 JSON/text 响应 body 会作为独立的 `network.response.body` 事件上报。`maxBodyBytes` 最大为 8 KiB，默认是 4 KiB；`bodyPaths` 为空时不采集响应 body。不采集请求头或请求 body。

Console 支持 `log`、`info`、`warn`、`error`、`debug` 和 `trace`，默认级别是 `warn` 与 `error`。Console 数据和显式上报的值会在采集时序列化、限制大小，并对 `token`、`password`、`authorization` 等敏感字段脱敏。普通 Console 和成功网络响应会进入观察结果和证据，但不会单独导致测试失败。

浏览器探针无法可靠地自动读取任意函数局部变量或 React Hook 内部状态。请通过注入的 API 显式上报验证需要的数据：

```ts
import type { PageProbeApi } from "@ninebot/webpilot/probe";

const getWebPilot = (): PageProbeApi | undefined => window.__PAGE_PROBE__;
getWebPilot()?.track("checkout.total", total, { kind: "variable" });
```

React 组件可以在值变化时通过 effect 上报：

```tsx
import { useEffect } from "react";

function Cart({ total }: { total: number }) {
  useEffect(() => {
    window.__PAGE_PROBE__?.track("cart.total", total, {
      kind: "hook",
      component: "Cart",
    });
  }, [total]);
  return null;
}
```

上报值以 `probe.value` 事件返回，相同值会去重。`page_observe` 每次最多返回 50 条事件或 64 KiB；若 `truncated` 为 `true`，将返回的 `nextSeq` 作为下一次请求的 `afterSeq` 继续读取。与本次运行关联的事件也会进入最终证据，但证据有总大小限制。

## 安全与适用范围

- 收集器仅监听 loopback 地址，并校验浏览器 `Origin` 和共享 token。
- 面向本地 Vite 开发页面；远程部署页面需要单独设计安全连接方式。
- 当前支持按 `role` + `name` 或 `data-testid` 定位元素、点击、快照、简单文本/可见性断言、受限的网络/Console 采集和显式值上报；不执行任意 JavaScript。
- npm 包名使用 `@ninebot/webpilot`。包仍标记为 `private`，可本地安装 tarball，但不能直接发布到 npm registry。
