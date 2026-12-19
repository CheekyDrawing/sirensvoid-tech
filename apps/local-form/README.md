# Local Form: local image-to-3D workshop

Our FastAPI application and adapters for a local image-to-3D workflow, with a browser model viewer, serial job queue, progress/heartbeat reporting, and STL/OBJ/GLB exports. TripoSR and TripoSG provide the underlying reconstruction models; they are external projects, not models created by SirensVoid.

## Setup and use

The recovered setup is for Windows, Python 3.10 and an NVIDIA CUDA environment. Read the PowerShell scripts before using them. Setup downloads substantial upstream dependencies and weights; no model files are included in this repository.

1. Optionally set `LOCAL3D_HOME` to an absolute data directory on a drive with enough free space. The recovered Windows default is `D:\DevData\Local3D`.
2. Run `Setup-Local-3D.ps1` for the fast engine. `Setup-Detailed-Engine.ps1` adds the slower detailed engine.
3. Run `Start Local 3D.cmd` and use the localhost UI on port 7865. The launcher and setup scripts now honor `LOCAL3D_HOME`.

This is a recovered source distribution. Full installation from a clean machine and new GPU generation were not repeated for publication. The original README is preserved in [RECOVERY-NOTES.md](RECOVERY-NOTES.md), including its measured results, setup details and limitations. These historical measurements are not promises about another GPU or subject.

## App tests without downloading models

In a Python environment with the application's FastAPI, HTTPX, Pillow, NumPy and Trimesh dependencies installed:

```sh
python run_tests.py
```

The harness creates an isolated temporary data root and empty viewer mount, runs nine API/progress tests and removes only its fixture directory. It never starts model inference or downloads weights. Set `LOCAL3D_TEST_ROOT` if you want the fixture directory on a specific drive. It does not validate browser rendering or reconstructed geometry quality.

`benchmark.py` exercises a running local app and real models; it is not part of the fixture test suite. The bust-comparison and Blender cleanup scripts are recovered experiments with additional upstream/tool and input requirements. `prepare_bust_comparison.py` now requires an explicit `LOCAL3D_REFERENCE_JOB`; no original image or generated model is distributed.

## Models, media and licensing

Only application source, adapters and small UI assets are included. Upstream source repositories, installed packages, weights, caches, original images, generated models and run logs are excluded. See [THIRD-PARTY.md](THIRD-PARTY.md). The code can infer incorrect or missing geometry; inspect exported meshes before using them for a physical print.
