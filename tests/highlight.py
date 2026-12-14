"""Check the highlighted word in the pixels of a real, trimmed MP4."""
from pathlib import Path


def verify_highlight(root,post,wait,ff):
    src=root/"titles.mp4"
    ff(["-f","lavfi","-i","color=c=black:s=640x360:r=25:d=4","-c:v","libx264",str(src)])
    sid=post("open",path=str(src))["id"]
    cue=dict(start=100,end=3400,text="один два три",beats=[100,1400,2450])
    c=dict(id=1,name="dynamic",start=800,end=3200,mode="crop",x=.5,y=.5,zoom=1,
           mute=True,title="",caption="",cues=[cue],subtitles="highlight")
    post("export",source=sid,folder=str(root),height=960,workers=1,quality="fast",encoder="cpu",
         clips=[c,dict(c,id=2,subtitles="single"),dict(c,id=3,subtitles="off")])
    st=wait()
    for i,item in enumerate(st["items"]):
        assert item["status"]=="done",st
        path=Path(st["folder"])/item["file"]
        locations=[]
        for t in (0.25,1.1,2.1):
            rgb=ff(["-ss",str(t),"-i",str(path),"-frames:v","1","-vf","crop=540:230:0:650",
                    "-pix_fmt","rgb24","-f","rawvideo","pipe:1"])
            assert len(rgb)==540*230*3
            if i==2:
                assert max(rgb)<25
                continue
            yellow=[j//3%540 for j in range(0,len(rgb),3)
                    if rgb[j]>165 and rgb[j+1]>140 and rgb[j+2]+50<rgb[j+1]]
            assert len(yellow)>50, (t,len(yellow))
            locations.append(round(sum(yellow)/len(yellow)))
        if not i:
            assert locations[0]+25<locations[1]<locations[2]-25,locations
        if i==1:
            assert all(abs(n-270)<35 for n in locations)
        print("Highlighted word centres",i,locations)
