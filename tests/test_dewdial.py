import io
import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import urlencode

import dewdial


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.log = io.StringIO()
        self.broker = dewdial.Broker(self.log, history=2)
        self.meta = self.broker.publish("metadata", {"model": "test"})
        for seq in range(1, 5):
            self.broker.publish("telemetry", {"seq": seq})
        self.topics = {dewdial.BASE + name for name in ("metadata", "telemetry")}

    def test_eviction_retains_metadata_and_complete_log(self):
        events = self.broker.subscribe(self.topics, after=0, timeout=0)
        self.assertEqual([e["id"] for e in events], [1, 4, 5])
        self.assertEqual(events[0], self.meta)
        self.assertEqual([json.loads(line)["id"] for line in self.log.getvalue().splitlines()], list(range(1, 6)))

    def test_cursor_only_returns_new_matching_events(self):
        self.assertEqual([e["id"] for e in self.broker.subscribe(self.topics, 4, timeout=0)], [5])
        self.assertEqual(self.broker.subscribe({dewdial.BASE + "command"}, 0, timeout=0), [])

    def test_restart_refreshes_subscriber_even_after_cursor_is_overtaken(self):
        old_session = "previous-session"
        events = self.broker.subscribe(self.topics, after=4, session=old_session, timeout=0)
        self.assertEqual([e["id"] for e in events], [1, 4, 5])


class HttpTests(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), dewdial.Handler)
        self.server.broker = dewdial.Broker(io.StringIO())
        self.url = "http://127.0.0.1:" + str(self.server.server_port)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01})
        self.thread.start()

    def tearDown(self):
        self.server.broker.close()
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()

    def subscribe(self, topic, after):
        query = urlencode({"topic": dewdial.BASE + topic, "after": after})
        return dewdial.exchange(self.url + "/subscribe?" + query)

    def test_invalid_sample_does_not_enter_the_log(self):
        invalid = {"device_id": dewdial.DEVICE, "ts": dewdial.timestamp(), "seq": 1,
                   "temperature_c": "warm", "humidity_pct": 51.2, "on": True}
        with self.assertRaises(HTTPError) as caught:
            dewdial.exchange(self.url + "/publish", {"topic": "telemetry", "payload": invalid})
        self.assertEqual(caught.exception.code, 400)
        caught.exception.close()
        self.assertEqual(self.server.broker.last_id, 0)

    def test_control_requires_a_boolean(self):
        with self.assertRaises(HTTPError) as caught:
            dewdial.exchange(self.url + "/control", {"on": "false"})
        self.assertEqual(caught.exception.code, 400)
        caught.exception.close()

    def test_device_acknowledges_both_commands_and_reports_new_state(self):
        stop = threading.Event()
        with patch.object(dewdial, "PERIOD", 0.05):
            device = threading.Thread(target=dewdial.device, args=(self.url, 6, stop), daemon=True)
            device.start()
            try:
                self.assertEqual(self.subscribe("metadata", 0)[0]["payload"]["model"], "sim-th-v1")
                for on in (True, False):
                    command = dewdial.exchange(self.url + "/control", {"on": on})
                    event = self.subscribe("event", command["id"])[0]
                    self.assertEqual(command["payload"]["request_id"], event["payload"]["request_id"])
                    self.assertIs(event["payload"]["on"], on)
                    sample = self.subscribe("telemetry", event["id"])[0]
                    self.assertIs(sample["payload"]["on"], on)
            finally:
                stop.set()
                self.server.broker.close()
                device.join(timeout=2)
                self.assertFalse(device.is_alive())


if __name__ == "__main__":
    unittest.main()
