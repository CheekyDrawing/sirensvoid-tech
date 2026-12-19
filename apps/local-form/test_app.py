import io
import queue
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image
import app

class AppTests(unittest.TestCase):
    def setUp(self):
        self.sandbox=tempfile.TemporaryDirectory(dir=app.paths.ROOT/'temp')
        self.original=app.paths.OUTPUTS
        app.paths.OUTPUTS=Path(self.sandbox.name)
        app.jobs={}
        app.work=queue.Queue()
        self.client=TestClient(app.app)
        image=io.BytesIO()
        Image.new('RGB',(32,32),'white').save(image,format='PNG')
        self.image=image.getvalue()

    def tearDown(self):
        app.paths.OUTPUTS=self.original
        self.sandbox.cleanup()

    def upload(self,**data):
        return self.client.post('/api/jobs',files={'image':('sample.png',self.image,'image/png')},data=data)

    def test_upload_is_persisted_and_queued(self):
        response=self.upload(resolution=128,size_mm=80,remove_bg='false')
        self.assertEqual(response.status_code,202)
        job=response.json()
        self.assertEqual(app.work.get_nowait()['id'],job['id'])
        self.assertFalse(job['remove_bg'])
        self.assertTrue((app.paths.OUTPUTS/job['id']/'job.json').is_file())
        self.assertEqual(self.client.get(f"/api/jobs/{job['id']}/original.png").status_code,200)

    def test_invalid_settings_never_queue(self):
        for data in [dict(resolution=64),dict(size_mm=0),dict(size_mm='nan'),dict(size_mm=2000),dict(engine='unknown'),dict(engine='triposg',resolution=128)]:
            self.assertEqual(self.upload(**data).status_code,400)
        self.assertTrue(app.work.empty())

    def test_repeated_submit_reuses_active_job_but_changed_settings_queue(self):
        first=self.upload(resolution=128).json()
        second=self.upload(resolution=128).json()
        self.assertEqual(first['id'],second['id'])
        self.assertEqual(app.work.qsize(),1)
        third=self.upload(resolution=256).json()
        self.assertNotEqual(first['id'],third['id'])
        self.assertEqual(app.work.qsize(),2)

    def test_invalid_image_rejected(self):
        r=self.client.post('/api/jobs',files={'image':('bad.png',b'not an image','image/png')})
        self.assertEqual(r.status_code,400)

    def test_foreign_site_cannot_submit(self):
        r=self.client.post('/api/jobs',headers={'origin':'https://unrelated.example'},files={'image':('sample.png',self.image,'image/png')})
        self.assertEqual(r.status_code,403)
        self.assertTrue(app.work.empty())

    def test_only_allowed_artifacts_are_served(self):
        ident=self.upload().json()['id']
        (app.paths.OUTPUTS/ident/'private.txt').write_text('test')
        self.assertEqual(self.client.get(f'/api/jobs/{ident}/private.txt').status_code,404)
        self.assertEqual(self.client.get('/api/jobs/invalid/model.stl').status_code,404)

    def test_main_piece_copy_preserves_source_and_units(self):
        import trimesh
        ident=self.upload().json()['id']
        folder=app.paths.OUTPUTS/ident
        main=trimesh.creation.box(extents=[.05,.04,.03])
        small=trimesh.creation.box(extents=[.005]*3)
        small.apply_translation([.1,0,0])
        trimesh.util.concatenate([main,small]).export(folder/'model.glb')
        original=(folder/'model.glb').read_bytes()
        source=dict(app.jobs[ident]);source.update(status='completed',report={'engine':'test','components':2})
        app.save(source)
        response=self.client.post(f'/api/jobs/{ident}/single-piece')
        self.assertEqual(response.status_code,201)
        result=response.json()
        self.assertNotEqual(result['id'],ident)
        self.assertEqual(result['report']['components'],1)
        self.assertTrue(result['report']['watertight'])
        self.assertAlmostEqual(result['report']['dimensions_mm'][0],50,places=3)
        self.assertEqual(original,(folder/'model.glb').read_bytes())
        self.assertTrue((app.paths.OUTPUTS/result['id']/'model.stl').is_file())

if __name__=='__main__': unittest.main()
