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
    # A full-source transcript must still work outside the original clip spans.
    srt.write_text("1\n00:00:07,200 --> 00:00:10,300\nПочему в кадре нет света?\n\n"
                   "2\n00:00:10,300 --> 00:00:14,210\nПроверим настройки камеры.\n\n"
                   "3\n00:00:14,210 --> 00:00:17,920\nТеперь виден весь зал.\n",encoding="utf-8")
    page.set_viewport_size(dict(width=1366,height=768))
    click("moments")
    page.set_input_files("#wholeSrt",srt)
    expect(page.locator(".cue")).to_have_count(3)
    page.fill("#findText","настройки")
    expect(page.locator(".cue")).to_have_count(1)
    page.locator(".cue textarea").fill("Проверим настройки экспозиции.")
    page.locator(".cue input").check()
    page.fill("#findText","")
    page.locator(".cue input").last.check()
    shot("transcript")
    click("makeRange")
    expect(page.locator(".clip")).to_have_count(4)
    expect(page.locator("#start")).to_have_value("00:10.300")
    expect(page.locator("#end")).to_have_value("00:17.920")
    expect(page.locator("#subs")).to_have_text("Субтитры · 2")
    click("moments")
    with page.expect_download() as dl:
        click("downloadTrack")
    assert "экспозиции" in dl.value.path().read_text(encoding="utf-8")
    click("findTab")
    page.select_option("#strategy","text")
    page.fill("#topics","экспозиции")
    page.fill("#aim","10")
    click("suggest")
    expect(page.locator(".moment")).to_have_count(1)
    shot("moments")
    page.locator(".moment button").click()
    expect(page.locator("#backToPicks")).to_be_visible()
    click("backToPicks")
    click("addPicks")
    expect(page.locator(".clip")).to_have_count(5)
    click("undo")
    expect(page.locator(".clip")).to_have_count(4)
    click("redo")
    with page.expect_download() as dl:
        click("project")
    project=json.loads(dl.value.path().read_bytes())
    assert len(project["transcript"])==3 and project["clips"][-1]["follow"]
    assert project["clips"][-1]["cues"]==[]
    page.reload()
    expect(page.locator(".clip")).to_have_count(5)
    click("moments")
    expect(page.locator(".cue textarea").nth(1)).to_have_value("Проверим настройки экспозиции.")
    click("close")

    if Path("dist/intelligence/semantic.onnx").exists():
        srt.write_text("1\n00:00:00,000 --> 00:00:05,000\nЗа окном уже давно пошёл снег.\n\n"
                       "2\n00:00:06,000 --> 00:00:11,000\nСпособы экономить деньги и тратить меньше.\n\n"
                       "3\n00:00:12,000 --> 00:00:17,000\nФутболисты вышли на поле.\n",encoding="utf-8")
        click("moments")
        page.set_input_files("#wholeSrt",srt)
        expect(page.locator(".cue textarea").first).to_have_value("За окном уже давно пошёл снег.")
        click("findTab")
        page.select_option("#strategy","meaning")
        page.fill("#aim","5")
        page.fill("#limit","1")
        page.fill("#topics","Как уменьшить расходы?")
        click("suggest")
        expect(page.locator(".moment p")).to_contain_text("экономить",timeout=60000)
        shot("semantic")
        page.fill("#topics","")
        click("suggest")
        expect(page.locator(".moment")).to_have_count(1,timeout=60000)
        page.fill("#topics","Как уменьшить расходы?")
        click("suggest")
        expect(page.locator(".moment p")).to_contain_text("экономить",timeout=60000)
        click("addPicks")
        expect(page.locator("#start")).to_have_value("00:06.000")
        page.select_option("#subtitleMode","single")
        click("copyMode")
        with page.expect_download() as dl:
            click("project")
        assert all(c["subtitles"]=="single" for c in json.loads(dl.value.path().read_bytes())["clips"])

    def voice(wav, language, cancel):
        video=root/("Звук "+language+".mp4")
        sp.check_call(["ffmpeg","-v","error","-f","lavfi","-i","color=c=blue:s=640x360:r=25",
                       "-i",str(wav),"-shortest","-c:v","libx264","-preset","ultrafast",
                       "-c:a","aac","-movflags","+faststart",str(video)])
        click("replace")
        page.fill("#path", str(video))
        confirm()
        click("moments")
        page.select_option("#lang",language)
        if cancel:
            click("recognize")
            click("stopSpeech")
            expect(page.locator("#speechInfo")).to_contain_text("Остановлено",timeout=30000)
        click("recognize")
        expect(page.locator(".cue").first).to_be_visible(timeout=120000)
        words=" ".join(field.input_value() for field in page.locator(".cue textarea").all())
        print(language,words.encode("ascii","backslashreplace"))
        shot("whisper-"+language)
        return words.lower()

    if Path("whisper-src/samples/jfk.wav").exists():
        assert "country" in voice("whisper-src/samples/jfk.wav","en",True)
        click("close")
        with page.expect_download() as dl:
            click("project")
        timed=json.loads(dl.value.path().read_bytes())["transcript"]
        print("Token timestamps",[(q["start"],q.get("beats",[])) for q in timed])
        assert any(len(q.get("beats",[]))>=2 for q in timed)
        if Path("sample-ru.wav").exists():
            words=voice("sample-ru.wav","ru",False)
            assert any(word in words for word in ("сегодня","погода","город","завтра","солнце"))
            click("close")
        click("export")
        page.select_option("#height","960")
        click("confirm")
        expect(page.locator("#progress")).to_have_text("Завершено · 1 из 1", timeout=90000)
        click("close")
        runs=[json.loads(path.read_bytes()) for path in root.glob("Reels-*/clips.json")]
        assert any(len(run["clips"])==1 and run["clips"][0]["cues"] for run in runs)
    from motion import marker
    click("replace")
    page.fill("#path",str(marker(root)))
    confirm()
    click("follow")
    target=page.locator("#aimFrame")
    expect(target).to_be_visible()
    rect=target.bounding_box()
    target.click(position=dict(x=.2*rect["width"],y=.5*rect["height"]))
    shot("target")
    click("analyze")
    expect(page.locator("dialog")).to_be_hidden()
    expect(page.locator("#focusDetails")).to_be_visible()
    expect(page.locator("#x")).to_be_disabled()
    shot("follow")
    click("undo")
    expect(page.locator("#x")).to_be_enabled()
    click("redo")
    with page.expect_download() as dl:
        click("project")
    motion=json.loads(dl.value.path().read_bytes())["clips"][0]["motion"]
    assert len(motion)>=3 and max(x for _,x in motion)>.72
    page.reload()
    expect(page.locator("#focusDetails")).to_be_visible()
    click("unfollow")
    expect(page.locator("#x")).to_be_enabled()
    if Path("dialogue.avi").exists():
        source=root/"dialogue.mp4"
        sp.check_call(["ffmpeg","-v","error","-i","dialogue.avi","-c:v","libx264","-pix_fmt","yuv420p",
                       "-preset","veryfast","-c:a","aac","-movflags","+faststart",str(source)])
        click("replace")
        page.fill("#path",str(source))
        confirm()
        click("speaker")
        click("runSpeaker")
        expect(page.locator("dialog")).to_be_hidden(timeout=120000)
        expect(page.locator("#turns button").first).to_be_visible()
        page.locator("#turns button").first.click()
        with page.expect_download() as dl:
            click("project")
        clip=json.loads(dl.value.path().read_bytes())["clips"][0]
        print("Speaker turns",clip["turns"],"motion points",len(clip["motion"]))
        assert 1<=len(clip["turns"])<=6 and len(clip["motion"])>=2
        assert clip["turns"][0][1]>.6
        click("export")
        page.select_option("#height","960")
        click("confirm")
        expect(page.locator("#progress")).to_have_text("Завершено · 1 из 1", timeout=90000)
        click("close")
        click("undo")
        expect(page.locator("#turns button")).to_have_count(0)
        # A controlled split screen uses the same face on both sides. One
        # side is held still, then the speaking side changes at exactly 5 s.
        sides=root/"Смена стороны.mp4"
        filters=("[0:v]crop=240:360:400:0,pad=320:360:40:0,split=3[v1][v2][v3];"
                 "[v1]trim=end_frame=1,tpad=stop_mode=clone:stop_duration=10,split=2[a][b];"
                 "[a][v2]overlay=enable='lt(t,5)'[left];[b][v3]overlay=enable='gte(t,5)'[right];"
                 "[left][right]hstack[v]")
        sp.check_call(["ffmpeg","-v","error","-i",str(source),"-t","10","-filter_complex",filters,
                       "-map","[v]","-map","0:a:0","-c:v","libx264","-preset","veryfast",
                       "-c:a","aac",str(sides)])
        click("replace")
        page.fill("#path",str(sides))
        confirm()
        click("import")
        page.fill("#times","00:00 - 00:10 Весь клип\n00:01 - 00:09 Отрывок")
        page.uncheck("#append")
        confirm()
        click("speaker")
        page.select_option("#speakerSelect","batch")
        click("runSpeaker")
        expect(page.locator("dialog")).to_be_hidden(timeout=120000)
        with page.expect_download() as dl:
            click("project")
        pair=json.loads(dl.value.path().read_bytes())["clips"]
        assert len(pair)==2
        for c in pair:
            print("Controlled switch", c["start"], c["turns"])
            first,second=c["turns"]
            assert first[1]<.35 and second[1]>.65 and abs(second[0]-5000)<=750
            assert c["motion"][0][1]<.35 and c["motion"][-1][1]>.65
        click("undo")
        with page.expect_download() as dl:
            click("project")
        assert all(not c.get("motion") for c in json.loads(dl.value.path().read_bytes())["clips"])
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
