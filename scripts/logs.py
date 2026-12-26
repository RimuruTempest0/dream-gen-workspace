r"""Prints app_logs rows and the latest tasks from a COPY of an ImageWorkbench data folder.

Run through scripts\logs.ps1, which makes the copy:  python -I logs.py <copy-dir> <since> <tasks> <limit>
<since> is an ISO time (a time without a zone counts as local) or HH:mm today (local).
"""
import datetime
import json
import re
import sqlite3
import sys

STORED = "%Y-%m-%dT%H:%M:%S.000000000Z"


def parse_since(text):
    text = text.strip()
    if re.fullmatch(r"\d{1,2}:\d{2}", text):
        hour, minute = (int(part) for part in text.split(":"))
        moment = datetime.datetime.now().astimezone().replace(hour=hour, minute=minute, second=0, microsecond=0)
    else:
        moment = datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))
        if moment.tzinfo is None:
            moment = moment.astimezone()
    return moment.astimezone(datetime.timezone.utc)


def one_line(value, limit):
    text = " ".join(str(value or "").split())
    return text if len(text) <= limit else text[: limit - 3] + "..."


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    copy_dir, since_text, task_count, limit = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    since = parse_since(since_text)
    # The copy is a scratch folder, so SQLite may recover its WAL there.
    db = sqlite3.connect(copy_dir.replace("\\", "/") + "/app.db")
    db.text_factory = lambda raw: raw.decode("utf-8", "replace")

    print("times are UTC; since %s" % since.strftime(STORED))
    rows = db.execute(
        "SELECT time, level, source, related_id, message FROM app_logs WHERE time >= ? ORDER BY id DESC LIMIT ?",
        (since.strftime(STORED), limit),
    ).fetchall()
    print("=== app_logs (%d rows, oldest first%s) ===" % (len(rows), ", newest %d" % limit if len(rows) == limit else ""))
    for time, level, source, related_id, message in reversed(rows):
        print("%s\t%s\t%s\t%s\t%s" % (time, level, source, related_id, message))

    for kind, label in (("task", "tasks"), ("video_task", "video tasks")):
        recent = db.execute(
            "SELECT body FROM objects WHERE kind=? ORDER BY json_extract(body,'$.updatedAt') DESC LIMIT ?",
            (kind, task_count),
        ).fetchall()
        print("=== %s (%d most recently updated) ===" % (label, len(recent)))
        for (body,) in recent:
            task = json.loads(body)
            print(
                "%s\t%s\t%s\t%s\thttp=%s\t%s"
                % (
                    task.get("updatedAt", ""),
                    task.get("status", ""),
                    task.get("id", ""),
                    task.get("model", ""),
                    task.get("httpStatus", ""),
                    one_line(task.get("error"), 160),
                )
            )


main()
