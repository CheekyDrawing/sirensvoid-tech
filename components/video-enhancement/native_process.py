"""Run a native worker tool with diagnostics isolated from PowerShell stderr."""
import argparse
import json
import subprocess
from pathlib import Path


def execute(command, log_prefix, timeout):
    prefix = Path(log_prefix).resolve()
    prefix.parent.mkdir(parents=True, exist_ok=True)
    stdout = prefix.with_suffix(".stdout.log")
    stderr = prefix.with_suffix(".stderr.log")
    error = None
    try:
        with stdout.open("wb") as out, stderr.open("wb") as err:
            process = subprocess.run(command, stdout=out, stderr=err, timeout=timeout, check=False)
        code = process.returncode
    except subprocess.TimeoutExpired:
        code, error = 124, "native-tool-timeout"
    except OSError as exception:
        code, error = 127, type(exception).__name__
    result = {"ok": code == 0, "exitCode": code, "stdoutLog": str(stdout), "stderrLog": str(stderr)}
    if code:
        result["error"] = error or "native-tool-failed"
        result["stderrTail"] = stderr.read_bytes()[-2048:].decode("utf-8", errors="replace") if stderr.exists() else ""
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--log-prefix", required=True)
    parser.add_argument("--timeout", type=int, default=7200)
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        parser.error("A native command is required")
    report = execute(command, args.log_prefix, args.timeout)
    print(json.dumps(report))
    raise SystemExit(0 if report["ok"] else 1)
