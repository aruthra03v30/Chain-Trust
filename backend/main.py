import os
import sqlite3
import base64
import hashlib
import hmac
import json
import logging
import secrets
import urllib.error
import urllib.request
from contextlib import contextmanager

from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from jose import jwt, JWTError
from pydantic import BaseModel, Field, EmailStr


# ==============================
# CONFIGURATION
# ==============================

DB = os.getenv("DATABASE_PATH", "chaintrust.db")
UPLOAD_DIR = Path(os.getenv(
    "UPLOAD_DIR",
    str(Path(__file__).resolve().parent / "uploads")
))
MAX_SUBMISSION_FILE_SIZE = 25 * 1024 * 1024
MAX_SUBMISSION_FILES = 8
ALLOWED_SUBMISSION_EXTENSIONS = {
    ".pdf", ".zip", ".docx", ".py", ".js", ".ts", ".jsx", ".tsx",
    ".html", ".css", ".scss", ".json", ".xml", ".yaml", ".yml", ".md",
    ".txt", ".java", ".c", ".h", ".cpp", ".hpp", ".cs", ".go", ".rs",
    ".php", ".rb", ".swift", ".kt", ".sql", ".sh", ".ps1", ".bat",
    ".sol", ".vue", ".svelte", ".ipynb"
}
SECRET = os.getenv("JWT_SECRET", "dev-only-change-me")
ALG = "HS256"
SEPOLIA_RPC_URL = os.getenv(
    "SEPOLIA_RPC_URL",
    "https://ethereum-sepolia-rpc.publicnode.com"
)
SEPOLIA_CHAIN_ID = 11155111
PRECONFIGURED_ARBITER_ADDRESS = os.getenv(
    "PRECONFIGURED_ARBITER_ADDRESS",
    "0x4e7f116Afe02FcDdB044086bF19E3F0997c89704"
)
ESCROW_STATUS_CALL_DATA = "0x200d2ed2"
ESCROW_STATUS_NAMES = ("Funded", "Disputed", "Released", "Refunded")
logger = logging.getLogger(__name__)

oauth = OAuth2PasswordBearer(tokenUrl="/api/auth/login")


# ==============================
# PASSWORD HASHING
# ==============================

def hash_password(password):
    salt = secrets.token_bytes(16)

    hashed = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode(),
        salt,
        310000
    )

    return (
        "pbkdf2_sha256$310000$"
        + base64.b64encode(salt).decode()
        + "$"
        + base64.b64encode(hashed).decode()
    )


def verify_password(password, stored):
    try:
        algorithm, iterations, salt, expected = stored.split("$")

        if algorithm != "pbkdf2_sha256":
            return False

        actual = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode(),
            base64.b64decode(salt),
            int(iterations)
        )

        return hmac.compare_digest(
            actual,
            base64.b64decode(expected)
        )

    except (ValueError, TypeError):
        return False


# ==============================
# FASTAPI APPLICATION
# ==============================

app = FastAPI(
    title="ChainTrust API",
    version="1.0.0",
    description="Blockchain-Based Decentralized Freelancing Escrow Management System"
)

app.add_middleware(
    CORSMiddleware,
  allow_origins=[
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:5500",
    "http://localhost:5500",
    "https://chaintrust-frontend.onrender.com"
],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"]
)


# ==============================
# DATABASE
# ==============================

@contextmanager
def conn():
    c = sqlite3.connect(DB)
    c.row_factory = sqlite3.Row
    try:
        yield c
        c.commit()
    except Exception:
        c.rollback()
        raise
    finally:
        c.close()


def now():
    return datetime.now(timezone.utc).isoformat()


class EscrowStatusReadError(Exception):
    pass


def sepolia_rpc_call(method, params):
    if not SEPOLIA_RPC_URL:
        raise EscrowStatusReadError("Sepolia RPC URL is not configured.")

    request = urllib.request.Request(
        SEPOLIA_RPC_URL,
        data=json.dumps({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
            "id": 1
        }).encode(),
        headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            result = json.loads(response.read())
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
        raise EscrowStatusReadError(
            "Unable to read the current Sepolia escrow status."
        ) from error

    if not isinstance(result, dict) or "error" in result or "result" not in result:
        raise EscrowStatusReadError(
            "Sepolia RPC returned an invalid response for escrow status."
        )
    return result["result"]


def fetch_onchain_escrow_status(contract_address):
    chain_id = sepolia_rpc_call("eth_chainId", [])
    try:
        parsed_chain_id = int(chain_id, 16)
    except (TypeError, ValueError) as error:
        raise EscrowStatusReadError(
            "Sepolia RPC returned an invalid chain ID."
        ) from error
    if parsed_chain_id != SEPOLIA_CHAIN_ID:
        raise EscrowStatusReadError(
            "The configured RPC endpoint is not connected to Sepolia."
        )

    status_result = sepolia_rpc_call(
        "eth_call",
        [{"to": contract_address, "data": ESCROW_STATUS_CALL_DATA}, "latest"]
    )
    if (
        not isinstance(status_result, str) or
        not status_result.startswith("0x") or
        not status_result[2:] or
        len(status_result[2:]) > 64
    ):
        raise EscrowStatusReadError(
            "Sepolia RPC returned an invalid escrow status value."
        )
    try:
        status_code = int(status_result, 16)
    except ValueError as error:
        raise EscrowStatusReadError(
            "Sepolia RPC returned an invalid escrow status value."
        ) from error
    if status_code >= len(ESCROW_STATUS_NAMES):
        raise EscrowStatusReadError(
            "The escrow returned an unknown status code."
        )
    return status_code, ESCROW_STATUS_NAMES[status_code]


with conn() as c:
    c.executescript("""
    CREATE TABLE IF NOT EXISTS users(
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        role TEXT NOT NULL,
        wallet_address TEXT,
        created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects(
        id INTEGER PRIMARY KEY,
        client_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        budget REAL NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        freelancer_id INTEGER,
        created_at TEXT NOT NULL,
        escrow_address TEXT,
        escrow_funding_tx_hash TEXT,
        escrow_amount_wei TEXT,
        escrow_arbiter_address TEXT,
        escrow_deadline INTEGER,
        escrow_release_tx_hash TEXT,
        escrow_status TEXT
    );

    CREATE TABLE IF NOT EXISTS proposals(
        id INTEGER PRIMARY KEY,
        project_id INTEGER NOT NULL,
        freelancer_id INTEGER NOT NULL,
        cover_letter TEXT NOT NULL,
        bid REAL NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        UNIQUE(project_id, freelancer_id)
    );

    CREATE TABLE IF NOT EXISTS milestones(
        id INTEGER PRIMARY KEY,
        project_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        amount REAL NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        submission TEXT,
        created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS disputes(
        id INTEGER PRIMARY KEY,
        project_id INTEGER NOT NULL,
        raised_by INTEGER NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_submissions(
        id INTEGER PRIMARY KEY,
        project_id INTEGER NOT NULL,
        freelancer_id INTEGER NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'submitted',
        review_message TEXT,
        created_at TEXT NOT NULL,
        reviewed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_project_submissions_project
    ON project_submissions(project_id, id);

    CREATE TABLE IF NOT EXISTS submission_files(
        id INTEGER PRIMARY KEY,
        submission_id INTEGER NOT NULL,
        original_name TEXT NOT NULL,
        stored_path TEXT NOT NULL,
        size INTEGER NOT NULL
    );
    """)
    for table, column, definition in (
        ("users", "wallet_address", "TEXT"),
        ("projects", "escrow_address", "TEXT"),
        ("projects", "escrow_funding_tx_hash", "TEXT"),
        ("projects", "escrow_amount_wei", "TEXT"),
        ("projects", "escrow_arbiter_address", "TEXT"),
        ("projects", "escrow_deadline", "INTEGER"),
        ("projects", "escrow_release_tx_hash", "TEXT"),
        ("projects", "escrow_status", "TEXT")
    ):
        columns = {
            row["name"]
            for row in c.execute(f"PRAGMA table_info({table})").fetchall()
        }
        if column not in columns:
            c.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


# ==============================
# AUTHENTICATION HELPERS
# ==============================

def make_token(uid):
    return jwt.encode(
        {
            "sub": str(uid),
            "exp": datetime.now(timezone.utc) + timedelta(hours=24)
        },
        SECRET,
        algorithm=ALG
    )


def user(token: str = Depends(oauth)):
    try:
        uid = int(
            jwt.decode(
                token,
                SECRET,
                algorithms=[ALG]
            )["sub"]
        )

    except (JWTError, ValueError, KeyError):
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired token"
        )

    with conn() as c:
        row = c.execute(
            """
            SELECT id, name, email, role, wallet_address, created_at
            FROM users WHERE id=?
            """,
            (uid,)
        ).fetchone()

    if not row:
        raise HTTPException(
            status_code=401,
            detail="Account not found"
        )

    return dict(row)


def role(u, *roles):
    if u["role"] not in roles:
        raise HTTPException(
            status_code=403,
            detail="Permission denied"
        )


# ==============================
# REQUEST MODELS
# ==============================

class Signup(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    email: EmailStr
    password: str = Field(min_length=8)
    role: str


class Project(BaseModel):
    title: str = Field(min_length=4, max_length=120)
    description: str = Field(min_length=20)
    budget: float = Field(gt=0)


class Proposal(BaseModel):
    cover_letter: str = Field(min_length=10)
    bid: float = Field(gt=0)


class Milestone(BaseModel):
    title: str
    amount: float = Field(gt=0)


class Submission(BaseModel):
    submission: str = Field(min_length=5)


class SubmissionReview(BaseModel):
    status: Literal["approved", "revision_requested"]
    message: str | None = Field(default=None, max_length=5000)


class WalletUpdate(BaseModel):
    wallet_address: str = Field(pattern=r"^0x[a-fA-F0-9]{40}$")


class EscrowRegistration(BaseModel):
    contract_address: str = Field(pattern=r"^0x[a-fA-F0-9]{40}$")
    funding_tx_hash: str = Field(pattern=r"^0x[a-fA-F0-9]{64}$")
    amount_wei: str = Field(pattern=r"^[1-9][0-9]*$")
    freelancer_address: str = Field(pattern=r"^0x[a-fA-F0-9]{40}$")
    arbiter_address: str = Field(pattern=r"^0x[a-fA-F0-9]{40}$")
    deadline: int = Field(gt=0)


class EscrowRelease(BaseModel):
    transaction_hash: str = Field(pattern=r"^0x[a-fA-F0-9]{64}$")


class Dispute(BaseModel):
    reason: str = Field(min_length=10)


# ==============================
# HEALTH CHECK
# ==============================

@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "service": "ChainTrust API"
    }


# ==============================
# USER REGISTRATION
# ==============================

@app.post("/api/auth/register", status_code=201)
def register(x: Signup):

    if x.role not in ("client", "freelancer"):
        raise HTTPException(
            status_code=400,
            detail="Role must be client or freelancer"
        )

    try:
        with conn() as c:
            cur = c.execute(
                """
                INSERT INTO users
                (name, email, password, role, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    x.name,
                    str(x.email).lower(),
                    hash_password(x.password),
                    x.role,
                    now()
                )
            )

            uid = cur.lastrowid

    except sqlite3.IntegrityError:
        raise HTTPException(
            status_code=409,
            detail="Email already registered"
        )

    return {
        "access_token": make_token(uid),
        "token_type": "bearer",
        "user": {
            "id": uid,
            "name": x.name,
            "email": str(x.email).lower(),
            "role": x.role
        }
    }


# ==============================
# USER LOGIN
# ==============================

@app.post("/api/auth/login")
def login(x: OAuth2PasswordRequestForm = Depends()):

    with conn() as c:
        row = c.execute(
            "SELECT * FROM users WHERE email=?",
            (x.username.lower(),)
        ).fetchone()

    if not row or not verify_password(
        x.password,
        row["password"]
    ):
        raise HTTPException(
            status_code=401,
            detail="Incorrect email or password"
        )

    return {
        "access_token": make_token(row["id"]),
        "token_type": "bearer",
        "user": {
            "id": row["id"],
            "name": row["name"],
            "email": row["email"],
            "role": row["role"]
        }
    }


# ==============================
# CURRENT USER
# ==============================

@app.get("/api/auth/me")
def me(u=Depends(user)):
    return u


@app.put("/api/auth/wallet")
def update_wallet(x: WalletUpdate, u=Depends(user)):
    with conn() as c:
        active_escrow = c.execute(
            """
            SELECT 1 FROM projects
            WHERE escrow_address IS NOT NULL
              AND (client_id=? OR freelancer_id=?)
            LIMIT 1
            """,
            (u["id"], u["id"])
        ).fetchone()
        if (
            active_escrow and
            (
                not u["wallet_address"] or
                u["wallet_address"].lower() != x.wallet_address.lower()
            )
        ):
            raise HTTPException(
                409,
                "This wallet is linked to an escrow. Its contract role cannot be changed."
            )
        c.execute(
            "UPDATE users SET wallet_address=? WHERE id=?",
            (x.wallet_address, u["id"])
        )
    return {"wallet_address": x.wallet_address}


# ==============================
# PROJECT MANAGEMENT
# ==============================

@app.get("/api/projects")
def projects(u=Depends(user)):

    with conn() as c:
        rows = c.execute(
            """
            SELECT p.*, u.name AS client_name,
                   f.name AS freelancer_name,
                   f.wallet_address AS freelancer_wallet_address,
                   a.bid AS accepted_bid
            FROM projects p
            JOIN users u ON u.id=p.client_id
            LEFT JOIN users f ON f.id=p.freelancer_id
            LEFT JOIN proposals a
              ON a.project_id=p.id AND a.status='accepted'
            ORDER BY p.id DESC
            """
        ).fetchall()

    return [dict(r) for r in rows]


@app.post("/api/projects", status_code=201)
def create_project(x: Project, u=Depends(user)):

    role(u, "client")

    with conn() as c:
        cur = c.execute(
            """
            INSERT INTO projects
            (client_id, title, description, budget, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (
                u["id"],
                x.title,
                x.description,
                x.budget,
                now()
            )
        )

        return dict(
            c.execute(
                "SELECT * FROM projects WHERE id=?",
                (cur.lastrowid,)
            ).fetchone()
        )


# ==============================
# PROPOSALS
# ==============================

@app.post("/api/projects/{pid}/proposals", status_code=201)
def apply(pid: int, x: Proposal, u=Depends(user)):

    role(u, "freelancer")

    with conn() as c:

        p = c.execute(
            "SELECT * FROM projects WHERE id=? AND status='open'",
            (pid,)
        ).fetchone()

        if not p:
            raise HTTPException(
                status_code=404,
                detail="Open project not found"
            )

        try:
            cur = c.execute(
                """
                INSERT INTO proposals
                (project_id, freelancer_id, cover_letter, bid, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    pid,
                    u["id"],
                    x.cover_letter,
                    x.bid,
                    now()
                )
            )

        except sqlite3.IntegrityError:
            raise HTTPException(
                status_code=409,
                detail="You already applied"
            )

        return dict(
            c.execute(
                "SELECT * FROM proposals WHERE id=?",
                (cur.lastrowid,)
            ).fetchone()
        )


@app.get("/api/projects/{pid}/proposals")
def proposals(pid: int, u=Depends(user)):

    with conn() as c:

        p = c.execute(
            "SELECT * FROM projects WHERE id=?",
            (pid,)
        ).fetchone()

        if not p:
            raise HTTPException(404, "Project not found")

        if p["client_id"] != u["id"] and u["role"] != "admin":
            raise HTTPException(403, "Not your project")

        rows = c.execute(
            """
            SELECT a.*, b.name AS freelancer_name
            FROM proposals a
            JOIN users b ON b.id=a.freelancer_id
            WHERE project_id=?
            """,
            (pid,)
        ).fetchall()

    return [dict(r) for r in rows]


@app.post("/api/proposals/{proposal_id}/accept")
def accept(proposal_id: int, u=Depends(user)):

    role(u, "client")

    with conn() as c:

        a = c.execute(
            "SELECT * FROM proposals WHERE id=?",
            (proposal_id,)
        ).fetchone()

        if not a:
            raise HTTPException(404, "Proposal not found")

        p = c.execute(
            "SELECT * FROM projects WHERE id=?",
            (a["project_id"],)
        ).fetchone()

        if p["client_id"] != u["id"]:
            raise HTTPException(403, "Not your project")

        if p["status"] != "open":
            raise HTTPException(409, "Project is no longer open")

        c.execute(
            "UPDATE proposals SET status='rejected' WHERE project_id=?",
            (p["id"],)
        )

        c.execute(
            "UPDATE proposals SET status='accepted' WHERE id=?",
            (proposal_id,)
        )

        c.execute(
            """
            UPDATE projects
            SET status='in_progress', freelancer_id=?
            WHERE id=?
            """,
            (a["freelancer_id"], p["id"])
        )

    return {
        "message": "Proposal accepted",
        "project_id": p["id"]
    }


# ==============================
# PROJECT ESCROW DEPLOYMENTS
# ==============================

@app.post("/api/projects/{pid}/escrow", status_code=201)
def register_project_escrow(
    pid: int,
    x: EscrowRegistration,
    u=Depends(user)
):
    role(u, "client")
    with conn() as c:
        project = c.execute(
            "SELECT * FROM projects WHERE id=?",
            (pid,)
        ).fetchone()
        if not project:
            raise HTTPException(404, "Project not found")
        if project["client_id"] != u["id"]:
            raise HTTPException(403, "Not your project")
        if project["status"] != "in_progress" or not project["freelancer_id"]:
            raise HTTPException(409, "Project does not have an accepted freelancer")
        if project["escrow_address"]:
            raise HTTPException(409, "An escrow is already registered for this project")

        freelancer = c.execute(
            "SELECT wallet_address FROM users WHERE id=?",
            (project["freelancer_id"],)
        ).fetchone()
        if not u["wallet_address"]:
            raise HTTPException(
                400,
                "Connect and verify the client wallet before deploying an escrow."
            )
        if u["wallet_address"].lower() == x.freelancer_address.lower():
            raise HTTPException(
                400,
                "The client and assigned freelancer must use different wallets."
            )
        if (
            not freelancer or not freelancer["wallet_address"] or
            freelancer["wallet_address"].lower() != x.freelancer_address.lower()
        ):
            raise HTTPException(
                400,
                "The deployed escrow freelancer must match the assigned freelancer's registered wallet."
            )
        if x.arbiter_address.lower() in (
            u["wallet_address"].lower(),
            freelancer["wallet_address"].lower()
        ):
            raise HTTPException(400, "The arbiter must be a separate wallet")
        if x.deadline <= int(datetime.now(timezone.utc).timestamp()):
            raise HTTPException(400, "The escrow deadline must be in the future")

        updated = c.execute(
            """
            UPDATE projects
            SET escrow_address=?, escrow_funding_tx_hash=?, escrow_amount_wei=?,
                escrow_arbiter_address=?, escrow_deadline=?, escrow_status='Funded'
            WHERE id=? AND escrow_address IS NULL
            """,
            (
                x.contract_address,
                x.funding_tx_hash,
                x.amount_wei,
                x.arbiter_address,
                x.deadline,
                pid
            )
        ).rowcount
        if updated != 1:
            raise HTTPException(409, "An escrow was registered for this project concurrently")

    return {
        "project_id": pid,
        "contract_address": x.contract_address,
        "funding_tx_hash": x.funding_tx_hash,
        "amount_wei": x.amount_wei,
        "arbiter_address": x.arbiter_address,
        "deadline": x.deadline,
        "status": "Funded"
    }


@app.get("/api/arbiter/disputes")
def arbiter_disputes():
    with conn() as c:
        rows = c.execute(
            """
            SELECT id AS project_id, title, escrow_address,
                   escrow_amount_wei, escrow_arbiter_address
            FROM projects
            WHERE escrow_address IS NOT NULL AND escrow_address != ''
              AND lower(escrow_arbiter_address)=lower(?)
            ORDER BY id DESC
            """,
            (PRECONFIGURED_ARBITER_ADDRESS,)
        ).fetchall()

    disputed = []
    status_updates = []
    for row in rows:
        project = dict(row)
        try:
            status_code, status_name = fetch_onchain_escrow_status(
                project["escrow_address"]
            )
        except EscrowStatusReadError as error:
            logger.warning(
                "Unable to read Sepolia status for arbiter project %s: %s",
                project["project_id"],
                error
            )
            raise HTTPException(
                502,
                "Unable to load current disputed escrows from Sepolia."
            ) from error

        status_updates.append((
            status_name,
            project["project_id"],
            project["escrow_address"]
        ))
        if status_code == 1:
            project["escrow_status"] = status_name
            project["escrow_status_code"] = status_code
            disputed.append(project)

    if status_updates:
        with conn() as c:
            c.executemany(
                """
                UPDATE projects
                SET escrow_status=?
                WHERE id=? AND escrow_address=?
                """,
                status_updates
            )

    return disputed


@app.post("/api/projects/{pid}/escrow/release")
def register_project_escrow_release(
    pid: int,
    x: EscrowRelease,
    u=Depends(user)
):
    role(u, "client")
    with conn() as c:
        project = c.execute(
            "SELECT client_id, escrow_address, escrow_status FROM projects WHERE id=?",
            (pid,)
        ).fetchone()
        if not project:
            raise HTTPException(404, "Project not found")
        if project["client_id"] != u["id"]:
            raise HTTPException(403, "Not your project")
        if not project["escrow_address"]:
            raise HTTPException(409, "This project has no registered escrow")

        latest_submission = c.execute(
            """
            SELECT status FROM project_submissions
            WHERE project_id=? ORDER BY id DESC LIMIT 1
            """,
            (pid,)
        ).fetchone()
        if not latest_submission or latest_submission["status"] != "approved":
            raise HTTPException(
                409,
                "Payment release requires an approved work submission."
            )
        if project["escrow_status"] != "Funded":
            raise HTTPException(409, "Escrow is not marked as funded")

        updated = c.execute(
            """
            UPDATE projects
            SET escrow_status='Released', escrow_release_tx_hash=?
            WHERE id=? AND escrow_status='Funded'
            """,
            (x.transaction_hash, pid)
        ).rowcount
        if updated != 1:
            raise HTTPException(409, "Escrow is no longer marked as funded")

    return {"project_id": pid, "status": "Released"}


# ==============================
# PROJECT SUBMISSIONS
# ==============================

def submission_files(c, submission_id):
    rows = c.execute(
        """
        SELECT id, original_name, size
        FROM submission_files
        WHERE submission_id=?
        ORDER BY id
        """,
        (submission_id,)
    ).fetchall()
    return [dict(row) for row in rows]


@app.get("/api/my/submissions")
def my_submissions(u=Depends(user)):
    if u["role"] not in ("client", "freelancer"):
        raise HTTPException(403, "Permission denied")

    with conn() as c:
        if u["role"] == "client":
            rows = c.execute(
                """
                SELECT p.id AS project_id, p.title, p.status AS project_status,
                       p.escrow_address, p.escrow_funding_tx_hash,
                       p.escrow_amount_wei, p.escrow_arbiter_address,
                       p.escrow_deadline, p.escrow_release_tx_hash,
                       p.escrow_status, f.name AS freelancer_name,
                       f.wallet_address AS freelancer_wallet_address,
                       s.id AS submission_id, s.message, s.status,
                       s.review_message, s.created_at, s.reviewed_at
                FROM projects p
                JOIN users f ON f.id=p.freelancer_id
                LEFT JOIN project_submissions s ON s.id=(
                    SELECT MAX(latest.id)
                    FROM project_submissions latest
                    WHERE latest.project_id=p.id
                )
                WHERE p.client_id=? AND p.freelancer_id IS NOT NULL
                ORDER BY p.id DESC
                """,
                (u["id"],)
            ).fetchall()
        else:
            rows = c.execute(
                """
                SELECT p.id AS project_id, p.title, p.status AS project_status,
                       p.escrow_address, p.escrow_funding_tx_hash,
                       p.escrow_amount_wei, p.escrow_arbiter_address,
                       p.escrow_deadline, p.escrow_release_tx_hash,
                       p.escrow_status, f.name AS freelancer_name,
                       f.wallet_address AS freelancer_wallet_address,
                       s.id AS submission_id, s.message, s.status,
                       s.review_message, s.created_at, s.reviewed_at
                FROM projects p
                JOIN users f ON f.id=p.freelancer_id
                LEFT JOIN project_submissions s ON s.id=(
                    SELECT MAX(latest.id)
                    FROM project_submissions latest
                    WHERE latest.project_id=p.id
                )
                WHERE p.freelancer_id=?
                ORDER BY p.id DESC
                """,
                (u["id"],)
            ).fetchall()

        result = []
        for row in rows:
            submission = dict(row)
            submission["files"] = (
                submission_files(c, submission["submission_id"])
                if submission["submission_id"] is not None
                else []
            )
            result.append(submission)

    status_updates = []
    for submission in result:
        if not submission["escrow_address"]:
            continue
        try:
            status_code, status_name = fetch_onchain_escrow_status(
                submission["escrow_address"]
            )
        except EscrowStatusReadError as error:
            submission["escrow_status_sync_error"] = str(error)
            logger.warning(
                "Unable to synchronize escrow status for project %s: %s",
                submission["project_id"],
                error
            )
            continue

        submission["escrow_status"] = status_name
        submission["escrow_status_code"] = status_code
        status_updates.append((
            status_name,
            submission["project_id"],
            submission["escrow_address"]
        ))

    if status_updates:
        with conn() as c:
            c.executemany(
                """
                UPDATE projects
                SET escrow_status=?
                WHERE id=? AND escrow_address=?
                """,
                status_updates
            )

    return result


@app.post("/api/projects/{pid}/submissions", status_code=201)
async def create_submission(
    pid: int,
    message: str = Form(min_length=5, max_length=5000),
    files: list[UploadFile] = File(...),
    u=Depends(user)
):
    role(u, "freelancer")
    if not files or len(files) > MAX_SUBMISSION_FILES:
        raise HTTPException(
            400,
            f"Submit between 1 and {MAX_SUBMISSION_FILES} files."
        )

    names = []
    for uploaded in files:
        raw_name = (uploaded.filename or "").replace("\\", "/")
        original_name = "".join(
            character
            for character in os.path.basename(raw_name)
            if character.isprintable()
        ).strip()
        extension = Path(original_name).suffix.lower()
        if not original_name or extension not in ALLOWED_SUBMISSION_EXTENSIONS:
            raise HTTPException(
                400,
                f"Unsupported file type: {original_name or 'unnamed file'}"
            )
        names.append(original_name[:255])

    with conn() as c:
        project = c.execute(
            "SELECT * FROM projects WHERE id=?",
            (pid,)
        ).fetchone()
        if not project:
            raise HTTPException(404, "Project not found")
        if project["freelancer_id"] != u["id"]:
            raise HTTPException(403, "Not the assigned freelancer")
        if project["status"] != "in_progress":
            raise HTTPException(409, "Project is not in progress")

        latest = c.execute(
            """
            SELECT status FROM project_submissions
            WHERE project_id=? ORDER BY id DESC LIMIT 1
            """,
            (pid,)
        ).fetchone()
        if latest and latest["status"] != "revision_requested":
            raise HTTPException(
                409,
                "A submission is already awaiting review or has been approved."
            )

        UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
        stored_files = []
        written_paths = []
        try:
            for uploaded, original_name in zip(files, names):
                stored_path = UPLOAD_DIR / secrets.token_hex(16)
                written_paths.append(stored_path)
                size = 0
                with stored_path.open("wb") as target:
                    while True:
                        chunk = await uploaded.read(1024 * 1024)
                        if not chunk:
                            break
                        size += len(chunk)
                        if size > MAX_SUBMISSION_FILE_SIZE:
                            raise HTTPException(
                                413,
                                f"{original_name} exceeds the 25 MB file limit."
                            )
                        target.write(chunk)
                stored_files.append((original_name, str(stored_path), size))

            cur = c.execute(
                """
                INSERT INTO project_submissions
                (project_id, freelancer_id, message, status, created_at)
                VALUES (?, ?, ?, 'submitted', ?)
                """,
                (pid, u["id"], message.strip(), now())
            )
            submission_id = cur.lastrowid
            c.executemany(
                """
                INSERT INTO submission_files
                (submission_id, original_name, stored_path, size)
                VALUES (?, ?, ?, ?)
                """,
                [
                    (submission_id, name, path, size)
                    for name, path, size in stored_files
                ]
            )
        except Exception:
            for stored_path in written_paths:
                stored_path.unlink(missing_ok=True)
            raise

    return {
        "message": "Work submitted for client review.",
        "submission_id": submission_id,
        "status": "submitted"
    }


@app.post("/api/projects/{pid}/submissions/{submission_id}/review")
def review_submission(
    pid: int,
    submission_id: int,
    review: SubmissionReview,
    u=Depends(user)
):
    role(u, "client")
    with conn() as c:
        project = c.execute(
            "SELECT client_id FROM projects WHERE id=?",
            (pid,)
        ).fetchone()
        if not project:
            raise HTTPException(404, "Project not found")
        if project["client_id"] != u["id"]:
            raise HTTPException(403, "Not your project")

        latest = c.execute(
            """
            SELECT id, status FROM project_submissions
            WHERE project_id=? ORDER BY id DESC LIMIT 1
            """,
            (pid,)
        ).fetchone()
        if not latest or latest["id"] != submission_id:
            raise HTTPException(404, "Current submission not found")
        if latest["status"] != "submitted":
            raise HTTPException(409, "Submission is not awaiting review")
        if (
            review.status == "revision_requested" and
            len((review.message or "").strip()) < 5
        ):
            raise HTTPException(
                400,
                "Provide at least 5 characters describing the requested revision."
            )

        c.execute(
            """
            UPDATE project_submissions
            SET status=?, review_message=?, reviewed_at=?
            WHERE id=?
            """,
            (
                review.status,
                (review.message or "").strip() or None,
                now(),
                submission_id
            )
        )

    return {
        "message": (
            "Work approved. Escrow payment remains separate and requires "
            "the client's MetaMask confirmation on Sepolia."
            if review.status == "approved"
            else "Revision requested."
        ),
        "status": review.status
    }


@app.get("/api/submission-files/{file_id}")
def download_submission_file(file_id: int, u=Depends(user)):
    with conn() as c:
        row = c.execute(
            """
            SELECT f.original_name, f.stored_path, p.client_id,
                   p.freelancer_id
            FROM submission_files f
            JOIN project_submissions s ON s.id=f.submission_id
            JOIN projects p ON p.id=s.project_id
            WHERE f.id=?
            """,
            (file_id,)
        ).fetchone()

    if not row:
        raise HTTPException(404, "Submission file not found")
    if u["id"] not in (row["client_id"], row["freelancer_id"]):
        raise HTTPException(403, "Not a project member")

    stored_path = Path(row["stored_path"])
    if not stored_path.is_file():
        raise HTTPException(404, "Submission file is no longer available")
    return FileResponse(
        stored_path,
        media_type="application/octet-stream",
        filename=row["original_name"]
    )


# ==============================
# MILESTONES
# ==============================

@app.post("/api/projects/{pid}/milestones", status_code=201)
def add_milestone(pid: int, x: Milestone, u=Depends(user)):

    with conn() as c:

        p = c.execute(
            "SELECT * FROM projects WHERE id=?",
            (pid,)
        ).fetchone()

        if not p:
            raise HTTPException(404, "Project not found")

        if u["id"] not in (p["client_id"], p["freelancer_id"]) and u["role"] != "admin":
            raise HTTPException(403, "Not a project member")

        cur = c.execute(
            """
            INSERT INTO milestones
            (project_id, title, amount, created_at)
            VALUES (?, ?, ?, ?)
            """,
            (pid, x.title, x.amount, now())
        )

        return dict(
            c.execute(
                "SELECT * FROM milestones WHERE id=?",
                (cur.lastrowid,)
            ).fetchone()
        )


@app.get("/api/projects/{pid}/milestones")
def milestones(pid: int, u=Depends(user)):

    with conn() as c:

        p = c.execute(
            "SELECT * FROM projects WHERE id=?",
            (pid,)
        ).fetchone()

        if not p:
            raise HTTPException(404, "Project not found")

        if u["id"] not in (p["client_id"], p["freelancer_id"]) and u["role"] != "admin":
            raise HTTPException(403, "Not a project member")

        rows = c.execute(
            """
            SELECT * FROM milestones
            WHERE project_id=?
            ORDER BY id
            """,
            (pid,)
        ).fetchall()

    return [dict(r) for r in rows]


@app.post("/api/milestones/{mid}/submit")
def submit(mid: int, x: Submission, u=Depends(user)):

    role(u, "freelancer")

    with conn() as c:

        m = c.execute(
            "SELECT * FROM milestones WHERE id=?",
            (mid,)
        ).fetchone()

        if not m:
            raise HTTPException(404, "Milestone not found")

        p = c.execute(
            "SELECT * FROM projects WHERE id=?",
            (m["project_id"],)
        ).fetchone()

        if p["freelancer_id"] != u["id"]:
            raise HTTPException(403, "Not the assigned freelancer")

        c.execute(
            """
            UPDATE milestones
            SET submission=?, status='submitted'
            WHERE id=?
            """,
            (x.submission, mid)
        )

    return {"message": "Work submitted for review"}


@app.post("/api/milestones/{mid}/approve")
def approve(mid: int, u=Depends(user)):

    role(u, "client")

    with conn() as c:

        m = c.execute(
            "SELECT * FROM milestones WHERE id=?",
            (mid,)
        ).fetchone()

        if not m:
            raise HTTPException(404, "Milestone not found")

        p = c.execute(
            "SELECT * FROM projects WHERE id=?",
            (m["project_id"],)
        ).fetchone()

        if p["client_id"] != u["id"]:
            raise HTTPException(403, "Not your project")

        if m["status"] != "submitted":
            raise HTTPException(409, "Milestone is not submitted")

        c.execute(
            "UPDATE milestones SET status='approved' WHERE id=?",
            (mid,)
        )

    return {
        "message": "Milestone approved. Release escrow using the smart contract separately."
    }


# ==============================
# DISPUTES
# ==============================

@app.post("/api/projects/{pid}/disputes", status_code=201)
def dispute(pid: int, x: Dispute, u=Depends(user)):

    with conn() as c:

        p = c.execute(
            "SELECT * FROM projects WHERE id=?",
            (pid,)
        ).fetchone()

        if not p:
            raise HTTPException(404, "Project not found")

        if u["id"] not in (p["client_id"], p["freelancer_id"]):
            raise HTTPException(403, "Not a project member")

        cur = c.execute(
            """
            INSERT INTO disputes
            (project_id, raised_by, reason, created_at)
            VALUES (?, ?, ?, ?)
            """,
            (pid, u["id"], x.reason, now())
        )

        return dict(
            c.execute(
                "SELECT * FROM disputes WHERE id=?",
                (cur.lastrowid,)
            ).fetchone()
        )


# ==============================
# ADMIN DASHBOARD
# ==============================

@app.get("/api/admin/summary")
def summary(u=Depends(user)):

    role(u, "admin")

    with conn() as c:
        return {
            "users": c.execute(
                "SELECT COUNT(*) FROM users"
            ).fetchone()[0],

            "projects": c.execute(
                "SELECT COUNT(*) FROM projects"
            ).fetchone()[0],

            "open_disputes": c.execute(
                "SELECT COUNT(*) FROM disputes WHERE status='open'"
            ).fetchone()[0]
        }

