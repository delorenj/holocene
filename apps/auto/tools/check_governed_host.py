#!/usr/bin/env python3
"""Run governed host composition against compiled JVM classes and the existing Android stubs."""
import os
import pathlib
import subprocess
import tempfile

root = pathlib.Path(__file__).resolve().parents[3]
scratch = pathlib.Path(os.environ['TMPDIR']).resolve()
if 'holocene-pm/cache/scratch' not in str(scratch):
    raise SystemExit('TMPDIR must be profile scratch')
work = pathlib.Path(tempfile.mkdtemp(prefix='governed-host-', dir=scratch))
env = dict(os.environ, TMPDIR=str(work))
subprocess.run(['python3', '-B', str(root/'apps/auto/tools/check_review_boundaries.py'), '--cold-only'], check=True, env=env)
stub = next(work.glob('native-boundaries-*'))
kotlin = next((pathlib.Path.home()/'.gradle/caches/modules-2/files-2.1/org.jetbrains.kotlin/kotlin-stdlib/2.1.20').glob('*/*.jar'))
sdk = pathlib.Path(os.environ.get('ANDROID_HOME', str(pathlib.Path.home()/'Android/Sdk')))/'platforms/android-35/android.jar'
classes = root/'apps/auto/app/build/tmp/kotlin-classes'
cp = os.pathsep.join(map(str, [stub, classes/'debug', classes/'debugUnitTest', sdk, kotlin]))
source = root/'apps/auto/tools/review-boundaries/GovernedHostProbe.java'
subprocess.run(['javac', '--release', '17', '-cp', cp, '-d', str(stub), str(source)], check=True, env=env)
subprocess.run(['java', '-cp', cp, 'GovernedHostProbe'], check=True, env=env)
