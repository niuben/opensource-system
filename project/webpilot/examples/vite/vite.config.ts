import { defineConfig, type Plugin } from "vite";
import webPilot from "../../dist/vite/plugin.js";

const demoApi: Plugin = {
  name: "webpilot-demo-api",
  configureServer(server) {
    server.middlewares.use("/api/demo-data", (request, response) => {
      if (request.method !== "GET") {
        response.statusCode = 405;
        response.end();
        return;
      }
      response.setHeader("Content-Type", "application/json; charset=utf-8");
      response.end(JSON.stringify({ message: "Demo API response", value: 42 }));
    });
  },
};

export default defineConfig({
  plugins: [webPilot(), demoApi],
});
