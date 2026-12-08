#!/usr/bin/env python3
"""Tiny stand-alone OSC listener for Phase 1 smoke testing.

Run:  python3 osc_smoke_listener.py [port]   # default 7000

Decodes basic OSC 1.0 messages (i, f, s, T, F, N, b) and prints them.
No third-party dependencies — pure stdlib so it runs on any macOS Python.
"""

import socket
import struct
import sys


def _read_string(buf, off):
    end = buf.find(b"\x00", off)
    s = buf[off:end].decode("utf-8", "replace")
    # OSC strings are 4-byte aligned (incl. terminator).
    return s, off + ((end - off + 4) & ~3)


def _read_int32(buf, off):
    return struct.unpack_from(">i", buf, off)[0], off + 4


def _read_float32(buf, off):
    return struct.unpack_from(">f", buf, off)[0], off + 4


def _read_blob(buf, off):
    n, off = _read_int32(buf, off)
    blob = buf[off:off + n]
    off += n
    if off & 3:
        off += 4 - (off & 3)
    return blob, off


def decode(buf):
    addr, off = _read_string(buf, 0)
    if not buf[off:off + 1] == b",":
        return addr, ["<no type tags>"]
    tags, off = _read_string(buf, off)
    args = []
    for t in tags[1:]:                      # skip leading comma
        if t == "i":
            v, off = _read_int32(buf, off);   args.append(("i", v))
        elif t == "f":
            v, off = _read_float32(buf, off); args.append(("f", v))
        elif t == "s":
            v, off = _read_string(buf, off);  args.append(("s", v))
        elif t == "b":
            v, off = _read_blob(buf, off);    args.append(("b", f"<{len(v)} bytes>"))
        elif t == "T": args.append(("T", True))
        elif t == "F": args.append(("F", False))
        elif t == "N": args.append(("N", None))
        else:
            args.append((t, "<unsupported tag>"))
            break
    return addr, args


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 7000
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("0.0.0.0", port))
    print(f"[osc-smoke] listening on UDP {port}  (Ctrl-C to stop)")
    try:
        while True:
            data, src = sock.recvfrom(8192)
            try:
                addr, args = decode(data)
                pretty = " ".join(f"{t}={v!r}" for t, v in args)
                print(f"  {src[0]}:{src[1]}  {addr}  {pretty}")
            except Exception as e:
                print(f"  {src[0]}:{src[1]}  <decode error: {e}>  {data[:64]!r}")
    except KeyboardInterrupt:
        print("\n[osc-smoke] stopped")


if __name__ == "__main__":
    main()
