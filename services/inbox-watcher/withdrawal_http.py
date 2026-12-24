"""Bounded loopback HTTP transport for the source-only withdrawal adapter.

Not installed or started by the watcher. External HTTPS termination, explicit
route/enrollment binding and the existing device registry are required.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
from withdrawal_adapter import MAX_BODY


def server(adapter, host='127.0.0.1', port=0):
    if not ipaddress.ip_address(host).is_loopback:
        raise ValueError('only loopback is permitted')

    class Handler(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def log_message(self, format, *args):
            pass

        def _run(self, method):
            if self.path not in ('/v1/withdrawal', '/v2/withdrawal') or len(self.headers.get_all('Authorization', [])) != 1:
                return self._reply(400, b'')
            if self.path == '/v2/withdrawal' and method != 'GET':
                return self._reply(405, b'')
            if self.headers.get_all('Transfer-Encoding'):
                self.close_connection = True
                return self._reply(400, b'')
            lengths = self.headers.get_all('Content-Length', [])
            if len(lengths) > 1 or (method == 'POST' and not lengths):
                self.close_connection = True
                return self._reply(400, b'')
            if lengths:
                value = lengths[0]
                if not value.isascii() or not value.isdigit() or len(value) > 5 or int(value) > MAX_BODY:
                    self.close_connection = True
                    return self._reply(400, b'')
                n = int(value)
            else:
                n = 0
            if method == 'GET' and n:
                self.close_connection = True
                return self._reply(400, b'')
            self.connection.settimeout(4)
            try:
                body = self.rfile.read(n)
            except (OSError, TimeoutError):
                self.close_connection = True
                return
            if len(body) != n:
                self.close_connection = True
                return
            if self.path == '/v2/withdrawal':
                code, result = adapter.handle(method, self.headers['Authorization'], body, version='earshot-withdrawal.v2')
            else:
                code, result = adapter.handle(method, self.headers['Authorization'], body)
            self._reply(code, result)

        def _reply(self, code, body):
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            self._run('GET')

        def do_POST(self):
            self._run('POST')

    return ThreadingHTTPServer((host, port), Handler)
