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
# Both a page and a missing URL must count once despite nginx internal redirects.
docker exec "$web" wget -qO- --header='X-Forwarded-For: 8.8.8.8' --header='User-Agent: test' --header='Referer: https://example.org/from' 'http://127.0.0.1/?campaign=integration' >/dev/null
docker exec "$web" wget -qO- --header='X-Forwarded-For: 8.8.8.8' --header='User-Agent: test' http://127.0.0.1/persona/nonexistent-ci/ >/dev/null 2>&1 || true
for _ in $(seq 1 20); do
  summary=$(docker exec "$web" wget -qO- http://traffic:8089/summary || true)
  if printf '%s' "$summary" | python3 -c 'import json,sys; v=json.load(sys.stdin); assert v["requests"] == 2; assert v["daily_unique_ips"][0]["count"] == 1; assert any(e["url"] == "https://127.0.0.1/?campaign=integration" and e["referer"] == "https://example.org/from" and e["ip"] == "8.8.8.8" for e in v["events"]); assert v["persons"].get("nonexistent-ci") == 1' 2>/dev/null; then
    echo 'Mirrored requests counted once, with one daily unique IP.'
    exit 0
  fi
  sleep 1
done
echo 'Traffic integration did not return expected aggregates.' >&2
printf 'Summary: %s\n' "$summary" >&2
docker logs "$web" 2>&1 | tail -20 >&2
docker logs "$collector" 2>&1 | tail -20 >&2
exit 1
