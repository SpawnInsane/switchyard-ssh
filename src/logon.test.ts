import { describe, expect, it } from "vitest";
import { LogonRunner, formatExpectSend, parseExpectSend, type ExpectSendStep } from "./logon";

function harness(steps: ExpectSendStep[], options: { caseSensitive?: boolean } = {}) {
  const sent: string[] = [];
  const timers = new Map<number, () => void>();
  const events: string[] = [];
  let nextTimer = 0;
  const runner = new LogonRunner(steps, {
    caseSensitive: options.caseSensitive,
    onSend: (text) => sent.push(text),
    onTimeout: (step) => events.push(`timeout:${step.expect}`),
    onDone: () => events.push("done"),
    setTimer: (callback) => {
      nextTimer += 1;
      timers.set(nextTimer, callback);
      return nextTimer;
    },
    clearTimer: (handle) => timers.delete(handle),
  });
  return {
    runner, sent, events, timers,
    fire() {
      const pending = [...timers.values()];
      timers.clear();
      for (const callback of pending) callback();
    },
  };
}

describe("LogonRunner", () => {
  it("sends each response when its expect string arrives", () => {
    const test = harness([
      { expect: "Username:", send: "admin\r" },
      { expect: "Password:", send: "secret\r" },
    ]);
    test.runner.start();
    test.runner.feed("Router ready\r\nUsername: ");
    expect(test.sent).toEqual(["admin\r"]);
    test.runner.feed("Password: ");
    expect(test.sent).toEqual(["admin\r", "secret\r"]);
    expect(test.runner.finished).toBe(true);
    expect(test.events).toContain("done");
  });

  it("keeps earlier output available to later steps", () => {
    const test = harness([
      { expect: "A", send: "1" },
      { expect: "B", send: "2" },
    ]);
    test.runner.start();
    test.runner.feed("A and B");
    expect(test.sent).toEqual(["1", "2"]);
  });

  it("honours case sensitivity", () => {
    const test = harness([{ expect: "Login", send: "x" }], { caseSensitive: true });
    test.runner.start();
    test.runner.feed("login");
    expect(test.sent).toEqual([]);
    test.runner.feed("Login");
    expect(test.sent).toEqual(["x"]);
  });

  it("times out a step and stops the script", () => {
    const test = harness([{ expect: "never", send: "x", timeoutMs: 5_000 }]);
    test.runner.start();
    test.runner.feed("something else");
    test.fire();
    expect(test.events).toContain("timeout:never");
    expect(test.runner.finished).toBe(true);
    test.runner.feed("never");
    expect(test.sent).toEqual([]);
  });

  it("does not send anything after cancel", () => {
    const test = harness([{ expect: "prompt", send: "y" }]);
    test.runner.start();
    test.runner.cancel();
    test.runner.feed("prompt");
    expect(test.sent).toEqual([]);
  });
});

describe("expect/send text", () => {
  it("round-trips steps with escapes and timeouts", () => {
    const parsed = parseExpectSend("Username: => admin\\r\nPassword: => secret :: 15000");
    expect(parsed.error).toBeNull();
    expect(parsed.steps).toEqual([
      { expect: "Username:", send: "admin\r", timeoutMs: null },
      { expect: "Password:", send: "secret", timeoutMs: 15_000 },
    ]);
    expect(formatExpectSend(parsed.steps)).toBe("Username: => admin\\r\nPassword: => secret :: 15000");
  });

  it("rejects malformed lines and out-of-range timeouts", () => {
    expect(parseExpectSend("no separator").error).toContain('needs "expect => send"');
    expect(parseExpectSend("a => b :: 10").error).toContain("between 100 and 60000");
    expect(parseExpectSend(" => b").error).toContain("expect string");
  });

  it("ignores blank lines and comments", () => {
    const parsed = parseExpectSend("\n# comment\nA => B\n");
    expect(parsed.steps).toHaveLength(1);
  });
});
