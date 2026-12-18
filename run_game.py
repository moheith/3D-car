import argparse
import http.server
import os
import subprocess
import sys
import tempfile
import threading
import time
import webbrowser

DEFAULT_PORT = 8080
FALLBACK_PORT = 8000
DIRECTORY = os.path.dirname(os.path.abspath(__file__))

EXPLICIT_MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
    ".hdr": "application/octet-stream",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
}


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        **EXPLICIT_MIME_TYPES,
        "": "application/octet-stream",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def guess_type(self, path):
        clean_path = str(path).split("?", 1)[0].split("#", 1)[0]
        _, ext = os.path.splitext(clean_path)
        ext_lower = ext.lower()
        if ext_lower in EXPLICIT_MIME_TYPES:
            return EXPLICIT_MIME_TYPES[ext_lower]
        return super().guess_type(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            pass

    def log_message(self, format, *args):
        pass


class ApexThreadingHTTPServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def find_chromium_executable():
    """Find Chrome or Edge on Windows for dedicated high-performance dGPU launch."""
    local_app = os.environ.get("LOCALAPPDATA", "")
    prog_files = os.environ.get("ProgramFiles", r"C:\Program Files")
    prog_files_x86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
    candidates = [
        os.path.join(prog_files, "Google", "Chrome", "Application", "chrome.exe"),
        os.path.join(prog_files_x86, "Google", "Chrome", "Application", "chrome.exe"),
        os.path.join(local_app, "Google", "Chrome", "Application", "chrome.exe") if local_app else "",
        os.path.join(prog_files_x86, "Microsoft", "Edge", "Application", "msedge.exe"),
        os.path.join(prog_files, "Microsoft", "Edge", "Application", "msedge.exe"),
    ]
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return None


def open_browser(port, use_default_browser=False):
    time.sleep(1.0)
    url = f"http://localhost:{port}/index.html"
    print(f"\n[APEX SOVEREIGN] Opening game in your browser: {url}")

    if sys.platform == "win32" and not use_default_browser:
        exe = find_chromium_executable()
        if exe:
            profile_dir = os.path.join(tempfile.gettempdir(), "apex_sovereign_gpu_profile")
            os.makedirs(profile_dir, exist_ok=True)
            cmd = [
                exe,
                f"--app={url}",
                f"--user-data-dir={profile_dir}",
                "--force_high_performance_gpu",
                "--use-gl=angle",
                "--use-angle=d3d11",
                "--ignore-gpu-blocklist",
                "--window-size=1440,900",
                "--no-first-run",
                "--no-default-browser-check",
            ]
            try:
                subprocess.Popen(cmd, close_fds=True)
                print(f"[APEX SOVEREIGN] Launched dedicated GPU window via {os.path.basename(exe)} (--force_high_performance_gpu).")
                print("[APEX SOVEREIGN] Note: If the HUD badge still shows iGPU, Windows Graphics Settings is overriding the browser; set it to 'High performance' under System > Display > Graphics.")
                return
            except OSError as exc:
                print(f"[APEX SOVEREIGN] Dedicated GPU browser launch failed ({exc}); falling back to default browser...")

    webbrowser.open(url)


def create_server(port=DEFAULT_PORT):
    return ApexThreadingHTTPServer(("", port), Handler)


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="Apex Sovereign GT local HTTP server")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="HTTP port (default: 8080)")
    parser.add_argument("--no-browser", action="store_true", help="Do not launch a browser tab automatically")
    parser.add_argument("--default-browser", action="store_true", help="Open in default browser tab instead of isolated dGPU app window")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    os.chdir(DIRECTORY)

    port = args.port
    httpd = None
    try:
        httpd = create_server(port)
    except OSError as exc:
        if port == DEFAULT_PORT:
            print(f"[APEX SOVEREIGN] Port {port} unavailable ({exc}); trying {FALLBACK_PORT}...")
            port = FALLBACK_PORT
            httpd = create_server(port)
        else:
            raise

    if not args.no_browser:
        threading.Thread(target=open_browser, args=(port, args.default_browser), daemon=True).start()

    print(f"[APEX SOVEREIGN] Driving Game Server running at http://localhost:{port}")
    print("Controls: W/A/S/D or Arrows to drive, SPACE handbrake, E/Q shift, M manual, C camera, H bay, F walk, R reset.")
    try:
        with httpd:
            httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[APEX SOVEREIGN] Server stopped.")


if __name__ == "__main__":
    main()
