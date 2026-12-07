export type ProbeLocator =
  | {
      by: "role";
      role: string;
      name?: string;
      exact?: boolean;
    }
  | {
      by: "testId";
      testId: string;
    };

export type ProbeExpectation = {
  expectId: string;
  target: ProbeLocator;
  property: "text" | "visible";
  condition:
    | { op: "equals"; value: string | boolean }
    | { op: "contains"; value: string };
};

export type ProbeCaptureConfig = {
  consoleLevels: Array<"log" | "info" | "warn" | "error" | "debug" | "trace">;
  network: {
    enabled: boolean;
    bodyPaths: string[];
    maxBodyBytes: number;
  };
};

export type ProbeCommand =
  | {
      type: "observe.snapshot";
    }
  | {
      type: "act.click";
      target: ProbeLocator;
    }
  | {
      type: "assert.expect";
      expectId: string;
    }
  | {
      type: "run.begin";
      expectations: ProbeExpectation[];
      capture: ProbeCaptureConfig;
    }
  | {
      type: "run.end";
    };

export type PageCommand = {
  type: "command";
  pageId: string;
  runId: string;
  opId: string;
  epoch: number;
  command: ProbeCommand;
};

export type PageMessage =
  | {
      type: "hello";
      pageId: string;
      epoch: number;
      url: string;
      title: string;
      token: string;
    }
  | {
      type: "epoch";
      pageId: string;
      epoch: number;
      url: string;
      title: string;
      reason: "reload" | "hmr";
    }
  | {
      type: "result";
      pageId: string;
      runId: string;
      opId: string;
      epoch: number;
      result: unknown;
    }
  | {
      type: "event";
      pageId: string;
      runId?: string;
      epoch: number;
      seq: number;
      at: number;
      event: {
        type:
          | "runtime.error"
          | "runtime.rejection"
          | "console.error"
          | "console.log"
          | "console.info"
          | "console.warn"
          | "console.debug"
          | "console.trace"
          | "network.response"
          | "network.response.body"
          | "network.error"
          | "resource.error"
          | "probe.value";
        message: string;
        url?: string;
        stack?: string;
        data?: Record<string, unknown>;
      };
    };

export type CollectorMessage =
  | { type: "welcome"; pageId: string; epoch: number }
  | PageCommand;

export type PageSummary = {
  pageId: string;
  url: string;
  title: string;
  epoch: number;
  connected: boolean;
  connectedAt: number;
};
