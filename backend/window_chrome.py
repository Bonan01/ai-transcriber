"""Keep the custom header while letting Windows own moving, sizing and Snap."""
import ctypes
from ctypes import wintypes
import logging
import sys

logger = logging.getLogger(__name__)
RESIZE_HITS = {"left": 10, "right": 11, "top": 12, "top-left": 13,
               "top-right": 14, "bottom": 15, "bottom-left": 16, "bottom-right": 17}


class MINMAXINFO(ctypes.Structure):
    _fields_ = [(name, wintypes.POINT) for name in
                ("reserved", "max_size", "max_position", "min_track_size", "max_track_size")]


class MONITORINFO(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("monitor", wintypes.RECT),
                ("work", wintypes.RECT), ("flags", wintypes.DWORD)]


def resize_hit(x, y, width, height, border):
    """Hit-test the exposed native border, including corners and negative monitors."""
    horizontal = "left" if x < border else "right" if x >= width - border else ""
    vertical = "top" if y < border else "bottom" if y >= height - border else ""
    return RESIZE_HITS.get("-".join(filter(None, (vertical, horizontal))), 1)


class WindowChrome:
    def __init__(self, window):
        self.window = window
        self.hwnd = 0
        self._callback = None
        self.native_drag = False
        self._border = 5

    def install(self):
        """Called by pywebview's synchronous before_show on the owning UI thread."""
        if sys.platform != "win32":
            return
        self.user32 = ctypes.WinDLL("user32", use_last_error=True)
        self.comctl32 = ctypes.WinDLL("comctl32", use_last_error=True)
        result = ctypes.c_ssize_t
        self._subclass_type = ctypes.WINFUNCTYPE(result, wintypes.HWND, wintypes.UINT,
            ctypes.c_size_t, ctypes.c_ssize_t, ctypes.c_size_t, ctypes.c_size_t)
        signatures = [
            (self.comctl32.SetWindowSubclass, [wintypes.HWND, self._subclass_type, ctypes.c_size_t, ctypes.c_size_t], wintypes.BOOL),
            (self.comctl32.RemoveWindowSubclass, [wintypes.HWND, self._subclass_type, ctypes.c_size_t], wintypes.BOOL),
            (self.comctl32.DefSubclassProc, [wintypes.HWND, wintypes.UINT, ctypes.c_size_t, ctypes.c_ssize_t], result),
            (self.user32.GetWindowLongW, [wintypes.HWND, ctypes.c_int], wintypes.LONG),
            (self.user32.SetWindowLongW, [wintypes.HWND, ctypes.c_int, wintypes.LONG], wintypes.LONG),
            (self.user32.SetWindowPos, [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT], wintypes.BOOL),
            (self.user32.IsZoomed, [wintypes.HWND], wintypes.BOOL),
            (self.user32.GetWindowRect, [wintypes.HWND, ctypes.POINTER(wintypes.RECT)], wintypes.BOOL),
            (self.user32.MonitorFromWindow, [wintypes.HWND, wintypes.DWORD], wintypes.HANDLE),
            (self.user32.GetMonitorInfoW, [wintypes.HANDLE, ctypes.POINTER(MONITORINFO)], wintypes.BOOL),
        ]
        for function, arguments, return_type in signatures:
            function.argtypes, function.restype = arguments, return_type
        self.hwnd = int(self.window.native.Handle.ToInt64())
        self._callback = self._subclass_type(self._window_proc)
        if not self.comctl32.SetWindowSubclass(self.hwnd, self._callback, 1, 0):
            self.hwnd = 0
            raise ctypes.WinError(ctypes.get_last_error())
        # WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX
        # Removing their paint via NCCALCSIZE does not remove their OS behaviour.
        style = self.user32.GetWindowLongW(self.hwnd, -16)
        self.user32.SetWindowLongW(self.hwnd, -16, style | 0x00CF0000)
        self.user32.SetWindowPos(self.hwnd, None, 0, 0, 0, 0, 0x0037)
        from System.Windows.Forms import Padding
        self._border = max(5, round(5 * self.window.native.DeviceDpi / 96))
        self.window.native.Padding = Padding(self._border)

        browser = self.window.native.browser
        self.window.native.BackColor = browser.webview.DefaultBackgroundColor
        # Register before pywebview navigates: this setting takes effect on the
        # next navigation. CSS app-region then uses WebView2's native caption.
        if browser.webview.CoreWebView2 is not None:
            self._enable_native_regions(browser.webview, None)
        else:
            browser.webview.CoreWebView2InitializationCompleted -= browser.on_webview_ready
            browser.webview.CoreWebView2InitializationCompleted += self._enable_native_regions
            browser.webview.CoreWebView2InitializationCompleted += browser.on_webview_ready

    def _enable_native_regions(self, sender, args):
        if args is not None and not args.IsSuccess:
            return
        try:
            sender.CoreWebView2.Settings.IsNonClientRegionSupportEnabled = True
            self.native_drag = True
        except Exception:
            logger.exception("WebView2 native title bar is unavailable")

    def _window_proc(self, hwnd, message, wparam, lparam, subclass_id, reference):
        try:
            if message == 0x0083 and wparam:  # WM_NCCALCSIZE: header is painted by the app.
                if self.is_maximized():
                    monitor = MONITORINFO(size=ctypes.sizeof(MONITORINFO))
                    if self.user32.GetMonitorInfoW(self.user32.MonitorFromWindow(hwnd, 2), ctypes.byref(monitor)):
                        # Windows may place the invisible resize frame outside
                        # the work area. Keep the web content inside that area.
                        rect = ctypes.cast(lparam, ctypes.POINTER(wintypes.RECT)).contents
                        rect.left = max(rect.left, monitor.work.left)
                        rect.top = max(rect.top, monitor.work.top)
                        rect.right = min(rect.right, monitor.work.right)
                        rect.bottom = min(rect.bottom, monitor.work.bottom)
                return 0
            if message == 0x0084 and not self.is_maximized():  # WM_NCHITTEST
                rect = wintypes.RECT()
                if self.user32.GetWindowRect(hwnd, ctypes.byref(rect)):
                    x = ctypes.c_short(lparam & 0xffff).value - rect.left
                    y = ctypes.c_short((lparam >> 16) & 0xffff).value - rect.top
                    hit = resize_hit(x, y, rect.right - rect.left, rect.bottom - rect.top, self._border)
                    if hit != 1:
                        return hit
            if message == 0x0005:  # WM_SIZE: no resize border when maximized.
                from System.Windows.Forms import Padding
                padding = 0 if wparam == 2 else self._border
                if self.window.native.Padding.Left != padding:
                    self.window.native.Padding = Padding(padding)
            if message == 0x0024:  # WM_GETMINMAXINFO: use this monitor's work area, not the taskbar.
                result = self.comctl32.DefSubclassProc(hwnd, message, wparam, lparam)
                monitor = MONITORINFO(size=ctypes.sizeof(MONITORINFO))
                if self.user32.GetMonitorInfoW(self.user32.MonitorFromWindow(hwnd, 2), ctypes.byref(monitor)):
                    bounds = ctypes.cast(lparam, ctypes.POINTER(MINMAXINFO)).contents
                    bounds.max_position.x = monitor.work.left - monitor.monitor.left
                    bounds.max_position.y = monitor.work.top - monitor.monitor.top
                    bounds.max_size.x = monitor.work.right - monitor.work.left
                    bounds.max_size.y = monitor.work.bottom - monitor.work.top
                return result
            if message == 0x0082:  # WM_NCDESTROY
                self.comctl32.RemoveWindowSubclass(hwnd, self._callback, subclass_id)
                self.hwnd = 0
        except Exception:
            logger.exception("Native window frame message failed")
        return self.comctl32.DefSubclassProc(hwnd, message, wparam, lparam)

    def is_maximized(self):
        return bool(self.hwnd and self.user32.IsZoomed(self.hwnd))
