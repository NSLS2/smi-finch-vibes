"""Authenticated workstation adapter for the Finch QueueServer panel."""

import math
import os
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException


SMI_QUEUE = 'https://xf12id2-smi-qs1.nsls2.bnl.gov'
READS = {
    'getStatus': 'status', 'getQueue': 'queue/get', 'getQueueHistory': 'history/get',
    'getPlansAllowed': 'plans/allowed', 'getDevicesAllowed': 'devices/allowed',
    'getRunsActive': 're/runs/active', 'getConsoleOutput': 'console_output_update',
}
WRITES = {
    'addQueueItem': 'queue/item/add', 'executeQueueItem': 'queue/item/execute',
    'removeQueueItem': 'queue/item/remove', 'startQueue': 'queue/start',
    'setQueueAutostart': 'queue/autostart',
    'openEnvironment': 'environment/open', 'closeEnvironment': 'environment/close',
    'pauseRE': 're/pause',
    'resumeRE': 're/resume', 'abortRE': 're/abort',
}


EXPOSURE_TIMES = ('exp_t', 'meas_t', 'period_delay')


def exposure_seconds(name, value):
    # Older Finch clients and copied queue items may supply a decimal as text.
    try:
        seconds = float(value)
    except (TypeError, ValueError, OverflowError):
        seconds = None
    if isinstance(value, bool) or seconds is None or not math.isfinite(seconds):
        raise HTTPException(422, f'det_exposure_time: {name} must be a finite number in seconds.')
    return seconds


def exposure_item(body):
    item = body.get('item')
    if not isinstance(item, dict) or item.get('name') != 'det_exposure_time':
        return body
    item = item.copy()
    if isinstance(item.get('kwargs'), dict):
        item['kwargs'] = {key: exposure_seconds(key, value) if key in EXPOSURE_TIMES else value
                          for key, value in item['kwargs'].items()}
    if isinstance(item.get('args'), list):
        args = item['args'].copy()
        for i, (name, value) in enumerate(zip(EXPOSURE_TIMES, args)):
            args[i] = exposure_seconds(name, value)
        item['args'] = args
    return {**body, 'item': item}


def forward(client, operation, body):
    path = READS.get(operation) or WRITES.get(operation)
    if path is None:
        raise HTTPException(404, 'Unknown QueueServer operation')
    key = os.environ.get('QSERVER_HTTP_SERVER_API_KEY')
    uri = os.environ.get('QSERVER_HTTP_SERVER_URI', SMI_QUEUE).rstrip('/')
    target = urlsplit(uri)
    if (target.scheme != 'https' or not target.hostname or target.username is not None
            or target.password is not None or target.query or target.fragment):
        raise HTTPException(503, 'Configure an HTTPS QSERVER_HTTP_SERVER_URI on the workstation.')
    if not key:
        raise HTTPException(503, 'Launch local-browser with QSERVER_HTTP_SERVER_API_KEY set.')
    root = uri if target.path.endswith('/api') else f'{uri}/api'
    headers = {'Authorization': f'ApiKey {key}'}
    if operation in ('addQueueItem', 'executeQueueItem'):
        body = exposure_item(body)
    if operation == 'setQueueAutostart' and (set(body) != {'enable'} or not isinstance(body['enable'], bool)):
        raise HTTPException(422, 'Queue autostart requires a boolean enable value.')
    try:
        if operation == 'getConsoleOutput':
            cursor = body.get('last_msg_uid', 'ALL')
            if not isinstance(cursor, str) or not 1 <= len(cursor) <= 128:
                raise HTTPException(422, 'Invalid console message cursor.')
            # bluesky-httpserver expects a JSON body on this GET; browsers cannot send one.
            response = client.request('GET', f'{root}/{path}', headers=headers, json={'last_msg_uid': cursor})
        elif operation in READS:
            response = client.get(f'{root}/{path}', headers=headers)
        else:
            response = client.post(f'{root}/{path}', headers=headers, json=body)
        response.raise_for_status()
        data = response.json()
        if not isinstance(data, dict):
            raise ValueError('Expected JSON object')
    except httpx.HTTPStatusError as exc:
        message = f'QueueServer {target.hostname}: HTTP {exc.response.status_code}'
        if operation in ('openEnvironment', 'closeEnvironment', 'setQueueAutostart'):
            try:
                rejection = exc.response.json()
            except ValueError:
                rejection = None
            if isinstance(rejection, dict) and isinstance(rejection.get('detail'), str):
                message += ': ' + rejection['detail'].replace(key, '[redacted]')[:300]
        raise HTTPException(502, message) from None
    except (httpx.RequestError, ValueError):
        message = f'No valid response from QueueServer {target.hostname}.'
        if operation in WRITES:
            message += ' Check queue and history before repeating the action.'
        raise HTTPException(502, message) from None
    if operation in READS and data.get('success') is False:
        raise HTTPException(502, f'QueueServer rejected {path}: {str(data.get("msg", ""))[:300]}')
    if operation == 'getConsoleOutput':
        messages = data.get('console_output_msgs')
        latest = data.get('last_msg_uid')
        if not isinstance(messages, list) or not isinstance(latest, str) or not latest:
            raise HTTPException(502, 'QueueServer returned an invalid console update.')
        return {'text': ''.join(m['msg'] for m in messages)[-32000:], 'last_msg_uid': latest,
                'last_message_time': messages[-1]['time'] if messages else None,
                'cursor_expired': not messages and cursor not in ('ALL', latest)}
    if operation == 'getStatus':
        if not data.get('manager_state'):
            raise HTTPException(502, 'QueueServer returned no manager status.')
        data['workstation_target'] = target.netloc
    return data
