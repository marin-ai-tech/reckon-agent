"""Trusted shim for the experiment's platform build socket."""
import json
import socket
import sys


def main():
    target, = sys.argv[1:]
    if target == "refused":
        print("This experiment only permits reckon-build-check with argv [core], [web] or [android].")
        return 2
    if target not in ("core", "web", "android"):
        raise SystemExit(2)
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(290)
        connection.connect("/build-check.sock")
        connection.sendall(target.encode("ascii") + b"\n")
        with connection.makefile("rb") as stream:
            reply = json.loads(stream.readline(100_000))
    print(reply["output"], end="")
    return reply["exitCode"]


if __name__ == "__main__":
    sys.exit(main())
