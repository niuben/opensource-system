import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { missingTokenMessage, resolveToken } from "../shared/config.js";
import { resolveCollectorPort } from "../shared/discovery.js";

const virtualModuleId = "virtual:webpilot-client";
const resolvedVirtualModuleId = `\0${virtualModuleId}`;
const clientEntry = fileURLToPath(new URL("../probe/client.js", import.meta.url));

export type WebPilotViteOptions = {
  wsUrl?: string;
  token?: string;
  port?: number;
  host?: string;
  discoveryFile?: string;
  enabled?: boolean;
};

export function webPilot(options: WebPilotViteOptions = {}): Plugin {
  const enabled = options.enabled ?? true;
  const token = resolveToken({ token: options.token });
  const host = options.host ?? "127.0.0.1";

  return {
    name: "webpilot",
    enforce: "pre",
    configResolved(config) {
      if (enabled && config.command === "serve" && !token) {
        throw new Error(missingTokenMessage());
      }
    },
    resolveId(id) {
      if (id === virtualModuleId) return resolvedVirtualModuleId;
    },
    load(id) {
      if (id !== resolvedVirtualModuleId) return;
      return `import ${JSON.stringify(clientEntry)};`;
    },
    async transformIndexHtml() {
      if (!enabled) return;
      const wsUrl = options.wsUrl ?? await resolveWebSocketUrl({
        token: token ?? "",
        host,
        port: options.port,
        discoveryFile: options.discoveryFile,
      });
      return [{
        tag: "script",
        attrs: { type: "module" },
        children: `
          window.__PAGE_PROBE_CONFIG__ = {
            wsUrl: ${JSON.stringify(wsUrl)},
            token: ${JSON.stringify(token ?? "")}
          };
          await import("/@id/__x00__virtual:webpilot-client");
        `,
        injectTo: "head-prepend",
      }];
    },
    apply: "serve",
  };
}

async function resolveWebSocketUrl(options: {
  token: string;
  host: string;
  port?: number;
  discoveryFile?: string;
}) {
  const port = await resolveCollectorPort(options);
  return `ws://${options.host}:${port}`;
}

export default webPilot;
