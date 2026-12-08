#!/usr/bin/env python3
"""本地静态服务器 + 样例延迟端点（仅用于本地测试）。"""
import argparse
import json
import mimetypes
import os
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, 'site')
ASSETS = os.path.join(ROOT, 'dist', 'assets')

mimetypes.add_type('image/svg+xml', '.svg')
mimetypes.add_type('text/javascript', '.js')

LATENCY_LOG = []
LOG_LOCK = threading.Lock()

CONTENT_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
}


def resolve(path):
    if path.startswith('/assets/'):
        candidate = os.path.join(ASSETS, path[len('/assets/'):])
        return candidate if os.path.isfile(candidate) else None
    rel = (path.lstrip('/') or 'index.html')
    if rel == 'index.html':
        candidate = os.path.join(SITE, 'index.html')
        return candidate if os.path.isfile(candidate) else None
    candidate = os.path.join(SITE, rel)
    if os.path.isfile(candidate):
        return candidate
    if os.path.isfile(candidate + '.html'):
        return candidate + '.html'
    return None


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'manual-ledger-fixture/1.0'

    def log_message(self, fmt, *args):  # 静默，避免测试输出被污染
        pass

    def _send(self, status, body, content_type='text/html; charset=utf-8'):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Expose-Headers', 'X-Fixture-Delay')
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)

        if path == '/__fixture/latency':
            with LOG_LOCK:
                body = json.dumps(LATENCY_LOG[-200:]).encode()
            return self._send(HTTPStatus.OK, body, 'application/json')

        if path == '/__fixture/latency/reset':
            with LOG_LOCK:
                LATENCY_LOG.clear()
            return self._send(HTTPStatus.OK, b'{"ok":true}', 'application/json')

        delay_ms = 0
        for key in ('slow', 'delay', 'late'):
            if key in query:
                try:
                    delay_ms = max(0, int(query[key][0]))
                except (ValueError, IndexError):
                    delay_ms = 0
                break

        file_path = resolve(path)
        if file_path is None:
            return self._send(HTTPStatus.NOT_FOUND, b'not found', 'text/plain')

        with open(file_path, 'rb') as fh:
            body = fh.read()
        ctype = CONTENT_TYPES.get(os.path.splitext(file_path)[1],
                                  'application/octet-stream')
        if delay_ms:
            with LOG_LOCK:
                LATENCY_LOG.append({'path': path, 'delayMs': delay_ms, 'at': time.time()})
            time.sleep(delay_ms / 1000.0)
        self.send_response(HTTPStatus.OK)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Expose-Headers', 'X-Fixture-Delay')
        self.send_header('X-Fixture-Delay', str(delay_ms))
        self.end_headers()
        self.wfile.write(body)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8787)
    parser.add_argument('--host', default='127.0.0.1')
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    print(f'serving http://{args.host}:{args.port}', flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
