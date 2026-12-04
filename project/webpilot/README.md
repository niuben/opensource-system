# WebPilot

**WebPilot — AI 的网页操作副驾：发送指令、观察反馈、验证结果**

WebPilot 是连接 AI 编码助手和本地 Vite 网页的 MCP 工具。AI 提出验证目标，WebPilot 负责观察页面、按步骤点击、检查断言并收集运行证据。它面向本地网页验证，不是完整的浏览器自动化框架。

## 当前支持的能力

- 提供 MCP stdio 服务，包含 `page_observe`、`page_act`、`page_expect` 和 `page_run` 工具。
- 在 `127.0.0.1` 启动本地 WebSocket 收集器，支持端口冲突回退和端口发现。
- Vite 开发服务器插件会在应用模块之前注入浏览器探针。
- 上报 JavaScript 错误、未处理的 Promise rejection、Console 数据、网络响应及失败资源等页面事件。
- 支持点击 `data-testid` 元素、收集语义化页面快照、执行预先注册的文本/可见性断言，并输出三态测试结论。
- 页面快照中的输入框值会脱敏。

## 构建

```sh
npm install
npm run build
```

构建后可生成 npm tarball：

```sh
npm pack
# ninebot-webpilot-0.1.0.tgz
```

本地示例的 OpenCode 和 Vite 配置共用 `.page-probe-token` 中的 token；该文件已加入 Git 忽略规则。`PAGE_PROBE_*` 环境变量和 `__PAGE_PROBE__` 目前仍作为运行时接口名称保留。

运行 Vite 示例：

```sh
npm run demo
```

打开 Vite 地址（通常为 `http://localhost:5173`）。使用 OpenCode 时，它会自动启动 MCP 服务，不要再同时运行 `npm run dev`。

在 OpenCode 中注册 MCP 服务时，将命令指向已安装包中的入口文件：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "webpilot": {
      "type": "local",
      "command": ["node", "/项目绝对路径/node_modules/@ninebot/webpilot/dist/mcp/index.js"],
      "enabled": true,
      "environment": {
        "PAGE_PROBE_TOKEN": "{env:PAGE_PROBE_TOKEN}"
      }
    }
  }
}
```

修改 OpenCode 配置后请重启 OpenCode。Vite 进程与 MCP 服务必须使用相同的 `PAGE_PROBE_TOKEN`。

## 接入 Vite 项目

将构建生成的 tarball 安装为 Vite 项目的开发依赖：

```sh
npm install --save-dev /tarball所在目录/ninebot-webpilot-0.1.0.tgz
```

如果使用本地源码目录，则运行 `npm install --save-dev /源码绝对路径/page-verify`。然后在 `vite.config.ts` 中添加插件：

```ts
import { defineConfig } from "vite";
import pageProbe from "@ninebot/webpilot/vite";

export default defineConfig({
  plugins: [pageProbe()],
});
```

收集器优先使用 `8788` 端口。若端口已被占用，会继续尝试后续 20 个端口，之后再请求系统分配空闲端口。最终端口会写入发现文件（`$TMPDIR/webpilot/collector-<token-hash>.json`，权限为 `0600`），Vite 插件会自动读取。

可通过 MCP 进程的 `PAGE_PROBE_PORT` 或插件选项 `pageProbe({ port })` 指定首选端口；如果端口已占用，双方会采用发现文件中的端口。可通过 MCP 环境变量 `PAGE_PROBE_DISCOVERY_FILE` 或插件选项 `pageProbe({ discoveryFile })` 更改发现文件位置。默认允许 5173 和 4173 端口上的 Vite 页面连接。

## MCP 使用流程

1. 不传 `pageId` 调用 `page_observe`，列出当前连接的页面。
2. 使用 `action: "begin"` 调用 `page_run`，传入 `pageId`、`plannedSteps` 和 `expects`。
3. 对每个计划步骤调用 `page_act`，并传入返回的 `runId` 和 `epoch`。
4. 对每条已注册断言调用 `page_expect`。
5. 使用 `page_observe` 携带 `pageId` 和 `afterSeq`，读取新的页面事件。
6. 使用 `action: "end"` 和 `runId` 调用 `page_run`，获取结论和证据。

断言示例：

```json
{
  "expectId": "cart-total",
  "testId": "cart-total",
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

const webPilot: PageProbeApi | undefined = window.__PAGE_PROBE__;
webPilot?.track("checkout.total", total, { kind: "variable" });
```

React 组件可以在值变化时通过 effect 上报：

```tsx
import { useEffect } from "react";

function Cart({ total }: { total: number }) {
  const webPilot = window.__PAGE_PROBE__;
  useEffect(() => {
    webPilot?.track("cart.total", total, {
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
- 当前支持 `data-testid` 元素、点击、快照、简单文本/可见性断言、受限的网络/Console 采集和显式值上报；不执行任意 JavaScript。
- npm 包名使用 `@ninebot/webpilot`。包仍标记为 `private`，可本地安装 tarball，但不能直接发布到 npm registry。
