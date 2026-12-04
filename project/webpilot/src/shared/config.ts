import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type WebPilotConfig = {
  token?: string;
};

export function configFilePath(override?: string) {
  if (override) return override;
  const configHome = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(configHome, "webpilot", "config.json");
}

export function readConfigFile(override?: string): WebPilotConfig | undefined {
  try {
    const parsed = JSON.parse(readFileSync(configFilePath(override), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const token = (parsed as Record<string, unknown>).token;
    return typeof token === "string" && token.trim() ? { token: token.trim() } : {};
  } catch {
    return undefined;
  }
}

export function resolveToken(options: {
  token?: string;
  configFile?: string;
  env?: NodeJS.ProcessEnv;
} = {}) {
  if (options.token) return options.token.trim();
  const env = options.env ?? process.env;
  const fromEnv = env.WEBPILOT_TOKEN;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  return readConfigFile(options.configFile)?.token;
}

export function missingTokenMessage(configFile = configFilePath()) {
  return [
    "WebPilot: 未找到页面认证 token。",
    `请创建配置文件 ${configFile}，内容示例：`,
    '{ "token": "请替换为随机生成的共享 token" }',
    "或将 WEBPILOT_TOKEN 环境变量传给 WebPilot MCP 和 Vite 插件。",
  ].join("\n");
}
