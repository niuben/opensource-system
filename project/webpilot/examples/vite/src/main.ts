import type { PageProbeApi } from "@ninebot/webpilot/probe";

const count = document.querySelector<HTMLElement>('[data-testid="count"]')!;
const increment = document.querySelector<HTMLButtonElement>('[data-testid="increment"]')!;
const fetchDemoData = document.querySelector<HTMLButtonElement>('[data-testid="fetch-demo-data"]')!;
const networkResult = document.querySelector<HTMLElement>('[data-testid="network-result"]')!;
const raiseError = document.querySelector<HTMLButtonElement>('[data-testid="raise-error"]')!;
const pageProbe: PageProbeApi | undefined = window.__PAGE_PROBE__;

increment.addEventListener("click", () => {
  count.textContent = String(Number(count.textContent) + 1);
  pageProbe?.track("demo.count", Number(count.textContent), { kind: "variable" });
});

fetchDemoData.addEventListener("click", async () => {
  try {
    const response = await fetch("/api/demo-data");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json() as { message: string; value: number };
    networkResult.textContent = `${data.message} (${data.value})`;
  } catch (error) {
    networkResult.textContent = `Request failed: ${String(error)}`;
  }
});

raiseError.addEventListener("click", () => {
  queueMicrotask(() => {
    throw new Error("Intentional Page Probe demo error");
  });
});
