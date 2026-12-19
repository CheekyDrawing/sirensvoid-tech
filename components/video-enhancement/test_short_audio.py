import os
import sys
from pathlib import Path
import subprocess
import tempfile
import unittest

import cv2
from enhance_chunked import enhance, probe

class AudioTimingTest(unittest.TestCase):
    def test_short_audio_does_not_truncate_enhanced_video(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent, prefix='fixture-') as directory:
            root = Path(directory)
            source, output = root/'source.mp4', root/'output.mp4'
            subprocess.run(['ffmpeg','-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=96x54:rate=30:duration=2.4',
                '-f','lavfi','-i','sine=frequency=440:duration=0.6','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac',str(source)], check=True, timeout=30)
            def upscale(frames, enhanced, scale):
                for file in frames.glob('*.png'):
                    cv2.imwrite(str(enhanced/file.name), cv2.resize(cv2.imread(str(file)), None, fx=scale, fy=scale))
            report = enhance(source, output, 'anime', root, batch_size=17, upscale=upscale, force_cpu=True)
            video, duration = probe(output)
            self.assertTrue(report['ok'])
            self.assertEqual(int(video['nb_frames']), 72)
            self.assertAlmostEqual(float(video['duration']), 2.4, places=3)

    def test_silent_video_retains_all_frames(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent, prefix='fixture-') as directory:
            root = Path(directory)
            source, output = root/'source.mp4', root/'output.mp4'
            subprocess.run(['ffmpeg','-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=96x54:rate=30000/1001:duration=2.4',
                '-an','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',str(source)], check=True, timeout=30)
            def upscale(frames, enhanced, scale):
                for file in frames.glob('*.png'):
                    cv2.imwrite(str(enhanced/file.name), cv2.resize(cv2.imread(str(file)), None, fx=scale, fy=scale))
            report = enhance(source, output, 'anime', root, batch_size=17, upscale=upscale, force_cpu=True)
            before, before_duration = probe(source)
            after, after_duration = probe(output)
            self.assertTrue(report['ok'])
            self.assertEqual(after['nb_frames'], before['nb_frames'])
            self.assertAlmostEqual(float(after['duration']), float(before['duration']), places=3)

if __name__ == '__main__': unittest.main()
