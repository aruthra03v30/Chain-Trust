# ChainTrust Backend

## Install (Windows PowerShell)
```powershell
cd backend
py -m venv .venv
.venv\\Scripts\\Activate.ps1
pip install -r requirements.txt
uvicorn main:app --reload
```

## Install (macOS/Linux)
```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload
```

API health: http://127.0.0.1:8000/api/health
Interactive API docs: http://127.0.0.1:8000/docs

SQLite database `chaintrust.db` is created automatically on first run.
This is an educational MVP. Blockchain payment release is not yet wired to these API routes.

The submissions API refreshes registered escrow statuses with read-only Sepolia RPC
calls. It uses the public Sepolia endpoint by default; set `SEPOLIA_RPC_URL` to
override it. Status synchronization calls `eth_chainId` and `eth_call` only and
does not submit transactions.

The arbiter dashboard reads disputes for `PRECONFIGURED_ARBITER_ADDRESS` (the
default matches the frontend setting). Configure the same address in both places
if changing it. Dispute resolution is submitted directly to the escrow contract
from MetaMask; the contract enforces that only its arbiter can resolve a dispute.

## Project submissions

The freelancer dashboard accepts PDF, ZIP, DOCX, and common source-code file types
(up to 8 files, 25 MB per file). Uploads are stored privately under `backend/uploads`
by default; set `UPLOAD_DIR` to use another persistent local directory. Submission
status and review messages are stored in SQLite and the submission tables are created
automatically on startup. Files are downloaded through authenticated API routes and
are available only to the assigned freelancer and project owner.

Clients can approve a submission or request revisions. Approval does not transfer
funds: the client must select an approved project and separately confirm the escrow
release using MetaMask on Sepolia. Uploaded files should be backed up with the
database, and production deployments should use private durable storage.

Run the focused backend workflow tests from this directory:

```powershell
python -m unittest test_submission_workflow.py
```
