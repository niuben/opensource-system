---
name: webpilot
description: Use when the user asks to test, verify, inspect, or interact with a local Vite web page; asks to click a UI control, check visible text or state, reproduce a browser issue, collect runtime/console/network evidence, or explicitly asks to use WebPilot MCP. Chinese triggers include “测试下页面”, “验证这个网页”, “点一下按钮”, “把数字加1”, and “用 WebPilot 测试”. Do not trigger for general questions about WebPilot or frontend code when no live page action is requested.
---

# WebPilot 页面测试

当用户意图是验证或操作正在运行的本地网页时，直接使用 WebPilot MCP 工具，不要只给出手工测试步骤。

## 测试步骤

1. 调用 `webpilot_page_observe`（不带 `pageId`）列出已连接页面。根据当前项目、页面标题和 URL 选择目标页面；若多个页面都可能符合，先观察快照，仍无法区分时再询问用户。
2. 调用 `webpilot_page_observe`（带 `pageId`）查看页面快照。优先使用快照中的 `role` 和 `name` 定位元素，不要猜测未观察到的标识；只有页面已有 `data-testid` 时才使用 testId。
3. 执行交互前调用 `webpilot_page_run` 的 `begin`，登记步骤和可观察的预期结果。用户明确了目标时，将目标转成断言；目标不明确时先观察页面，并选择直接、无歧义的页面状态作为验证依据。
4. 对登记的步骤调用 `webpilot_page_act`，传入返回的 `runId`、`epoch`、对应 `stepId`，并使用当前支持的 `click` 操作；`target` 优先写成 `{ "by": "role", "role": "button", "name": "按钮文本" }`。
5. 调用 `webpilot_page_expect` 检查预先登记的断言；需要时调用 `webpilot_page_observe` 增量读取 Console、网络和运行时事件。
6. 调用 `webpilot_page_run` 的 `end` 获取最终 verdict 和 evidence。根据实际结果如实报告 `pass`、`fail` 或 `inconclusive`。

## 意图映射

- “把数字加 1”“点一下加号”：查看计数值和可用按钮，点击对应控件，并断言计数按要求变化。
- “打开设置并确认标题显示”：点击打开设置的控件，并为标题登记可见性或文本断言。
- “测试这个页面”“看看修改生效没有”：检查当前连接页面并实际验证用户提到的行为，不要只回答测试方案。
- 仅询问 WebPilot 原理、配置或代码写法时，不启动页面操作。

## 边界

- 面向接入 WebPilot 插件的本地 Vite 开发页面；页面未连接时，说明需要启动该项目的 Vite 开发服务器和插件。
- 通过无障碍 `role` + `name` 定位元素，也兼容 `data-testid`；目前只支持点击，不执行任意 JavaScript，也不承诺完整浏览器自动化能力。
- 普通 `console.log` 和成功网络响应不应单独判定失败；以最终 verdict 和实际错误事件为准。
- 用户要求测试现有页面时，先使用 MCP 操作页面，不要擅自新增演示控件或修改页面来代替操作。
