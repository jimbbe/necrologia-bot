#!/usr/bin/env bash
# Run on the VPS. Deploys only the reviewed candidate, always in preview mode.
set -Eeuo pipefail
umask 077

app_dir=/docker/necrologia-bot
container=necrologia-bot
service=app
expected_previous=sha256:c8d8bdcb5c5eab0e1627eae85a875cf42e4ec559cf65e2ed5d2e0046561ce76c
revision=9611dccfae59c8abdbe2ebfab5a2ec6f1e8caca5
digest=sha256:a1953d8d9262be6582efd42aef612439ca7354740824f4812136ade06734a4d7
candidate="jimbe01/necrologia-bot@$digest"

[[ $(id -u) == 0 ]] || { echo 'Run as root on the VPS.'; exit 1; }
cd "$app_dir"
[[ -f docker-compose.yml && -d data ]]
[[ $(readlink -f data) == "$app_dir/data" ]]
exec 9> .repair-preview.lock
flock -n 9 || { echo 'Another repair operation is running.'; exit 1; }
stamp=$(date -u +%Y%m%dT%H%M%SZ)
backup="$app_dir/repair-backups/$stamp"
mkdir -p "$backup"
chmod 700 "$backup"
exec > >(tee -a "$backup/operation.log") 2>&1
echo "Recovery directory: $backup"
if [[ -f "$0" ]]; then cp -p -- "$0" "$backup/deploy-script.sh"; fi
docker inspect "$container" > "$backup/container.before.json"

# Validate the live container without printing credentials from its configuration.
project=$(python3 - "$backup/container.before.json" "$expected_previous" <<'PY'
import json, re, sys
c = json.load(open(sys.argv[1]))[0]
labels = c['Config']['Labels']
assert c['State']['Running'], 'The original bot is not running; inspect it first.'
assert c['Image'] == sys.argv[2], 'The production image changed; inspect it first.'
assert labels.get('com.docker.compose.service') == 'app', 'Unexpected Compose service.'
assert labels.get('com.docker.compose.project.working_dir') == '/docker/necrologia-bot', 'Unexpected Compose directory.'
assert labels.get('com.docker.compose.project.config_files') == '/docker/necrologia-bot/docker-compose.yml', 'Unexpected Compose files.'
assert len(c['Mounts']) == 1, 'Unexpected additional mounts.'
m = c['Mounts'][0]
assert (m['Type'], m['Source'], m['Destination'], m['RW']) == ('bind', '/docker/necrologia-bot/data', '/app/data', True), 'Unexpected data mount.'
project = labels['com.docker.compose.project']
assert re.fullmatch(r'[a-z0-9][a-z0-9_-]*', project), 'Unexpected project name.'
print(project)
PY
)
compose=(docker compose --project-name "$project" --project-directory "$app_dir" -f "$app_dir/docker-compose.yml")
"${compose[@]}" config --format json > "$backup/compose.before.json"
cp -p docker-compose.yml "$backup/docker-compose.before.yml"
if [[ -f .env ]]; then cp -p .env "$backup/env.before"; fi

cat > "$backup/preview.override.yml" <<EOF
services:
  app:
    image: "$candidate"
    environment:
      PREVIEW_ONLY: "true"
      DRY_RUN: "true"
EOF
"${compose[@]}" -f "$backup/preview.override.yml" config --format json > "$backup/compose.preview.json"
python3 - "$backup" "$candidate" <<'PY'
import copy, json, os, subprocess, sys
root, image = sys.argv[1:]
load = lambda name: json.load(open(os.path.join(root, name)))
before, preview = load('compose.before.json'), load('compose.preview.json')
live = load('container.before.json')[0]
assert set(before['services']) == {'app'}, 'Unexpected additional Compose services.'
expected = copy.deepcopy(before)
expected['services']['app']['image'] = image
expected['services']['app'].setdefault('environment', {}).update(PREVIEW_ONLY='true', DRY_RUN='true')
assert preview == expected, 'Preview changes more than the image and the two test flags.'
env = dict(item.split('=', 1) for item in live['Config']['Env'])
for key, value in before['services']['app'].get('environment', {}).items():
    assert env.get(key) == value, 'Compose environment differs from live container at key: ' + key
assert env.get('ADMIN_PASSWORD'), 'The admin panel is disabled; inspect before deployment.'
networks = {before['networks'][key]['name'] for key in before['services']['app']['networks']}
assert set(live['NetworkSettings']['Networks']) == networks, 'Live networks differ from Compose; inspect before deployment.'
ids = subprocess.check_output(['docker', 'ps', '-q'], text=True).split()
others = json.loads(subprocess.check_output(['docker', 'inspect', *ids], text=True)) if ids else []
for other in others:
    if other['Id'] == live['Id']:
        continue
    for mount in other['Mounts']:
        source = os.path.realpath(mount['Source'])
        assert source != '/docker/necrologia-bot/data' and not source.startswith('/docker/necrologia-bot/data/'), 'Another running container mounts the bot data.'
assert os.statvfs(root).f_bavail * os.statvfs(root).f_frsize > 2 * 1024**3, 'Less than 2 GiB free; inspect disk space first.'
print('Verified: original image, Compose, mounts, networks, environment and exclusive data access.')
PY

# Pull and verify before stopping the original bot.
docker pull --platform linux/amd64 "$candidate"
actual_revision=$(docker image inspect "$candidate" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
[[ "$actual_revision" == "$revision" ]]
rollback_image="jimbe01/necrologia-bot:rollback-$stamp"
docker image tag "$expected_previous" "$rollback_image"
docker image inspect "$expected_previous" > "$backup/image.before.json"
docker image inspect "$candidate" > "$backup/image.candidate.json"
cat > "$backup/rollback.override.yml" <<EOF
services:
  app:
    image: "$rollback_image"
    environment:
      PREVIEW_ONLY: "true"
      DRY_RUN: "true"
EOF
printf '#!/usr/bin/env bash\nset -euo pipefail\ncd %q\ndocker compose --project-name %q --project-directory %q -f %q -f %q up -d --no-deps --pull never app\n' \
  "$app_dir" "$project" "$app_dir" "$backup/docker-compose.before.yml" "$backup/rollback.override.yml" > "$backup/rollback.sh"
chmod 700 "$backup/rollback.sh"
stopped=0
recover_on_error() {
  result=$?
  trap - ERR
  if [[ "$stopped" == 1 ]]; then
    echo 'Deployment failed. Restoring the previous image in PREVIEW_ONLY + DRY_RUN.'
    bash "$backup/rollback.sh" || echo "Automatic recovery failed. Run: bash $backup/rollback.sh"
  fi
  echo "Operation failed; private evidence is in $backup"
  exit "$result"
}
trap recover_on_error ERR

# Only this service is stopped. Authentication is never removed or restored automatically.
[[ $(docker inspect "$container" --format '{{.Image}}') == "$expected_previous" ]]
stopped=1
"${compose[@]}" stop --timeout 30 "$service"
[[ $(docker inspect "$container" --format '{{.State.Running}}') == false ]]
tar --acls --xattrs -czpf "$backup/data.tar.gz" -C "$app_dir" data
tar -tzf "$backup/data.tar.gz" > /dev/null
sha256sum "$backup/data.tar.gz" > "$backup/data.tar.gz.sha256"
echo 'Consistent data backup created and archive index verified.'
"${compose[@]}" -f "$backup/preview.override.yml" up -d --no-deps --pull never "$service"
docker inspect "$container" > "$backup/container.candidate.json"
python3 - "$backup/container.candidate.json" "$candidate" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))[0]
env = dict(item.split('=', 1) for item in c['Config']['Env'])
assert c['Config']['Image'] == sys.argv[2], 'Unexpected candidate image.'
assert env.get('PREVIEW_ONLY') == env.get('DRY_RUN') == 'true', 'Test flags were not applied.'
PY

health_code='const http=require("http"); const req=http.get({host:"127.0.0.1",port:process.env.ADMIN_PORT||3000,path:"/api/health"},r=>{let b="";r.on("data",c=>b+=c);r.on("end",()=>{try{const j=JSON.parse(b);console.log(JSON.stringify({status:j.status,waStatus:j.waStatus,uptime:j.uptime}));process.exit(r.statusCode===200?0:1)}catch{process.exit(1)}})});req.setTimeout(3000,()=>{req.destroy();process.exit(1)});req.on("error",()=>process.exit(1));'
ready=0
for attempt in {1..12}; do
  if docker exec "$container" node -e "$health_code" > "$backup/health.json" 2>/dev/null; then ready=1; break; fi
  sleep 5
done
[[ "$ready" == 1 ]]
# Observe the initial retries too; HTTP 200 alone does not prove a WhatsApp connection.
sleep 15
docker exec "$container" node -e "$health_code" > "$backup/health.json"
docker logs --tail 250 "$container" > "$backup/candidate.log" 2>&1
cat "$backup/health.json"
python3 - "$backup/candidate.log" <<'PY'
import re, sys
log = open(sys.argv[1], errors='replace').read()
versions = re.findall(r'Usando WA version: ([0-9.]+)', log)
codes = re.findall(r'Conexi.n cerrada \(c.digo: ([0-9]+)', log)
print('WA versions observed:', ', '.join(versions) or 'not yet reported')
print('Disconnect codes observed:', ', '.join(codes) or 'none')
PY
stopped=0
trap - ERR
printf 'Candidate: %s\nRevision: %s\nRecovery: bash %s/rollback.sh\n' "$candidate" "$revision" "$backup"
echo 'Preview remains running. Original Compose was not edited. WhatsApp verification is still required.'
