#!/usr/bin/env bash
# Activate the verified 3.0.7 image for real publication after WhatsApp confirmation.
# Keeps the live Compose settings and authentication; rollback restores both test flags.
set -Eeuo pipefail
umask 077
app_dir=/docker/necrologia-bot
container=necrologia-bot
previous_ref=jimbe01/necrologia-bot@sha256:d2a458c5678f752e166a76e2f109340e2c19d565dcc16cb8d06d4450a2e3fac7
previous_revision=a4b44f735233046f238fd8995742c6f31c639b30
# Immutable photo candidate verified in push CI 48320895985 and PR CI 48320907680.
revision=a4b44f735233046f238fd8995742c6f31c639b30
candidate=jimbe01/necrologia-bot@sha256:d2a458c5678f752e166a76e2f109340e2c19d565dcc16cb8d06d4450a2e3fac7
[[ "$revision" =~ ^[0-9a-f]{40}$ && "$candidate" =~ ^jimbe01/necrologia-bot@sha256:[0-9a-f]{64}$ ]] || { echo 'Candidate is not verified and pinned; bot was not changed.'; exit 1; }

[[ $(id -u) == 0 ]] || { echo 'Run as root on the VPS.'; exit 1; }
cd "$app_dir"
[[ -d data && $(readlink -f data) == "$app_dir/data" ]]
exec 9> .repair-preview.lock
flock -n 9 || { echo 'Another repair operation is running.'; exit 1; }
stamp=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p repair-backups
backup="$app_dir/repair-backups/$stamp-production"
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
from urllib.parse import urlsplit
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
assert all(env.get(key, '').strip() for key in ('AMC_USERNAME', 'AMC_PASSWORD', 'ADMIN_PASSWORD', 'XAI_API_KEY')), 'Required site/admin/AI credentials are missing; nothing was activated.'
site = urlsplit(env.get('AMC_BASE_URL') or 'https://www.amcannunci.it')
assert site.scheme == 'https' and site.hostname in ('www.amcannunci.it', 'amcannunci.it') and site.port in (None, 443) and not site.username and not site.password, 'Unexpected site destination.'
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
cat > "$backup/production.override.yml" <<EOF
services:
  app:
    image: "$candidate"
    environment:
      PREVIEW_ONLY: "false"
      DRY_RUN: "false"
EOF
"${compose[@]}" -f "$backup/production.override.yml" config --format json > "$backup/compose.preview.json" 2>> "$backup/compose.errors.log" || { echo 'Candidate Compose cannot be resolved; bot was not stopped.'; exit 1; }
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
expected['services']['app'].setdefault('environment', {}).update(PREVIEW_ONLY='false', DRY_RUN='false')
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

# Authenticate internally without printing password, token, numbers or session contents.
# Keep this check before the browser preflight and repeat it just before stopping the app.
idle_code=$(cat <<'JS'
(async()=>{const base='http://127.0.0.1:'+(process.env.ADMIN_PORT||3000)+'/api';
const login=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:process.env.ADMIN_PASSWORD}),signal:AbortSignal.timeout(5000)});
if(!login.ok)throw Error();const auth=await login.json();if(typeof auth.token!=='string'||!auth.token)throw Error();
const response=await fetch(base+'/status',{headers:{Authorization:'Bearer '+auth.token},signal:AbortSignal.timeout(5000)});
if(!response.ok)throw Error();const status=await response.json();
if(status.sessions!==0||status.waStatus!=='open')throw Error();
console.log(JSON.stringify({sessions:0,waStatus:'open'}));
})().catch(()=>{console.error('Preflight failed: require WhatsApp open, no active conversations and working admin login. Bot unchanged.');process.exitCode=1;});
JS
)
docker exec "$container" node -e "$idle_code"

# Log in and inspect the dashboard only: no form, image upload, confirmation or save.
site_code=$(cat <<'JS'
const output=console.log.bind(console);console.log=()=>{};console.warn=()=>{};console.error=()=>{};
let helpers;
try {
  helpers=await import('./dist/browser/helpers.js');
  const page=await helpers.ensureBrowser();await helpers.login(page);
  const entry=await page.evaluate(()=>Array.from(document.querySelectorAll('a')).some(a=>a.href&&a.href.includes('inserisci')));
  if(!entry)throw Error();
  output(JSON.stringify({siteLogin:'ok',editorEntryAvailable:true}));
} catch {output(JSON.stringify({siteLogin:'failed',activation:'blocked'}));process.exitCode=1;}
finally {if(helpers)try{await helpers.closeBrowser();}catch{process.exitCode=1;}}
JS
)
echo 'Checking site login and dashboard only; no obituary is created or published.'
timeout 90 docker exec "$container" node --input-type=module -e "$site_code"

docker pull --platform linux/amd64 "$candidate"
[[ $(docker image inspect "$candidate" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}') == "$revision" ]]
previous_id=$(docker inspect "$container" --format '{{.Image}}')
candidate_id=$(docker image inspect "$candidate" --format '{{.Id}}')
docker image inspect "$candidate" > "$backup/image.candidate.json"
rollback_image="jimbe01/necrologia-bot:rollback-production-$stamp"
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
echo '3.0.7 restored in test mode: PREVIEW_ONLY=true DRY_RUN=true. Current authentication/data were preserved.'
ROLLBACK
} > "$backup/rollback.sh"
chmod 700 "$backup/rollback.sh"
stopped=0
recover() {
  result=$?
  trap - ERR
  if [[ "$stopped" == 1 ]]; then
    # Capture evidence before Compose recreates the container for rollback.
    docker inspect "$container" > "$backup/container.failed.json" 2>/dev/null || true
    docker logs --tail 3000 "$container" > "$backup/candidate.failed.log" 2>&1 || true
    echo 'Activation failed; recovering 3.0.7 in test mode.'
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
docker exec "$container" node -e "$idle_code"
stopped=1
echo 'Stopping only app to create a consistent data backup.'
"${compose[@]}" stop --timeout 30 app > "$backup/stop.log" 2>&1
[[ $(docker inspect "$container" --format '{{.State.Running}}') == false ]]
tar --acls --xattrs -czpf "$backup/data.tar.gz" -C "$app_dir" data
tar -tzf "$backup/data.tar.gz" > /dev/null
sha256sum "$backup/data.tar.gz" > "$backup/data.tar.gz.sha256"
sha256sum -c "$backup/data.tar.gz.sha256"
[[ $(docker inspect "$container" --format '{{.State.Running}}') == false ]]
echo 'Backup verified. Activating real publication: PREVIEW_ONLY=false DRY_RUN=false. WhatsApp #conferma is still required.'
"${compose[@]}" -f "$backup/production.override.yml" up -d --no-deps --pull never app > "$backup/start.log" 2>&1
docker inspect "$container" > "$backup/container.candidate.json"
python3 - "$backup/container.candidate.json" "$candidate" "$candidate_id" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))[0]
env = dict(item.split('=', 1) for item in c['Config']['Env'])
assert c['State']['Running'] and c['Config']['Image'] == sys.argv[2] and c['Image'] == sys.argv[3], 'Unexpected candidate runtime.'
assert c['RestartCount'] == 0 and not c['State']['OOMKilled'], 'Candidate already restarted or was OOM killed.'
assert env.get('PREVIEW_ONLY') == env.get('DRY_RUN') == 'false', 'Production flags were not applied.'
print('Verified runtime: PREVIEW_ONLY=false DRY_RUN=false')
PY
health_code='const http=require("http");const req=http.get({host:"127.0.0.1",port:process.env.ADMIN_PORT||3000,path:"/api/health"},r=>{let b="";r.on("data",c=>b+=c);r.on("end",()=>{try{const j=JSON.parse(b);console.log(JSON.stringify({status:j.status,waStatus:j.waStatus,uptime:j.uptime}));process.exit(r.statusCode===200?0:1)}catch{process.exit(1)}})});req.setTimeout(3000,()=>{req.destroy();process.exit(1)});req.on("error",()=>process.exit(1));'
ready=0
for attempt in {1..12}; do
  if docker exec "$container" node -e "$health_code" > "$backup/health.json" 2>/dev/null; then ready=1; break; fi
  sleep 5
done
[[ "$ready" == 1 ]]
echo 'Observing the candidate for at least five minutes; do not send test messages yet.'
for attempt in {1..30}; do
  sleep 10
  docker inspect "$container" > "$backup/container.check.json"
  docker exec "$container" node -e "$health_code" > "$backup/health.json"
  python3 - "$backup/container.candidate.json" "$backup/container.check.json" "$backup/health.json" "$attempt" <<'PY'
import json, sys
baseline, current, health = [json.load(open(name)) for name in sys.argv[1:4]]
baseline, current = baseline[0], current[0]
assert current['Id'] == baseline['Id'] and current['Image'] == baseline['Image'], 'Candidate container or image changed during observation.'
assert current['State']['Running'] and not current['State']['OOMKilled'], 'Candidate stopped or was OOM killed.'
assert current['RestartCount'] == baseline['RestartCount'] == 0, 'Candidate restarted during observation.'
assert current['State']['StartedAt'] == baseline['State']['StartedAt'], 'Process start changed during observation.'
assert health.get('status') == 'ok', 'Health is not OK.'
if int(sys.argv[4]) >= 28:
    assert health.get('waStatus') == 'open', 'WhatsApp was not open during the final observation samples.'
PY
  if (( attempt % 3 == 0 )); then printf 'Stability: %ss elapsed; same container/start, zero restarts.\n' "$((attempt * 10))"; fi
done
started_at=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[0]["State"]["StartedAt"])' "$backup/container.candidate.json")
docker logs --since "$started_at" "$container" > "$backup/candidate.log" 2>&1
cat "$backup/health.json"
python3 - "$backup/candidate.log" <<'PY'
import json, re, sys
from collections import Counter
log = open(sys.argv[1], errors='replace').read()
print('WA versions observed:', ', '.join(re.findall(r'Usando WA version: ([0-9.]+)', log)) or 'not yet reported')
print('Disconnect codes observed:', ', '.join(re.findall(r'Conexi.n cerrada \(c.digo: ([0-9]+)', log)) or 'none')
outcomes, server_codes, connection_stages, close_codes = Counter(), Counter(), Counter(), Counter()
for line in log.splitlines():
    try:
        item = json.loads(line)
    except ValueError:
        continue
    if not isinstance(item, dict) or item.get('schema') != 1:
        continue
    if item.get('event') == 'wa.connection':
        if item.get('stage') in ('connecting', 'closed', 'retry_scheduled', 'open', 'stopped', 'manual_reconnect',
                                  'manual_new_qr', 'credentials_saved', 'credentials_failed'):
            connection_stages[item['stage']] += 1
        code = item.get('code')
        if item.get('stage') == 'closed' and type(code) is int and 0 <= code <= 99999:
            close_codes[str(code)] += 1
        continue
    if item.get('event') != 'wa.retry' or item.get('stage') != 'end':
        continue
    if item.get('outcome') in ('failed', 'limit', 'request_completed', 'skipped_closed', 'skipped_unavailable'):
        outcomes[item['outcome']] += 1
    code = item.get('serverCode')
    if item.get('outcome') == 'failed' and type(code) is int and 0 <= code <= 99999:
        server_codes[str(code)] += 1
print('Recovery outcomes observed:', json.dumps(dict(outcomes), sort_keys=True))
print('Recovery server codes observed:', json.dumps(dict(server_codes), sort_keys=True))
print('Connection stages observed:', json.dumps(dict(connection_stages), sort_keys=True))
print('Connection close codes observed:', json.dumps(dict(close_codes), sort_keys=True))
PY
stopped=0
trap - ERR
printf 'Candidate: %s\nRevision: %s\nRecovery: bash %s/rollback.sh\n' "$candidate" "$revision" "$backup"
echo 'Production mode passed five minutes without process restarts. Authentication and original Compose were preserved. No obituary was published by this script. Review the actual site preview in WhatsApp; #conferma now publishes for real.'
