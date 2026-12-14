"""Local-only static preview for Pixel Brew."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import webbrowser

class LocalServer(ThreadingHTTPServer):
    request_queue_size = 128

class Preview(SimpleHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js":"text/javascript",
                      ".glb":"model/gltf-binary", ".json":"application/json"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--quiet", action="store_true")
    options = parser.parse_args()
    factory = partial(Preview, directory=str(Path(__file__).resolve().parent))
    try:
        server = LocalServer(("127.0.0.1", 8792), factory)
    except OSError:
        server = LocalServer(("127.0.0.1", 0), factory)
    with server:
        url = f"http://127.0.0.1:{server.server_port}/"
        print(url, flush=True)
        if not options.quiet:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
