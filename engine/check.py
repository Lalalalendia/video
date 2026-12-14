from models import Encoder, Voice, detector, np
import cv2

e = Encoder()
v = e(["Как уменьшить расходы?", "Способы экономить деньги и тратить меньше.",
       "Футболисты вышли на поле.", "За окном уже давно пошёл снег."])
scores = v[1:] @ v[0]
print("Topic similarity",scores,flush=True)
assert scores.argmax() == 0 and scores[0] > scores[1] + .1
vad = Voice()
assert vad(np.zeros(512,dtype=np.float32)) < .5
frame = cv2.imread("test.png")
faces = detector(frame.shape[1],frame.shape[0]).detect(frame)[1]
assert faces is not None and len(faces) > 0
print("Offline models PASS",flush=True)

from speakers import direct, lip_change
from meaning import choose, windows
# Two tracked faces. Speech changes sides, a short interruption must not
# move the camera, and during silence even strong movement is ignored.
frames = [{0:(.25,10 if i<17 else 0),1:(.75,10 if i>=17 else 0)} for i in range(40)]
turns = direct(frames, [1.]*200)["turns"]
assert len(turns)==2 and turns[0][1]==.25 and turns[1][1]==.75,turns
assert len(direct(frames, [1.]*46+[0.]*154)["turns"])==1
interruption = [{0:(.25,4),1:(.75,16 if 10<=i<14 else 0)} for i in range(40)]
assert len(direct(interruption, [1.]*200)["turns"])==1
for f in ([{}]*40,[{0:(.2,0),1:(.7,0)}]*40,[{0:(.2,4),1:(.7,4)}]*40):
    try:
        direct(f,[1.]*200)
        raise AssertionError("ambiguous speaker")
    except ValueError:
        pass
a=np.zeros((66,64),np.uint8)
b=a.copy()
b[45:52,19:44]=140
assert lip_change(a,b)>5 and lip_change(a,a)==0
groups=[[i*5500,i*5500+5100,"sentence "+str(i)] for i in range(3)]
choices=choose(windows(groups,v[1:],v[0],5500,lambda _:None),1,"costs",16600)
assert choices[0]["start"]==0 and choices[0]["end"]==5100
print("Speaker decisions and semantic ranking PASS",flush=True)
