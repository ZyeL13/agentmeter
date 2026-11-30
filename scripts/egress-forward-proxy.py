"""Local unauthenticated forward proxy for Chromium.

Chromium cannot do proxy auth against this VM's egress proxy (its CONNECT
arrives without Proxy-Authorization and the tunnel is refused). This tiny
forwarder listens on 127.0.0.1:18080, adds the Proxy-Authorization header
itself, and relays to the upstream egress proxy.

Upstream credentials come from the HTTPS_PROXY env var at runtime and are
never written to disk. Binds localhost only.
"""
import base64
import os
import socket
import threading
from urllib.parse import urlparse

LISTEN = ("127.0.0.1", 18080)

_hp = urlparse(os.environ.get("HTTPS_PROXY", ""))
UPSTREAM_HOST = _hp.hostname or "hatch-egress-proxy"
UPSTREAM_PORT = _hp.port or 3128
AUTH = base64.b64encode(f"{_hp.username}:{_hp.password}".encode()).decode()


def relay(src, dst):
    try:
        while True:
            data = src.recv(65536)
            if not data:
                break
            dst.sendall(data)
    except OSError:
        pass
    finally:
        try:
            dst.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def handle(client):
    try:
        req = b""
        while b"\r\n\r\n" not in req:
            chunk = client.recv(65536)
            if not chunk:
                return
            req += chunk
            if len(req) > 65536:
                return
        head, _, rest = req.partition(b"\r\n\r\n")
        lines = head.split(b"\r\n")
        method, target, _version = lines[0].split(b" ", 2)
        upstream = socket.create_connection((UPSTREAM_HOST, UPSTREAM_PORT), timeout=30)
        try:
            if method == b"CONNECT":
                upstream.sendall(
                    b"CONNECT " + target + b" HTTP/1.1\r\n"
                    b"Host: " + target + b"\r\n"
                    b"Proxy-Authorization: Basic " + AUTH.encode() + b"\r\n"
                    b"Proxy-Connection: keep-alive\r\n\r\n"
                )
                resp = b""
                while b"\r\n\r\n" not in resp:
                    chunk = upstream.recv(65536)
                    if not chunk:
                        return
                    resp += chunk
                if b" 200 " not in resp.split(b"\r\n", 1)[0]:
                    client.sendall(resp)
                    return
                client.sendall(resp)
            else:
                # Plain HTTP: forward the request with auth added, keep absolute URI.
                hdrs = [lines[0]]
                seen_auth = False
                for ln in lines[1:]:
                    if ln.lower().startswith(b"proxy-authorization:"):
                        seen_auth = True
                        continue
                    if ln.lower().startswith(b"proxy-connection:"):
                        continue
                    hdrs.append(ln)
                if not seen_auth:
                    hdrs.append(b"Proxy-Authorization: Basic " + AUTH.encode())
                upstream.sendall(b"\r\n".join(hdrs) + b"\r\n\r\n" + rest)
            t1 = threading.Thread(target=relay, args=(client, upstream), daemon=True)
            t2 = threading.Thread(target=relay, args=(upstream, client), daemon=True)
            t1.start()
            t2.start()
            t1.join()
            t2.join()
        finally:
            upstream.close()
    except OSError:
        pass
    finally:
        client.close()


def main():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(LISTEN)
    srv.listen(50)
    print(f"forward proxy on {LISTEN[0]}:{LISTEN[1]} -> {UPSTREAM_HOST}:{UPSTREAM_PORT}", flush=True)
    while True:
        client, _ = srv.accept()
        threading.Thread(target=handle, args=(client,), daemon=True).start()


if __name__ == "__main__":
    main()
