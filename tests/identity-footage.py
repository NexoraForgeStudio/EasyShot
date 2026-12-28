"""Opt-in regression on unaltered motion. See docs/feature-audit.md for inputs."""
import os
import runpy
from pathlib import Path

tracker = runpy.run_path(str(Path(__file__).resolve().parents[1]/'electron/studio-identity.py'))
track = tracker['track']
film = os.environ['EASYSHOT_GENUINE']
coat = os.environ['EASYSHOT_COAT']
before, absent, after = track([(film,35000,38000,12),(film,105000,108000,12),
                               (film,42500,46000,14)],'bodyright')
print('crossing',len(before),len(absent),len(after),flush=True)
assert len(before)>7 and not absent and len(after)>6
assert all(.45<x<.55 for _,x,_ in after)
left, = track([(film,35000,46000,44)],'bodyleft')
right, = track([(film,35000,46000,44)],'bodyright')
assert right[0][1]>left[0][1]+.09
def later(points):
    return next(x for t,x,_ in points if t>.68)
assert later(right)<later(left)-.05
assert not any(.37<t<.52 for t,_,_ in left)

# Independently audit optical flow on detected boxes, even when the original
# histogram still works. No hand-authored trajectories or transformed images.
cv=tracker['cv']
video=cv.VideoCapture(coat)
old=prior=signature=None
hits=0
for i in range(56):
    video.set(cv.CAP_PROP_POS_MSEC,366125+250*i)
    ok,frame=video.read()
    assert ok and frame.shape[:2]==(360,640)
    gray=cv.cvtColor(frame,cv.COLOR_BGR2GRAY)
    people=list(tracker['persons'](frame))
    if signature is None: signature=people[0][1]
    point,_=tracker['follow_change'](old,gray,prior,people,signature,tracker['np'].array([640,360]))
    if point is not None:
        assert .27<point[0]/640<.61
        hits+=1
    old,prior=gray,people[0][2] if len(people)==1 else None
video.release()
dress, = track([(coat,366000,380000,56)],'bodyauto')
print('flow',hits,'tracked',len(dress),flush=True)
assert hits>=15 and len(dress)>=50
assert all(.27<x<.61 for _,x,_ in dress)

# Starting later changes the reference shirt histogram. This sample used
# to drop a point while the actor was pulling on the outer layer.
later_dress, = track([(coat,370125,380125,40)],'bodyauto')
assert len(later_dress)==40 and all(.27<x<.61 for _,x,_ in later_dress)
