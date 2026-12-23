"""Unit tests for pure bridge helpers and HTTP protocol in deckblender_bridge.py."""

import contextlib
import json
import os
import sys
import threading
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "addon"))
import deckblender_bridge as bridge  # noqa: E402


class _FakeOp:
    def __init__(self, registered=True, poll_ok=True, return_value=None):
        self._registered = registered
        self._poll_ok = poll_ok
        self._return_value = return_value if return_value is not None else {"FINISHED"}
        self.calls = []

    def get_rna_type(self):
        if not self._registered:
            raise AttributeError("not registered")
        return object()

    def poll(self):
        return self._poll_ok

    def __call__(self, **kwargs):
        self.calls.append(kwargs)
        return self._return_value


class _FakeCategory:
    def __init__(self, ops):
        self._ops = ops

    def __getattr__(self, name):
        # Emulate Blender's BPyOpsSubMod returning an unregistered wrapper for unknown ops.
        return self._ops.get(name, _FakeOp(registered=False))


class _FakeOpsRoot:
    def __init__(self, mapping):
        self._mapping = mapping

    def __getattr__(self, name):
        if name in self._mapping:
            return _FakeCategory(self._mapping[name])
        return _FakeCategory({})


class BridgeValidationTests(unittest.TestCase):
    def test_validate_host_header(self):
        self.assertTrue(bridge.validate_host_header("127.0.0.1:5055", 5055))
        self.assertTrue(bridge.validate_host_header("localhost:5055", 5055))
        self.assertTrue(bridge.validate_host_header("[::1]:5055", 5055))
        self.assertFalse(bridge.validate_host_header("evil.com:5055", 5055))
        self.assertFalse(bridge.validate_host_header("127.0.0.1:9999", 5055))
        self.assertFalse(bridge.validate_host_header(None, 5055))

    def test_verify_token(self):
        self.assertTrue(bridge.verify_token("", None))
        self.assertTrue(bridge.verify_token("secret", "secret"))
        self.assertTrue(bridge.verify_token("sênhã-ç123", "  sênhã-ç123  "))
        self.assertFalse(bridge.verify_token("sênhã-ç123", "senha-c123"))
        self.assertFalse(bridge.verify_token("secret", "wrong"))
        self.assertFalse(bridge.verify_token("secret", None))

    def test_drain_pending_shutdown_resolves_queued_jobs(self):
        state = bridge.BridgeState(port=5055, token="", blender_version="4.2.0")
        job = bridge.QueuedJob({"operator": "mesh.primitive_cube_add", "spaceType": "VIEW_3D", "properties": {}})
        state.job_queue.put_nowait(job)
        state.stop_event.set()
        state.drain_pending_shutdown()
        self.assertTrue(job.done.is_set())
        self.assertEqual(job.status_code, 503)

    def test_validate_execute_payload(self):
        valid = bridge.validate_execute_payload(
            {
                "operator": "mesh.primitive_cube_add",
                "spaceType": "view_3d",
                "properties": {"size": 2, "align": True, "location": [0, 1.5, -2]},
            }
        )
        self.assertEqual(valid["operator"], "mesh.primitive_cube_add")
        self.assertEqual(valid["spaceType"], "VIEW_3D")
        self.assertEqual(valid["properties"]["size"], 2)

        for space_type in (
            "CONSOLE",
            "INFO",
            "STATUSBAR",
            "FILE_BROWSER",
            "SPREADSHEET",
            "PREFERENCES",
        ):
            parsed = bridge.validate_execute_payload(
                {"operator": "mesh.primitive_cube_add", "spaceType": space_type.lower()}
            )
            self.assertEqual(parsed["spaceType"], space_type)

        bad_payloads = [
            "not-a-dict",
            {"operator": "os.system('id')"},
            {"operator": "mesh.__import__"},
            {"operator": "mesh.cube", "spaceType": "INVALID"},
            {"operator": "mesh.cube", "spaceType": "WINDOW"},
            {"operator": "mesh.cube", "properties": {"_private": 1}},
            {"operator": "mesh.cube", "properties": {"constructor": "x"}},
            {"operator": "mesh.cube", "properties": {"nested": {"a": 1}}},
            {"operator": "mesh.cube", "properties": {"nan": float("nan")}},
            {"operator": "mesh.cube", "properties": {"arr": list(range(17))}},
        ]
        for bad in bad_payloads:
            with self.assertRaises(bridge.BridgeValidationError):
                bridge.validate_execute_payload(bad)

    def test_find_context_override_empty_supplies_window_and_screen(self):
        fake_screen = object()
        fake_window = type("FakeWindow", (), {"screen": fake_screen})()
        fake_wm = type("FakeWM", (), {"windows": [fake_window]})()
        fake_ctx = type("FakeCtx", (), {"window_manager": fake_wm, "window": None})()
        fake_bpy = type("FakeBpy", (), {"context": fake_ctx})()
        orig_bpy = bridge.bpy
        bridge.bpy = fake_bpy
        try:
            override = bridge._find_context_override("EMPTY")
        finally:
            bridge.bpy = orig_bpy
        self.assertEqual(override, {"window": fake_window, "screen": fake_screen})

    def test_execute_operator_on_main_thread(self):
        cube_op = _FakeOp(registered=True, poll_ok=True)
        blocked_op = _FakeOp(registered=True, poll_ok=False)
        passthrough_op = _FakeOp(registered=True, poll_ok=True, return_value={"PASS_THROUGH"})
        combo_op = _FakeOp(registered=True, poll_ok=True, return_value={"FINISHED", "PASS_THROUGH"})
        cancelled_op = _FakeOp(registered=True, poll_ok=True, return_value={"CANCELLED"})
        ops = _FakeOpsRoot(
            {
                "mesh": {"primitive_cube_add": cube_op, "blocked": blocked_op},
                "wm": {
                    "passthrough": passthrough_op,
                    "combo": combo_op,
                    "cancelled": cancelled_op,
                },
            }
        )

        status, body = bridge.execute_operator_on_main_thread(
            {"operator": "mesh.primitive_cube_add", "spaceType": "VIEW_3D", "properties": {"size": 3}},
            ops_root=ops,
            context_finder=lambda _space: {"area": object()},
            temp_override_factory=lambda **_kw: contextlib.nullcontext(),
        )
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(cube_op.calls, [{"size": 3}])

        status_404, _ = bridge.execute_operator_on_main_thread(
            {"operator": "mesh.nonexistent", "spaceType": "VIEW_3D", "properties": {}},
            ops_root=ops,
            context_finder=lambda _space: {"area": object()},
            temp_override_factory=lambda **_kw: contextlib.nullcontext(),
        )
        self.assertEqual(status_404, 404)

        status_409_poll, _ = bridge.execute_operator_on_main_thread(
            {"operator": "mesh.blocked", "spaceType": "VIEW_3D", "properties": {}},
            ops_root=ops,
            context_finder=lambda _space: {"area": object()},
            temp_override_factory=lambda **_kw: contextlib.nullcontext(),
        )
        self.assertEqual(status_409_poll, 409)

        status_409_area, _ = bridge.execute_operator_on_main_thread(
            {"operator": "mesh.primitive_cube_add", "spaceType": "VIEW_3D", "properties": {}},
            ops_root=ops,
            context_finder=lambda _space: None,
        )
        self.assertEqual(status_409_area, 409)

        status_409_pt, body_pt = bridge.execute_operator_on_main_thread(
            {"operator": "wm.passthrough", "spaceType": "EMPTY", "properties": {}},
            ops_root=ops,
            context_finder=lambda _space: {"window": object(), "screen": object()},
            temp_override_factory=lambda **_kw: contextlib.nullcontext(),
        )
        self.assertEqual(status_409_pt, 409)
        self.assertFalse(body_pt["ok"])
        self.assertIn("PASS_THROUGH", body_pt["error"])

        status_200_combo, body_combo = bridge.execute_operator_on_main_thread(
            {"operator": "wm.combo", "spaceType": "EMPTY", "properties": {}},
            ops_root=ops,
            context_finder=lambda _space: {"window": object(), "screen": object()},
            temp_override_factory=lambda **_kw: contextlib.nullcontext(),
        )
        self.assertEqual(status_200_combo, 200)
        self.assertTrue(body_combo["ok"])

        status_200_cancelled, body_cancelled = bridge.execute_operator_on_main_thread(
            {"operator": "wm.cancelled", "spaceType": "VIEW_3D", "properties": {}},
            ops_root=ops,
            context_finder=lambda _space: {"area": object()},
            temp_override_factory=lambda **_kw: contextlib.nullcontext(),
        )
        self.assertEqual(status_200_cancelled, 200)
        self.assertTrue(body_cancelled["ok"])


class BridgeHttpServerTests(unittest.TestCase):
    def setUp(self):
        self.state = bridge.BridgeState(port=0, token="top-secret", blender_version="4.2.0")
        bridge.start_http_server(self.state)
        self.worker_stop = threading.Event()
        self.worker = threading.Thread(target=self._drain_loop, daemon=True)
        self.worker.start()

    def tearDown(self):
        self.worker_stop.set()
        bridge.stop_http_server(self.state)
        self.worker.join(timeout=1.5)

    def _drain_loop(self):
        while not self.worker_stop.is_set():
            try:
                job = self.state.job_queue.get(timeout=0.05)
            except Exception:
                continue
            job.resolve(200, {"ok": True, "operator": job.payload["operator"], "result": ["FINISHED"]})
            self.state.job_queue.task_done()

    def _request(self, method, path, body=None, headers=None):
        url = f"http://127.0.0.1:{self.state.port}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=2) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def test_health_auth_execute_and_origin_rejection(self):
        status, _ = self._request("GET", "/health")
        self.assertEqual(status, 401)

        status, body = self._request(
            "GET", "/health", headers={bridge.TOKEN_HEADER: "top-secret"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["blenderVersion"], "4.2.0")

        status, _ = self._request(
            "GET",
            "/health",
            headers={bridge.TOKEN_HEADER: "top-secret", "Origin": "https://evil.example"},
        )
        self.assertEqual(status, 403)

        status, body = self._request(
            "POST",
            "/execute",
            body={"operator": "mesh.primitive_cube_add", "spaceType": "VIEW_3D", "properties": {}},
            headers={
                bridge.TOKEN_HEADER: "top-secret",
                "Content-Type": "application/json",
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["result"], ["FINISHED"])

        status, _ = self._request(
            "POST",
            "/execute",
            body={"operator": "bad"},
            headers={
                bridge.TOKEN_HEADER: "top-secret",
                "Content-Type": "text/plain",
            },
        )
        self.assertEqual(status, 415)


if __name__ == "__main__":
    unittest.main()
