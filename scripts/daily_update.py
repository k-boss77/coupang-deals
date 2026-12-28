#!/usr/bin/env python3
"""쿠팡 특가 자동 수집 — 매일 1회(9콜) 쿠팡 파트너스 Open API → GitHub Pages 데이터 갱신.

흐름
1) API 9회 호출 (호출 간 1.2초 간격, 재시도 없음)
   - products/bestcategories/1016?limit=100   (가전·디지털)
   - products/bestcategories/1014?limit=100   (생활용품)
   - products/goldbox                          (오늘의 골드박스)
   - products/search?keyword=<6개>&limit=10    (워치리스트 모델명 키워드 6종)
   HTTP 401/403/429 (또는 인증/한도 rCode) 이면 즉시 중단하고 아무 파일도 덮어쓰지 않는다.
   - 모든 API 호출에 subId=coupangdeals(채널 아이디)를 넣고, 상품 URL 에도 subid=coupangdeals 를 보장한다(with_subid).
2) 정제: 카테고리 필터, productId 중복 제거(srcs·kws 병합)
3) data/history/YYYY-MM-DD.json 저장
   - 워치리스트에서 이전에 추적하던 상품이 오늘 검색에 없으면 status="미노출", price=null 로 기록
     (다른 상품 가격으로 채우지 않는다)
4) 누적 이력으로 data/catalog.json · data/latest.json · data/latest.csv 생성
5) 상품 이미지 400px WebP 썸네일 생성 → data/thumbs/{productId}.webp
   - catalog 각 item 에 thumb 상대 경로(data/thumbs/....webp)를 넣고 원본 image URL 은 유지
   - catalog 에 없는 오래된 썸네일은 정리, 이미 받은 썸네일은 manifest 로 건너뜀
   - Pillow 필요(requirements.txt). 실패한 상품은 thumb 를 비워 프론트가 원본으로 fallback
   - API 호출 없이 썸네일만 갱신: python3 scripts/daily_update.py --thumbs-only [--force]

환경변수: COUPANG_ACCESS_KEY, COUPANG_SECRET_KEY
  - 키 값은 어떤 로그·파일에도 출력·저장하지 않는다.
  - GitHub Actions 에서는 Repository Secrets 를 환경변수로 넘겨준다.

로컬 시드(오늘처럼 API 호출 없이 기존 수집본 변환)는 make_seed_snapshot() 을 사용한다.
"""
from __future__ import annotations

import csv
import hashlib
import hmac
import io
import json
import os
import re
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR.parent / "data"
HISTORY_DIR = DATA_DIR / "history"

KST = timezone(timedelta(hours=9))
WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"]

THUMB_SIZE = 400
THUMB_QUALITY = 72
THUMB_MAX_WORKERS = 8
THUMB_RETRIES = 3
THUMB_MIN_BYTES = 300
THUMB_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)

DOMAIN = "https://api-gateway.coupang.com"
API_PREFIX = "/v2/providers/affiliate_open_api/apis/openapi/v1"
TIMEOUT_SEC = 20
SLEEP_BETWEEN_SEC = 1.2
WATCH_LIMIT = 10
SUB_ID = "coupangdeals"    # 쿠팡 파트너스 채널 아이디(쿠팡 특가 전용) — API 호출·딥링크 URL 에 붙인다

# 2026-12-16 승규 님 지시(뮤즈 의견): 넓은 키워드 대신 실제 상품명/모델명 6개로 좁혀
# 매일 같은 productId 의 가격이 안정적으로 쌓이도록 한다. (총 9콜: 카테고리 2 + 골드박스 1 + 워치 6)
# 2026-12-16 승규 님 지시: 워치리스트 키워드에서 노트북("LG 그램 14") 제외.
WATCHLIST_KEYWORDS = [
    "한일의료기 탄소 전기요",
    "넥소버 가습기",
    "애니클리어 HOT3",
    "비브르 V25000",
    "아이룸 차이슨",
    "리빙웰 에어프라이어",
]
WATCH_KEYWORDS = WATCHLIST_KEYWORDS

BASE_ENDPOINTS = [
    ("best_1016", "digital", "가전·디지털", "1016",
     f"{API_PREFIX}/products/bestcategories/1016?limit=100&subId={SUB_ID}"),
    ("best_1014", "living", "생활용품", "1014",
     f"{API_PREFIX}/products/bestcategories/1014?limit=100&subId={SUB_ID}"),
    ("goldbox", "gold", "오늘의 골드박스", None,
     f"{API_PREFIX}/products/goldbox?subId={SUB_ID}"),
]

SEARCH_PATH = f"{API_PREFIX}/products/search"
STOP_STATUSES = {401, 403, 429}
STOP_RCODES = {"4004", "4005", "4290"}

GROUP_ORDER = {"gold": 0, "watch": 1, "digital": 2, "living": 3}
GROUP_LABEL = {"gold": "골드박스", "watch": "워치리스트", "digital": "가전·디지털", "living": "생활용품"}
DISCLOSURE = "이 페이지는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다."
PRICE_NOTE = "API 확인가 (쿠폰·카드할인 미포함)"

KEEP_CATEGORIES = {"가전디지털", "생활용품", "주방용품", "가구/홈인테리어", "자동차용품"}
DROP_CATEGORIES = {"국내투어", "식품", "도서/음반", "패션의류", "뷰티", "로켓프레시"}
BABY_CONSUMABLE_RE = re.compile(
    r"(매직캔|매직롤|매직\s?리필|매직리필|이지캔|리필|기저귀\s?쓰레기|기저귀봉투|배변봉투|물티슈|세제|속뚜껑)"
)


# ---------------------------------------------------------------------------
# 1) 쿠팡 파트너스 Open API
# ---------------------------------------------------------------------------
def make_authorization(method: str, path_with_query: str, access_key: str, secret_key: str) -> str:
    """CEA HMAC-SHA256 서명 헤더 (signed_date + method + path + query)."""
    path, _, query = path_with_query.partition("?")
    now = time.gmtime()
    signed_date = time.strftime("%y%m%d", now) + "T" + time.strftime("%H%M%S", now) + "Z"
    message = signed_date + method + path + query
    signature = hmac.new(secret_key.encode("utf-8"), message.encode("utf-8"), hashlib.sha256).hexdigest()
    return (
        f"CEA algorithm=HmacSHA256, access-key={access_key}, "
        f"signed-date={signed_date}, signature={signature}"
    )


def http_get(path_with_query: str, access_key: str, secret_key: str):
    """GET 1회. (status, body_text, json_or_none, network_error) 반환. 재시도 없음."""
    req = urllib.request.Request(
        DOMAIN + path_with_query,
        method="GET",
        headers={
            "Authorization": make_authorization("GET", path_with_query, access_key, secret_key),
            "Content-Type": "application/json;charset=UTF-8",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_SEC) as resp:
            status = resp.getcode()
            body = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        status = e.code
        try:
            body = e.read().decode("utf-8", errors="replace")
        except Exception:
            body = ""
        try:
            return status, body, json.loads(body), None
        except Exception:
            return status, body, None, None
    except Exception as e:  # 네트워크 오류
        return None, "", None, f"{type(e).__name__}: {e}"

    try:
        return status, body, json.loads(body), None
    except Exception:
        return status, body, None, None


def extract_product_list(payload):
    """응답 payload 에서 상품 배열 추출."""
    if not isinstance(payload, dict):
        return []
    data = payload.get("data")
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for k in ("productData", "products", "items"):
            v = data.get(k)
            if isinstance(v, list):
                return v
    return []


def fetch_all(access_key: str, secret_key: str, sleep_sec: float = SLEEP_BETWEEN_SEC):
    """9회 호출. (raw, aborted_reason, errors) 반환.

    인증/한도 오류(401/403/429, rCode 4004/4005/4290)면 즉시 중단하고 aborted_reason 을 채운다.
    """
    fetched_at = datetime.now(KST).isoformat(timespec="seconds")
    raw = {
        "fetched_at": fetched_at,
        "source": "coupang partners open api",
        "endpoints": {},
        "watchlist": {"keywords_order": list(WATCH_KEYWORDS), "limit": WATCH_LIMIT, "keywords": {}},
    }
    errors = []
    aborted_reason = None
    calls_made = 0

    def wait():
        nonlocal calls_made
        if calls_made > 0 and sleep_sec > 0:
            time.sleep(sleep_sec)
        calls_made += 1

    # 본 목록 3회
    for key, _g, label, category_id, path in BASE_ENDPOINTS:
        if aborted_reason:
            raw["endpoints"][key] = {
                "label": label, "category_id": category_id, "request_path": path,
                "skipped": True, "reason": aborted_reason,
            }
            continue
        wait()
        status, body, payload, net_err = http_get(path, access_key, secret_key)
        entry = {"label": label, "category_id": category_id, "request_path": path, "http_status": status}
        if net_err:
            entry["network_error"] = net_err
            errors.append(f"{key}: network error")
            raw["endpoints"][key] = entry
            print(f"[fetch] {key}: network error ({net_err})")
            continue
        if payload is None:
            entry["raw_response"] = {"_raw_text": body[:2000]}
            errors.append(f"{key}: HTTP {status} non-JSON")
            raw["endpoints"][key] = entry
            print(f"[fetch] {key}: HTTP {status} non-JSON")
            if status in STOP_STATUSES:
                aborted_reason = f"HTTP {status} — 즉시 중단"
                print(f"[fetch] {key}: 인증/한도 오류(HTTP {status}) → 남은 호출 중단")
            continue
        r_code = payload.get("rCode") if isinstance(payload, dict) else None
        r_message = payload.get("rMessage") if isinstance(payload, dict) else None
        entry["rCode"] = r_code
        entry["rMessage"] = r_message
        if status != 200 or str(r_code) != "0":
            entry["raw_response"] = payload
            errors.append(f"{key}: HTTP {status} rCode {r_code}")
            raw["endpoints"][key] = entry
            print(f"[fetch] {key}: HTTP {status} rCode={r_code} rMessage={r_message}")
            if status in STOP_STATUSES or str(r_code) in STOP_RCODES:
                aborted_reason = f"HTTP {status} / rCode {r_code} — 즉시 중단"
                print("[fetch] 인증/한도 오류 → 남은 호출 중단")
            continue
        items = extract_product_list(payload)
        entry["count"] = len(items)
        entry["raw_response"] = payload
        raw["endpoints"][key] = entry
        print(f"[fetch] {key}: HTTP {status} 수신 {len(items)}건")

    # 워치리스트 키워드 6회 (총 3 + 6 = 9회)
    search_path = f"{API_PREFIX}/products/search"
    for kw in WATCH_KEYWORDS:
        if aborted_reason:
            raw["watchlist"]["keywords"][kw] = {
                "request_path": f"{search_path}?keyword={urllib.parse.quote(kw)}&limit={WATCH_LIMIT}&subId={SUB_ID}",
                "skipped": True, "reason": aborted_reason, "count": 0, "raw_response": None,
            }
            continue
        wait()
        query = urllib.parse.urlencode({"keyword": kw, "limit": WATCH_LIMIT, "subId": SUB_ID})
        path = f"{SEARCH_PATH}?{query}"
        status, body, payload, net_err = http_get(path, access_key, secret_key)
        entry = {"request_path": f"{SEARCH_PATH}?keyword={kw}&limit={WATCH_LIMIT}&subId={SUB_ID}", "http_status": status}
        if net_err:
            entry["network_error"] = net_err
            errors.append(f"watch:{kw}: network error")
            raw["watchlist"]["keywords"][kw] = entry
            print(f"[fetch] watch:{kw}: network error ({net_err})")
            continue
        if payload is None:
            entry["raw_response"] = {"_raw_text": body[:2000]}
            errors.append(f"watch:{kw}: HTTP {status} non-JSON")
            raw["watchlist"]["keywords"][kw] = entry
            print(f"[fetch] watch:{kw}: HTTP {status} non-JSON")
            if status in STOP_STATUSES:
                aborted_reason = f"HTTP {status} — 즉시 중단"
            continue
        r_code = payload.get("rCode") if isinstance(payload, dict) else None
        r_message = payload.get("rMessage") if isinstance(payload, dict) else None
        entry["rCode"] = r_code
        entry["rMessage"] = r_message
        if status != 200 or str(r_code) != "0":
            entry["raw_response"] = payload
            errors.append(f"watch:{kw}: HTTP {status} rCode {r_code}")
            raw["watchlist"]["keywords"][kw] = entry
            print(f"[fetch] watch:{kw}: HTTP {status} rCode={r_code} rMessage={r_message}")
            if status in STOP_STATUSES or str(r_code) in STOP_RCODES:
                aborted_reason = f"HTTP {status} / rCode {r_code} — 즉시 중단"
                print("[fetch] 인증/한도 오류 → 남은 호출 중단")
            continue
        items = extract_product_list(payload)
        entry["count"] = len(items)
        entry["raw_response"] = payload
        raw["watchlist"]["keywords"][kw] = entry
        print(f"[fetch] watch:{kw}: HTTP {status} 수신 {len(items)}건")

    raw["watchlist"]["aborted_reason"] = aborted_reason
    print(f"[fetch] calls_made={calls_made} aborted={'yes' if aborted_reason else 'no'} errors={len(errors)}")
    return raw, aborted_reason, errors


# ---------------------------------------------------------------------------
# 2) 정제
# ---------------------------------------------------------------------------
def keep_row(category: str, name: str) -> bool:
    if category in KEEP_CATEGORIES:
        return True
    if category in DROP_CATEGORIES:
        return False
    if category == "출산/유아":
        return bool(BABY_CONSUMABLE_RE.search(name))
    return False


def keep_watch_row(category: str, name: str) -> bool:
    """워치리스트(키워드 검색) 행: 명백히 비관련인 카테고리만 제외."""
    if category in DROP_CATEGORIES:
        return False
    if category == "출산/유아":
        return bool(BABY_CONSUMABLE_RE.search(name))
    return True


def with_subid(url, sub_id=SUB_ID):
    """쿠팡 파트너스 링크(link.coupang.com)의 subid 를 채널 아이디로 보장한다.

    - subid 가 없으면 붙이고(lptag 바로 뒤), 다른 값이면 채널 아이디로 바꾼다.
    - 쿠팡 파트너스 링크가 아니면 그대로 둔다.
    """
    if not url or "link.coupang.com" not in str(url):
        return url
    m = re.search(r"([?&])subid=[^&]*", url)
    if m:
        return url[:m.start()] + f"{m.group(1)}subid={sub_id}" + url[m.end():]
    lt = re.search(r"([?&])lptag=[^&]*", url)
    if lt:
        return url[:lt.end()] + f"&subid={sub_id}" + url[lt.end():]
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}subid={sub_id}"


def _row_to_candidate(row, g, idx, kws=None):
    name = str(row.get("productName") or "").strip()
    cat = str(row.get("categoryName") or "").strip()
    price = int(round(float(row.get("productPrice") or 0)))
    rank = int(row.get("rank") or 0)
    pid = str(row.get("productId"))
    return {
        "orig": idx,
        "g": g,
        "pid": pid,
        "name": name,
        "price": price,
        "image": str(row.get("productImage") or ""),
        "url": with_subid(str(row.get("productUrl") or "")),
        "cat": cat,
        "rank": rank,
        "rocket": bool(row.get("isRocket")),
        "free": bool(row.get("isFreeShipping")),
        "kws": list(kws or []),
    }


def clean_snapshot(raw: dict):
    """raw 응답 → 하루치 스냅샷(dict). API 키 등은 포함되지 않는다."""
    fetched_at_raw = raw.get("fetched_at")
    fetched = datetime.fromisoformat(fetched_at_raw)
    if fetched.tzinfo is None:
        fetched = fetched.replace(tzinfo=KST)
    fetched_kst = fetched.astimezone(KST)
    date_str = fetched_kst.strftime("%Y-%m-%d")
    fetched_label = fetched_kst.strftime("%Y-%m-%d %H:%M")
    edition = f"{fetched_kst:%Y.%m.%d} ({WEEKDAYS[fetched_kst.weekday()]})"

    candidates = []
    orig_idx = 0
    endpoints = raw.get("endpoints") or {}
    for key, g, _label, _cid, _path in BASE_ENDPOINTS:
        entry = endpoints.get(key) or {}
        rr = entry.get("raw_response")
        items = extract_product_list(rr) if isinstance(rr, dict) else []
        for row in items:
            if not isinstance(row, dict):
                continue
            name = str(row.get("productName") or "").strip()
            cat = str(row.get("categoryName") or "").strip()
            if keep_row(cat, name):
                candidates.append(_row_to_candidate(row, g, orig_idx))
            orig_idx += 1
    base_raw_rows = orig_idx

    watch_order = list((raw.get("watchlist") or {}).get("keywords_order") or WATCH_KEYWORDS)
    watch_keywords = watch_order or list(WATCH_KEYWORDS)
    watch_entries = (raw.get("watchlist") or {}).get("keywords") or {}
    watch_stats = {}
    watch_raw_rows = 0
    watch_kept_rows = 0
    watch_success_kws = []
    for kw in watch_keywords:
        entry = watch_entries.get(kw) or {}
        rr = entry.get("raw_response")
        rows = extract_product_list(rr) if isinstance(rr, dict) else []
        ok = (entry.get("http_status") == 200 and str(entry.get("rCode")) == "0" and not entry.get("skipped"))
        if ok:
            watch_success_kws.append(kw)
        st = {"raw": 0, "kept": 0, "filtered": 0, "ok": ok}
        for row in rows:
            if not isinstance(row, dict):
                continue
            st["raw"] += 1
            watch_raw_rows += 1
            name = str(row.get("productName") or "").strip()
            cat = str(row.get("categoryName") or "").strip()
            if keep_watch_row(cat, name):
                st["kept"] += 1
                watch_kept_rows += 1
                candidates.append(_row_to_candidate(row, "watch", orig_idx, [kw]))
            else:
                st["filtered"] += 1
            orig_idx += 1
        watch_stats[kw] = st

    total_rows = orig_idx

    # productId 중복 제거: 가장 낮은 가격(동가면 rank 작은 쪽) 대표, srcs·kws 병합
    by_pid = {}
    for c in candidates:
        pid = c["pid"]
        cur = by_pid.get(pid)
        if cur is None:
            cur = dict(c)
            cur["srcs"] = [c["g"]]
            cur["kws"] = list(c.get("kws") or [])
            by_pid[pid] = cur
            continue
        for s in [c["g"]] + c.get("srcs", []):
            if s not in cur["srcs"]:
                cur["srcs"].append(s)
        for k in c.get("kws") or []:
            if k not in cur["kws"]:
                cur["kws"].append(k)
        if (c["price"], c["rank"]) < (cur["price"], cur["rank"]):
            srcs_keep, kws_keep = cur["srcs"], cur["kws"]
            cur = dict(c)
            cur["srcs"] = srcs_keep
            cur["kws"] = kws_keep
            by_pid[pid] = cur

    picked = sorted(by_pid.values(), key=lambda x: x["orig"])
    kw_order = {kw: i for i, kw in enumerate(watch_keywords)}
    items = []
    counts = {"gold": 0, "digital": 0, "living": 0, "watch": 0}
    for c in picked:
        srcs = sorted(set(c.get("srcs") or [c["g"]]), key=lambda g: GROUP_ORDER.get(g, 9))
        kws = sorted(set(c.get("kws") or []), key=lambda k: kw_order.get(k, 99))
        items.append({
            "pid": c["pid"],
            "g": srcs[0],
            "srcs": srcs,
            "kws": kws,
            "name": c["name"],
            "price": c["price"],
            "image": c["image"],
            "url": c["url"],
            "cat": c["cat"],
            "rank": c["rank"],
            "rocket": c["rocket"],
            "free": c["free"],
            "status": "ok",
        })
        for s in srcs:
            counts[s] = counts.get(s, 0) + 1

    watch_unique = len({c["pid"] for c in candidates if c["g"] == "watch"})
    base_pids = {c["pid"] for c in candidates if c["g"] != "watch"}
    watch_pids = {c["pid"] for c in candidates if c["g"] == "watch"}
    watch_meta = {
        "fetched_at": raw.get("fetched_at"),
        "fetched_label": fetched_label,
        "keywords": list(watch_keywords),
        "limit": (raw.get("watchlist") or {}).get("limit", WATCH_LIMIT),
        "per_keyword": watch_stats,
        "successful_keywords": watch_success_kws,
        "raw_rows": watch_raw_rows,
        "after_filter": watch_kept_rows,
        "filtered_out": watch_raw_rows - watch_kept_rows,
        "unique_pids": watch_unique,
        "overlap_with_base": len(watch_pids & base_pids),
        "new_from_watch": len(watch_pids - base_pids),
        "watch_items_in_app": counts.get("watch", 0),
    }

    snapshot = {
        "schema": 1,
        "date": date_str,
        "fetched_at": raw.get("fetched_at"),
        "fetched_label": fetched_label,
        "edition": edition,
        "source": raw.get("source"),
        "price_note": PRICE_NOTE,
        "counts": {"all": len(items), **counts},
        "filtered": {
            "raw_rows": total_rows,
            "base_raw_rows": base_raw_rows,
            "watch_raw_rows": watch_raw_rows,
            "after_category_filter": len(candidates),
            "duplicates_removed": len(candidates) - len(items),
        },
        "watchlist": watch_meta,
        "watch_missing": [],
        "items": items,
    }
    return snapshot


# ---------------------------------------------------------------------------
# 3) 이력 누적 + 미노출 기록 → catalog / latest / csv
# ---------------------------------------------------------------------------
def load_history(history_dir: Path):
    out = {}
    if not history_dir.exists():
        return out
    for p in sorted(history_dir.glob("????-??-??.json")):
        try:
            snap = json.loads(p.read_text(encoding="utf-8"))
            d = snap.get("date") or p.stem
            out[d] = snap
        except Exception as e:
            print(f"[history] skip {p.name}: {type(e).__name__}")
    return out


def _mark_missing(snapshot: dict, history: dict) -> dict:
    """이전에 워치리스트로 추적하던 상품이 오늘 결과에 없으면 '미노출'로 오늘 스냅샷에 기록."""
    today = snapshot["date"]
    today_pids = {it["pid"] for it in snapshot["items"]}
    ok_kws = set((snapshot.get("watchlist") or {}).get("successful_keywords") or [])
    if not ok_kws:
        # 오늘 워치리스트 검색이 하나도 성공하지 못했으면 미노출 판단을 하지 않는다.
        snapshot["watch_missing"] = []
        return snapshot

    # 과거(오늘 이전) 스냅샷에서 워치리스트 추적 상품의 마지막 모습 수집
    tracked = {}
    for d in sorted(k for k in history if k < today):
        snap = history[d]
        for it in snap.get("items") or []:
            srcs = it.get("srcs") or [it.get("g")]
            if "watch" not in srcs and not it.get("kws"):
                continue
            tracked[it["pid"]] = {"last": it, "kws": list(it.get("kws") or []), "last_seen": d}

    missing = []
    for pid, info in tracked.items():
        if pid in today_pids:
            continue
        kws = info["kws"]
        # 추적 키워드가 오늘 모두 정상 검색된 경우에만 미노출 확정
        if kws and not all(k in ok_kws for k in kws) and not any(k in ok_kws for k in kws):
            continue
        last = info["last"]
        entry = {
            "pid": pid,
            "g": "watch",
            "srcs": sorted(set(last.get("srcs") or ["watch"]), key=lambda g: GROUP_ORDER.get(g, 9)),
            "kws": kws,
            "name": last.get("name", ""),
            "price": None,
            "image": last.get("image", ""),
            "url": with_subid(last.get("url", "")),
            "cat": last.get("cat", ""),
            "rank": None,
            "rocket": bool(last.get("rocket")),
            "free": bool(last.get("free")),
            "status": "미노출",
            "last_price": last.get("price"),
            "last_seen": info.get("last_seen"),
        }
        missing.append(entry)
    snapshot["items"].extend(missing)
    snapshot["watch_missing"] = [m["pid"] for m in missing]
    if missing:
        for k in ("watch",):
            pass
        # counts.all 은 유지(오늘 노출 상품 수), watch 카운트에는 미노출 추적분 포함
        snapshot["counts"]["watch"] = snapshot["counts"].get("watch", 0) + sum(
            1 for m in missing if "watch" in m["srcs"]
        )
        snapshot["counts"]["watch_missing"] = len(missing)
    return snapshot


def build_catalog(history: dict, today: str):
    dates = sorted(history.keys())
    today_snap = history[today]

    # pid별 날짜별 관측 가격
    series_map = {}
    for d in dates:
        for it in history[d].get("items") or []:
            rec = series_map.setdefault(it["pid"], {})
            rec[d] = it.get("price") if it.get("status") == "ok" or it.get("price") is not None else None
            if it.get("status") == "미노출":
                rec[d] = None

    items_out = []
    for idx, it in enumerate(today_snap.get("items") or []):
        rec = series_map.get(it["pid"], {})
        series = []
        vals = []
        for d in dates:
            if d in rec:
                v = rec[d]
                series.append({"date": d, "price": v})
                if v is not None:
                    vals.append(v)
        obs = len(vals)
        if it.get("price") is not None:
            # 오늘 가격은 오늘 스냅샷 값으로 확정
            today_val = it["price"]
            if not series or series[-1]["date"] != today or series[-1]["price"] != today_val:
                series = [s for s in series if s["date"] != today] + [{"date": today, "price": today_val}]
                series.sort(key=lambda s: s["date"])
            vals = [s["price"] for s in series if s["price"] is not None]
            obs = len(vals)
        hist_info = {
            "obs": obs,
            "enough": obs >= 3,
            "min": min(vals) if vals else None,
            "max": max(vals) if vals else None,
            "median": int(round(statistics.median(vals))) if vals else None,
            "isLowest": bool(obs >= 3 and it.get("price") is not None and it["price"] == min(vals)),
        }
        if it.get("status") == "미노출":
            last_prices = [s["price"] for s in series if s["price"] is not None]
            hist_info["lastPrice"] = last_prices[-1] if last_prices else it.get("last_price")
            hist_info["values"] = vals
        out = {
            "id": idx,
            "pid": it["pid"],
            "g": it.get("g", "watch"),
            "srcs": it.get("srcs") or [it.get("g", "watch")],
            "kws": it.get("kws") or [],
            "name": it.get("name", ""),
            "price": it.get("price"),
            "status": it.get("status", "ok"),
            "image": it.get("image", ""),
            "url": with_subid(it.get("url", "")),
            "cat": it.get("cat", ""),
            "rank": it.get("rank"),
            "rocket": bool(it.get("rocket")),
            "free": bool(it.get("free")),
            "series": series,
            "history": hist_info,
        }
        if it.get("status") == "미노출":
            out["last_price"] = it.get("last_price")
        items_out.append(out)

    # counts 재계산(스냅샷 counts 기준)
    counts = {"all": sum(1 for x in items_out if x["status"] == "ok"), "watch": 0, "gold": 0, "digital": 0, "living": 0}
    for x in items_out:
        for s in x["srcs"]:
            if s in counts:
                counts[s] += 1

    catalog = {
        "schema": 1,
        "generatedAt": datetime.now(KST).isoformat(timespec="seconds"),
        "fetchedAt": today_snap.get("fetched_at"),
        "fetchedLabel": today_snap.get("fetched_label"),
        "edition": today_snap.get("edition"),
        "date": today,
        "day": len(dates),
        "totalDays": len(dates),
        "historyDates": dates,
        "priceNote": PRICE_NOTE,
        "disclosure": DISCLOSURE,
        "counts": counts,
        "filtered": today_snap.get("filtered"),
        "watchlist": today_snap.get("watchlist"),
        "watchMissing": today_snap.get("watch_missing") or [],
        "items": items_out,
    }
    return catalog


CSV_HEADERS = [
    "기준일", "수집시각", "상태", "대표그룹", "출처", "키워드", "순위", "상품ID", "상품명",
    "가격(원)", "가격표기", "카테고리", "로켓배송", "무료배송", "관측횟수", "관측최저가(원)",
    "관측중앙값(원)", "가격추이(날짜:가격)", "이미지URL", "상품URL",
]


def build_csv(catalog: dict) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(CSV_HEADERS)
    for it in catalog["items"]:
        h = it.get("history") or {}
        series = it.get("series") or []
        if it["status"] == "미노출":
            price_txt = ""
            note = "미노출 (오늘 검색 결과 없음)"
        else:
            price_txt = it["price"]
            note = PRICE_NOTE
        w.writerow([
            catalog["date"],
            catalog["fetchedAt"],
            it["status"],
            GROUP_LABEL.get(it["g"], it["g"]),
            "+".join(GROUP_LABEL.get(s, s) for s in it.get("srcs") or []),
            "·".join(it.get("kws") or []),
            "" if it.get("rank") is None else it["rank"],
            it["pid"],
            it["name"],
            "" if price_txt == "" else price_txt,
            note,
            it.get("cat", ""),
            "Y" if it.get("rocket") else "N",
            "Y" if it.get("free") else "N",
            h.get("obs", 0),
            "" if h.get("min") is None else h["min"],
            "" if h.get("median") is None else h["median"],
            " ".join(f"{s['date']}:{'' if s['price'] is None else s['price']}" for s in series),
            it.get("image", ""),
            it.get("url", ""),
        ])
    return buf.getvalue()


# ---------------------------------------------------------------------------
# 4) 400px WebP 썸네일 생성 · 정리
# ---------------------------------------------------------------------------
def safe_pid(pid) -> str:
    """productId 를 안전한 파일명으로. 숫자·영문 외 문자는 제거(비면 해시)."""
    safe = re.sub(r"[^0-9A-Za-z_-]", "", str(pid or ""))
    if not safe:
        safe = hashlib.sha1(str(pid or "").encode("utf-8")).hexdigest()[:16]
    return safe


def thumb_rel(pid) -> str:
    return f"data/thumbs/{safe_pid(pid)}.webp"


def _download_image(url: str) -> bytes:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": THUMB_UA,
            # AVIF 는 Pillow 기본 디코더가 없을 수 있어 요청하지 않는다.
            "Accept": "image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.1",
        },
    )
    with urllib.request.urlopen(req, timeout=25) as r:
        ctype = (r.headers.get("Content-Type") or "").lower()
        data = r.read()
    if data[:1] == b"<" or (ctype and not ctype.startswith("image/") and "octet-stream" not in ctype):
        raise ValueError(f"not an image ({ctype or 'unknown'})")
    return data


def _to_webp_bytes(data: bytes) -> bytes:
    from PIL import Image, ImageOps

    im = Image.open(io.BytesIO(data))
    im.load()
    try:
        im = ImageOps.exif_transpose(im)
    except Exception:
        pass
    if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
        rgba = im.convert("RGBA")
        bg = Image.new("RGB", rgba.size, (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[-1])
        im = bg
    elif im.mode != "RGB":
        im = im.convert("RGB")
    im.thumbnail((THUMB_SIZE, THUMB_SIZE), Image.LANCZOS)
    out = io.BytesIO()
    im.save(out, "WEBP", quality=THUMB_QUALITY, method=4)
    return out.getvalue()


def _thumb_job(task):
    """(pid, name, url, dest, force) → (pid, name, bytes|None, status)"""
    pid, name, url, dest, force = task
    err = ""
    for attempt in range(THUMB_RETRIES):
        try:
            data = _download_image(url)
            raw = _to_webp_bytes(data)
            if len(raw) < THUMB_MIN_BYTES:
                raise ValueError(f"thumb too small ({len(raw)}B)")
            tmp = dest.with_name(dest.name + ".tmp")
            tmp.write_bytes(raw)
            os.replace(tmp, dest)
            return pid, name, len(raw), "ok"
        except Exception as e:  # noqa: BLE001
            err = f"{type(e).__name__}: {e}"
            if attempt < THUMB_RETRIES - 1:
                time.sleep(0.7 * (attempt + 1))
    return pid, name, None, "ERR " + err


def apply_thumbs(catalog: dict, data_dir: Path | None = None, force: bool = False) -> dict:
    """catalog items 에 400px WebP 썸네일을 만들고 thumb 상대 경로를 채운다.

    - 이미 만든 썸네일이 있고 원본 URL 해시가 같으면 다시 받지 않는다(manifest.json).
    - 실패한 상품은 thumb 를 넣지 않는다(프론트가 원본 이미지로 fallback).
    - catalog 에 없는 과거 썸네일·임시 파일은 지운다.
    """
    data_dir = data_dir or DATA_DIR
    thumbs_dir = data_dir / "thumbs"
    stats = {"total": 0, "ok": 0, "skip": 0, "fail": 0, "removed": 0, "bytes": 0}
    items = catalog.get("items") or []
    stats["total"] = len(items)
    try:
        import PIL  # noqa: F401
    except Exception as e:  # noqa: BLE001
        print(f"[thumb] ERROR Pillow 없음 — 썸네일 생략 ({type(e).__name__}) -> requirements.txt 확인")
        stats["error"] = "pillow-missing"
        return stats

    thumbs_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = thumbs_dir / "manifest.json"
    old_manifest = {}
    try:
        if manifest_path.exists():
            loaded = json.loads(manifest_path.read_text(encoding="utf-8"))
            old_manifest = loaded.get("items") or {} if isinstance(loaded, dict) else {}
    except Exception as e:  # noqa: BLE001
        print(f"[thumb] manifest 읽기 실패 — 전체 다시 생성 ({type(e).__name__})")
        old_manifest = {}

    expected = set()
    new_manifest = {}
    jobs = []
    for it in items:
        pid = it.get("pid")
        url = str(it.get("image") or "").strip()
        if not pid or not url:
            it.pop("thumb", None)
            continue
        name = safe_pid(pid)
        expected.add(name)
        rel = thumb_rel(pid)
        src_hash = hashlib.sha1(url.encode("utf-8")).hexdigest()[:16]
        dest = thumbs_dir / f"{name}.webp"
        prev = old_manifest.get(name) or {}
        if (
            not force
            and dest.exists()
            and dest.stat().st_size >= THUMB_MIN_BYTES
            and prev.get("src") == src_hash
        ):
            it["thumb"] = rel
            new_manifest[name] = {"src": src_hash, "bytes": dest.stat().st_size}
            stats["skip"] += 1
            stats["bytes"] += dest.stat().st_size
        else:
            it.pop("thumb", None)
            jobs.append((pid, name, url, dest, force))

    if jobs:
        workers = max(1, min(THUMB_MAX_WORKERS, len(jobs)))
        with ThreadPoolExecutor(max_workers=workers) as ex:
            results = list(ex.map(_thumb_job, jobs))
        by_pid = {it.get("pid"): it for it in items}
        for pid, name, size, status in results:
            it = by_pid.get(pid)
            if size is not None and it is not None:
                it["thumb"] = thumb_rel(pid)
                src_hash = hashlib.sha1(str(it.get("image") or "").encode("utf-8")).hexdigest()[:16]
                new_manifest[name] = {"src": src_hash, "bytes": size}
                stats["ok"] += 1
                stats["bytes"] += size
            else:
                stats["fail"] += 1
                print(f"[thumb] fail {pid}: {status}")

    # catalog 에 없는 과거 썸네일·임시 파일 정리
    for p in thumbs_dir.iterdir():
        if not p.is_file():
            continue
        if p.name.endswith(".tmp"):
            try:
                p.unlink()
            except OSError:
                pass
        elif p.suffix == ".webp" and p.stem not in expected:
            try:
                p.unlink()
                stats["removed"] += 1
            except OSError:
                pass

    manifest = {
        "schema": 1,
        "size": THUMB_SIZE,
        "format": "webp",
        "quality": THUMB_QUALITY,
        "updatedAt": datetime.now(KST).isoformat(timespec="seconds"),
        "items": new_manifest,
    }
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(",", ":")), encoding="utf-8"
    )
    print(
        f"[thumb] total={stats['total']} ok={stats['ok']} skip={stats['skip']} fail={stats['fail']} "
        f"removed={stats['removed']} bytes={stats['bytes']} avg={(stats['bytes'] // max(1, stats['ok'] + stats['skip']))}B"
    )
    return stats


def refresh_thumbnails_only(force: bool = False) -> int:
    """쿠팡 API 재수집 없이 기존 data/catalog.json 기준으로 썸네일만 생성·매핑한다."""
    catalog_path = DATA_DIR / "catalog.json"
    if not catalog_path.exists():
        print("[thumb-only] data/catalog.json 이 없습니다.", file=sys.stderr)
        return 2
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    stats = apply_thumbs(catalog, DATA_DIR, force=force)
    blob = json.dumps(catalog, ensure_ascii=False, indent=1)
    (DATA_DIR / "catalog.json").write_text(blob, encoding="utf-8")
    (DATA_DIR / "latest.json").write_text(blob, encoding="utf-8")
    with_thumb = sum(1 for it in (catalog.get("items") or []) if it.get("thumb"))
    print(
        f"[thumb-only] date={catalog.get('date')} items={len(catalog.get('items') or [])} "
        f"with_thumb={with_thumb} ok={stats['ok']} skip={stats['skip']} fail={stats['fail']} removed={stats['removed']}"
    )
    return 0


def write_outputs(data_dir: Path, snapshot: dict):
    """스냅샷을 history 에 저장하고 catalog/latest/csv 를 갱신. catalog 반환."""
    data_dir.mkdir(parents=True, exist_ok=True)
    history_dir = data_dir / "history"
    history_dir.mkdir(parents=True, exist_ok=True)

    history = load_history(history_dir)
    history[snapshot["date"]] = snapshot  # 오늘 것 교체/추가
    snapshot = _mark_missing(snapshot, history)
    history[snapshot["date"]] = snapshot

    hist_path = history_dir / f"{snapshot['date']}.json"
    hist_path.write_text(json.dumps(snapshot, ensure_ascii=False, indent=1), encoding="utf-8")

    catalog = build_catalog(history, snapshot["date"])
    # 400px WebP 썸네일 생성·정리 + catalog item.thumb 채우기 (실패해도 데이터 저장은 계속)
    try:
        apply_thumbs(catalog, data_dir)
    except Exception as e:  # noqa: BLE001
        print(f"[thumb] ERROR {type(e).__name__}: {e} — thumb 없이 계속")
    blob = json.dumps(catalog, ensure_ascii=False, indent=1)
    (data_dir / "catalog.json").write_text(blob, encoding="utf-8")
    (data_dir / "latest.json").write_text(blob, encoding="utf-8")
    (data_dir / "latest.csv").write_text(build_csv(catalog), encoding="utf-8-sig")
    return catalog


# ---------------------------------------------------------------------------
def main() -> int:
    argv = sys.argv[1:]
    if "--thumbs-only" in argv:
        return refresh_thumbnails_only(force="--force" in argv)

    access_key = os.environ.get("COUPANG_ACCESS_KEY", "")
    secret_key = os.environ.get("COUPANG_SECRET_KEY", "")
    if not access_key or not secret_key:
        print("[ERROR] 환경변수 COUPANG_ACCESS_KEY / COUPANG_SECRET_KEY 가 없습니다.", file=sys.stderr)
        return 2

    raw, aborted, errors = fetch_all(access_key, secret_key)
    if aborted:
        # 인증/한도 오류 → 부분 데이터로 기존 파일을 덮어쓰지 않고 실패 종료
        print(f"[ABORT] {aborted} — 기존 데이터 유지, 종료", file=sys.stderr)
        return 1

    snapshot = clean_snapshot(raw)
    # 수집 오류가 있었던 경우 기록(민감정보 없음)
    snapshot["fetch_errors"] = errors
    catalog = write_outputs(DATA_DIR, snapshot)
    print(
        f"[done] date={catalog['date']} day={catalog['day']} items={len(catalog['items'])} "
        f"counts={json.dumps(catalog['counts'], ensure_ascii=False)} missing={len(catalog['watchMissing'])}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
