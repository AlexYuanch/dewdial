"""DewDial local telemetry broker and simulated device. Requires Python 3.9+."""

import argparse
import json
import math
import random
import sys
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent
DEVICE = "room1-env01"
BASE = "building/room1/" + DEVICE + "/"
UPSTREAM = ("metadata", "telemetry", "event")
TOPICS = {BASE + topic for topic in (*UPSTREAM, "command")}
PORT = 18765
PERIOD = 2.0
HISTORY = 512
ASSETS = {
    "/": (ROOT / "web/index.html", "text/html"),
    "/dashboard.css": (ROOT / "web/dashboard.css", "text/css"),
    "/dashboard.js": (ROOT / "web/dashboard.js", "text/javascript"),
    "/icon.svg": (ROOT / "watch/AppScope/resources/base/media/app_icon.svg", "image/svg+xml"),
}


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False).encode("utf-8")


def valid_number(value):
    return type(value) in (int, float) and -sys.float_info.max <= value <= sys.float_info.max


def validate_publication(topic, payload):
    if not isinstance(payload, dict) or payload.get("device_id") != DEVICE:
        raise ValueError("Unknown device")
    if not isinstance(payload.get("ts"), str) or not payload["ts"]:
        raise ValueError("Expected a timestamp")
    if topic == "metadata":
        if not all(isinstance(payload.get(k), str) and payload[k] for k in ("location", "model")):
            raise ValueError("Expected model and location")
        if not valid_number(payload.get("period_s")) or payload["period_s"] <= 0:
            raise ValueError("Expected a positive sampling interval")
    elif topic == "telemetry":
        if type(payload.get("seq")) is not int or payload["seq"] < 1:
            raise ValueError("Expected a positive sample number")
        if not valid_number(payload.get("temperature_c")):
            raise ValueError("Expected a numeric temperature")
        if not valid_number(payload.get("humidity_pct")) or not 0 <= payload["humidity_pct"] <= 100:
            raise ValueError("Expected humidity between 0 and 100")
    elif topic == "event":
        if payload.get("event") != "switch_applied" or not isinstance(payload.get("request_id"), str) or not payload["request_id"]:
            raise ValueError("Expected a switch acknowledgement and request ID")
    else:
        raise ValueError("Unknown topic")
    if topic != "metadata" and type(payload.get("on")) is not bool:
        raise ValueError("Expected a boolean switch state")


class Broker:
    def __init__(self, log, history=HISTORY):
        self.log = log
        self.events = deque(maxlen=history)
        self.metadata = None
        self.last_id = 0
        self.session = uuid.uuid4().hex
        self.changed = threading.Condition()
        self.closed = False

    def publish(self, topic, payload):
        with self.changed:
            if self.closed:
                raise RuntimeError("Broker is closing")
            event = {"id": self.last_id + 1, "topic": BASE + topic, "payload": payload}
            self.log.write(encode(event).decode("utf-8") + "\n")
            self.log.flush()
            self.last_id = event["id"]
            self.events.append(event)
            if topic == "metadata":
                self.metadata = event
            self.changed.notify_all()
            return event

    def subscribe(self, topics, after, session=None, timeout=8):
        with self.changed:
            if (session and session != self.session) or after > self.last_id:
                after = 0

            def available():
                batch = []
                if self.metadata and self.metadata["topic"] in topics:
                    if after < self.metadata["id"] < self.events[0]["id"]:
                        batch.append(self.metadata)
                batch.extend(e for e in self.events if e["id"] > after and e["topic"] in topics)
                return batch

            batch = self.changed.wait_for(lambda: available() or self.closed, timeout)
            return batch if isinstance(batch, list) else []

    def close(self):
        with self.changed:
            self.closed = True
            self.changed.notify_all()


class Handler(BaseHTTPRequestHandler):
    def send_data(self, status, body, mime="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-DewDial-Session", self.server.broker.session)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path in ASSETS:
            path, mime = ASSETS[url.path]
            self.send_data(200, path.read_bytes(), mime)
            return
        if url.path != "/subscribe":
            self.send_error(404)
            return
        query = parse_qs(url.query)
        topics = set(query.get("topic", []))
        try:
            after = int(query.get("after", ["0"])[0])
            if after < 0 or not topics or topics - TOPICS:
                raise ValueError
        except ValueError:
            self.send_data(400, encode({"error": "Invalid topic or cursor"}))
            return
        session = query.get("session", [None])[0]
        self.send_data(200, encode(self.server.broker.subscribe(topics, after, session)))

    def do_POST(self):
        if self.path not in ("/control", "/publish"):
            self.send_error(404)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 8192:
                raise ValueError("Expected a JSON body of 1–8192 bytes")
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError("Expected a JSON object")
            if self.path == "/control":
                if type(data.get("on")) is not bool:
                    raise ValueError("Expected a boolean switch state")
                topic = "command"
                payload = {"device_id": DEVICE, "ts": timestamp(), "request_id": uuid.uuid4().hex[:12], "on": data["on"]}
            else:
                topic, payload = data.get("topic"), data.get("payload")
                validate_publication(topic, payload)
            event = self.server.broker.publish(topic, payload)
        except (ValueError, RecursionError) as error:
            self.send_data(400, encode({"error": str(error)}))
            return
        except RuntimeError:
            self.send_data(503, encode({"error": "Broker is closing"}))
            return
        self.send_data(201, encode(event))

    def log_message(self, *args):
        pass


def exchange(url, data=None):
    req = Request(url, data=encode(data) if data is not None else None,
                  headers={"Content-Type": "application/json"})
    with urlopen(req, timeout=15) as response:
        return json.load(response)


def device(url, seed, stop):
    rng = random.Random(seed)
    lock = threading.Lock()
    on = False

    def publish(topic, **fields):
        return exchange(url + "/publish", {"topic": topic, "payload": {
            "device_id": DEVICE, "ts": timestamp(), **fields}})

    def controls(cursor):
        nonlocal on
        while not stop.is_set():
            query = urlencode({"topic": BASE + "command", "after": cursor})
            try:
                for message in exchange(url + "/subscribe?" + query):
                    if stop.is_set():
                        return
                    command = message["payload"]
                    with lock:
                        on = command["on"]
                        publish("event", event="switch_applied", request_id=command["request_id"], on=on)
                    cursor = message["id"]
            except OSError:
                stop.wait(1)

    while not stop.is_set():
        try:
            metadata = publish("metadata", model="sim-th-v1", location="演示房间", period_s=PERIOD)
            break
        except OSError:
            stop.wait(1)
    else:
        return
    threading.Thread(target=controls, args=(metadata["id"],), daemon=True).start()
    seq, deadline = 0, time.monotonic()
    while not stop.is_set():
        seq += 1
        temp = round(24 + 0.9 * math.sin(seq / 3) + rng.uniform(-0.25, 0.25), 1)
        rh = round(51 + 3 * math.cos(seq / 4) + rng.uniform(-0.7, 0.7), 1)
        try:
            with lock:
                publish("telemetry", seq=seq, temperature_c=temp, humidity_pct=rh, on=on)
        except OSError:
            if stop.is_set():
                return
        deadline = max(deadline + PERIOD, time.monotonic())
        stop.wait(max(0, deadline - time.monotonic()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--broker-only", action="store_true", help="只运行平台，由 HarmonyOS 应用产生采样")
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--seed", type=int, default=6, help="Python 模拟设备的随机种子")
    parser.add_argument("--log", type=Path, help="写入新的 JSONL 文件，默认保存到 logs/")
    args = parser.parse_args()
    path = args.log
    if path is None:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S-%fZ")
        path = Path("logs") / ("dewdial-" + stamp + ".jsonl")
    stop = threading.Event()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server, path.open("x", encoding="utf-8") as log:
            server.broker = Broker(log)
            url = "http://127.0.0.1:" + str(server.server_port)
            if not args.broker_only:
                threading.Thread(target=device, args=(url, args.seed, stop), daemon=True).start()
            print(f"DewDial  {url}\nJSONL    {path}", flush=True)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
            finally:
                stop.set()
                server.broker.close()
    except (OSError, OverflowError) as error:
        parser.exit(1, f"DewDial: {error}\n")


if __name__ == "__main__":
    main()
