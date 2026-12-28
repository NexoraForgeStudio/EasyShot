"""One local edit. Only normalized camera coordinates leave this process."""
import sys, json, hashlib, pathlib
import cv2 as cv
import numpy as np

cv.setNumThreads(2)
root = pathlib.Path.home()/'.easyshot/models'
models = {
    'face_detection_yunet_2023mar.onnx': '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
    'face_recognition_sface_2021dec.onnx': '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
    'object_detection_yolox_2022nov.onnx': 'c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063'
}
for file, digest in models.items():
    if hashlib.sha256((root/file).read_bytes()).hexdigest() != digest:
        raise ValueError('Unexpected tracking model')
det, rec, obj = [str(root/name) for name in models]
face = cv.FaceDetectorYN.create(det,'',(640,384),.78)
encoder = cv.FaceRecognizerSF.create(rec,'')
body = None
grids, scales = [], []
for stride in (8,16,32):
    n=640//stride
    grids.extend((x,y) for y in range(n) for x in range(n))
    scales.extend([stride]*n*n)
grids, scales = np.array(grids), np.array(scales)[:,None]

def persons(image):
    global body
    if body is None:
        body=cv.dnn.readNet(obj)
    canvas=np.full((640,640,3),114,np.uint8)
    canvas[:image.shape[0],:image.shape[1]]=image
    body.setInput(cv.dnn.blobFromImage(canvas,swapRB=True))
    raw=body.forward().reshape(-1,85)
    scores=raw[:,4]*raw[:,5]
    keep=scores>.32
    centers=(raw[keep,:2]+grids[keep])*scales[keep]
    sizes=np.exp(raw[keep,2:4])*scales[keep]
    boxes=np.hstack((centers-sizes/2,sizes)).astype(int)
    for idx in list(cv.dnn.NMSBoxes(boxes.tolist(),scores[keep].tolist(),.32,.48))[:10]:
        x,y,w,h=boxes[idx]
        roi=image[max(0,y+h//5):max(0,y+h//2),max(0,x+w//4):max(0,x+3*w//4)]
        if roi.size and h>32:
            hist=cv.calcHist([cv.cvtColor(roi,cv.COLOR_BGR2HSV)],[0,1],None,[18,5],[0,180,0,256]).flatten()
            # Include hair/head and lower-body patches to distinguish similar shirts.
            chunks=[np.sqrt(hist/hist.sum())*np.sqrt(.72)]
            for low,high in ((.03,.20),(.56,.8)):
                patch=image[max(0,y+int(h*low)):max(0,y+int(h*high)),max(0,x+w//4):max(0,x+3*w//4)]
                if not patch.size: patch=roi
                values=cv.calcHist([cv.cvtColor(patch,cv.COLOR_BGR2HSV)],[0,1,2],None,[10,3,4],[0,180,0,256,0,256]).flatten()
                chunks.append(np.sqrt(values/values.sum())*np.sqrt(.14))
            yield np.array([x+w*.5,y+h*.32]),np.concatenate(chunks),(x,y,w,h)

def faces(image):
    face.setInputSize((image.shape[1],image.shape[0]))
    rows=face.detect(image)[1]
    if rows is None: return
    for row in rows[:8]:
        if row[2]<26: continue
        vec=encoder.feature(encoder.alignCrop(image,row)).flatten()
        yield row[:2]+row[2:4]/2,vec/np.linalg.norm(vec)

def choose(items,mode):
    if mode=='left': return min(items,key=lambda i:i[0][0])
    if mode=='right': return max(items,key=lambda i:i[0][0])
    return items[0]

def match_body(people,signature,last,velocity,misses,size):
    choices=[]
    for center,hist,box in people:
        score=float(hist@signature)
        if last is None:
            if score<.64: continue
        else:
            predicted=last+velocity*min(3,misses+1)
            dist=np.linalg.norm((center-predicted)/size)
            if dist>=min(.34,.13+.04*misses) or score<(.57 if misses<3 else .7): continue
            score-=dist*1.6
        choices.append((score,center,box))
    choices.sort(key=lambda item:-item[0])
    if choices and (len(choices)==1 or choices[0][0]-choices[1][0]>(.15 if last is None else .07)):
        return choices[0][1:]
    return None,None

def follow_change(old,gray,prior,people,signature,size):
    # Only bridge a continuous, isolated clothing change. Never propagate a
    # new shirt to other shots or cross a second person on flow alone.
    if old is None or old.shape!=gray.shape or prior is None or len(people)!=1: return None,None
    center,hist,box=people[0]
    x,y,w,h=prior
    if h<90 or not .8<box[3]/h<1.25: return None,None
    if np.linalg.norm((center-[x+.5*w,y+.32*h])/size)>.11: return None,None
    if hist[90:210]@signature[90:210]<.14*.58: return None,None
    mask=np.zeros_like(old)
    cv.rectangle(mask,(x+w//3,y+h//25),(x+2*w//3,y+h//4),255,-1)
    pts=cv.goodFeaturesToTrack(old,45,.015,4,mask=mask)
    if pts is None or len(pts)<6: return None,None
    dest,ok,err=cv.calcOpticalFlowPyrLK(old,gray,pts,None)
    back,rev,_=cv.calcOpticalFlowPyrLK(gray,old,dest,None)
    valid=(ok[:,0]>0)&(rev[:,0]>0)&(err[:,0]<22)&(np.linalg.norm((pts-back)[:,0],axis=1)<1.5)
    shift=(dest-pts)[valid,0]
    if len(shift)<6: return None,None
    motion=np.median(shift,axis=0)
    if np.linalg.norm(motion/size)>.1: return None,None
    inliers=dest[valid,0][np.linalg.norm(shift-motion,axis=1)<4]
    if sum(contains(box,p) for p in inliers)<max(6,len(pts)*.35): return None,None
    return center,box

def contains(box,p):
    x,y,w,h=box
    return x<=p[0]<=x+w and y<=p[1]<=y+.45*h

def load_pose():
    path=root/'pose_estimation_mediapipe_2023mar.onnx'
    if not path.exists(): return None
    if hashlib.sha256(path.read_bytes()).hexdigest()!='9d89c599319a18fb7d2e28451a883476164543182bafca5f09eb2cf767ed2f3f':
        raise ValueError('Unexpected pose model')
    return cv.dnn.readNet(str(path))

def proportions(net,image,box):
    x,y,w,h=box
    if h<100: return None
    side=max(h,w)*1.25
    mat=np.array([[1.,0.,side/2-x-w/2],[0.,1.,side/2-y-h/2]])*256/side
    patch=cv.warpAffine(image,mat,(256,256))
    net.setInput(cv.cvtColor(patch,cv.COLOR_BGR2RGB)[None].astype(np.float32)/255)
    out=net.forward(net.getUnconnectedOutLayersNames())
    if next(q for q in out if q.size==1).item()<.8: return None
    p=next(q for q in out if q.size==195).reshape(-1,5)
    if np.min(p[[11,12,23,24],3])<2: return None
    shoulders=p[[11,12],:2]
    hips=p[[23,24],:2]
    torso=np.linalg.norm(shoulders.mean(0)-hips.mean(0))
    if torso<30: return None
    return np.array([np.linalg.norm(shoulders[0]-shoulders[1]),
                     np.linalg.norm(hips[0]-hips[1]),
                     np.linalg.norm(shoulders-p[[13,14],:2],axis=1).mean()])/torso

def corroborate(reference,history):
    # Never pick between lookalikes by proportions. Confirm an isolated
    # tracklet with sustained geometry AND earlier appearance evidence.
    if len(reference)<2 or len(history)<4: return False
    observations=[shape for _,_,shape,_ in history if shape is not None]
    if len(observations)<3 or sum(score>=.64 for *_,score in history)<2: return False
    center=np.median(reference,axis=0)
    estimate=np.median(observations,axis=0)
    return np.all(np.abs(estimate-center)<[.20,.12,.20]) and np.max(np.std(observations,axis=0))<.15

def track(ranges,mode):
    anchor=signature=None
    wardrobe=mode.startswith('wardrobe')
    pose=load_pose() if wardrobe else None
    reference=[]
    body_only=wardrobe or mode.startswith('body')
    hybrid=mode.startswith('hybrid')
    side=mode.removeprefix('wardrobe').removeprefix('body').removeprefix('hybrid')
    results=[]
    for path,start,end,count in ranges:
        video=cv.VideoCapture(path,cv.CAP_FFMPEG)
        if not video.isOpened(): raise ValueError('Cannot decode video')
        last=None
        velocity=np.zeros(2)
        misses=0
        points=[]
        history=[]
        local_signature=None
        confirmed=False
        previous=pending=old=prior=None
        for i in range(count):
            at=(i+.5)/count
            video.set(cv.CAP_PROP_POS_MSEC,start+at*(end-start))
            ok,frame=video.read()
            if not ok:
                local_signature=None
                confirmed=False
                history.clear()
                continue
            h,w=frame.shape[:2]
            size=np.maximum(1,np.rint(np.array([w,h])*640/max(w,h))).astype(int)
            image=cv.resize(frame,tuple(size),interpolation=cv.INTER_AREA)
            thumb=cv.resize(image,(16,9)).astype(float)
            if previous is not None and np.abs(thumb-previous).mean()>42:
                history.clear()
                local_signature=None
                confirmed=False
                last=prior=pending=None
                velocity[:]=0
            previous=thumb
            visible=[] if body_only else list(faces(image))
            people=list(persons(image)) if body_only or hybrid else []
            gray=cv.cvtColor(image,cv.COLOR_BGR2GRAY) if body_only or hybrid else None
            box=None
            point=None
            if signature is None and anchor is None:
                if visible:
                    point,anchor=choose(visible,side)
                elif people:
                    point,signature,box=choose(people,side)
            elif anchor is not None:
                ranks=sorted([(float(vec@anchor),j) for j,(_,vec) in enumerate(visible)],reverse=True)
                if ranks and ranks[0][0]>=.42 and (len(ranks)==1 or ranks[0][0]-ranks[1][0]>.06):
                    point=visible[ranks[0][1]][0]
            if point is not None and hybrid and anchor is not None:
                # Only refresh a wardrobe reference from an unambiguous face/body pair.
                links=[p for p in people if contains(p[2],point)]
                if len(links)==1 and sum(contains(links[0][2],p) for p,_ in visible)==1:
                    signature=links[0][1]
            elif point is None and signature is not None:
                active=local_signature if local_signature is not None else signature
                point,box=match_body(people,active,last,velocity,misses,size)
                if point is None and not visible and not misses and last is not None:
                    point,box=follow_change(old,gray,prior,people,active,size)
                if point is not None and hybrid:
                    links=[v for p,v in visible if contains(box,p)]
                    if links:
                        if anchor is None and len(links)==1: anchor=links[0]
                        else: point=None
            if pose is not None and not results and box is not None and len(reference)<12:
                shape=proportions(pose,image,box)
                if shape is not None: reference.append(shape)
            if pose is not None and results and not confirmed and signature is not None:
                if len(people)!=1:
                    history.clear()
                else:
                    center,hist,candidate=people[0]
                    position=center/size
                    if history and np.linalg.norm(position-history[-1][1])>.12: history.clear()
                    history.append((at,position,proportions(pose,image,candidate),float(hist@signature)))
                    history=history[-8:]
                    if corroborate(reference,history):
                        points=[entry for entry in points if entry[0]<history[0][0]]
                        points.extend([t,*np.clip(pos,0,1).tolist()] for t,pos,_,_ in history)
                        # Never transfer a newly inferred outfit to another scene.
                        local_signature=hist
                        confirmed=True
                        last=center
                        velocity[:]=0
                        misses=0
                        old,prior=gray,candidate
                        continue
                # Do not fall back to a shirt-only match in this mode.
                point=box=None
            old,prior=gray,box if len(people)==1 else None
            # After a cut require corroboration before accepting a body-only match.
            if last is None and point is not None and signature is not None and not visible and results:
                agree=pending is not None and np.linalg.norm((point-pending)/size)<.12
                pending=point
                if not agree: point=None
            else: pending=None
            if point is None:
                misses+=1
                if misses>8: last=None
                continue
            if last is not None and not misses:
                velocity=.55*(point-last)+.45*velocity
                point=last*.28+point*.72
            else: velocity[:]=0
            last=point
            misses=0
            points.append([at,*np.clip(point/size,0,1).tolist()])
        video.release()
        results.append(points)
    return results

if __name__=='__main__':
    print(json.dumps(track(json.loads(sys.stdin.buffer.read()),sys.argv[1])))
