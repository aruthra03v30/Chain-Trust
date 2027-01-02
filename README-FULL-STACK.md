# ChainTrust — Full-Stack MVP

Adds a FastAPI backend and responsive browser frontend alongside the existing Solidity/Hardhat escrow demo.

## Run locally
Requirements: Python 3.10+ and Node.js 20+.

### Backend
```bash
cd backend
python -m venv .venv
# Windows: .venv\\Scripts\\activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload
```
API docs: http://127.0.0.1:8000/docs

### Frontend
Open a second terminal:
```bash
cd frontend
python -m http.server 5173
```
Open http://127.0.0.1:5173

### Smart contract
From repository root:
```bash
npm install
npm test
npm run compile
```

## Implemented API
Registration/login with JWT, role-protected client project publishing, freelancer proposals, proposal acceptance, project file submissions and client review, project escrow registration, milestone creation/submission/approval, dispute creation, and admin summary.

## Important integration boundary
The API stores marketplace workflow, submission state, and the per-project escrow address and transaction hashes; it does not itself transfer cryptocurrency. Project budgets and proposal bids are denominated in INR. A freelancer must connect their Sepolia wallet before the client can fund an accepted proposal. The client connects MetaMask, chooses an accepted project, enters the escrow deposit directly in ETH, and confirms deployment of a new payable escrow using the preconfigured arbiter and selected deadline. Approval is separate from release; release uses the project's registered contract after client approval and a Sepolia MetaMask confirmation. Run `npm run compile` to refresh `frontend/contract-artifact.json`. No private key is used by the browser. Never use real funds. Change JWT_SECRET, configure production CORS/database and persistent private upload storage, add rate limits, and arrange independent security review before deployment.

Run the focused submission workflow tests from `backend`:
```bash
python -m unittest test_submission_workflow.py
```
