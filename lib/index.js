// dsh-auto-retry — Host half.
//
// Watches every live session's `turn/end` event. When a turn ends because the
// agent errored, and that conversation has auto-retry enabled, it waits the
// configured delay and then queues a plain user message ("继续完成任务" by
// default) into the same session through `agent.followup()` — the same path a
// human prompt takes.
//
// Per-conversation configuration lives on the Host (not in the browser), so a
// reload of the web UI never loses it, and the timer keeps running while the
// user is looking at another conversation. The Web half talks to the three
// routes below over same-origin fetch.
//
// Zero runtime dependencies: messages are built by hand (the shape is the
// documented `UserMessage`: { id, role, content, source }) so this package does
// not need to resolve `@deepseek-ai/dsh-llm` from its own (linked) location.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const name = "auto-retry";
export const inject = ["agents", "webServer"];

const VERSION = "0.1.0";
const ROUTE_PREFIX = "/api/dsh-auto-retry";
const TAG = "[dsh-auto-retry]";

/** Defaults for a conversation nobody has configured yet. */
export const DEFAULTS = Object.freeze({
  enabled: false,
  delaySec: 60,
  maxAttempts: 3,
  message: "继续完成任务",
});

/** Turn-end reasons that count as "任务出错" and may be retried. */
const TRIGGER_REASONS = new Set(["error"]);

/** Turn-end reasons that prove the conversation is healthy again. */
const SUCCESS_REASONS = new Set(["completed"]);

const MAX_MESSAGE_LENGTH = 500;

/** Coerce persisted or posted values into a valid configuration. */
export function normalizeConfig(raw) {
  const out = { ...DEFAULTS };
  if (raw === null || typeof raw !== "object") return out;
  if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
  if (Number.isFinite(raw.delaySec)) out.delaySec = clampInt(raw.delaySec, 1, 3600);
  if (Number.isFinite(raw.maxAttempts)) out.maxAttempts = clampInt(raw.maxAttempts, 1, 50);
  if (typeof raw.message === "string") {
    const text = raw.message.trim();
    if (text.length > 0) out.message = text.slice(0, MAX_MESSAGE_LENGTH);
  }
  return out;
}

function clampInt(value, min, max) {
  const rounded = Math.round(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function dshHome() {
  return process.env.DSH_HOME || join(homedir(), ".dsh");
}

/**
 * Per-session configuration persisted as one JSON document.
 *
 * Writes are debounced and atomic (tmp + rename) because the file lives under
 * `$DSH_HOME`, right next to the session store: a half-written file there is a
 * boot problem, not just a lost setting.
 */
export function createStore(file) {
  let sessions = Object.create(null);
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed !== null && typeof parsed === "object" && parsed.sessions !== null && typeof parsed.sessions === "object") {
      sessions = parsed.sessions;
    }
  } catch {
    /* missing or corrupt: start empty rather than fail the plugin */
  }

  let timer = null;
  const flush = () => {
    timer = null;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, sessions }, null, 2), "utf8");
      renameSync(tmp, file);
    } catch {
      /* never let bookkeeping break a turn */
    }
  };
  const schedule = () => {
    if (timer !== null) return;
    timer = setTimeout(flush, 200);
    timer.unref?.();
  };

  return {
    /** Resolved configuration for one session (defaults filled in). */
    get(sessionId) {
      const raw = sessions[sessionId];
      return raw === undefined ? { ...DEFAULTS } : normalizeConfig(raw);
    },
    /** Replace one session's configuration. */
    set(sessionId, config) {
      sessions[sessionId] = normalizeConfig(config);
      schedule();
      return sessions[sessionId];
    },
    /** Drop one session's configuration (back to defaults). */
    remove(sessionId) {
      delete sessions[sessionId];
      schedule();
    },
    /** Flush pending writes immediately (unload path). */
    flush,
  };
}

/** Build a plain user message exactly as the durable log expects it. */
export function userMessage(text) {
  const content = Object.freeze([Object.freeze({ type: "text", text })]);
  return Object.freeze({
    id: randomUUID(),
    role: "user",
    content,
    source: Object.freeze({ kind: "user" }),
  });
}

/**
 * The retry state machine.
 *
 * One entry per session id:
 *   attempts  — how many retries were already sent for the current error streak
 *   timer     — armed delay, or null
 *   fireAt    — epoch ms the armed delay fires at, or null
 *   outcome   — human-readable last settlement (drives the popover status line)
 *
 * `agents` is the Host agent registry (`ctx.agents`): only a live agent can be
 * handed a follow-up message.
 */
export function createEngine({
  store,
  agents,
  log = () => {},
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimerFn = (timer) => clearTimeout(timer),
}) {
  const states = new Map();
  /** Ids of messages this engine queued, so they are not read as human input. */
  const ownMessages = new Set();

  function state(sessionId) {
    let entry = states.get(sessionId);
    if (entry === undefined) {
      entry = { attempts: 0, timer: null, fireAt: null, outcome: "idle", attemptsLimitLogged: false };
      states.set(sessionId, entry);
    }
    return entry;
  }

  function clearTimer(entry) {
    if (entry.timer !== null) {
      clearTimerFn(entry.timer);
      entry.timer = null;
    }
    entry.fireAt = null;
  }

  function disarm(sessionId) {
    const entry = states.get(sessionId);
    if (entry === undefined) return;
    clearTimer(entry);
    if (entry.outcome === "waiting") entry.outcome = "idle";
  }

  function reset(sessionId) {
    const entry = states.get(sessionId);
    if (entry === undefined) return;
    clearTimer(entry);
    entry.attempts = 0;
    entry.outcome = "idle";
    entry.attemptsLimitLogged = false;
  }

  /** Queue the configured message into the session. Returns the settlement. */
  function send(sessionId) {
    const entry = state(sessionId);
    const config = store.get(sessionId);
    const agent = agents.get(sessionId);
    if (agent === undefined || agent === null) {
      entry.outcome = "no-agent";
      log("warn", `session ${sessionId} has no live agent; retry skipped`);
      return "no-agent";
    }
    const message = userMessage(config.message);
    ownMessages.add(message.id);
    try {
      agent.followup(message);
    } catch (error) {
      entry.outcome = "send-failed";
      log("warn", `could not queue retry for session ${sessionId}: ${errorText(error)}`);
      return "send-failed";
    }
    entry.attempts += 1;
    entry.outcome = "sent";
    entry.fireAt = null;
    log("info", `retry ${entry.attempts}/${config.maxAttempts} queued for session ${sessionId}`);
    return "sent";
  }

  /** Arm the configured delay for one errored session. */
  function arm(sessionId) {
    const entry = state(sessionId);
    if (entry.timer !== null) return;
    const config = store.get(sessionId);
    if (!config.enabled) return;
    if (entry.attempts >= config.maxAttempts) {
      entry.outcome = "exhausted";
      entry.fireAt = null;
      if (!entry.attemptsLimitLogged) {
        entry.attemptsLimitLogged = true;
        log("info", `session ${sessionId} reached its retry limit (${config.maxAttempts})`);
      }
      return;
    }
    const delayMs = config.delaySec * 1000;
    entry.fireAt = now() + delayMs;
    entry.outcome = "waiting";
    entry.timer = setTimer(() => {
      entry.timer = null;
      entry.fireAt = null;
      send(sessionId);
    }, delayMs);
    entry.timer.unref?.();
  }

  /** Session event sink — the only entry point the plugin wires up. */
  function onSessionEvent(session, event) {
    const sessionId = session?.id;
    if (typeof sessionId !== "string" || event === null || typeof event !== "object") return;
    if (isSubagent(session)) return;

    if (event.type === "turn/start") {
      // Someone (the human, a cron, or another plugin) is already driving this
      // turn: an armed retry would arrive as a duplicate prompt.
      disarm(sessionId);
      return;
    }

    if (event.type === "user/message") {
      const id = event.data?.id;
      if (typeof id === "string" && ownMessages.has(id)) return;
      if (event.data?.source?.kind !== "user") return;
      // A real human prompt: the user is back in charge of this conversation.
      reset(sessionId);
      return;
    }

    if (event.type !== "turn/end") return;
    const kind = event.data?.reason?.kind;
    if (typeof kind !== "string") return;

    if (TRIGGER_REASONS.has(kind)) {
      arm(sessionId);
      return;
    }
    if (SUCCESS_REASONS.has(kind)) reset(sessionId);
  }

  function status(sessionId) {
    const entry = states.get(sessionId);
    const config = store.get(sessionId);
    return {
      enabled: config.enabled,
      delaySec: config.delaySec,
      maxAttempts: config.maxAttempts,
      message: config.message,
      attempts: entry?.attempts ?? 0,
      fireAt: entry?.fireAt ?? null,
      outcome: entry?.outcome ?? "idle",
      serverNow: now(),
    };
  }

  return {
    onSessionEvent,
    status,
    /** Fire now, ignoring the remaining delay (the popover's "立即重试"). */
    fireNow(sessionId) {
      const entry = state(sessionId);
      clearTimer(entry);
      const outcome = send(sessionId);
      return { outcome, status: status(sessionId) };
    },
    /** Re-read a session's configuration; call after a write. */
    configure(sessionId, patch) {
      const config = store.set(sessionId, { ...store.get(sessionId), ...patch });
      const entry = state(sessionId);
      if (!config.enabled) {
        clearTimer(entry);
        entry.outcome = "idle";
        return config;
      }
      // Re-arm against the new delay when a retry was already waiting.
      if (entry.outcome === "waiting") {
        clearTimer(entry);
        arm(sessionId);
      }
      return config;
    },
    /** Cancel a waiting retry (popover's "停止等待"). */
    cancel(sessionId) {
      const entry = state(sessionId);
      clearTimer(entry);
      entry.outcome = "idle";
      return status(sessionId);
    },
    reset,
    dispose() {
      for (const entry of states.values()) clearTimer(entry);
      states.clear();
    },
  };
}

function isSubagent(session) {
  const header = session?.header;
  if (header === undefined || header === null) return false;
  if (header.origin === "subagent") return true;
  return (header.delegationDepth ?? 0) > 0;
}

function errorText(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Same-origin, loopback-only fence for the control routes. */
export function isTrustedRequest(req) {
  const host = req.headers.host;
  if (typeof host !== "string") return false;
  let hostUrl;
  try {
    hostUrl = new URL(`http://${host}`);
  } catch {
    return false;
  }
  if (!/^(127\.0\.0\.1|localhost|\[::1\]|::1)$/i.test(hostUrl.hostname)) return false;
  if (req.headers["sec-fetch-site"] === "cross-site") return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === hostUrl.host;
  } catch {
    return false;
  }
}

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

function writeJson(res, status, body) {
  res.writeHead(status, JSON_HEADERS);
  res.end(JSON.stringify(body));
}

async function readJsonBody(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("body-too-large");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function route(engine) {
  return {
    /** GET ?session=<id> — the popover's whole view. */
    state: {
      kind: "exact",
      path: `${ROUTE_PREFIX}/state`,
      handler: (req, res) => {
        if (!isTrustedRequest(req)) return writeJson(res, 403, { ok: false, code: "forbidden" });
        if (req.method !== "GET" && req.method !== "HEAD") {
          return writeJson(res, 405, { ok: false, code: "method-not-allowed" });
        }
        const sessionId = new URL(req.url ?? "", "http://127.0.0.1").searchParams.get("session");
        if (sessionId === null || sessionId === "") {
          return writeJson(res, 400, { ok: false, code: "missing-session" });
        }
        writeJson(res, 200, { ok: true, version: VERSION, ...engine.status(sessionId) });
      },
    },
    /** POST { session, patch } — save this conversation's configuration. */
    config: {
      kind: "exact",
      path: `${ROUTE_PREFIX}/config`,
      handler: async (req, res) => {
        if (!isTrustedRequest(req)) return writeJson(res, 403, { ok: false, code: "forbidden" });
        if (req.method !== "POST") return writeJson(res, 405, { ok: false, code: "method-not-allowed" });
        try {
          const body = await readJsonBody(req);
          if (typeof body?.session !== "string" || body.session === "") {
            return writeJson(res, 400, { ok: false, code: "missing-session" });
          }
          engine.configure(body.session, body.patch ?? {});
          return writeJson(res, 200, { ok: true, version: VERSION, ...engine.status(body.session) });
        } catch (error) {
          return writeJson(res, 400, { ok: false, code: "bad-request", error: errorText(error) });
        }
      },
    },
    /** POST { session, action: 'now' | 'cancel' } — manual override. */
    action: {
      kind: "exact",
      path: `${ROUTE_PREFIX}/action`,
      handler: async (req, res) => {
        if (!isTrustedRequest(req)) return writeJson(res, 403, { ok: false, code: "forbidden" });
        if (req.method !== "POST") return writeJson(res, 405, { ok: false, code: "method-not-allowed" });
        try {
          const body = await readJsonBody(req);
          if (typeof body?.session !== "string" || body.session === "") {
            return writeJson(res, 400, { ok: false, code: "missing-session" });
          }
          if (body.action === "now") {
            const result = engine.fireNow(body.session);
            return writeJson(res, 200, { ok: true, version: VERSION, ...result.status, outcome: result.outcome });
          }
          if (body.action === "cancel") {
            return writeJson(res, 200, { ok: true, version: VERSION, ...engine.cancel(body.session) });
          }
          return writeJson(res, 400, { ok: false, code: "unknown-action" });
        } catch (error) {
          return writeJson(res, 400, { ok: false, code: "bad-request", error: errorText(error) });
        }
      },
    },
  };
}

export function apply(ctx) {
  const store = createStore(join(dshHome(), "auto-retry", "config.json"));
  const logger = ctx.logger;
  const log = (level, message) => {
    try {
      if (level === "warn") logger?.warn?.(`${TAG} ${message}`);
      else logger?.info?.(`${TAG} ${message}`);
    } catch {
      /* logging must never break retry */
    }
  };

  const engine = createEngine({ store, agents: ctx.agents, log });

  ctx.effect(() => {
    const disposers = [];
    try {
      const routes = route(engine);
      for (const spec of Object.values(routes)) {
        disposers.push(ctx.webServer.register(spec));
      }
    } catch (error) {
      log("warn", `could not register control routes: ${errorText(error)}`);
    }
    disposers.push(ctx.on("session/event", (session, event) => {
      try {
        engine.onSessionEvent(session, event);
      } catch (error) {
        log("warn", `session event failed: ${errorText(error)}`);
      }
    }));
    return () => {
      for (const dispose of disposers) {
        try {
          dispose?.();
        } catch {
          /* ignore */
        }
      }
      engine.dispose();
      store.flush();
    };
  }, "dsh-auto-retry: engine");

  log("info", `v${VERSION} ready`);
}
