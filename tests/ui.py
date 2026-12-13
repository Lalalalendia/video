"""User workflow acceptance test against the executable, Chrome and real FFmpeg."""
from pathlib import Path
import json
import os
import subprocess as sp
import sys
import tempfile
from playwright.sync_api import sync_playwright, expect


def exercise(page, url, root, source):
    failures = []
    page.on("pageerror", lambda e: failures.append(str(e)))
    page.on("console", lambda m: print(m.text.encode("ascii","backslashreplace")) if m.type=="error" else None)
    page.set_default_timeout(30000)
    def click(selector):
        page.locator("#" + selector).click()

    def shot(name):
        page.screenshot(path=f"ui-evidence/{name}.png")

    def confirm():
        click("confirm")
        expect(page.locator("dialog")).to_be_hidden()

    page.goto(url)
    shot("welcome")
    click("link")
    page.fill("#path", str(source))
    confirm()
    expect(page.locator("#loading")).to_be_hidden()
    expect(page.locator("#player")).to_have_js_property("videoWidth", 960)
    expect(page.locator("#studio")).to_be_visible()
    click("play")
    expect(page.locator("#time")).not_to_have_text("00:00.000")
    click("play")
    click("auto")
    page.fill("#length","6")
    page.fill("#overlap","1")
    confirm()
    expect(page.locator(".clip")).to_have_count(4)
    page.locator(".clip").nth(1).click()
    click("duplicate")
    expect(page.locator(".clip")).to_have_count(5)
    click("undo")
    expect(page.locator(".clip")).to_have_count(4)
    click("redo")
    page.fill("#title","Заголовок")
    page.fill("#caption","Тест кириллицы")
    click("wave")
    expect(page.locator("#wave")).to_have_class("active")
    shot("editor")
    page.click('[data-val="reel"]')
    click("focus")
    shot("vertical")
    click("import")
    page.fill("#times","00:01 - 00:04 Первый\n00:02 - 00:03 Второй\n2,3,Третий")
    page.uncheck("#append")
    confirm()
    expect(page.locator(".clip")).to_have_count(3)
    page.locator(".clip").nth(1).click()
    page.click('[data-val="blur"]')
    page.check("#mute")
    page.locator(".clip").last.click()
    page.fill("#title","Заголовок")
    srt=root/"test.srt"
    srt.write_text("1\n00:00:01,000 --> 00:00:03,000\nДве строки\nкириллица\n",encoding="utf-8")
    page.set_input_files("#srt",srt)
    confirm()
    with page.expect_download() as dl:
        click("project")
    project=json.loads(dl.value.path().read_bytes())
    assert len(project["clips"])==3 and project["clips"][1]["mute"]
    click("export")
    page.select_option("#height","1920")
    click("confirm")
    expect(page.locator("#progress")).to_have_text("Завершено · 3 из 3", timeout=90000)
    shot("done")
    files=list(root.glob("Reels-*/*.mp4"))
    assert len(files)==3
    for p in files:
        size=sp.check_output(["ffprobe","-v","error","-select_streams","v:0","-show_entries",
                             "stream=width,height","-of","csv=p=0",str(p)]).strip()
        assert size==b"1080,1920"
    click("close")
    page.set_viewport_size(dict(width=1024,height=640))
    shot("compact")
    page.reload()
    page.wait_for_selector("#studio")
    expect(page.locator(".clip")).to_have_count(3)
    assert not failures,failures
    click("quit")


if __name__=="__main__":
    exe=Path(sys.argv[1]).absolute()
    Path("ui-evidence").mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        root=Path(tmp)
        source=root/"test.mp4"
        sp.check_call(["ffmpeg","-v","error","-f","lavfi","-i","testsrc2=s=960x540:r=25:d=18",
                       "-f","lavfi","-i","sine=frequency=550:d=18","-c:v","libx264","-preset",
                       "ultrafast","-pix_fmt","yuv420p","-c:a","aac","-movflags","+faststart",str(source)])
        browser=pw.chromium.launch(channel="chrome",headless=True)
        page=browser.new_page(viewport={"width":1366,"height":768})
        proc=sp.Popen([str(exe),"--no-browser"],stdout=sp.PIPE,text=True,encoding="utf-8",
                      env={**os.environ,"LOCALAPPDATA":tmp,"HOME":tmp})
        try:
            proc.stdout.readline()
            url=proc.stdout.readline().strip()
            exercise(page,url,root,source)
            assert proc.wait(timeout=10)==0
        except Exception:
            page.screenshot(path="ui-evidence/failure.png")
            print(page.locator("body").inner_text().encode("ascii","backslashreplace")[-2000:])
            raise
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            browser.close()
    print("UI PASS")
