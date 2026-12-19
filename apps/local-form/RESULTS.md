# Local Form test results — 13 December 2026

Test machine: NVIDIA GTX 1660 SUPER, 6 GB VRAM. PyTorch 2.5.1 + CUDA 12.1. All inference ran locally; no paid generation API was used. Examples are from the official TripoSR repository.

| Engine / input | Setting | Measured generation | Peak PyTorch allocation | Geometry findings |
|---|---|---:|---:|---|
| TripoSR / fox | Draft, 128 grid | 13.32 s | 1,867 MB | 27,408 triangles, closed, 1 piece |
| TripoSR / fox | Standard, 256 grid | 19.08 s | 1,867 MB | 113,372 triangles, closed, 2 pieces |
| TripoSR / horse | Standard, 256 grid | 16.28 s | 1,867 MB | 90,210 triangles, closed, 3 pieces; visible surface rippling |
| TripoSR / robot | Draft, 128 grid | 11.09 s | 1,867 MB | 38,058 triangles, closed, 5 pieces |
| TripoSG / fox | 30 steps, 256 grid | 1,563.93 s (26.1 min) | 3,158 MB | Cleaner, sharper stylised form; original had four degenerate triangles and flat fragments |
| TripoSG / fox, main-piece copy | CPU cleanup of previous result | 3.42 s; no AI regeneration | Not measured | 326,698 triangles, closed, consistent winding, positive volume, 1 piece |

Times are measured inside inference, excluding queue delay and Python process startup. Peak allocation is **not total VRAM use**. During TripoSG reconstruction, NVIDIA-SMI showed about 4.4 GB total use including the desktop.

The original TripoSG mesh was not watertight. Removing four degenerate faces with Trimesh validation corrected closure. A separate main-piece copy omitted the tiny flat fragments while retaining the original. The adapter now performs this face validation before exporting new TripoSG generations.

The cleaned detailed fox measures **80.412 × 92.938 × 100.000 mm**. Its STL was reloaded and checked for one closed positive-volume component. GLB longest dimension was checked at 0.1 metres. STL/OBJ/GLB/report downloads returned actual file contents. The app gallery contains the original and cleaned results for comparison.

## Quality decision

The fast engine is useful for rough trials; it does not meet a high bar for detailed finished prints. TripoSG is a promising local option for stylised figurines based on the fox comparison. It retained crisp planes with much less rippling, but this is one detailed-model sample, not proof across subjects. Inspect the result from every side and in a slicer. Wall thickness, supports, mechanical accuracy and a physical print have not been validated.

## Other verification

- Six API tests passed, including input validation, local-origin protection, artifact access, and a real two-mesh cleanup test that checks scale and source preservation.
- Browser upload, quality selection, generation submission, queue/gallery updates, clay/colour previews, orbit controls, and main-piece copy were exercised.
- Opaque-image background removal passed on a white-background robot image.
- All model checkpoints were verified against published SHA-256 hashes.
- Python dependencies passed `pip check`; Python and JavaScript source checks passed.
- Stable Fast 3D was not installed or tested because its official weights require account access approval.

Saved detailed STL: `D:\DevData\Local3D\outputs\80a4982fb36e496b859ce41925d05350\model.stl`.

## Character follow-up and progress update

The user's orc character took 2,248.83 s and 2,943.03 s in two TripoSG runs (37.5 and 49.1 minutes). Both produced the same 425,728-triangle geometry with 255 components. These results do not establish finished-miniature quality: a closed surface can still have soft detail and unwanted fragments. The previous Colour preview also treated an untextured model as metallic; the viewer now uses neutral clay and explicitly disables unavailable textures.

The progress update passed nine tests, including worker heartbeats during quiet output, stage progress, preventing premature 100%, and duplicate active-submission handling. A real TripoSR run exercised the new worker and UI: visible heartbeat and stage progress advanced and ended at 100% after saved exports. That run took 94.8 seconds including startup on the then-current system load; the earlier 11–19 second results should not be treated as a guaranteed wait time.
