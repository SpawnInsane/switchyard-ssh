/**
 * Logon automation: SecureCRT-style expect/send steps plus an optional first
 * command. Runs in the frontend so it works for SSH, Telnet, Raw and Serial
 * sessions without touching the protocol layer.
 */

export interface ExpectSendStep {
  expect: string;
  send: string;
  timeoutMs?: number | null;
}

export interface LogonActions {
  initialCommand: string;
  sendInitialCarriageReturn: boolean;
  expectSend: ExpectSendStep[];
}

export const emptyLogonActions = (): LogonActions => ({
  initialCommand: "",
  sendInitialCarriageReturn: false,
  expectSend: [],
});

export interface RunnerOptions {
  caseSensitive?: boolean;
  defaultTimeoutMs?: number;
  onSend: (text: string) => void;
  onTimeout?: (step: ExpectSendStep, index: number) => void;
  onDone?: () => void;
  setTimer?: (callback: () => void, ms: number) => number;
  clearTimer?: (handle: number) => void;
}

const MAX_TYPES = 32;
const MAX_BUFFER = 100_000;

export class LogonRunner {
  private buffer = "";
  private index = 0;
  private timer: number | null = null;
  private done = false;
  private readonly steps: ExpectSendStep[];

  constructor(steps: ExpectSendStep[], private readonly options: RunnerOptions) {
    this.steps = steps
      .filter((step) => step.expect.trim().length > 0)
      .slice(0, MAX_TYPES)
      .map((step) => ({
        expect: step.expect,
        send: step.send,
        timeoutMs: step.timeoutMs ?? null,
      }));
  }

  get finished() {
    return this.done;
  }

  get pending() {
    return this.steps.length - this.index;
  }

  start() {
    if (this.done) return;
    if (!this.steps.length) {
      this.done = true;
      this.options.onDone?.();
      return;
    }
    this.arm();
  }

  feed(text: string) {
    if (this.done || !text) return;
    this.buffer += text;
    if (this.buffer.length > MAX_BUFFER) this.buffer = this.buffer.slice(-MAX_BUFFER / 2);
    this.pump();
  }

  cancel() {
    this.done = true;
    this.disarm();
  }

  private pump() {
    while (!this.done) {
      const step = this.steps[this.index];
      if (!step) return;
      const needle = this.options.caseSensitive ? step.expect : step.expect.toLowerCase();
      const haystack = this.options.caseSensitive ? this.buffer : this.buffer.toLowerCase();
      const found = haystack.indexOf(needle);
      if (found < 0) return;
      this.buffer = this.buffer.slice(found + needle.length);
      this.index += 1;
      this.options.onSend(step.send);
      if (this.index >= this.steps.length) {
        this.done = true;
        this.disarm();
        this.options.onDone?.();
        return;
      }
      this.arm();
    }
  }

  private arm() {
    this.disarm();
    const step = this.steps[this.index];
    if (!step) return;
    const timeout = step.timeoutMs ?? this.options.defaultTimeoutMs ?? 30_000;
    const setTimer = this.options.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms) as unknown as number);
    this.timer = setTimer(() => {
      this.timer = null;
      this.options.onTimeout?.(step, this.index);
      this.cancel();
    }, timeout);
  }

  private disarm() {
    if (this.timer === null) return;
    const clearTimer = this.options.clearTimer ?? ((handle: number) => clearTimeout(handle));
    clearTimer(this.timer);
    this.timer = null;
  }
}

/** Parse the `expect => send` text used by the device editor. */
export function parseExpectSend(text: string): { steps: ExpectSendStep[]; error: string | null } {
  const steps: ExpectSendStep[] = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=>");
    if (separator < 0) {
      return { steps, error: `Line ${index + 1} needs "expect => send".` };
    }
    const expect = line.slice(0, separator).trim();
    let send = line.slice(separator + 2).trim();
    let timeoutMs: number | null = null;
    const timing = /^(.*?)\s*::\s*(\d{1,5})$/.exec(send);
    if (timing) {
      send = timing[1];
      timeoutMs = Number(timing[2]);
      if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) {
        return { steps, error: `Line ${index + 1} needs a timeout between 100 and 60000 ms.` };
      }
    }
    if (!expect || expect.length > 200) {
      return { steps, error: `Line ${index + 1} needs an expect string of up to 200 characters.` };
    }
    if (send.length > 4000) {
      return { steps, error: `Line ${index + 1} has too much response text.` };
    }
    if (steps.length >= MAX_TYPES) {
      return { steps, error: `Use at most ${MAX_TYPES} logon steps.` };
    }
    steps.push({ expect, send: send.replace(/\\r/g, "\r").replace(/\\n/g, "\n"), timeoutMs });
  }
  return { steps, error: null };
}

export function formatExpectSend(steps: ExpectSendStep[]): string {
  return steps
    .map((step) => {
      const send = step.send.replace(/\r/g, "\\r").replace(/\n/g, "\\n");
      return `${step.expect} => ${send}${step.timeoutMs ? ` :: ${step.timeoutMs}` : ""}`;
    })
    .join("\n");
}
