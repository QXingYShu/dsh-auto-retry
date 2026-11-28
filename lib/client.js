window.__ModuleLoader__.load({
  id: "dsh-auto-retry",
  factory: (require) => {
    // ---------------------------------------------------------------------
    // dsh-auto-retry — Web half.
    //
    // Adds one icon button to the conversation header (the same list seat the
    // shipped Schedule entry uses). The button opens a popover whose values are
    // stored per conversation ON THE HOST: this half only reads and writes
    // /api/dsh-auto-retry/* over same-origin fetch, so the configuration
    // survives a UI reload and the retry timer keeps running while the user is
    // in another conversation.
    // ---------------------------------------------------------------------
    var module = { exports: {} };
    var exports = module.exports;
    "use strict";

    var React = require("react");
    var h = React.createElement;

    var ReactDOM = null;
    try {
      ReactDOM = require("react-dom");
    } catch (error) {
      ReactDOM = null;
    }

    var ROUTE = "/api/dsh-auto-retry";
    var SLOT = "conversation.session.header.utilities";
    var CSS_ID = "dsh-auto-retry/style.css";
    var VERSION = "0.1.0";
    var POLL_MS = 1200;
    var SAVE_DEBOUNCE_MS = 350;

    // ------------------------------------------------------------------- css
    var CSS = [
      ".dar-root{position:relative;display:inline-flex;align-items:center;margin-left:2px}",
      ".dar-trigger{display:inline-flex;flex:none;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:28px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}",
      ".dar-trigger:hover{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-interactive-bg-hover)}",
      ".dar-trigger:focus-visible{outline:1px solid var(--dsw-alias-state-business-primary);outline-offset:1px}",
      ".dar-trigger[data-on='true']{color:var(--dsw-alias-state-business-primary)}",
      ".dar-trigger[data-waiting='true']{color:var(--dsw-alias-state-warn-primary)}",
      ".dar-dot{position:absolute;top:4px;right:4px;width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-state-warn-primary)}",
      ".dar-pop{position:fixed;z-index:2147483000;box-sizing:border-box;width:296px;max-width:calc(100vw - 24px);padding:12px;border:1px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-bg-overlay,#fff);box-shadow:var(--dsw-elevation-prominent,0 8px 24px rgba(0,0,0,.16));color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family,system-ui);font-size:13px;line-height:1.5;display:flex;flex-direction:column;gap:10px}",
      ".dar-head{display:flex;align-items:center;justify-content:space-between;gap:8px}",
      ".dar-title{font-weight:600;font-size:13px}",
      ".dar-sub{color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:400}",
      ".dar-row{display:flex;align-items:center;justify-content:space-between;gap:8px}",
      ".dar-label{color:var(--dsw-alias-label-secondary);font-size:12px;flex:none}",
      ".dar-input{box-sizing:border-box;width:112px;height:26px;padding:0 7px;border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-specific-input-major,#fff);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;outline:none}",
      ".dar-input:focus{border-color:var(--dsw-alias-state-business-primary)}",
      ".dar-input[data-wide='true']{width:100%}",
      ".dar-switch{appearance:none;-webkit-appearance:none;position:relative;width:34px;height:20px;margin:0;border-radius:20px;background:var(--dsw-alias-border-l3,#d0d0d0);cursor:pointer;transition:background .15s ease;flex:none}",
      ".dar-switch:checked{background:var(--dsw-alias-state-business-primary,#3b7ddd)}",
      ".dar-switch::after{content:'';position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .15s ease;box-shadow:0 1px 2px rgba(0,0,0,.25)}",
      ".dar-switch:checked::after{transform:translateX(14px)}",
      ".dar-status{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1.45;min-height:16px}",
      ".dar-status[data-tone='warn']{color:var(--dsw-alias-state-warn-primary,#b26a00)}",
      ".dar-status[data-tone='bad']{color:var(--dsw-alias-state-error-primary,#d33)}",
      ".dar-status[data-tone='ok']{color:var(--dsw-alias-state-success-primary,#2e7d32)}",
      ".dar-actions{display:flex;gap:6px;justify-content:flex-end;border-top:1px solid var(--dsw-alias-border-l3);padding-top:9px}",
      ".dar-btn{height:26px;padding:0 10px;border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-button-elevated-fill,transparent);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}",
      ".dar-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}",
      ".dar-btn:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}",
    ].join("\n");

    function ensureCss() {
      try {
        if (document.querySelector('style[data-plugin-css="' + CSS_ID + '"]') !== null) return;
        var tag = document.createElement("style");
        tag.dataset.plugin = "dsh-auto-retry";
        tag.dataset.pluginCss = CSS_ID;
        tag.textContent = CSS;
        document.head.appendChild(tag);
      } catch (error) {
        /* styles are cosmetic */
      }
    }

    // ------------------------------------------------------------------- api
    function call(path, init) {
      var options = init || {};
      options.credentials = "same-origin";
      options.headers = Object.assign({ "content-type": "application/json" }, options.headers || {});
      return window
        .fetch(ROUTE + path, options)
        .then(function (response) {
          return response.json().then(function (body) {
            if (!response.ok || body === null || body.ok !== true) {
              var code = (body && (body.code || body.error)) || "http-" + response.status;
              throw new Error(String(code));
            }
            return body;
          });
        });
    }

    function readState(sessionId) {
      return call("/state?session=" + encodeURIComponent(sessionId), { method: "GET" });
    }

    function writeConfig(sessionId, patch) {
      return call("/config", {
        method: "POST",
        body: JSON.stringify({ session: sessionId, patch: patch }),
      });
    }

    function action(sessionId, name) {
      return call("/action", {
        method: "POST",
        body: JSON.stringify({ session: sessionId, action: name }),
      });
    }

    // ----------------------------------------------------------------- icon
    function RetryIcon() {
      return h(
        "svg",
        { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true" },
        h("path", {
          d: "M13.2 6.4A5.4 5.4 0 1 0 13 9.9",
          stroke: "currentColor",
          strokeWidth: 1.4,
          strokeLinecap: "round",
        }),
        h("path", {
          d: "M13.4 2.9v3.7h-3.7",
          stroke: "currentColor",
          strokeWidth: 1.4,
          strokeLinecap: "round",
          strokeLinejoin: "round",
        }),
      );
    }

    // -------------------------------------------------------------- popover
    function describe(state) {
      if (state === null) return { text: "读取中…", tone: "muted" };
      if (state.outcome === "no-agent") return { text: "上次未能重试：会话不在运行状态（宿主未持有该会话）", tone: "bad" };
      if (state.outcome === "send-failed") return { text: "上次重试发送失败，请查看宿主日志", tone: "bad" };
      if (state.outcome === "exhausted") return { text: "已达到最大重试次数（" + state.maxAttempts + " 次），等你处理", tone: "bad" };
      if (state.outcome === "waiting" && typeof state.fireAt === "number") {
        var seconds = Math.max(0, Math.round((state.fireAt - Date.now()) / 1000));
        return {
          text: "将于 " + seconds + " 秒后重试（第 " + (state.attempts + 1) + "/" + state.maxAttempts + " 次）",
          tone: "warn",
        };
      }
      if (state.outcome === "sent") return { text: "已重试 " + state.attempts + "/" + state.maxAttempts + " 次", tone: "ok" };
      if (!state.enabled) return { text: "未启用：这个对话出错后不会自动重试", tone: "muted" };
      return { text: "已启用，等待任务出错", tone: "muted" };
    }

    function Popover(props) {
      var sessionId = props.sessionId;
      var anchor = props.anchor;
      var onClose = props.onClose;
      var rootRef = React.useRef(null);
      var stateBox = React.useState(null);
      var state = stateBox[0];
      var setState = stateBox[1];
      var errorBox = React.useState(null);
      var error = errorBox[0];
      var setError = errorBox[1];
      var saveTimer = React.useRef(null);

      React.useEffect(function () {
        var alive = true;
        function load() {
          readState(sessionId)
            .then(function (body) {
              if (!alive) return;
              setError(null);
              setState(function (prev) {
                if (prev === null) return body;
                // Polling refreshes the live half only; the editable fields are
                // owned by the user until a save answers.
                return Object.assign({}, prev, {
                  attempts: body.attempts,
                  fireAt: body.fireAt,
                  outcome: body.outcome,
                  enabled: body.enabled,
                  serverNow: body.serverNow,
                });
              });
            })
            .catch(function (cause) {
              if (!alive) return;
              setError(String(cause && cause.message ? cause.message : cause));
            });
        }
        load();
        var timer = window.setInterval(load, POLL_MS);
        return function () {
          alive = false;
          window.clearInterval(timer);
          if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
        };
      }, [sessionId]);

      React.useEffect(function () {
        function onPointer(event) {
          if (rootRef.current !== null && rootRef.current.contains(event.target)) return;
          onClose();
        }
        function onKey(event) {
          if (event.key === "Escape") onClose();
        }
        document.addEventListener("pointerdown", onPointer, true);
        document.addEventListener("keydown", onKey, true);
        return function () {
          document.removeEventListener("pointerdown", onPointer, true);
          document.removeEventListener("keydown", onKey, true);
        };
      }, [onClose]);

      function save(patch) {
        setState(function (prev) {
          return prev === null ? prev : Object.assign({}, prev, patch);
        });
        if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(function () {
          saveTimer.current = null;
          writeConfig(sessionId, patch)
            .then(function (body) {
              setError(null);
              setState(function (prev) {
                return Object.assign({}, prev || body, {
                  enabled: body.enabled,
                  delaySec: body.delaySec,
                  maxAttempts: body.maxAttempts,
                  message: body.message,
                  attempts: body.attempts,
                  fireAt: body.fireAt,
                  outcome: body.outcome,
                  serverNow: body.serverNow,
                });
              });
            })
            .catch(function (cause) {
              setError(String(cause && cause.message ? cause.message : cause));
            });
        }, SAVE_DEBOUNCE_MS);
      }

      function run(name) {
        action(sessionId, name)
          .then(function (body) {
            setError(null);
            setState(function (prev) {
              return Object.assign({}, prev || {}, {
                attempts: body.attempts,
                fireAt: body.fireAt,
                outcome: body.outcome,
                serverNow: body.serverNow,
              });
            });
          })
          .catch(function (cause) {
            setError(String(cause && cause.message ? cause.message : cause));
          });
      }

      var info = describe(state);
      var style = {
        top: anchor.top,
        right: Math.max(8, window.innerWidth - anchor.right),
      };

      var body = h(
        "div",
        { ref: rootRef, className: "dar-pop", style: style, role: "dialog", "aria-label": "出错自动重试" },
        h(
          "div",
          { className: "dar-head" },
          h(
            "div",
            null,
            h("div", { className: "dar-title" }, "出错自动重试"),
            h("div", { className: "dar-sub" }, "仅对这个对话生效 · v" + VERSION),
          ),
          h("input", {
            type: "checkbox",
            className: "dar-switch",
            checked: state !== null && state.enabled === true,
            "aria-label": "启用出错自动重试",
            disabled: state === null,
            onChange: function (event) {
              save({ enabled: event.target.checked });
            },
          }),
        ),
        h(
          "div",
          { className: "dar-row" },
          h("span", { className: "dar-label" }, "延迟（秒）"),
          h("input", {
            className: "dar-input",
            type: "number",
            min: 1,
            max: 3600,
            step: 5,
            value: state === null ? "" : String(state.delaySec),
            disabled: state === null,
            onChange: function (event) {
              var value = Number(event.target.value);
              if (!Number.isFinite(value)) return;
              save({ delaySec: value });
            },
          }),
        ),
        h(
          "div",
          { className: "dar-row" },
          h("span", { className: "dar-label" }, "最多重试"),
          h("input", {
            className: "dar-input",
            type: "number",
            min: 1,
            max: 50,
            step: 1,
            value: state === null ? "" : String(state.maxAttempts),
            disabled: state === null,
            onChange: function (event) {
              var value = Number(event.target.value);
              if (!Number.isFinite(value)) return;
              save({ maxAttempts: value });
            },
          }),
        ),
        h(
          "div",
          { className: "dar-row", style: { alignItems: "flex-start" } },
          h("span", { className: "dar-label", style: { paddingTop: 4 } }, "发送内容"),
          h("textarea", {
            className: "dar-input",
            "data-wide": "true",
            rows: 2,
            maxLength: 500,
            style: { width: "186px", height: "auto", padding: "5px 7px", resize: "vertical", minHeight: 44 },
            value: state === null ? "" : state.message,
            disabled: state === null,
            onChange: function (event) {
              save({ message: event.target.value });
            },
          }),
        ),
        h(
          "div",
          { className: "dar-status", "data-tone": info.tone === "warn" ? "warn" : info.tone === "bad" ? "bad" : info.tone === "ok" ? "ok" : undefined },
          error !== null ? "宿主接口不可用：" + error : info.text,
        ),
        h(
          "div",
          { className: "dar-actions" },
          h(
            "button",
            {
              type: "button",
              className: "dar-btn",
              disabled: state === null,
              onClick: function () {
                run("cancel");
              },
            },
            "停止等待",
          ),
          h(
            "button",
            {
              type: "button",
              className: "dar-btn",
              disabled: state === null,
              onClick: function () {
                run("now");
              },
            },
            "立即重试",
          ),
        ),
      );

      if (ReactDOM !== null && typeof ReactDOM.createPortal === "function") {
        return ReactDOM.createPortal(body, document.body);
      }
      return body;
    }

    // -------------------------------------------------------- header action
    function AutoRetryAction(props) {
      var sessionId = props.sessionId || (props.scope && props.scope.sessionId) || props.session;
      var openBox = React.useState(false);
      var open = openBox[0];
      var setOpen = openBox[1];
      var anchorBox = React.useState({ top: 0, right: 0 });
      var anchor = anchorBox[0];
      var setAnchor = anchorBox[1];
      var liveBox = React.useState({ enabled: false, outcome: "idle" });
      var live = liveBox[0];
      var setLive = liveBox[1];
      var buttonRef = React.useRef(null);

      // The trigger itself reports the state, so an armed/conversation can be
      // seen without opening the popover.
      React.useEffect(function () {
        if (typeof sessionId !== "string" || sessionId === "") return undefined;
        var alive = true;
        function load() {
          readState(sessionId)
            .then(function (body) {
              if (!alive) return;
              setLive({ enabled: body.enabled === true, outcome: body.outcome });
            })
            .catch(function () {
              /* the popover surfaces transport problems */
            });
        }
        load();
        var timer = window.setInterval(load, open ? POLL_MS : 5000);
        return function () {
          alive = false;
          window.clearInterval(timer);
        };
      }, [sessionId, open]);

      if (typeof sessionId !== "string" || sessionId === "") return null;

      function toggle() {
        var rect = buttonRef.current ? buttonRef.current.getBoundingClientRect() : { bottom: 0, right: 0 };
        setAnchor({ top: rect.bottom + 6, right: rect.right });
        setOpen(!open);
      }

      var waiting = live.outcome === "waiting";

      return h(
        "div",
        { className: "dar-root" },
        h(
          "button",
          {
            ref: buttonRef,
            type: "button",
            className: "dar-trigger",
            "data-on": live.enabled ? "true" : "false",
            "data-waiting": waiting ? "true" : "false",
            "aria-haspopup": "dialog",
            "aria-expanded": open,
            "aria-label": live.enabled ? "出错自动重试（已启用）" : "出错自动重试（未启用）",
            title: live.enabled ? "出错自动重试 · 已启用" : "出错自动重试",
            onClick: toggle,
          },
          h(RetryIcon),
          waiting ? h("span", { className: "dar-dot" }) : null,
        ),
        open
          ? h(Popover, {
              sessionId: sessionId,
              anchor: anchor,
              onClose: function () {
                setOpen(false);
              },
            })
          : null,
      );
    }

    // ------------------------------------------------------------------ apply
    exports.inject = ["slots"];

    // No-op in production; lets the smoke test render the popover directly,
    // because a closed popover never mounts without a DOM event.
    exports.__internals = { Popover: Popover, AutoRetryAction: AutoRetryAction };

    exports.apply = function apply(ctx) {
      if (ctx === null || ctx === undefined) return;
      var slots = ctx.slots;
      if ((slots === undefined || slots === null) && typeof ctx.get === "function") {
        try {
          slots = ctx.get("slots");
        } catch (error) {
          slots = undefined;
        }
      }
      if (slots === null || slots === undefined || typeof slots.register !== "function") return;

      ensureCss();

      var registered = false;
      var register = function () {
        if (registered) return undefined;
        try {
          var dispose = slots.register(
            { name: SLOT, id: "auto-retry", order: -6 },
            AutoRetryAction,
          );
          registered = true;
          return dispose;
        } catch (error) {
          // The header slot is declared by ui-conversation, so a failure here
          // is either "not mounted yet" or a real spec problem; say which.
          try {
            console.warn("[dsh-auto-retry] slot registration failed", error);
          } catch (inner) {}
          return undefined;
        }
      };

      var stop = null;
      try {
        stop = slots.inject(SLOT, register);
      } catch (error) {
        stop = null;
      }

      // Same belt-and-braces the other local plugins use: if the header had not
      // declared the seat yet, try again shortly instead of never appearing.
      var timers = [];
      if (!registered) {
        [400, 1500, 4000].forEach(function (delay) {
          timers.push(
            window.setTimeout(function () {
              register();
            }, delay),
          );
        });
      }

      var dispose = function () {
        registered = true;
        for (var i = 0; i < timers.length; i++) window.clearTimeout(timers[i]);
        timers.length = 0;
        try {
          if (typeof stop === "function") stop();
        } catch (error) {}
      };

      if (typeof ctx.effect === "function") {
        ctx.effect(function () {
          return dispose;
        }, "dsh-auto-retry: header entry");
      }
    };

    return module.exports;
  },
});
