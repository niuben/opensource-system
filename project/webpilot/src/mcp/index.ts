import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { PageBridge } from "../collector/bridge.js";
import { missingTokenMessage, resolveToken } from "../shared/config.js";
import type { ProbeExpectation } from "../shared/protocol.js";

const token = resolveToken();
if (!token) {
  process.stderr.write(`${missingTokenMessage()}\n`);
  process.exit(1);
}

const bridge = await PageBridge.start({
  token,
  port: Number(process.env.PAGE_PROBE_PORT ?? 8788),
  discoveryFile: process.env.PAGE_PROBE_DISCOVERY_FILE,
});

const server = new McpServer({ name: "webpilot", version: "0.1.0" });

function result(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data as Record<string, unknown>,
  };
}

function errorResult(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  // Protocol/implementation errors are MCP tool errors; expected page outcomes
  // such as not_found and ambiguous are returned as ordinary structured results.
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

const locatorSchema = z.union([
  z.object({
    by: z.literal("role"),
    role: z.string().min(1).max(100),
    name: z.string().max(200).optional(),
    exact: z.boolean().optional(),
  }),
  z.object({
    by: z.literal("testId"),
    testId: z.string().min(1).max(200),
  }),
]);

const conditionSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("equals"), value: z.union([z.string().max(500), z.boolean()]) }),
  z.object({ op: z.literal("contains"), value: z.string().max(500) }),
]);

const expectationSchema = z.union([
  z.object({
    expectId: z.string().min(1).max(100),
    target: locatorSchema,
    property: z.enum(["text", "visible"]),
    condition: conditionSchema,
  }),
  z.object({
    expectId: z.string().min(1).max(100),
    testId: z.string().min(1).max(200),
    property: z.enum(["text", "visible"]),
    condition: conditionSchema,
  }),
]);

function normalizeExpectation(input: z.infer<typeof expectationSchema>): ProbeExpectation {
  if ("target" in input) return input;
  return {
    expectId: input.expectId,
    target: { by: "testId", testId: input.testId },
    property: input.property,
    condition: input.condition,
  };
}

server.registerTool(
  "page_observe",
  {
    description: "列出已连接的页面，或查看指定页面的快照和运行时事件。可用 afterSeq 增量获取事件，用 waitMs 等待新事件。",
    inputSchema: {
      pageId: z.string().optional(),
      afterSeq: z.number().int().nonnegative().optional(),
      waitMs: z.number().int().min(0).max(10_000).optional(),
    },
  },
  async (args) => {
    try {
      return result(await bridge.observe(args));
    } catch (error) {
      return errorResult(error);
    }
  },
);

server.registerTool(
  "page_act",
  {
    description: "在进行中的验证运行里，按无障碍角色和名称（role + name）或 data-testid 点击唯一且可见的页面元素。stepId 必须已登记在运行计划中；目前仅支持 click 操作。",
    inputSchema: {
      pageId: z.string(),
      runId: z.string(),
      epoch: z.number().int(),
      opId: z.string().optional(),
      stepId: z.string(),
      action: z.union([
        z.object({
          type: z.literal("click"),
          target: locatorSchema,
        }),
        z.object({
          type: z.literal("click"),
          testId: z.string().min(1).max(200),
        }),
      ]),
    },
  },
  async (args) => {
    try {
      const target = "target" in args.action
        ? args.action.target
        : { by: "testId" as const, testId: args.action.testId };
      return result(await bridge.act({
        pageId: args.pageId,
        runId: args.runId,
        epoch: args.epoch,
        stepId: args.stepId,
        opId: args.opId ?? crypto.randomUUID(),
        action: { type: "click", target },
      }));
    } catch (error) {
      return errorResult(error);
    }
  },
);

server.registerTool(
  "page_expect",
  {
    description: "在进行中的验证运行里，检查已预先登记的断言。断言按 role + name 或 data-testid 定位元素，支持检查文本或可见性；断言需在运行开始时登记。",
    inputSchema: {
      pageId: z.string(),
      runId: z.string(),
      epoch: z.number().int(),
      expectId: z.string(),
    },
  },
  async (args) => {
    try {
      return result(await bridge.expect(args));
    } catch (error) {
      return errorResult(error);
    }
  },
);

server.registerTool(
  "page_run",
  {
    description: "开始或结束一次页面验证运行。开始时必须提供计划步骤和预先登记的文本/可见性断言，也可配置控制台与网络采集；结束时返回 pass、fail 或 inconclusive 结论及验证证据。",
    inputSchema: {
      action: z.enum(["begin", "end"]),
      pageId: z.string(),
      runId: z.string().optional(),
      quietMs: z.number().int().min(0).max(10_000).optional(),
      plannedSteps: z.array(z.object({
        stepId: z.string().min(1).max(100),
        description: z.string().max(200),
      })).max(50).optional(),
      expects: z.array(expectationSchema).max(10).optional(),
      capture: z.object({
        consoleLevels: z.array(z.enum(["log", "info", "warn", "error", "debug", "trace"])).max(6).optional(),
        network: z.object({
          enabled: z.boolean().optional(),
          bodyPaths: z.array(z.string().min(1).max(200)).max(20).optional(),
          maxBodyBytes: z.number().int().min(0).max(8_192).optional(),
        }).optional(),
      }).optional(),
    },
  },
  async (args) => {
    try {
      if (args.action === "begin") {
        return result(await bridge.beginRun({
          pageId: args.pageId,
          quietMs: args.quietMs ?? 800,
          plannedSteps: args.plannedSteps ?? [],
          expects: (args.expects ?? []).map(normalizeExpectation),
          capture: {
            consoleLevels: args.capture?.consoleLevels ?? ["warn", "error"],
            network: {
              enabled: args.capture?.network?.enabled ?? true,
              bodyPaths: args.capture?.network?.bodyPaths ?? [],
              maxBodyBytes: args.capture?.network?.maxBodyBytes ?? 4_096,
            },
          },
        }));
      }
      if (!args.runId) return result({ ok: false, reason: "missing_run_id" });
      return result(await bridge.endRun({ pageId: args.pageId, runId: args.runId }));
    } catch (error) {
      return errorResult(error);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
process.stderr.write(
  `WebPilot MCP server ready; WebSocket listening on 127.0.0.1:${bridge.port}\n`,
);

async function shutdown() {
  await server.close();
  await bridge.close();
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
