"""A single local request. Never return paths, URLs or decoder diagnostics."""
import json
from pathlib import Path
import sys


def send(data):
    print(json.dumps(data,ensure_ascii=True,allow_nan=False),flush=True)


def main():
    job=json.loads(sys.stdin.buffer.read())
    stop=Path(job["cache"])/"cancel"
    last=-1
    def report(progress):
        nonlocal last
        if stop.exists():
            raise InterruptedError
        if progress!=last:
            last=progress
            send({"progress":progress})
    report(1)
    if job["op"]=="meaning":
        from meaning import search
        result=search(job,report)
    else:
        from speakers import analyze
        result=analyze(job,report)
    report(100)
    send({"result":result})


if __name__=="__main__":
    try:
        main()
    except InterruptedError:
        send({"error":"Анализ остановлен"})
    except ValueError as exc:
        message=str(exc)
        send({"error":message if message.startswith(("Не удалось ","В выбранном ")) else "Не удалось выполнить анализ."})
    except Exception as exc:
        send({"error":f"Ошибка локального анализа ({type(exc).__name__}). Проверьте комплект intelligence."})
