"""Portable acceptance test. Only Python stdlib, FFmpeg and the built editor."""
import hashlib
import json
import pathlib
import subprocess as sp
import sys
import tempfile
import time
import urllib.request as net
from urllib.error import HTTPError

exe = pathlib.Path(sys.argv[1]).absolute()
def run(cmd):
    return sp.check_output(cmd, timeout=100)

def ff(cmd):
    return run(["ffmpeg", "-loglevel", "error", "-nostdin", *cmd])

def post(op, **data):
    req = net.Request(url + op, json.dumps(data).encode(), {"Content-Type": "application/json"})
    with net.urlopen(req, timeout=100) as response:
        r = json.load(response)
    if "error" in r:
        raise ValueError(r["error"])
    return r["data"]

def wait():
    for _ in range(500):
        st = post("status")
        if not st["running"]:
            return st
        time.sleep(0.2)
    raise RuntimeError("export timeout")

def check(root):
    source = root / "Тест [видео] с пробелами.mp4"
    ff(["-f", "lavfi", "-i", "testsrc2=s=640x360:r=25:d=14", "-f", "lavfi", "-i",
        "sine=frequency=720:d=14", "-c:v", "libx264", "-g", "150", "-preset", "ultrafast",
        "-c:a", "aac", "-movflags", "+faststart", str(source)])
    raw = source.read_bytes()
    meta = post("open", path=str(source))
    sid = meta["id"]
    assert meta["audio"] and meta["duration"] == 14000, meta
    req = net.Request(url + "media/" + sid + "/raw", headers={"Range":"bytes=4096-4999"})
    with net.urlopen(req) as r:
        assert r.status == 206 and r.read() == raw[4096:5000]
    with net.urlopen(url + "media/" + sid + "/5000", timeout=60) as r:
        assert b"ftyp" in r.read(64)
    try:
        net.urlopen(url.split(sid)[0].rsplit("/", 2)[0] + "/status")
        raise AssertionError("access without a session")
    except HTTPError as e:
        assert e.code == 403
    assert len(post("wave", source=sid)) >= 139
    def clip(i, a, b, mode):
        return dict(id=i, name="Тест : ../ дубль", start=a, end=b, mode=mode, x=0.1, y=0.5,
                    zoom=1, pan=0.85, mute=i == 2, title="Проверка" if i == 1 else "",
                    caption="", cues=[dict(start=1200, end=7200, text="фраза\nв две строки")])
    clips = [clip(1, 1200, 6200, "crop"), clip(2, 2000, 3500, "blur"),
             clip(3, 5000, 8000, "black"), clip(4, 2000, 3500, "crop"), clip(5, 13000, 14000, "crop")]
    b = dict(source=sid, folder=str(root), height=960, workers=2, quality="fast", encoder="cpu", clips=clips)
    try:
        post("export", **dict(b, clips=[clips[0], clips[0]]))
        raise AssertionError("duplicate IDs")
    except ValueError:
        pass
    post("export", **b)
    st = wait()
    print(json.dumps(st, ensure_ascii=True), flush=True)
    assert all(c["status"]=="done" for c in st["items"]), st
    folder = pathlib.Path(st["folder"])
    assert len(list(folder.glob("*.mp4"))) == 5
    for c, item in zip(clips, st["items"]):
        p = str(folder / item["file"])
        v = json.loads(run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", p]))["streams"]
        assert v[0]["width"]==540 and v[0]["height"]==960
        assert (len(v)==2) == (not c["mute"])
        assert abs(float(v[0]["duration"]) - (c["end"]-c["start"])/1000) < .09
        ff(["-xerror", "-i", p, "-f", "null", "-"])
    post("export", **b)
    post("cancel")
    cancelled = wait()
    assert cancelled["folder"] != st["folder"]
    assert any(i["status"]=="cancel" for i in cancelled["items"])
    assert not list(pathlib.Path(cancelled["folder"]).glob(".reel-*"))
    assert hashlib.sha256(raw).digest() == hashlib.sha256(source.read_bytes()).digest()

if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        proc=sp.Popen([str(exe),"--no-browser"], stdout=sp.PIPE, text=True, encoding="utf-8")
        try:
            proc.stdout.readline()
            url = proc.stdout.readline().strip()
            check(pathlib.Path(tmp))
            from motion import verify_motion
            verify_motion(pathlib.Path(tmp),post,wait,ff)
            from highlight import verify_highlight
            verify_highlight(pathlib.Path(tmp),post,wait,ff)
            post("quit")
            assert proc.wait(timeout=10)==0
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
    print("Smoke PASS")
