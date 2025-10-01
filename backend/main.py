# main.py
import io, os, json, datetime, re, tempfile
from typing import List, Optional, Dict, Any

from fastapi import FastAPI, UploadFile, File, Form, Body, Request, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse, Response, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import numpy as np
from sentence_transformers import SentenceTransformer, util
import soundfile as sf
import librosa

from sqlmodel import SQLModel, Field, create_engine, Session, select

# =========================
# Gemini setup
# =========================
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
try:
    import google.generativeai as genai
    if GEMINI_API_KEY:
        genai.configure(api_key=GEMINI_API_KEY)
        gemini_model = genai.GenerativeModel("gemini-2.5-flash")
    else:
        gemini_model = None
except Exception:
    gemini_model = None

# Embeddings model (coherence / NLU)
embed_model = SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2")

app = FastAPI(title="AI Public Speaking Coach (Gemini + SQLite)", version="3.1.0")

# CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"], allow_credentials=True, allow_methods=["*"], allow_headers=["*"],
)

# ------- Static uploads (for audio snippets) -------
# Write outside web root so dev live-reload won't refresh your page.
DEFAULT_UPLOAD_DIR = os.path.join(tempfile.gettempdir(), "pscoach_uploads")
UPLOAD_DIR = os.path.abspath(os.getenv("UPLOAD_DIR", DEFAULT_UPLOAD_DIR))
os.makedirs(UPLOAD_DIR, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")

# =========================
# SQLite (SQLModel)
# =========================
DB_URL = os.getenv("DB_URL", "sqlite:///speaking.db")
engine = create_engine(DB_URL, echo=False)

class User(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    name: str = Field(index=True, unique=True)

class SessionLog(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    user_id: int = Field(index=True)
    game: str
    metrics_json: str
    tips: str
    summary: Optional[str] = ""
    next_challenge: Optional[str] = ""
    created_at: datetime.datetime = Field(default_factory=datetime.datetime.utcnow)

def init_db():
    SQLModel.metadata.create_all(engine)

@app.on_event("startup")
def on_start():
    init_db()

# Friendly root & favicon
@app.get("/", include_in_schema=False)
def root():
    return RedirectResponse(url="/docs")

@app.get("/favicon.ico", include_in_schema=False)
def favicon():
    return Response(status_code=204)

# =========================
# Schemas
# =========================
class G1Item(BaseModel):
    text: str
    time: float
    energy: float
    late: Optional[bool] = False

class G1Payload(BaseModel):
    player: str
    prompts: List[str] = []
    responses: List[G1Item]
    transcript: Optional[str] = ""
    prompt_starts: Optional[List[float]] = []
    prompt_len_sec: Optional[float] = 5.0

class G2Payload(BaseModel):
    player: str
    topic: str
    energy_targets: List[int] = []
    response_times: List[float] = []
    energy_match_accuracy: float
    transcript: Optional[str] = ""

class G3Payload(BaseModel):
    player: str
    topic: str
    words: List[str]
    integrated: int
    missed_words: Optional[List[str]] = []
    transcript: Optional[str] = ""
    # NEW: integration events from client (each {idx, t_ms})
    integration_events: Optional[List[Dict[str, float]]] = []

class CoherenceRequest(BaseModel):
    topic: str
    transcript: str

# =========================
# Helpers
# =========================
def load_audio(file: UploadFile, target_sr: int = 16000):
    """Read audio robustly; prefer soundfile, fall back to librosa."""
    raw = file.file.read()
    try:
        data, sr = sf.read(io.BytesIO(raw))
    except Exception:
        data, sr = librosa.load(io.BytesIO(raw), sr=None, mono=True)
    if isinstance(data, np.ndarray) and data.ndim > 1:
        data = np.mean(data, axis=1)
    if sr != target_sr:
        data = librosa.resample(y=data, orig_sr=sr, target_sr=target_sr)
        sr = target_sr
    return data.astype(np.float32), sr

def prosody_metrics(y: np.ndarray, sr: int) -> Dict[str, float]:
    if y is None or len(y) == 0:
        return {}
    duration = len(y) / sr
    rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=512).flatten()
    rms_mean = float(np.mean(rms))
    rms_std = float(np.std(rms))
    thr = np.median(rms) * 0.5
    pause_ratio = float(100.0 * np.mean(rms < thr))
    pitch_mean = None; pitch_std = None
    try:
        f0 = librosa.pyin(y, fmin=librosa.note_to_hz("C2"), fmax=librosa.note_to_hz("C7"),
                          frame_length=2048, hop_length=256)
        f0 = f0[0] if isinstance(f0, tuple) else f0
        if f0 is not None:
            voiced = f0[~np.isnan(f0)]
            if voiced.size > 0:
                pitch_mean = float(np.mean(voiced)); pitch_std = float(np.std(voiced))
    except Exception:
        pass
    return {
        "duration_sec": round(duration, 2),
        "rms_mean": round(rms_mean, 4),
        "rms_std": round(rms_std, 4),
        "pause_ratio": round(pause_ratio, 1),
        "pitch_mean": round(pitch_mean, 1) if pitch_mean else None,
        "pitch_std": round(pitch_std, 1) if pitch_std else None,
    }

def transcript_metrics(transcript: str, duration_sec: float) -> Dict[str, float]:
    words = [w for w in transcript.strip().split() if w]
    wpm = round(60.0 * len(words) / max(1.0, duration_sec), 1) if duration_sec > 0 else 0.0
    fillers = {"um","uh","like","you know","actually","basically","so","literally","kinda","sort of"}
    low = transcript.lower()
    filler_count = sum(low.count(f) for f in fillers)
    filler_per_min = round(60.0*filler_count/max(1.0, duration_sec),1) if duration_sec>0 else 0.0
    return {"wpm": wpm, "filler_per_min": filler_per_min, "filler_count": filler_count}

def coherence_score(topic: str, transcript: str) -> float:
    sents = [s.strip() for s in transcript.replace("\n"," ").split(".") if s.strip()]
    if not sents:
        return 0.0
    em_topic = embed_model.encode([topic], normalize_embeddings=True)
    em_sents = embed_model.encode(sents, normalize_embeddings=True)
    sims = util.cos_sim(em_sents, em_topic).cpu().numpy().flatten()
    return float(np.clip(np.mean(sims), 0, 1))

def _gemini_text(prompt: str, fallback: str) -> str:
    if not gemini_model:
        return fallback
    try:
        out = gemini_model.generate_content(prompt)
        txt = (out.text or "").strip()
        return txt if txt else fallback
    except Exception:
        return fallback

def llm_tips(game: str, metrics: Dict[str, Any], transcript_snippet: str = "") -> str:
    prompt = (
        "You are an elite public speaking coach.\n"
        f"Game: {game}\n"
        f"Metrics JSON: {json.dumps(metrics, ensure_ascii=False)}\n"
        f"Transcript excerpt: {transcript_snippet[:500]}\n\n"
        "Write EXACTLY 4 bullets. Each <= 14 words. No preamble. "
        "Use '• ' at the start of each line."
    )
    fallback = (
        "• Vary pitch and volume to signal emphasis.\n"
        "• Reduce fillers; pause for 1–2 seconds.\n"
        "• Keep sentences short; one idea at a time.\n"
        "• Mark key points with slower pace and eye contact.\n"
    )
    return _gemini_text(prompt, fallback)

def llm_summary_and_next(game: str, metrics: Dict[str, Any], transcript_snippet: str = "") -> Dict[str, str]:
    summary = _gemini_text(
        "Summarize performance in <= 40 words. One strength and one priority fix. "
        f"Game: {game}. Metrics: {json.dumps(metrics, ensure_ascii=False)}. "
        f"Excerpt: {transcript_snippet[:500]}",
        "Solid effort. Work on clearer pauses and more varied energy."
    )
    next_challenge = _gemini_text(
        "Suggest one concrete next drill in <= 18 words. Start with 'Next:'. "
        f"Game: {game}. Metrics: {json.dumps(metrics, ensure_ascii=False)}",
        "Next: 90-second talk emphasizing clear pauses every sentence."
    )
    focus_areas = _gemini_text(
        "Return exactly 3 short focus chips (<=3 words each), one per line, no prefixes.",
        "Pauses\nVocal variety\nClarity"
    )
    return {"summary": summary, "next_challenge": next_challenge, "focus_areas": focus_areas}

def rubric_scores(base: Dict[str, float]) -> Dict[str, int]:
    pause = float(base.get("pause_ratio", 0.0))  # %
    rms_std = float(base.get("rms_std", 0.0))
    filler_per_min = float(base.get("filler_per_min", 0.0))
    coherence = float(base.get("coherence", 0.0)) if base.get("coherence") is not None else 0.0

    flow = 100 - min(100, pause)
    energy = int(min(100, 20 + 800 * rms_std))
    smoothness = int(max(0, min(100, 100 - 2 * filler_per_min)))
    coherence_pct = int(round(100 * coherence))
    return {
        "flow_score": int(flow), 
        "energy_score": int(energy), 
        "smoothness_score": int(smoothness), 
        "coherence_score": coherence_pct
    }

def energy_label_from_metrics(m: Dict[str, Any]) -> str:
    s = m.get("energy_score")
    if s is None:
        s = int(min(100, 20 + 800 * float(m.get("rms_std", 0.0))))
    if s < 35:   return "Low"
    if s < 70:   return "Medium"
    return "High"

def clamp(v, lo, hi):
    return max(lo, min(hi, v))

def save_wav_segment(y: np.ndarray, sr: int, start_s: float, dur_s: float, out_path: str) -> bool:
    try:
        start_s = max(0.0, start_s); dur_s = max(0.1, dur_s)
        i0 = int(start_s * sr); i1 = int((start_s + dur_s) * sr)
        i0 = clamp(i0, 0, len(y))
        i1 = clamp(i1, 0, len(y))
        if i1 <= i0: return False
        seg = y[i0:i1].astype(np.float32)
        sf.write(out_path, seg, sr)  # write WAV
        return True
    except Exception:
        return False

def extract_rapid_fire_snippets(y: np.ndarray, sr: int, p: Dict[str, Any], best_idx: int, worst_idx: int) -> Dict[str, Optional[str]]:
    """G1: Build short WAV clips (≈1.6s) around best/tough prompt windows."""
    res = {"best_moment_audio": None, "tough_moment_audio": None}
    starts_ms = p.get("prompt_starts") or []
    win = float(p.get("prompt_len_sec") or 5.0)
    responses = p.get("responses", [])

    def center_for_idx(i: int) -> float:
        if i < 0 or i >= len(starts_ms): return 0.0
        base = float(starts_ms[i]) / 1000.0
        t = 0.5 * win
        if i < len(responses):
            rt = float(responses[i].get("time", 0.0) or 0.0)
            if rt > 0.0:
                t = min(rt, win - 0.2)
        return base + t

    # best
    if best_idx >= 0 and len(y) > 0:
        c = center_for_idx(best_idx)
        path = os.path.join(UPLOAD_DIR, f"g1_best_{int(datetime.datetime.utcnow().timestamp()*1000)}.wav")
        if save_wav_segment(y, sr, c - 0.8, 1.6, path):
            res["best_moment_audio"] = "/uploads/" + os.path.basename(path)

    # tough
    if worst_idx >= 0 and len(y) > 0:
        c = center_for_idx(worst_idx)
        path = os.path.join(UPLOAD_DIR, f"g1_tough_{int(datetime.datetime.utcnow().timestamp()*1000)}.wav")
        if save_wav_segment(y, sr, c - 0.8, 1.6, path):
            res["tough_moment_audio"] = "/uploads/" + os.path.basename(path)

    return res

def extract_triple_step_snippets(y: np.ndarray, sr: int, events: List[Dict[str, float]], limit: int = 3) -> List[str]:
    """
    G3: Build short WAV clips (~1.6s) around "integration" events.
    events: list of {idx: int, t_ms: float} where t_ms is relative to start of recording.
    """
    if not y.size or not events:
        return []
    # Sort by time, keep first few
    evs = sorted(events, key=lambda e: float(e.get("t_ms", 0.0)))[:limit]
    out_urls: List[str] = []
    for ev in evs:
        center_s = float(ev.get("t_ms", 0.0)) / 1000.0
        start_s = max(0.0, center_s - 0.8)
        path = os.path.join(UPLOAD_DIR, f"g3_integration_{int(datetime.datetime.utcnow().timestamp()*1000)}.wav")
        if save_wav_segment(y, sr, start_s, 1.6, path):
            out_urls.append("/uploads/" + os.path.basename(path))
    return out_urls

def rapid_fire_coherence_proxy(prompts: List[str], responses: List[Dict[str, Any]]) -> Optional[float]:
    """
    Estimate coherence for rapid fire game by comparing each response to its prompt using embeddings.
    Returns average similarity (0-1) or None if insufficient data.
    """
    if not prompts or not responses:
        return None
    texts = []
    for i, r in enumerate(responses):
        txt = r.get("text", "")
        if txt and i < len(prompts):
            texts.append((prompts[i], txt))
    if not texts:
        return None
    prompt_texts, response_texts = zip(*texts)
    em_prompts = embed_model.encode(list(prompt_texts), normalize_embeddings=True)
    em_responses = embed_model.encode(list(response_texts), normalize_embeddings=True)
    sims = util.cos_sim(em_responses, em_prompts).cpu().numpy().flatten()
    return float(np.clip(np.mean(sims), 0, 1))

# =========================
# System
# =========================
@app.get("/health")
def health():
    return {"status": "ok", "llm": "gemini" if gemini_model else "fallback"}

# =========================
# User & storage
# =========================
@app.post("/api/user/upsert")
def user_upsert(payload: Dict[str, str]):
    name = (payload or {}).get("name", "").strip() or "Player"
    with Session(engine) as s:
        u = s.exec(select(User).where(User.name == name)).first()
        if not u:
            u = User(name=name)
            s.add(u); s.commit(); s.refresh(u)
        return {"id": u.id, "name": u.name}

@app.post("/api/session/save")
def session_save(payload: Dict[str, Any]):
    name = (payload or {}).get("player", "").strip() or "Player"
    with Session(engine) as s:
        u = s.exec(select(User).where(User.name == name)).first()
        if not u:
            u = User(name=name); s.add(u); s.commit(); s.refresh(u)
        log = SessionLog(
            user_id=u.id,
            game=payload.get("game", "Unknown"),
            metrics_json=json.dumps(payload.get("metrics", {}), ensure_ascii=False),
            tips=payload.get("tips", ""),
            summary=payload.get("summary", ""),
            next_challenge=payload.get("next_challenge", ""),
        )
        s.add(log); s.commit(); s.refresh(log)
        return {"ok": True, "id": log.id}

@app.get("/api/history")
def get_history(player: str, limit: int = 50):
    with Session(engine) as s:
        u = s.exec(select(User).where(User.name == player)).first()
        if not u:
            return {"items": []}
        logs = s.exec(
            select(SessionLog)
            .where(SessionLog.user_id == u.id)
            .order_by(SessionLog.created_at.desc())
            .limit(limit)
        ).all()
        items = []
        for L in logs:
            items.append({
                "id": L.id,
                "game": L.game,
                "metrics": json.loads(L.metrics_json or "{}"),
                "tips": L.tips,
                "summary": L.summary,
                "next_challenge": L.next_challenge,
                "created_at": L.created_at.isoformat(),
            })
        return {"items": items}

@app.get("/api/analytics/user_summary")
def analytics_user_summary(player: str):
    with Session(engine) as s:
        u = s.exec(select(User).where(User.name == player)).first()
        if not u: return {"games": {}}
        logs = s.exec(select(SessionLog).where(SessionLog.user_id == u.id)).all()
        out: Dict[str, Any] = {}
        for L in logs:
            m = json.loads(L.metrics_json or "{}")
            arr = out.setdefault(L.game, [])
            arr.append({"t": L.created_at.isoformat(), **m})
        return {"games": out}

# =========================
# Content generation
# =========================
@app.post("/api/generate/words")
def generate_words(topic: str = Form(...), count: int = Form(6)):
    if gemini_model:
        prompt = (
            f"Generate {count} short, diverse distractor words (single words) relevant or "
            f"contrastive to the topic: '{topic}'. Return as a comma-separated list only."
        )
        try:
            out = gemini_model.generate_content(prompt)
            text = (out.text or "").strip()
            words = [w.strip() for w in text.replace("\n", " ").split(",") if w.strip()]
            words = words[:count] if words else []
            if words:
                return {"topic": topic, "words": words}
        except Exception:
            pass
    seeds = ["compass","deadline","river","algorithm","nostalgia","gratitude","pumpkin","microwave","puzzle","marathon","lighthouse","canvas","echo","battery","blueprint"]
    rng = np.random.default_rng()
    return {"topic": topic, "words": rng.choice(seeds, size=min(count, len(seeds)), replace=False).tolist()}

@app.post("/api/generate/analogy_prompts")
async def generate_prompts(
    request: Request,
    count_q: Optional[int] = Query(None),
    count_b: Optional[int] = Body(None),
    count_f: Optional[int] = Form(None),
):
    c = 10
    try:
        raw = await request.json()
        if isinstance(raw, dict) and "count" in raw:
            c = int(raw.get("count", c))
    except Exception:
        pass
    if count_b is not None: c = int(count_b)
    if count_f is not None: c = int(count_f)
    if count_q is not None: c = int(count_q)

    lines: List[str] = []
    if gemini_model:
        prompt = (
            f"Create {c} creative analogy stems of the form \"X is like —\" across "
            f"work, life, nature, tech, sport. Return each as one line. No preamble."
        )
        try:
            out = gemini_model.generate_content(prompt)
            text = (out.text or "").strip()
            for ln in text.splitlines():
                ln = re.sub(r"^[•\-\d\.\)\s]+", "", ln).strip()
                if not ln:
                    continue
                if " is like" in ln or "—" in ln:
                    clean = ln if "—" in ln else (ln.replace(" - ", " — ").rstrip() + " —")
                    lines.append(clean)
        except Exception:
            pass

    if not lines:
        lines = [
            "Success is like —","Business is like —","Chess is like —","Love is like —",
            "Learning is like —","The future is like —","Trust is like —","Creativity is like —",
            "Leadership is like —","Growth is like —"
        ]
    return {"prompts": lines[:c]}

# =========================
# Analysis endpoints
# =========================

@app.post("/api/analyze/g1_full")
async def analyze_g1_full(payload: str = Form(...), audio: UploadFile = File(...)):
    try:
        p = json.loads(payload)
    except Exception:
        return JSONResponse({"error":"bad payload"}, status_code=400)

    y, sr = load_audio(audio)
    base = prosody_metrics(y, sr)
    base.update(transcript_metrics(p.get("transcript",""), base.get("duration_sec", 0.0)))

    responses = p.get("responses", [])
    on_time = sum(1 for r in responses if not r.get("late") and r.get("text"))
    total = int(p.get("prompt_len_sec") and len(p.get("prompts", [])) or len(responses) or 1)
    response_rate = int(round(100 * on_time / max(1, total)))
    times = [float(r.get("time", 0.0)) for r in responses if r.get("text")]
    avg_time = float(np.mean(times)) if times else 0.0
    p90_time = float(np.percentile(times, 90)) if times else 0.0

    best_idx = int(np.argmin(times)) if times else -1
    worst_idx = int(np.argmax(times)) if times else -1

    coh = rapid_fire_coherence_proxy(p.get("prompts", []), responses)
    base["coherence"] = coh if coh is not None else 0.0

    scores = rubric_scores(base)
    scores.update({
        "response_rate": response_rate,
        "response_time_avg": round(avg_time, 2),
        "response_time_p90": round(p90_time, 2),
        "best_idx": best_idx,
        "worst_idx": worst_idx,
        "stuck_idx": (worst_idx if (worst_idx >= 0 and (responses[worst_idx].get('late') or responses[worst_idx].get('time', 0)>p.get('prompt_len_sec',5))) else -1)
    })
    scores["energy_label"] = energy_label_from_metrics(scores)

    snips = extract_rapid_fire_snippets(y, sr, p, best_idx, worst_idx)

    tips = llm_tips("Rapid Fire", {**base, **scores}, p.get("transcript",""))
    s_next = llm_summary_and_next("Rapid Fire", {**base, **scores}, p.get("transcript",""))

    return {
        "metrics": {**base, **scores, **snips},
        "tips": tips,
        **s_next
    }

@app.post("/api/analyze/g2_full")
async def analyze_g2_full(payload: str = Form(...), audio: UploadFile = File(...)):
    p = json.loads(payload)
    y, sr = load_audio(audio)
    base = prosody_metrics(y, sr)
    base.update(transcript_metrics(p.get("transcript",""), base.get("duration_sec", 0.0)))

    acc = float(p.get("energy_match_accuracy", 0.0))
    rts = [float(x) for x in p.get("response_times", [])]
    avg_rt = float(np.mean(rts)) if rts else 0.0
    p90_rt = float(np.percentile(rts, 90)) if rts else 0.0

    scores = rubric_scores(base)
    scores.update({
        "energy_match_accuracy": round(acc, 1),
        "response_time_avg": round(avg_rt,2),
        "response_time_p90": round(p90_rt,2),
        "target_mood": "Calm" if acc<40 else ("Neutral" if acc<70 else "Passionate")
    })

    tips = llm_tips("The Conductor", {**base, **scores}, p.get("transcript",""))
    s_next = llm_summary_and_next("The Conductor", {**base, **scores}, p.get("transcript",""))
    return {"metrics": {**base, **scores}, "tips": tips, **s_next}

@app.post("/api/analyze/g3_full")
async def analyze_g3_full(payload: str = Form(...), audio: UploadFile = File(...)):
    p = json.loads(payload)
    y, sr = load_audio(audio)
    base = prosody_metrics(y, sr)
    base.update(transcript_metrics(p.get("transcript",""), base.get("duration_sec", 0.0)))

    coh = coherence_score(p.get("topic",""), p.get("transcript",""))
    base["coherence"] = coh
    words_total = max(1, len(p.get("words", [])))
    integrated = int(p.get("integrated", 0))
    integration_rate = int(round(100 * integrated / words_total))

    scores = rubric_scores(base)
    scores.update({
        "integration_rate": integration_rate,
        "missed_words": p.get("missed_words", [])
    })

    # NEW: build audio clips for best integrations
    evs = p.get("integration_events") or []
    clips = extract_triple_step_snippets(y, sr, evs, limit=3)

    tips = llm_tips("Triple Step", {**base, **scores}, p.get("transcript",""))
    s_next = llm_summary_and_next("Triple Step", {**base, **scores}, p.get("transcript",""))
    return {
        "metrics": {**base, **scores, "integration_clips": clips},
        "tips": tips,
        **s_next
    }
