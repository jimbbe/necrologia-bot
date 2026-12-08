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
source = script.read_text(encoding="utf-8")
blocks = re.findall(r"<<'PY'\n(.*?)\nPY", source, re.S)
assert len(blocks) == 5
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
    preview["services"]["app"]["environment"].update(PREVIEW_ONLY="true", DRY_RUN="true")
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
    lambda b, l, p, o: p["services"]["app"]["environment"].update(DRY_RUN="false"),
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

print("Deployment guards: 5 Python blocks parsed; valid fixture accepted; 8 unsafe fixtures rejected. No external calls.")
