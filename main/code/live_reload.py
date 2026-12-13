import hashlib
import threading
import time


class LiveReload:
    def __init__(self, root):
        self.root = root
        self._lock = threading.Lock()
        self._revision = None
        self._checked = 0.0

    def revision(self):
        with self._lock:
            now = time.monotonic()
            if self._revision is None or now - self._checked >= 1.0:
                self._revision = self._scan()
                self._checked = now
            return self._revision

    def _scan(self):
        digest = hashlib.sha256()
        for path in sorted(self.root.rglob("*")):
            if path.is_file() and path.suffix in {".html", ".css", ".js", ".svg", ".png"}:
                try:
                    stat = path.stat()
                    digest.update(f"{path.relative_to(self.root)}:{stat.st_mtime_ns}:{stat.st_size}".encode())
                except FileNotFoundError:
                    continue
        return digest.hexdigest()
