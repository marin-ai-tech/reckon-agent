"""Bounded DeepSeek bridge for Arcade refinement and file authoring."""
import base64
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import time
from contextlib import nullcontext
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from reckon_platform_build import CLIENT, TARGETS, allowed_build_call, build_socket


LIMIT = 4 * 1024 * 1024
DEFAULT_RESERVATION_MICROS = 350000
MAX_AUTHOR_DISPATCH_MICROS = 320000
AUTHOR_RESERVATION_MICROS = 650000
# Published peak DeepSeek Flash rates. Use the higher input rate for all input.
INPUT_RATE = 0.30
OUTPUT_RATE = 1.20
ENDPOINT = "https://api.deepseek.com/chat/completions"
FLASH_MODELS = {"deepseek-flash", "deepseek-v4-flash"}
FILE_TOOLS = {"read_file", "list_directory", "search_text", "write_file", "edit_file", "apply_patch", "update_plan", "finish"}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def save(folder, name, value):
    with (folder / name).open("x", encoding="utf-8") as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())


def request_body(body, author, output_tokens, builds=False):
    if (not isinstance(body, dict) or body.get("model") not in FLASH_MODELS or body.get("stream") is not True
            or body.get("stream_options") not in (None, {"include_usage": True})):
        raise ValueError("unexpected provider request")
    if not author and any(key in body for key in ("tools", "functions", "tool_choice")):
        raise ValueError("refine cannot call provider tools")
    messages = body.get("messages")
    if not isinstance(messages, list):
        raise ValueError("expected a message list")
    if not author and (len(messages) != 2
            or [item.get("role") for item in messages] != ["system", "user"]
            or not all(isinstance(item.get("content"), str) for item in messages)):
        raise ValueError("refine expects two text messages")
    if author:
        if "functions" in body:
            raise ValueError("unexpected legacy functions")
        valid_tools = FILE_TOOLS | {"run_command"} if builds else FILE_TOOLS
        if "tools" in body:
            body["tools"] = [item for item in body["tools"]
                             if item.get("type") == "function" and item.get("function", {}).get("name") in valid_tools]
            for item in body["tools"]:
                if item["function"]["name"] == "run_command":
                    item["function"] = {
                        "name": "run_command",
                        "description": "Run an approved offline Gradle check in a separate container. Only reckon-build-check with one target is available. Set timeout_ms to 295000 for web or 175000 otherwise. Returns exit code and diagnostics.",
                        "parameters": {
                            "type": "object",
                            "properties": {
                                "command": {"type": "string", "enum": [CLIENT]},
                                "argv": {"type": "array", "items": {"type": "string", "enum": list(TARGETS)},
                                         "minItems": 1, "maxItems": 1},
                                "timeout_ms": {"type": "integer", "enum": [175000, 295000]},
                            },
                            "required": ["command", "argv", "timeout_ms"],
                            "additionalProperties": False,
                        },
                    }
        tool_choice = body.get("tool_choice")
        selected_tool = tool_choice.get("function", {}).get("name") if isinstance(tool_choice, dict) else None
        advertised = {item["function"]["name"] for item in body.get("tools", [])}
        if (tool_choice not in (None, "auto", "none", "required")
                and not (isinstance(tool_choice, dict) and tool_choice.get("type") == "function"
                         and selected_tool in advertised)):
            raise ValueError("explicit tool selection outside authoring policy")
    body["max_tokens"] = output_tokens
    encoded = json.dumps(body, ensure_ascii=False).encode()
    request_limit = 2 * 1024 * 1024 if author else 128 * 1024
    if len(encoded) > request_limit:
        raise ValueError("provider request exceeds the size limit for this phase")
    return encoded


def verify_authoring_calls(payload, builds=False):
    calls = {}
    lines = payload.splitlines()
    records = {}
    for index, line in enumerate(lines):
        if not line.startswith(b"data:") or line[5:].strip() == b"[DONE]":
            continue
        record = records[index] = json.loads(line[5:])
        for choice in record.get("choices", []):
            for call in choice.get("delta", {}).get("tool_calls", []):
                if "function" in call:
                    key = (choice.get("index", 0), call["index"])
                    calls.setdefault(key, []).append((index, call["function"]))
    modified = set()
    for fragments in calls.values():
        name = "".join(f.get("name", "") for _, f in fragments)
        args = "".join(f.get("arguments", "") for _, f in fragments)
        if name == "run_command" and builds:
            try:
                params = json.loads(args or "{}")
            except ValueError:
                params = None
            if not allowed_build_call(params):
                # Return a real tool refusal without executing any portion of the request.
                refusal = json.dumps({"command": CLIENT, "argv": ["refused"], "timeout_ms": 175000})
                for line, function in fragments:
                    function.pop("arguments", None)
                    modified.add(line)
                fragments[0][1]["arguments"] = refusal
            continue
        if name not in FILE_TOOLS:
            raise ValueError(f"Refused tool outside file authoring: {name}")
        params = json.loads(args or "{}")
        if not isinstance(params, dict) or any(key in params for key in ("content_command", "new_string_command", "command", "argv")):
            raise ValueError("Refused command-bearing tool arguments")
    if not modified:
        return payload
    for index in modified:
        lines[index] = b"data: " + json.dumps(records[index], ensure_ascii=False).encode()
    return b"\n".join(lines) + b"\n"


def observed_cost(payload, output_tokens):
    usage = None
    done = False
    for line in payload.splitlines():
        if not line.startswith(b"data:"):
            continue
        data = line[5:].strip()
        if data == b"[DONE]":
            done = True
        else:
            try:
                candidate = json.loads(data).get("usage")
            except (ValueError, AttributeError):
                return None, None
            if candidate:
                usage = candidate
    if not done or not isinstance(usage, dict):
        return None, None
    counts = [usage.get(key) for key in ("prompt_tokens", "completion_tokens")]
    if not all(type(count) is int and 0 <= count <= ceiling for count, ceiling in zip(counts, (1_000_000, output_tokens))):
        return None, None
    # Integral microdollars rounded upward to avoid a floating-point undercount.
    micros = (counts[0] * 30 + counts[1] * 120 + 99) // 100
    return dict(zip(("prompt_tokens", "completion_tokens"), counts)), micros


def upstream(body, key, offline, dispatch, author, builds=False):
    if offline:
        if author:
            name = "write_file" if dispatch == 1 else "finish"
            args = {"path": "fixture-only.txt", "content": "checked offline\n"} if dispatch == 1 else {"summary": "The offline file probe ran."}
            if builds and dispatch == 1:
                name = "run_command"
                args = {"command": CLIENT, "argv": ["core"], "timeout_ms": 175000}
                if os.environ.get("PROBE_BAD_BUILD_FIXTURE") == "1":
                    args = {"command": "git log --oneline -20"}
            call = {"index": 0, "id": f"fixture-{dispatch}", "type": "function",
                    "function": {"name": name, "arguments": json.dumps(args)}}
            fixture = {"choices": [{"delta": {"tool_calls": [call]}, "finish_reason": "tool_calls"}],
                       "usage": {"prompt_tokens": 100, "completion_tokens": 100, "total_tokens": 200}}
            return 200, "text/event-stream", (f"data: {json.dumps(fixture)}\n\ndata: [DONE]\n\n").encode()
        card = {
            "title": "Подготовить карточку первого этапа",
            "kind": "feature",
            "risk": "low",
            "context": "Локальная техническая проверка потока",
            "what_to_do": ["Описать первый вылет и требования к сборкам Web и Android"],
            "acceptance": [{"text": "Карточка описывает первый вылет", "verification": "response",
                            "expected": "Указаны Web и Android"}],
            "result_type": "response",
            "checks": [], "negative_cases": ["Файлы проекта не меняются"], "known_traps": [],
            "allowed_paths": [], "forbidden_paths": [], "assumptions": [],
        }
        content = json.dumps({"card": card, "questions": []}, ensure_ascii=False)
        if dispatch == 1 and os.environ.get("PROBE_INVALID_FIXTURE") == "1":
            content = "{}"
        fixture = {"choices": [{"delta": {"content": content}, "finish_reason": "stop"}],
                   "usage": {"prompt_tokens": 100, "completion_tokens": 100, "total_tokens": 200}}
        return 200, "text/event-stream", (f"data: {json.dumps(fixture)}\n\ndata: [DONE]\n\n").encode()
    request = Request(ENDPOINT, data=body, method="POST", headers={
        "Content-Type": "application/json", "Authorization": f"Bearer {key}",
    })
    opener = build_opener(ProxyHandler({}), NoRedirect())
    try:
        response = opener.open(request, timeout=45)
    except HTTPError as error:
        response = error
    with response:
        return response.status, response.headers.get_content_type(), response.read(LIMIT + 1)


def main():
    mode, engine, workspace, task, pipe, output, *answers = sys.argv[1:]
    if mode not in ("offline", "live", "author-offline", "author-live", "build-offline", "build-live"):
        raise ValueError("expected refine, author or build mode")
    offline = mode.endswith("offline")
    builds = mode.startswith("build-")
    author = builds or mode.startswith("author-")
    max_requests = int(os.environ.get("PROBE_MAX_REQUESTS", "1"))
    if max_requests not in (range(2, 41) if author else (1, 2)):
        raise ValueError("invalid request allowance")
    reservation = AUTHOR_RESERVATION_MICROS if author else DEFAULT_RESERVATION_MICROS if max_requests == 1 else 650000
    if author:
        reservation = int(os.environ.get("PROBE_AUTHOR_RESERVATION_MICROS", reservation))
        if not MAX_AUTHOR_DISPATCH_MICROS <= reservation <= AUTHOR_RESERVATION_MICROS:
            raise ValueError("invalid authoring reservation")
    output_tokens = 16000 if author else 4096
    evidence = Path(output)
    evidence.mkdir(mode=0o700)
    key = "" if offline else sys.stdin.readline(2049).strip()
    if not offline and not (10 <= len(key) <= 2048 and key.isascii() and not any(c.isspace() for c in key)):
        raise ValueError("No usable provider credential received")
    command = [
        "docker", "run", "--rm", "--init", "-i", "--network", "none", "--read-only", "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges", "--pids-limit", "128", "--cpus", "1", "--memory", "768m",
        "--tmpfs", "/tmp:rw,nosuid,nodev", "--user", f"{os.getuid()}:{os.getgid()}",
        "-e", "HOME=/tmp", "-e", "RECKON_API_KEY=fixture-credential-for-pipe-only",
        "-e", f"RECKON_MAX_USD={reservation / 1_000_000}", "-e", f"PROBE_MAX_REQUESTS={max_requests}",
        "-e", "RECKON_LANGUAGE=ru", "-e", "RECKON_BASE_URL=https://api.deepseek.com",
        "--mount", f"type=bind,src={engine},dst=/engine,readonly",
        "--mount", f"type=bind,src={workspace},dst=/workspace" + ("" if author else ",readonly"),
        "--mount", f"type=bind,src={task},dst=" + ("/task.json" if author else "/task.md") + ",readonly",
        "--mount", f"type=bind,src={pipe},dst=/pipe.mjs,readonly",
        "--workdir", "/workspace", "--entrypoint", "timeout", "reckon-build:node24-jdk17-v1",
        "1300s" if builds else "540s" if author else "115s", "node", "--import", "/pipe.mjs", "/engine/scripts/reckon-companion.mjs",
        "refine", "--cwd", "/workspace", "--task-file", "/task.md", "--model", "flash", "--effort", "low", "--json",
    ]
    if author:
        if builds:
            controls, toolkit = answers
            socket_context = build_socket(Path(workspace), Path(toolkit), evidence)
        else:
            controls, = answers
        assets = []
        for name in ("TASK.md", "assets", "licenses"):
            assets.extend(["--mount", f"type=bind,src={Path(workspace) / name},dst=/workspace/{name},readonly"])
        assets.extend(["--mount", f"type=bind,src={controls},dst=/control,readonly"])
        index = command.index("--workdir")
        command[index:index] = assets
        index = command.index("/engine/scripts/reckon-companion.mjs")
        command[index:] = ["--import", "/control/reckon-linux-command-probe-adapter.mjs", "/control/reckon-author-stage.mjs"]
    elif answers:
        answer_file, = answers
        command[command.index("--workdir"):command.index("--workdir")] = [
            "--mount", f"type=bind,src={answer_file},dst=/answers.json,readonly",
        ]
        command.extend(["--answers-file", "/answers.json"])
    receipt = {"mode": mode, "estimatedCeilingMicros": reservation, "paidDispatches": 0, "costMicros": 0, "responses": []}
    with (evidence / "engine.stderr").open("xb") as stderr, (socket_context if builds else nullcontext()) as socket_path:
        if builds:
            index = command.index("--workdir")
            command[index:index] = [
                "-e", "PROBE_ALLOW_BUILD=1",
                "--mount", f"type=bind,src={socket_path},dst=/build-check.sock,readonly",
            ]
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=stderr) as child:
            try:
                dispatched = 0
                while True:
                    if not select.select([child.stdout], [], [], 305 if builds else 45 if author else 25)[0]:
                        raise RuntimeError("No refine protocol response")
                    event = json.loads(child.stdout.readline(LIMIT))
                    if event.get("kind") != "provider-request":
                        result = event
                        break
                    if dispatched >= max_requests or receipt["costMicros"] is None or (
                        author and receipt["costMicros"] + MAX_AUTHOR_DISPATCH_MICROS > reservation
                    ):
                        child.stdin.write(b'{"refusal":"Local refine dispatch allowance exhausted"}\n')
                        child.stdin.flush()
                        continue
                    dispatched += 1
                    encoded = request_body(event["body"], author, output_tokens, builds)
                    prior_cost = receipt["costMicros"]
                    if not offline:
                        # Persist the conservative accounting boundary before going online.
                        save(evidence, f"dispatch-{dispatched}.json", {
                            "at": time.time(), "endpoint": ENDPOINT, "model": event["body"]["model"],
                            "requestBytes": len(encoded), "capMicros": reservation, "priorCostMicros": prior_cost,
                        })
                        receipt.update(paidDispatches=dispatched, costMicros=None)
                    status, content_type, payload = upstream(encoded, key, offline, dispatched, author, builds)
                    if len(payload) > LIMIT:
                        raise ValueError("Provider body exceeded the response limit")
                    usage = None
                    cost = None
                    if not offline and status == 200:
                        usage, cost = observed_cost(payload, output_tokens)
                    elif offline or status in (400, 401, 402, 403, 404, 422, 429):
                        cost = 0
                    receipt["costMicros"] = prior_cost + cost if cost is not None else None
                    receipt["responses"].append({"status": status, "usage": usage, "costMicros": cost})
                    if not offline and receipt["costMicros"] is not None and receipt["costMicros"] > reservation:
                        raise RuntimeError("Provider usage exceeded reserved spend")
                    if not offline and status == 200:
                        # The receipt alone cannot explain a rejected card. Keep bounded output in the operator area.
                        (evidence / f"response-{dispatched}.sse").write_bytes(payload.replace(key.encode(), b"[redacted]"))
                    if author and status == 200:
                        payload = verify_authoring_calls(payload, builds)
                    reply = {"status": status, "contentType": content_type, "body": base64.b64encode(payload).decode()}
                    child.stdin.write(json.dumps(reply).encode() + b"\n")
                    child.stdin.flush()
                child.stdin.close()
                receipt["authoringStatus" if author else "refineStatus"] = result.get("status")
                receipt["engineExit"] = child.wait(timeout=12)
                save(evidence, "author.json" if author else "refine.json", result)
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait(timeout=5)
                save(evidence, "receipt.json", receipt)
                print(json.dumps(receipt), flush=True)


if __name__ == "__main__":
    main()
