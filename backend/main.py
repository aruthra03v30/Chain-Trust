import os, sqlite3
from datetime import datetime, timedelta, timezone
from fastapi import FastAPI, Depends, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from jose import jwt, JWTError
from passlib.context import CryptContext
from pydantic import BaseModel, Field

DB=os.getenv("DATABASE_PATH","chaintrust.db")
SECRET=os.getenv("JWT_SECRET","dev-only-change-me")
ALG="HS256"
pwd=CryptContext(schemes=["bcrypt"],deprecated="auto")
oauth=OAuth2PasswordBearer(tokenUrl="/api/auth/login")
app=FastAPI(title="ChainTrust API",version="1.0.0")
app.add_middleware(CORSMiddleware,allow_origins=["http://127.0.0.1:5173","http://localhost:5173"],allow_credentials=True,allow_methods=["*"],allow_headers=["*"])
def conn():
    c=sqlite3.connect(DB); c.row_factory=sqlite3.Row; return c
with conn() as c:
    c.executescript("""
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY,client_id INTEGER NOT NULL,title TEXT NOT NULL,description TEXT NOT NULL,budget REAL NOT NULL,status TEXT NOT NULL DEFAULT 'open',freelancer_id INTEGER,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS proposals(id INTEGER PRIMARY KEY,project_id INTEGER NOT NULL,freelancer_id INTEGER NOT NULL,cover_letter TEXT NOT NULL,bid REAL NOT NULL,status TEXT NOT NULL DEFAULT 'pending',created_at TEXT NOT NULL,UNIQUE(project_id,freelancer_id));
    CREATE TABLE IF NOT EXISTS milestones(id INTEGER PRIMARY KEY,project_id INTEGER NOT NULL,title TEXT NOT NULL,amount REAL NOT NULL,status TEXT NOT NULL DEFAULT 'pending',submission TEXT,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS disputes(id INTEGER PRIMARY KEY,project_id INTEGER NOT NULL,raised_by INTEGER NOT NULL,reason TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'open',created_at TEXT NOT NULL);
    """)
def now(): return datetime.now(timezone.utc).isoformat()
def make_token(uid):
    return jwt.encode({"sub":str(uid),"exp":datetime.now(timezone.utc)+timedelta(hours=24)},SECRET,algorithm=ALG)
def user(token:str=Depends(oauth)):
    try: uid=int(jwt.decode(token,SECRET,algorithms=[ALG])["sub"])
    except (JWTError,ValueError,KeyError): raise HTTPException(401,"Invalid or expired token")
    with conn() as c: row=c.execute("SELECT id,name,email,role,created_at FROM users WHERE id=?",(uid,)).fetchone()
    if not row: raise HTTPException(401,"Account not found")
    return dict(row)
def role(u,*roles):
    if u["role"] not in roles: raise HTTPException(403,"Permission denied")
class Signup(BaseModel):
    name:str=Field(min_length=2,max_length=80); email:str; password:str=Field(min_length=8); role:str
class Project(BaseModel):
    title:str=Field(min_length=4,max_length=120); description:str=Field(min_length=20); budget:float=Field(gt=0)
class Proposal(BaseModel):
    cover_letter:str=Field(min_length=10); bid:float=Field(gt=0)
class Milestone(BaseModel):
    title:str; amount:float=Field(gt=0)
class Submission(BaseModel): submission:str=Field(min_length=5)
class Dispute(BaseModel): reason:str=Field(min_length=10)
@app.get("/api/health")
def health(): return {"status":"ok","service":"ChainTrust API"}
@app.post("/api/auth/register",status_code=201)
def register(x:Signup):
    if x.role not in ("client","freelancer"): raise HTTPException(400,"Role must be client or freelancer")
    try:
        with conn() as c: cur=c.execute("INSERT INTO users(name,email,password,role,created_at) VALUES(?,?,?,?,?)",(x.name,x.email.lower(),pwd.hash(x.password),x.role,now())); uid=cur.lastrowid
    except sqlite3.IntegrityError: raise HTTPException(409,"Email already registered")
    return {"access_token":make_token(uid),"token_type":"bearer","user":{"id":uid,"name":x.name,"email":x.email.lower(),"role":x.role}}
@app.post("/api/auth/login")
def login(x:OAuth2PasswordRequestForm=Depends()):
    with conn() as c: row=c.execute("SELECT * FROM users WHERE email=?",(x.username.lower(),)).fetchone()
    if not row or not pwd.verify(x.password,row["password"]): raise HTTPException(401,"Incorrect email or password")
    return {"access_token":make_token(row["id"]),"token_type":"bearer","user":{"id":row["id"],"name":row["name"],"email":row["email"],"role":row["role"]}}
@app.get("/api/auth/me")
def me(u=Depends(user)): return u
@app.get("/api/projects")
def projects(u=Depends(user)):
    with conn() as c: rows=c.execute("SELECT p.*,u.name client_name FROM projects p JOIN users u ON u.id=p.client_id ORDER BY p.id DESC").fetchall()
    return [dict(r) for r in rows]
@app.post("/api/projects",status_code=201)
def create_project(x:Project,u=Depends(user)):
    role(u,"client")
    with conn() as c:
        cur=c.execute("INSERT INTO projects(client_id,title,description,budget,created_at) VALUES(?,?,?,?,?)",(u["id"],x.title,x.description,x.budget,now()))
        return dict(c.execute("SELECT * FROM projects WHERE id=?",(cur.lastrowid,)).fetchone())
@app.post("/api/projects/{pid}/proposals",status_code=201)
def apply(pid:int,x:Proposal,u=Depends(user)):
    role(u,"freelancer")
    with conn() as c:
        p=c.execute("SELECT * FROM projects WHERE id=? AND status='open'",(pid,)).fetchone()
        if not p: raise HTTPException(404,"Open project not found")
        try: cur=c.execute("INSERT INTO proposals(project_id,freelancer_id,cover_letter,bid,created_at) VALUES(?,?,?,?,?)",(pid,u["id"],x.cover_letter,x.bid,now()))
        except sqlite3.IntegrityError: raise HTTPException(409,"You already applied")
        return dict(c.execute("SELECT * FROM proposals WHERE id=?",(cur.lastrowid,)).fetchone())
@app.get("/api/projects/{pid}/proposals")
def proposals(pid:int,u=Depends(user)):
    with conn() as c:
        p=c.execute("SELECT * FROM projects WHERE id=?",(pid,)).fetchone()
        if not p: raise HTTPException(404,"Project not found")
        if p["client_id"]!=u["id"] and u["role"]!="admin": raise HTTPException(403,"Not your project")
        return [dict(r) for r in c.execute("SELECT a.*,b.name freelancer_name FROM proposals a JOIN users b ON b.id=a.freelancer_id WHERE project_id=?",(pid,)).fetchall()]
@app.post("/api/proposals/{proposal_id}/accept")
def accept(proposal_id:int,u=Depends(user)):
    role(u,"client")
    with conn() as c:
        a=c.execute("SELECT * FROM proposals WHERE id=?",(proposal_id,)).fetchone()
        if not a: raise HTTPException(404,"Proposal not found")
        p=c.execute("SELECT * FROM projects WHERE id=?",(a["project_id"],)).fetchone()
        if p["client_id"]!=u["id"]: raise HTTPException(403,"Not your project")
        if p["status"]!="open": raise HTTPException(409,"Project is no longer open")
        c.execute("UPDATE proposals SET status='rejected' WHERE project_id=?",(p["id"],))
        c.execute("UPDATE proposals SET status='accepted' WHERE id=?",(proposal_id,))
        c.execute("UPDATE projects SET status='in_progress',freelancer_id=? WHERE id=?",(a["freelancer_id"],p["id"]))
    return {"message":"Proposal accepted","project_id":p["id"]}
@app.post("/api/projects/{pid}/milestones",status_code=201)
def add_milestone(pid:int,x:Milestone,u=Depends(user)):
    with conn() as c:
        p=c.execute("SELECT * FROM projects WHERE id=?",(pid,)).fetchone()
        if not p: raise HTTPException(404,"Project not found")
        if u["id"] not in (p["client_id"],p["freelancer_id"]) and u["role"]!="admin": raise HTTPException(403,"Not a project member")
        cur=c.execute("INSERT INTO milestones(project_id,title,amount,created_at) VALUES(?,?,?,?)",(pid,x.title,x.amount,now()))
        return dict(c.execute("SELECT * FROM milestones WHERE id=?",(cur.lastrowid,)).fetchone())
@app.get("/api/projects/{pid}/milestones")
def milestones(pid:int,u=Depends(user)):
    with conn() as c:
        p=c.execute("SELECT * FROM projects WHERE id=?",(pid,)).fetchone()
        if not p: raise HTTPException(404,"Project not found")
        if u["id"] not in (p["client_id"],p["freelancer_id"]) and u["role"]!="admin": raise HTTPException(403,"Not a project member")
        return [dict(r) for r in c.execute("SELECT * FROM milestones WHERE project_id=? ORDER BY id",(pid,)).fetchall()]
@app.post("/api/milestones/{mid}/submit")
def submit(mid:int,x:Submission,u=Depends(user)):
    role(u,"freelancer")
    with conn() as c:
        m=c.execute("SELECT * FROM milestones WHERE id=?",(mid,)).fetchone()
        if not m: raise HTTPException(404,"Milestone not found")
        p=c.execute("SELECT * FROM projects WHERE id=?",(m["project_id"],)).fetchone()
        if p["freelancer_id"]!=u["id"]: raise HTTPException(403,"Not the assigned freelancer")
        c.execute("UPDATE milestones SET submission=?,status='submitted' WHERE id=?",(x.submission,mid))
    return {"message":"Work submitted for review"}
@app.post("/api/milestones/{mid}/approve")
def approve(mid:int,u=Depends(user)):
    role(u,"client")
    with conn() as c:
        m=c.execute("SELECT * FROM milestones WHERE id=?",(mid,)).fetchone()
        if not m: raise HTTPException(404,"Milestone not found")
        p=c.execute("SELECT * FROM projects WHERE id=?",(m["project_id"],)).fetchone()
        if p["client_id"]!=u["id"]: raise HTTPException(403,"Not your project")
        if m["status"]!="submitted": raise HTTPException(409,"Milestone is not submitted")
        c.execute("UPDATE milestones SET status='approved' WHERE id=?",(mid,))
    return {"message":"Milestone approved. Release escrow using the smart contract separately."}
@app.post("/api/projects/{pid}/disputes",status_code=201)
def dispute(pid:int,x:Dispute,u=Depends(user)):
    with conn() as c:
        p=c.execute("SELECT * FROM projects WHERE id=?",(pid,)).fetchone()
        if not p: raise HTTPException(404,"Project not found")
        if u["id"] not in (p["client_id"],p["freelancer_id"]): raise HTTPException(403,"Not a project member")
        cur=c.execute("INSERT INTO disputes(project_id,raised_by,reason,created_at) VALUES(?,?,?,?)",(pid,u["id"],x.reason,now()))
        return dict(c.execute("SELECT * FROM disputes WHERE id=?",(cur.lastrowid,)).fetchone())
@app.get("/api/admin/summary")
def summary(u=Depends(user)):
    role(u,"admin")
    with conn() as c: return {"users":c.execute("SELECT COUNT(*) FROM users").fetchone()[0],"projects":c.execute("SELECT COUNT(*) FROM projects").fetchone()[0],"open_disputes":c.execute("SELECT COUNT(*) FROM disputes WHERE status='open'").fetchone()[0]}
