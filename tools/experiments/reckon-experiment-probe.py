"""Offline acceptance of the operator workflow. Run in the server sandbox."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "tools/experiments/reckon-experiment.mjs"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def test_workflow(work, executable):
    def command(action, *args, error=None):
        run = subprocess.run(
            ["node", executable, action, store, *map(str, args)],
            capture_output=True, text=True, timeout=30,
        )
        if error:
            assert run.returncode == 1 and error in run.stderr, (action, error, run.returncode, run.stderr)
            return None
        assert run.returncode == 0, (action, run.stderr)
        return json.loads(run.stdout)

    def write(filename, data):
        file = work / filename
        file.write_text(json.dumps(data), encoding="utf-8")
        return file

    def git(repo, *args):
        return subprocess.check_output(["git", "-C", repo, *args], text=True, timeout=10).strip()

    def source(name, text):
        repo = work / name
        repo.mkdir()
        git(repo, "init", "-q", "--template=")
        (repo / "source.txt").write_text(text, encoding="utf-8")
        git(repo, "add", ".")
        git(repo, "-c", "user.name=Experiment", "-c", "user.email=offline@invalid", "commit", "-qm", "Source")
        return repo

    store = work / "evidence"
    first = source("candidate", "first task")
    second = source("independent", "second task")
    engine_a = write("engine-a.json", {"revision": "baseline"})
    engine_b = write("engine-b.json", {"revision": "fix"})
    plan = write("plan.json", {
        "request": "Check one file",
        "decisions": ["Keep the existing file"],
        "authority": {"write": False, "outbound": False, "paths": ["source.txt"]},
        "configuration": {"model": "offline-fixture", "effort": "off", "language": "en", "environment": "container-a"},
        "acceptance": [{"id": "AC1", "expect": "Match the expected text", "method": "Read file bytes"}],
        "context": [
            {"source": "brief", "sha256": digest(b"Check one file"), "delivery": "verbatim", "note": "operator"},
            {"source": "old-log", "sha256": digest(b"old log"), "delivery": "omitted", "note": "not provided"},
        ],
    })
    second_plan = write("independent.json", {**json.loads(plan.read_text()), "request": "Independently inspect a second task"})
    no_hints = write("no-hints.json", {"hints": []})
    hints = write("hints.json", {"hints": ["State the reproduced symptom"]})
    fix = write("fix.json", {"hints": [], "correction": "Fix the generic missing outcome receipt"})
    command("init", 100)
    (first / "untracked").write_text("dirty")
    command("capture", "original", first, plan, engine_a, error="Checkpoint requires a clean candidate")
    (first / "untracked").unlink()
    cp = command("capture", "original", first, plan, engine_a)
    command("capture", "independent", second, second_plan, engine_a)
    command("restore", "original", first / "child", engine_a, error="outside evidence and original source")
    original_file = store / "original" / "source.bundle"
    original = original_file.read_bytes()
    original_file.write_bytes(original + b"changed")
    command("restore", "original", work / "bad-copy", engine_a, error="Checkpoint material changed")
    assert not (work / "bad-copy").exists()
    original_file.write_bytes(original)
    shutil.rmtree(first)
    replay = work / "replay"
    restored = command("restore", "original", replay, engine_b)
    assert git(replay, "rev-parse", "HEAD") == cp["commit"] == restored["commit"]
    assert not git(replay, "remote")
    assert (replay / "source.txt").read_text() == "first task"
    assert restored["plan"]["context"][1]["delivery"] == "omitted"
    assert restored["planSha256"] == digest(plan.read_bytes())
    assert restored["chosenEngineSha256"] != restored["engineSha256"]
    command("restore", "original", replay, engine_a, error="already exists")
    command("reserve", "bad-phase", "original", "autonomous", engine_a, 0, hints, error="Attempt phase")
    command("reserve", "bad-fix", "original", "corrected", engine_a, 0, fix, error="Attempt phase")
    command("reserve", "first", "original", "autonomous", engine_a, 60, no_hints)
    command("reserve", "concurrent", "original", "autonomous", engine_a, 1, no_hints, error="needs settlement")
    command("capture", "too-soon", replay, plan, engine_a, error="needs settlement")
    first_report = write("first-report.json", {"engineStatus": "done", "costMicros": 40})
    command("settle", "first", first_report)
    command("settle", "first", first_report, error="already settled")
    command("reserve", "too-much", "independent", "autonomous", engine_a, 61, no_hints, error="spend cap exceeded")
    command("reserve", "coached", "original", "assisted", engine_a, 20, hints)
    command("settle", "coached", write("unknown.json", {"engineStatus": "interrupted", "costMicros": None}))
    command("reserve", "unknown-block", "independent", "autonomous", engine_a, 1, no_hints, error="Campaign cost is unknown")
    command("reserve", "corrected", "original", "corrected", engine_b, 0, fix)
    command("settle", "corrected", write("offline.json", {"engineStatus": "done", "costMicros": 0}))
    command("reserve", "holdout", "independent", "corrected", engine_b, 0, fix)
    command("settle", "holdout", write("holdout.json", {"engineStatus": "not-run", "costMicros": 0}))
    evidence = write("evidence.json", {"observed": "mismatch"})
    method = write("method.json", {"method": "Compare bytes", "version": 1})
    output = write("output.json", {"result": "actual"})
    receipt = command("assess", "first", "AC1", output, method, evidence, "failed")
    assert command("lookup", "first", "AC1", output, method) == receipt
    assert command("lookup", "corrected", "AC1", output, method)["status"] == "not-verified"
    changed = write("changed.json", {"result": "changed"})
    assert command("lookup", "first", "AC1", changed, method)["status"] == "not-verified", "stale result receipt"
    assert command("lookup", "first", "AC1", output, changed)["status"] == "not-verified"
    (store / ("proof-" + receipt["proofId"])).write_bytes(b"changed proof")
    assert command("lookup", "first", "AC1", output, method)["status"] == "not-verified"
    status = command("status")
    assert status["attempts"]["first"]["result"]["engineStatus"] == "done"
    assert status["attempts"]["first"]["assessments"][0]["status"] == "failed"
    assert status["budget"]["spentMicros"] == 40 and status["budget"]["unknown"]


def main():
    controls = [
        ("checkpoint integrity",
         'fileHash(bundle) === entry.bundleSha256 && sha(planBytes) === entry.planSha256',
         'sha(planBytes) === entry.planSha256', 'Checkpoint material changed'),
        ("budget continuity",
         'requireValue(!allowance || !accounting.unknown, "Campaign cost is unknown");',
         '', 'Campaign cost is unknown'),
        ("verification freshness",
         'row.resultSha256 === resultSha256 && row.methodSha256 === methodSha256',
         'row.methodSha256 === methodSha256', 'stale result receipt'),
    ]
    with tempfile.TemporaryDirectory(prefix="reckon-experiment-probe-") as scratch:
        scratch = Path(scratch)
        baseline = scratch / "baseline"
        baseline.mkdir()
        test_workflow(baseline, SCRIPT)
        print("GREEN: operator workflow on two independent Git inputs", flush=True)
        # Keep relative imports working without modifying the verified source tree.
        mutation_dir = scratch / "tools" / "experiments"
        mutation_dir.mkdir(parents=True)
        (scratch / "core").symlink_to(ROOT / "core", target_is_directory=True)
        source = SCRIPT.read_text(encoding="utf-8")
        for index, (label, old, new, expected) in enumerate(controls):
            assert source.count(old) == 1
            mutant = mutation_dir / f"control-{index}.mjs"
            mutant.write_text(source.replace(old, new), encoding="utf-8")
            work = scratch / f"fixture-{index}"
            work.mkdir()
            try:
                test_workflow(work, mutant)
            except AssertionError as failure:
                assert expected in str(failure), (label, failure)
                print(f"RED: {label}", flush=True)
            else:
                raise AssertionError(f"Mutation survived: {label}")
        restored = scratch / "restored"
        restored.mkdir()
        test_workflow(restored, SCRIPT)
        print("GREEN: original source restored", flush=True)


if __name__ == "__main__":
    main()
