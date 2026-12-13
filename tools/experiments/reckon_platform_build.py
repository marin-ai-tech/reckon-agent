"""Run Arcade builds outside the agent and provider containers."""
from contextlib import contextmanager
from pathlib import Path
import json
import os
import socketserver
import subprocess
import tempfile
import threading
import uuid


TARGETS = {"core": ":core:compileJava", "web": ":html:dist", "android": ":android:assembleDebug"}
CLIENT = "reckon-build-check"
IMAGE = "reckon-arcade-render:gradle8.10.2-v1"
MAX_BUILDS = 12
BUILD_SECONDS = {"core": 155, "web": 275, "android": 155}
OUTPUT_BYTES = 12_000


def allowed_build_call(args):
    return (isinstance(args, dict)
            and set(args) <= {"command", "argv", "timeout_ms", "background"}
            and args.get("command") == CLIENT
            and isinstance(args.get("argv"), list) and len(args["argv"]) == 1
            and isinstance(args["argv"][0], str) and args["argv"][0] in TARGETS
            and args.get("background", False) is False
            and type(args.get("timeout_ms")) is int
            and args["timeout_ms"] == (BUILD_SECONDS[args["argv"][0]] + 20) * 1000)


def run_build(workspace, toolkit, target, log, export=None):
    name = "reckon-platform-check-" + uuid.uuid4().hex
    deadline = BUILD_SECONDS[target]
    command = [
        "docker", "run", "--rm", "--init", "--name", name,
        "--network", "none", "--read-only", "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges", "--pids-limit", "128",
        "--cpus", "2", "--memory", "4g", "--user", f"{os.getuid()}:{os.getgid()}",
        "--tmpfs", "/scratch:rw,exec,nosuid,nodev,size=1850m,mode=1777",
        "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=256m,mode=1777",
        "-e", "HOME=/scratch/home", "-e", "ANDROID_USER_HOME=/scratch/home/.android",
        "-e", "ANDROID_HOME=/sdk", "-e", "GRADLE_RO_DEP_CACHE=/deps",
        "--mount", f"type=bind,src={workspace},dst=/source,readonly",
        "--mount", f"type=bind,src={toolkit / 'sdk'},dst=/sdk,readonly",
        "--mount", f"type=bind,src={toolkit / 'dependency-seed/cache/caches/modules-2'},dst=/deps/modules-2,readonly",
    ]
    if export is not None:
        command.extend(["--mount", f"type=bind,src={export},dst=/export"])
    script = r"""
set -eu
umask 077
mkdir /scratch/project /scratch/home
for entry in /source/* /source/.[!.]*; do
    [ -e "$entry" ] || [ -L "$entry" ] || continue
    case "${entry##*/}" in .git|.reckon|.gradle) continue;; esac
    cp -RP -- "$entry" /scratch/project/
done
cd /scratch/project
status=0
timeout --kill-after=4s "$2" /opt/gradle/gradle-8.10.2/bin/gradle "$1" --offline --no-daemon --console=plain \
    --max-workers=2 -g /scratch/gradle -Dorg.gradle.jvmargs=-Xmx1450m \
    -Pandroid.aapt2FromMavenOverride=/sdk/build-tools/34.0.0/aapt2 > /scratch/build.log 2>&1 || status=$?
if [ "$status" -ne 0 ]; then
    # Compiler warnings and Gradle's footer can push the actual error out of the tail.
    awk '/\[ERROR\]| error:|^error:|^[[:space:]]*(Caused by:|[[:alnum:].$]+Exception:)/ && n++ < 24 {
        print substr($0, 1, 240)
    }' /scratch/build.log
fi
tail -c 6000 /scratch/build.log
[ "$status" -eq 0 ] || exit "$status"
case "$1" in
    :html:dist)
        [ -f html/build/dist/index.html ] || { echo 'Gradle did not produce html/build/dist/index.html'; exit 3; }
        [ ! -d /export ] || cp -RP -- html/build/dist/. /export/ ;;
    :android:assembleDebug)
        set -- android/build/outputs/apk/debug/*.apk
        [ "$#" -eq 1 ] && [ -f "$1" ] || { echo 'Expected a single debug APK'; exit 3; }
        jar tf "$1" > /scratch/apk-entries.txt
        for abi in arm64-v8a x86_64; do
            grep -Fxq "lib/$abi/libgdx.so" /scratch/apk-entries.txt || {
                echo "APK lacks lib/$abi/libgdx.so"; exit 3;
            }
        done
        [ ! -d /export ] || cp -- "$1" /export/ ;;
esac
"""
    command.extend(["--entrypoint", "/bin/sh", IMAGE, "-c", script, "reckon-build-check",
                    TARGETS[target], f"{deadline - 10}s"])
    with log.open("xb") as output:
        try:
            code = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=output, stderr=output,
                                  timeout=deadline, check=False).returncode
        except subprocess.TimeoutExpired:
            subprocess.run(["docker", "rm", "-f", name], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=10, check=False)
            output.write(b"\nBuild sandbox timed out.\n")
            code = 124
    with log.open("rb") as output:
        output.seek(max(0, log.stat().st_size - OUTPUT_BYTES))
        tail = output.read().decode("utf-8", errors="replace")
    return {"target": target, "exitCode": code, "output": tail}


@contextmanager
def build_socket(workspace, toolkit, evidence):
    # The build container sees neither this socket nor the provider pipe.
    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            self.connection.settimeout(4)
            try:
                name = self.rfile.readline(32).decode("ascii").strip()
                if name not in TARGETS or self.server.builds >= MAX_BUILDS:
                    result = {"exitCode": 2, "output": "Invalid target or build quota exhausted"}
                else:
                    self.server.builds += 1
                    log = evidence / f"build-{self.server.builds:02d}-{name}.log"
                    result = run_build(workspace, toolkit, name, log)
                    with log.with_suffix(".json").open("x", encoding="utf-8") as receipt:
                        json.dump({"target": name, "exitCode": result["exitCode"]}, receipt)
            except (OSError, UnicodeError, subprocess.SubprocessError) as error:
                result = {"exitCode": 125, "output": str(error)}
            self.connection.settimeout(4)
            try:
                self.wfile.write(json.dumps(result).encode() + b"\n")
            except OSError:
                pass

    with tempfile.TemporaryDirectory(prefix="reckon-build-") as directory:
        socket_path = Path(directory) / "check.sock"
        with socketserver.UnixStreamServer(str(socket_path), Handler) as server:
            socket_path.chmod(0o600)
            server.builds = 0
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                yield socket_path
            finally:
                server.shutdown()
                thread.join()
