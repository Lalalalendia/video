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
