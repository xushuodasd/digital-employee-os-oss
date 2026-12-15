import ipaddress
import os
import select
import socket
import socketserver


HOST = "models.example.invalid"
PORT = 443
AUTHORITY = f"{HOST}:{PORT}".encode("ascii")


class Connect(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(6)
        line = self.rfile.readline(512).split()
        if not line:
            return
        if len(line) != 3 or line[:2] != [b"CONNECT", AUTHORITY]:
            self.wfile.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            return
        remaining = 8192
        while remaining > 0:
            line = self.rfile.readline(remaining)
            if line == b"\r\n":
                break
            if not line:
                return
            remaining -= len(line)
        else:
            return

        try:
            candidates = socket.getaddrinfo(HOST, PORT, type=socket.SOCK_STREAM)
        except OSError:
            candidates = []
        upstream = None
        for family, kind, protocol, _, address in candidates:
            if not ipaddress.ip_address(address[0]).is_global:
                continue
            candidate = socket.socket(family, kind, protocol)
            candidate.settimeout(6)
            try:
                candidate.connect(address)
            except OSError:
                candidate.close()
                continue
            upstream = candidate
            break
        if upstream is None:
            self.wfile.write(b"HTTP/1.1 502 Upstream Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            return

        with upstream:
            self.wfile.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            sockets = [self.connection, upstream]
            while sockets:
                ready, _, _ = select.select(sockets, [], [], 120)
                if not ready:
                    return
                for source in ready:
                    destination = upstream if source is self.connection else self.connection
                    data = source.recv(65536)
                    if not data:
                        sockets.remove(source)
                        destination.shutdown(socket.SHUT_WR)
                    else:
                        destination.sendall(data)


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


bind = socket.gethostbyname(os.environ["DEOS_LOCAL_EGRESS_BIND_HOST"])
with Server((bind, 18884), Connect) as server:
    server.serve_forever()
