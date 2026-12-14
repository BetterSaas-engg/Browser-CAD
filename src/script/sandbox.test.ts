/**
 * The sandbox, tested against a stand-in realm.
 *
 * `harden` takes its scope as a parameter precisely so this file can hand it a
 * plain object and inspect what happened. The companion file —
 * `hardening.integration.test.ts` — hardens the *real* realm and then builds
 * geometry, which is the only way to know that taking these capabilities away
 * does not break OpenCascade.
 */
import { describe, expect, it } from "vitest";
import {
  MAX_SCRIPT_CHARACTERS,
  REMOVED_GLOBALS,
  SHADOWED,
  checkSource,
  compileScript,
  harden,
} from "./sandbox";

/** A realm that looks enough like a worker's to be worth hardening. */
function fakeWorkerScope(): Record<string, unknown> {
  return {
    fetch: () => Promise.resolve("secrets"),
    XMLHttpRequest: class {},
    WebSocket: class {},
    EventSource: class {},
    importScripts: () => undefined,
    Request: class {},
    Response: class {},
    indexedDB: {},
    caches: {},
    Worker: class {},
    SharedWorker: class {},
    BroadcastChannel: class {},
    MessageChannel: class {},
    postMessage: () => undefined,
    addEventListener: () => undefined,
    eval: () => undefined,
    Function: Function,
    navigator: { userAgent: "test", sendBeacon: () => true },
    // Things it must leave alone.
    onmessage: null,
    performance: { now: () => 1 },
  };
}

describe("hardening a realm", () => {
  it("removes every capability on the list", () => {
    const scope = fakeWorkerScope();
    const report = harden(scope);

    for (const name of REMOVED_GLOBALS) {
      expect(scope[name], `${name} should be gone`).toBeUndefined();
    }
    expect(report.retained).toEqual([]);
  });

  it("removes the one method on navigator that reaches the network", () => {
    const scope = fakeWorkerScope();
    harden(scope);
    const navigator = scope.navigator as Record<string, unknown>;
    expect(navigator.sendBeacon).toBeUndefined();
    // And leaves the rest of it, which replicad's OpenCascade build reads.
    expect(navigator.userAgent).toBe("test");
  });

  it("reports what was not there rather than pretending it removed it", () => {
    const report = harden({});
    expect(report.removed).toEqual([]);
    expect(report.absent).toEqual([...REMOVED_GLOBALS]);
  });

  it("reports anything that would not go, instead of claiming success", () => {
    const scope = fakeWorkerScope();
    // A capability a realm refuses to give up. Silence here would be the worst
    // outcome: the caller would believe the realm was sealed.
    Object.defineProperty(scope, "fetch", {
      value: () => Promise.resolve("still here"),
      configurable: false,
      writable: false,
    });

    const report = harden(scope);
    expect(report.retained).toContain("fetch");
    expect(report.removed).not.toContain("fetch");
  });

  it("leaves what the worker still needs", () => {
    const scope = fakeWorkerScope();
    harden(scope);
    expect(scope.performance).toBeDefined();
    expect(scope.navigator).toBeDefined();
  });

  it("can be run twice without complaining", () => {
    // The worker runs it once, but a second call must not throw — a frozen
    // prototype refusing to be frozen again is not an error.
    const scope = fakeWorkerScope();
    harden(scope);
    expect(() => harden(scope)).not.toThrow();
  });
});

describe("checking a script before it runs", () => {
  it("accepts an ordinary script", () => {
    expect(checkSource("return box(10, 10, 10);")).toBeNull();
  });

  it("refuses an empty script", () => {
    expect(checkSource("   \n  ")).toMatch(/empty/i);
  });

  it("refuses a script past the length cap", () => {
    expect(checkSource("x".repeat(MAX_SCRIPT_CHARACTERS + 1))).toMatch(/limit/i);
  });

  it.each([
    'import("http://example.com/x.js")',
    "const x = await import('./secret');",
    "import * as everything from 'replicad';",
  ])("refuses dynamic import: %s", (source) => {
    // The one thing hardening cannot take away, because it is syntax. Unlike a
    // global it cannot be assembled at runtime, so refusing the token works.
    expect(checkSource(source)).toMatch(/may not import/i);
  });

  it("refuses require, with an explanation rather than a ReferenceError", () => {
    expect(checkSource("const fs = require('fs');")).toMatch(/may not require/i);
  });

  it("does not refuse a word that merely contains a forbidden one", () => {
    // "important" contains "import". A blunter check would refuse this comment,
    // and a refusal nobody can explain is worse than no check.
    expect(checkSource("// the important bit\nreturn box(1, 1, 1);")).toBeNull();
    expect(checkSource("const importantSize = 10;\nreturn box(importantSize, 1, 1);")).toBeNull();
  });
});

describe("compiling a script", () => {
  const api = { box: (n: number) => ({ size: n }) };
  const names = Object.keys(api);
  const run = (source: string): unknown =>
    compileScript(source, names)(...names.map((n) => api[n as keyof typeof api]), ...SHADOWED.map(() => undefined));

  it("returns what the script returns", () => {
    expect(run("return box(7);")).toEqual({ size: 7 });
  });

  it("runs in strict mode, so a stray assignment is an error", () => {
    // Sloppy mode would quietly create a global here.
    expect(() => run("notDeclared = 1; return box(1);")).toThrow(/not defined/i);
  });

  it("shadows the dangerous names even in a realm nobody hardened", () => {
    // This test process still has a real `fetch`. Inside a script it must not.
    expect(globalThis.fetch).toBeTypeOf("function");
    expect(run("return typeof fetch;")).toBe("undefined");
    expect(run("return typeof self;")).toBe("undefined");
    expect(run("return typeof globalThis;")).toBe("undefined");
    expect(run("return typeof process;")).toBe("undefined");
    expect(run("return typeof Function;")).toBe("undefined");
  });

  it("reports a syntax error with the engine's own words", () => {
    expect(() => compileScript("return box(", names)).toThrow(SyntaxError);
  });

  it("does not let the API and the shadowed names collide silently", () => {
    // A duplicate parameter name is a syntax error in strict mode, and a
    // baffling one from the outside. Caught deliberately instead.
    expect(() => compileScript("return 1;", ["fetch"])).toThrow(/overlap/i);
  });
});
