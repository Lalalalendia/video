"""A moving marker crosses a landscape frame in both directions."""
from pathlib import Path
import subprocess as sp


def marker(root):
    path=root/"marker.mp4"
    sp.check_call(["ffmpeg","-v","error","-f","lavfi","-i","color=c=black:s=960x540:r=24:d=4",
                   "-f","lavfi","-i","color=c=white:s=96x96:r=24:d=4,drawbox=x=30:y=18:w=36:h=60:c=black:t=fill",
                   "-filter_complex","overlay=x='144+288*(2-abs(t-2))':y=222","-an","-c:v","libx264",
                   "-pix_fmt","yuv420p","-preset","ultrafast",str(path)])
    return path


def verify_motion(root,post,wait,ff):
    src=marker(root)
    sid=post("open",path=str(src))["id"]
    frame=post("focus/frame",source=sid,start=0)
    assert frame["height"]==270 and len(frame["pixels"])==480*270*3
    req=dict(source=sid,job="test",start=0,end=4000,x=.2,y=.5)
    for x in [.9,1.1]:
        try:
            post("focus/run",**dict(req,x=x))
            raise AssertionError("flat region or invalid coordinates")
        except ValueError:
            pass
    result=post("focus/run",**req)
    print("Tracking",result)
    points=result["motion"]
    assert not result["lost"] and 3<=len(points)<=128
    assert max(x for _,x in points)>.73 and points[-1][1]<.3
    c=dict(id=1,name="Motion",start=0,end=4000,mode="crop",x=.5,y=.5,zoom=1,
           motion=points,mute=False,title="",caption="",cues=[])
    batch=dict(source=sid,folder=str(root),height=960,workers=1,quality="fast",encoder="cpu")
    try:
        post("export",**batch,clips=[dict(c,motion=[[100,0],[100,1]])])
        raise AssertionError("ambiguous time")
    except ValueError:
        pass
    post("export",**batch,clips=[c,dict(c,id=2,start=500,end=3500)])
    st=wait()
    for item in st["items"]:
        assert item["status"]=="done",st
        path=Path(st["folder"])/item["file"]
        raw=ff(["-xerror","-i",str(path),"-vf","scale=270:480,crop=270:2:0:240",
                "-pix_fmt","gray","-f","rawvideo","pipe:1"])
        errors=[]
        for i in range(0,len(raw),540):
            white=[n for n,pixel in enumerate(raw[i:i+270]) if pixel>180]
            assert white and len(white)>36, (i,white)
            errors.append(abs((max(white)+min(white))/2-135)/270)
        print("Tracked frames",len(errors),"mean offset",sum(errors)/len(errors),"maximum",max(errors))
        assert len(errors)>=72 and max(errors)<.15 and sum(errors)/len(errors)<.06

    # Keep a real FFmpeg regression for complex trajectories: past a depth
    # threshold a plain sum fails at filter initialization.
    import math
    keys=[[i*30,0.5+0.3*math.sin(i)] for i in range(128)]
    post("export",**batch,clips=[dict(c,motion=keys)])
    st=wait()
    assert st["items"][0]["status"]=="done",st
    ff(["-xerror","-i",str(Path(st["folder"])/st["items"][0]["file"]),"-f","null","-"])
    hidden=root/"hidden.mp4"
    ff(["-i",str(src),"-vf","drawbox=enable='gte(t,1.5)':x=0:y=0:w=960:h=540:color=black:t=fill",str(hidden)])
    meta=post("open",path=str(hidden))
    lost=post("focus/run",**dict(req,source=meta["id"],job="lost"))
    assert lost["lost"] and 1300<lost["until"]<1800,lost
    print("128 points exported and disappearance detected",lost["until"])
