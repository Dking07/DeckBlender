"""DeckBlender Bridge add-on for Blender 3.2+ / 4.x.

Exposes a loopback-only (127.0.0.1) HTTP JSON bridge so Deckboard can execute
Blender keymap operators safely on Blender's main thread via bpy.app.timers and
bpy.context.temp_override. Uses Python stdlib only.
"""

from __future__ import annotations

import hmac
import json
import math
import queue
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Dict, Optional, Tuple

try:
    import bpy
    from bpy.props import IntProperty, StringProperty
    from bpy.types import AddonPreferences, Operator
except ImportError:  # Allows importing pure bridge helpers outside Blender for tests.
    bpy = None
    IntProperty = None
    StringProperty = None
    AddonPreferences = object
    Operator = object


bl_info = {
    "name": "DeckBlender Bridge",
    "author": "Dking",
    "version": (1, 0, 2),
    "blender": (3, 2, 0),
    "location": "Edit > Preferences > Add-ons > DeckBlender Bridge",
    "description": "Local HTTP bridge (127.0.0.1) allowing Deckboard to execute Blender keymap operators.",
    "category": "System",
}

BIND_HOST = "127.0.0.1"
DEFAULT_PORT = 5055
DEFAULT_SPACE_TYPE = "VIEW_3D"
PROTOCOL_VERSION = 1
TOKEN_HEADER = "X-DeckBlender-Token"

MIN_PORT = 1024
MAX_PORT = 65535
MAX_BODY_BYTES = 16384
MAX_QUEUE_SIZE = 32
MAX_PROPERTY_STRING_LENGTH = 512
MAX_PROPERTY_ARRAY_LENGTH = 16
TIMER_INTERVAL_SECONDS = 0.02
QUEUE_WAIT_TIMEOUT_SECONDS = 5.0

OPERATOR_REGEX = re.compile(r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$")
PROPERTY_KEY_REGEX = re.compile(r"^[a-zA-Z][a-zA-Z0-9_]*$")
FORBIDDEN_PROPERTY_KEYS = frozenset({"constructor", "prototype"})

ALLOWED_SPACE_TYPES = frozenset(
    {
        "EMPTY",
        "VIEW_3D",
        "IMAGE_EDITOR",
        "NODE_EDITOR",
        "SEQUENCE_EDITOR",
        "CLIP_EDITOR",
        "DOPESHEET_EDITOR",
        "GRAPH_EDITOR",
        "NLA_EDITOR",
        "TEXT_EDITOR",
        "CONSOLE",
        "INFO",
        "TOPBAR",
        "STATUSBAR",
        "OUTLINER",
        "PROPERTIES",
        "FILE_BROWSER",
        "SPREADSHEET",
        "PREFERENCES",
    }
)


class BridgeValidationError(ValueError):
    """Raised when an incoming HTTP request fails validation."""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.status_code = status_code


class QueuedJob:
    """Thread-safe work item dispatched from the HTTP thread to the main thread."""

    def __init__(self, payload: Dict[str, Any]) -> None:
        self.payload = payload
        self.done = threading.Event()
        self.status_code = 500
        self.body: Dict[str, Any] = {"ok": False, "error": "Internal bridge error."}

    def resolve(self, status_code: int, body: Dict[str, Any]) -> None:
        self.status_code = status_code
        self.body = body
        self.done.set()


def validate_host_header(host_header: Optional[str], port: int) -> bool:
    """Allow only loopback Host headers matching the listening port (DNS rebinding guard)."""
    if not host_header or not isinstance(host_header, str):
        return False
    normalized = host_header.strip().lower()
    allowed = {
        f"127.0.0.1:{port}",
        f"localhost:{port}",
        f"[::1]:{port}",
    }
    return normalized in allowed


def verify_token(expected_token: str, provided_token: Optional[str]) -> bool:
    """Constant-time token check when an auth token is configured."""
    if not expected_token:
        return True
    if not isinstance(provided_token, str):
        return False
    return hmac.compare_digest(
        expected_token.encode("utf-8"),
        provided_token.strip().encode("utf-8"),
    )


def _validate_primitive(value: Any, key: str) -> Any:
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise BridgeValidationError(f'Property "{key}" must be a finite number.')
        return value
    if isinstance(value, str):
        if len(value) > MAX_PROPERTY_STRING_LENGTH:
            raise BridgeValidationError(
                f'Property "{key}" string exceeds {MAX_PROPERTY_STRING_LENGTH} characters.'
            )
        return value
    raise BridgeValidationError(
        f'Property "{key}" must be a boolean, finite number, string, or flat array of primitives.'
    )


def validate_execute_payload(data: Any) -> Dict[str, Any]:
    """Validate and normalize the JSON body for POST /execute."""
    if not isinstance(data, dict):
        raise BridgeValidationError("Request body must be a JSON object.")

    raw_operator = data.get("operator")
    if not isinstance(raw_operator, str):
        raise BridgeValidationError("Field 'operator' must be a non-empty string.")
    operator_id = raw_operator.strip()
    if not OPERATOR_REGEX.match(operator_id):
        raise BridgeValidationError(
            "Invalid operator format. Expected lowercase '<category>.<name>'."
        )

    raw_space_type = data.get("spaceType")
    if raw_space_type is None or (isinstance(raw_space_type, str) and not raw_space_type.strip()):
        space_type = DEFAULT_SPACE_TYPE
    elif isinstance(raw_space_type, str):
        space_type = raw_space_type.strip().upper()
        if space_type not in ALLOWED_SPACE_TYPES:
            raise BridgeValidationError(f'Unsupported spaceType "{space_type}".')
    else:
        raise BridgeValidationError("Field 'spaceType' must be a string.")

    raw_props = data.get("properties")
    sanitized_props: Dict[str, Any] = {}
    if raw_props is not None:
        if not isinstance(raw_props, dict):
            raise BridgeValidationError("Field 'properties' must be a JSON object.")
        for key, value in raw_props.items():
            if not isinstance(key, str) or not PROPERTY_KEY_REGEX.match(key) or key in FORBIDDEN_PROPERTY_KEYS:
                raise BridgeValidationError(f'Invalid property key "{key}".')
            if isinstance(value, list):
                if len(value) > MAX_PROPERTY_ARRAY_LENGTH:
                    raise BridgeValidationError(
                        f'Property "{key}" array exceeds {MAX_PROPERTY_ARRAY_LENGTH} items.'
                    )
                sanitized_props[key] = [_validate_primitive(item, key) for item in value]
            else:
                sanitized_props[key] = _validate_primitive(value, key)

    return {
        "operator": operator_id,
        "spaceType": space_type,
        "properties": sanitized_props,
    }


def resolve_operator(ops_root: Any, operator_id: str) -> Optional[Any]:
    """Safely look up a bpy.ops operator without eval/exec.

    In Blender, BPyOpsSubMod.__getattr__ synthesizes wrapper objects for unknown
    names, so existence is verified via get_rna_type() when available.
    """
    if ops_root is None or not OPERATOR_REGEX.match(operator_id):
        return None
    category, name = operator_id.split(".", 1)
    category_obj = getattr(ops_root, category, None)
    if category_obj is None:
        return None
    op = getattr(category_obj, name, None)
    if op is None or not callable(op):
        return None
    get_rna_type = getattr(op, "get_rna_type", None)
    if callable(get_rna_type):
        try:
            get_rna_type()
        except (AttributeError, KeyError, RuntimeError):
            return None
    return op


def _find_context_override(space_type: str) -> Optional[Dict[str, Any]]:
    if bpy is None:
        return {}
    window_manager = getattr(bpy.context, "window_manager", None)
    if window_manager is None:
        return {} if space_type == "EMPTY" else None
    if space_type == "EMPTY":
        # bpy.app.timers runs without context.window/screen; Window/Screen keymap
        # operators fail poll() unless an active window and screen are overridden.
        window = getattr(bpy.context, "window", None)
        if window is None and len(window_manager.windows) > 0:
            window = window_manager.windows[0]
        if window is None:
            return {}
        override = {"window": window}
        screen = getattr(window, "screen", None)
        if screen is not None:
            override["screen"] = screen
        return override
    for window in window_manager.windows:
        screen = getattr(window, "screen", None)
        if screen is None:
            continue
        for area in screen.areas:
            if area.type == space_type:
                region = next((r for r in area.regions if r.type == "WINDOW"), None)
                if region is None and len(area.regions) > 0:
                    region = area.regions[0]
                override: Dict[str, Any] = {"window": window, "area": area}
                if region is not None:
                    override["region"] = region
                return override
    return None


def execute_operator_on_main_thread(
    payload: Dict[str, Any],
    ops_root: Any = None,
    context_finder: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
    temp_override_factory: Optional[Callable[..., Any]] = None,
) -> Tuple[int, Dict[str, Any]]:
    """Execute a validated operator payload on Blender's main thread."""
    operator_id = payload["operator"]
    space_type = payload["spaceType"]
    properties = payload["properties"]

    active_ops = ops_root if ops_root is not None else (bpy.ops if bpy is not None else None)
    op = resolve_operator(active_ops, operator_id)
    if op is None:
        return 404, {"ok": False, "error": f'Operator "{operator_id}" not found in Blender.'}

    finder = context_finder if context_finder is not None else _find_context_override
    override = finder(space_type)
    if override is None:
        return 409, {
            "ok": False,
            "error": f'No open "{space_type}" area found in Blender.',
        }

    override_cm_factory = (
        temp_override_factory
        if temp_override_factory is not None
        else (bpy.context.temp_override if bpy is not None else None)
    )

    try:
        if override and override_cm_factory is not None:
            with override_cm_factory(**override):
                return _invoke_operator(op, operator_id, properties)
        return _invoke_operator(op, operator_id, properties)
    except TypeError as exc:
        return 400, {"ok": False, "error": f'Invalid properties for "{operator_id}": {exc}'}
    except RuntimeError as exc:
        return 500, {"ok": False, "error": f'Operator "{operator_id}" failed: {exc}'}
    except Exception:
        return 500, {"ok": False, "error": f'Unexpected error executing "{operator_id}".'}


def _invoke_operator(op: Any, operator_id: str, properties: Dict[str, Any]) -> Tuple[int, Dict[str, Any]]:
    poll_fn = getattr(op, "poll", None)
    if callable(poll_fn) and not poll_fn():
        return 409, {
            "ok": False,
            "error": f'Operator "{operator_id}" cannot run in the current context (poll failed).',
        }
    result = op(**properties)
    normalized_result = sorted(result) if isinstance(result, (set, frozenset)) else (
        list(result) if isinstance(result, (list, tuple)) else [str(result)]
    )
    if normalized_result == ["PASS_THROUGH"]:
        return 409, {
            "ok": False,
            "error": (
                f'Operator "{operator_id}" returned PASS_THROUGH (no action taken in the current context). '
                "Try choosing the owning editor Space Type (e.g. VIEW_3D for space_data.*)."
            ),
        }
    return 200, {
        "ok": True,
        "operator": operator_id,
        "result": normalized_result,
    }


class BridgeState:
    """Shared runtime state between the HTTP server thread and Blender main thread."""

    def __init__(self, port: int = DEFAULT_PORT, token: str = "", blender_version: str = "unknown") -> None:
        self.port = port
        self.token = token.strip()
        self.blender_version = blender_version
        self.stop_event = threading.Event()
        self.job_queue: "queue.Queue[QueuedJob]" = queue.Queue(maxsize=MAX_QUEUE_SIZE)
        self.server: Optional[ThreadingHTTPServer] = None
        self.thread: Optional[threading.Thread] = None

    def enqueue(self, payload: Dict[str, Any]) -> Tuple[int, Dict[str, Any]]:
        if self.stop_event.is_set():
            return 503, {"ok": False, "error": "DeckBlender Bridge is shutting down."}

        job = QueuedJob(payload)
        try:
            self.job_queue.put_nowait(job)
        except queue.Full:
            return 503, {"ok": False, "error": "DeckBlender Bridge queue is full. Try again shortly."}

        if not job.done.wait(timeout=QUEUE_WAIT_TIMEOUT_SECONDS):
            return 504, {"ok": False, "error": "Timed out waiting for Blender main thread."}
        return job.status_code, job.body

    def drain_pending_shutdown(self) -> None:
        while True:
            try:
                job = self.job_queue.get_nowait()
            except queue.Empty:
                return
            job.resolve(503, {"ok": False, "error": "DeckBlender Bridge is shutting down."})
            self.job_queue.task_done()


def build_handler_class(state: BridgeState):
    """Create a request handler class bound to the provided BridgeState."""

    class DeckBlenderRequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            # Silence default stderr logging and guarantee tokens are never printed.
            return

        def _drain_unread_body(self) -> None:
            # On Windows, closing a socket with unread POST bytes causes TCP RST (WinError 10053)
            # before the client can read early 401/403/415 JSON responses.
            if getattr(self, "_body_consumed", True) or self.command != "POST":
                return
            self._body_consumed = True
            raw_length = self.headers.get("Content-Length")
            if raw_length is None:
                return
            try:
                content_length = int(raw_length)
            except ValueError:
                return
            if 0 < content_length <= MAX_BODY_BYTES:
                try:
                    self.rfile.read(content_length)
                except OSError:
                    pass

        def _send_json(self, status_code: int, body: Dict[str, Any]) -> None:
            self._drain_unread_body()
            encoded = json.dumps(body).encode("utf-8")
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(encoded)))
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(encoded)

        def _authorize_request(self) -> bool:
            if not validate_host_header(self.headers.get("Host"), state.port):
                self._send_json(403, {"ok": False, "error": "Forbidden Host header."})
                return False

            # Reject browser-initiated cross-origin requests; Deckboard uses Node http.
            if self.headers.get("Origin"):
                self._send_json(403, {"ok": False, "error": "Cross-origin browser requests are not allowed."})
                return False

            provided_token = self.headers.get(TOKEN_HEADER)
            if not verify_token(state.token, provided_token):
                self._send_json(401, {"ok": False, "error": "Invalid or missing authentication token."})
                return False

            return True

        def do_GET(self) -> None:  # noqa: N802
            if not self._authorize_request():
                return

            if self.path == "/health":
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "blenderVersion": state.blender_version,
                        "protocol": PROTOCOL_VERSION,
                    },
                )
                return

            self._send_json(404, {"ok": False, "error": "Not found."})

        def do_POST(self) -> None:  # noqa: N802
            self._body_consumed = False
            if not self._authorize_request():
                return

            if self.path != "/execute":
                self._send_json(404, {"ok": False, "error": "Not found."})
                return

            content_type = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
            if content_type and content_type != "application/json":
                self._send_json(415, {"ok": False, "error": "Content-Type must be application/json."})
                return

            raw_length = self.headers.get("Content-Length")
            if raw_length is None:
                self._send_json(400, {"ok": False, "error": "Missing Content-Length header."})
                return
            try:
                content_length = int(raw_length)
            except ValueError:
                self._send_json(400, {"ok": False, "error": "Invalid Content-Length header."})
                return
            if content_length < 0:
                self._send_json(400, {"ok": False, "error": "Invalid Content-Length header."})
                return
            if content_length > MAX_BODY_BYTES:
                self._send_json(413, {"ok": False, "error": f"Request body exceeds {MAX_BODY_BYTES} bytes."})
                return

            raw_body = self.rfile.read(content_length)
            self._body_consumed = True
            try:
                parsed = json.loads(raw_body.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_json(400, {"ok": False, "error": "Request body must be valid UTF-8 JSON."})
                return

            try:
                payload = validate_execute_payload(parsed)
            except BridgeValidationError as exc:
                self._send_json(exc.status_code, {"ok": False, "error": str(exc)})
                return

            status_code, body = state.enqueue(payload)
            self._send_json(status_code, body)

    return DeckBlenderRequestHandler


class _ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def start_http_server(state: BridgeState) -> None:
    """Bind and start the loopback HTTP server on a daemon thread."""
    handler_cls = build_handler_class(state)
    server = _ReusableThreadingHTTPServer((BIND_HOST, state.port), handler_cls)
    actual_port = server.server_address[1]
    state.port = actual_port
    state.server = server
    state.thread = threading.Thread(target=server.serve_forever, name="DeckBlenderHTTP", daemon=True)
    state.thread.start()


def stop_http_server(state: Optional[BridgeState]) -> None:
    """Stop the HTTP server cleanly without deadlocking."""
    if state is None:
        return
    state.stop_event.set()
    state.drain_pending_shutdown()
    if state.server is not None:
        try:
            state.server.shutdown()
        except Exception:
            pass
        try:
            state.server.server_close()
        except Exception:
            pass
        state.server = None
    if state.thread is not None and state.thread.is_alive():
        state.thread.join(timeout=1.5)
    state.thread = None


_active_state: Optional[BridgeState] = None


def _process_queue_timer() -> Optional[float]:
    state = _active_state
    if state is None or state.stop_event.is_set():
        return None

    while True:
        try:
            job = state.job_queue.get_nowait()
        except queue.Empty:
            break
        try:
            status_code, body = execute_operator_on_main_thread(job.payload)
            job.resolve(status_code, body)
        except Exception:
            job.resolve(500, {"ok": False, "error": "Unexpected internal bridge error."})
        finally:
            state.job_queue.task_done()

    return TIMER_INTERVAL_SECONDS


def _get_preferences():
    if bpy is None:
        return None
    addon = bpy.context.preferences.addons.get(__name__)
    return addon.preferences if addon else None


def _restart_bridge() -> None:
    global _active_state
    _stop_bridge()

    prefs = _get_preferences()
    port = int(prefs.port) if prefs else DEFAULT_PORT
    token = str(prefs.token) if prefs else ""
    version_str = bpy.app.version_string if bpy is not None else "unknown"

    state = BridgeState(port=port, token=token, blender_version=version_str)
    try:
        start_http_server(state)
    except OSError as exc:
        print(f"[DeckBlender Bridge] Failed to bind {BIND_HOST}:{port}: {exc}")
        return

    _active_state = state
    if bpy is not None and not bpy.app.timers.is_registered(_process_queue_timer):
        bpy.app.timers.register(_process_queue_timer, first_interval=TIMER_INTERVAL_SECONDS)
    print(f"[DeckBlender Bridge] Listening on http://{BIND_HOST}:{state.port}")


def _stop_bridge() -> None:
    global _active_state
    if bpy is not None and bpy.app.timers.is_registered(_process_queue_timer):
        bpy.app.timers.unregister(_process_queue_timer)
    stop_http_server(_active_state)
    _active_state = None


if bpy is not None:

    class DECKBLENDER_OT_restart_bridge(Operator):
        bl_idname = "deckblender.restart_bridge"
        bl_label = "Restart Bridge Server"
        bl_description = "Restart the local DeckBlender HTTP bridge with the current settings"

        def execute(self, context):  # noqa: ARG002
            _restart_bridge()
            if _active_state is None:
                self.report({"ERROR"}, "Failed to start DeckBlender Bridge. Check console for details.")
                return {"CANCELLED"}
            self.report({"INFO"}, f"DeckBlender Bridge listening on {BIND_HOST}:{_active_state.port}")
            return {"FINISHED"}

    class DeckBlenderPreferences(AddonPreferences):
        bl_idname = __name__

        port: IntProperty(  # type: ignore[valid-type]
            name="Port",
            description="Localhost port for the DeckBlender HTTP bridge",
            default=DEFAULT_PORT,
            min=MIN_PORT,
            max=MAX_PORT,
        )
        token: StringProperty(  # type: ignore[valid-type]
            name="Auth Token (Optional)",
            description="Optional shared secret expected in the X-DeckBlender-Token header",
            default="",
            subtype="PASSWORD",
        )

        def draw(self, context):  # noqa: ARG002
            layout = self.layout
            status = (
                f"Running on http://{BIND_HOST}:{_active_state.port}"
                if _active_state is not None
                else "Stopped"
            )
            layout.label(text=f"Status: {status}")
            layout.label(text=f"Bind Host: {BIND_HOST} (loopback only)")
            layout.prop(self, "port")
            layout.prop(self, "token")
            layout.operator(DECKBLENDER_OT_restart_bridge.bl_idname, icon="FILE_REFRESH")

    _CLASSES = (
        DECKBLENDER_OT_restart_bridge,
        DeckBlenderPreferences,
    )

    def register() -> None:
        for cls in _CLASSES:
            bpy.utils.register_class(cls)
        _restart_bridge()

    def unregister() -> None:
        _stop_bridge()
        for cls in reversed(_CLASSES):
            bpy.utils.unregister_class(cls)
