# AI Public Speaking Trainer — Complete Project

This pack is a production-like MVP with **AI integration in all games** and **WAV audio** upload for robust backend analysis.

- Frontend: Web Speech (STT), Web Audio (energy), **WAV Recorder**, game logic, summaries, dashboard.
- Backend: FastAPI + **Gemini** for tips/prompts, **Embeddings** (MiniLM) for coherence, **Librosa** for prosody, rubric-based scoring.

## Quick Start
### Backend
```bash
cd backend
python -m venv .venv
# Windows: . .venv/Scripts/activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
# key
# PS:
$env:GEMINI_API_KEY="YOUR_GEMINI_KEY"; python -m uvicorn main:app --reload --host 0.0.0.0 --port 8000
# bash/zsh:
export GEMINI_API_KEY="YOUR_GEMINI_KEY"; python -m uvicorn main:app --reload --host 0.0.0.0 --port 8000
# Health: http://localhost:8000/health
```

### Frontend
```bash
cd ../frontend
# VS Code Live Server or:
python -m http.server 8080
# open http://localhost:8080/index.html
```

### Connect
- On **Home** tab, set Backend URL to `http://localhost:8000` and save.
- Play a game → AI analysis uploads WAV audio and shows **tips + metrics**.

## Notes
- WAV is used for maximum compatibility (no ffmpeg required). 
- Works best on **Chrome desktop**.
