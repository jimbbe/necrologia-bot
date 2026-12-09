import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  WASocket,
  proto,
} from "@whiskeysockets/baileys";
import qrcode from "qrcode-terminal";
import { Boom } from "@hapi/boom";
import path from "path";
import fs from "fs";
import { randomUUID } from "node:crypto";
import { transcribeAudio } from "./transcribe.js";
import { bus } from "./events.js";
import { checkAllowed } from "./whitelist.js";

const AUTH_DIR = path.join(process.cwd(), "data", "auth");

// --- Error tracking ---
let decryptErrorCount = 0;
const DECRYPT_ERROR_THRESHOLD = 10; // consecutive relevant errors before alerting
let lastDecryptErrorTime = 0;
const DECRYPT_ERROR_WINDOW_MS = 60_000; // reset counter if no error for 1 min
let lastDecryptThresholdAlertTime = 0;
const DECRYPT_THRESHOLD_ALERT_COOLDOWN_MS = 5 * 60_000;

// Callback for notifying active sessions about connection issues
let onConnectionError: (() => Promise<void>) | null = null;

export function setConnectionErrorCallback(cb: () => Promise<void>): void {
  onConnectionError = cb;
}

// Logger that intercepts errors while keeping Baileys quiet
const errorInterceptLogger = {
  info: () => {},
  debug: () => {},
  trace: () => {},
  fatal: (...args: any[]) => {
    console.error("🔴 Baileys FATAL:", ...args);
  },
  level: "silent" as const,
  child: () => errorInterceptLogger,
  // Intercept warn/error to detect decryption failures
  warn: (...args: any[]) => {
    const msg = args.map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a))).join(" ");
    if (msg.includes("Bad MAC") || msg.includes("decrypt") || msg.includes("Failed to decrypt")) {
      handleDecryptError(msg);
    }
  },
  error: (...args: any[]) => {
    const msg = args.map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a))).join(" ");
    if (msg.includes("Bad MAC") || msg.includes("decrypt") || msg.includes("Failed to decrypt")) {
      handleDecryptError(msg);
    } else {
      console.error("🔴 Baileys error:", msg.substring(0, 200));
    }
  },
};

function getIgnoredDecryptErrorReason(msg: string): "fromMe" | "lid" | null {
  if (msg.includes('"fromMe":true')) return "fromMe";
  if (msg.includes("@lid")) return "lid";
  return null;
}

function handleDecryptError(msg: string): void {
  const now = Date.now();

  const ignoredReason = getIgnoredDecryptErrorReason(msg);
  if (ignoredReason) {
    console.warn(
      `⚠️ Error de decriptación ignorado (${ignoredReason}): ${msg.substring(0, 100)}`
    );
    return;
  }

  // Reset counter if enough time passed since last error
  if (now - lastDecryptErrorTime > DECRYPT_ERROR_WINDOW_MS) {
    decryptErrorCount = 0;
  }

  decryptErrorCount++;
  lastDecryptErrorTime = now;

  console.warn(`⚠️ Error de decriptación (${decryptErrorCount}/${DECRYPT_ERROR_THRESHOLD}): ${msg.substring(0, 100)}`);

  if (
    decryptErrorCount >= DECRYPT_ERROR_THRESHOLD &&
    now - lastDecryptThresholdAlertTime > DECRYPT_THRESHOLD_ALERT_COOLDOWN_MS
  ) {
    lastDecryptThresholdAlertTime = now;
    console.error(
      `🔴 Demasiados errores de decriptación relevantes (${decryptErrorCount}/${DECRYPT_ERROR_THRESHOLD}). ` +
      "No se borrará la sesión automáticamente. Si el bot deja de funcionar, revisá el estado y usá Reconectar conservando las credenciales."
    );
  }
}

// Track sent message IDs with timestamps for TTL-based cleanup
const sentMessageIds = new Map<string, number>();

// Clean entries older than 10 minutes every 5 minutes
setInterval(() => {
  const cutoff = Date.now() - 10 * 60_000;
  for (const [id, ts] of sentMessageIds) {
    if (ts < cutoff) sentMessageIds.delete(id);
  }
}, 5 * 60_000);

let sock: WASocket | null = null;
let currentOnMessage: OnMessageCallback | null = null;
let connectionState: "close" | "connecting" | "open" = "close";
let startPromise: Promise<void> | null = null;
let manualOperation: Promise<void> = Promise.resolve();
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let stableTimer: ReturnType<typeof setTimeout> | null = null;
let generation = 0;
let stopped = false;
let retryAttempt = 0;
let versionRejections = 0;
type WAVersion = [number, number, number];
let cachedVersion: WAVersion | null = null;
const credentialWrites = new Set<Promise<void>>();
const VERSION_URL =
  "https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/packages/baileys/src/Defaults/baileys-version.json";
const RETRY_DELAYS_MS = [3_000, 10_000, 30_000, 60_000];
const connectionRunId = randomUUID();
let outageStartedAt: number | null = null;

type ConnectionStage = "connecting" | "closed" | "retry_scheduled" | "open" | "stopped" |
  "manual_reconnect" | "manual_new_qr" | "credentials_saved" | "credentials_failed";
function connectionMetric(stage: ConnectionStage, metrics: {
  code?: number; reason?: string; delayMs?: number; downtimeMs?: number;
} = {}): void {
  // Only numeric codes and our own labels; never serialize a Boom/node/auth object.
  const safe: Record<string, number | string> = {};
  for (const key of ["code", "delayMs", "downtimeMs"] as const) {
    const value = metrics[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) safe[key] = value;
  }
  if (["unknown", "conflict", "replaced", "restart required", "bad-session", "not-authorized",
    "logged-out", "timeout", "device_removed", "logged_out", "terminal", "version_rejected",
    "invalid_version"].includes(metrics.reason || "")) safe.reason = metrics.reason!;
  console.log(JSON.stringify({ event: "wa.connection", schema: 1, at: new Date().toISOString(),
    connectionRunId, generation, stage, retryAttempt, authPreserved: stage !== "manual_new_qr", ...safe }));
}

function safeDisconnectReason(error: Boom | undefined): string {
  const data = error?.data;
  const tag = Array.isArray(data?.content) ? data.content.find((child: any) => typeof child?.tag === "string")?.tag : undefined;
  const value = typeof data?.reason === "string" ? data.reason : tag;
  return ["conflict", "replaced", "restart required", "bad-session", "not-authorized",
    "logged-out", "timeout", "device_removed"].includes(value) ? value : "unknown";
}

export type OnMessageCallback = (
  jid: string,
  text: string,
  imageBuffer?: Buffer
) => void | Promise<void>;

class VersionConfigurationError extends Error {}

function parseVersion(value: unknown): WAVersion {
  if (
    !Array.isArray(value) || value.length !== 3 ||
    !value.every((part) => Number.isSafeInteger(part) && part >= 0)
  ) {
    throw new VersionConfigurationError("La versión WA debe contener tres enteros no negativos");
  }
  return value as WAVersion;
}

async function resolveVersion(): Promise<WAVersion> {
  const override = process.env.WA_VERSION?.trim();
  if (override) {
    if (!/^\d+\.\d+\.\d+$/.test(override)) {
      throw new VersionConfigurationError("WA_VERSION debe tener formato 2.3000.revision");
    }
    const version = parseVersion(override.split(".").map(Number));
    console.log("📌 Usando WA version: " + version.join(".") + " (WA_VERSION)");
    return version;
  }
  if (cachedVersion) return cachedVersion;

  const response = await fetch(VERSION_URL, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("Consulta de versión WA: HTTP " + response.status);
  const result = await response.json() as { version?: unknown };
  cachedVersion = parseVersion(result?.version);
  console.log("📌 Usando WA version: " + cachedVersion.join(".") + " (manifest de Baileys)");
  return cachedVersion;
}

function cancelReconnect(): void {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

function cancelStableTimer(): void {
  if (stableTimer) clearTimeout(stableTimer);
  stableTimer = null;
}

function scheduleReconnect(onMessage: OnMessageCallback, delayMs?: number): void {
  if (stopped || reconnectTimer) return;
  const delay = delayMs ?? RETRY_DELAYS_MS[Math.min(retryAttempt, RETRY_DELAYS_MS.length - 1)]!;
  retryAttempt++;
  connectionMetric("retry_scheduled", { delayMs: delay });
  const scheduledGeneration = generation;
  console.log("🔄 Reconectando en " + delay / 1000 + "s (intento " + retryAttempt + ")");
  bus.emit("wa:status", "reconnecting", "Reintento " + retryAttempt + " en " + delay / 1000 + "s");
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!stopped && generation === scheduledGeneration) {
      void startWhatsApp(onMessage);
    }
  }, delay);
}

export async function startWhatsApp(onMessage: OnMessageCallback): Promise<void> {
  currentOnMessage = onMessage;
  if (stopped) return;
  if (startPromise) return startPromise;
  if (sock && connectionState !== "close") return;

  const attemptGeneration = ++generation;
  connectionState = "connecting";
  connectionMetric("connecting");
  bus.emit("wa:status", "connecting");
  const task = (async () => {
    await Promise.allSettled([...credentialWrites]);
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const version = await resolveVersion();
    if (stopped || generation !== attemptGeneration) return;

    const socket = makeWASocket({
      auth: state,
      version,
      logger: errorInterceptLogger as any,
      printQRInTerminal: false,
    });
    sock = socket;
    const isCurrent = () => !stopped && generation === attemptGeneration && sock === socket;

    socket.ev.on("creds.update", () => {
      if (stopped || generation !== attemptGeneration) return;
      const writing = saveCreds()
        .then(() => connectionMetric("credentials_saved"))
        .catch(() => {
          connectionMetric("credentials_failed");
          console.error("Error guardando credenciales WA; revisar almacenamiento antes de volver a vincular.");
        })
        .finally(() => credentialWrites.delete(writing));
      credentialWrites.add(writing);
    });

    socket.ev.on("connection.update", async (update) => {
      if (!isCurrent()) return;
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        console.log("\n📱 Escaneá este QR con WhatsApp:\n");
        qrcode.generate(qr, { small: true });
        bus.emit("wa:qr", qr);
      }

      if (connection === "close") {
        const error = lastDisconnect?.error as Boom | undefined;
        const statusCode = error?.output?.statusCode;
        const errorMsg = error?.message || "unknown";
        const reason = (error?.data as { reason?: string } | undefined)?.reason;
        console.log("⚠️ Conexión cerrada (código: " + statusCode + ", error: " + errorMsg + ", reason: " + (reason ?? "-") + ")");
        sock = null;
        connectionState = "close";
        outageStartedAt ??= Date.now();
        connectionMetric("closed", { code: statusCode, reason: safeDisconnectReason(error) });
        cancelStableTimer();
        bus.emit("wa:status", "close", "code=" + statusCode + " " + errorMsg);

        if (
          statusCode === DisconnectReason.loggedOut ||
          statusCode === DisconnectReason.connectionReplaced ||
          statusCode === DisconnectReason.forbidden ||
          statusCode === DisconnectReason.multideviceMismatch
        ) {
          stopped = true;
          connectionMetric("stopped", { code: statusCode,
            reason: statusCode === DisconnectReason.loggedOut ? "logged_out" : "terminal" });
          const detail = statusCode === DisconnectReason.loggedOut
            ? "Sesión desvinculada. Usá Nuevo QR para volver a vincular; se conserva auth."
            : "Conexión detenida (code=" + statusCode + "). Revisá el motivo antes de Reconectar.";
          console.error("❌ " + detail);
          bus.emit("wa:status", "close", detail);
          if (statusCode === DisconnectReason.loggedOut && onConnectionError) {
            try { await onConnectionError(); } catch {}
          }
          return;
        }

        if (statusCode === 405) {
          cachedVersion = null;
          versionRejections++;
          if (versionRejections >= 3) {
            stopped = true;
            connectionMetric("stopped", { code: statusCode, reason: "version_rejected" });
            const detail = "WhatsApp rechazó la conexión 3 veces (405). Revisá compatibilidad; no se borró auth.";
            console.error("❌ " + detail);
            bus.emit("wa:status", "close", detail);
            return;
          }
        }
        // Baileys also maps unknown stream errors to badSession (500). Reuse the
        // saved auth and retry with capped backoff instead of stopping forever.
        scheduleReconnect(onMessage, statusCode === DisconnectReason.restartRequired ? 1_000 : undefined);
      }

      if (connection === "open") {
        connectionState = "open";
        connectionMetric("open", { downtimeMs: outageStartedAt === null ? 0 : Date.now() - outageStartedAt });
        outageStartedAt = null;
        console.log("✅ Conectado a WhatsApp");
        decryptErrorCount = 0;
        bus.emit("wa:status", "open");
        cancelStableTimer();
        stableTimer = setTimeout(() => {
          stableTimer = null;
          if (isCurrent()) {
            retryAttempt = 0;
            versionRejections = 0;
          }
        }, 30_000);
      }
    });

    socket.ev.on("messages.upsert", async ({ messages }) => {
      for (const msg of messages) {
        if (!isCurrent()) return;
        // Skip messages we sent ourselves
        if (msg.key.fromMe) continue;

        // Skip messages we already processed (echo loop protection)
        const msgId = msg.key.id;
        if (msgId && sentMessageIds.has(msgId)) continue;

        // Skip broadcast and group messages
        if (msg.key.remoteJid === "status@broadcast") continue;
        if (msg.key.remoteJid?.endsWith("@g.us")) continue;

        if (!msg.key.remoteJid) continue;

        const allowDecision = checkAllowed(msg.key.remoteJid);
        if (!allowDecision.allowed) {
          console.warn(
            `🚫 Mensaje bloqueado de ${allowDecision.incomingNumber || msg.key.remoteJid}: ${allowDecision.reason}`
          );
          continue;
        }

        if (allowDecision.matchType === "last6") {
          console.log(
            `✅ Whitelist: ${allowDecision.incomingNumber} autorizado por últimos 6 dígitos de ${allowDecision.matchedNumber}`
          );
        } else {
          console.log(`✅ Whitelist: ${allowDecision.incomingNumber} autorizado por match exacto`);
        }

        // Extract text from regular messages
        let text =
          msg.message?.conversation ||
          msg.message?.extendedTextMessage?.text;

        let imageBuffer: Buffer | undefined;

        // Handle image messages
        if (msg.message?.imageMessage) {
          try {
            console.log(`📷 Imagen recibida de ${msg.key.remoteJid}`);
            imageBuffer = await downloadMediaMessage(msg, "buffer", {}) as Buffer;
            text = msg.message.imageMessage.caption || "[foto]";
          } catch (error) {
            console.error("❌ Error descargando imagen:", error);
            continue;
          }
        }

        // Handle voice/audio messages
        if (!text && msg.message?.audioMessage) {
          try {
            console.log(`🎤 Audio recibido de ${msg.key.remoteJid}, transcribiendo...`);
            const buffer = await downloadMediaMessage(msg, "buffer", {});
            const mimetype = msg.message.audioMessage.mimetype || "audio/ogg; codecs=opus";
            text = await transcribeAudio(buffer as Buffer, mimetype);
            console.log(`📝 Transcripción: ${text.substring(0, 80)}...`);
          } catch (error) {
            console.error("❌ Error transcribiendo audio:", error);
            continue;
          }
        }

        if (!text) continue;

        // Reset decrypt error counter on successful message receipt
        decryptErrorCount = 0;

        console.log(`📩 Mensaje de ${msg.key.remoteJid}: ${text.substring(0, 80)}...`);
        bus.emit("msg:received", msg.key.remoteJid, text.substring(0, 100));

        if (!isCurrent()) return;
        try {
          await onMessage(msg.key.remoteJid, text, imageBuffer);
        } catch (error) {
          console.error(`❌ Error procesando mensaje de ${msg.key.remoteJid}:`, error);
        }
      }
    });
  })();
  const handled = task.catch((error: unknown) => {
    if (stopped || generation !== attemptGeneration) return;
    sock = null;
    connectionState = "close";
    const detail = error instanceof Error ? error.message : String(error);
    console.error("❌ No se pudo iniciar WhatsApp:", detail);
    bus.emit("wa:status", "close", detail);
    if (error instanceof VersionConfigurationError) {
      stopped = true;
      connectionMetric("stopped", { reason: "invalid_version" });
    } else {
      scheduleReconnect(onMessage);
    }
  }).finally(() => {
    if (startPromise === handled) startPromise = null;
  });
  startPromise = handled;
  return handled;
}

async function closeCurrentConnection(): Promise<void> {
  stopped = true;
  generation++;
  cancelReconnect();
  cancelStableTimer();
  const socket = sock;
  sock = null;
  connectionState = "close";
  if (socket) {
    try { await socket.end(undefined); } catch {}
  }
  if (startPromise) {
    try { await startPromise; } catch {}
  }
  await Promise.allSettled([...credentialWrites]);
  bus.emit("wa:status", "close");
}

function runManual(operation: () => Promise<void>): Promise<void> {
  const next = manualOperation.then(operation);
  manualOperation = next.catch(() => {});
  return next;
}

export function stopWhatsApp(): Promise<void> {
  return runManual(closeCurrentConnection);
}

export async function sendMessage(jid: string, text: string): Promise<boolean> {
  if (!sock || connectionState !== "open") {
    console.error("❌ WhatsApp no está conectado");
    return false;
  }

  try {
    const sent = await sock.sendMessage(jid, { text });
    if (sent?.key?.id) {
      sentMessageIds.set(sent.key.id, Date.now());
    }
    bus.emit("msg:sent", jid, text.substring(0, 100));
    return true;
  } catch (error) {
    console.error(`❌ Error enviando mensaje a ${jid}:`, error);
    return false;
  }
}

export function forceReconnect(): Promise<void> {
  return runManual(async () => {
    connectionMetric("manual_reconnect");
    await closeCurrentConnection();
    retryAttempt = 0;
    versionRejections = 0;
    cachedVersion = null;
    stopped = false;
    if (currentOnMessage) await startWhatsApp(currentOnMessage);
  });
}

export function forceNewQR(): Promise<void> {
  return runManual(async () => {
    await closeCurrentConnection();
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    connectionMetric("manual_new_qr");
    retryAttempt = 0;
    versionRejections = 0;
    cachedVersion = null;
    stopped = false;
    if (currentOnMessage) await startWhatsApp(currentOnMessage);
  });
}

export async function sendImage(jid: string, imageBuffer: Buffer, caption?: string): Promise<boolean> {
  if (!sock || connectionState !== "open") {
    console.error("❌ WhatsApp no está conectado");
    return false;
  }

  try {
    const sent = await sock.sendMessage(jid, {
      image: imageBuffer,
      caption,
      mimetype: "image/png",
    });
    if (sent?.key?.id) {
      sentMessageIds.set(sent.key.id, Date.now());
    }
    bus.emit("msg:sent", jid, (caption || "[image]").substring(0, 100));
    return true;
  } catch (error) {
    console.error(`❌ Error enviando imagen a ${jid}:`, error);
    return false;
  }
}
