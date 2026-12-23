import json

import httpx
import pytest
from fastapi import HTTPException

import qserver


@pytest.mark.parametrize('operation', ['addQueueItem', 'executeQueueItem'])
def test_legacy_time_strings_reach_manager_as_floats(operation, monkeypatch):
    monkeypatch.setenv('QSERVER_HTTP_SERVER_URI', 'https://queue.invalid')
    monkeypatch.setenv('QSERVER_HTTP_SERVER_API_KEY', 'fixture-key')
    requests = []

    def manager(request):
        requests.append(json.loads(request.content)['item'])
        return httpx.Response(200, json={'success': True})

    item = {'name': 'det_exposure_time', 'item_type': 'plan', 'args': ['.25'],
            'kwargs': {'meas_t': '1', 'period_delay': '0.002'}}
    with httpx.Client(transport=httpx.MockTransport(manager)) as client:
        qserver.forward(client, operation, {'item': item})
        for invalid in ('not seconds', 'NaN', 'inf', True):
            with pytest.raises(HTTPException, match='exp_t'):
                qserver.forward(client, operation, {'item': {**item, 'args': [invalid]}})
    assert len(requests) == 1
    assert requests[0]['args'] == [0.25]
    assert requests[0]['kwargs'] == {'meas_t': 1.0, 'period_delay': 0.002}
    assert isinstance(requests[0]['kwargs']['meas_t'], float)
