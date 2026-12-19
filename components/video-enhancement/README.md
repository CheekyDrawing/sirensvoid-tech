# Chunked video enhancement and timing

Recovered Python orchestration for bounded frame batches, enhancement, chunk encoding, audio muxing, and output validation. The original source is retained. The later November short-audio repair has been applied to its matching October function, so short audio does not truncate the video output.

The normal enhancement path expects an externally installed Real-ESRGAN NCNN Vulkan executable and models under `<root>/tools/realesrgan-ncnn-vulkan/`. They are not bundled. FFmpeg and FFprobe must be on PATH. A caller may supply `upscale(frames, enhanced, scale)` for another backend; the synthetic tests inject ordinary OpenCV resizing and force CPU encoding.

```sh
python enhance_chunked.py input.mp4 enhanced-copy.mp4 --root /your/writable/workspace --profile anime
```

Use a separate output path: the original source cannot be overwritten. Processing needs significant free space and can take a long time. The historical code has frame-rate, duration, geometry and processing-budget checks. These do not establish perceptual quality on arbitrary input. The GPU inference path and a fresh upstream installation were not tested for this release.

```sh
python -m unittest -v test_chunks test_timing test_short_audio
```

The five tests require OpenCV, FFmpeg and FFprobe and create synthetic fixtures in temporary directories. They cover preserved originals, bounded batches, 1,056-frame chunk timing, short audio and silent fractional-frame-rate video. No real media or models are included. `ASTRA_ENHANCE_STATUS_URL` can configure the optional status endpoint; no status request is made without `ASTRA_VIP_ENHANCE_STATUS_TOKEN`.

`native_process.py` writes separate stdout/stderr logs for external tools and reports timeout or process failure. `compare_vip_master.py` is an additional recovered comparison utility; it has not been validated independently in this release.
