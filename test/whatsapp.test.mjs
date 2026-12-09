import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import * as nodeModule from "node:module";
import { randomUUID } from "node:crypto";

const source = await fs.readFile(new URL("../src/whatsapp.ts", import.meta.url), "utf8");
const javascript = nodeModule.stripTypeScriptTypes
  ? nodeModule.stripTypeScriptTypes(source)
  : (await import("typescript")).transpileModule(source, {
      compilerOptions: { module: 99, target: 9 },
    }).outputText;
const reasons = {
  loggedOut: 401, forbidden: 403, connectionLost: 408, timedOut: 408,
  multideviceMismatch: 411, connectionClosed: 428, connectionReplaced: 440,
  badSession: 500, restartRequired: 515,
};
const version = [2, 3000, 1056491763];
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

async function harness(options = {}) {
  const timers = new Map();
  const sockets = [];
  const events = [];
  const deleted = [];
  const requests = [];
  const saved = [];
  const metrics = [];
  let timerId = 0;
  let authLoads = 0;
  const persistedAuth = { creds: { registered: true, testSecret: "PRIVATE_AUTH" } };
  const context = vm.createContext({
    Buffer, AbortSignal, Error, TypeError, Promise,
    process: { cwd: () => "/isolated-test", env: { WA_VERSION: options.override || "" } },
    console: { log(line) { try { metrics.push(JSON.parse(line)); } catch {} }, warn() {}, error() {} },
    setInterval: () => ++timerId,
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    fetch: async (url, init) => {
      requests.push({ url, init });
      if (options.fetch) return options.fetch(requests.length);
      return { ok: true, json: async () => ({ version }) };
    },
  });
  const makeSocket = (config) => {
    const handlers = new Map();
    const ev = {
      on(name, fn) { const list = handlers.get(name) || []; list.push(fn); handlers.set(name, list); },
      removeAllListeners(name) { handlers.delete(name); },
      async emit(name, data) { await Promise.all((handlers.get(name) || []).map((fn) => fn(data))); },
    };
    const socket = {
      config, ev, closed: false, sent: [],
      async sendMessage(jid, content) {
        assert.equal(this.closed, false, "must never send on a closed socket");
        this.sent.push({ jid, content });
        return { key: { id: "sent-" + this.sent.length } };
      },
      end() {
        if (this.closed) return;
        this.closed = true;
        void ev.emit("connection.update", { connection: "close" });
        ev.removeAllListeners("connection.update");
      },
      async close(code) {
        if (this.closed) return;
        this.closed = true;
        const closing = ev.emit("connection.update", {
          connection: "close",
          lastDisconnect: { error: { message: "Connection Failure", output: { statusCode: code }, data: { reason: String(code) } } },
        });
        ev.removeAllListeners("connection.update");
        await closing;
      },
      async open() { await ev.emit("connection.update", { connection: "open" }); },
    };
    sockets.push(socket);
    return socket;
  };
  const modules = {
    "node:crypto": { randomUUID },
    "@whiskeysockets/baileys": {
      default: makeSocket,
      useMultiFileAuthState: async () => {
        authLoads++;
        if (options.authGate) await options.authGate.promise;
        return {
          state: persistedAuth,
          saveCreds: async () => {
            if (options.saveGate) await options.saveGate.promise;
            if (options.saveFails) throw new Error("PRIVATE_CREDENTIAL_WRITE_FAILURE");
            saved.push("saved");
          },
        };
      },
      DisconnectReason: reasons,
      downloadMediaMessage: async () => Buffer.from("media"),
      WASocket: undefined, proto: {},
    },
    "qrcode-terminal": { default: { generate() {} } },
    "@hapi/boom": { Boom: Error },
    path: { default: path.posix },
    fs: { default: {
      mkdirSync() {},
      rmSync(directory) {
        if (options.deleteFails) throw new Error("delete failed");
        deleted.push(directory);
      },
    } },
    "./transcribe.js": { transcribeAudio: async () => "transcription" },
    "./events.js": { bus: { emit: (...args) => events.push(args) } },
    "./whitelist.js": { checkAllowed: () => ({ allowed: true, matchType: "exact" }) },
  };
  const module = new vm.SourceTextModule(javascript, { context, identifier: "whatsapp.ts" });
  await module.link(async (specifier) => {
    const exports = modules[specifier];
    assert.ok(exports, "Unexpected import: " + specifier);
    const synthetic = new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
    }, { context });
    return synthetic;
  });
  await module.evaluate();
  return {
    api: module.namespace, timers, sockets, events, deleted, requests, saved, metrics,
    get authLoads() { return authLoads; },
    get live() { return sockets.filter((s) => !s.closed).length; },
    get delays() { return [...timers.values()].map((t) => t.ms); },
    async fire(ms) {
      const entry = [...timers].find(([, t]) => ms === undefined || t.ms === ms);
      assert.ok(entry, "Expected pending timer: " + ms);
      const [id, timer] = entry; timers.delete(id); timer.fn(); await tick();
    },
  };
}

test("uses the current manifest, not the removed upstream URL", async () => {
  const h = await harness();
  await h.api.startWhatsApp(() => {});
  assert.match(h.requests[0].url, /master\/packages\/baileys\/src\/Defaults\/baileys-version.json$/);
  assert.ok(h.requests[0].init.signal);
  assert.deepEqual(Array.from(h.sockets[0].config.version), version);
});

test("a failed version lookup never creates a socket with a stale fallback", async () => {
  const h = await harness({ fetch: async (n) => n === 1
    ? { ok: false, status: 404 }
    : { ok: true, json: async () => ({ version }) } });
  await h.api.startWhatsApp(() => {});
  assert.equal(h.sockets.length, 0);
  assert.deepEqual(h.delays, [3000]);
  assert.ok(h.events.some((e) => String(e[2]).includes("HTTP 404")));
  await h.fire();
  assert.equal(h.sockets.length, 1);
});

test("invalid manifest data stops visibly without a socket or infinite retries", async () => {
  const h = await harness({ fetch: async () => ({ ok: true, json: async () => ({ version: [2, -1, 5] }) }) });
  await h.api.startWhatsApp(() => {});
  assert.equal(h.sockets.length, 0);
  assert.equal(h.timers.size, 0);
  assert.ok(h.events.some((e) => e[1] === "close" && e[2]));
});

test("explicit validated WA_VERSION works without a network lookup", async () => {
  const h = await harness({ override: "2.3000.1234567890" });
  await h.api.startWhatsApp(() => {});
  assert.equal(h.requests.length, 0);
  assert.deepEqual(Array.from(h.sockets[0].config.version), [2, 3000, 1234567890]);
});

test("invalid WA_VERSION is rejected rather than retried", async () => {
  const h = await harness({ override: "2..bad" });
  await h.api.startWhatsApp(() => {});
  assert.equal(h.sockets.length, 0);
  assert.equal(h.requests.length, 0);
  assert.equal(h.timers.size, 0);
});

test("concurrent starts share a single authentication load and socket", async () => {
  const gate = deferred();
  const h = await harness({ authGate: gate });
  const first = h.api.startWhatsApp(() => {});
  const second = h.api.startWhatsApp(() => {});
  await tick();
  assert.equal(h.authLoads, 1);
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(h.live, 1);
});

test("manual reconnect cancels an older scheduled retry", async () => {
  const h = await harness();
  await h.api.startWhatsApp(() => {});
  await h.sockets[0].close(408);
  assert.deepEqual(h.delays, [3000]);
  await h.api.forceReconnect();
  assert.equal(h.timers.size, 0);
  assert.equal(h.live, 1);
  assert.equal(h.sockets.length, 2);
});

test("new QR cancels an older retry and only deletes the auth directory", async () => {
  const h = await harness();
  await h.api.startWhatsApp(() => {});
  await h.sockets[0].close(405);
  await h.api.forceNewQR();
  assert.equal(h.timers.size, 0);
  assert.equal(h.live, 1);
  assert.deepEqual(h.deleted, ["/isolated-test/data/auth"]);
});

test("concurrent reconnect and new-QR requests are serialized", async () => {
  const h = await harness();
  await h.api.startWhatsApp(() => {});
  await Promise.all([h.api.forceReconnect(), h.api.forceNewQR(), h.api.forceReconnect()]);
  assert.equal(h.live, 1);
  assert.equal(h.deleted.length, 1);
});

test("transient failures back off and cap at one attempt per minute", async () => {
  const h = await harness();
  await h.api.startWhatsApp(() => {});
  for (const delay of [3000, 10000, 30000, 60000, 60000]) {
    await h.sockets.at(-1).close(408);
    assert.deepEqual(h.delays, [delay]);
    await h.fire();
    assert.equal(h.live, 1);
  }
  assert.equal(h.requests.length, 1, "reuse the fetched version on ordinary network failures");
  assert.equal(h.deleted.length, 0);
});

test("three consecutive 405 rejections stop retries and preserve auth", async () => {
  const h = await harness();
  await h.api.startWhatsApp(() => {});
  for (let attempt = 0; attempt < 3; attempt++) {
    await h.sockets.at(-1).close(405);
    if (attempt < 2) await h.fire();
  }
  assert.equal(h.timers.size, 0);
  assert.equal(h.requests.length, 3, "refresh the manifest after each rejected version");
  assert.equal(h.deleted.length, 0);
  assert.ok(h.events.some((e) => String(e[2]).includes("3 veces (405)")));
});

test("logout, conflict and terminal errors stop without deleting credentials", async () => {
  for (const code of [401, 403, 411, 440]) {
    const h = await harness();
    await h.api.startWhatsApp(() => {});
    await h.sockets[0].close(code);
    assert.equal(h.timers.size, 0, "code " + code);
    assert.equal(h.deleted.length, 0, "code " + code);
    await h.api.forceReconnect();
    assert.equal(h.live, 1);
  }
});

test("515 requests one controlled restart", async () => {
  const h = await harness();
  await h.api.startWhatsApp(() => {});
  await h.sockets[0].close(515);
  assert.deepEqual(h.delays, [1000]);
  await h.fire();
  assert.equal(h.live, 1);
});

test("manual reconnect invalidates an initialization that is still awaiting the network", async () => {
  const gate = deferred();
  const h = await harness({ fetch: async (n) => {
    if (n === 1) await gate.promise;
    return { ok: true, json: async () => ({ version }) };
  } });
  const starting = h.api.startWhatsApp(() => {});
  await tick();
  const reconnecting = h.api.forceReconnect();
  await tick();
  gate.resolve();
  await Promise.all([starting, reconnecting]);
  assert.equal(h.live, 1);
  assert.equal(h.sockets.length, 1);
  assert.equal(h.requests.length, 2);
});

test("stale socket messages are ignored after reconnect", async () => {
  let processed = 0;
  const h = await harness();
  await h.api.startWhatsApp(() => { processed++; });
  const previous = h.sockets[0];
  await h.api.forceReconnect();
  await previous.ev.emit("messages.upsert", {
    messages: [{ key: { remoteJid: "test@s.whatsapp.net", id: "old" }, message: { conversation: "old" } }],
  });
  assert.equal(processed, 0);
  await h.sockets.at(-1).ev.emit("messages.upsert", {
    messages: [{ key: { remoteJid: "test@s.whatsapp.net", id: "new" }, message: { conversation: "new" } }],
  });
  assert.equal(processed, 1);
});

test("text and images are sent only after the connection is open", async () => {
  const h = await harness();
  await h.api.startWhatsApp(() => {});
  assert.equal(await h.api.sendMessage("test", "text"), false);
  assert.equal(await h.api.sendImage("test", Buffer.from("image")), false);
  assert.equal(h.sockets[0].sent.length, 0);
  await h.sockets[0].open();
  assert.equal(await h.api.sendMessage("test", "text"), true);
  assert.equal(await h.api.sendImage("test", Buffer.from("image")), true);
  assert.equal(h.sockets[0].sent.length, 2);
  await h.sockets[0].close(408);
  assert.equal(await h.api.sendMessage("test", "text"), false);
});

test("shutdown cancels retries and closes the socket", async () => {
  const h = await harness();
  await h.api.startWhatsApp(() => {});
  await h.sockets[0].close(408);
  await h.api.stopWhatsApp();
  assert.equal(h.timers.size, 0);
  assert.equal(h.live, 0);
  await h.api.startWhatsApp(() => {});
  assert.equal(h.live, 0, "only an explicit manual reconnect resumes a stopped connection");
});

test("new QR waits for credential writes before removing auth", async () => {
  const gate = deferred();
  const h = await harness({ saveGate: gate });
  await h.api.startWhatsApp(() => {});
  void h.sockets[0].ev.emit("creds.update", {});
  const resetting = h.api.forceNewQR();
  await tick();
  assert.equal(h.deleted.length, 0);
  gate.resolve();
  await resetting;
  assert.equal(h.saved.length, 1);
  assert.equal(h.deleted.length, 1);
  assert.equal(h.live, 1);
});

test("failed auth deletion aborts new QR without launching another socket", async () => {
  const h = await harness({ deleteFails: true });
  await h.api.startWhatsApp(() => {});
  await assert.rejects(h.api.forceNewQR(), /delete failed/);
  assert.equal(h.live, 0);
  assert.equal(h.timers.size, 0);
});

test("a stable connection resets backoff", async () => {
  const h = await harness();
  await h.api.startWhatsApp(() => {});
  await h.sockets[0].close(408);
  await h.fire(3000);
  await h.sockets.at(-1).open();
  await h.fire(30000);
  await h.sockets.at(-1).close(408);
  assert.deepEqual(h.delays, [3000]);
});


test("concurrent starts both handle a failed initialization without rejected promises", async () => {
  const gate = deferred();
  const h = await harness({ fetch: async () => {
    await gate.promise;
    throw new Error("network unavailable");
  } });
  const first = h.api.startWhatsApp(() => {});
  const second = h.api.startWhatsApp(() => {});
  await tick();
  gate.resolve();
  const results = await Promise.allSettled([first, second]);
  assert.ok(results.every((r) => r.status === "fulfilled"));
  assert.equal(h.requests.length, 1);
  assert.equal(h.sockets.length, 0);
  assert.deepEqual(h.delays, [3000]);
});

test("500 after an idle connection reconnects with saved auth and receives the next message", async () => {
  const received = [];
  let notifications = 0;
  const h = await harness();
  h.api.setConnectionErrorCallback(async () => { notifications++; });
  await h.api.startWhatsApp((_jid, text) => received.push(text));
  const auth = h.sockets[0].config.auth;
  await h.sockets[0].open();
  await h.fire(30000);
  await h.sockets[0].close(500);
  assert.deepEqual(h.delays, [3000]);
  await h.fire(3000);
  assert.equal(h.sockets[1].config.auth, auth);
  await h.sockets[1].open();
  await h.sockets[1].ev.emit("messages.upsert", {
    messages: [{ key: { remoteJid: "private@s.whatsapp.net", id: "next" }, message: { conversation: "PRIVATE_TEXT" } }],
  });
  assert.deepEqual(received, ["PRIVATE_TEXT"]);
  assert.equal(h.deleted.length, 0);
  assert.equal(notifications, 0, "transient recovery must preserve active conversations");
  assert.ok(h.metrics.some(m => m.stage === "closed" && m.code === 500));
  assert.ok(h.metrics.some(m => m.stage === "retry_scheduled" && m.delayMs === 3000));
  assert.ok(h.metrics.some(m => m.stage === "open" && m.generation === 2 && m.downtimeMs >= 0));
  assert.equal(new Set(h.metrics.map(m => m.connectionRunId)).size, 1);
  assert.ok(!JSON.stringify(h.metrics).includes("PRIVATE"));
});

test("repeated 500 errors keep one pending reconnect and cap retries at once per minute", async () => {
  const h = await harness();
  await h.api.startWhatsApp(() => {});
  const delays = [3000, 10000, 30000, 60000, 60000, 60000];
  for (const delay of delays) {
    await h.sockets.at(-1).close(500);
    assert.deepEqual(h.delays, [delay]);
    await h.fire(delay);
    assert.equal(h.live, 1);
  }
  assert.equal(h.deleted.length, 0);
  assert.equal(h.metrics.filter(m => m.stage === "stopped").length, 0);
  await h.sockets.at(-1).open();
  await h.fire(30000);
  await h.sockets.at(-1).close(500);
  assert.deepEqual(h.delays, [3000], "stable recovery resets backoff");
});

test("connection metrics discard arbitrary stream reasons and credential write errors", async () => {
  const h = await harness({ saveFails: true });
  await h.api.startWhatsApp(() => {});
  await h.sockets[0].ev.emit("creds.update", {});
  await tick();
  await h.sockets[0].ev.emit("connection.update", { connection: "close", lastDisconnect: { error: {
    output: { statusCode: 500 }, message: "PRIVATE_MESSAGE", data: { content: [{ tag: "PRIVATE_JID" }] },
  } } });
  assert.ok(h.metrics.some(m => m.stage === "credentials_failed"));
  assert.equal(h.metrics.find(m => m.stage === "closed").reason, "unknown");
  assert.ok(!JSON.stringify(h.metrics).includes("PRIVATE"));
});
