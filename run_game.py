import argparse
import ctypes
import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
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


def enumerate_windows_gpus():
    """Enumerate physical hardware DXGI GPUs on Windows via ctypes (returns list sorted by VRAM desc)."""
    if sys.platform != "win32":
        return []
    try:
        from ctypes import wintypes

        class LUID(ctypes.Structure):
            _fields_ = [("LowPart", wintypes.DWORD), ("HighPart", wintypes.LONG)]

        class DXGI_ADAPTER_DESC1(ctypes.Structure):
            _fields_ = [
                ("Description", wintypes.WCHAR * 128),
                ("VendorId", wintypes.UINT),
                ("DeviceId", wintypes.UINT),
                ("SubSysId", wintypes.UINT),
                ("Revision", wintypes.UINT),
                ("DedicatedVideoMemory", ctypes.c_size_t),
                ("DedicatedSystemMemory", ctypes.c_size_t),
                ("SharedSystemMemory", ctypes.c_size_t),
                ("AdapterLuid", LUID),
                ("Flags", wintypes.UINT),
            ]

        class GUID(ctypes.Structure):
            _fields_ = [
                ("Data1", wintypes.DWORD),
                ("Data2", wintypes.WORD),
                ("Data3", wintypes.WORD),
                ("Data4", ctypes.c_ubyte * 8),
            ]

        iid = GUID(0x770AAE78, 0xF26F, 0x4DBA, (ctypes.c_ubyte * 8)(0xA8, 0x29, 0x25, 0x3C, 0x83, 0xD1, 0xB3, 0x87))
        dxgi = ctypes.windll.dxgi
        factory = ctypes.c_void_p()
        if dxgi.CreateDXGIFactory1(ctypes.byref(iid), ctypes.byref(factory)) != 0 or not factory:
            return []
        vtable = ctypes.cast(ctypes.cast(factory, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
        enum_adapters = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p))(vtable[12])
        release_factory = ctypes.WINFUNCTYPE(wintypes.ULONG, ctypes.c_void_p)(vtable[2])

        gpus = []
        idx = 0
        while True:
            adp = ctypes.c_void_p()
            if enum_adapters(factory, idx, ctypes.byref(adp)) != 0 or not adp:
                break
            avt = ctypes.cast(ctypes.cast(adp, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
            get_desc = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(DXGI_ADAPTER_DESC1))(avt[10])
            release_adp = ctypes.WINFUNCTYPE(wintypes.ULONG, ctypes.c_void_p)(avt[2])
            desc = DXGI_ADAPTER_DESC1()
            if get_desc(adp, ctypes.byref(desc)) == 0:
                # Skip DXGI_ADAPTER_FLAG_SOFTWARE (2) such as Microsoft Basic Render Driver
                if (desc.Flags & 2) == 0:
                    gpus.append({
                        "name": desc.Description,
                        "vendorId": int(desc.VendorId),
                        "deviceId": int(desc.DeviceId),
                        "vramMb": int(desc.DedicatedVideoMemory // (1024 * 1024)),
                        "luid": f"{desc.AdapterLuid.HighPart},{desc.AdapterLuid.LowPart}",
                    })
            release_adp(adp)
            idx += 1
        release_factory(factory)
        gpus.sort(key=lambda g: g["vramMb"], reverse=True)
        return gpus
    except Exception:
        return []


def resolve_adapter_for_pref(gpu_pref):
    """Selects exact physical DXGI adapter (highest VRAM = dGPU, lowest VRAM = iGPU)."""
    gpus = enumerate_windows_gpus()
    if not gpus:
        return None
    if gpu_pref == "low-power":
        return gpus[-1]  # lowest dedicated VRAM physical hardware GPU (Intel Iris Xe / UHD / AMD iGPU)
    return gpus[0]       # highest dedicated VRAM physical hardware GPU (NVIDIA RTX / AMD RX)


def find_chromium_executable():
    """Find Chrome or Edge on Windows for dedicated GPU-process launch."""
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


def launch_gpu_browser(port, gpu_pref="high-performance", quality="", use_default_browser=False, dry_run=False):
    """Launch an isolated Chromium app window pinned to either dGPU or iGPU."""
    clean_pref = "low-power" if str(gpu_pref).lower() in ("low", "low-power", "igpu") else "high-performance"
    params = {"gpu": clean_pref}
    if quality:
        params["quality"] = str(quality).lower()
    qs = urllib.parse.urlencode(params)
    url = f"http://localhost:{port}/index.html?{qs}"

    gpu_flag = "--force_low_power_gpu" if clean_pref == "low-power" else "--force_high_performance_gpu"
    profile_name = "apex_sovereign_igpu_profile" if clean_pref == "low-power" else "apex_sovereign_dgpu_profile"
    target_gpu = resolve_adapter_for_pref(clean_pref)

    if sys.platform == "win32" and not use_default_browser:
        exe = find_chromium_executable()
        if exe:
            profile_dir = os.path.join(tempfile.gettempdir(), profile_name)
            os.makedirs(profile_dir, exist_ok=True)
            cmd = [
                exe,
                f"--app={url}",
                f"--user-data-dir={profile_dir}",
                gpu_flag,
                "--use-gl=angle",
                "--use-angle=d3d11",
                "--ignore-gpu-blocklist",
                "--window-size=1440,900",
                "--no-first-run",
                "--no-default-browser-check",
            ]
            luid_flag = None
            if target_gpu and target_gpu.get("luid"):
                luid_flag = f"--use-adapter-luid={target_gpu['luid']}"
                cmd.insert(4, luid_flag)
            if dry_run:
                return {
                    "ok": True,
                    "dryRun": True,
                    "pref": clean_pref,
                    "flag": gpu_flag,
                    "luidFlag": luid_flag,
                    "targetGpu": target_gpu,
                    "profile": profile_name,
                    "browser": os.path.basename(exe),
                    "url": url,
                }
            try:
                subprocess.Popen(cmd, close_fds=True)
                gpu_desc = f" -> {target_gpu['name']} ({luid_flag})" if target_gpu else f" ({gpu_flag})"
                print(f"[APEX SOVEREIGN] Launched dedicated {clean_pref.upper()} window via {os.path.basename(exe)}{gpu_desc}.")
                return {
                    "ok": True,
                    "pref": clean_pref,
                    "flag": gpu_flag,
                    "luidFlag": luid_flag,
                    "targetGpu": target_gpu,
                    "profile": profile_name,
                    "browser": os.path.basename(exe),
                    "url": url,
                }
            except OSError as exc:
                print(f"[APEX SOVEREIGN] Dedicated GPU browser launch failed ({exc}); falling back to default browser...")

    if not dry_run:
        webbrowser.open(url)
    return {
        "ok": True,
        "pref": clean_pref,
        "flag": "default-browser",
        "profile": "default",
        "browser": "default",
        "url": url,
    }


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        **EXPLICIT_MIME_TYPES,
        "": "application/octet-stream",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def _is_loopback(self):
        host = str(self.client_address[0] if self.client_address else "")
        return host in ("127.0.0.1", "::1", "localhost") or host.startswith("::ffff:127.0.0.1")

    def _send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _handle_gpu_relaunch(self):
        if not self._is_loopback():
            self._send_json(403, {"ok": False, "error": "Localhost only"})
            return
        parsed = urllib.parse.urlsplit(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        pref = (qs.get("pref") or ["high-performance"])[0]
        quality = (qs.get("quality") or [""])[0]
        dry_run = (qs.get("dry_run") or ["0"])[0] in ("1", "true", "yes")
        port = self.server.server_address[1]
        res = launch_gpu_browser(port, gpu_pref=pref, quality=quality, dry_run=dry_run)
        self._send_json(200, res)

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path == "/__apex_gpu_status":
            if not self._is_loopback():
                self._send_json(403, {"ok": False})
                return
            exe = find_chromium_executable() if sys.platform == "win32" else None
            self._send_json(200, {
                "ok": True,
                "localLauncher": True,
                "platform": sys.platform,
                "chromiumAvailable": bool(exe),
                "browser": os.path.basename(exe) if exe else None,
            })
            return
        if parsed.path == "/__apex_relaunch_gpu":
            self._handle_gpu_relaunch()
            return
        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path == "/__apex_relaunch_gpu":
            self._handle_gpu_relaunch()
            return
        self._send_json(404, {"ok": False, "error": "Not found"})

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


def open_browser(port, gpu_pref="high-performance", use_default_browser=False):
    time.sleep(1.0)
    print(f"\n[APEX SOVEREIGN] Opening game in your browser: http://localhost:{port}/index.html?gpu={gpu_pref}")
    launch_gpu_browser(port, gpu_pref=gpu_pref, use_default_browser=use_default_browser)


def create_server(port=DEFAULT_PORT):
    return ApexThreadingHTTPServer(("", port), Handler)


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="Apex Sovereign GT local HTTP server")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="HTTP port (default: 8080)")
    parser.add_argument("--no-browser", action="store_true", help="Do not launch a browser tab automatically")
    parser.add_argument("--default-browser", action="store_true", help="Open in default browser tab instead of isolated GPU app window")
    parser.add_argument("--gpu", choices=["high-performance", "low-power"], default="high-performance", help="Initial GPU process preference")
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
        threading.Thread(target=open_browser, args=(port, args.gpu, args.default_browser), daemon=True).start()

    print(f"[APEX SOVEREIGN] Driving Game Server running at http://localhost:{port}")
    print("Controls: W/A/S/D or Arrows to drive, SPACE handbrake, E/Q shift, M manual, C camera, H bay, F walk, R reset.")
    try:
        with httpd:
            httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[APEX SOVEREIGN] Server stopped.")


if __name__ == "__main__":
    main()
