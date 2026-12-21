
import os, subprocess, pathlib, sqlite3, time, json, shutil, urllib.request, hashlib, tarfile
release=pathlib.Path("/opt/modeltool-ops/releases/v0.2.3-99b138b")
image="modeltool-release:0.2.3-99b138b"
def run(*cmd):
    subprocess.run(cmd,check=True)
run("tar","-xzf",str(release/"source.tar.gz"),"-C",str(release))
(release/"Dockerfile").write_text("FROM modeltool-release:0.2.2-8827e0b\nUSER root\nCOPY . /app\nUSER 10001:10001\n")
(release/".dockerignore").write_text("source.tar.gz\nDockerfile\n.dockerignore\n")
run("docker","build","--network=none","--memory=768m","-t",image,str(release))
run("docker","run","--rm","--network","none","--read-only","--tmpfs","/tmp:rw,noexec,nosuid,size=64m",image,"python","-c","from fastapi.testclient import TestClient; from backend.app import create_app; c=TestClient(create_app('/tmp/smoke'),base_url='http://127.0.0.1'); assert c.get('/api/health').status_code==200; r=c.get('/api/public/stability'); assert r.status_code==200, r.text; print('Isolated service smoke test passed')")
print("BUILD_AND_SMOKE_OK",flush=True)
backup=pathlib.Path("/opt/modeltool-ops/backups/v0.2.3-"+time.strftime("%Y%m%d-%H%M%S",time.gmtime()))
backup.mkdir(mode=0o700)
units={}
for name in ("modeltool-web","modeltool-worker"):
    path=pathlib.Path("/etc/systemd/system/"+name+".service")
    units[name]=path.read_text()
    (backup/(name+".service")).write_text(units[name])
src=sqlite3.connect("file:/var/lib/modeltool/operations.sqlite3?mode=ro",uri=True)
backup_temp="/var/lib/modeltool/release-backups/"+backup.name+".sqlite3"
run("docker","exec","modeltool-web","python","-c","import sqlite3; s=sqlite3.connect('file:/var/lib/modeltool/operations.sqlite3?mode=ro',uri=True); d=sqlite3.connect("+repr(backup_temp)+"); s.backup(d); d.close(); s.close()")
shutil.move(backup_temp,str(backup/"operations.sqlite3"))
counts=json.loads(subprocess.check_output(["docker","exec","modeltool-web","python","-c","import sqlite3,json; c=sqlite3.connect('file:/var/lib/modeltool/operations.sqlite3?mode=ro',uri=True); print(json.dumps(dict(c.execute('select status,count(*) from jobs group by status').fetchall())))"]))
running=counts.get("running",0)
src.close()
shutil.copy2("/var/lib/modeltool/encryption.key",backup/"encryption.key")
with tarfile.open(backup/"uploads.tar.gz","w:gz") as tar: tar.add("/var/lib/modeltool/uploads",arcname="uploads")
os.chmod(backup/"operations.sqlite3",0o600)
(backup/"release.json").write_text(json.dumps({"image":image,"jobs_before":counts,"commit":"99b138b"}))
print("BACKUP_OK",str(backup),"jobs",counts,flush=True)
if running: raise RuntimeError("Worker has active jobs; keep old service until idle")
switched=False
try:
    # Stop only this project's idle worker. Keep scheduling settings and queue intact.
    run("systemctl","stop","modeltool-worker")
    for name,body in units.items():
        import re
        updated,n=re.subn(r"modeltool-release:[^\s]+",image,body)
        assert n==1
        pathlib.Path("/etc/systemd/system/"+name+".service").write_text(updated)
    switched=True
    run("systemctl","daemon-reload")
    run("systemctl","restart","modeltool-web")
    ready=False
    for _ in range(45):
        try:
            with urllib.request.urlopen("http://127.0.0.1:8767/api/health",timeout=3) as response:
                if json.load(response).get("ok"): ready=True; break
        except Exception: time.sleep(1)
    assert ready,"Web health check failed"
    with urllib.request.urlopen("http://127.0.0.1:8767/api/public/stability",timeout=30) as response:
        data=json.load(response)
    run("docker","run","--rm","--network","none","--user","10001:10001","--read-only","--tmpfs","/tmp:rw,noexec,nosuid,size=64m","-v","/var/lib/modeltool:/var/lib/modeltool:rw",image,"python","-m","backend.report_corrections","--data-dir","/var/lib/modeltool","--apply")
    print("STABILITY_API_OK",len(data.get("stations",[])),len(data.get("models",[])),flush=True)
    run("systemctl","start","modeltool-worker")
    time.sleep(2)
    run("systemctl","is-active","modeltool-web","modeltool-worker")
    print("DEPLOY_OK",image,flush=True)
except Exception:
    if switched:
        for name,body in units.items(): pathlib.Path("/etc/systemd/system/"+name+".service").write_text(body)
        run("systemctl","daemon-reload"); run("systemctl","restart","modeltool-web")
    run("systemctl","start","modeltool-worker")
    print("ROLLED_BACK_SERVICE_IMAGES",flush=True)
    raise
