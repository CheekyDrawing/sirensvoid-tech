import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import cv2
from enhance_chunked import enhance,probe

class ChunkTests(unittest.TestCase):
    def test_native_quality_source_is_not_ai_upscaled(self):
        with tempfile.TemporaryDirectory(prefix='native-master-test-') as directory:
            root=Path(directory);self.assertEqual(root.resolve().parent,Path(tempfile.gettempdir()).resolve())
            source=root/'source.mp4';output=root/'output.mp4'
            subprocess.run(['ffmpeg','-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=2560x1440:rate=1','-f','lavfi','-i','sine=frequency=440',
                '-t','4','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac',str(source)],check=True,timeout=30)
            result=enhance(source,output,'anime',root,force_cpu=True)
            self.assertFalse(result['aiEnhanced']);self.assertEqual(result['scale'],1)
            self.assertEqual(int(probe(output)[0]['width']),2560)
    def test_bounded_batches_preserve_frames_audio_duration_and_original(self):
        with tempfile.TemporaryDirectory(prefix='enhance-test-') as directory:
            root=Path(directory);source=root/'source.mp4';output=root/'output.mp4'
            self.assertEqual(root.resolve().parent,Path(tempfile.gettempdir()).resolve())
            subprocess.run(['ffmpeg','-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=1280x720:rate=12',
                '-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','2','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac',str(source)],check=True,timeout=30)
            before=hashlib.sha256(source.read_bytes()).hexdigest();batches=[]
            def upscale(frames,enhanced,scale):
                files=list(frames.glob('*.png'));batches.append(len(files))
                self.assertLessEqual(len(files),8)
                for file in files:
                    image=cv2.imread(str(file));cv2.imwrite(str(enhanced/file.name),cv2.resize(image,None,fx=scale,fy=scale,interpolation=cv2.INTER_LANCZOS4))
            result=enhance(source,output,'anime',root,batch_size=8,upscale=upscale,force_cpu=True)
            self.assertTrue(result['ok']);self.assertEqual(batches,[8,8,8])
            video,duration=probe(output);self.assertEqual(int(video['nb_frames']),24);self.assertEqual(int(video['width']),2560);self.assertLess(abs(duration-2),.25)
            data=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(output)]));self.assertTrue(any(row['codec_type']=='audio' for row in data['streams']))
            self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(),before)
            self.assertFalse(list((root/'enhance-work').glob('chunked-*')))

if __name__=='__main__':unittest.main()
