"""All-India SQLite FTS5 location search + live village/PIN resolver + crops catalog."""

from __future__ import annotations

import asyncio
import difflib
import json
import math
import os
import re
import sqlite3
import threading
import time
import unicodedata
from typing import Any, Dict, List, Optional, Tuple

import httpx

_DATA_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "data"))
LOCATIONS_DB_PATH = os.path.join(_DATA_DIR, "india_locations.db")
CROPS_JSON_PATH = os.path.join(_DATA_DIR, "crops.json")

OPEN_METEO_GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
INDIA_POST_PIN_URL = "https://api.postalpincode.in/pincode"
INDIA_POST_OFFICE_URL = "https://api.postalpincode.in/postoffice"

STATE_NAME_ALIASES: Dict[str, str] = {
    "andaman and nicobar": "Andaman and Nicobar Islands",
    "andaman & nicobar islands": "Andaman and Nicobar Islands",
    "nct of delhi": "Delhi",
    "national capital territory of delhi": "Delhi",
    "orissa": "Odisha",
    "pondicherry": "Puducherry",
    "jammu & kashmir": "Jammu and Kashmir",
    "dadra & nagar haveli": "Dadra and Nagar Haveli and Daman and Diu",
    "dadra and nagar haveli": "Dadra and Nagar Haveli and Daman and Diu",
    "daman and diu": "Dadra and Nagar Haveli and Daman and Diu",
    "daman & diu": "Dadra and Nagar Haveli and Daman and Diu",
    "chattisgarh": "Chhattisgarh",
    "keralam": "Kerala",
    "uttrakhand": "Uttarakhand",
    "uttaranchal": "Uttarakhand",
}

KIND_PRIORITY: Dict[str, int] = {
    "district": 0,
    "city": 1,
    "mandi": 2,
    "village": 3,
    "pincode": 4,
}


def strip_diacritics(text: str) -> str:
    return unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").strip()


def normalize_state_name(raw: Optional[str]) -> str:
    clean = strip_diacritics(raw or "")
    if not clean:
        return ""
    return STATE_NAME_ALIASES.get(clean.lower(), clean)


class LocationSearchService:
    """Fast SQLite FTS5 typeahead for Indian states, districts, cities, mandis & cached villages."""

    _db_write_lock = threading.Lock()
    _live_cache: Dict[Tuple[str, str], Tuple[float, List[Dict[str, Any]]]] = {}
    _LIVE_CACHE_TTL_SEC = 1800.0
    _MAX_LIVE_CACHE = 256
    _crops_cache: Optional[List[Dict[str, Any]]] = None

    @classmethod
    def _connect(cls, readonly: bool = True) -> sqlite3.Connection:
        if readonly and os.path.exists(LOCATIONS_DB_PATH):
            uri = f"file:{LOCATIONS_DB_PATH}?mode=ro"
            conn = sqlite3.connect(uri, uri=True, check_same_thread=False)
        else:
            conn = sqlite3.connect(LOCATIONS_DB_PATH, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        return conn

    @classmethod
    def get_all_states(cls) -> List[str]:
        if not os.path.exists(LOCATIONS_DB_PATH):
            return []
        conn = cls._connect(readonly=True)
        try:
            rows = conn.execute("SELECT DISTINCT state FROM locations ORDER BY state ASC").fetchall()
            return [r["state"] for r in rows if r["state"]]
        finally:
            conn.close()

    @classmethod
    def get_districts_by_state(cls) -> Dict[str, List[str]]:
        if not os.path.exists(LOCATIONS_DB_PATH):
            return {}
        conn = cls._connect(readonly=True)
        try:
            rows = conn.execute(
                """
                SELECT DISTINCT state, district
                FROM locations
                WHERE district IS NOT NULL AND district != ''
                ORDER BY state ASC, district ASC
                """
            ).fetchall()
            mapping: Dict[str, List[str]] = {}
            for r in rows:
                mapping.setdefault(r["state"], []).append(r["district"])
            return mapping
        finally:
            conn.close()

    @classmethod
    def get_total_locations_count(cls) -> int:
        if not os.path.exists(LOCATIONS_DB_PATH):
            return 0
        conn = cls._connect(readonly=True)
        try:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM locations").fetchone()
            return int(row["cnt"]) if row else 0
        finally:
            conn.close()

    @classmethod
    def get_mandis_count(cls) -> int:
        if not os.path.exists(LOCATIONS_DB_PATH):
            return 0
        conn = cls._connect(readonly=True)
        try:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM locations WHERE kind = 'mandi'").fetchone()
            return int(row["cnt"]) if row else 0
        finally:
            conn.close()

    @classmethod
    def find_nearest_offline(cls, lat: float, lon: float) -> Optional[Dict[str, Any]]:
        if not os.path.exists(LOCATIONS_DB_PATH):
            return None
        conn = cls._connect(readonly=True)
        try:
            rows = conn.execute(
                """
                SELECT name, district, state, latitude, longitude, kind, population
                FROM locations
                WHERE latitude IS NOT NULL AND longitude IS NOT NULL
                  AND kind IN ('district', 'city', 'village')
                  AND ABS(latitude - ?) <= 1.8
                  AND ABS(longitude - ?) <= 1.8
                """,
                (lat, lon),
            ).fetchall()
            if not rows:
                rows = conn.execute(
                    """
                    SELECT name, district, state, latitude, longitude, kind, population
                    FROM locations
                    WHERE latitude IS NOT NULL AND longitude IS NOT NULL
                      AND kind IN ('district', 'city')
                    """
                ).fetchall()

            if not rows:
                return None

            earth_r_km = 6371.0
            lat1 = math.radians(lat)
            lon1 = math.radians(lon)
            best: Optional[Tuple[str, str, str, float]] = None

            for r in rows:
                lat2 = math.radians(float(r["latitude"]))
                lon2 = math.radians(float(r["longitude"]))
                dlat = lat2 - lat1
                dlon = lon2 - lon1
                a = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
                km = 2 * earth_r_km * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
                if best is None or km < best[3]:
                    best = (r["state"], r["district"], r["name"], km)

            if not best:
                return None
            return {
                "state": best[0],
                "district": best[1],
                "nearest_place": best[2],
                "distance_km": round(best[3], 1),
                "source": "offline_haversine",
            }
        finally:
            conn.close()

    @staticmethod
    def _row_to_item(row: sqlite3.Row, source: str = "local_fts5") -> Dict[str, Any]:
        return {
            "id": row["id"],
            "name": row["name"],
            "state": row["state"],
            "district": row["district"],
            "kind": row["kind"],
            "pincode": row["pincode"],
            "latitude": row["latitude"],
            "longitude": row["longitude"],
            "population": int(row["population"] or 0),
            "source": source,
        }

    @classmethod
    def _rank_results(cls, items: List[Dict[str, Any]], query: str) -> List[Dict[str, Any]]:
        q_low = strip_diacritics(query).lower()
        deduped: Dict[Tuple[str, str, str], Dict[str, Any]] = {}
        for item in items:
            key = (
                strip_diacritics(item["name"]).lower(),
                strip_diacritics(item["district"]).lower(),
                strip_diacritics(item["state"]).lower(),
            )
            existing = deduped.get(key)
            if not existing:
                deduped[key] = item
            else:
                # Prefer records that carry coordinates or higher-specificity kind
                ex_has_coords = existing.get("latitude") is not None
                new_has_coords = item.get("latitude") is not None
                if (new_has_coords and not ex_has_coords) or (
                    KIND_PRIORITY.get(item["kind"], 9) < KIND_PRIORITY.get(existing["kind"], 9)
                ):
                    deduped[key] = item

        def sort_key(it: Dict[str, Any]) -> Tuple[int, int, int, int, str]:
            nm = strip_diacritics(it["name"]).lower()
            dist = strip_diacritics(it["district"]).lower()
            pin = str(it.get("pincode") or "").lower()
            if not q_low:
                match_tier = 0
            elif nm == q_low or pin == q_low:
                match_tier = 0
            elif nm.startswith(q_low):
                match_tier = 1
            elif dist.startswith(q_low):
                match_tier = 2
            elif q_low in nm:
                match_tier = 3
            else:
                match_tier = 4
            kind_rank = KIND_PRIORITY.get(it["kind"], 5)
            pop_rank = -int(it.get("population") or 0)
            return (match_tier, kind_rank, pop_rank, len(nm), nm)

        return sorted(deduped.values(), key=sort_key)

    @classmethod
    def search_local(
        cls,
        query: str = "",
        state: Optional[str] = None,
        limit: int = 15,
    ) -> List[Dict[str, Any]]:
        if not os.path.exists(LOCATIONS_DB_PATH):
            return []

        clean_state = normalize_state_name(state) if state and state != "All" else ""
        clean_q = strip_diacritics(query)
        conn = cls._connect(readonly=True)
        try:
            if not clean_q:
                if clean_state:
                    rows = conn.execute(
                        """
                        SELECT * FROM locations
                        WHERE state = ?
                        ORDER BY CASE kind WHEN 'district' THEN 0 WHEN 'city' THEN 1 WHEN 'mandi' THEN 2 ELSE 3 END,
                                 population DESC, name ASC
                        LIMIT ?
                        """,
                        (clean_state, limit),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """
                        SELECT * FROM locations
                        WHERE kind IN ('district', 'city')
                        ORDER BY population DESC, name ASC
                        LIMIT ?
                        """,
                        (limit,),
                    ).fetchall()
                return [cls._row_to_item(r) for r in rows]

            results: List[Dict[str, Any]] = []
            tokens = [t for t in re.sub(r"[^\w\s]", " ", clean_q).split() if t]
            if tokens:
                fts_expr = " AND ".join(f"{t}*" for t in tokens[:4])
                if clean_state:
                    rows = conn.execute(
                        """
                        SELECT l.*
                        FROM locations_fts f
                        JOIN locations l ON f.rowid = l.rowid
                        WHERE locations_fts MATCH ? AND l.state = ?
                        ORDER BY CASE l.kind WHEN 'district' THEN 0 WHEN 'city' THEN 1 WHEN 'mandi' THEN 2 ELSE 3 END,
                                 l.population DESC, l.name ASC
                        LIMIT ?
                        """,
                        (fts_expr, clean_state, limit * 4),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """
                        SELECT l.*
                        FROM locations_fts f
                        JOIN locations l ON f.rowid = l.rowid
                        WHERE locations_fts MATCH ?
                        ORDER BY CASE l.kind WHEN 'district' THEN 0 WHEN 'city' THEN 1 WHEN 'mandi' THEN 2 ELSE 3 END,
                                 l.population DESC, l.name ASC
                        LIMIT ?
                        """,
                        (fts_expr, limit * 4),
                    ).fetchall()
                results.extend(cls._row_to_item(r) for r in rows)

            # Substring LIKE fallback if FTS5 prefix returned too few matches
            if len(results) < limit and len(clean_q) >= 2:
                like_pat = f"%{clean_q.lower()}%"
                if clean_state:
                    rows = conn.execute(
                        """
                        SELECT * FROM locations
                        WHERE state = ?
                          AND (LOWER(ascii_name) LIKE ? OR LOWER(district) LIKE ? OR pincode LIKE ?)
                        ORDER BY population DESC, name ASC
                        LIMIT ?
                        """,
                        (clean_state, like_pat, like_pat, like_pat, limit * 2),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """
                        SELECT * FROM locations
                        WHERE LOWER(ascii_name) LIKE ? OR LOWER(district) LIKE ? OR pincode LIKE ?
                        ORDER BY population DESC, name ASC
                        LIMIT ?
                        """,
                        (like_pat, like_pat, like_pat, limit * 2),
                    ).fetchall()
                results.extend(cls._row_to_item(r) for r in rows)

            # Fuzzy typo fallback (e.g. "Ludiyana" -> "Ludhiana", "Bhatinda" -> "Bathinda")
            if len(results) < 5 and len(clean_q) >= 4 and not clean_q.isdigit():
                q_lower = clean_q.lower()
                if clean_state:
                    cand_rows = conn.execute(
                        "SELECT * FROM locations WHERE state = ? AND kind IN ('district', 'city', 'mandi')",
                        (clean_state,),
                    ).fetchall()
                else:
                    cand_rows = conn.execute(
                        """
                        SELECT * FROM locations
                        WHERE kind = 'district' OR (kind = 'city' AND population >= 25000)
                        """
                    ).fetchall()
                name_map: Dict[str, List[sqlite3.Row]] = {}
                for r in cand_rows:
                    name_map.setdefault(r["ascii_name"].lower(), []).append(r)
                close_names = difflib.get_close_matches(q_lower, list(name_map.keys()), n=6, cutoff=0.72)
                for cn in close_names:
                    for r in name_map[cn]:
                        results.append(cls._row_to_item(r, source="local_fuzzy"))

            ranked = cls._rank_results(results, clean_q)
            return ranked[:limit]
        finally:
            conn.close()

    @classmethod
    def _cache_live_locations(cls, items: List[Dict[str, Any]]) -> None:
        if not items or not os.path.exists(LOCATIONS_DB_PATH):
            return
        with cls._db_write_lock:
            try:
                conn = cls._connect(readonly=False)
                try:
                    for it in items:
                        ascii_n = strip_diacritics(it["name"])
                        if not (ascii_n and it.get("state") and it.get("district")):
                            continue
                        cur = conn.execute(
                            "SELECT 1 FROM locations WHERE id = ?",
                            (it["id"],),
                        ).fetchone()
                        if cur:
                            continue
                        cursor = conn.execute(
                            """
                            INSERT OR IGNORE INTO locations
                            (id, name, ascii_name, district, state, kind, pincode, latitude, longitude, population, alt_names)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                it["id"],
                                it["name"],
                                ascii_n,
                                it["district"],
                                it["state"],
                                it["kind"],
                                it.get("pincode"),
                                it.get("latitude"),
                                it.get("longitude"),
                                int(it.get("population") or 0),
                                it.get("district", ""),
                            ),
                        )
                        if cursor.rowcount and cursor.lastrowid:
                            conn.execute(
                                """
                                INSERT INTO locations_fts(rowid, name, ascii_name, district, alt_names, pincode)
                                VALUES (?, ?, ?, ?, ?, ?)
                                """,
                                (
                                    cursor.lastrowid,
                                    it["name"],
                                    ascii_n,
                                    it["district"],
                                    it.get("district", ""),
                                    it.get("pincode") or "",
                                ),
                            )
                    conn.commit()
                finally:
                    conn.close()
            except Exception:
                # Ignore write errors safely on read-only serverless containers
                pass

    @classmethod
    async def _fetch_open_meteo_villages(
        cls,
        query: str,
        state_filter: str = "",
    ) -> List[Dict[str, Any]]:
        try:
            async with httpx.AsyncClient(timeout=2.5) as client:
                resp = await client.get(
                    OPEN_METEO_GEOCODE_URL,
                    params={"name": query, "count": 12, "language": "en", "countryCode": "IN"},
                )
                if resp.status_code != 200:
                    return []
                payload = resp.json()
                out: List[Dict[str, Any]] = []
                for r in payload.get("results", []) or []:
                    st = normalize_state_name(r.get("admin1"))
                    if not st:
                        continue
                    if state_filter and st.lower() != state_filter.lower():
                        continue
                    name = strip_diacritics(str(r.get("name") or ""))
                    if not name:
                        continue
                    dist = strip_diacritics(str(r.get("admin2") or r.get("admin3") or name))
                    pop = int(r.get("population") or 0)
                    out.append({
                        "id": f"om-{r.get('id')}",
                        "name": name,
                        "state": st,
                        "district": dist,
                        "kind": "city" if pop >= 20000 else "village",
                        "pincode": None,
                        "latitude": r.get("latitude"),
                        "longitude": r.get("longitude"),
                        "population": pop,
                        "source": "live_geonames",
                    })
                return out
        except Exception:
            return []

    @classmethod
    async def _fetch_india_post(
        cls,
        query: str,
        is_pin: bool,
        state_filter: str = "",
    ) -> List[Dict[str, Any]]:
        url = f"{INDIA_POST_PIN_URL}/{query}" if is_pin else f"{INDIA_POST_OFFICE_URL}/{query}"
        try:
            async with httpx.AsyncClient(timeout=2.8) as client:
                resp = await client.get(url)
                if resp.status_code != 200:
                    return []
                payload = resp.json()
                if not isinstance(payload, list) or not payload:
                    return []
                offices = payload[0].get("PostOffice") or []
                out: List[Dict[str, Any]] = []
                for po in offices[:15]:
                    st = normalize_state_name(po.get("State"))
                    dist = strip_diacritics(str(po.get("District") or ""))
                    name = strip_diacritics(str(po.get("Name") or ""))
                    pin = str(po.get("Pincode") or "").strip() or None
                    if not (st and dist and name):
                        continue
                    if state_filter and st.lower() != state_filter.lower():
                        continue
                    out.append({
                        "id": f"pin-{pin or 'na'}-{name.lower().replace(' ', '-')}",
                        "name": name,
                        "state": st,
                        "district": dist,
                        "kind": "village",
                        "pincode": pin,
                        "latitude": None,
                        "longitude": None,
                        "population": 0,
                        "source": "india_post",
                    })
                return out
        except Exception:
            return []

    @classmethod
    async def search_locations(
        cls,
        query: str = "",
        state: Optional[str] = None,
        include_villages: bool = True,
        limit: int = 15,
    ) -> List[Dict[str, Any]]:
        clean_q = strip_diacritics(query)
        clean_state = normalize_state_name(state) if state and state != "All" else ""

        local_results = cls.search_local(query=clean_q, state=clean_state, limit=limit)
        if not include_villages or len(clean_q) < 3:
            return local_results

        is_pin = bool(re.fullmatch(r"\d{6}", clean_q))
        has_strong_prefix = any(
            strip_diacritics(r["name"]).lower().startswith(clean_q.lower())
            for r in local_results
        )

        # Trigger live India-wide village/PIN lookup for PIN codes or queries needing deeper village coverage
        if is_pin or len(local_results) < 8 or not has_strong_prefix:
            cache_key = (clean_q.lower(), clean_state.lower())
            now = time.monotonic()
            cached = cls._live_cache.get(cache_key)
            if cached and (now - cached[0]) < cls._LIVE_CACHE_TTL_SEC:
                live_results = cached[1]
            else:
                tasks = []
                if is_pin:
                    tasks.append(cls._fetch_india_post(clean_q, is_pin=True, state_filter=clean_state))
                else:
                    tasks.append(cls._fetch_open_meteo_villages(clean_q, state_filter=clean_state))
                    if len(local_results) < 4:
                        tasks.append(cls._fetch_india_post(clean_q, is_pin=False, state_filter=clean_state))

                fetched_groups = await asyncio.gather(*tasks, return_exceptions=True)
                live_results: List[Dict[str, Any]] = []
                for grp in fetched_groups:
                    if isinstance(grp, list):
                        live_results.extend(grp)

                if live_results:
                    if len(cls._live_cache) >= cls._MAX_LIVE_CACHE:
                        cls._live_cache.pop(next(iter(cls._live_cache)))
                    cls._live_cache[cache_key] = (now, live_results)
                    cls._cache_live_locations(live_results)

            merged = cls._rank_results(local_results + live_results, clean_q)
            return merged[:limit]

        return local_results

    @classmethod
    def get_crops_catalog(cls) -> List[Dict[str, Any]]:
        if cls._crops_cache is not None:
            return cls._crops_cache
        if not os.path.exists(CROPS_JSON_PATH):
            return []
        with open(CROPS_JSON_PATH, encoding="utf-8") as f:
            cls._crops_cache = json.load(f)
        return cls._crops_cache or []

    @classmethod
    def search_crops(cls, query: str = "", limit: int = 25) -> List[Dict[str, Any]]:
        catalog = cls.get_crops_catalog()
        clean_q = strip_diacritics(query).lower()
        if not clean_q:
            return catalog[:limit]

        scored: List[Tuple[int, str, Dict[str, Any]]] = []
        for item in catalog:
            name = item["name"]
            name_low = name.lower()
            hi_low = str(item.get("name_hi") or "").lower()
            aliases = [str(a).lower() for a in item.get("aliases", [])]

            if name_low == clean_q or clean_q in aliases:
                tier = 0
            elif name_low.startswith(clean_q) or any(a.startswith(clean_q) for a in aliases):
                tier = 1
            elif clean_q in name_low or clean_q in hi_low or any(clean_q in a for a in aliases):
                tier = 2
            else:
                continue
            scored.append((tier, name_low, item))

        if not scored and len(clean_q) >= 3:
            names_map = {c["name"].lower(): c for c in catalog}
            for match in difflib.get_close_matches(clean_q, list(names_map.keys()), n=8, cutoff=0.68):
                scored.append((3, match, names_map[match]))

        scored.sort(key=lambda x: (x[0], x[1]))
        return [s[2] for s in scored[:limit]]
