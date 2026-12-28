"""Install isolated OpenCV and pin the OpenCV Zoo weights."""
import hashlib
import pathlib
import sys
import subprocess
import urllib.request
import venv

home=pathlib.Path.home()
prefix=home/'.local/share/easyshot/identity'
root=home/'.easyshot/models'
root.mkdir(parents=True,exist_ok=True)
if not (prefix/'pyvenv.cfg').exists():
    venv.create(prefix,with_pip=True)
python=prefix/('Scripts/python.exe' if sys.platform=='win32' else 'bin/python')
subprocess.run([python,'-I','-m','pip','install','opencv-python-headless==5.1.0.95'],check=True)
for name,digest in {
    'pose_estimation_mediapipe/pose_estimation_mediapipe_2023mar.onnx':'9d89c599319a18fb7d2e28451a883476164543182bafca5f09eb2cf767ed2f3f',
    'face_detection_yunet/face_detection_yunet_2023mar.onnx':'8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
    'face_recognition_sface/face_recognition_sface_2021dec.onnx':'0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
    'object_detection_yolox/object_detection_yolox_2022nov.onnx':'c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063'
}.items():
    path=root/name.split('/')[-1]
    if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest()==digest:
        continue
    with urllib.request.urlopen('https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/'+name,timeout=120) as response:
        weight=response.read(48*1024*1024)
    if hashlib.sha256(weight).hexdigest()!=digest:
        raise ValueError('Unexpected model digest: '+name)
    path.write_bytes(weight)
