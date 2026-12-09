"""Offline checks of the Python guards embedded in deploy-text-preview.sh.

Uses only temporary fixtures. Does not invoke SSH, Docker or the application.
Shell parsing is still required with bash -n on the VPS before execution.
"""
import ast
import copy
import json
import os
import posixpath
import re
import subprocess
import sys
import tempfile
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

script = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("deploy-text-preview.sh")
production = "--production" in sys.argv[2:]
target_flag = "false" if production else "true"
source = script.read_text(encoding="utf-8")
blocks = re.findall(r"<<'PY'\n(.*?)\nPY", source, re.S)
assert len(blocks) in (5, 6)
for block in blocks:
    ast.parse(block)
candidate = "jimbe01/necrologia-bot@sha256:" + "a" * 64
base = {
    "services": {"app": {
        "image": "previous", "container_name": "necrologia-bot",
        "environment": {"PREVIEW_ONLY": "true", "DRY_RUN": "true", "ADMIN_PASSWORD": "offline-fixture"},
        "networks": {"shared": None},
        "volumes": [{"type": "bind", "source": "/docker/necrologia-bot/data", "target": "/app/data"}],
    }}, "networks": {"shared": {"name": "shared-network"}},
}
live = {
    "Id": "bot-id", "Config": {
        "Image": "previous", "Labels": {"com.docker.compose.config-hash": "hash"},
        "Env": ["PREVIEW_ONLY=true", "DRY_RUN=true", "ADMIN_PASSWORD=offline-fixture"],
    }, "NetworkSettings": {"Networks": {"shared-network": {}}},
}

def run_preflight(change=None):
    before = copy.deepcopy(base)
    runtime = copy.deepcopy(live)
    preview = copy.deepcopy(before)
    preview["services"]["app"]["image"] = candidate
    preview["services"]["app"]["environment"].update(PREVIEW_ONLY=target_flag, DRY_RUN=target_flag)
    others = []
    if change:
        change(before, runtime, preview, others)
    with tempfile.TemporaryDirectory(prefix="necro-guards-") as directory:
        root = Path(directory)
        for name, data in [("compose.before.json", before), ("compose.preview.json", preview), ("container.before.json", [runtime])]:
            (root / name).write_text(json.dumps(data), encoding="utf-8")
        (root / "service.hash.before").write_text("app hash\n", encoding="utf-8")
        def docker(args, **_):
            assert args[:2] in (["docker", "ps"], ["docker", "inspect"])
            return "bot-id\nother-id\n" if args[1] == "ps" else json.dumps([runtime, *others])
        with patch.object(sys, "argv", ["guard", directory, candidate]), \
             patch.object(subprocess, "check_output", docker), \
             patch.object(os, "walk", return_value=[]), \
             patch.object(os, "statvfs", create=True, return_value=SimpleNamespace(f_bavail=4 * 1024**2, f_frsize=4096)), \
             patch.object(os.path, "realpath", side_effect=lambda path: path), \
             patch.object(os.path, "commonpath", side_effect=posixpath.commonpath), \
             redirect_stdout(StringIO()):
            exec(compile(blocks[1], "deploy-preflight", "exec"), {})

run_preflight()
rejected = [
    lambda b, l, p, o: b["services"].update(other={}),
    lambda b, l, p, o: p["services"]["app"]["environment"].update(DRY_RUN="true" if production else "false"),
    lambda b, l, p, o: l["Config"]["Labels"].update({"com.docker.compose.config-hash": "changed"}),
    lambda b, l, p, o: l["Config"].update(Env=["ADMIN_PASSWORD=different", "PREVIEW_ONLY=true", "DRY_RUN=true"]),
    lambda b, l, p, o: l["NetworkSettings"].update(Networks={"other-network": {}}),
    lambda b, l, p, o: o.append({"Id": "other-id", "Mounts": [{"Source": "/docker"}]}),
    lambda b, l, p, o: o.append({"Id": "other-id", "Mounts": [{"Source": "/docker/necrologia-bot/data/auth"}]}),
]
for change in rejected:
    try:
        run_preflight(change)
    except AssertionError:
        pass
    else:
        raise AssertionError("A deployment with changed configuration or shared auth was accepted")

def wrong_mount(before, runtime, preview, others):
    for config in (before, preview):
        config["services"]["app"]["volumes"][0]["source"] = "/wrong/data"
try:
    run_preflight(wrong_mount)
except AssertionError:
    pass
else:
    raise AssertionError("A changed data mount was accepted")

if len(blocks) == 6:
    baseline = {"Id": "candidate-id", "Image": "candidate-image", "RestartCount": 0,
                "State": {"Running": True, "OOMKilled": False, "StartedAt": "fixed-start"}}
    def check_stability(change=None, health=None):
        current = copy.deepcopy(baseline)
        if change: change(current)
        with tempfile.TemporaryDirectory(prefix="necro-stability-") as directory:
            root = Path(directory)
            for name, value in [("baseline.json", [baseline]), ("current.json", [current]),
                                ("health.json", health or {"status": "ok", "waStatus": "open"})]:
                (root / name).write_text(json.dumps(value), encoding="utf-8")
            with patch.object(sys, "argv", ["guard", str(root / "baseline.json"), str(root / "current.json"), str(root / "health.json"), "30"]):
                exec(compile(blocks[4], "deploy-stability", "exec"), {})
    check_stability()
    failures = [lambda c: c.update(Id="replacement"), lambda c: c.update(Image="other-image"),
                lambda c: c.update(RestartCount=1), lambda c: c["State"].update(StartedAt="new-start"),
                lambda c: c["State"].update(Running=False), lambda c: c["State"].update(OOMKilled=True)]
    for change in failures:
        try: check_stability(change)
        except AssertionError: pass
        else: raise AssertionError("Unstable candidate accepted")
    try: check_stability(health={"status": "ok", "waStatus": "close"})
    except AssertionError: pass
    else: raise AssertionError("Disconnected WhatsApp accepted")
    print("Stability guard: valid fixture accepted; 7 unsafe fixtures rejected.")
if "Connection stages observed:" in blocks[-1]:
    with tempfile.TemporaryDirectory(prefix="necro-summary-") as directory:
        log = Path(directory) / "candidate.log"
        log.write_text('\n'.join([
            "PRIVATE_MESSAGE SECRET_FIXTURE",
            json.dumps({"event": "wa.connection", "schema": 1, "stage": "closed", "code": 500, "auth": "SECRET_FIXTURE"}),
            json.dumps({"event": "wa.connection", "schema": 1, "stage": "PRIVATE_STAGE", "code": "PRIVATE_CODE"}),
            json.dumps({"event": "wa.retry", "schema": 1, "stage": "end", "outcome": "failed", "serverCode": 400, "message": "PRIVATE_MESSAGE"}),
        ]), encoding="utf-8")
        output = StringIO()
        with patch.object(sys, "argv", ["summary", str(log)]), redirect_stdout(output):
            exec(compile(blocks[-1], "deploy-summary", "exec"), {})
        text = output.getvalue()
        assert "PRIVATE" not in text and "SECRET_FIXTURE" not in text
        assert '"closed": 1' in text and '"500": 1' in text and '"400": 1' in text
    print("Deployment summary: connection/recovery codes retained; raw log fields omitted.")
print(f"Deployment guards: {len(blocks)} Python blocks parsed; valid fixture accepted; 8 unsafe fixtures rejected. No external calls.")

if production:
    # Exercise the actual runtime and rollback guards with both flag combinations.
    def check_runtime(block, flag):
        runtime = {"Image": "candidate-image", "RestartCount": 0,
                   "Config": {"Image": candidate, "Env": [f"PREVIEW_ONLY={flag}", f"DRY_RUN={flag}"]},
                   "State": {"Running": True, "OOMKilled": False}}
        with tempfile.TemporaryDirectory(prefix="necro-production-") as directory:
            fixture = Path(directory) / "runtime.json"
            fixture.write_text(json.dumps([runtime]), encoding="utf-8")
            args = ["guard", str(fixture), candidate, "candidate-image"] if block == 3 else ["guard", str(fixture), "candidate-image"]
            with patch.object(sys, "argv", args), redirect_stdout(StringIO()):
                exec(compile(blocks[block], "production-runtime", "exec"), {})
    # Order: preflight files, Compose, rollback runtime, production runtime, stability, summary.
    for block, valid in [(2, "true"), (3, "false")]:
        check_runtime(block, valid)
        try:
            check_runtime(block, "false" if valid == "true" else "true")
        except AssertionError:
            pass
        else:
            raise AssertionError("Wrong production/rollback flags accepted")
    print("Production runtime requires false/false; rollback requires true/true. Opposite modes rejected.")
