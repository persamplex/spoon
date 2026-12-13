import os
import pathlib
import subprocess
import sys
import time

IGNORE_DIRS = {".git", "__pycache__", ".cache", ".venv", "venv", "node_modules", "logs", "tmp", "database"}
IGNORE_SUFFIXES = {".pyc", ".pyo", ".log", ".tmp", ".swp", ".db", ".sqlite", ".sqlite3", ".db-wal", ".db-shm", ".sqlite3-wal", ".sqlite3-shm"}

class Reloader:
    def start(self):
        self.child = subprocess.Popen([sys.executable, "-u", str(pathlib.Path(__file__).resolve().with_name("app.py"))])

    def snapshot(self):
        state = {}
        for root, dirs, files in os.walk(pathlib.Path(__file__).resolve().parent):
            dirs[:] = [d for d in dirs if d not in IGNORE_DIRS]
            for name in files:
                p = pathlib.Path(root) / name
                if p.suffix.lower() != ".py" or p.suffix.lower() in IGNORE_SUFFIXES or name.endswith("~") or name.startswith(".#"):
                    continue
                try:
                    s = p.stat()
                    state[str(p)] = (s.st_mtime_ns, s.st_size)
                except OSError:
                    continue
        return state

    def stop(self):
        child = self.child
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()

    def run(self):
        state = self.snapshot()
        self.start()
        try:
            while True:
                time.sleep(0.5)
                if self.snapshot() != state:
                    time.sleep(0.3)
                    state = self.snapshot()
                    self.stop()
                    self.start()
                    print("Code reloaded", flush=True)
        finally:
            self.stop()


if __name__ == "__main__":
    Reloader().run()
