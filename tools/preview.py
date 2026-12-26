"""Local static preview with the same extensionless URLs as production."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class Preview(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        target = Path(super().translate_path(path))
        if target.parent == ROOT and not target.suffix and not target.exists():
            target = target.with_suffix(".html")
        resolved = target.resolve()
        if resolved == ROOT or (resolved.parent == ROOT and resolved.suffix == ".html"):
            return str(target)
        if any(ROOT / folder in resolved.parents for folder in ("assets", "js", "css")):
            return str(target)
        return str(ROOT / "missing-page.invalid")

    def list_directory(self, path):
        self.send_error(404)


if __name__ == "__main__":
    from functools import partial
    handler = partial(Preview, directory=str(ROOT))
    with ThreadingHTTPServer(("127.0.0.1", 8765), handler) as server:
        print("http://127.0.0.1:8765/", flush=True)
        server.serve_forever()
