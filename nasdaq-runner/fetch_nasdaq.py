#!/usr/bin/env python3
"""Fetch Nasdaq analyst EPS forecasts with browser TLS impersonation.

Nasdaq began refusing non-browser clients on 2026-12-17 (TLS
fingerprint gate). curl_cffi impersonating Chrome passes; verified
2026-12-22. Runs on GitHub Actions every 30 minutes: reads the
queue of tickers the app asked for, plus the current scan boards'
Top 10s, fetches each forecast, posts rows to the Worker KV cache.
"""
import json
import os
import time
import urllib.request

from curl_cffi import requests

API = "https://api.mispricedstocks.app"
KEY = os.environ["NQ_KEY"]
HEADERS = {"x-nq-key": KEY, "Content-Type": "application/json"}


def get_json(url, headers=None):
    req = urllib.request.Request(url, headers=headers or {})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def tickers():
    out = []
    try:
        q = get_json(API + "/nq-queue", HEADERS)
        out += q.get("queue") or []
    except Exception as e:
        print("queue read failed:", e)
    for ix in ("spx", "rut", "tot"):
        try:
            board = get_json(API + "/scan?ix=" + ix)
            out += [e["t"] for e in (board.get("top") or []) if e.get("t")]
        except Exception as e:
            print("board", ix, "failed:", e)
    seen, uniq = set(), []
    for t in out:
        t = str(t).upper()
        if t not in seen:
            seen.add(t)
            uniq.append(t)
    return uniq[:100]


def fetch_forecast(t):
    url = ("https://api.nasdaq.com/api/analyst/" + t +
           "/earnings-forecast?assetclass=stocks")
    r = requests.get(url, impersonate="chrome131", timeout=25, headers={
        "Accept": "application/json",
        "Referer": "https://www.nasdaq.com/",
    })
    if r.status_code != 200:
        print(t, "HTTP", r.status_code)
        return None
    rows = (r.json().get("data") or {}).get("yearlyForecast", {}).get("rows") or []
    out = []
    for row in rows:
        eps = row.get("consensusEPSForecast")
        fy = str(row.get("fiscalEnd") or "")
        year = fy.split()[-1] if fy.split() else ""
        if eps is None or not year.isdigit():
            continue
        out.append({"fiscalEnd": year, "eps": eps, "n": row.get("noOfEstimates")})
    return out if len(out) >= 2 else None


def main():
    ts = tickers()
    print("fetching", len(ts), "tickers:", ",".join(ts))
    items = []
    for t in ts:
        try:
            rows = fetch_forecast(t)
        except Exception as e:
            print(t, "ERR", type(e).__name__, str(e)[:120])
            rows = None
        if rows:
            items.append({"t": t, "rows": rows})
            print(t, [(r["fiscalEnd"], r["eps"]) for r in rows])
        time.sleep(1.5)
    if not items:
        print("nothing fetched; queue kept")
        return
    body = json.dumps({"items": items, "clearQueue": True}).encode()
    req = urllib.request.Request(API + "/nq-store", data=body,
                                 headers=HEADERS, method="POST")
    with urllib.request.urlopen(req, timeout=60) as r:
        print("store:", r.status, r.read().decode()[:200])


if __name__ == "__main__":
    main()
