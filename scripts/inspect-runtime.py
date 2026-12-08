"""Read-only VPS probe. Prints selected runtime/transport metadata, never raw logs/env."""
import json
import re
import subprocess
import sys
from collections import Counter
from datetime import datetime, timezone


def run(args, timeout=12):
    try:
        result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, errors="replace", timeout=timeout, check=False)
        return result.stdout if result.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired):
        return None


def main():
    name = "necrologia-bot"
    since = sys.argv[1] if len(sys.argv) > 1 else "30m"
    until = sys.argv[2] if len(sys.argv) > 2 else None
    raw = run(["docker", "inspect", name])
    if raw is None:
        print(json.dumps({"runtimeProbe": "docker_inspect_failed"}))
        return
    c = json.loads(raw)[0]
    state = c.get("State", {})
    env = dict(item.split("=", 1) for item in c["Config"].get("Env", []))
    info = {"image": c["Config"].get("Image"), "revision": c["Config"].get("Labels", {}).get("org.opencontainers.image.revision"),
            "running": state.get("Running"), "status": state.get("Status"), "exitCode": state.get("ExitCode"),
            "oomKilled": state.get("OOMKilled"), "restarts": c.get("RestartCount"),
            "startedAt": state.get("StartedAt"), "finishedAt": state.get("FinishedAt"),
            "restartPolicy": c.get("HostConfig", {}).get("RestartPolicy", {}).get("Name"),
            "previewOnly": env.get("PREVIEW_ONLY"), "dryRun": env.get("DRY_RUN")}
    # Only the bot's unauthenticated internal health endpoint; never print its env.
    if state.get("Running"):
        code = """const http=require('http');const q=http.get({host:'127.0.0.1',port:process.env.ADMIN_PORT||3000,path:'/api/health'},r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>{try{let j=JSON.parse(b);console.log(JSON.stringify({status:j.status,waStatus:j.waStatus,uptime:j.uptime}))}catch{process.exit(1)}})});q.setTimeout(4000,()=>{q.destroy();process.exit(1)});q.on('error',()=>process.exit(1));"""
        health = run(["docker", "exec", name, "node", "-e", code], timeout=7)
        if health:
            try:
                value = json.loads(health)
                info["health"] = {"status": value.get("status") if value.get("status") in ("ok", "error") else "unknown",
                                  "waStatus": value.get("waStatus") if value.get("waStatus") in ("open", "close", "connecting", "reconnecting") else "unknown",
                                  "uptime": value.get("uptime") if isinstance(value.get("uptime"), (int, float)) else None}
            except (ValueError, TypeError):
                info["health"] = "invalid_response"
        else:
            info["health"] = "unavailable"
        stats = run(["docker", "stats", "--no-stream", "--format", "{{json .}}", name], timeout=7)
        if stats:
            try:
                value = json.loads(stats)
                info["resourcesNow"] = {key: value[key] for key in ("CPUPerc", "MemUsage", "MemPerc", "PIDs")
                                        if isinstance(value.get(key), str) and re.fullmatch(r"[0-9A-Za-z.% /]+", value[key])}
            except (ValueError, TypeError):
                info["resourcesNow"] = "unavailable"
    args = ["docker", "logs", "--timestamps", "--since", since, "--tail", "5000"]
    if until:
        args += ["--until", until]
    log = run(args + [name])
    events = []
    failures = []
    if log is not None:
        active_error = None
        for line in log.splitlines():
            time, _, message = line.partition(" ")
            at = time if re.fullmatch(r"\d{4}-\d\d-\d\dT[0-9:.]+Z", time) else None
            if not at:
                continue
            item = None
            is_frame = bool(re.match(r"\s+at\s", message))
            emitter = re.search(r"Emitted 'error' event on (WebSocket|Socket|WebSocketServer|Server|TLSSocket|ClientRequest) instance", message)
            # A later decrypt failure can have its own stack. Do not attach it to
            # the preceding fatal exception merely because both occur in one log.
            if active_error and message.strip() and not is_frame and not emitter:
                active_error = None
            closed = re.search(r"cerrada.*c.digo:\s*(\d+|undefined)", message, re.I)
            retry = re.search(r"Reconectando en ([0-9.]+)s", message)
            if closed:
                item = {"kind": "wa_closed", "code": closed[1]}
            elif retry:
                item = {"kind": "wa_retry", "seconds": retry[1]}
            elif "Conectado a WhatsApp" in message:
                item = {"kind": "wa_open"}
            elif re.search(r"WhatsApp no est.*conectado", message):
                item = {"kind": "wa_send_unavailable"}
            elif "Baileys FATAL" in message:
                item = {"kind": "baileys_fatal"}
            elif re.search(r"(?:decriptaci.n|decrypt|decrypting)", message, re.I):
                item = {"kind": "decrypt_log"}
            elif re.match(r"(?:TypeError|ReferenceError|RangeError|SyntaxError|Error|FATAL ERROR):", message):
                item = {"kind": "runtime_error", "type": message.split(":", 1)[0]}
                active_error = {"at": at, "type": item["type"], "frames": []}
                # Known generic error signatures only; never expose arbitrary messages.
                signatures = {
                    "WebSocket was closed before the connection was established": "websocket_closed_before_established",
                    "Connection Closed": "connection_closed", "Connection Failure": "connection_failure",
                    "Stream Errored": "stream_errored", "Bad MAC": "bad_mac",
                    "Cannot find module": "module_not_found", "Cannot read properties of": "property_access",
                }
                for phrase, signature in signatures.items():
                    if phrase in message:
                        active_error["signature"] = signature
                codes = re.findall(r"\b(?:ECONNRESET|EPIPE|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EADDRINUSE|ERR_[A-Z_]+)\b", message)
                if codes:
                    active_error["codes"] = codes
                failures.append(active_error)
            if active_error:
                frame = re.search(r"(?:/app/([A-Za-z0-9_@./-]+\.(?:js|cjs|mjs|ts):\d+:\d+)|\b(node:[A-Za-z0-9_/-]+:\d+:\d+))", message)
                if is_frame and frame and len(active_error["frames"]) < 12:
                    active_error["frames"].append(frame[1] or frame[2])
                if emitter:
                    active_error["unhandledEmitter"] = emitter[1]
            if item:
                events.append({"at": at, **item})
    now = datetime.now(timezone.utc)
    try:
        end = min(datetime.fromisoformat(until.replace("Z", "+00:00")), now) if until else now
    except ValueError:
        end = now
    raw_events = run(["docker", "events", "--since", since, "--until", end.isoformat(),
                      "--filter", "container=" + name, "--format", "{{json .}}"], timeout=7)
    lifecycle = []
    for line in (raw_events or "").splitlines():
        try:
            value = json.loads(line)
            action = value.get("Action", value.get("status"))
            if action not in ("oom", "die", "restart", "start", "stop", "kill"):
                continue
            entry = {"action": action, "time": value.get("time")}
            code = value.get("Actor", {}).get("Attributes", {}).get("exitCode", "")
            if re.fullmatch(r"\d{1,3}", code):
                entry["exitCode"] = int(code)
            lifecycle.append(entry)
        except (ValueError, TypeError):
            pass
    print(json.dumps({"runtime": info, "window": {"since": since, "until": until},
                      "transportLogsAvailable": log is not None, "transportCounts": dict(Counter(event["kind"] for event in events)),
                      "recentTransportEvents": [event for event in events if event["kind"] != "decrypt_log"][-16:],
                      "recentErrors": failures[-4:], "lifecycleAvailable": raw_events is not None,
                      "recentLifecycle": lifecycle[-12:]}, indent=2))


if __name__ == "__main__":
    main()
