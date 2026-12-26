#!/usr/bin/env bash
set -euo pipefail
network="traffic-ci-$$"
web="traffic-web-ci-$$"
collector="traffic-collector-ci-$$"
cleanup() { docker rm -f "$web" "$collector" >/dev/null 2>&1 || true; docker network rm "$network" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker network create "$network" >/dev/null
docker run -d --name "$collector" --network "$network" --network-alias traffic irk-name-traffic:ci >/dev/null
docker run -d --name "$web" --network "$network" irk-name-web:ci >/dev/null
# Each public request is counted once despite internal nginx redirects.
docker exec "$web" wget -qO- --header='X-Forwarded-For: 8.8.8.8' --header='User-Agent: test' --header='Referer: https://example.org/from' 'http://127.0.0.1/?campaign=integration' >/dev/null
docker exec "$web" wget -qO- --header='X-Forwarded-For: 8.8.8.8' --header='User-Agent: test' http://127.0.0.1/persona/nonexistent-ci/ >/dev/null 2>&1 || true
ok=0
for _ in $(seq 1 20); do
  summary=$(docker exec "$web" wget -qO- http://traffic:8089/summary || true)
  if printf '%s' "$summary" | python3 -c 'import json,sys; v=json.load(sys.stdin); assert v["requests"] == 2; assert v["daily_unique_ips"][0]["count"] == 1; assert any(e["url"] == "https://127.0.0.1/?campaign=integration" and e["referer"] == "https://example.org/from" and e["ip"] == "8.8.8.8" for e in v["events"]); assert v["persons"].get("nonexistent-ci") == 1' 2>/dev/null; then
    ok=1
    break
  fi
  sleep 1
done
if [ "$ok" != 1 ]; then
  echo "Unexpected initial traffic summary: $summary" >&2
  docker logs "$web" 2>&1 | tail -20 >&2
  docker logs "$collector" 2>&1 | tail -20 >&2
  exit 1
fi
# Exercise the exact burst threshold and the unblock endpoint through the internal network.
docker exec -i "$collector" python - "$web" <<'PY'
import json, sys, time, urllib.error, urllib.request
web = sys.argv[1]
def page():
    req = urllib.request.Request(f'http://{web}/', headers={'X-Forwarded-For': '8.8.4.4', 'User-Agent': 'integration-test'})
    try:
        with urllib.request.urlopen(req, timeout=3) as r: return r.status
    except urllib.error.HTTPError as e: return e.code
statuses = [page() for _ in range(11)]
assert statuses == [200] * 10 + [403], statuses
assert page() == 403
for _ in range(30):
    with urllib.request.urlopen('http://127.0.0.1:8089/summary') as r: data = json.load(r)
    if data['bot_total'] >= 11 and any(b['ip'] == '8.8.4.4' and b['active'] for b in data['blocks']): break
    time.sleep(.1)
else: raise AssertionError('ban or classified requests not found')
req = urllib.request.Request('http://127.0.0.1:8089/unblock', data=json.dumps({'ip':'8.8.4.4'}).encode(), headers={'Content-Type':'application/json'}, method='POST')
with urllib.request.urlopen(req) as r: assert r.status == 204
assert page() == 200
print('Burst blocked, separated, and manually unblocked.')
PY
# The site must stay reachable if the optional guard/collector is unavailable.
docker stop "$collector" >/dev/null
docker exec "$web" wget -qO- --header='X-Forwarded-For: 9.9.9.9' http://127.0.0.1/ >/dev/null
echo 'Site remains available when the collector is stopped.'
