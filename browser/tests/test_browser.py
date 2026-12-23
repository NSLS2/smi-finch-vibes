"""Drive a real headless Firefox through the fixture-backed workstation, no WebDriver install."""

import json
import os
import secrets
import shutil
import socket
import subprocess
import threading
import time

import pytest
import httpx
import uvicorn
import qserver

from examples import fixture_app


def until(check, timeout=20):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        result = check()
        if result:
            return result
        time.sleep(0.1)
    pytest.fail("Timed out waiting for " + repr(check))


@pytest.fixture
def firefox(tmp_path):
    binary = shutil.which("firefox")
    if not binary:
        pytest.skip("Firefox is not installed")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    profile = tmp_path / "profile"
    profile.mkdir()
    settings = {
        "marionette.port": port,
        "network.proxy.type": 1,
        "network.proxy.http": "127.0.0.1",
        "network.proxy.http_port": 9,
        "network.proxy.ssl": "127.0.0.1",
        "network.proxy.ssl_port": 9,
        "network.proxy.no_proxies_on": "127.0.0.1,localhost",
    }
    (profile / "user.js").write_text(
        "".join(
            f"user_pref({json.dumps(k)}, {json.dumps(v)});\n"
            for k, v in settings.items()
        )
    )
    process = subprocess.Popen(
        [
            binary,
            "--headless",
            "--no-remote",
            "--marionette",
            "--profile",
            str(profile),
        ],
        env=dict(os.environ, HOME=str(tmp_path)),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    def connect():
        try:
            return socket.create_connection(("127.0.0.1", port), timeout=30)
        except ConnectionRefusedError:
            return None

    try:
        with until(connect) as conn, conn.makefile("rb") as reader:

            def receive():
                size = b""
                while (byte := reader.read(1)) != b":":
                    if not byte:
                        raise EOFError("Firefox closed Marionette")
                    size += byte
                return json.loads(reader.read(int(size)))

            receive()
            serial = 0

            def command(name, params):
                nonlocal serial
                serial += 1
                data = json.dumps([0, serial, "WebDriver:" + name, params]).encode()
                conn.sendall(str(len(data)).encode() + b":" + data)
                _, _, error, result = receive()
                assert not error, error
                return result

            command("NewSession", {"capabilities": {"alwaysMatch": {}}})
            yield command
    finally:
        process.terminate()
        try:
            process.wait(10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def test_native_walkthrough(monkeypatch, tmp_path, firefox, record_property):
    monkeypatch.setenv("SMI_BROWSER_CACHE_DIR", str(tmp_path / "data"))
    password = secrets.token_hex(16)
    from beamline_server import application
    app, ws = fixture_app(monkeypatch, password, application)
    import published
    rows = [dict(group=[], revision=k, timestamp=t) for k, t in [('latest-version', '2026-12-03'), ('older-version', '2026-12-02')]]
    monkeypatch.setattr(published, 'revisions', lambda catalog, uid: rows)
    monkeypatch.setattr(published, 'products', lambda catalog, uid, group, revision, frame: dict(
        frames=1, maps={}, curves={}, derived={}, metadata={}, products=[revision + '-product']))
    queue_requests = []
    queued_items = []
    immediate_items = []
    environment_open = False
    autostart_enabled = False
    console_messages = ['fixture console\n' + 'x' * 2000]
    finish_environment = threading.Event()
    requested_environment = None

    def manager(req):
        nonlocal environment_open, requested_environment, autostart_enabled
        queue_requests.append((req.method, req.url.path))
        assert req.headers['Authorization'] == 'ApiKey fixture-key'
        if req.url.path == '/api/queue/autostart':
            assert req.method == 'POST'
            autostart_enabled = json.loads(req.content)['enable']
            assert isinstance(autostart_enabled, bool)
            return httpx.Response(200, json={'success': True, 'msg': ''})
        if req.url.path in ('/api/environment/open', '/api/environment/close'):
            assert req.method == 'POST'
            requested_environment = req.url.path.endswith('/open')
        if finish_environment.is_set() and requested_environment is not None:
            environment_open = requested_environment
            requested_environment = None
        if req.url.path == '/api/queue/item/add':
            queued_items.append(json.loads(req.content)['item'])
            return httpx.Response(200, json={'success': True, 'item': {**queued_items[-1], 'item_uid': 'fixture-item'}})
        if req.url.path == '/api/queue/item/add/batch':
            queued_items.extend(json.loads(req.content)['items'])
            return httpx.Response(200, json={'success': True})
        if req.url.path == '/api/console_output_update':
            assert req.method == 'GET'
            cursor = json.loads(req.content)['last_msg_uid']
            start = 0 if cursor == 'ALL' else int(cursor)
            return httpx.Response(200, json={'success': True, 'last_msg_uid': str(len(console_messages)),
                'console_output_msgs': [{'time': 1796300000, 'msg': text} for text in console_messages[start:]]})
        payloads = {
            'status': {'manager_state': 'creating_environment' if requested_environment else 'idle',
                       'plan_queue_mode': {'ignore_failures': False}, 're_state': 'idle' if environment_open else None,
                       'queue_autostart_enabled': autostart_enabled,
                       'worker_environment_exists': environment_open,
                       'worker_environment_state': 'idle' if environment_open else None},
            'queue/get': {'items': [], 'running_item': {}}, 'history/get': {'items': immediate_items},
            'plans/allowed': {'plans_allowed': {'det_exposure_time': {'name': 'det_exposure_time',
                'parameters': [{'name': 'exp_t'}, {'name': 'meas_t', 'default': '1'},
                               {'name': 'period_delay', 'default': '0.001'}]}}},
            'devices/allowed': {'devices_allowed': {}},
            'environment/open': {}, 'environment/close': {},
        }
        return httpx.Response(200, json={'success': True, **payloads[req.url.path.removeprefix('/api/')]})

    monkeypatch.setenv('QSERVER_HTTP_SERVER_API_KEY', 'fixture-key')
    monkeypatch.setenv('QSERVER_HTTP_SERVER_URI', 'https://queue.invalid')
    manager_client = httpx.Client(transport=httpx.MockTransport(manager))
    forward = qserver.forward
    monkeypatch.setattr(qserver, 'forward', lambda _, op, body: forward(manager_client, op, body))
    # Use the same offline manager boundary for the acquisition monitor.
    from acquire.service import Acquisition
    from acquire.workstation import QueueMonitor
    from acquire.commissioning import Commissioning

    async def acquire_get(path):
        if path == 'plans/allowed':
            return {'plans_allowed': dict.fromkeys(('acquire_from_spec','shopen','shclose','count','scan','grid_scan','load_sample','move_piezo_xy','move_huber_xy','mv','mvr'), {})}
        if path == 'devices/allowed':
            return {'devices_allowed': dict.fromkeys(('pil2M','sample_piezo_x','sample_piezo_y','sample_piezo_z','stage_z','oav_acquire_time'), {'is_movable': True})}
        with httpx.Client(transport=httpx.MockTransport(manager)) as client:
            return client.get(f'https://queue.invalid/api/{path}', headers={'Authorization': 'ApiKey fixture-key'}).json()

    monitor = QueueMonitor(acquire_get)
    async def immediate(item):
        saved = dict(item, item_uid=f'ui-{len(immediate_items)}', result={'exit_status':'completed'})
        immediate_items.append(saved)
        return {'item': saved}

    from PIL import Image
    from unittest.mock import Mock
    from acquire.bookmark_view import BookmarkView
    monitor.controls = Commissioning(acquire_get, immediate, exposure='oav_acquire_time', piezo_jogs=True, huber_jogs=True)
    service = Acquisition(monitor, {'click_move_max_um':10, 'bookmarks':True, 'bookmark_goto_max_um':10})
    async def add_batch(body):
        return manager_client.post('https://queue.invalid/api/queue/item/add/batch', headers={'Authorization':'ApiKey fixture-key'}, json=body).json()
    service.add_batch = add_batch
    service.camera = Mock()
    service.camera.image.return_value = Image.new('RGB',(128,96))
    service.camera.exposure_readback.return_value = .1
    service.camera.read_xy.side_effect = lambda stack='piezo': [100.,50.] if stack == 'piezo' else [1.,2.]
    def camera_preview(stack, x, y, *size):
        scale = 1 if stack == 'piezo' else 0.001
        return dict(stack=stack,x=x,y=y,center=[64,48],chi=0.,dx=(64-x)*scale,
                    dy=(48-y)*scale,units='um' if stack == 'piezo' else 'mm')
    service.camera.preview.side_effect = camera_preview
    monkeypatch.setattr('acquire.service.microscope_status',lambda _: dict(shutter='Open',attenuation=12.5,
        pose=dict(piezo_x=100,piezo_y=50,piezo_chi=0,stage_chi=0),center=[64,48],beam_size=[7,3],
        size=[128,96],matrix=[[1,0],[0,1]],units='um',max_points=1000))
    records={'schema_version':1,'magazine':{'holder_ids':['h','other'],'measurement_holder_id':'h'},
             'holder:h':{'id':'h','name':'Fixture bar','sample_ids':['s']},
             'holder:other':{'id':'other','name':'Second bar','sample_ids':['a']},
             'sample:a':{'id':'a','name':'Blank','holder_id':'other','updated':1.},
             'sample:s':{'id':'s','name':'Film XY','holder_id':'h','updated':1.,
                         'md':{'notes':'annealed film'},
                         'nominal':{'frame':'lab','piezo_x':101,'piezo_y':55,'piezo_z':0}}}
    service.bookmarks=BookmarkView(lambda keys:[records.get(k) for k in keys]);app.state.acquisition=service
    release_search = threading.Event()
    searches = []
    from examples import sci

    fixture_search = sci.tb.fetch_page_fast

    def delayed_search(*args, **kwargs):
        searches.append((kwargs['offset'], kwargs['limit']))
        assert release_search.wait(20)
        if not any(f[1] == 'data_session' for f in args[1]):
            offset, limit = kwargs['offset'], kwargs['limit']
            return [dict(uid='fixture-a' if i == 0 else f'synthetic-{i}', scan_id=i, sample_name='Scroll fixture')
                    for i in range(offset, min(offset + limit, 503))], 503
        return fixture_search(*args, **kwargs)

    monkeypatch.setattr(sci.tb, "fetch_page_fast", delayed_search)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
        worker = threading.Thread(
            target=server.run, kwargs={"sockets": [sock]}, daemon=True
        )
        worker.start()

        def js(code, *args):
            return firefox(
                "ExecuteScript",
                {
                    "script": code,
                    "args": args,
                    "newSandbox": True,
                    "sandbox": "default",
                },
            )["value"]

        def click(text):
            until(
                lambda: js(
                    'const b=[...document.querySelectorAll("button")].find(b=>(b.textContent===arguments[0] || b.getAttribute("aria-label")===arguments[0])&&!b.disabled);if(!b)return false;b.click();return true;',
                    text,
                )
            )

        def contains(text):
            return js("return document.body.innerText.includes(arguments[0])", text)

        try:
            until(lambda: server.started)
            firefox("Navigate", {"url": f"http://127.0.0.1:{port}/browser"})
            js(
                'window.addEventListener("error",e=>document.body.dataset.lastError=e.message);'
            )
            js(
                'const n=document.querySelector("input");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(n,arguments[0]);n.dispatchEvent(new Event("input",{bubbles:true}));',
                password,
            )
            click("Unlock")
            until(lambda: contains("Scan catalog") or contains("Search catalog"))
            until(
                lambda: contains("Waiting for catalog") and contains("Searching scans")
            )
            assert js(
                'return !document.querySelector("[aria-label=\\"Search value\\"]").matches(":disabled")'
            )
            release_search.set()
            click('Derived logbook')
            until(lambda: contains('fixture driver') and contains("plan_name='count'") and contains('0 s'))
            assert not contains('fixture-entry-0')
            for count in (50, 75, 100, 105):
                js('const s=document.querySelector(".logbook-scroll"); s.scrollTop=s.scrollHeight;')
                until(lambda: js('return document.querySelectorAll(".logbook-scroll tbody tr").length >= arguments[0]', count))
            assert contains('End of logbook.')
            js('document.querySelector(".logbook-scroll tbody tr:last-child button").click();')
            until(lambda: contains('nested fixture result'))
            assert contains('fixture-entry-104')
            click('smi/derived')
            until(lambda: contains('fixture task'))
            assert js('return document.querySelectorAll(".logbook-scroll tbody tr").length === 105 && document.querySelector(".logbook-scroll").scrollTop > 0')
            click('Control')
            def in_queue(script):
                return js('const doc=document.querySelector("iframe")?.contentDocument;' + script)

            until(lambda: in_queue('return doc?.querySelector("[role=tab][aria-selected=true]")?.textContent === "Add Item";'))
            assert in_queue('return [...doc.querySelectorAll("button")].find(b=>b.textContent==="Close worker environment").disabled;')
            assert in_queue('''const frame=document.querySelector("iframe"), main=doc.querySelector(".queue-layout");
                return frame.getBoundingClientRect().bottom <= innerHeight+1 &&
                    main.getBoundingClientRect().bottom <= frame.clientHeight+1 &&
                    main.getBoundingClientRect().right <= frame.clientWidth+1;''')
            assert in_queue('return [...doc.querySelectorAll("[role=tab]")].map(b=>b.textContent)') == ['Add Item', 'Queue', 'RunEngine', 'History', 'Settings']
            in_queue('doc.querySelector(".queue-intro a").click()')
            until(lambda: contains('Interactive scan builder'))
            assert not contains('Advanced plan editor')
            click('Open QueueServer → Add Item')
            until(lambda: in_queue('return doc?.querySelector("[role=tab][aria-selected=true]")?.textContent === "Add Item";'))
            for block, detail in [('Queue', 'Pending queue'), ('History', 'Recent history'), ('Run Engine', 'Running item: none')]:
                in_queue(f'[...doc.querySelectorAll("aside button")].find(b=>b.textContent==="{block}").click();')
                until(lambda: in_queue(f'return doc.querySelector("[role=tabpanel]:not([hidden])").innerText.includes("{detail}");'))
            assert in_queue('return doc.body.innerText.includes("Monitoring only.");')
            until(lambda: js('return document.querySelector("iframe")?.contentDocument?.body?.innerText.includes("fixture console")'))
            def console_fits():
                return in_queue('''const panel = doc.querySelector('[role=tabpanel]:not([hidden])');
                    const output = panel.querySelector('pre');
                    return output.clientWidth > 0 && output.scrollWidth <= output.clientWidth + 1
                        && output.getBoundingClientRect().right <= panel.getBoundingClientRect().right + 1
                        && doc.documentElement.scrollWidth <= doc.documentElement.clientWidth + 1;''')

            assert console_fits()
            console_messages.append('\n' + ('another line\n' * 240) + 'latest fixture message')
            until(lambda: in_queue('''const out=doc.querySelector('.queue-console');
                return out.textContent.startsWith('fixture console') && out.textContent.endsWith('latest fixture message') && out.scrollTop > 0 &&
                    out.scrollTop + out.clientHeight >= out.scrollHeight - 2;'''))
            js('document.querySelector("iframe").style.maxWidth = "420px";')
            assert console_fits()
            js('document.querySelector("iframe").style.removeProperty("max-width");')
            assert js('return document.querySelector("iframe").contentDocument.body.innerText.includes("Open worker environment")')
            assert all(method == 'GET' for method, _ in queue_requests)
            switch = "doc.querySelector('[role=switch][aria-label=\"Queue autostart\"]')"
            assert in_queue(f'return {switch}.getAttribute("aria-checked");') == 'false'
            in_queue(f'{switch}.click();')
            firefox('DismissAlert', {})
            assert ('POST', '/api/queue/autostart') not in queue_requests
            for expected in ('true', 'false'):
                in_queue(f'{switch}.click();')
                firefox('AcceptAlert', {})
                until(lambda: in_queue(f'return !{switch}.disabled && {switch}.getAttribute("aria-checked") === "{expected}";'))
            assert queue_requests.count(('POST', '/api/queue/autostart')) == 2
            js('const b=[...document.querySelector("iframe").contentDocument.querySelectorAll("button")].find(b=>b.textContent==="Open worker environment"); b.click();')
            in_queue('[...doc.querySelectorAll("button")].find(b=>b.textContent==="Confirm open").click();')
            until(lambda: ('POST', '/api/environment/open') in queue_requests)
            until(lambda: in_queue('return doc.body.innerText.includes("Request accepted; waiting for the worker to open");'))
            finish_environment.set()
            until(lambda: in_queue('return doc.body.innerText.includes("Worker environment opened.");'))
            in_queue('doc.querySelectorAll("[role=tab]")[0].click();')
            in_queue('const row=[...doc.querySelectorAll("form li")].find(el=>el.textContent.includes("det exposure time")); row.click();')
            for name, value in [('exp_t', '0.25'), ('meas_t', '1.50'), ('period_delay', '0.002')]:
                js('''const doc=document.querySelector('iframe').contentDocument;
                    const input=doc.getElementById(arguments[0]+'ParamInputTooltip').parentElement.querySelector('input');
                    Object.getOwnPropertyDescriptor(doc.defaultView.HTMLInputElement.prototype,'value').set.call(input,arguments[1]);
                    input.dispatchEvent(new Event('input',{bubbles:true}));''', name, value)
            expected_times = {'exp_t': 0.25, 'meas_t': 1.5, 'period_delay': 0.002}
            assert in_queue('return JSON.parse(doc.querySelector("form pre").textContent).item.kwargs;') == expected_times
            in_queue('[...doc.querySelectorAll("form button")].find(b=>b.textContent==="Add To Queue").click();')
            assert 'Add to the live queue?' in firefox('GetAlertText', {})['value']
            firefox('AcceptAlert', {})
            until(lambda: queued_items)
            assert queued_items[0]['kwargs'] == expected_times
            close_button = '[...doc.querySelectorAll("button")].find(b=>b.textContent==="Close worker environment")'
            until(lambda: in_queue(f'return !{close_button}.disabled;'))
            in_queue(f'{close_button}.click();')
            in_queue('[...doc.querySelectorAll("button")].find(b=>b.textContent==="Confirm close").click();')
            until(lambda: ('POST', '/api/environment/close') in queue_requests)
            until(lambda: in_queue('return doc.body.innerText.includes("Worker environment closed.");'))
            assert js('return [...document.querySelectorAll(".page-rail button")].map(b => b.textContent)') == ['QueueServer', 'Experiment', 'Camera']
            def tile_above_tools(panel):
                return js('''const tile=document.querySelector(`[aria-controls="${arguments[0]}"]`).getBoundingClientRect();
                    const rail=document.querySelector('.page-rail').getBoundingClientRect();
                    return tile.width > 0 && tile.left === rail.left && tile.bottom <= rail.top + 1;''', panel)
            assert tile_above_tools('bookmark-panel')
            js('document.querySelector("[aria-controls=bookmark-panel]").click();')
            until(lambda: contains('2 matching · 2 samples'))
            in_queue('[...doc.querySelectorAll("[role=tab]")].find(b=>b.textContent==="RunEngine").click();')
            assert contains('Sample bookmarks')
            js('''const input=document.querySelector('.bookmark-layout input[type=search]');
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'anneal');
                input.dispatchEvent(new Event('input',{bubbles:true}));''')
            until(lambda: contains('1 matching · 2 samples'))
            assert js('return [...document.querySelectorAll(".bookmark-list .scan b")].map(b=>b.textContent)') == ['Film XY','Blank']
            assert js('return document.querySelector(".bookmark-nonmatch").innerText.includes("Blank")')
            js('document.querySelector(".bookmark-list .scan").click()')
            js('''document.querySelector('[aria-label="Mark Film XY for camera scans"]').click()''')
            click('Queue in Experiment…')
            until(lambda: contains('Bookmark: Film XY'))
            js('document.querySelector("[aria-controls=bookmark-panel]").click();')
            assert not contains('Sample bookmarks')
            until(lambda: contains('Compose acquisition'))
            until(lambda: contains('pil900KW') and js('return !!document.querySelector(".angle-map rect")'))
            js('document.querySelector(".coverage input[type=checkbox]").click()')
            until(lambda: contains('WAXS centers (°): 0, 20.'))
            # Hold the next coverage response to check layout *during* the redraw.
            from acquire import planner
            original_coverage = planner.coverage
            coverage_requested, release_coverage = threading.Event(), threading.Event()

            def delayed_coverage(settings):
                coverage_requested.set()
                assert release_coverage.wait(15)
                return original_coverage(settings)

            monkeypatch.setattr(planner, 'coverage', delayed_coverage)
            scroll = js('''const slider=document.querySelectorAll('.coverage input[type=range]')[3];
                slider.scrollIntoView({block:'center'}); slider.focus({preventScroll:true});
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,'65');
                slider.dispatchEvent(new Event('input',{bubbles:true}));
                return window.scrollY;''')
            try:
                assert coverage_requested.wait(5)
                assert scroll > 0 and abs(js('return window.scrollY') - scroll) <= 1
                assert contains('WAXS centers (°): 0, 20.')
            finally:
                release_coverage.set()
            until(lambda: contains('WAXS centers (°): 0, 22.975, 45.95, 65.'))
            assert abs(js('return window.scrollY') - scroll) <= 1
            assert js('return document.querySelectorAll(".angle-map polygon title").length') == 4
            assert contains('0.0251 – 0.263 Å⁻¹')
            assert js('return !!document.querySelector(".angle-map path[fill-rule=evenodd]")')
            click('2. Choose changes')
            until(lambda: js('const b=[...document.querySelectorAll(".planner-cards button")].find(b=>b.textContent.includes("Energy sweep")); if(b)b.click();return !!b;'))
            js('[...document.querySelectorAll(".planner-cards button")].find(b=>b.textContent.includes("Generic motor")).click()')
            click('3. Configure')
            assert contains('Energy region boundaries')
            click('4. Compose')
            click('5. Review')
            add_acquisition = '[...document.querySelectorAll(".scan-builder button")].find(b=>b.textContent === "Add acquisition to queue")'
            until(lambda: js(f'return !{add_acquisition}.disabled;'))
            js(f'{add_acquisition}.click();')
            assert 'acquire_from_spec' in firefox('GetAlertText', {})['value']
            firefox('AcceptAlert', {})
            until(lambda: contains('Queued acquire_from_spec'))
            recipe = queued_items[-1]['args'][0]
            assert recipe['name'] == 'Film XY' and recipe['md'] == {'sample_id':'s','holder_id':'h'}
            assert recipe['axes'][0]['type'] == 'energy' and len(recipe['axes'][0]['values']) > 1
            assert recipe['axes'][1]['values'] == pytest.approx([0, 22.974792, 45.949584, 65])
            environment_open = True
            click('Camera')
            until(lambda: contains('Queue: Ready') and contains('12.5×') and contains('Film XY'))
            until(lambda: js('return !!document.querySelector(".scope-frame img")?.naturalWidth'))
            def tap(offset=2):
                js('''const img=document.querySelector('.scope-frame img'), r=img.getBoundingClientRect();
                      img.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1,clientX:r.left+r.width/2+arguments[0],clientY:r.top+r.height/2}));''', offset)
            tap()
            until(lambda: js('return !!document.querySelector(".move-mark")'))
            assert not immediate_items
            first_x = js('return document.querySelector(".move-mark circle").getAttribute("cx")')
            tap(5)
            until(lambda: js('return document.querySelector(".move-mark circle")?.getAttribute("cx")') not in (None, first_x))
            assert not immediate_items
            tap(5)
            until(lambda: immediate_items and immediate_items[-1]['name']=='move_piezo_xy')
            until(lambda: contains('finished completed'))
            until(lambda: js('return document.querySelector(".acquisition input[type=range]").disabled===false;'))
            js('''const s=document.querySelector('.acquisition input[type=range]');
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(s,'-2');
                s.dispatchEvent(new Event('input',{bubbles:true}));''')
            assert len(immediate_items)==1  # dragging previews; only the release sends a command
            js('document.querySelector(".acquisition input[type=range]").dispatchEvent(new KeyboardEvent("keyup",{key:"ArrowRight",bubbles:true}));')
            until(lambda: len(immediate_items)==2)
            assert immediate_items[-1]['args']==['oav_acquire_time',.01]
            until(lambda: contains('mv oav_acquire_time 0.01: finished completed'))
            queue_before_jogs = queued_items.copy()
            for button, delta in [('↑ Up', 500), ('↓ Down', -500)]:
                click(button)
                until(lambda: immediate_items[-1]['args'] == ['sample_piezo_z', delta])
                until(lambda: contains(f'mvr sample_piezo_z {delta}: finished completed'))
            assert queued_items == queue_before_jogs
            js('const s=document.querySelector(".camera-tools select");s.value="huber";s.dispatchEvent(new Event("change",{bubbles:true}));')
            assert js('return document.querySelector(".jog-amount input").value') == '0.5'
            js('''const input=document.querySelector('.jog-amount input');
                  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'0.25');
                  input.dispatchEvent(new Event('input',{bubbles:true}));''')
            click('↑ Up')
            until(lambda: immediate_items[-1]['args'] == ['stage_z', .25])
            until(lambda: contains('mvr stage_z 0.25: finished completed'))
            tap(3)
            until(lambda: js('return !!document.querySelector(".move-mark")'))
            tap(3)
            until(lambda: immediate_items[-1]['name'] == 'move_huber_xy')
            assert immediate_items[-1]['args'][:2] == [1., 2.]
            until(lambda: contains('move_huber_xy') and js('return !document.querySelector(".axis-pair button").disabled'))
            def confirm_queue(prefix):
                selector='[...document.querySelectorAll(".microscope button")].find(b=>b.textContent.startsWith(arguments[0]))'
                until(lambda:js(f'return {selector}?.disabled===false',prefix))
                js(f'{selector}.click()',prefix)
                assert 'shared queue' in firefox('GetAlertText', {})['value']
                firefox('AcceptAlert', {})
            for shutter in ('shopen', 'shclose'):
                confirm_queue('Queue '+shutter)
                until(lambda: queued_items[-1]['name']==shutter)
            for mode,plan in [('Line X','scan'),('Grid','grid_scan'),('Sample points','count')]:
                js('const s=document.querySelector(".microscope select");s.value=arguments[0];s.dispatchEvent(new Event("change",{bubbles:true}));',mode)
                until(lambda: js('return !!document.querySelector(".scan-footprint polygon")'))
                confirm_queue('Queue '+{'Grid':'grid','Line X':'line','Sample points':'sample counts'}[mode])
                until(lambda:queued_items[-1]['name']==plan)
                assert queued_items[-2]['name']=='load_sample' and queued_items[-1]['kwargs']['md']=={'sample_name':'Film XY'}
            click('Experiment')
            js('document.querySelector("[aria-controls=bookmark-panel]").click();')
            until(lambda: js('return ![...document.querySelectorAll("button")].find(b=>b.textContent==="Move to now…").disabled'))
            before_recall = len(immediate_items)
            js('[...document.querySelectorAll("button")].find(b=>b.textContent==="Move to now…").click()')
            firefox('DismissAlert', {})
            assert len(immediate_items) == before_recall and contains('Interactive scan builder')
            js('[...document.querySelectorAll("button")].find(b=>b.textContent==="Move to now…").click()')
            firefox('AcceptAlert', {})
            until(lambda: contains('On-axis camera') and len(immediate_items) == before_recall+1)
            assert immediate_items[-1]['name'] == 'load_sample' and immediate_items[-1]['args'] == ['h','s',1.,10]
            click('Analysis')
            click('Explore')
            assert not contains("Microsoft sign-in") and not contains("Tiled logout")
            assert js("""return document.querySelector('header .workspace-modes [aria-current]').textContent==='Analysis'
                && document.querySelectorAll('.page-rail button svg').length===10
                && document.querySelector('.workspace-modes button').textContent==='Control'
                && document.querySelector('.scan-sidebar').getBoundingClientRect().right <= document.querySelector('.workspace main').getBoundingClientRect().left;""")
            until(lambda: contains('25 of 503 runs loaded'))
            js('document.querySelector("button.scan").click()')
            until(lambda: contains("1 selected"))
            page_times = []
            for loaded in range(50, 526, 25):
                js('''const list = document.querySelector('.scan-window');
                    const status = document.querySelector('.scan-results [role="status"]');
                    const started = performance.now();
                    const changes = new MutationObserver(() => {
                        if (!status.textContent.startsWith(arguments[0])) return;
                        list.dataset.elapsed = performance.now() - started;
                        changes.disconnect();
                    });
                    changes.observe(status, {childList:true, characterData:true, subtree:true});
                    list.scrollTop = list.scrollHeight;''', f'{min(loaded, 503)} of')
                until(lambda: contains(f'{min(loaded, 503)} of 503 runs loaded'))
                page_times.append(float(js('return document.querySelector(".scan-window").dataset.elapsed')))
                assert js('return document.querySelectorAll("button.scan").length <= 20')
            record_property('scroll_page_ms', json.dumps(page_times))
            assert searches == [(offset, 25) for offset in range(0, 503, 25)]
            assert contains('1 selected')
            click("Unselect all")
            until(lambda: contains("0 selected"))
            assert js('''const filters = document.querySelectorAll('.primary-filters select');
                return filters.length === 3 && [...filters].every(el => el.offsetWidth > 0)
                    && filters[2].disabled;''')

            def choose(label, value):
                return js(
                    """
                    const select = [...document.querySelectorAll('select')].find(
                        el => el.getAttribute('aria-label') === arguments[0] || el.labels[0]?.textContent.trim().startsWith(arguments[0]));
                    if (!select || ![...select.options].some(o => o.value === arguments[1])) return false;
                    select.value = arguments[1];
                    select.dispatchEvent(new Event('change', {bubbles:true}));
                    return true;
                """,
                    label,
                    value,
                )

            until(lambda: choose("Filter proposal", "pass-123"))
            until(lambda: choose("Filter project", "film"))
            assert js(
                'const e=document.querySelector(".catalog");return e.scrollWidth<=e.clientWidth+1'
            )
            until(
                lambda: js(
                    'const rows=document.querySelectorAll("button.scan");return rows.length===1 && rows[0].innerText.includes("Standard 1");'
                )
            )
            until(
                lambda: js(
                    'const b=document.querySelector(".scan"); if(b)b.click();return !!b;'
                )
            )
            click("Show inspector")
            until(lambda: contains("Run inspector"))
            prior_searches = len(searches)
            click('Primary')
            assert js('''const menu = document.querySelector('header .account');
                menu.open = true;
                const panel = menu.querySelector('div'), r = panel.getBoundingClientRect();
                const visible = panel.contains(document.elementFromPoint(r.left+8, r.bottom-8));
                menu.open = false;
                return visible;''')
            assert js('return !document.querySelector("#scan-panel").hidden')
            js('document.querySelector(".scans-tile").click()')
            assert js('return document.querySelector("#scan-panel").hidden')
            assert tile_above_tools('scan-panel')
            assert js('''const rail=document.querySelector('.page-rail').getBoundingClientRect();
                return Math.abs(document.querySelector('.workspace main').getBoundingClientRect().left - rail.right) < 1;''')

            def hover(selector, pause=0):
                x, y = js(
                    "const r=document.querySelector(arguments[0]).getBoundingClientRect();return [Math.floor(r.x+r.width/2),Math.floor(r.y+r.height/2)]",
                    selector,
                )
                firefox(
                    "PerformActions",
                    {
                        "actions": [
                            {
                                "type": "pointer",
                                "id": "mouse",
                                "parameters": {"pointerType": "mouse"},
                                "actions": [
                                    {
                                        "type": "pointerMove",
                                        "origin": "viewport",
                                        "x": x,
                                        "y": y,
                                        "duration": 80,
                                    },
                                    {"type": "pause", "duration": pause},
                                ],
                            }
                        ]
                    },
                )

            hover(".scans-tile")
            until(
                lambda: js(
                    'return !document.querySelector("#scan-panel").hidden && !!document.querySelector("#scan-panel button.scan")'
                )
            )
            hover("#scan-panel button.scan", 350)
            assert js('return !document.querySelector("#scan-panel").hidden')
            click("Unselect all")
            click("Select all shown")
            assert js('return !document.querySelector("#scan-panel").hidden')
            hover("header h1")
            until(lambda: js('return document.querySelector("#scan-panel").hidden'))
            hover(".scans-tile")
            js('document.querySelector(".scans-tile").click()')
            hover("header h1", 350)
            assert js('return !document.querySelector("#scan-panel").hidden')
            assert len(searches) == prior_searches
            until(lambda: js('return document.querySelector(".js-plotly-plot")!==null'))
            click('Baseline / Config')
            until(lambda: contains("temperature"))
            click('Explore')
            until(lambda: contains("12 × 16 pixels"))
            assert js('return document.querySelector(".image-overlay").hidden')
            click("ROIs")
            until(lambda: contains("Compute ROI scalars"))
            click("Close")
            click('Grid')
            until(lambda: contains("12 × 16 pixels"))
            js(
                'const s=[...document.querySelectorAll("label")].find(l=>l.textContent.startsWith("Images per page")).querySelector("select");s.value="2";s.dispatchEvent(new Event("change",{bubbles:true}))'
            )
            until(
                lambda: js(
                    'const ps=[...document.querySelectorAll(".detector-plot")].map(p=>p.wrappedJSObject);return ps.length===2 && ps.every(p=>p.data?.[0]?.zmin===1 && p.data[0].zmax===383)'
                )
            )
            js(
                'const n=document.querySelector("[aria-label=\\"Low color limit\\"]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(n,50);n.dispatchEvent(new Event("input",{bubbles:true}));'
            )
            until(
                lambda: js(
                    'return [...document.querySelectorAll(".detector-plot")].every(p=>Math.abs(p.wrappedJSObject.data[0].zmin-50)<1)'
                )
            )
            js(
                'const w=window.wrappedJSObject;w.Plotly.relayout(document.querySelector(".detector-plot").wrappedJSObject,w.JSON.parse(arguments[0]))',
                json.dumps({"xaxis.range": [2, 6], "yaxis.range": [3, 7]}),
            )
            until(
                lambda: js(
                    """const axes=[...document.querySelectorAll(".detector-plot")].map(p=>p.wrappedJSObject._fullLayout);
                    return axes.every(a=>Math.abs(a.xaxis.range[0]-2)<0.001 && Math.abs(a.yaxis.range[1]-7)<0.001);"""
                )
            )
            click('Process')
            # Simulate a pre-workflow Python process serving the rebuilt JS bundle.
            with monkeypatch.context() as old:
                old.setattr(ws, 'workflow_action', ws.run_action)
                assert choose('Technique', 'GIWAXS')
                until(lambda: contains('restart pixi run local-browser'))
            from examples import xrr_data
            ws.catalog['fixture-a']['primary']['data'] = xrr_data()
            assert choose('Technique', 'XRR')
            click('Process primary scan')
            until(lambda: contains('Download dataset (.npz)'))
            until(lambda: js('''const plot=document.querySelector('main .js-plotly-plot')?.wrappedJSObject;
                return plot?.data?.[0]?.name==='corrected' && plot.data[0].x.length===12 && plot.layout.yaxis.type==='log';'''))
            assert choose('Product', 'raw')
            until(lambda: js('return document.querySelector("main .js-plotly-plot")?.wrappedJSObject.data?.[0]?.name==="raw"'))
            import xarray as xr
            import numpy as np
            release = threading.Event()

            def stack(runs, technique, settings, catalog, progress):
                progress('Integrating frames', 1, 3)
                assert release.wait(15)
                return xr.Dataset({'intensity': (('qz','qxy'), np.ones((4,5))),
                    'frame_intensity': (('frame','qz','qxy'),
                    np.arange(60).reshape(3, 4, 5) + 1.)})

            with monkeypatch.context() as fixture:
                fixture.setattr(ws.backend, 'workflow', stack)
                assert choose('Technique', 'GIWAXS')
                click('Process primary scan')
                until(lambda: js('return document.querySelector("progress")?.max===3') and contains('Integrating frames'))
                release.set()
                until(lambda: js('return !!document.querySelector(".processed-map .js-plotly-plot")'))
                assert choose('Color map', 'Hot')
                js('''const slider=document.querySelector('[aria-label="Frame slider"]');
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,2);
                    slider.dispatchEvent(new Event('input',{bubbles:true}));''')
                until(lambda: js('''const trace=document.querySelector('.processed-map .js-plotly-plot')?.wrappedJSObject.data?.[0];
                    return trace?.customdata[0][0]===41 && Math.abs(trace.z[0][0]-Math.log10(41))<1e-8 && trace.colorscale[0][1]==='#000';'''))
                def drag_cut(start=.625, end=.625):
                    x, y, w, h = js('''const el=document.querySelector('.map-canvas .nsewdrag');
                        el.scrollIntoView({block:'center'}); const r=el.getBoundingClientRect();
                        return [r.left,r.top,r.width,r.height]''')
                    firefox('PerformActions', {'actions': [dict(type='pointer', id='mouse',
                        parameters={'pointerType':'mouse'}, actions=[
                            dict(type='pointerMove', x=int(x+w*.1), y=int(y+h*start), duration=60),
                            dict(type='pointerDown', button=0),
                            dict(type='pointerMove', x=int(x+w*.9), y=int(y+h*end), duration=150),
                            dict(type='pointerUp', button=0)])]})

                click('Straight line')
                drag_cut()
                until(lambda: js('''return Math.abs(document.querySelector('.profile-plot .js-plotly-plot')?.wrappedJSObject.data?.[0]?.y[0]-46)<.3'''))
                click('Horizontal')
                until(lambda: js('''return document.querySelector('.profile-plot .js-plotly-plot')?.wrappedJSObject.data?.[0]?.y[0]===51'''))
                click('Pin curve')
                click('Previous frame')
                until(lambda: js('''const lines=document.querySelector('.profile-plot .js-plotly-plot')?.wrappedJSObject.data;
                    return lines?.length===2 && lines[0].y[0]===51 && lines[1].y[0]===31'''))
                drag_cut(.3, .7)
                until(lambda: js('''return document.querySelector('.profile-plot .js-plotly-plot')?.wrappedJSObject.data?.[1]?.y[0]===28.5'''))
            assert choose('Technique', 'Grazing incidence')
            click('Process primary scan')
            until(lambda: contains('Reduction: complete') and contains('qxy / qz'))
            click('Next frame')
            click('Vertical')
            until(lambda: js('''return document.querySelector('.profile-plot .js-plotly-plot')?.wrappedJSObject.data?.[0]?.y[0]===4'''))
            assert choose('Technique', 'Transmission')
            click("Process primary scan")
            until(lambda: contains("Reduction: complete") and contains('q / chi'))
            click('Horizontal')
            until(lambda: js('''return document.querySelector('.profile-plot .js-plotly-plot')?.wrappedJSObject.data?.[0]?.x.length===150'''))
            click("Compare I(q) curves")
            until(lambda: contains("Cursor intensities before waterfall offsets"))
            assert js(
                'return [...document.querySelectorAll("select")].some(el=>el.value==="Frames")'
            )
            click("Compare I(q) curves")
            click("Add to collection")
            until(lambda: contains("Clear unpinned"))
            click("Pin")
            click("Clear unpinned")
            click("Unpin")
            click("Published reductions (2)")
            until(lambda: contains("latest-version-product"))
            assert choose('Published revision', 'older-version')
            until(lambda: contains("older-version-product"))
            click("Export")
            until(lambda: contains("Publish to Tiled"))
            assert contains("smi/processed/fixture-a")
            until(lambda: contains("Export ZIP"))
            click("Export ZIP")
            assert len(ws.results) == 1
        except BaseException:
            print(
                js(
                    'return [...document.querySelectorAll(".detector-plot")].map(p=>[p.wrappedJSObject._fullLayout?.xaxis.range,p.wrappedJSObject._fullLayout?.yaxis.range])'
                )
            )
            print(
                js(
                    "return [document.body.innerText,document.body.dataset.lastError,typeof window.wrappedJSObject.Plotly]"
                )
            )
            raise
        finally:
            server.should_exit = True
            worker.join(12)
