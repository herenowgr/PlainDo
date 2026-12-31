# SPDX-License-Identifier: MIT
"""Loopback-only HTTPS fixture for the opt-in Rust CalDAV test."""
import http.server
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import tempfile


class Discovery(http.server.BaseHTTPRequestHandler):
    def do_PROPFIND(self):
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if self.path != "/work/" or self.headers.get("Depth") != "0":
            self.send_error(400)
            return
        if not self.headers.get("Authorization", "").startswith("Basic "):
            self.send_error(401)
            return
        self.send_response(207)
        self.end_headers()
        self.wfile.write(b"<multistatus/>")

    def log_message(self, *_):
        pass


openssl = shutil.which("openssl") or str(
    Path(os.environ["ProgramFiles"]) / "Git/usr/bin/openssl.exe"
)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
with tempfile.TemporaryDirectory() as directory:
    subprocess.run(
        [openssl, "req", "-x509", "-nodes", "-newkey", "rsa:2048", "-days", "1",
         "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
         "-keyout", "key.pem", "-out", "cert.pem"],
        cwd=directory, check=True, stderr=subprocess.DEVNULL,
    )
    cert = Path(directory) / "cert.pem"
    context.load_cert_chain(cert, Path(directory) / "key.pem")
    certificate = cert.read_text(encoding="ascii")

with http.server.HTTPServer(("127.0.0.1", 0), Discovery) as server:
    server.socket = context.wrap_socket(server.socket, server_side=True)
    server.timeout = 10
    print(json.dumps([server.server_port, certificate]), flush=True)
    server.handle_request()  # Untrusted certificate.
    server.handle_request()  # Test client trusts this certificate.
