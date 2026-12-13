import json
from io import BytesIO
from zipfile import ZipFile, ZIP_DEFLATED


class ExtensionPackage:
    def __init__(self, root, icon_root):
        self.root = root
        self.icon_root = icon_root

    def version(self):
        return json.loads((self.root / "manifest.json").read_text())["version"]

    def build(self, device=None, public_key=None):
        buffer = BytesIO()
        with ZipFile(buffer, "w", ZIP_DEFLATED) as archive:
            for file in sorted(self.root.rglob("*")):
                if public_key and file == self.root / "manifest.json":
                    manifest = json.loads(file.read_text())
                    manifest["key"] = public_key
                    archive.writestr("manifest.json", json.dumps(manifest))
                    continue
                if file.name != "device-config.json" and file.is_file() and not file.is_symlink() and not any(part.startswith(".") or part in {"__pycache__", "node_modules"} for part in file.relative_to(self.root).parts):
                    archive.write(file, file.relative_to(self.root))
            if device is not None:
                archive.writestr("device-config.json", json.dumps(device, ensure_ascii=False))
            for icon in sorted(self.icon_root.glob("icon-*.png")):
                archive.write(icon, f"icons/{icon.name}")
        return buffer
