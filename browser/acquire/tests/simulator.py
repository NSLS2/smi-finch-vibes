"""In-memory manager and signals used only by the offline suite."""

from collections import deque
import time
from uuid import uuid4
from PIL import Image, ImageDraw
from acquire.commissioning import Commissioning, Rejected, idle_blocker
from acquire.queue_controls import QueueControls, available
from acquire.bookmark_view import BookmarkView
from acquire.workstation import summarize


class DemoQueue:
    """Clock-driven, hardware-free manager state for the workstation simulator."""

    def __init__(self, history, log, clock=time.monotonic):
        self.history, self.log, self.clock = history, log, clock
        self.items = [dict(name=f"Demo count {i}", uid=str(uuid4())) for i in (1, 2)]
        self.uid = str(uuid4())
        self.running = None
        self.open = True
        self.stop_pending = self.paused = self.pause_pending = False

    def _next(self):
        self.running = self.items.pop(0)
        self.uid = str(uuid4())
        self.end = self.clock() + 15
        self.log.append(f"Started {self.running['name']}")

    def status(self):
        if self.running and not self.paused:
            if self.pause_pending:
                self.remaining = max(0, self.end - self.clock())
                self.paused, self.pause_pending = True, False
            elif self.clock() >= self.end:
                self.history.appendleft(
                    dict(self.running, outcome="completed", message="Demo complete")
                )
                self.log.append(f"Completed {self.running['name']}")
                self.running = None
                if self.items and not self.stop_pending:
                    self._next()
                self.stop_pending = False
        return dict(
            worker_environment_exists=self.open,
            worker_environment_state=(
                "closed" if not self.open else "executing_plan" if self.running else "idle"
            ),
            manager_state="paused"
            if self.paused
            else "executing_queue"
            if self.running
            else "idle",
            re_state="paused"
            if self.paused
            else "running"
            if self.running
            else "idle"
            if self.open
            else None,
            running_item_uid=self.running["uid"] if self.running else None,
            items_in_queue=len(self.items),
            plan_queue_uid=self.uid,
            queue_stop_pending=self.stop_pending,
            pause_pending=self.pause_pending,
            queue_autostart_enabled=False,
        )

    async def post(self, path, body):
        if path == "queue/start":
            self._next()
        elif path == "queue/stop":
            self.stop_pending = True
        elif path == "queue/stop/cancel":
            self.stop_pending = False
        elif path == "re/pause":
            self.pause_pending = True
        elif path == "re/resume":
            self.paused = False
            self.end = self.clock() + self.remaining
        elif path in ("environment/open", "environment/close"):
            self.open = path.endswith("open")
        else:
            raise Rejected("Unsupported demo action")
        self.log.append(f"Simulator accepted {path}")


class Simulator:
    def __init__(self, *, piezo_jogs=False, angular_step=None, step=None):
        from bluesky import RunEngine
        from ophyd import Signal

        self.engine = RunEngine({}, context_managers=[])
        self.motors = {
            name: Signal(name=name, value=0.0)
            for name in (
                [f"sample_piezo_{a}" for a in ("x", "y", "z", "th", "chi")]
                if piezo_jogs
                else ["sim_x"]
            )
        }
        self.x = next(iter(self.motors.values()))
        self.exposure = Signal(name="sim_exposure", value=0.1)
        self.history = deque(maxlen=100)
        self.log = deque(["Simulated worker ready."], maxlen=100)
        jogs = (
            dict(piezo_jogs=True, step=step, angular_step=angular_step)
            if piezo_jogs
            else dict(axis="sim_x", step=0.1, units="sim units")
        )
        self.controls = Commissioning(self.get, self.immediate, exposure="sim_exposure", **jogs)
        self.demo = DemoQueue(self.history, self.log)
        self.queue_controls = QueueControls(self.get, self.demo.post, self.controls)
        self.records = {}
        self.bookmarks = BookmarkView(lambda keys: [self.records.get(k) for k in keys])
        from acquire.bookmark_edit import editor
        from smi_plans import SampleStore

        self.bookmarks.edit = editor(
            lambda keys, update: update(SampleStore(self.records)),
            lambda: (
                {k.removeprefix("sample_"): m.get() for k, m in self.motors.items()}
                if piezo_jogs
                else dict(piezo_x=self.x.get(), piezo_y=0.0, piezo_z=0.0)
            ),
        )

    async def get(self, path):
        return {
            "plans/allowed": {"plans_allowed": {"mv": {}, "mvr": {}}},
            "devices/allowed": {
                "devices_allowed": {
                    s.name: {"is_movable": True} for s in (*self.motors.values(), self.exposure)
                }
            },
            "status": self.demo.status(),
        }[path]

    async def immediate(self, item):
        import bluesky.plan_stubs as bps

        name = item["name"]
        if name == "mvr" and item["args"][0] in self.motors:
            motor = self.motors[item["args"][0]]
            value = item["args"][1]
            self.engine(bps.mvr(motor, value))
            message = f"{motor.name} = {motor.get():g}"
        elif name == "mv" and item["args"][0] == self.exposure.name:
            value = item["args"][1]
            self.engine(bps.mv(self.exposure, value))
            message = f"Simulated camera exposure = {self.exposure.get():.1f} s"
        else:
            raise ValueError("Unknown simulator action")
        uid = str(uuid4())
        completed = dict(item, item_uid=uid, result=dict(exit_status="completed", msg=message))
        self.history.appendleft(summarize(completed))
        self.controls.reconcile([completed])
        self.log.append(message)
        return {"item": completed}

    @property
    def state(self):
        s = self.demo.status()
        return dict(
            mode="simulation",
            manager=s["manager_state"],
            re=s["re_state"],
            environment=s["worker_environment_state"],
            queue_actions=available(s),
            queue_revision=s["plan_queue_uid"],
            running_uid=s["running_item_uid"],
            running=(self.demo.running or {}).get("name"),
            stop_pending=s["queue_stop_pending"],
            pause_pending=s["pause_pending"],
            connected=True,
            idle=idle_blocker(s) is None,
            queue=self.demo.items,
            count=len(self.demo.items),
            history=list(self.history),
            errors={},
            console="\n".join(self.log),
        )

    def image(self):
        im = Image.new("RGB", (480, 320), "#253139")
        x = 30 + round(self.x.get() * 100) % 400
        ImageDraw.Draw(im).ellipse(
            (x, 140, x + 40, 180), fill="white" if self.exposure.get() > 0.1 else "silver"
        )
        return im
