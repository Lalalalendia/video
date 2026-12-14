"""Align voice activity and face-local lip motion on an 8 Hz video clock."""
from contextlib import contextmanager
import subprocess as sp
import sys
from models import ROOT, Voice, detector, np
import cv2


@contextmanager
def decode(job, args):
    ffmpeg=ROOT.parent/("ffmpeg.exe" if sys.platform=="win32" else "ffmpeg")
    flags=["-protocol_whitelist","http,https,tcp,tls","-rw_timeout","20000000"] if job["remote"] else ["-protocol_whitelist","file"]
    cmd=[str(ffmpeg) if ffmpeg.exists() else "ffmpeg","-v","error","-nostdin",
         "-threads","3","-filter_threads","2",*flags,"-ss",str(job["start"]/1000),
         "-i",job["path"],"-t",str((job["end"]-job["start"])/1000),*args,"pipe:1"]
    proc=sp.Popen(cmd,stdin=sp.DEVNULL,stdout=sp.PIPE,stderr=sp.DEVNULL,
                  creationflags=getattr(sp,"CREATE_NO_WINDOW",0))
    try:
        yield proc.stdout
        if proc.wait()!=0:
            raise ValueError("Не удалось прочитать фрагмент. Проверьте исходник.")
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        proc.stdout.close()


def voice_activity(job,report):
    model=Voice()
    probabilities=[]
    duration=job["end"]-job["start"]
    args=["-map","0:a:0","-vn","-ac","1","-af","aresample=async=1:first_pts=0",
          "-ar","16000","-f","s16le"]
    with decode(job,args) as pcm:
        while block:=pcm.read(1024):
            chunk=np.frombuffer(block.ljust(1024,b'\0'),dtype="<i2").astype(np.float32)/32768.
            probabilities.append(model(chunk))
            if len(probabilities)%60==0:
                report(min(25,2+int(23*32*len(probabilities)/duration)))
    if not probabilities or max(probabilities)<.48:
        raise ValueError("В выбранном клипе не обнаружена речь. Кадр не изменён.")
    return probabilities


def stabilize(gray,face):
    # Align eye centres and nose, leaving mouth motion independent of the warp.
    src=np.float32(face[4:10]).reshape(3,2)
    if abs(float(src[0,0]-src[1,0]))<8:
        return None
    transform=cv2.getAffineTransform(src,np.float32([[15,16],[49,16],[32,34]]))
    sample=cv2.warpAffine(gray,transform,(64,66),borderMode=cv2.BORDER_REPLICATE)
    return cv2.GaussianBlur(sample,(5,5),0)


def lip_change(previous,current):
    if current is None or previous is None:
        return 0.
    diff=cv2.absdiff(previous,current)
    lips=np.mean(diff[40:58,14:50])
    cheeks=(np.mean(diff[24:46,3:13])+np.mean(diff[24:46,51:61]))/2
    return max(0.,float(lips-.85*cheeks-1.6))


def measurements(frame,detector,tracks,index):
    gray=cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY)
    faces=detector.detect(frame)[1]
    result={}
    if faces is None:
        return result
    for index_in_frame,face in enumerate(faces[:12]):
        x,y,w,h=map(float,face[:4])
        if w<26 or h<26:
            continue
        cx,cy=x+w/2,y+h/2
        patch=stabilize(gray,face)
        if patch is None:
            continue
        nearest=None
        distance=.82
        for key,(a,b,size,last,_) in tracks.items():
            if key in result or index-last>5 or not .55<w/size<1.8:
                continue
            cost=((a-cx)**2+(b-cy)**2)**.5/max(w,size)
            if cost<distance:
                distance,nearest=cost,key
        if nearest is None:
            # IDs must stay unique after an occlusion or a cut. Reusing the
            # old speaker's key would bypass the switch confirmation.
            nearest=index*16+index_in_frame
        previous=tracks.get(nearest)
        change=lip_change(previous[-1],patch) if previous and index-previous[3]==1 else 0.
        tracks[nearest]=(cx,cy,w,index,patch)
        result[nearest]=(min(1.,max(0.,cx/frame.shape[1])),min(change,28.))
    for k in list(tracks):
        if index-tracks[k][3]>8:
            del tracks[k]
    return result


def direct(frames,voice):
    # Hold the last reliable composition during silences, partial occlusions
    # and ambiguous overlaps. A switch needs sustained independent evidence.
    active=challenger=None
    streak=0
    positions=[]
    turns=[]
    for i,faces in enumerate(frames):
        voiced=voice[max(0,(i*125-64)//32):((i+1)*125+96)//32+1]
        scores={}
        if voiced and max(voiced)>.45:
            for k in faces:
                changes=[f[k][1] for f in frames[max(0,i-2):i+4] if k in f]
                if len(changes)>=2:
                    scores[k]=sum(changes)/len(changes)
        ranked=sorted(scores,key=scores.get,reverse=True)
        winner=None
        if ranked:
            top=scores[ranked[0]]
            runner=scores[ranked[1]] if len(ranked)>1 else 0.
            if top>1.3 and top>runner*1.22+.35:
                winner=ranked[0]
            elif len(faces)==1 and len(ranked)==1 and top>.35:
                winner=ranked[0]
        if winner is not None and winner!=active:
            streak=streak+1 if winner==challenger else 1
            challenger=winner
            # A brief head turn or hand passing over a mouth can dominate
            # one 6-frame window. Require 750 ms while the old face remains,
            # or a full second if both are moving. Backdate to the onset.
            needed=2 if active not in faces else (8 if scores.get(active,0)>=1.9 else 6)
            if streak>=needed:
                active=winner
                since=max(0,i-streak+1)
                turns.append([since,frames[since][active][0]])
                positions[since:]=[f[active][0] for f in frames[since:i]]
                streak=0
        else:
            challenger=None
            streak=0
        last=positions[-1] if positions else None
        if active in faces and voiced and max(voiced)>.45:
            pos=faces[active][0]
            if last is None or abs(pos-last)>.014:
                last=pos
        positions.append(last)
    if not turns:
        raise ValueError("Не удалось уверенно связать речь с движением губ. Попробуйте «Вести объект».")
    positions[:turns[0][0]]=[turns[0][1]]*turns[0][0]
    return {"samples":positions,"turns":turns}


def analyze(job,report):
    voice=voice_activity(job,report)
    report(26)
    width=640
    height=max(64,round(job["height"]*width/job["width"]))
    model=detector(width,height)
    frames,tracks=[],{}
    args=["-map","0:V:0","-an","-vf",f"fps=8:start_time=0:round=up,scale={width}:{height}:flags=bilinear",
          "-pix_fmt","bgr24","-f","rawvideo"]
    duration=job["end"]-job["start"]
    with decode(job,args) as video:
        while raw:=video.read(width*height*3):
            if len(raw)!=width*height*3 or len(frames)*125>=duration:
                continue
            frame=np.frombuffer(raw,dtype=np.uint8).reshape(height,width,3)
            frames.append(measurements(frame,model,tracks,len(frames)))
            if len(frames)%4==0:
                report(26+int(71*len(frames)*125/duration))
    report(98)
    return direct(frames,voice)
