# Local Form

A local image-to-3D workshop tested on this PC's GTX 1660 SUPER. It has two engines: **TripoSR** for quick prototypes and **TripoSG** for cleaner, more detailed untextured shapes. No paid generation service is called. Images, model weights, generated files and the isolated Python environment stay on this PC; large files live in `D:\DevData\Local3D`.

Open **Start Local 3D.cmd**, then visit http://127.0.0.1:7865. Both engines are installed on this PC. For a fresh installation, run `Setup-Local-3D.ps1`, followed by `Setup-Detailed-Engine.ps1` for TripoSG. Initial downloads require internet; once all weights are prepared, generation and the viewer can run offline. The app listens on localhost only and processes one job at a time. Closing the browser does not stop a generation.

During generation, the progress panel shows actual reconstruction steps and mesh-sampling updates, elapsed time, queue position and a worker heartbeat. The overall percentage weights the stages and is labelled as an estimate; it is not a time-to-finish guarantee. The parent checks the worker every two seconds, including when it is not printing output. The panel warns if its heartbeat is stale or the app connection is lost. It reaches 100% only after a successful worker exit and saved exports. Repeated identical submissions reuse an already queued/running job instead of adding another copy.

TripoSG does **not** generate colour textures. Its Colour button is disabled for untextured output, and neutral non-metallic clay lighting shows the geometry. The default camera accounts for the different front orientations of the two engines.

## Printing workflow

1. Upload a clear image of a whole object. Three-quarter views reveal more geometry. Use a transparent PNG if automatic background removal cuts off fine features.
2. Choose TripoSG for the best tested shape quality. Its first test took **26 minutes** at 30 steps and a 256-cubed extraction grid. Choose TripoSR for quick trials (11–19 seconds in these tests, plus process startup). TripoSR's Draft/Standard/Fine settings change mesh sampling, not learned detail. Only Standard geometry is enabled for TripoSG.
3. Set the longest dimension in millimetres. Leave “keep only the largest piece” off unless you intend to discard detached parts.
4. Inspect the **clay** view from front, rear and underneath. Colour can make poor geometry look convincing.
5. If a result has tiny disconnected fragments, use **Save a copy with only the main piece**. This takes seconds and retains the original. It can also remove intended separate parts, so inspect the copy.
6. Download STL, open it in your slicer, verify dimensions and orientation, inspect layer previews, thickness, small islands and support requirements. A watertight mesh is only one printability check. No physical print has been validated by this software.

STL/OBJ coordinates use millimetres; GLB uses metres. The model is placed at Z=0 but its inferred orientation may need rotating in the slicer. TripoSR's GLB and OBJ carry vertex colours, not baked texture maps. TripoSG is untextured; STL has geometry only. Validation removes degenerate/duplicate faces from TripoSG output. Basic hole filling and normal repair are applied; the app does not silently voxel-remesh or invent structural supports. Every original image and job log is retained on D:.

## Limitations

TripoSR is a lightweight 2024 reconstruction model; its clay previews showed soft/rippled surfaces. TripoSG produced a visibly cleaner stylised fox in the first test, but only that subject has been quality-tested with the detailed engine. Thin legs, fingers, cavities, text, complex figures and hidden surfaces may be wrong. This is not a promise of Meshy-level quality across subjects. Mechanical accuracy cannot be recovered from one photograph. Mesh reports measure closure, winding, volume, disconnected pieces, dimensions, wall time and peak **PyTorch allocated** GPU memory; they do not measure total graphics memory or minimum wall thickness. See [RESULTS.md](RESULTS.md).

Stable Fast 3D is not installed or tested: its official weights require Hugging Face access approval and Windows support is experimental. No UI switch claims that an unavailable model works. Sources: [TripoSR](https://github.com/VAST-AI-Research/TripoSR), [Stable Fast 3D](https://github.com/Stability-AI/stable-fast-3d).

## Files and verification

- Source and launcher: this directory.
- Dependencies: `D:\DevData\Local3D\venv`.
- TripoSR upstream: `D:\DevData\Local3D\vendor\TripoSR`, commit `107cefdc244c39106fa830359024f6a2f1c78871`.
- TripoSG upstream: `D:\DevData\Local3D\vendor\TripoSG`, commit `fc5c40990181e2a756c4e0b1c2f4d6b5202faf8c`.
- TripoSG dependencies are isolated in `D:\DevData\Local3D\sg-packages`, sharing the tested PyTorch runtime. Its adapter offloads models between stages, chunks VAE queries, and uses scikit-image CPU marching cubes instead of the compiled DiffDMC decoder. The first test used less VRAM than the official 8 GB requirement but was much slower.
- Models and caches: `D:\DevData\Local3D\models` and `cache`.
- Saved jobs, STL/OBJ/GLB, reports, original inputs and generation logs: `D:\DevData\Local3D\outputs`.
- Server diagnostics: `D:\DevData\Local3D\server-error.log`.
- API checks: `D:\DevData\Local3D\venv\Scripts\python.exe -m unittest test_app.py` from this directory.

TripoSR and TripoSG source/model releases use MIT licences. The viewer vendors Three.js (MIT) with its licence. Background removal uses rembg/U2Net. Sources: [TripoSR](https://github.com/VAST-AI-Research/TripoSR), [TripoSG](https://github.com/VAST-AI-Research/TripoSG), [TripoSG model card](https://huggingface.co/VAST-AI/TripoSG).
