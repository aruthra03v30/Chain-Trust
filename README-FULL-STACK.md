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
Registration/login with JWT, role-protected client project publishing, freelancer proposals, proposal acceptance, milestone creation/submission/approval, dispute creation, and admin summary.

## Important integration boundary
The API stores marketplace workflow state. It does not itself transfer cryptocurrency. The existing Solidity escrow contract remains a separate Hardhat demo until MetaMask and a deployed testnet contract are integrated. Never use real funds. Change JWT_SECRET, configure production CORS/database, add rate limits, and arrange independent security review before deployment.
