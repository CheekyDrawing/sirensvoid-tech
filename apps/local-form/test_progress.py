import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import app
from progress import stage_progress

class ProgressTests(unittest.TestCase):
    def test_stage_numbers_follow_measured_steps_and_never_finish_early(self):
        self.assertEqual(stage_progress('Reconstructing shape · step 15 of 30'),28)
        self.assertEqual(stage_progress('Extracting detailed mesh · 50%'),71)
        self.assertEqual(stage_progress('Completed'),99)
        self.assertEqual(stage_progress('Loading TripoSG',71),71)

    def test_quiet_child_keeps_heartbeat_and_failed_exports_do_not_reach_100(self):
        with tempfile.TemporaryDirectory(dir=app.paths.ROOT/'temp') as temp:
            root=Path(temp);folder=root/('a'*32);folder.mkdir()
            job={'id':folder.name,'name':'Worker test','status':'queued'}
            observed=[]
            def record(j):observed.append(dict(j))
            command=[sys.executable,'-u','-c',"import time; print('STAGE: Reconstructing shape · step 15 of 30',flush=True); time.sleep(.6)"]
            with patch.object(app.paths,'OUTPUTS',root),patch.object(app,'save',side_effect=record):
                app.run_generation(job,command,heartbeat_interval=.1)
            heartbeats=[j for j in observed if j['status']=='running']
            self.assertGreaterEqual(len({j['heartbeat_at'] for j in heartbeats}),3)
            self.assertGreaterEqual(max(j['elapsed_seconds'] for j in heartbeats),.3)
            self.assertEqual(job['status'],'failed')
            self.assertLess(job['progress_percent'],100)

if __name__=='__main__':unittest.main()
