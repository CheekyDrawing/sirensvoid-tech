import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import cv2
from enhance_chunked import enhance,probe

class TimingTest(unittest.TestCase):
    def test_many_chunks_have_exact_frame_timing(self):
        with tempfile.TemporaryDirectory(prefix='timing-fixture-') as directory:
            root=Path(directory);self.assertEqual(root.resolve().parent,Path(tempfile.gettempdir()).resolve())
            source=root/'source.mp4';output=root/'output.mp4'
            subprocess.run(['ffmpeg','-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=96x54:rate=60','-f','lavfi','-i','sine=frequency=440',
                '-t','17.6','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac',str(source)],check=True,timeout=30)
            def upscale(frames,enhanced,scale):
                for file in frames.glob('*.png'):
                    cv2.imwrite(str(enhanced/file.name),cv2.resize(cv2.imread(str(file)),None,fx=scale,fy=scale))
            result=enhance(source,output,'anime',root,batch_size=38,upscale=upscale,force_cpu=True)
            video,_=probe(output)
            self.assertEqual(int(video['nb_frames']),1056)
            self.assertLess(abs(float(video['duration'])-17.6),.001)
            self.assertTrue(result['ok'])

if __name__=='__main__':unittest.main()
