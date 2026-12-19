"""Compare a delivery master against its source at the source resolution."""
import argparse
import json
import subprocess
import tempfile
from pathlib import Path


def probe(path):
    result = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)], capture_output=True, text=True, check=True, timeout=60)
    info = json.loads(result.stdout)
    return next(s for s in info["streams"] if s["codec_type"] == "video"), float(info["format"]["duration"])


def compare(source, master):
    reference, duration = probe(source)
    _, output_duration = probe(master)
    width, height = int(reference["width"]), int(reference["height"])
    with tempfile.TemporaryDirectory(prefix="vip-fidelity-") as folder:
        graph = (f"[0:v]scale={width}:{height}:flags=lanczos,setsar=1,setpts=PTS-STARTPTS[dist];"
                 "[1:v]setsar=1,setpts=PTS-STARTPTS[ref];"
                 "[dist][ref]libvmaf=log_fmt=json:log_path=report.json:n_threads=2")
        result = subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-i", str(master), "-i", str(source), "-lavfi", graph, "-an", "-f", "null", "-"], cwd=folder, capture_output=True, text=True, timeout=1800)
        if result.returncode:
            raise ValueError("Source comparison failed")
        report = json.loads((Path(folder) / "report.json").read_text())
    score = float(report["pooled_metrics"]["vmaf"]["mean"])
    failures = []
    if score < 90:
        failures.append("source-preservation-vmaf-below-90")
    if abs(output_duration - duration) > .25:
        failures.append("source-duration-drift")
    return {"ok": not failures, "vmafAtSourceResolution": round(score, 3), "referenceWidth": width, "referenceHeight": height, "durationDifference": round(output_duration-duration, 4), "failures": failures}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("master", type=Path)
    args = parser.parse_args()
    try:
        report = compare(args.source.resolve(), args.master.resolve())
    except (OSError, ValueError, KeyError, StopIteration, subprocess.SubprocessError) as error:
        report = {"ok": False, "failures": [type(error).__name__ + ": " + str(error)[:160]]}
    audit=args.master.resolve().with_name(args.master.name+'.fidelity.json')
    audit.write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps(report))
    raise SystemExit(0 if report["ok"] else 2)
