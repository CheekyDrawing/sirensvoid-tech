"""Run app fixtures with an isolated data root and no model downloads."""
import os
import pathlib
import sys
import tempfile
import unittest

if __name__ == '__main__':
    here = pathlib.Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix='local-form-release-tests-', dir=os.environ.get('LOCAL3D_TEST_ROOT')) as directory:
        root = pathlib.Path(directory)
        (root/'viewer').mkdir()
        os.environ['LOCAL3D_HOME'] = str(root)
        sys.path.insert(0, str(here))
        suite = unittest.defaultTestLoader.discover(str(here), pattern='test_*.py')
        result = unittest.TextTestRunner(verbosity=2).run(suite)
    raise SystemExit(0 if result.wasSuccessful() else 1)
