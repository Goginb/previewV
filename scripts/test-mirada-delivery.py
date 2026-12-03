"""Offline contract check using actual Vista and a recording Cerebro database."""
from contextlib import closing
import importlib.util
import sqlite3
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
        row[2],row[6],row[8]=0,5,"Z:/test/SH_0010_comp_v001.mp4"
        return [row] if tid==53 and self.has_owner else []

    def task_messages(self,tid):
        return self.rows

    def message_attachments(self,mid):
        return self.attachments.get(mid,[])

    def current_user_id(self):
        return 9

    def task(self,tid):
        assert tid == 53
        return self.task_children(42)[0]

    def add_note(self,tid,parent,body):
        assert tid == 53
        mid=len(self.rows)+1
        row=[None]*16
        row[1],row[7],row[13]=mid,body,9
        self.rows.append(row)
        return mid

    def add_attachment(self,mid,carga,path,thumbs,desc,linked):
        assert not linked
        if self.fail_upload:
            raise RuntimeError("mock unavailable storage")
        with closing(sqlite3.connect(path)) as db:
            assert db.execute("select task_id from files").fetchone()[0] == 53
            assert db.execute("select path from versions").fetchone()[0].endswith("v001.mp4")
            assert db.execute("select duration from comments").fetchone()[0] == 4
            assert db.execute("select count(*) from bitmaps where type=2 and frame=1 and duration=4").fetchone()[0] == 1
            assert db.execute("pragma integrity_check").fetchone()[0] == "ok"
        row=[None]*11
        row[2],row[6],row[8]=0,0,Path(path).name
        self.attachments[mid]=[row]
        return 123

    def task_set_status(self,tid,status):
        assert tid == 53 and self.attachments
        if self.fail_status:
            raise RuntimeError("mock unavailable status")
        self.status=status


with TemporaryDirectory() as tmp:
    mark=dict(shot="sh_10",frame=2,endFrame=5,comment="Правка <края>",strokes=[dict(color="#ff4040",points=[[.2,.2],[.9,.9]])])
    clip=dict(name="SH_10",path=str(Path(tmp)/"SH_0010_comp_v001.mp4"),frames=32,fps=24,width=160,height=90,marks=[mark])
    group=dict(name="SH_10",id="sh_10",clips=[clip])
    db=Database()
    def run(action):
        return review.deliver(db,dict(action=action,directory=str(Path(tmp)/"Fixture/episodes/SH")),group)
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
    assert run("send")["sent"] == 1 and len(db.rows)==1 and db.status==7
    assert "&lt;края&gt;" in db.rows[0][7]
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
print("PASS: real Vista file with editable vector, range and text, targeted attachment, permitted status, duplicates, partial failure and retry")
