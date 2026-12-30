import json
import errno
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import app as desktop


class DesktopStartupTests(unittest.TestCase):
    def setUp(self):
        # Each startup attempt owns its state; never leak a stopped/failed
        # server into another test or depend on unittest's method ordering.
        self.enterContext(patch.object(desktop, "_server", None))
        self.enterContext(patch.object(desktop, "_server_error", None))
        self.enterContext(patch.object(desktop, "_server_stopped", threading.Event()))
        self.enterContext(patch.object(desktop, "_startup_log_file", None))

    def test_server_configures_without_a_console(self):
        # PyInstaller's windowed bootloader sets both streams to None. Build the
        # actual Uvicorn Config so formatter setup is covered, but never bind a
        # socket or start the application's background queue in this unit test.
        with patch.object(desktop.sys, "stdout", None), patch.object(desktop.sys, "stderr", None), \
            patch.object(desktop, "_server", None), patch.object(desktop.uvicorn.Server, "run", autospec=True) as run:
            desktop.start_server()
            run.assert_called_once_with(desktop._server)
            self.assertIsInstance(desktop._server.config, desktop.uvicorn.Config)
            self.assertIs(desktop._server.config.app, desktop.fastapi_app)
            self.assertEqual(desktop._server.config.host, "127.0.0.1")
            self.assertIsNone(desktop._server_error)
            self.assertTrue(desktop._server_stopped.is_set())

    def test_server_configuration_failure_is_recorded_and_stops_waiting(self):
        error = ValueError("Unable to configure formatter 'default'")
        with patch.object(desktop.uvicorn, "Config", side_effect=error), \
            patch.object(desktop.logger, "exception") as log:
            desktop.start_server()
        self.assertIs(desktop._server_error, error)
        self.assertIsNone(desktop._server)
        self.assertTrue(desktop._server_stopped.is_set())
        log.assert_called_once()

    def test_health_check_uses_reserved_port_and_leaves_desktop_url_unchanged(self):
        import socket
        import urllib.request
        response = Mock()
        response.__enter__ = Mock(return_value=SimpleNamespace(status=200, read=lambda: b"<html>Ready</html>"))
        response.__exit__ = Mock(return_value=None)
        reserved = []

        def ready(*, server_url):
            self.assertNotEqual(server_url, desktop.SERVER_URL)
            port = int(server_url.rsplit(":", 1)[1])
            reserved.append(port)
            # The listener is still owned; another process cannot take its port.
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as contender:
                with self.assertRaises(OSError):
                    contender.bind(("127.0.0.1", port))
            return True

        with patch.object(desktop, "start_server"), \
            patch.object(desktop, "wait_for_server", side_effect=ready), \
            patch.object(urllib.request, "urlopen", return_value=response) as request:
            self.assertEqual(desktop.run_server_health_check(), 0)
        request.assert_called_once_with(f"http://127.0.0.1:{reserved[0]}/", timeout=5)
        self.assertEqual(desktop.SERVER_URL, "http://127.0.0.1:8000")
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as released:
            released.bind(("127.0.0.1", reserved[0]))

    def test_readiness_can_probe_isolated_health_server(self):
        import urllib.request
        response = Mock()
        response.__enter__ = Mock(return_value=SimpleNamespace(read=lambda: json.dumps({
            "application": "AiTranscriber", "instance_id": desktop.INSTANCE_ID,
        }).encode()))
        response.__exit__ = Mock(return_value=None)
        with patch.object(desktop, "_server", SimpleNamespace(started=True)), \
            patch.object(urllib.request, "urlopen", return_value=response) as request:
            self.assertTrue(desktop.wait_for_server(server_url="http://127.0.0.1:43210"))
        request.assert_called_once_with("http://127.0.0.1:43210/system/version", timeout=1)

    def test_server_exit_retains_underlying_bind_failure(self):
        bind_error = OSError(errno.EADDRINUSE, "Address already in use")

        def fail_run(server):
            # Uvicorn exits from its OSError handler after a failed bind.
            try:
                raise bind_error
            except OSError:
                raise SystemExit(1)

        with patch.object(desktop.uvicorn.Server, "run", autospec=True, side_effect=fail_run), \
            patch.object(desktop.logger, "exception"):
            desktop.start_server()
        self.assertIsInstance(desktop._server_error, SystemExit)
        self.assertIs(desktop._server_error.__context__, bind_error)
        self.assertTrue(desktop._server_stopped.is_set())
        self.assertIn("Another application is using port 8000", desktop._startup_failure_message())

    def test_readiness_fails_immediately_when_server_failed_or_stopped(self):
        import urllib.request
        for error, stopped in [(RuntimeError("startup failed"), False), (None, True)]:
            event = threading.Event()
            if stopped:
                event.set()
            with self.subTest(error=error, stopped=stopped), \
                patch.object(desktop, "_server_error", error), patch.object(desktop, "_server_stopped", event), \
                patch.object(desktop.time, "monotonic", side_effect=[0, 0]), \
                patch.object(desktop.time, "sleep") as sleep, patch.object(urllib.request, "urlopen") as request:
                self.assertFalse(desktop.wait_for_server(timeout=15))
                sleep.assert_not_called()
                request.assert_not_called()

    def test_startup_message_explains_internal_error_without_blame_on_port(self):
        cause = AttributeError("'NoneType' object has no attribute 'isatty'")
        error = ValueError("Unable to configure formatter 'default'")
        error.__cause__ = cause
        with patch.object(desktop, "_server_error", error), \
            patch.object(desktop, "_startup_log_file", r"C:\isolated-state\startup.log"):
            message = desktop._startup_failure_message()
        self.assertIn("Unable to configure formatter", message)
        self.assertIn("isatty", message)
        self.assertIn(r"Log: C:\isolated-state\startup.log", message)
        self.assertNotIn("using port", message)
        self.assertNotIn("Close", message)

    def test_startup_timeout_message_does_not_assume_a_port_conflict(self):
        message = desktop._startup_failure_message()
        self.assertIn("did not become ready", message)
        self.assertNotIn("using port", message)
        self.assertNotIn("Close", message)

    def test_packaged_health_check_rejects_broken_tls_before_server_start(self):
        import ssl
        with patch.object(desktop.os.path, "isfile", return_value=True), \
            patch.object(ssl, "create_default_context", side_effect=FileNotFoundError("missing certificate policy")) as tls, \
            patch.object(desktop, "run_server_health_check") as server_check, \
            patch.object(desktop.logger, "exception") as log:
            self.assertEqual(desktop.run_packaged_health_check(check_server=True), 1)
        tls.assert_called_once_with()
        server_check.assert_not_called()
        log.assert_called_once_with("Packaged runtime health check failed")

    def test_mutex_failure_is_not_treated_as_first_instance(self):
        kernel = SimpleNamespace(CreateMutexW=Mock(return_value=0), CloseHandle=Mock(), GetLastError=Mock(return_value=5))
        with patch.object(desktop.ctypes.windll, "kernel32", kernel):
            with self.assertRaises(OSError):
                desktop._try_acquire_mutex()
        kernel.CloseHandle.assert_not_called()

    def test_duplicate_mutex_handle_is_closed_without_replacing_owned_handle(self):
        kernel = SimpleNamespace(CreateMutexW=Mock(return_value=123), CloseHandle=Mock(), GetLastError=Mock(return_value=183))
        with patch.object(desktop.ctypes.windll, "kernel32", kernel), patch.object(desktop, "_mutex_handle", 456):
            self.assertFalse(desktop._try_acquire_mutex())
            self.assertEqual(desktop._mutex_handle, 456)
        kernel.CloseHandle.assert_called_once_with(123)

    def test_readiness_requires_our_bound_server_and_matching_instance(self):
        import urllib.request
        for started, payload, expected in [
            (False, {"application": "AiTranscriber", "instance_id": desktop.INSTANCE_ID}, False),
            (True, {"version": "some other app"}, False),
            (True, {"application": "AiTranscriber", "instance_id": "another-instance"}, False),
            (True, {"application": "AiTranscriber", "instance_id": desktop.INSTANCE_ID}, True),
        ]:
            response = Mock()
            response.__enter__ = Mock(return_value=SimpleNamespace(read=lambda: json.dumps(payload).encode()))
            response.__exit__ = Mock(return_value=None)
            with self.subTest(started=started, payload=payload), patch.object(desktop, "_server", SimpleNamespace(started=started)), \
                patch.object(desktop.time, "monotonic", side_effect=[0, 0, 2]), patch.object(desktop.time, "sleep"), \
                patch.object(urllib.request, "urlopen", return_value=response) as request:
                self.assertEqual(desktop.wait_for_server(timeout=1), expected)
                self.assertEqual(request.call_count, int(started))
