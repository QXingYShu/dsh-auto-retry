import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULTS, createEngine, normalizeConfig } from "../lib/index.js";

/** A store backed by one mutable configuration. */
function memoryStore(config = {}) {
  let current = { ...DEFAULTS, ...config };
  return {
    get: () => ({ ...current }),
    set: (_id, next) => {
      current = normalizeConfig({ ...current, ...next });
      return current;
    },
    current: () => current,
  };
}

/** Engine wired to a fake clock and a fake agent registry. */
function harness(options = {}) {
  let clock = 1_000_000;
  const timers = [];
  const sent = [];
  const agent = options.agent === undefined
    ? { status: "idle", followup: (message) => { sent.push(message) } }
    : options.agent;
  const store = memoryStore(options.config);
  const engine = createEngine({
    store,
    agents: { get: (id) => (options.noAgent === true || id !== "s1" ? undefined : agent) },
    now: () => clock,
    setTimer: (fn, ms) => {
      const timer = { fn, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimerFn: (timer) => {
      timer.cleared = true;
    },
  });
  const session = { id: "s1", header: { delegationDepth: 0 } };
  return {
    engine,
    store,
    sent,
    timers,
    session,
    advance(ms) {
      clock += ms;
    },
    fireAll() {
      for (const timer of timers) {
        if (timer.cleared) continue;
        timer.cleared = true;
        timer.fn();
      }
    },
    endTurn(kind) {
      engine.onSessionEvent(session, { type: "turn/end", data: { turn: 1, reason: { kind } } });
    },
  };
}

test("normalizeConfig fills defaults and clamps", () => {
  assert.deepEqual(normalizeConfig(null), DEFAULTS);
  assert.equal(normalizeConfig({ delaySec: 0 }).delaySec, 1);
  assert.equal(normalizeConfig({ delaySec: 99999 }).delaySec, 3600);
  assert.equal(normalizeConfig({ maxAttempts: 0 }).maxAttempts, 1);
  assert.equal(normalizeConfig({ maxAttempts: 999 }).maxAttempts, 50);
  assert.equal(normalizeConfig({ message: "   " }).message, DEFAULTS.message);
  assert.equal(normalizeConfig({ message: " 继续 " }).message, "继续");
  assert.equal(normalizeConfig({ enabled: "yes" }).enabled, false);
});

test("a disabled conversation never arms a retry", () => {
  const h = harness({ config: { enabled: false } });
  h.endTurn("error");
  assert.equal(h.timers.length, 0);
  assert.equal(h.engine.status("s1").outcome, "idle");
});

test("an errored turn arms the delay and then queues the message", () => {
  const h = harness({ config: { enabled: true, delaySec: 60, maxAttempts: 3 } });
  h.endTurn("error");

  const status = h.engine.status("s1");
  assert.equal(status.outcome, "waiting");
  assert.equal(status.fireAt, 1_000_000 + 60_000);
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].ms, 60_000);

  h.fireAll();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].role, "user");
  assert.equal(h.sent[0].content[0].type, "text");
  assert.equal(h.sent[0].content[0].text, "继续完成任务");
  assert.equal(h.sent[0].source.kind, "user");
  assert.equal(h.engine.status("s1").attempts, 1);
  assert.equal(h.engine.status("s1").outcome, "sent");
});

test("the retry limit stops further attempts", () => {
  const h = harness({ config: { enabled: true, delaySec: 5, maxAttempts: 2 } });

  h.endTurn("error");
  h.fireAll();
  h.endTurn("error");
  h.fireAll();
  assert.equal(h.sent.length, 2);

  h.endTurn("error");
  assert.equal(h.timers.filter((timer) => !timer.cleared).length, 0);
  assert.equal(h.engine.status("s1").outcome, "exhausted");
});

test("a completed turn clears the streak", () => {
  const h = harness({ config: { enabled: true, delaySec: 5, maxAttempts: 3 } });
  h.endTurn("error");
  h.fireAll();
  assert.equal(h.engine.status("s1").attempts, 1);

  h.endTurn("completed");
  assert.equal(h.engine.status("s1").attempts, 0);
});

test("a human prompt cancels the armed retry and resets the streak", () => {
  const h = harness({ config: { enabled: true, delaySec: 60, maxAttempts: 3 } });
  h.endTurn("error");
  assert.equal(h.engine.status("s1").outcome, "waiting");

  h.engine.onSessionEvent(h.session, {
    type: "user/message",
    data: { id: "human-1", role: "user", content: [{ type: "text", text: "我自己来" }], source: { kind: "user" } },
  });

  assert.equal(h.engine.status("s1").outcome, "idle");
  assert.equal(h.timers[0].cleared, true);
});

test("the engine's own retry message does not reset its own streak", () => {
  const h = harness({ config: { enabled: true, delaySec: 5, maxAttempts: 3 } });
  h.endTurn("error");
  h.fireAll();
  const own = h.sent[0];

  h.engine.onSessionEvent(h.session, { type: "user/message", data: own });
  assert.equal(h.engine.status("s1").attempts, 1);
});

test("a new turn cancels a pending retry", () => {
  const h = harness({ config: { enabled: true, delaySec: 60, maxAttempts: 3 } });
  h.endTurn("error");
  h.engine.onSessionEvent(h.session, { type: "turn/start", data: { turn: 2 } });
  assert.equal(h.engine.status("s1").outcome, "idle");
  assert.equal(h.timers[0].cleared, true);
});

test("subagent sessions are ignored", () => {
  const h = harness({ config: { enabled: true, delaySec: 60 } });
  const subagent = { id: "s1", header: { origin: "subagent" } };
  h.engine.onSessionEvent(subagent, { type: "turn/end", data: { reason: { kind: "error" } } });
  assert.equal(h.timers.length, 0);
});

test("no live agent is reported instead of throwing", () => {
  const h = harness({ config: { enabled: true, delaySec: 5 }, noAgent: true });
  h.endTurn("error");
  h.fireAll();
  assert.equal(h.engine.status("s1").outcome, "no-agent");
  assert.equal(h.engine.status("s1").attempts, 0);
});

test("fireNow ignores the remaining delay", () => {
  const h = harness({ config: { enabled: true, delaySec: 600, maxAttempts: 3 } });
  h.endTurn("error");
  const result = h.engine.fireNow("s1");
  assert.equal(result.outcome, "sent");
  assert.equal(h.sent.length, 1);
  assert.equal(h.timers[0].cleared, true);
});

test("disabling while waiting cancels the timer", () => {
  const h = harness({ config: { enabled: true, delaySec: 60, maxAttempts: 3 } });
  h.endTurn("error");
  h.engine.configure("s1", { enabled: false });
  assert.equal(h.timers[0].cleared, true);
  assert.equal(h.engine.status("s1").outcome, "idle");
});

test("changing the delay while waiting re-arms with the new delay", () => {
  const h = harness({ config: { enabled: true, delaySec: 60, maxAttempts: 3 } });
  h.endTurn("error");
  h.engine.configure("s1", { delaySec: 10 });
  assert.equal(h.store.current().delaySec, 10);
  const live = h.timers.filter((timer) => !timer.cleared);
  assert.equal(live.length, 1);
  assert.equal(live[0].ms, 10_000);
});
