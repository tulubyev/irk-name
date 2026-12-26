#!/usr/bin/env python3
"""Summarize selected Traefik routers from stdin; no IPs are output."""
import argparse
import collections
import datetime as dt
import ipaddress
import json
import re
import socket
import sys
from functools import lru_cache
from pathlib import Path

import maxminddb

CLF = re.compile(r'^\s*(\S+)\s+\S+\s+\S+\s+\[[^]]+\]\s+"(?:[^"\\]|\\.)*"\s+(\d{3})\s+\S+\s+"(?:[^"\\]|\\.)*"\s+"((?:[^"\\]|\\.)*)"\s+\d+\s+"([^" ]+)"')
BOT = re.compile(r'bot\b|crawler|spider|slurp|bingpreview|curl/|wget/', re.I)


def parse(line, routers):
    m = CLF.match(line)
    if not m:
        return None
    ip, status, agent, router = m.groups()
    if router not in routers and router.split('@', 1)[0] not in routers:
        return None
    try:
        ipaddress.ip_address(ip)
    except ValueError:
        return None
    return ip, int(status), agent


@lru_cache(maxsize=2048)
def verify(ip, provider):
    """Forward-confirmed reverse DNS. Failed lookups are unverified, never blocked."""
    try:
        hostname = socket.gethostbyaddr(ip)[0].lower().rstrip('.')
        suffixes = ('.googlebot.com', '.google.com', '.googleusercontent.com') if provider == 'google' else ('.yandex.ru', '.yandex.net', '.yandex.com')
        if not any(hostname.endswith(s) for s in suffixes):
            return False
        return any(addr[4][0] == ip for addr in socket.getaddrinfo(hostname, None, type=socket.SOCK_STREAM))
    except (OSError, UnicodeError):
        return False


def category(ip, agent, verify_dns=True):
    ua = agent.lower()
    if agent == '-' or not agent:
        return 'нет User-Agent'
    if 'googlebot' in ua:
        if not verify_dns:
            return 'Google: DNS-проверка отключена'
        return 'Google: подтверждён' if verify(ip, 'google') else 'Google: не подтверждён'
    if 'yandex' in ua:
        if not verify_dns:
            return 'Яндекс: DNS-проверка отключена'
        return 'Яндекс: подтверждён' if verify(ip, 'yandex') else 'Яндекс: не подтверждён'
    return 'другие автоматические клиенты (по User-Agent)' if BOT.search(ua) else 'прочие запросы'


def main(argv=None):
    parser = argparse.ArgumentParser(description='Агрегированный отчёт по маршрутам Traefik из stdin')
    parser.add_argument('geoip_dir', nargs='?', default='/geoip', help='каталог GeoLite2 MMDB (по умолчанию /geoip)')
    parser.add_argument('--router', action='append', required=True, metavar='ИМЯ', help='точное имя маршрутизатора, например site@docker; для нескольких повторите флаг')
    parser.add_argument('--no-dns', action='store_true', help='не проверять поисковых роботов по DNS')
    args = parser.parse_args(argv)
    if args.router and any(not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]*(?:@[A-Za-z0-9][A-Za-z0-9_.-]*)?', r) for r in args.router):
        parser.error('допустимы буквы, цифры, точка, дефис, подчёркивание и необязательный суффикс @provider')
    routers = frozenset(args.router)
    folder = Path(args.geoip_dir)
    databases = {}
    try:
        for name in ('City', 'Country', 'ASN'):
            databases[name] = maxminddb.open_database(str(folder / f'GeoLite2-{name}.mmdb'))
    except (OSError, ValueError) as e:
        print(f'Не удалось открыть базы GeoLite2: {e}', file=sys.stderr)
        return 2
    counts, countries, cities, providers, statuses = (collections.Counter() for _ in range(5))
    unique = set()
    skipped = 0
    socket.setdefaulttimeout(2)
    for line in sys.stdin:
        record = parse(line, routers)
        if not record:
            skipped += 1
            continue
        ip, status, agent = record
        unique.add(ip)
        statuses[str(status // 100) + 'xx'] += 1
        counts[category(ip, agent, verify_dns=not args.no_dns)] += 1
        city = databases['City'].get(ip) or {}
        names = city.get('city', {}).get('names', {})
        cities[names.get('ru') or names.get('en') or 'не определён'] += 1
        country = databases['Country'].get(ip) or {}
        asn = databases['ASN'].get(ip) or {}
        countries[country.get('country', {}).get('iso_code', 'не определена')] += 1
        providers[asn.get('autonomous_system_organization', 'не определена')] += 1
    if not unique:
        print('Не найдено записей указанных маршрутизаторов в ожидаемом формате Traefik CLF; проверьте имена и формат журнала.', file=sys.stderr)
    metadata = {name: dt.datetime.fromtimestamp(db.metadata().build_epoch, dt.timezone.utc).isoformat() for name, db in databases.items()}
    print(json.dumps({'запросов': sum(counts.values()), 'уникальных_IP_за_период': len(unique), 'категории': dict(counts), 'страны_по_запросам': dict(countries.most_common(20)), 'города_по_запросам': dict(cities.most_common(20)), 'сети_по_запросам': dict(providers.most_common(20)), 'HTTP_статусы': dict(statuses), 'пропущено_строк': skipped, 'даты_баз_UTC': metadata}, ensure_ascii=False, indent=2))
    for db in databases.values():
        db.close()
    return 0 if unique else 1


if __name__ == '__main__':
    sys.exit(main())
