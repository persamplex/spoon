from urllib.parse import urlsplit
import re
import threading
import time
from tracing import span, trace_reason


class Routes:
    def __init__(self, extension, credentials, sessions, devices, device_wss_url):
        self.device_wss_url = device_wss_url
        self.devices = devices
        self.extension = extension
        self.credentials = credentials
        self.sessions = sessions
        self.attempts = []
        self.lock = threading.Lock()

    def access(self, path, cookie):
        route = urlsplit(path).path
        if route.startswith(("/assets/", "/shared/")) or route in ("/", "/index.html", "/favicon.ico", "/api/session"):
            return None
        if route in ("/login", "/pages/login/index.html", "/pages/home/index.html"):
            return "/"
        if route in ("/pages/login/view.html", "/pages/login/login.js", "/pages/login/login.css", "/pages/home/home.js", "/pages/home/devices/devices.css"):
            return None
        return None if self.sessions.valid(cookie) else "/"

    def login(self, password, cookie):
        with self.lock:
            now = time.monotonic()
            self.attempts = [t for t in self.attempts if now - t < 60]
            if len(self.attempts) >= 100:
                trace_reason("login_rate_limited")
                return 429, None
            with span("auth.verify_credentials") as result:
                valid = self.credentials.verify(password)
                result(valid=bool(valid))
            if not valid:
                self.attempts.append(now)
                trace_reason("invalid_credentials")
                return 401, None
            with span("auth.session", operation="sign_in"):
                self.sessions.revoke(cookie)
                return 200, self.sessions.create()

    def resolve(self, path):
        route = urlsplit(path).path
        return {"/": "/index.html",
                "/favicon.ico": "/assets/icons/icon-32.png"}.get(route, path)

    def download(self, path):
        route = urlsplit(path).path
        match = re.fullmatch(r"/download/devices/([1-9][0-9]{0,17})/extension.zip", route)
        if match:
            with span("devices.package_config") as result:
                device = self.devices.package_config(int(match.group(1)), self.device_wss_url)
                result(matched=bool(device))
            if device:
                return self.build_download("device", *device)
            trace_reason("device_not_found")
            return None
        if route == "/download/extension.zip":
            return self.build_download("generic")
        return None

    def build_download(self, kind, *package_config):
        with span("extension.build", kind=kind) as result:
            buffer = self.extension.build(*package_config)
            result(bytes=buffer.tell())
            return buffer
