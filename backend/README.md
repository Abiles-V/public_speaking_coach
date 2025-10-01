# Backend — FastAPI + Gemini + Embeddings + Librosa (Complete)

Features:
- Gemini tips + AI prompt/word generation
- Prosody from audio (RMS, pause %, pitch) via Librosa
- Coherence via sentence-transformers (MiniLM)
- Rubric scores (flow, energy, smoothness, coherence)

## Run (VS Code)
```bash
python -m venv .venv
# Windows: . .venv/Scripts/activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
# Set key & run
# PowerShell
$env:GEMINI_API_KEY="YOUR_GEMINI_KEY"; python -m uvicorn main:app --reload --host 0.0.0.0 --port 8000
# bash/zsh
export GEMINI_API_KEY="YOUR_GEMINI_KEY"; python -m uvicorn main:app --reload --host 0.0.0.0 --port 8000
```
### Docker
```bash
docker build -t speaking-complete .
docker run -p 8000:8000 -e GEMINI_API_KEY=YOUR_GEMINI_KEY speaking-complete
```
## API
- `POST /api/generate/analogy_prompts {count}` → stems
- `POST /api/generate/words (form topic,count)` → distractors
- `POST /api/analyze/g1_full` (multipart: payload json + audio .wav)
- `POST /api/analyze/g2_full` (multipart: payload json + audio .wav)
- `POST /api/analyze/g3_full` (multipart: payload json + audio .wav)
- `GET /health`
