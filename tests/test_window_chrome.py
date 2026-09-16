import ctypes
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from backend.window_chrome import MINMAXINFO, MONITORINFO, WindowChrome, resize_hit


class WindowChromeTests(unittest.TestCase):
    def test_edges_and_corners_use_native_resize_hits(self):
        for point, expected in [((0, 0), 13), ((499, 0), 14), ((0, 419), 16),
                                ((499, 419), 17), ((0, 200), 10), ((499, 200), 11),
                                ((250, 0), 12), ((250, 419), 15), ((250, 200), 1)]:
            self.assertEqual(resize_hit(*point, 500, 420, 5), expected)

    def test_maximize_uses_current_work_area_and_preserves_minimum_size(self):
        chrome = WindowChrome(None)
        chrome.comctl32 = SimpleNamespace(DefSubclassProc=Mock(return_value=0))
        def monitor_info(handle, pointer):
            monitor = ctypes.cast(pointer, ctypes.POINTER(MONITORINFO)).contents
            monitor.monitor.left, monitor.monitor.top = -1920, -200
            monitor.monitor.right, monitor.monitor.bottom = 0, 880
            monitor.work.left, monitor.work.top = -1880, -200
            monitor.work.right, monitor.work.bottom = 0, 840
            return True
        chrome.user32 = SimpleNamespace(GetMonitorInfoW=monitor_info, MonitorFromWindow=Mock(return_value=7))
        bounds = MINMAXINFO()
        bounds.min_track_size.x, bounds.min_track_size.y = 500, 420
        chrome._window_proc(1, 0x0024, 0, ctypes.addressof(bounds), 1, 0)
        self.assertEqual((bounds.max_position.x, bounds.max_position.y), (40, 0))
        self.assertEqual((bounds.max_size.x, bounds.max_size.y), (1880, 1040))
        self.assertEqual((bounds.min_track_size.x, bounds.min_track_size.y), (500, 420))

    def test_maximized_state_is_read_from_windows(self):
        chrome = WindowChrome(None)
        chrome.hwnd = 7
        chrome.user32 = SimpleNamespace(IsZoomed=Mock(side_effect=[True, False, True]))
        self.assertTrue(chrome.is_maximized())
        self.assertFalse(chrome.is_maximized())
        self.assertTrue(chrome.is_maximized())

    def test_maximized_content_stays_inside_work_area(self):
        chrome = WindowChrome(None)
        chrome.hwnd = 7
        def monitor_info(handle, pointer):
            monitor = ctypes.cast(pointer, ctypes.POINTER(MONITORINFO)).contents
            monitor.work.left, monitor.work.top = -1920, 0
            monitor.work.right, monitor.work.bottom = 0, 1040
            return True
        chrome.user32 = SimpleNamespace(IsZoomed=Mock(return_value=True), GetMonitorInfoW=monitor_info,
                                         MonitorFromWindow=Mock(return_value=7))
        rect = ctypes.wintypes.RECT(-1928, -8, 8, 1048)
        self.assertEqual(chrome._window_proc(7, 0x83, 1, ctypes.addressof(rect), 1, 0), 0)
        self.assertEqual((rect.left, rect.top, rect.right, rect.bottom), (-1920, 0, 0, 1040))

    def test_hit_test_preserves_negative_monitor_coordinates(self):
        chrome = WindowChrome(None)
        chrome.hwnd = 7
        def window_rect(handle, pointer):
            rect = ctypes.cast(pointer, ctypes.POINTER(ctypes.wintypes.RECT)).contents
            rect.left, rect.top, rect.right, rect.bottom = -1920, -100, -920, 600
            return True
        chrome.user32 = SimpleNamespace(IsZoomed=Mock(return_value=False), GetWindowRect=window_rect)
        packed = (-1920 & 0xffff) | ((-100 & 0xffff) << 16)
        self.assertEqual(chrome._window_proc(7, 0x84, 0, packed, 1, 0), 13)

    def test_native_regions_are_enabled_before_navigation(self):
        chrome = WindowChrome(None)
        settings = SimpleNamespace(IsNonClientRegionSupportEnabled=False)
        sender = SimpleNamespace(CoreWebView2=SimpleNamespace(Settings=settings))
        chrome._enable_native_regions(sender, SimpleNamespace(IsSuccess=True))
        self.assertTrue(settings.IsNonClientRegionSupportEnabled)
        self.assertTrue(chrome.native_drag)
