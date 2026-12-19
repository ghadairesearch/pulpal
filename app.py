"""Pulpal review app.

Reviewers A, B and C each sign in with their own access code. Each reviewer
sees the question sets of the two pairs they belong to:

    A -> pair_AB + pair_AC
    B -> pair_AB + pair_BC
    C -> pair_AC + pair_BC

so every question is reviewed by exactly two reviewers.

Environment variables (set them in Render, never in the repo):
    REVIEWER_A_CODE, REVIEWER_B_CODE, REVIEWER_C_CODE   access codes
    REVIEWER_A_NAME, ...                                 optional display names
    ADMIN_CODE                                           code for /admin
    SECRET_KEY                                           optional; signs sign-in tokens
    DATABASE_URL                                         PostgreSQL (SQLite if unset)
"""
from fastapi import FastAPI, HTTPException, Header, Depends
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, Response
from typing import Optional, Dict, Any
from datetime import datetime, timezone
import base64
import csv
import hashlib
import hmac
import io
import json
import os
import random
import re
import secrets
import sqlite3
import time

try:
    import psycopg
except ImportError:
    psycopg = None

app = FastAPI()

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
QUESTION_SETS_DIR = os.path.join(BASE_DIR, "question_sets")
RADIOGRAPHS_DIR = os.path.join(BASE_DIR, "radiographs")
REVIEWS_DB_FILE = os.path.join(BASE_DIR, "reviews.db")
DATABASE_URL = os.getenv("DATABASE_URL")
USING_POSTGRES = bool(DATABASE_URL)
ADMIN_CODE = os.getenv("ADMIN_CODE", "")
TOKEN_LIFETIME_SECONDS = 30 * 24 * 3600

REVIEWERS = ["A", "B", "C", "A2", "B2"]
# Extra logins that copy another reviewer's questions and order, with their own saved reviews.
COPY_OF = {"A2": "A", "B2": "B"}


def source_reviewer(reviewer):
    return COPY_OF.get(reviewer, reviewer)


def pairs_for(reviewer):
    return [p for p in PAIRS if source_reviewer(reviewer) in p]
PAIRS = ["AB", "AC", "BC"]
# Fixed seed so each reviewer always gets the same mixed order (needed for resuming).
ORDER_SEED = 20261219

# Fields that would unblind a reviewer; they stay on the server.
HIDDEN_FIELDS = {
    "approach", "arm", "target_diagnosis", "generation_seed", "shuffle_seed",
    "shuffle_check_needed", "assigned_findings", "recovered_from",
    "recovered_from_raw_response", "radiograph", "option_order",
}


# ---------------------------------------------------------------- database

def get_connection():
    if USING_POSTGRES:
        if psycopg is None:
            raise RuntimeError("DATABASE_URL is set, but psycopg is not installed")
        return psycopg.connect(DATABASE_URL)
    return sqlite3.connect(REVIEWS_DB_FILE, timeout=30)


def sql(statement):
    """Queries are written with ? placeholders; PostgreSQL needs %s."""
    return statement.replace("?", "%s") if USING_POSTGRES else statement


def utc_now():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def initialize_database():
    with get_connection() as connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
        """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS reviewer_reviews (
                reviewer TEXT NOT NULL,
                item_id TEXT NOT NULL,
                payload TEXT NOT NULL,
                submitted_at TEXT NOT NULL,
                PRIMARY KEY (reviewer, item_id)
            )
        """)
        if not os.getenv("SECRET_KEY"):
            row = connection.execute(sql("SELECT value FROM app_settings WHERE key = ?"), ("secret_key",)).fetchone()
            if row is None:
                connection.execute(
                    sql("INSERT INTO app_settings (key, value) VALUES (?, ?)"),
                    ("secret_key", secrets.token_hex(32)),
                )


# ---------------------------------------------------------------- questions

def humanize(label):
    """'SymptomaticIrreversiblePulpitisWithNormalApicalTissues' ->
    'Symptomatic Irreversible Pulpitis with Normal Apical Tissues'."""
    if not isinstance(label, str) or " " in label.strip():
        return label
    words = re.findall(r"[A-Z]+(?=[A-Z][a-z]|$)|[A-Z]?[a-z]+|\d+", label)
    small = {"with", "and", "of", "or", "to", "in"}
    return " ".join(w.lower() if i > 0 and w.lower() in small else w for i, w in enumerate(words)) or label


def item_id(question):
    return f"{question.get('arm', 'arm')}:{question.get('question_id')}"


def load_question_sets():
    sets = {}
    for pair in PAIRS:
        path = os.path.join(QUESTION_SETS_DIR, f"pair_{pair}.json")
        if not os.path.exists(path):
            raise RuntimeError(f"Missing question set: {path}")
        with open(path, "r", encoding="utf-8") as f:
            questions = json.load(f)
        for q in questions:
            q["_item_id"] = item_id(q)
            q["_pair"] = pair
        sets[pair] = questions
    return sets


QUESTION_SETS = load_question_sets()
ALL_ITEMS = {q["_item_id"]: q for qs in QUESTION_SETS.values() for q in qs}
if len(ALL_ITEMS) != sum(len(qs) for qs in QUESTION_SETS.values()):
    raise RuntimeError("Two questions share the same arm and question_id")


def radiograph_file(question):
    radiograph = question.get("radiograph") or {}
    return radiograph.get("image_file") or ""


def radiograph_available(filename):
    return bool(filename) and os.path.isfile(os.path.join(RADIOGRAPHS_DIR, filename))


def questions_for(reviewer):
    pairs = pairs_for(reviewer)
    questions = [q for p in pairs for q in QUESTION_SETS[p]]
    order = random.Random(f"{ORDER_SEED}-{source_reviewer(reviewer)}")
    questions = sorted(questions, key=lambda q: q["_item_id"])
    order.shuffle(questions)
    return questions


def public_question(question):
    """What the browser is allowed to see."""
    shown = {k: v for k, v in question.items() if k not in HIDDEN_FIELDS and not k.startswith("_")}
    shown["item_id"] = question["_item_id"]
    shown["options"] = {k: humanize(v) for k, v in (question.get("options") or {}).items()}
    image = radiograph_file(question)
    shown["image"] = f"radiographs/{image}" if radiograph_available(image) else ""
    shown["image_missing"] = bool(image) and not radiograph_available(image)
    return shown


# ---------------------------------------------------------------- sign-in

def secret_key():
    env_key = os.getenv("SECRET_KEY")
    if env_key:
        return env_key.encode()
    with get_connection() as connection:
        row = connection.execute(sql("SELECT value FROM app_settings WHERE key = ?"), ("secret_key",)).fetchone()
    return row[0].encode()


def reviewer_code(reviewer):
    return os.getenv(f"REVIEWER_{reviewer}_CODE", "")


def reviewer_name(reviewer):
    return os.getenv(f"REVIEWER_{reviewer}_NAME", "") or f"Reviewer {reviewer}"


def make_token(role, subject):
    body = json.dumps({"role": role, "sub": subject, "exp": int(time.time()) + TOKEN_LIFETIME_SECONDS})
    body_b64 = base64.urlsafe_b64encode(body.encode()).decode().rstrip("=")
    signature = hmac.new(secret_key(), body_b64.encode(), hashlib.sha256).hexdigest()
    return f"{body_b64}.{signature}"


def read_token(authorization):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Please sign in")
    try:
        body_b64, signature = authorization[len("Bearer "):].split(".", 1)
        expected = hmac.new(secret_key(), body_b64.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(signature, expected):
            raise ValueError
        body = json.loads(base64.urlsafe_b64decode(body_b64 + "=" * (-len(body_b64) % 4)))
    except (ValueError, json.JSONDecodeError):
        raise HTTPException(status_code=401, detail="Please sign in")
    if body.get("exp", 0) < time.time():
        raise HTTPException(status_code=401, detail="Your session has expired. Please sign in again")
    return body


def current_reviewer(authorization: Optional[str] = Header(default=None)):
    body = read_token(authorization)
    if body.get("role") != "reviewer" or body.get("sub") not in REVIEWERS:
        raise HTTPException(status_code=401, detail="Please sign in as a reviewer")
    return body["sub"]


def require_admin(authorization: Optional[str] = Header(default=None)):
    if read_token(authorization).get("role") != "admin":
        raise HTTPException(status_code=403, detail="Admin sign-in required")
    return True


initialize_database()


# ---------------------------------------------------------------- reviewer API

@app.post("/api/login")
def login(payload: Dict[str, Any]):
    reviewer = str(payload.get("username", "")).strip().upper()
    code = str(payload.get("code", ""))
    expected = reviewer_code(reviewer) if reviewer in REVIEWERS else ""
    if not expected or not hmac.compare_digest(code, expected):
        raise HTTPException(status_code=401, detail="Wrong reviewer name or access code")
    return {"token": make_token("reviewer", reviewer), "username": reviewer, "display_name": reviewer_name(reviewer)}


def reviewed_items(reviewer):
    with get_connection() as connection:
        rows = connection.execute(
            sql("SELECT item_id FROM reviewer_reviews WHERE reviewer = ?"), (reviewer,)
        ).fetchall()
    return {row[0] for row in rows}


@app.get("/api/me/cases")
def my_cases(reviewer=Depends(current_reviewer)):
    done = reviewed_items(reviewer)
    cases = []
    for question in questions_for(reviewer):
        shown = public_question(question)
        shown["reviewed"] = question["_item_id"] in done
        cases.append(shown)
    return {"username": reviewer, "display_name": reviewer_name(reviewer), "cases": cases}


@app.post("/api/review")
def save_review(payload: Dict[str, Any], reviewer=Depends(current_reviewer)):
    key = str(payload.get("item_id", ""))
    question = ALL_ITEMS.get(key)
    if question is None or question["_pair"] not in pairs_for(reviewer):
        raise HTTPException(status_code=403, detail="This question is not assigned to you")

    review = dict(payload)
    review.update({
        "reviewer": reviewer,
        "item_id": key,
        "pair": question["_pair"],
        "arm": question.get("arm"),
        "question_id": question.get("question_id"),
        "target_diagnosis": question.get("target_diagnosis"),
        "radiograph_file": radiograph_file(question),
        "radiograph_shown": radiograph_available(radiograph_file(question)),
        "submitted_at": utc_now(),
    })
    with get_connection() as connection:
        connection.execute(
            sql("""
                INSERT INTO reviewer_reviews (reviewer, item_id, payload, submitted_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(reviewer, item_id) DO UPDATE SET
                    payload = excluded.payload,
                    submitted_at = excluded.submitted_at
            """),
            (reviewer, key, json.dumps(review, ensure_ascii=False), review["submitted_at"]),
        )
    return {"status": "ok"}


def read_reviews(reviewer=None):
    with get_connection() as connection:
        if reviewer is None:
            rows = connection.execute("SELECT payload FROM reviewer_reviews ORDER BY reviewer, submitted_at").fetchall()
        else:
            rows = connection.execute(
                sql("SELECT payload FROM reviewer_reviews WHERE reviewer = ? ORDER BY submitted_at"), (reviewer,)
            ).fetchall()
    return [json.loads(row[0]) for row in rows]


@app.get("/api/me/reviews")
def my_reviews(reviewer=Depends(current_reviewer)):
    blinded = {"pair", "arm", "target_diagnosis", "radiograph_file"}
    return [{k: v for k, v in r.items() if k not in blinded} for r in read_reviews(reviewer)]


# ---------------------------------------------------------------- admin API

@app.post("/api/admin/login")
def admin_login(payload: Dict[str, Any]):
    if not ADMIN_CODE:
        raise HTTPException(status_code=503, detail="Admin page is off: set ADMIN_CODE in the server settings")
    if not hmac.compare_digest(str(payload.get("code", "")), ADMIN_CODE):
        raise HTTPException(status_code=401, detail="Wrong admin code")
    return {"token": make_token("admin", "admin")}


@app.get("/api/admin/status")
def admin_status(_=Depends(require_admin)):
    reviewers = []
    for reviewer in REVIEWERS:
        assigned = questions_for(reviewer)
        done = reviewed_items(reviewer)
        reviewers.append({
            "username": reviewer,
            "display_name": reviewer_name(reviewer),
            "code_set": bool(reviewer_code(reviewer)),
            "pairs": pairs_for(reviewer),
            "copy_of": COPY_OF.get(reviewer),
            "assigned": len(assigned),
            "submitted": len(done & {q["_item_id"] for q in assigned}),
        })
    needed = sorted({radiograph_file(q) for q in ALL_ITEMS.values() if radiograph_file(q)})
    return {
        "reviewers": reviewers,
        "total_questions": len(ALL_ITEMS),
        "radiographs_needed": needed,
        "radiographs_missing": [f for f in needed if not radiograph_available(f)],
    }


CSV_FIELDS = [
    "reviewer", "pair", "arm", "question_id", "item_id", "target_diagnosis",
    "radiograph_file", "radiograph_shown", "selected_option", "correct_option",
    "answered_correctly", "time_to_answer_seconds", "time_to_review_seconds",
    "total_question_time_seconds", "review_completed", "usefulness",
    "inappropriate_explanation", "rated_difficulty", "original_difficulty",
    "distractor_quality_A", "distractor_quality_B", "distractor_quality_C", "distractor_quality_D",
    "explanation_accuracy_A", "explanation_accuracy_B", "explanation_accuracy_C", "explanation_accuracy_D",
    "image_fit", "image_comment", "time_to_image_review_seconds", "submitted_at",
]


@app.get("/api/admin/reviews")
def admin_reviews(_=Depends(require_admin)):
    return read_reviews()


@app.get("/api/admin/reviews.csv")
def admin_reviews_csv(_=Depends(require_admin)):
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=CSV_FIELDS)
    writer.writeheader()
    for r in read_reviews():
        dq = r.get("distractor_quality") or {}
        ea = r.get("explanation_medical_accuracy") or {}
        row = {field: r.get(field, "") for field in CSV_FIELDS}
        row["original_difficulty"] = r.get("question_difficulty_label", "")
        for key in "ABCD":
            row[f"distractor_quality_{key}"] = dq.get(key, "")
            row[f"explanation_accuracy_{key}"] = ea.get(key, "")
        writer.writerow(row)
    return Response(
        content="\ufeff" + buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="pulpal_reviews_{datetime.now():%Y-%m-%d}.csv"'},
    )


# ---------------------------------------------------------------- pages and files

os.makedirs(RADIOGRAPHS_DIR, exist_ok=True)
app.mount("/radiographs", StaticFiles(directory=RADIOGRAPHS_DIR), name="radiographs")

NO_CACHE = {"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"}
PUBLIC_FILES = {"main.js", "style.css", "admin.js"}


@app.get("/")
def read_index():
    return FileResponse(os.path.join(BASE_DIR, "index.html"), headers=NO_CACHE)


@app.get("/admin")
def read_admin():
    return FileResponse(os.path.join(BASE_DIR, "admin.html"), headers=NO_CACHE)


@app.get("/{filename}")
def read_static(filename: str):
    # Only page assets are public; question sets, databases and code are not.
    if filename not in PUBLIC_FILES:
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(os.path.join(BASE_DIR, filename), headers=NO_CACHE)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
