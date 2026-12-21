"""Read-only public IP intelligence for browser network checks. No reports or keys are stored."""
from __future__ import annotations

import copy
import ipaddress
import json
import threading
import time
from collections import OrderedDict

import httpx
from fastapi import HTTPException, Request
from fastapi.responses import PlainTextResponse

_cache = OrderedDict()
_rates = OrderedDict()
_lock = threading.Lock()
_slots = threading.BoundedSemaphore(4)
_cooldown = {}


def public_ip(value):
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        raise HTTPException(422, "请提供有效公网 IP")
    if not address.is_global or address.is_multicast or address.is_reserved or getattr(address, 'scope_id', None) or getattr(address, 'ipv4_mapped', None) and not address.ipv4_mapped.is_global:
        raise HTTPException(422, "仅支持公网 IP，不支持本机、内网或保留地址")
    return str(address)


def fetch_json(url):
    # Provider URLs are fixed in this module; callers can supply only a validated IP.
    with httpx.Client(timeout=httpx.Timeout(4.0), follow_redirects=False, headers={"User-Agent": "Mozilla/5.0 ModelToolNetworkCheck", "Accept": "application/json"}) as client:
        with client.stream("GET", url) as response:
            if response.status_code != 200:
                raise ValueError("provider unavailable")
            chunks, size = [], 0
            deadline = time.monotonic() + 5
            for chunk in response.iter_bytes():
                size += len(chunk)
                if size > 65536 or time.monotonic() > deadline:
                    raise ValueError("provider response limit")
                chunks.append(chunk)
            value = json.loads(b"".join(chunks))
            if not isinstance(value, dict):
                raise ValueError("invalid provider response")
            return value


def clean(value, limit=180):
    return str(value or '')[:limit]


def normalize(address, data, source):
    if data.get('error') or data.get('success') is False or str(ipaddress.ip_address(data.get('ip', ''))) != address:
        raise ValueError('provider did not identify requested IP')
    if source == 'ipapi.is':
        geo, asn, company = data.get('location') or {}, data.get('asn') or {}, data.get('company') or {}
        country, city, timezone = geo.get('country_code'), geo.get('city'), geo.get('timezone')
        org, number = asn.get('org') or asn.get('descr'), asn.get('asn')
        intel = {key: data.get(raw) if isinstance(data.get(raw), bool) else None for key, raw in
                 [('isDatacenter', 'is_datacenter'), ('isProxy', 'is_proxy'), ('isVpn', 'is_vpn'), ('isTor', 'is_tor'), ('isAbuser', 'is_abuser'), ('isMobile', 'is_mobile')]}
        intel.update(companyName=clean(company.get('name')), companyType=clean(company.get('type'), 40), asnType=clean(asn.get('type'), 40))
    else:
        connection = data.get('connection') or {}
        country, city, timezone = data.get('country_code'), data.get('city'), (data.get('timezone') or {}).get('id')
        org, number = connection.get('org') or connection.get('isp'), connection.get('asn')
        intel = {key: None for key in ('isDatacenter', 'isProxy', 'isVpn', 'isTor', 'isAbuser', 'isMobile')}
        intel.update(companyName=clean(connection.get('isp')), companyType='', asnType='')
    intel['source'] = source
    organization = clean(org)
    # Keep organization heuristics separate from provider-confirmed boolean labels.
    hosting = any(word in organization.lower() for word in ('cloud', 'hosting', 'datacenter', 'data center', 'hetzner', 'digitalocean', 'vultr', 'ovh', 'amazon technologies', 'microsoft corporation'))
    return {'ip': address, 'geo': {'country': clean(country, 2).upper(), 'city': clean(city, 80), 'region': clean(data.get('region') or (data.get('location') or {}).get('state'), 80), 'timezone': clean(timezone, 80)},
            'network': {'asn': clean(number, 30), 'asOrg': organization, 'heuristicType': 'datacenter' if hosting else 'unknown', 'intel': intel},
            'source': source, 'observedAt': int(time.time()), 'warnings': [] if source == 'ipapi.is' else ['风险标签数据暂未取得；网络性质可来自机构名称启发式判断。']}


def lookup(value):
    address = public_ip(value)
    current = time.monotonic()
    with _lock:
        cached = _cache.get(address)
        if cached and cached[0] > current:
            _cache.move_to_end(address)
            return copy.deepcopy(cached[1])
    if not _slots.acquire(blocking=False):
        raise HTTPException(429, "IP 情报请求较多，请稍后重试")
    result = None
    try:
        for source, url in [('ipapi.is', 'https://api.ipapi.is/?q=' + address), ('ipwho.is', 'https://ipwho.is/' + address)]:
            with _lock:
                if _cooldown.get(source, 0) > time.monotonic():
                    continue
            try:
                result = normalize(address, fetch_json(url), source)
                break
            except Exception:
                with _lock:
                    _cooldown[source] = time.monotonic() + 30
        if result is None:
            raise HTTPException(503, "公开 IP 情报服务暂不可用，请重试")
        with _lock:
            _cache[address] = (time.monotonic() + 180, result)
            while len(_cache) > 256:
                _cache.popitem(last=False)
        return copy.deepcopy(result)
    finally:
        _slots.release()


def rate(request):
    key = request.client.host if request.client else 'unknown'
    now = time.monotonic()
    with _lock:
        start, count = _rates.get(key, (now, 0))
        if now - start >= 60:
            start, count = now, 0
        if count >= 45:
            raise HTTPException(429, '请求较多，请一分钟后重试')
        _rates[key] = (start, count + 1)
        _rates.move_to_end(key)
        while len(_rates) > 256:
            _rates.popitem(last=False)


def mask_ip(value):
    address = ipaddress.ip_address(value)
    return '.'.join(str(address).split('.')[:2]) + '.***.***' if address.version == 4 else ':'.join(address.exploded.split(':')[:2]) + ':****:****'


def register(app):
    @app.get('/api/network/ping')
    def ping():
        return {'ok': True}

    @app.get('/api/network/lookup')
    def ip_lookup(request: Request, ip: str):
        rate(request)
        return lookup(ip)

    @app.get('/api/network/inspect')
    def inspect(request: Request, ip: str = '', format: str = 'json', mask: bool = False):
        rate(request)
        if format not in ('json', 'text'):
            raise HTTPException(422, '仅支持 json 或 text 格式')
        supplied = ip or (request.client.host if request.client else '')
        try:
            public_ip(supplied)
        except HTTPException:
            if ip:
                raise
            # A loopback visit is a local service-process self-check, explicitly labeled.
            try:
                supplied = fetch_json('https://api.ipify.org?format=json').get('ip', '')
                public_ip(supplied)
            except Exception:
                raise HTTPException(503, '本机服务出口自检未取得结果；可用 ip 参数查询已知公网出口')
        result = lookup(supplied)
        result['perspective'] = 'supplied-ip' if ip else 'client' if supplied == (request.client.host if request.client else '') else 'local-service'
        if mask:
            result['ip'] = mask_ip(result['ip'])
        if format == 'text':
            intel = result['network']['intel']
            flag = lambda key: 'unknown' if intel[key] is None else str(intel[key]).lower()
            return PlainTextResponse('\n'.join(['IP: ' + result['ip'], 'Country: ' + result['geo']['country'], 'ASN: ' + result['network']['asn'], 'Organization: ' + result['network']['asOrg'], 'Source: ' + result['source'], 'Perspective: ' + result['perspective']] + [key + ': ' + flag(key) for key in ('isDatacenter', 'isProxy', 'isVpn', 'isTor', 'isAbuser')]) + '\n')
        return result
