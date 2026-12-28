"""Original 23fps 480x360 silent print of The General. No faces, flips or synthetic paths."""
from pathlib import Path
import os
import runpy

module=runpy.run_path(str(Path(__file__).resolve().parents[1]/'electron/studio-identity.py'))
film=os.environ['EASYSHOT_GENERAL_ORIGINAL']
assert module['load_pose']() is not None
# The engineer walks into the recruitment office behind the clerk.
# The clerk alone and the woman at the door must not acquire the camera.
# Later the engineer in uniform enters the train facing away.
jobs=[(film,341325,342325,4),(film,339950,340700,3),
      (film,283000,284500,6),(film,4261675,4263175,6)]
before,clerk,woman,after=module['track'](jobs,'wardroberight')
print('sample counts',*[len(s) for s in (before,clerk,woman,after)],flush=True)
assert len(before)==4 and before[0][1]>.5 and before[-1][1]<.4
assert not clerk and not woman
assert len(after)>=5 and all(.4<x<.56 for _,x,_ in after)
