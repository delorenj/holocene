"""Explicit opt-in composition for the existing watcher authority producer.

No enrollment, endpoint, bucket, credentials, directories or ledgers are created.
Mappings must name the already configured mc alias and its actual HTTPS endpoint.
"""
import json
from pathlib import Path

from withdrawal_authority import Authority
from withdrawal_coordinator import Coordinator
from withdrawal_mc import McTransport

_KEYS = ('HOLOC_WATCHER_AUTHORITY_DB', 'HOLOC_WATCHER_LOCK_DIR',
         'HOLOC_WATCHER_SCRATCH_DIR', 'HOLOC_WATCHER_CAR_ROUTE',
         'HOLOC_WATCHER_ROUTE_BUCKETS', 'HOLOC_WATCHER_MC_ALIAS',
         'HOLOC_WATCHER_MC_ENDPOINT')


def composition(env, mc, car_bucket):
    values = [env.get(key) for key in _KEYS]
    if not any(values):
        return {}
    if not all(isinstance(value, str) and value for value in values):
        raise ValueError('incomplete watcher authority configuration')
    db, lock, scratch, car_route, raw_routes, alias, endpoint = values
    if not all(Path(p).is_absolute() for p in (db, lock, scratch)) or not Path(db).is_file():
        raise ValueError('existing absolute authority paths required')
    def unique(pairs):
        obj = {}
        for key, value in pairs:
            if key in obj: raise ValueError('duplicate route')
            obj[key] = value
        return obj
    routes = json.loads(raw_routes, object_pairs_hook=unique)
    if not isinstance(routes, dict) or routes.get(car_route) != car_bucket or len(set(routes.values())) != len(routes):
        raise ValueError('car route and distinct physical buckets required')
    transport = McTransport(routes, mc, alias, scratch, canonical_endpoint=endpoint)
    authority = Authority(db)
    # Opening and reading every named route validates existing schema/routes;
    # namespace binding is verified by Coordinator at the publication edge.
    for route in routes:
        authority.publications(route)
        authority.inventory_status(route)
    return {'withdrawal_coordinator': Coordinator(authority, lock, transport),
            'withdrawal_route': car_route,
            'withdrawal_routes': {bucket: route for route, bucket in routes.items()}}
