import select
import socket
import socketserver


class Relay(socketserver.BaseRequestHandler):
    def handle(self):
        try:
            backend = socket.create_connection(("deos-local-dev-api-df03518", 18981), timeout=5)
        except OSError:
            return
        with backend:
            backend.settimeout(None)
            sockets = [self.request, backend]
            while sockets:
                ready, _, _ = select.select(sockets, [], [], 180)
                if not ready:
                    return
                for source in ready:
                    destination = backend if source is self.request else self.request
                    payload = source.recv(65536)
                    if payload:
                        destination.sendall(payload)
                    else:
                        sockets.remove(source)
                        destination.shutdown(socket.SHUT_WR)


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


with Server(("0.0.0.0", 18981), Relay) as server:
    server.serve_forever()
