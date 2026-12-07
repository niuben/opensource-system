import type {
  CollectorMessage,
  PageCommand,
  PageMessage,
  ProbeCaptureConfig,
  ProbeExpectation,
  ProbeLocator,
} from "../shared/protocol.js";

type ProbeConfig = {
  wsUrl: string;
  token: string;
};

type ProbeEventType = Extract<PageMessage, { type: "event" }> ["event"]["type"];
type ProbeEmit = (
  type: ProbeEventType,
  message: string,
  url?: string,
  stack?: string,
  data?: Record<string, unknown>,
) => void;

export type PageProbeApi = {
  track(
    name: string,
    value: unknown,
    options?: { kind?: "hook" | "variable" | "value"; component?: string },
  ): void;
};

declare global {
  interface Window {
    __PAGE_PROBE_CONFIG__?: ProbeConfig;
    __pageProbeInstalled__?: boolean;
    __PAGE_PROBE__?: PageProbeApi;
  }
}

const MAX_EVENTS = 500;
const MAX_SNAPSHOT_BYTES = 8 * 1024;
const config = window.__PAGE_PROBE_CONFIG__;

if (config && !window.__pageProbeInstalled__) {
  window.__pageProbeInstalled__ = true;
  install(config);
}

function install(probeConfig: ProbeConfig) {
  const pageId = getSessionValue("page-id", () => crypto.randomUUID());
  let epoch = Number(sessionStorage.getItem("webpilot-epoch") ?? "0");
  const eventBuffer: Array<Extract<PageMessage, { type: "event" }>> = [];
  const expectations = new Map<string, ProbeExpectation>();
  const operationResults = new Map<string, unknown>();
  let sequence = Number(sessionStorage.getItem("webpilot-seq") ?? "0");
  let runId: string | undefined;
  let socket: WebSocket | undefined;
  let reconnectTimer: number | undefined;
  let captureConfig = defaultCaptureConfig();
  let emitTrackedSnapshot: () => void = () => {};
  const pendingCaptures = new Set<Promise<void>>();

  function trackCapture(pending: Promise<void>) {
    pendingCaptures.add(pending);
    void pending.then(
      () => pendingCaptures.delete(pending),
      () => pendingCaptures.delete(pending),
    );
  }

  async function flushCaptures() {
    const deadline = Date.now() + 2_500;
    while (pendingCaptures.size > 0 && Date.now() < deadline) {
      let timer: number | undefined;
      await Promise.race([
        Promise.allSettled([...pendingCaptures]),
        new Promise<void>((resolve) => {
          timer = window.setTimeout(resolve, deadline - Date.now());
        }),
      ]);
      if (timer !== undefined) window.clearTimeout(timer);
    }
  }

  function send(message: PageMessage) {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  }

  function connect() {
    socket = new WebSocket(probeConfig.wsUrl);
    socket.addEventListener("open", () => {
      send({
        type: "hello",
        pageId,
        epoch,
        url: location.href,
        title: document.title,
        token: probeConfig.token,
      });
      for (const event of eventBuffer) send(event);
    });
    socket.addEventListener("message", (raw) => {
      let message: CollectorMessage;
      try {
        message = JSON.parse(String(raw.data)) as CollectorMessage;
      } catch {
        return;
      }
      if (message.type === "command") void execute(message);
    });
    socket.addEventListener("close", scheduleReconnect);
    socket.addEventListener("error", () => socket?.close());
  }

  function scheduleReconnect() {
    if (reconnectTimer !== undefined) return;
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = undefined;
      connect();
    }, 500);
  }

  async function execute(command: PageCommand) {
    const cached = operationResults.get(command.opId);
    if (cached !== undefined) {
      sendResult(command, cached);
      return;
    }

    let result: unknown;
    if (command.epoch !== epoch) {
      result = { ok: false, reason: "stale_handle" };
    } else {
      try {
        switch (command.command.type) {
          case "run.begin":
            runId = command.runId;
            captureConfig = normalizeCaptureConfig(command.command.capture);
            emitTrackedSnapshot();
            expectations.clear();
            for (const expectation of command.command.expectations) {
              expectations.set(expectation.expectId, expectation);
            }
            result = { ok: true, epoch };
            break;
          case "run.end":
            if (runId === command.runId) {
              await flushCaptures();
              runId = undefined;
              captureConfig = defaultCaptureConfig();
            }
            result = { ok: true };
            break;
          case "observe.snapshot":
            result = { ok: true, snapshot: collectSnapshot() };
            break;
          case "act.click":
            result = await click(command.command.target);
            break;
          case "assert.expect":
            result = evaluateExpectation(command.command.expectId, expectations);
            break;
        }
      } catch (error) {
        result = { ok: false, reason: "probe_error", message: String(error) };
      }
    }

    operationResults.set(command.opId, result);
    while (operationResults.size > 1_000) {
      const first = operationResults.keys().next().value;
      if (first) operationResults.delete(first);
      else break;
    }
    sendResult(command, result);
  }

  function sendResult(command: PageCommand, result: unknown) {
    send({
      type: "result",
      pageId,
      runId: command.runId,
      opId: command.opId,
      epoch,
      result,
    });
  }

  function emit(
    type: Extract<PageMessage, { type: "event" }> ["event"]["type"],
    message: string,
    url?: string,
    stack?: string,
    data?: Record<string, unknown>,
  ) {
    const event: Extract<PageMessage, { type: "event" }> = {
      type: "event",
      pageId,
      runId,
      epoch,
      seq: ++sequence,
      at: Date.now(),
      event: {
        type,
        message: message.slice(0, 1_000),
        url: url?.slice(0, 1_000),
        stack: stack?.slice(0, 4_000),
        data,
      },
    };
    sessionStorage.setItem("webpilot-seq", String(sequence));
    eventBuffer.push(event);
    if (eventBuffer.length > MAX_EVENTS) eventBuffer.shift();
    send(event);
  }

  window.addEventListener("error", (event) => {
    const target = event.target;
    if (target instanceof HTMLImageElement || target instanceof HTMLScriptElement) {
      emit("resource.error", `Resource failed: ${target.src}`, target.src);
      return;
    }
    emit("runtime.error", event.message || "Unknown runtime error", event.filename, event.error?.stack);
  }, true);

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    emit(
      "runtime.rejection",
      reason instanceof Error ? reason.message : String(reason),
      undefined,
      reason instanceof Error ? reason.stack : undefined,
    );
  });

  installConsoleCapture(emit, () => captureConfig);
  installNetworkCapture(emit, () => captureConfig, trackCapture);
  emitTrackedSnapshot = installValueTracking(emit);

  window.addEventListener("beforeunload", () => {
    const nextEpoch = epoch + 1;
    sessionStorage.setItem("webpilot-epoch", String(nextEpoch));
  });

  if (import.meta.hot) {
    import.meta.hot.on("vite:beforeUpdate", () => {
      epoch += 1;
      sessionStorage.setItem("webpilot-epoch", String(epoch));
      send({
        type: "epoch",
        pageId,
        epoch,
        url: location.href,
        title: document.title,
        reason: "hmr",
      });
      emit("runtime.error", "Page epoch changed by HMR");
    });
  }

  connect();
}

function defaultCaptureConfig(): ProbeCaptureConfig {
  return {
    consoleLevels: ["warn", "error"],
    network: { enabled: true, bodyPaths: [], maxBodyBytes: 4_096 },
  };
}

function normalizeCaptureConfig(config?: ProbeCaptureConfig): ProbeCaptureConfig {
  const defaults = defaultCaptureConfig();
  return {
    consoleLevels: config?.consoleLevels ?? defaults.consoleLevels,
    network: {
      enabled: config?.network?.enabled ?? defaults.network.enabled,
      bodyPaths: config?.network?.bodyPaths ?? defaults.network.bodyPaths,
      maxBodyBytes: Math.max(0, Math.min(8_192, config?.network?.maxBodyBytes ?? defaults.network.maxBodyBytes)),
    },
  };
}

function installConsoleCapture(emit: ProbeEmit, getConfig: () => ProbeCaptureConfig) {
  const levels = ["log", "info", "warn", "error", "debug", "trace"] as const;
  for (const level of levels) {
    const original = console[level].bind(console);
    (console as unknown as Record<string, (...args: unknown[]) => void>)[level] = (...args) => {
      if (getConfig().consoleLevels.includes(level)) {
        const safeArgs = boundedValue(args, 4_000);
        const message = safeString(safeArgs).slice(0, 1_000);
        const stack = new Error().stack;
        emit(
          `console.${level}` as ProbeEventType,
          message,
          undefined,
          stack,
          { level, args: safeArgs },
        );
      }
      original(...args);
    };
  }
}

function installNetworkCapture(
  emit: ProbeEmit,
  getConfig: () => ProbeCaptureConfig,
  trackCapture: (pending: Promise<void>) => void,
) {
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const requestUrl = input instanceof Request ? input.url : String(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const startedAt = performance.now();
    const config = getConfig();
    const responsePromise = originalFetch(input, init);
    const capturePromise = responsePromise.then((response) => captureNetworkResponse({
      emit,
      config,
      url: requestUrl,
      method,
      status: response.status,
      ok: response.ok,
      contentType: response.headers.get("content-type") ?? "",
      contentLength: response.headers.get("content-length"),
      durationMs: Math.round(performance.now() - startedAt),
      readBody: async () => response.clone(),
    })).catch((error) => {
      if (config.network.enabled) {
        emit("network.error", safeString(error), sanitizeUrl(requestUrl), undefined, { method });
      }
    });
    if (config.network.enabled) trackCapture(capturePromise);
    return responsePromise;
  };

  const xhrInfo = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
  const xhrPrototype = XMLHttpRequest.prototype;
  const originalOpen = xhrPrototype.open;
  xhrPrototype.open = function(method: string, url: string | URL, ...rest: unknown[]) {
    xhrInfo.set(this, { method: method.toUpperCase(), url: String(url) });
    return originalOpen.apply(
      this,
      [method, String(url), ...rest] as unknown as Parameters<typeof originalOpen>,
    );
  };
  const originalSend = xhrPrototype.send;
  xhrPrototype.send = function(body?: Document | XMLHttpRequestBodyInit | null) {
    const request = xhrInfo.get(this);
    const startedAt = performance.now();
    const config = getConfig();
    let finishCapture: (() => void) | undefined;
    if (request && config.network.enabled) {
      const capturePromise = new Promise<void>((resolve) => { finishCapture = resolve; });
      trackCapture(capturePromise);
      this.addEventListener("loadend", () => {
        let responseBody: unknown;
        if (this.responseType === "json") responseBody = this.response;
        else if (this.responseType === "" || this.responseType === "text") {
          try { responseBody = this.responseText; } catch { responseBody = undefined; }
        }
        void captureNetworkResponse({
          emit,
          config,
          url: request.url,
          method: request.method,
          status: this.status,
          ok: this.status >= 200 && this.status < 400,
          contentType: this.getResponseHeader("content-type") ?? "",
          contentLength: this.getResponseHeader("content-length"),
          durationMs: Math.round(performance.now() - startedAt),
          readBody: async () => responseBody,
        }).catch(() => undefined).finally(() => finishCapture?.());
      }, { once: true });
    }
    try {
      return originalSend.call(this, body);
    } catch (error) {
      // A synchronous XHR error won't fire loadend.
      finishCapture?.();
      throw error;
    }
  };
}

async function captureNetworkResponse(input: {
  emit: ProbeEmit;
  config: ProbeCaptureConfig;
  url: string;
  method: string;
  status: number;
  ok: boolean;
  contentType: string;
  contentLength: string | null;
  durationMs: number;
  readBody: () => Promise<Response | unknown>;
}) {
  if (!input.config.network.enabled) return;
  const data: Record<string, unknown> = {
    method: input.method,
    status: input.status,
    ok: input.ok,
    durationMs: input.durationMs,
    contentType: input.contentType.slice(0, 200),
    contentLength: input.contentLength ? Number(input.contentLength) || undefined : undefined,
  };
  const shouldCaptureBody = input.config.network.maxBodyBytes > 0 &&
    isBodyPathAllowed(input.url, input.config.network.bodyPaths);

  input.emit(
    "network.response",
    `${input.method} ${sanitizeUrl(input.url)} → ${input.status} (${input.durationMs}ms)`,
    sanitizeUrl(input.url),
    undefined,
    data,
  );
  if (input.status >= 400 || input.status === 0) {
    input.emit("network.error", input.status === 0 ? "Network request failed" : `HTTP ${input.status}`, sanitizeUrl(input.url), undefined, {
      method: input.method,
      durationMs: input.durationMs,
    });
  }

  if (!shouldCaptureBody || !/(?:application\/json|\+json|text\/)/i.test(input.contentType)) return;
  try {
    const body = await input.readBody();
    let captured: unknown;
    if (body instanceof Response) {
      captured = await readResponseBody(body, input.config.network.maxBodyBytes);
    } else if (typeof body === "string") {
      captured = boundedValue(body, input.config.network.maxBodyBytes);
    } else if (body !== undefined) {
      captured = boundedValue(body, input.config.network.maxBodyBytes);
    }
    if (captured !== undefined) {
      input.emit(
        "network.response.body",
        `Captured response body for ${input.method} ${sanitizeUrl(input.url)}`,
        sanitizeUrl(input.url),
        undefined,
        { method: input.method, status: input.status, body: captured },
      );
    }
  } catch {
    // Response inspection must never interfere with the page's own request.
  }
}

function isBodyPathAllowed(url: string, bodyPaths: string[]) {
  if (bodyPaths.length === 0) return false;
  let pathname: string;
  try {
    const parsed = new URL(url, location.href);
    if (parsed.origin !== location.origin) return false;
    pathname = parsed.pathname;
  } catch {
    return false;
  }
  return bodyPaths.some((path) => {
    if (!path.startsWith("/")) return false;
    const prefix = path.endsWith("/") ? path : `${path}/`;
    return pathname === path || pathname.startsWith(prefix);
  });
}

async function readResponseBody(response: Response, maxBytes: number) {
  if (!response.body || maxBytes <= 0) return undefined;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (total < maxBytes) {
      const next = await readWithTimeout(reader, 2_000);
      if (next.done) break;
      const remaining = maxBytes - total;
      const chunk = next.value.subarray(0, remaining);
      chunks.push(chunk);
      total += chunk.byteLength;
      if (chunk.byteLength < next.value.byteLength || total >= maxBytes) {
        truncated = true;
        void reader.cancel();
        break;
      }
    }
  } catch {
    truncated = true;
    void reader.cancel();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(bytes);
  let body: unknown = boundedValue(text, maxBytes);
  if (/json/i.test(response.headers.get("content-type") ?? "")) {
    try { body = boundedValue(JSON.parse(text), maxBytes); } catch {}
  }
  if (!truncated) return body;
  if (typeof body === "object" && body !== null && "truncated" in body) {
    return { ...(body as Record<string, unknown>), truncated: true };
  }
  return { value: body, truncated: true };
}

function readWithTimeout<T>(reader: ReadableStreamDefaultReader<T>, timeoutMs: number) {
  return new Promise<ReadableStreamReadResult<T>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("body_capture_timeout")), timeoutMs);
    reader.read().then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function installValueTracking(emit: ProbeEmit) {
  const trackedValues = new Map<string, {
    serialized: string;
    kind: "hook" | "variable" | "value";
    component?: string;
    value: unknown;
  }>();
  window.__PAGE_PROBE__ = {
    track(name, value, options = {}) {
      if (!name || name.length > 200) return;
      const kind = options.kind ?? "value";
      const safe = boundedValue(value, 4_000);
      let serialized: string;
      try { serialized = JSON.stringify(safe); } catch { serialized = String(safe); }
      const previous = trackedValues.get(name);
      const record = {
        serialized,
        kind,
        component: options.component?.slice(0, 200),
        value: safe,
      };
      trackedValues.set(name, record);
      if (previous?.serialized !== serialized) emitTrackedValue(emit, name, record);
    },
  };
  return () => {
    for (const [name, record] of trackedValues) emitTrackedValue(emit, name, record);
  };
}

function emitTrackedValue(
  emit: ProbeEmit,
  name: string,
  record: { kind: "hook" | "variable" | "value"; component?: string; value: unknown },
) {
  emit(`probe.value`, `Tracked ${record.kind}: ${name}`, undefined, undefined, {
    name,
    kind: record.kind,
    component: record.component,
    value: record.value,
  });
}

function collectSnapshot() {
  const elements = [...document.querySelectorAll(
    "button, a, input, select, textarea, [role], [data-testid]",
  )]
    .filter((element) => isVisible(element))
    .slice(0, 100)
    .map((element) => {
      const input = element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement;
      return {
        tag: element.tagName.toLowerCase(),
        role: elementRole(element) || null,
        name: accessibleName(element).slice(0, 200),
        testId: element.getAttribute("data-testid"),
        value: input ? "<redacted>" : undefined,
        visible: true,
        disabled: "disabled" in element ? Boolean(element.disabled) : false,
      };
    });
  const snapshot = {
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    elements,
  };
  const serialized = JSON.stringify(snapshot);
  if (new TextEncoder().encode(serialized).byteLength <= MAX_SNAPSHOT_BYTES) return snapshot;

  while (elements.length > 0) {
    elements.pop();
    const reduced = JSON.stringify({ ...snapshot, elements });
    if (new TextEncoder().encode(reduced).byteLength <= MAX_SNAPSHOT_BYTES) {
      return { ...snapshot, elements, truncated: true };
    }
  }
  return { url: location.href, title: document.title, readyState: document.readyState, elements: [], truncated: true };
}

async function click(target: ProbeLocator) {
  const matches = findByLocator(target);
  if (matches.length === 0) return { ok: false, reason: "not_found", candidates: [] };
  if (matches.length > 1) {
    return {
      ok: false,
      reason: "ambiguous",
      candidates: matches.slice(0, 5).map((element) => element.textContent?.trim().slice(0, 100) ?? ""),
    };
  }

  const element = matches[0]!;
  if (!isVisible(element)) return { ok: false, reason: "not_visible", candidates: [] };
  if ("disabled" in element && Boolean(element.disabled)) {
    return { ok: false, reason: "disabled", candidates: [] };
  }

  const before = readElement(element);
  (element as HTMLElement).click();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await new Promise<void>((resolve) => setTimeout(resolve, 50));
  const afterElement = findByLocator(target)[0];
  const after = afterElement ? readElement(afterElement) : null;
  return { ok: true, before, after, changed: JSON.stringify(before) !== JSON.stringify(after) };
}

function evaluateExpectation(expectId: string, expectations: Map<string, ProbeExpectation>) {
  const expectation = expectations.get(expectId);
  if (!expectation) return { ok: false, reason: "expect_not_registered", expectId };
  const matches = findByLocator(expectation.target);
  if (matches.length !== 1) {
    return {
      ok: false,
      expectId,
      reason: matches.length === 0 ? "not_found" : "ambiguous",
      expected: expectation.condition,
      actual: null,
    };
  }

  const element = matches[0]!;
  const actual = expectation.property === "visible"
    ? isVisible(element)
    : (element.textContent?.trim() ?? "").slice(0, 500);
  const condition = expectation.condition;
  const ok = condition.op === "equals"
    ? actual === condition.value
    : typeof actual === "string" && actual.includes(condition.value);
  return { ok, expectId, expected: condition, actual };
}

function findByLocator(locator: ProbeLocator) {
  if (locator.by === "testId") {
    return [...document.querySelectorAll("[data-testid]")]
      .filter((element) => element.getAttribute("data-testid") === locator.testId);
  }

  const wantedRole = normalizeToken(locator.role);
  const wantedName = locator.name === undefined ? undefined : normalizeText(locator.name);
  const exact = locator.exact ?? false;

  return [...(document.body?.querySelectorAll("*") ?? [])].filter((element) => {
    if (normalizeToken(elementRole(element)) !== wantedRole) return false;
    if (wantedName === undefined) return true;
    const name = normalizeText(accessibleName(element));
    return exact ? name === wantedName : name.includes(wantedName);
  });
}

function normalizeToken(value: string) {
  return value.trim().toLowerCase();
}

function normalizeText(value: string) {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

function accessibleName(element: Element) {
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
      .filter(Boolean)
      .join(" ");
    if (text) return text;
  }

  const ariaLabel = element.getAttribute("aria-label");
  if (ariaLabel?.trim()) return ariaLabel.trim();

  if (element instanceof HTMLInputElement) {
    const label = labelsText(element);
    if (label) return label;
    if (["button", "submit", "reset"].includes(element.type) && element.value) {
      return element.value;
    }
    const placeholder = element.getAttribute("placeholder");
    if (placeholder?.trim()) return placeholder.trim();
  }

  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
    const label = labelsText(element);
    if (label) return label;
  }

  if (element instanceof HTMLImageElement && element.alt?.trim()) return element.alt.trim();

  const text = element.textContent?.trim();
  if (text) return text;
  return element.getAttribute("title")?.trim() ?? "";
}

function labelsText(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) {
  if (!element.labels?.length) return "";
  return [...element.labels]
    .map((label) => label.textContent?.trim() ?? "")
    .filter(Boolean)
    .join(" ");
}

function elementRole(element: Element): string {
  const explicit = element.getAttribute("role");
  if (explicit) return explicit.trim().split(/\s+/)[0] ?? "";

  const tag = element.tagName.toLowerCase();
  switch (tag) {
    case "button":
      return "button";
    case "a":
    case "area":
      return element.hasAttribute("href") ? "link" : "";
    case "input": {
      switch ((element as HTMLInputElement).type) {
        case "button":
        case "submit":
        case "reset":
        case "image":
          return "button";
        case "checkbox":
          return "checkbox";
        case "radio":
          return "radio";
        case "range":
          return "slider";
        case "number":
          return "spinbutton";
        case "search":
          return "searchbox";
        default:
          return "textbox";
      }
    }
    case "select": {
      const select = element as HTMLSelectElement;
      return select.multiple || select.size > 1 ? "listbox" : "combobox";
    }
    case "textarea":
      return "textbox";
    case "img":
      return element.getAttribute("alt") ? "img" : "";
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return "heading";
    case "ul":
    case "ol":
      return "list";
    case "li":
      return "listitem";
    case "table":
      return "table";
    case "tr":
      return "row";
    case "td":
      return "cell";
    case "th":
      return "columnheader";
    case "nav":
      return "navigation";
    case "main":
      return "main";
    case "header":
      return "banner";
    case "footer":
      return "contentinfo";
    case "aside":
      return "complementary";
    case "section":
      return accessibleName(element) ? "region" : "";
    case "form":
      return accessibleName(element) ? "form" : "";
    case "dialog":
      return "dialog";
    case "summary":
      return "button";
    case "details":
      return "group";
    case "option":
      return "option";
    case "progress":
      return "progressbar";
    case "meter":
      return "meter";
    case "menu":
      return "menu";
    default:
      return "";
  }
}

function isVisible(element: Element) {
  const style = getComputedStyle(element);
  return element.getClientRects().length > 0 && style.visibility !== "hidden" && style.display !== "none";
}

function readElement(element: Element) {
  return {
    text: element.textContent?.trim().slice(0, 200) ?? "",
    visible: isVisible(element),
    disabled: "disabled" in element ? Boolean(element.disabled) : false,
  };
}

const sensitiveKey = /(?:pass(?:word)?|secret|token|authorization|cookie|api[_-]?key|access[_-]?key|signature|session|jwt)/i;
const sensitiveText = /\b(authorization|cookie|token|password|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|signature)\s*[:=]\s*(?:Bearer\s+)?(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;

function safeString(value: unknown) {
  if (value instanceof Error) return sanitizeText(`${value.name}: ${value.message}`);
  if (typeof value === "string") return sanitizeText(value);
  try {
    return sanitizeText(JSON.stringify(value));
  } catch {
    return sanitizeText(String(value));
  }
}

function safeValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === undefined) return "<undefined>";
  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return value;
  }
  if (typeof value === "string") return sanitizeText(value.slice(0, 4_000));
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "symbol" || typeof value === "function") return String(value).slice(0, 500);
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeText(value.message.slice(0, 1_000)),
      stack: value.stack ? sanitizeText(value.stack.slice(0, 2_000)) : undefined,
    };
  }
  if (typeof Node !== "undefined" && value instanceof Node) {
    return `<${value.nodeName.toLowerCase()}${value instanceof Element && value.id ? `#${value.id}` : ""}>`;
  }
  if (depth >= 4) return "<max-depth>";
  if (seen.has(value)) return "<circular>";
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => safeValue(item, depth + 1, seen));
  const output: Record<string, unknown> = Object.create(null);
  let entries: Array<[string, unknown]>;
  try { entries = Object.entries(value).slice(0, 30); } catch { return "<unavailable>"; }
  for (const [key, item] of entries) {
    if (sensitiveKey.test(key)) {
      output[key] = "<redacted>";
      continue;
    }
    try { output[key] = safeValue(item, depth + 1, seen); } catch { output[key] = "<unavailable>"; }
  }
  return output;
}

function sanitizeText(value: string) {
  return value.replace(sensitiveText, "$1=<redacted>").slice(0, 4_000);
}

function boundedValue(value: unknown, maxBytes: number) {
  const safe = safeValue(value);
  let serialized: string;
  try { serialized = JSON.stringify(safe); } catch { serialized = String(safe); }
  if (new TextEncoder().encode(serialized).byteLength <= maxBytes) return safe;
  return { value: truncateUtf8(sanitizeText(serialized), maxBytes), truncated: true };
}

function truncateUtf8(value: string, maxBytes: number) {
  const bytes = new TextEncoder().encode(value);
  return new TextDecoder().decode(bytes.subarray(0, maxBytes));
}

function sanitizeUrl(value: string) {
  try {
    const url = new URL(value, location.href);
    url.username = "";
    url.password = "";
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (sensitiveKey.test(key)) url.searchParams.set(key, "<redacted>");
    }
    return url.href.slice(0, 1_000);
  } catch {
    return sanitizeText(value).slice(0, 1_000);
  }
}

function getSessionValue(key: string, create: () => string) {
  const storageKey = `webpilot-${key}`;
  let value = sessionStorage.getItem(storageKey);
  if (!value) {
    value = create();
    sessionStorage.setItem(storageKey, value);
  }
  return value;
}
