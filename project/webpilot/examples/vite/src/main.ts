import type { PageProbeApi } from "@ninebot/webpilot/probe";

const count = document.querySelector<HTMLElement>('[data-testid="count"]')!;
const increment = document.querySelector<HTMLButtonElement>('[data-testid="increment"]')!;
const raiseError = document.querySelector<HTMLButtonElement>('[data-testid="raise-error"]')!;
const pageProbe: PageProbeApi | undefined = window.__PAGE_PROBE__;

increment.addEventListener("click", () => {
  count.textContent = String(Number(count.textContent) + 1);
  pageProbe?.track("demo.count", Number(count.textContent), { kind: "variable" });
});

raiseError.addEventListener("click", () => {
  queueMicrotask(() => {
    throw new Error("Intentional Page Probe demo error");
  });
});
