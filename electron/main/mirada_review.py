"""PreviewV native Mirada files and Cerebro delivery through the installed desktop SDK."""
from contextlib import closing
import hashlib
import html
import json
import os
import re
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from pycerebro import dbtypes, vista


def vector(stroke, width, height):
    rgb = bytes.fromhex(stroke["color"][1:])
    points = [(x * width, y * height) for x, y in stroke["points"]]
    if len(points) == 1:
        points.append((points[0][0] + .01, points[0][1]))
    # QDataStream Qt 5.15: width, RGB QColor, QPainterPath elements, subpath and fill rule.
    data = struct.pack(">db5Hi", min(width, height) * .009, 1, 65535,
                       *(v * 257 for v in rgb), 0, len(points))
    return data + b"".join(struct.pack(">idd", int(i > 0), x, y)
                           for i, (x, y) in enumerate(points)) + struct.pack(">ii", 0, 0)


def write_lista(path, clips, task_id=None, task_path=None, first_id=1, review_path=None, author=None):
    project = vista.Vista(temp_dir=str(Path(path).parent))
    try:
        project.create_lista(lista_path=str(path))
        for table in ("onion_skin", "viewport", "render"):
            project.query("INSERT INTO " + table + " DEFAULT VALUES")
        project.query(vista.ListaTools(vista.Vista.VERSION).insert())
        user = project.query("SELECT id FROM cur_user")[0][0]
        if author:
            user = author[0]
            project.query("INSERT OR REPLACE INTO users(id,firstname) VALUES (?,?)", (user,author[1]))
        for file_id, clip in enumerate(clips, first_id):
            item = project.add_file(id=file_id)
            item.name = Path(clip["path"]).name
            item.duration, item.fps = clip["frames"], int(clip["fps"])
            version = project.add_version(file_id=file_id, id=file_id)
            version.name, version.path = item.name, clip["path"]
            version.duration, version.fps = item.duration, item.fps
            project.query("UPDATE versions SET flags=19 WHERE id=?", (file_id,))
            if task_id:
                project.query("UPDATE files SET task_id=?,task_name=?,url=? WHERE id=?",
                              (task_id, clip["name"], "cerebro:" + task_path + "?tid=" + str(task_id), file_id))
            project.insert_ab(file_id, file_id)
            project.query("INSERT INTO file_order(file_id) VALUES (?)", (file_id,))
            w, h = clip["width"], clip["height"]
            for cid, mark in enumerate(clip["marks"], 1):
                frame = mark["frame"] - 1
                duration = mark.get("endFrame", mark["frame"]) - frame
                if frame < 0 or frame + duration > item.duration or duration < 1:
                    raise ValueError(clip["name"] + " · диапазон выходит за длину исходника")
                first = mark["strokes"][0]["points"][0]
                project.query("INSERT INTO comments(file_id,comment_id,number_comment,create_utc,frame,duration,version_id,user_id,mark_x,mark_y,comment) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                              (file_id,cid,cid,int(time.time()*1000),frame,duration,file_id,user,
                               (first[0]-.5)*w,(.5-first[1])*h,mark.get("comment","")))
                for n, stroke in enumerate(mark["strokes"],1):
                    project.query("INSERT INTO bitmaps(file_id,comment_id,number_bitmap,type,frame,duration,version_id,pos_x,pos_y,pos_z,width,height,data) VALUES (?,?,?,2,?,?,?,?,?,?,?,?,?)",
                                  (file_id,cid,n,frame,duration,file_id,-w/2,h/2,n,w,h,vector(stroke,w,h)))
        project.query("INSERT INTO cur_state(file_id,frame) VALUES(?,0)", (first_id,))
        project.query("UPDATE api SET sending_type=0,flags=0")
        if review_path:
            project.query("UPDATE comments SET flags=flags|4")

    finally:
        project.close_lista()
    with closing(sqlite3.connect(path)) as check:
        if check.execute("PRAGMA foreign_key_check").fetchall():
            raise ValueError("Нарушены ссылки внутри рецензии Mirada")
        if review_path:
            # A native tag-4 review carries only per-file annotations, user records and the format table.
            # Vista.export_lista in the desktop SDK attaches the source on the wrong SQLite connection.
            with closing(sqlite3.connect(review_path)) as out:
                check.backup(out)
                keep = {"format","files","users","comments","bitmaps","answers","comments_watched"}
                tables = out.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
                for (table,) in tables:
                    if table not in keep and not table.startswith("sqlite_"):
                        out.execute('DELETE FROM "' + table.replace('"','""') + '"')
                out.commit()


def marker_key(mark, path):
    payload = mark.get("uid") or [os.path.normcase(os.path.normpath(path)),mark["shot"],mark["frame"]]
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return "PV-" + digest[:24]


def shot_target(db, scene_dir, shot, cache=None):
    parts = Path(scene_dir).parts
    idx = next((i for i in range(len(parts)-1,0,-1) if parts[i].lower()=="episodes"),None)
    if idx is None or not 1 <= len(parts)-idx-1 <= 2:
        raise ValueError("Не удалось определить проект и сцену")
    parent = "/" + "/".join(parts[idx-1:])
    if any(c in shot for c in "/\\") or shot in ("", ".", ".."):
        raise ValueError("Некорректное имя шота")
    cache = cache if cache is not None else {}
    if parent not in cache:
        parent_id = db.task_by_url(parent)
        if not parent_id or not parent_id[0]:
            raise ValueError("Сцена не найдена в Cerebro · " + parent)
        cache[parent] = db.task_children(parent_id[0])
    rows = cache[parent]
    def key(s):
        return re.sub(r"([_-])0+(\d+)(?=$|[_-])",r"\1\2",s.casefold())
    names = [shot]
    if len(parts)-idx-1 == 2:
        episode = re.fullmatch(r"(?:ep(?:isode)?[_ -]?)?(\d+)",parts[idx+1],re.I)
        if episode:
            names.append(episode[1] + "_" + shot)
    matches = [r for r in rows if r[4].casefold() == shot.casefold()]
    if not matches:
        matches = [r for r in rows if any(key(r[4]) == key(n) for n in names)]
    if len(matches) != 1:
        raise ValueError("Шот не найден однозначно в " + parent)
    row = matches[0]
    return row[1], parent + "/" + row[4], row[36]


def history(db, tid):
    rows = db.task_messages(tid)
    seen = {}
    pending = {}
    for row in rows:
        text = row[7] or ""
        keys = set(re.findall(r"\bPV-[a-f0-9]{24}\b",text))
        if not keys:
            continue
        attachments = [a for a in db.message_attachments(row[1]) if not a[2]]
        reviewed = {a[3] for a in attachments if a[6] == dbtypes.ATTACHMENT_TAG_REVIEW and a[5]}
        attached = any(a[6] == dbtypes.ATTACHMENT_TAG_FILE and
                       (str(a[8]).lower().endswith(".lista") or
                        (a[3] in reviewed and str(a[8]).lower().endswith(".mov"))) for a in attachments)
        if attached:
            for key in keys:
                seen[key] = seen.get(key,0)+1
        elif row[13] == db.current_user_id():
            pending[(frozenset(keys),text)] = row[1]
    return rows, seen, pending


def make_review_movie(clip, directory, ffmpeg):
    source = Path(clip["path"])
    movie = source if source.suffix.lower() == ".mov" else directory / (source.stem + ".mov")
    def encode(args):
        return subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-y", *map(str,args)],
                              stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).returncode == 0
    if movie != source:
        inputs = ["-i", source, "-map", "0:V:0", "-map", "0:a:0?"]
        if not encode([*inputs, "-c", "copy", "-movflags", "+faststart", movie]):
            if not encode([*inputs, "-c:v", "libx264", "-pix_fmt", "yuv444p", "-fps_mode", "passthrough",
                           "-c:a", "aac", "-movflags", "+faststart", movie]):
                raise ValueError("Не удалось подготовить MOV для Mirada · " + source.name)
    thumb = directory / "preview.jpg"
    thumbnails = [str(thumb)] if encode(["-i", movie, "-map", "0:V:0", "-frames:v", "1",
                                         "-vf", "scale=512:512:force_original_aspect_ratio=decrease", thumb]) else []
    return movie, thumbnails


def upload_review(db, message, group_id, path):
    from pycerebro.cargador import Cargador
    from pycerebro.cclib import hash64_16
    rows = db.z_execute(True, 'select "listMessageUploadStores_json"(?::bigint,0)', message)
    sites = json.loads(rows[0][0]) if rows else {}
    last_error = None
    for site in sites.get("stores", []):
        for host in dict.fromkeys([str(site.get("localaddr") or "").split(":")[0], site.get("dns_name")]):
            if not host:
                continue
            store = Cargador(dict(host=host, http_port=site["webport"], unid=site["unid"], key=site.get("storage_key")))
            if host == site.get("dns_name") and db.proxy:
                store.set_proxy(db.proxy)
            try:
                digest = hash64_16(store.upload(str(path), sites.get("path") or "review.cache"))
            except Exception as err:
                last_error = err
                continue
            if digest:
                db.z_execute(False, 'select "attachNew_01"(?::bigint,?::integer,?,?::integer,?::bigint,?,?,?::integer)',
                             message, group_id, digest, dbtypes.ATTACHMENT_TAG_REVIEW, path.stat().st_size, "", "", 0)
                return
    raise ValueError("Хранилище Cerebro не подтвердило загрузку рецензии.") from last_error


def attach_movie_review(db, message, movie, thumbs, clip, tid, url, directory):
    def parts():
        return [a for a in db.message_attachments(message) if not a[2]]
    primary = next((a for a in parts() if a[6] == dbtypes.ATTACHMENT_TAG_FILE and a[8] == movie.name), None)
    if not primary:
        gid = db.add_attachment(message, None, str(movie), thumbs, "Mirada", False)
        primary = next((a for a in parts() if a[3] == gid and a[6] == dbtypes.ATTACHMENT_TAG_FILE), None)
    if not primary or not primary[5]:
        raise ValueError("Не удалось подтвердить вложение MOV. Повторите отправку.")
    # Mirada uses the source artist attachment ID for file_id and version_id when reviewing an existing upload.
    source = next((a for a in db.task_attachments(tid) if not a[2] and a[1] != message and
                   a[6] == dbtypes.ATTACHMENT_TAG_FILE and a[5] == primary[5] and a[8] == movie.name), primary)
    review = directory / "review"
    write_lista(directory / "session.lista", [dict(clip,path=str(movie))], tid, url,
                first_id=source[10], review_path=review, author=db.current_user())
    upload_review(db, message, primary[3], review)
    if not any(a[3] == primary[3] and a[6] == dbtypes.ATTACHMENT_TAG_REVIEW and a[5] for a in parts()):
        raise ValueError("Не удалось подтвердить рецензию Mirada. Повторите отправку.")


def deliver(db, request, group):
    tid, url, current = shot_target(db, request["directory"], group["name"], request.setdefault("_parents", {}))
    # Enumerate descendants from the verified shot, excluding the shot itself.
    root_id, root_url = tid, url
    tasks = {}
    waiting = [(root_id, "")]
    while waiting:
        parent_id, prefix = waiting.pop()
        for child in db.task_children(parent_id):
            child_id = child[1]
            if child_id == root_id or child_id in tasks:
                continue
            relative = prefix + child[4]
            tasks[child_id] = (relative, child[36])
            waiting.append((child_id, relative + "/"))
    if not tasks:
        raise ValueError("У шота нет доступной подзадачи для комментария.")
    filenames = {Path(c["path"]).name.casefold() for c in group["clips"]}
    owners = set()
    for task_id in tasks:
        matches = {Path(str(a[dbtypes.ATTACHMENT_DATA_FILE_NAME]).replace(chr(92), "/")).name.casefold()
                   for a in db.task_attachments(task_id)
                   if not a[2] and a[6] in (dbtypes.ATTACHMENT_TAG_FILE, dbtypes.ATTACHMENT_TAG_LINK)}
        if filenames and filenames.issubset(matches):
            owners.add(task_id)
    eligible = owners or set(tasks)
    destinations = [{"id":i,"name":tasks[i][0]} for i in tasks if i in eligible]
    chosen = group.get("target")
    if chosen is not None and chosen not in eligible:
        raise ValueError("Назначение должно быть релевантной подзадачей этого шота.")
    if chosen is None and len(owners) == 1:
        chosen = next(iter(owners))
    if chosen is None:
        if request["action"] != "prepare":
            raise ValueError("Выберите подзадачу исходного дейлика.")
        return dict(id=group["id"],name=group["name"],path=root_url,needsTarget=True,
                    destinations=destinations,options=[],counts={})
    tid, url, current = chosen, root_url + "/" + tasks[chosen][0], tasks[chosen][1]
    choices = {int(r[0]):str(r[1]) for r in db.task_possible_statuses(tid)
               if r[0] is not None and r[1] and not str(r[1]).startswith('---')}
    if current and current not in choices:
        choices.update({r[0]:r[1] for r in db.statuses() if r[0] == current})
    rows, seen, pending = history(db,tid)
    keys = {marker_key(m,c["path"]) for c in group["clips"] for m in c["marks"]}
    counts = {k: seen.get(k,0) for k in sorted(keys)}
    plan = dict(id=group["id"], name=group["name"], task=tid, path=url, counts=counts, destinations=destinations,
                options=[dict(id=i,name=n) for i,n in choices.items()])
    if request["action"] == "prepare":
        return plan
    selection = group["selection"]
    if tid != selection["task"] or counts != selection["counts"]:
        raise ValueError("Задача или отправленные комментарии изменились. Откройте отправку ещё раз.")
    status = selection.get("status")
    if status is not None and status != current and status not in choices:
        raise ValueError("Переход на выбранный статус больше недоступен.")
    clips, lines, included = [], [], set()
    for clip in group["clips"]:
        marks = []
        for mark in clip["marks"]:
            key = marker_key(mark,clip["path"])
            if counts[key] and not selection.get("repeat"):
                continue
            marks.append(mark)
            included.add(key)
            frame = str(mark["frame"])
            if mark.get("endFrame",mark["frame"]) != mark["frame"]:
                frame += "–" + str(mark["endFrame"])
            lines.append("<p><b>"+html.escape(Path(clip["path"]).name)+" · "+frame+"</b><br>"+
                         html.escape(mark.get("comment","")).replace("\n","<br>")+" <small>["+key+"]</small></p>")
        if marks:
            clips.append(dict(clip, marks=marks))
    if clips:
        with tempfile.TemporaryDirectory(prefix="previewv-shot-") as tmp:
            if len(clips) != 1:
                raise ValueError("Каждой версии шота нужна отдельная рецензия.")
            movie, thumbs = make_review_movie(clips[0], Path(tmp), request["ffmpeg"])
            body = "<p>PreviewV</p>"+"".join(lines)
            msg = pending.get((frozenset(included),body))
            if not msg:
                # Reply to the artist's upload when the annotated source is present in this subtask.
                generated = {r[1] for r in rows if "PV-" in (r[7] or "")}
                source_name = Path(clips[0]["path"]).name.casefold()
                parent = next((a[1] for a in reversed(db.task_attachments(tid)) if not a[2] and a[1]
                               and a[1] not in generated and a[6] in (dbtypes.ATTACHMENT_TAG_FILE, dbtypes.ATTACHMENT_TAG_LINK)
                               and Path(str(a[8]).replace(chr(92), "/")).name.casefold() == source_name), None)
                msg = db.add_note(tid, parent or (rows[-1][1] if rows else None), body)
            if not msg:
                raise ValueError("Cerebro не подтвердил создание сообщения.")
            attach_movie_review(db, msg, movie, thumbs, clips[0], tid, url, Path(tmp))
    if status is not None and status != current:
        try:
            db.task_set_status(tid,status)
            if db.task(tid)[36] != status:
                raise ValueError()
        except Exception:
            raise ValueError("Комментарий уже в Cerebro. Смена статуса не подтверждена.")
    return dict(id=group["id"],name=group["name"],sent=len(included),skipped=len(keys-included),status=status)


def run(request):
    if request["action"] == "lista":
        write_lista(request["output"],request["clips"])
        return True
    from pycerebro import database
    db = database.Database()
    if db.connect_from_cerebro_client() != db.CLIENT_CONNECTED:
        raise ValueError("Откройте Cerebro и войдите в свой аккаунт.")
    results = []
    for group in request["groups"]:
        try:
            results.append(deliver(db,request,group))
        except Exception as err:
            msg = str(err) if isinstance(err, ValueError) else "Cerebro не подтвердил операцию. Проверьте соединение и права."
            results.append(dict(id=group["id"],name=group["name"],error=msg))
    return results


if __name__ == "__main__":
    try:
        with open(sys.argv[1],encoding="utf-8") as f:
            result = run(json.load(f))
        print(json.dumps(dict(result=result)))
    except Exception as err:
        print(json.dumps(dict(error=str(err) if isinstance(err,ValueError) else "Ошибка SDK Mirada / Cerebro")))
