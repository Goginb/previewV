"""Offline contract check using actual Vista and a recording Cerebro database."""
from contextlib import closing
import importlib.util
import sqlite3
import json
import subprocess
from unittest.mock import patch
from pycerebro.cclib import hash16_64
from pathlib import Path
from tempfile import TemporaryDirectory

module = Path(__file__).resolve().parents[1] / "electron/main/mirada_review.py"
spec = importlib.util.spec_from_file_location("native_review",module)
review = importlib.util.module_from_spec(spec)
spec.loader.exec_module(review)


class Database:
    def __init__(self):
        self.rows = []
        self.attachments = {}
        self.status = 3
        self.fail_upload = False
        self.fail_status = False
        self.has_child = True
        self.has_owner = True

    def task_by_url(self,url):
        assert url == "/Fixture/episodes/SH"
        return (1,)

    def task_children(self,tid):
        if tid == 53: return []
        if tid == 42:
            if not self.has_child: return []
            row=[None]*40
            row[1],row[4],row[36]=53,"compositing",self.status
            return [row]
        assert tid == 1
        row = [None]*40
        row[1],row[4],row[36] = 42,"SH_0010",self.status
        return [row]

    def task_possible_statuses(self,tid):
        return [(None,None),(7,"На доработку"),(3,"Готово")]

    def statuses(self):
        return self.task_possible_statuses(42)

    def task_attachments(self,tid):
        row=[None]*11
        row[1],row[2],row[6],row[8]=77,0,5,"Z:/test/SH_0010_comp_v001.mp4"
        return [row] if tid==53 and self.has_owner else []

    def task_messages(self,tid):
        return self.rows

    def message_attachments(self,mid):
        return self.attachments.get(mid,[])

    def current_user_id(self):
        return 9

    def current_user(self): return (9, "Test Artist")

    def task(self,tid):
        assert tid == 53
        return self.task_children(42)[0]

    def add_review(self,tid,parent,body):
        assert tid == 53 and parent == 77
        mid=len(self.rows)+1
        row=[None]*16
        row[1],row[7],row[13]=mid,body,9
        self.rows.append(row)
        return mid

    def add_attachment(self,mid,carga,path,thumbs,desc,linked):
        assert not linked
        if self.fail_upload:
            raise RuntimeError("mock unavailable storage")
        assert Path(path).suffix == ".mov" and Path(path).read_bytes()[4:8] == b"ftyp"
        subprocess.run([ffmpeg,"-v","error","-i",path,"-f","null","-"],check=True)
        assert thumbs and Path(thumbs[0]).read_bytes()[:2] == b"\xff\xd8"
        row=[None]*11
        row[1],row[2],row[3],row[5],row[6],row[8],row[10]=mid,0,123,"1234",0,Path(path).name,456
        self.attachments[mid]=[row]
        return 123

    proxy = None
    def z_execute(self,read,query,*args):
        if read:
            assert "listMessageUploadStores_json" in query
            return [(json.dumps(dict(stores=[dict(localaddr="test:1",webport=1,unid=1)])),)]
        mid,gid,digest,tag,size,name,description,flags = args
        assert "attachNew_01" in query and gid==123 and tag==4 and size>0 and not name
        row=[None]*11
        row[2],row[3],row[5],row[6],row[9]=0,gid,digest,tag,description
        self.attachments[mid].append(row)

    def task_set_status(self,tid,status):
        assert tid == 53 and self.attachments
        if self.fail_status:
            raise RuntimeError("mock unavailable status")
        self.status=status


with TemporaryDirectory() as tmp:
    mark=dict(shot="sh_10",frame=2,endFrame=5,comment="Правка <края>",strokes=[dict(color="#ff4040",points=[[.2,.2],[.9,.9]])])
    clip=dict(name="SH_10",path=str(Path(tmp)/"SH_0010_comp_v001.mp4"),frames=32,fps=24,width=160,height=90,marks=[mark])
    ffmpeg=str(module.parents[2] / "node_modules/ffmpeg-static/ffmpeg.exe")
    subprocess.run([ffmpeg,"-v","error","-f","lavfi","-i","color=blue:size=160x90:rate=24","-frames:v","32",clip["path"]],check=True)
    original = Path(tmp)/"artist.mov"
    subprocess.run([ffmpeg,"-v","error","-i",clip["path"],"-c","copy",str(original)],check=True)
    movie, thumbs = review.make_review_movie(dict(clip,path=str(original)), Path(tmp), ffmpeg)
    assert movie == original and thumbs, "Original artist MOV is attached directly"
    group=dict(name="SH_10",id="sh_10",clips=[clip])
    db=Database()
    def run(action):
        def upload(store, path, target):
            if db.fail_review: raise RuntimeError("storage offline")
            assert Path(path).suffix==".lista" and ".mov." in Path(path).name
            with closing(sqlite3.connect(path)) as actual:
                assert actual.execute("select count(*) from versions").fetchone()[0] == 0
                assert actual.execute("select task_id,id from files").fetchone() == (53,456)
                assert actual.execute("select frame,duration,comment,user_id from comments").fetchone() == (1,4,mark["comment"],9)
            session = review.vista.Vista(temp_dir=tmp)
            try:
                session.create_lista(lista_path=str(Path(tmp)/"reopened.lista"))
                session.add_file(id=456)
                session.add_version(file_id=456,id=456)
                session.query("INSERT INTO users(id,firstname) VALUES (?,?)", (9,"Test Artist"))
                session.import_lista(path,456)
                assert session.query("select frame,duration,data from bitmaps")[0] == (1,4,review.vector(mark["strokes"][0],160,90))
                assert session.query("select comment from comments")[0][0] == mark["comment"]
            finally: session.close_lista()
            return hash16_64("0123456789ABCDEF" * 4)
        with patch("pycerebro.cargador.Cargador.upload", upload):
            return review.deliver(db,dict(action=action,ffmpeg=ffmpeg,directory=str(Path(tmp)/"Fixture/episodes/SH")),group)
    def plan(status,repeat=False):
        p=run("prepare")
        group["selection"]=dict(task=p["task"],counts=p["counts"],status=status,repeat=repeat)
        return p
    assert plan(7)["options"][0]["id"] == 7 and not db.rows
    db.fail_upload=True
    try: run("send")
    except RuntimeError: pass
    assert len(db.rows)==1 and db.status==3 and not db.attachments
    db.fail_upload=False
    db.fail_review=True
    try: run("send")
    except ValueError: pass
    assert len(db.rows)==1 and len(db.attachments[1])==1 and db.status==3
    db.fail_review=False
    assert run("send")["sent"] == 1 and len(db.rows)==1 and db.status==7
    assert mark["comment"] not in db.rows[0][7] and "PV-" in db.rows[0][7]
    db.rows[0][7]=db.rows[0][7].split("<!--")[0]
    assert next(iter(plan(3)["counts"].values()))==1
    assert run("send")["skipped"]==1 and len(db.rows)==1 and db.status==3
    plan(7,True)
    db.fail_status=True
    try: run("send")
    except ValueError as err: assert "Смена статуса" in str(err)
    else: raise AssertionError("missing status error")
    assert len(db.rows)==2 and db.status==3
    db.fail_status=False
    plan(7)
    assert run("send")["sent"]==0 and db.status==7
    plan(3,True)
    group["selection"]["task"]=555
    try: run("send")
    except ValueError: pass
    else: raise AssertionError("wrong task written")
    assert len(db.rows)==2
    db.has_child=True
    assert run("prepare")["task"]==53, "original attachment routes to a task within this shot"
    for invalid in [42,999]:
        group["target"]=invalid
        for action in ["prepare","send"]:
            try: run(action)
            except ValueError: pass
            else: raise AssertionError("root or unrelated target accepted")
    del group["target"]
    db.has_owner=False
    assert run("prepare")["needsTarget"]
    try: run("send")
    except ValueError: pass
    else: raise AssertionError("unconfirmed destination accepted")
    group["target"]=53
    assert run("prepare")["task"]==53
    db.has_child=False
    try: run("prepare")
    except ValueError: pass
    else: raise AssertionError("empty shot offered as fallback")
print("PASS: MOV and re-imported native Vista review with editable vector, range and text, targeted attachment, permitted status, duplicates, partial failure and retry")
