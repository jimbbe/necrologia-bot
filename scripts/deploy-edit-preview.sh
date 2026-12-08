#!/usr/bin/env bash
# Run only on the VPS. Keeps the live Compose settings and authentication.
set -Eeuo pipefail
umask 077
app_dir=/docker/necrologia-bot
container=necrologia-bot
previous_ref=jimbe01/necrologia-bot@sha256:02ff5b123a847913d53e6e8a6fb2492bd25a0c973cf0347c9a1c354f66e330bd
previous_revision=6e85c270f330959e7a8c0b27c33d87f299c29702
# Immutable candidate verified in CI run 48131747341.
revision=ec2808a728659ccbc9d3fc43034a670d93b00917
candidate=jimbe01/necrologia-bot@sha256:7d309c1db62d81d896c2c1953733e15abff0b663bd8a412aad9e41301d10b907

[[ $(id -u) == 0 ]] || { echo 'Run as root on the VPS.'; exit 1; }
cd "$app_dir"
[[ -d data && $(readlink -f data) == "$app_dir/data" ]]
exec 9> .repair-preview.lock
flock -n 9 || { echo 'Another repair operation is running.'; exit 1; }
stamp=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p repair-backups
backup="$app_dir/repair-backups/$stamp-edit"
mkdir "$backup"
chmod 700 "$backup"
exec > >(tee -a "$backup/operation.log") 2>&1
echo "Recovery directory: $backup"
cp -- "$0" "$backup/deploy-script.sh"
docker inspect "$container" > "$backup/container.before.json"
original_id=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[0]["Id"])' "$backup/container.before.json")
docker image inspect "$previous_ref" > "$backup/image.before.json"

# Copy all files actually used by the live container, including its previous override.
project=$(python3 - "$backup" "$previous_ref" "$previous_revision" <<'PY'
import json, os, re, shutil, sys
root, expected, revision = sys.argv[1:]
load = lambda name: json.load(open(os.path.join(root, name)))
c = load('container.before.json')[0]
labels = c['Config']['Labels']
assert c['State']['Running'], 'Current bot is stopped; inspect before deploying.'
assert c['Config']['Image'] == expected, 'Current image changed; inspect before deploying.'
assert load('image.before.json')[0]['Config']['Labels'].get('org.opencontainers.image.revision') == revision, 'Previous image revision differs.'
assert labels.get('com.docker.compose.service') == 'app', 'Unexpected Compose service.'
assert labels.get('com.docker.compose.project.working_dir') == '/docker/necrologia-bot', 'Unexpected Compose directory.'
project = labels.get('com.docker.compose.project', '')
assert re.fullmatch(r'[a-z0-9][a-z0-9_-]*', project), 'Unexpected project name.'
env = dict(item.split('=', 1) for item in c['Config']['Env'])
assert env.get('PREVIEW_ONLY') == env.get('DRY_RUN') == 'true', 'Current test flags differ.'
assert len(c['Mounts']) == 1, 'Unexpected mounts.'
m = c['Mounts'][0]
assert (m['Type'], m['Source'], m['Destination'], m['RW']) == ('bind', '/docker/necrologia-bot/data', '/app/data', True), 'Unexpected data mount.'
files = labels.get('com.docker.compose.project.config_files', '').split(',')
assert files[0] == '/docker/necrologia-bot/docker-compose.yml' or os.path.realpath(files[0]).startswith('/docker/necrologia-bot/repair-backups/'), 'Unexpected base Compose file.'
copies = []
for i, source in enumerate(files):
    real = os.path.realpath(source)
    assert re.fullmatch(r'/[a-zA-Z0-9_./-]+', source), 'Unexpected Compose path.'
    assert real.startswith('/docker/necrologia-bot/') and os.path.isfile(real), 'Compose file outside app directory or absent.'
    assert i == 0 or real.startswith('/docker/necrologia-bot/repair-backups/'), 'Unexpected override location; inspect it first.'
    target = os.path.join(root, f'compose-{i}.before.yml')
    shutil.copyfile(real, target)
    copies.append(target)
open(os.path.join(root, 'compose.files'), 'w').write('\n'.join(copies) + '\n')
if os.path.isfile('/docker/necrologia-bot/.env'):
    shutil.copyfile('/docker/necrologia-bot/.env', os.path.join(root, 'env.before'))
print(project)
PY
)
mapfile -t files < "$backup/compose.files"
compose=(docker compose --project-name "$project" --project-directory "$app_dir")
if [[ -f "$backup/env.before" ]]; then compose+=(--env-file "$backup/env.before"); fi
for file in "${files[@]}"; do compose+=(-f "$file"); done
"${compose[@]}" config --format json > "$backup/compose.before.json" 2> "$backup/compose.errors.log" || { echo 'Compose cannot be resolved; inspect private backup before continuing.'; exit 1; }
"${compose[@]}" config --hash app > "$backup/service.hash.before" 2>> "$backup/compose.errors.log" || { echo 'Compose hash cannot be checked; bot was not stopped.'; exit 1; }
cat > "$backup/preview.override.yml" <<EOF
services:
  app:
    image: "$candidate"
    environment:
      PREVIEW_ONLY: "true"
      DRY_RUN: "true"
EOF
"${compose[@]}" -f "$backup/preview.override.yml" config --format json > "$backup/compose.preview.json" 2>> "$backup/compose.errors.log" || { echo 'Candidate Compose cannot be resolved; bot was not stopped.'; exit 1; }
python3 - "$backup" "$candidate" <<'PY'
import copy, json, os, subprocess, sys
root, candidate = sys.argv[1:]
load = lambda name: json.load(open(os.path.join(root, name)))
before, preview = load('compose.before.json'), load('compose.preview.json')
live = load('container.before.json')[0]
assert set(before['services']) == {'app'}, 'Unexpected additional services; inspect first.'
app = before['services']['app']
parts = open(os.path.join(root, 'service.hash.before')).read().split()
assert len(parts) == 2 and parts[0] == 'app' and parts[1] == live['Config']['Labels'].get('com.docker.compose.config-hash'), 'Compose configuration changed since the current container was created.'
assert app['image'] == live['Config']['Image'], 'Compose image differs from running container.'
assert app.get('container_name') == 'necrologia-bot', 'Compose container name changed.'
volumes = app.get('volumes', [])
assert len(volumes) == 1 and (volumes[0].get('type'), volumes[0].get('source'), volumes[0].get('target'), volumes[0].get('read_only', False)) == ('bind', '/docker/necrologia-bot/data', '/app/data', False), 'Compose data mount differs from runtime.'
expected = copy.deepcopy(before)
expected['services']['app']['image'] = candidate
expected['services']['app'].setdefault('environment', {}).update(PREVIEW_ONLY='true', DRY_RUN='true')
assert preview == expected, 'Changes exceed image and test flags.'
env = dict(item.split('=', 1) for item in live['Config']['Env'])
assert all(env.get(key) == value for key, value in app.get('environment', {}).items()), 'Compose environment differs from running container.'
assert env.get('ADMIN_PASSWORD'), 'Admin panel is disabled.'
networks = {before['networks'][key]['name'] for key in app['networks']}
assert set(live['NetworkSettings']['Networks']) == networks, 'Live networks differ from Compose.'
ids = subprocess.check_output(['docker', 'ps', '-q'], text=True).split()
others = json.loads(subprocess.check_output(['docker', 'inspect', *ids], text=True)) if ids else []
data = '/docker/necrologia-bot/data'
for other in others:
    if other['Id'] == live['Id']: continue
    for mount in other['Mounts']:
        source = os.path.realpath(mount['Source'])
        assert os.path.commonpath([source, data]) not in (source, data), 'Another running container can access bot data.'
size = sum(os.lstat(os.path.join(base, name)).st_size for base, _, names in os.walk(data) for name in names)
free = os.statvfs(root).f_bavail * os.statvfs(root).f_frsize
assert free > max(2 * 1024**3, 2 * size), 'Insufficient free space for backup.'
print('Verified: previous image, live Compose, test flags, mounts, networks and exclusive data access.')
PY

docker pull --platform linux/amd64 "$candidate"
[[ $(docker image inspect "$candidate" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}') == "$revision" ]]
previous_id=$(docker inspect "$container" --format '{{.Image}}')
candidate_id=$(docker image inspect "$candidate" --format '{{.Id}}')
docker image inspect "$candidate" > "$backup/image.candidate.json"
rollback_image="jimbe01/necrologia-bot:rollback-edit-$stamp"
docker image tag "$previous_id" "$rollback_image"
cat > "$backup/rollback.override.yml" <<EOF
services:
  app:
    image: "$rollback_image"
    environment:
      PREVIEW_ONLY: "true"
      DRY_RUN: "true"
EOF
# Snapshot paths and env file are preserved in the private rollback, never committed.
{
  printf '#!/usr/bin/env bash\nset -euo pipefail\numask 077\ncd %q\n' "$app_dir"
  printf 'backup=%q\nprevious_id=%q\n' "$backup" "$previous_id"
  printf '%q ' "${compose[@]}" -f "$backup/rollback.override.yml" up -d --no-deps --pull never app
  printf '\n'
  cat <<'ROLLBACK'
docker inspect necrologia-bot > "$backup/container.rollback.json"
python3 - "$backup/container.rollback.json" "$previous_id" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))[0]
env = dict(item.split('=', 1) for item in c['Config']['Env'])
assert c['State']['Running'] and c['Image'] == sys.argv[2], 'Previous image was not recovered.'
assert env.get('PREVIEW_ONLY') == env.get('DRY_RUN') == 'true', 'Recovered test flags differ.'
PY
echo 'Previous text candidate restored. Test flags remain enabled; authentication was not restored or deleted.'
ROLLBACK
} > "$backup/rollback.sh"
chmod 700 "$backup/rollback.sh"
stopped=0
recover() {
  result=$?
  trap - ERR
  if [[ "$stopped" == 1 ]]; then
    echo 'Deployment failed; recovering the previous text candidate in test mode.'
    bash "$backup/rollback.sh" > "$backup/recovery.log" 2>&1 || echo "Automatic recovery failed. Inspect private evidence: $backup"
  fi
  echo "Operation failed. Private evidence: $backup"
  exit "$result"
}
trap recover ERR
[[ $(docker inspect "$container" --format '{{.Id}}') == "$original_id" ]]
[[ $(docker inspect "$container" --format '{{.Image}}') == "$previous_id" ]]
[[ $(docker inspect "$container" --format '{{.Config.Image}}') == "$previous_ref" ]]
[[ $(df -PB1 "$backup" | awk 'NR==2 {print $4}') -gt 2147483648 ]]
stopped=1
echo 'Stopping only app to create a consistent data backup.'
"${compose[@]}" stop --timeout 30 app > "$backup/stop.log" 2>&1
[[ $(docker inspect "$container" --format '{{.State.Running}}') == false ]]
tar --acls --xattrs -czpf "$backup/data.tar.gz" -C "$app_dir" data
tar -tzf "$backup/data.tar.gz" > /dev/null
sha256sum "$backup/data.tar.gz" > "$backup/data.tar.gz.sha256"
sha256sum -c "$backup/data.tar.gz.sha256"
[[ $(docker inspect "$container" --format '{{.State.Running}}') == false ]]
echo 'Backup verified. Starting the edit/telemetry candidate with both test flags enabled.'
"${compose[@]}" -f "$backup/preview.override.yml" up -d --no-deps --pull never app > "$backup/start.log" 2>&1
docker inspect "$container" > "$backup/container.candidate.json"
python3 - "$backup/container.candidate.json" "$candidate" "$candidate_id" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))[0]
env = dict(item.split('=', 1) for item in c['Config']['Env'])
assert c['State']['Running'] and c['Config']['Image'] == sys.argv[2] and c['Image'] == sys.argv[3], 'Unexpected candidate runtime.'
assert env.get('PREVIEW_ONLY') == env.get('DRY_RUN') == 'true', 'Test flags were not applied.'
print('Verified runtime: PREVIEW_ONLY=true DRY_RUN=true')
PY
health_code='const http=require("http");const req=http.get({host:"127.0.0.1",port:process.env.ADMIN_PORT||3000,path:"/api/health"},r=>{let b="";r.on("data",c=>b+=c);r.on("end",()=>{try{const j=JSON.parse(b);console.log(JSON.stringify({status:j.status,waStatus:j.waStatus,uptime:j.uptime}));process.exit(r.statusCode===200?0:1)}catch{process.exit(1)}})});req.setTimeout(3000,()=>{req.destroy();process.exit(1)});req.on("error",()=>process.exit(1));'
ready=0
for attempt in {1..12}; do
  if docker exec "$container" node -e "$health_code" > "$backup/health.json" 2>/dev/null; then ready=1; break; fi
  sleep 5
done
[[ "$ready" == 1 ]]
sleep 15
docker exec "$container" node -e "$health_code" > "$backup/health.json"
docker logs --tail 250 "$container" > "$backup/candidate.log" 2>&1
cat "$backup/health.json"
python3 - "$backup/candidate.log" <<'PY'
import re, sys
log = open(sys.argv[1], errors='replace').read()
print('WA versions observed:', ', '.join(re.findall(r'Usando WA version: ([0-9.]+)', log)) or 'not yet reported')
print('Disconnect codes observed:', ', '.join(re.findall(r'Conexi.n cerrada \(c.digo: ([0-9]+)', log)) or 'none')
PY
stopped=0
trap - ERR
printf 'Candidate: %s\nRevision: %s\nRecovery: bash %s/rollback.sh\n' "$candidate" "$revision" "$backup"
echo 'Edit/telemetry preview is running. Original Compose files and authentication were not changed. WhatsApp acceptance is still required.'
