#!/usr/bin/env bash
set -e
# export GEMINI_API_KEY=your_key_here
python -m uvicorn main:app --reload --host 0.0.0.0 --port 8000
