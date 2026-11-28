import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// apply() resolves its store under DSH_HOME when it runs, so point that at a
// scratch directory before the first apply() call.
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), "dsh-auto-retry-"));

const { apply } = await import("../lib/index.js");

/** Minimal cordis-shaped context: only the services this plugin injects. */
function fakeCtx() {
  const routes = [];
  const listeners = [];
  const cleanups = [];
  const sent = [];
  const agent = { status: "idle", followup: (message) => sent.push(message) };
  const ctx = {
    logger: { info: () => {}, warn: () => {} },
    agents: { get: () => agent },
    webServer: {
      register(spec) {
        routes.push(spec);
        return () => {};
      },
    },
    on(name, handler) {
      listeners.push({ name, handler });
      return () => {};
    },
    effect(factory) {
      cleanups.push(factory());
    },
  };
  return { ctx, routes, listeners, cleanups, sent, agent };
}

/** One HTTP exchange against a registered route. */
function callRoute(route, { method = "GET", url = route.path, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const request = {
      method,
      url,
      headers: { host: "127.0.0.1:5173", origin: "http://127.0.0.1:5173", ...headers },
      async *[Symbol.asyncIterator]() {
        if (body !== undefined) yield Buffer.from(JSON.stringify(body));
      },
    };
    const response = {
      status: 0,
      body: "",
      writeHead(status) {
        this.status = status;
      },
      end(chunk) {
        this.body = chunk;
        resolve({ status: this.status, json: JSON.parse(chunk) });
      },
    };
    route.handler(request, response);
  });
}

test("apply registers the three control routes and the session listener", () => {
  const { ctx, routes, listeners, cleanups } = fakeCtx();
  apply(ctx);
  assert.deepEqual(
    routes.map((route) => route.path).sort(),
    ["/api/dsh-auto-retry/action", "/api/dsh-auto-retry/config", "/api/dsh-auto-retry/state"],
  );
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0].name, "session/event");
  assert.equal(cleanups.length, 1);
  assert.equal(typeof cleanups[0], "function");
});

test("state route reports the per-session defaults", async () => {
  const { ctx, routes } = fakeCtx();
  apply(ctx);
  const state = routes.find((route) => route.path.endsWith("/state"));
  const response = await callRoute(state, { url: "/api/dsh-auto-retry/state?session=s-1" });
  assert.equal(response.status, 200);
  assert.equal(response.json.ok, true);
  assert.equal(response.json.enabled, false);
  assert.equal(response.json.delaySec, 60);
  assert.equal(response.json.maxAttempts, 3);
  assert.equal(response.json.message, "继续完成任务");
});

test("state route refuses a request without a session id", async () => {
  const { ctx, routes } = fakeCtx();
  apply(ctx);
  const state = routes.find((route) => route.path.endsWith("/state"));
  const response = await callRoute(state);
  assert.equal(response.status, 400);
  assert.equal(response.json.ok, false);
});

test("control routes refuse a cross-site request", async () => {
  const { ctx, routes } = fakeCtx();
  apply(ctx);
  const state = routes.find((route) => route.path.endsWith("/state"));
  const response = await callRoute(state, {
    url: "/api/dsh-auto-retry/state?session=s-1",
    headers: { origin: "http://evil.example" },
  });
  assert.equal(response.status, 403);
});

test("configuration written over HTTP drives the retry engine", async () => {
  const { ctx, routes, listeners, sent } = fakeCtx();
  apply(ctx);

  const config = routes.find((route) => route.path.endsWith("/config"));
  const saved = await callRoute(config, {
    method: "POST",
    body: { session: "s-2", patch: { enabled: true, delaySec: 1, maxAttempts: 1, message: "继续" } },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.enabled, true);
  assert.equal(saved.json.delaySec, 1);

  // The armed delay is a real 1 s timer here: wait for it, then assert.
  listeners[0].handler({ id: "s-2", header: {} }, { type: "turn/end", data: { reason: { kind: "error" } } });
  await new Promise((resolve) => setTimeout(resolve, 1300));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].content[0].text, "继续");

  // Disable so the shared scratch config does not leak into other tests.
  await callRoute(config, { method: "POST", body: { session: "s-2", patch: { enabled: false } } });
});

test("the manual action route can cancel and fire", async () => {
  const { ctx, routes, listeners } = fakeCtx();
  apply(ctx);
  const action = routes.find((route) => route.path.endsWith("/action"));
  const config = routes.find((route) => route.path.endsWith("/config"));

  await callRoute(config, {
    method: "POST",
    body: { session: "s-3", patch: { enabled: true, delaySec: 3600, maxAttempts: 2 } },
  });
  listeners[0].handler({ id: "s-3", header: {} }, { type: "turn/end", data: { reason: { kind: "error" } } });

  const cancelled = await callRoute(action, { method: "POST", body: { session: "s-3", action: "cancel" } });
  assert.equal(cancelled.json.outcome, "idle");

  const fired = await callRoute(action, { method: "POST", body: { session: "s-3", action: "now" } });
  assert.equal(fired.json.outcome, "sent");
  assert.equal(fired.json.attempts, 1);

  await callRoute(config, { method: "POST", body: { session: "s-3", patch: { enabled: false } } });
});
