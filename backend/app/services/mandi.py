"""APMC Mandi commodity market price intelligence (live 3-tier Agmarknet data.gov.in)."""

from __future__ import annotations

import math
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import httpx

from app.core.config import settings
from app.services.location_search import (
    LocationSearchService,
    normalize_state_name,
    strip_diacritics,
)

AGMARKNET_TODAY_URL = "https://api.data.gov.in/resource/9ef84268-d588-465a-a308-a864a43d0070"
AGMARKNET_DAILY_URL = "https://api.data.gov.in/resource/35985678-0d79-46b4-9ed6-6f13308a1d24"
# Preserve legacy alias for external imports/tests
AGMARKNET_RESOURCE_URL = AGMARKNET_TODAY_URL

IST_TZ = timezone(timedelta(hours=5, minutes=30))

# Representative coordinates covering all 28 Indian States & 8 Union Territories (backup if SQLite DB missing)
ALL_INDIA_REGIONS: List[Tuple[str, str, float, float]] = [
    ("Andaman and Nicobar Islands", "Port Blair", 11.6234, 92.7265),
    ("Andhra Pradesh", "Guntur", 16.3067, 80.4365),
    ("Andhra Pradesh", "Vijayawada", 16.5062, 80.6480),
    ("Arunachal Pradesh", "Itanagar", 27.0844, 93.6053),
    ("Assam", "Guwahati", 26.1445, 91.7362),
    ("Bihar", "Patna", 25.5941, 85.1376),
    ("Chandigarh", "Chandigarh", 30.7333, 76.7794),
    ("Chhattisgarh", "Raipur", 21.2514, 81.6296),
    ("Dadra and Nagar Haveli and Daman and Diu", "Silvassa", 20.2763, 73.0083),
    ("Delhi", "New Delhi", 28.6139, 77.2090),
    ("Goa", "Panaji", 15.4909, 73.8278),
    ("Gujarat", "Rajkot", 22.3039, 70.8022),
    ("Gujarat", "Ahmedabad", 23.0225, 72.5714),
    ("Haryana", "Karnal", 29.6857, 76.9905),
    ("Himachal Pradesh", "Shimla", 31.1048, 77.1734),
    ("Jammu and Kashmir", "Srinagar", 34.0837, 74.7973),
    ("Jharkhand", "Ranchi", 23.3441, 85.3096),
    ("Karnataka", "Bengaluru", 12.9716, 77.5946),
    ("Karnataka", "Hubballi", 15.3647, 75.1240),
    ("Kerala", "Kochi", 9.9312, 76.2673),
    ("Ladakh", "Leh", 34.1526, 77.5771),
    ("Lakshadweep", "Kavaratti", 10.5667, 72.6417),
    ("Madhya Pradesh", "Indore", 22.7196, 75.8577),
    ("Madhya Pradesh", "Bhopal", 23.2599, 77.4126),
    ("Maharashtra", "Nashik", 19.9975, 73.7898),
    ("Maharashtra", "Pune", 18.5204, 73.8567),
    ("Maharashtra", "Nagpur", 21.1458, 79.0882),
    ("Manipur", "Imphal", 24.8170, 93.9368),
    ("Meghalaya", "Shillong", 25.5788, 91.8933),
    ("Mizoram", "Aizawl", 23.7271, 92.7176),
    ("Nagaland", "Kohima", 25.6751, 94.1086),
    ("Odisha", "Cuttack", 20.4625, 85.8830),
    ("Puducherry", "Puducherry", 11.9416, 79.8083),
    ("Punjab", "Ludhiana", 30.9010, 75.8573),
    ("Punjab", "Bathinda", 30.2110, 74.9455),
    ("Rajasthan", "Sri Ganganagar", 29.9038, 73.8772),
    ("Rajasthan", "Kota", 25.2138, 75.8648),
    ("Rajasthan", "Jaipur", 26.9124, 75.7873),
    ("Sikkim", "Gangtok", 27.3389, 88.6065),
    ("Tamil Nadu", "Coimbatore", 11.0168, 76.9558),
    ("Tamil Nadu", "Madurai", 9.9252, 78.1198),
    ("Telangana", "Warangal", 17.9689, 79.5941),
    ("Telangana", "Hyderabad", 17.3850, 78.4867),
    ("Tripura", "Agartala", 23.8315, 91.2868),
    ("Uttar Pradesh", "Agra", 27.1767, 78.0081),
    ("Uttar Pradesh", "Aligarh", 27.8974, 78.0880),
    ("Uttar Pradesh", "Meerut", 28.9845, 77.7064),
    ("Uttar Pradesh", "Lucknow", 26.8467, 80.9462),
    ("Uttarakhand", "Dehradun", 30.3165, 78.0322),
    ("West Bengal", "Kolkata", 22.5726, 88.3639),
]

# Agmarknet dataset spelling variants for Indian states/UTs
STATE_TO_AGMARKNET_VARIANTS: Dict[str, List[str]] = {
    "Kerala": ["Keralam", "Kerala"],
    "Chhattisgarh": ["Chattisgarh", "Chhattisgarh"],
    "Delhi": ["NCT of Delhi", "Delhi"],
    "Puducherry": ["Pondicherry", "Puducherry"],
    "Odisha": ["Odisha", "Orissa"],
    "Uttarakhand": ["Uttarakhand", "Uttrakhand"],
    "Andaman and Nicobar Islands": ["Andaman and Nicobar", "Andaman and Nicobar Islands"],
}

CROP_SYNONYMS: Dict[str, List[str]] = {
    "paddy / rice": ["paddy", "rice"],
    "paddy": ["paddy", "rice"],
    "rice": ["rice", "paddy"],
    "maize (corn)": ["maize", "corn"],
    "corn": ["maize", "corn"],
    "soybean": ["soyabean", "soybean"],
    "soyabean": ["soyabean", "soybean"],
    "chilli": ["chilli", "chili"],
    "okra": ["bhindi", "ladies finger", "okra"],
    "bhindi": ["bhindi", "ladies finger"],
    "jeera": ["jeera", "cummin", "cumin"],
    "cumin": ["cummin", "jeera", "cumin"],
    "arhar": ["arhar", "tur", "red gram", "pegeon pea"],
    "tur": ["tur", "arhar", "red gram"],
    "toor": ["tur", "arhar", "red gram"],
    "chana": ["chana", "bengal gram", "gram"],
    "chickpea": ["chana", "bengal gram", "kabuli"],
    "moong": ["moong", "green gram"],
    "urad": ["urad", "urd", "black gram"],
    "haldi": ["turmeric"],
    "aloo": ["potato"],
    "pyaz": ["onion"],
    "pyaaz": ["onion"],
    "tamatar": ["tomato"],
    "gehu": ["wheat"],
    "sarson": ["mustard", "sarson", "colza"],
    "peanut": ["groundnut", "ground nut"],
    "moongfali": ["groundnut", "ground nut"],
    "eggplant": ["brinjal"],
    "baingan": ["brinjal"],
    "adrak": ["ginger"],
    "lahsun": ["garlic"],
    "dhania": ["coriander", "corriander"],
}


class MandiService:
    _LIVE_CACHE_TTL_SEC = 300.0
    _FAILURE_COOLDOWN_SEC = 5.0
    _DAILY_DATE_CACHE_TTL_SEC = 600.0
    _MAX_CACHE_ENTRIES = 96

    _live_cache: Dict[Tuple[str, str, str], Tuple[float, Dict[str, Any]]] = {}
    _cooldown_until: float = 0.0
    _latest_daily_date: Optional[Tuple[float, str]] = None
    _last_upstream_error: Optional[str] = None

    _AGMARKNET_HEADERS = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "en-IN,en;q=0.9",
    }

    @classmethod
    async def _safe_get(
        cls,
        client: httpx.AsyncClient,
        url: str,
        params: Dict[str, Any],
    ) -> Optional[httpx.Response]:
        for attempt in range(2):
            try:
                resp = await client.get(url, params=params)
                if resp.status_code == 200:
                    return resp
                cls._last_upstream_error = f"Agmarknet returned HTTP {resp.status_code}"
                if resp.status_code in (429, 502, 503, 504) and attempt == 0:
                    continue
                return resp
            except httpx.TimeoutException:
                cls._last_upstream_error = "Agmarknet (data.gov.in) request timed out"
            except httpx.HTTPError as exc:
                cls._last_upstream_error = f"Agmarknet connection error ({type(exc).__name__})"
        return None

    @classmethod
    def find_nearest_offline(cls, lat: float, lon: float) -> Dict[str, Any]:
        """Resolves GPS coordinates to the nearest Indian state and city/district via SQLite FTS5 DB or fallback list."""
        db_hit = LocationSearchService.find_nearest_offline(lat=lat, lon=lon)
        if db_hit:
            return db_hit

        earth_r_km = 6371.0
        best: Optional[Tuple[str, str, float]] = None

        lat1 = math.radians(lat)
        lon1 = math.radians(lon)
        for st, dist, h_lat, h_lon in ALL_INDIA_REGIONS:
            lat2 = math.radians(h_lat)
            lon2 = math.radians(h_lon)
            dlat = lat2 - lat1
            dlon = lon2 - lon1
            a = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
            km = 2 * earth_r_km * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
            if best is None or km < best[2]:
                best = (st, dist, km)

        assert best is not None
        return {
            "state": best[0],
            "district": best[1],
            "distance_km": round(best[2], 1),
            "source": "offline_haversine",
        }

    @classmethod
    async def find_nearest_location(cls, lat: float, lon: float) -> Dict[str, Any]:
        """Resolves GPS coordinates to exact Indian state/city via OpenWeather Reverse Geo, with All-India offline fallback."""
        owm_key = settings.OPENWEATHER_API_KEY.strip()
        if owm_key:
            try:
                async with httpx.AsyncClient(timeout=4.0) as client:
                    resp = await client.get(
                        "https://api.openweathermap.org/geo/1.0/reverse",
                        params={"lat": lat, "lon": lon, "limit": 1, "appid": owm_key},
                    )
                    if resp.status_code == 200:
                        items = resp.json()
                        if items and isinstance(items, list):
                            loc = items[0]
                            raw_state = str(loc.get("state") or "").strip()
                            city_name = str(loc.get("name") or "").strip()
                            if raw_state:
                                normalized_state = normalize_state_name(raw_state)
                                return {
                                    "state": normalized_state,
                                    "district": city_name or normalized_state,
                                    "distance_km": 0.0,
                                    "source": "gps_reverse_geocode",
                                }
            except Exception:
                pass

        return cls.find_nearest_offline(lat=lat, lon=lon)

    @classmethod
    def get_metadata(cls) -> Dict[str, Any]:
        """Returns all 36 Indian states/UTs, all indexed districts, and tracked crops catalog."""
        db_states = set(LocationSearchService.get_all_states())
        db_districts = LocationSearchService.get_districts_by_state()

        all_states = db_states | {st for st, _, _, _ in ALL_INDIA_REGIONS}
        districts_by_state: Dict[str, set] = {st: set(db_districts.get(st, [])) for st in all_states}

        for st, dist, _, _ in ALL_INDIA_REGIONS:
            districts_by_state.setdefault(st, set()).add(dist)

        formatted_districts = {st: sorted(list(dists)) for st, dists in districts_by_state.items()}

        crop_catalog = LocationSearchService.get_crops_catalog()
        crops = sorted({c["name"] for c in crop_catalog})

        return {
            "states": sorted(list(all_states)),
            "districts_by_state": formatted_districts,
            "crops": crops,
            "crop_catalog": crop_catalog,
            "total_markets_tracked": LocationSearchService.get_mandis_count(),
            "total_locations_indexed": LocationSearchService.get_total_locations_count(),
        }

    @classmethod
    def _expand_crop_terms(cls, crop: Optional[str]) -> List[str]:
        if not crop or not crop.strip() or crop.strip().lower() == "all":
            return []
        clean = strip_diacritics(crop).lower()
        if clean in CROP_SYNONYMS:
            return CROP_SYNONYMS[clean]
        # Strip parenthetical suffixes like "Maize (Corn)" or "Bengal Gram(Gram)(Whole)"
        base = clean.split("(")[0].split("/")[0].strip()
        terms = [clean]
        if base and base not in terms:
            terms.append(base)
        if base in CROP_SYNONYMS:
            for syn in CROP_SYNONYMS[base]:
                if syn not in terms:
                    terms.append(syn)
        return terms

    @classmethod
    def _matches_crop_terms(cls, text_commodity: str, text_variety: str, terms: List[str]) -> bool:
        if not terms:
            return True
        hay = f"{strip_diacritics(text_commodity).lower()} {strip_diacritics(text_variety).lower()}"
        return any(term in hay for term in terms)

    @staticmethod
    def _parse_int(val: Any, default: int = 0) -> int:
        try:
            return int(float(str(val).strip()))
        except (TypeError, ValueError):
            return default

    @classmethod
    def _normalize_records(
        cls,
        records: List[Dict[str, Any]],
        fallback_state: Optional[str],
        fallback_district: Optional[str],
        fallback_crop: Optional[str],
        is_daily_schema: bool,
    ) -> List[Dict[str, Any]]:
        normalized: List[Dict[str, Any]] = []
        for idx, rec in enumerate(records):
            if is_daily_schema:
                crop_name = str(rec.get("Commodity") or fallback_crop or "Commodity").strip()
                st_raw = str(rec.get("State") or fallback_state or "").strip()
                dist_name = str(rec.get("District") or fallback_district or "").strip()
                mkt_name = str(rec.get("Market") or "APMC Market").strip()
                variety = str(rec.get("Variety") or "Standard").strip() or "Standard"
                min_p = cls._parse_int(rec.get("Min_Price"))
                max_p = cls._parse_int(rec.get("Max_Price"))
                mod_p = cls._parse_int(rec.get("Modal_Price"))
                arr_date = str(rec.get("Arrival_Date") or "Agmarknet Daily Feed").strip()
            else:
                crop_name = str(rec.get("commodity") or fallback_crop or "Commodity").strip()
                st_raw = str(rec.get("state") or fallback_state or "").strip()
                dist_name = str(rec.get("district") or fallback_district or "").strip()
                mkt_name = str(rec.get("market") or "APMC Market").strip()
                variety = str(rec.get("variety") or "Standard").strip() or "Standard"
                min_p = cls._parse_int(rec.get("min_price"))
                max_p = cls._parse_int(rec.get("max_price"))
                mod_p = cls._parse_int(rec.get("modal_price"))
                arr_date = str(rec.get("arrival_date") or "Agmarknet Live Feed").strip()

            st_name = normalize_state_name(st_raw)
            normalized.append({
                "id": f"ogd-{idx}-{st_name}-{mkt_name}-{crop_name}".lower().replace(" ", "-"),
                "state": st_name,
                "state_hi": st_name,
                "district": dist_name,
                "district_hi": dist_name,
                "market": mkt_name,
                "crop": crop_name,
                "crop_hi": crop_name,
                "variety": variety,
                "arrival_tonnes": None,
                "min_price": min_p,
                "max_price": max_p,
                "modal_price": mod_p,
                "price_unit": "₹/Quintal",
                "msp_benchmark": None,
                "trend": "stable",
                "trend_pct": 0.0,
                "last_updated": arr_date,
                "nearby_mandis": [],
            })
        return normalized

    @classmethod
    def _state_variants(cls, state: Optional[str]) -> List[Optional[str]]:
        if not state or not state.strip() or state.strip().lower() == "all":
            return [None]
        canonical = normalize_state_name(state)
        return STATE_TO_AGMARKNET_VARIANTS.get(canonical, [canonical])

    @classmethod
    async def _query_today_feed(
        cls,
        client: httpx.AsyncClient,
        api_key: str,
        state: Optional[str],
        district: Optional[str],
        crop_terms: List[str],
    ) -> Tuple[bool, List[Dict[str, Any]]]:
        """Queries today's live Agmarknet resource (9ef84268). Returns (request_succeeded, normalized_rows)."""
        any_http_ok = False
        canonical_target_state = normalize_state_name(state) if state and state != "All" else None
        clean_target_dist = strip_diacritics(district).lower() if district and district != "All" else None

        for st_variant in cls._state_variants(state):
            params: Dict[str, Any] = {
                "api-key": api_key,
                "format": "json",
                "limit": 200 if (crop_terms or district) else 60,
            }
            if st_variant:
                params["filters[state.keyword]"] = st_variant
            if district and district.strip() and district != "All":
                params["filters[district.keyword]"] = district.strip()

            resp = await cls._safe_get(client, AGMARKNET_TODAY_URL, params)
            if not resp or resp.status_code != 200:
                continue
            any_http_ok = True
            records = resp.json().get("records", []) or []

            # Post-filter strictly by normalized state and district so multi-word names never bleed across states
            if canonical_target_state:
                records = [
                    r
                    for r in records
                    if normalize_state_name(str(r.get("state", ""))).lower()
                    == canonical_target_state.lower()
                ]
            if clean_target_dist:
                records = [
                    r
                    for r in records
                    if clean_target_dist in strip_diacritics(str(r.get("district", ""))).lower()
                    or clean_target_dist in strip_diacritics(str(r.get("market", ""))).lower()
                ]

            if crop_terms:
                records = [
                    r
                    for r in records
                    if cls._matches_crop_terms(
                        str(r.get("commodity", "")),
                        str(r.get("variety", "")),
                        crop_terms,
                    )
                ]
            if records:
                return True, cls._normalize_records(
                    records[:60], st_variant, district, crop_terms[0] if crop_terms else None, is_daily_schema=False
                )
        return any_http_ok, []

    @classmethod
    async def _discover_latest_daily_date(
        cls,
        client: httpx.AsyncClient,
        api_key: str,
    ) -> Optional[str]:
        now = time.monotonic()
        if cls._latest_daily_date and (now - cls._latest_daily_date[0]) < cls._DAILY_DATE_CACHE_TTL_SEC:
            return cls._latest_daily_date[1]

        today_ist = datetime.now(IST_TZ).date()
        fallback_partial: Optional[str] = None
        for days_back in range(0, 7):
            candidate = (today_ist - timedelta(days=days_back)).strftime("%d/%m/%Y")
            resp = await cls._safe_get(
                client,
                AGMARKNET_DAILY_URL,
                {
                    "api-key": api_key,
                    "format": "json",
                    "limit": 1,
                    "filters[Arrival_Date]": candidate,
                },
            )
            if resp and resp.status_code == 200:
                payload = resp.json()
                total = int(payload.get("total") or 0)
                if total >= 200:
                    cls._latest_daily_date = (now, candidate)
                    return candidate
                if total > 0 and fallback_partial is None:
                    fallback_partial = candidate
        if fallback_partial:
            cls._latest_daily_date = (now, fallback_partial)
        return fallback_partial

    @classmethod
    async def _query_daily_feed(
        cls,
        client: httpx.AsyncClient,
        api_key: str,
        state: Optional[str],
        district: Optional[str],
        crop_terms: List[str],
    ) -> Tuple[bool, Optional[str], List[Dict[str, Any]]]:
        """Queries recent active trading days from Agmarknet full daily dataset (35985678)."""
        latest_date = await cls._discover_latest_daily_date(client, api_key)
        if not latest_date:
            return False, None, []

        base_date = datetime.strptime(latest_date, "%d/%m/%Y").date()
        # Try the latest full nationwide trading day first, plus up to 2 prior days if that state/crop had a local holiday
        candidate_dates = [(base_date - timedelta(days=d)).strftime("%d/%m/%Y") for d in range(0, 3)]

        any_http_ok = False
        canonical_target_state = normalize_state_name(state) if state and state != "All" else None
        clean_target_dist = strip_diacritics(district).lower() if district and district != "All" else None

        for arr_date in candidate_dates:
            for st_variant in cls._state_variants(state):
                params: Dict[str, Any] = {
                    "api-key": api_key,
                    "format": "json",
                    "limit": 300 if crop_terms else 80,
                    "filters[Arrival_Date]": arr_date,
                }
                if st_variant:
                    params["filters[State]"] = st_variant
                if district and district.strip() and district != "All":
                    params["filters[District]"] = district.strip()

                resp = await cls._safe_get(client, AGMARKNET_DAILY_URL, params)
                if not resp or resp.status_code != 200:
                    continue
                any_http_ok = True
                payload = resp.json()
                records = payload.get("records", []) or []

                # Strictly enforce state & district match so multi-word queries ("Uttar Pradesh") never leak other states
                if canonical_target_state:
                    records = [
                        r
                        for r in records
                        if normalize_state_name(str(r.get("State", ""))).lower()
                        == canonical_target_state.lower()
                    ]
                if clean_target_dist:
                    records = [
                        r
                        for r in records
                        if clean_target_dist in strip_diacritics(str(r.get("District", ""))).lower()
                        or clean_target_dist in strip_diacritics(str(r.get("Market", ""))).lower()
                    ]

                # If filtered by crop within a state that has >300 daily rows (e.g. Maharashtra/UP/Gujarat), also try Commodity match or 2nd page
                if crop_terms:
                    filtered = [
                        r
                        for r in records
                        if cls._matches_crop_terms(
                            str(r.get("Commodity", "")),
                            str(r.get("Variety", "")),
                            crop_terms,
                        )
                    ]
                    if not filtered and len(records) >= 250 and int(payload.get("total") or 0) > len(records):
                        # Fetch another batch or query by Commodity directly
                        for term in crop_terms[:2]:
                            c_params: Dict[str, Any] = {
                                "api-key": api_key,
                                "format": "json",
                                "limit": 80,
                                "filters[Arrival_Date]": arr_date,
                                "filters[Commodity]": term.title(),
                            }
                            if st_variant:
                                c_params["filters[State]"] = st_variant
                            if district and district.strip() and district != "All":
                                c_params["filters[District]"] = district.strip()
                            c_resp = await cls._safe_get(client, AGMARKNET_DAILY_URL, c_params)
                            if c_resp and c_resp.status_code == 200:
                                c_recs = c_resp.json().get("records", []) or []
                                if c_recs:
                                    filtered = c_recs
                                    break
                    elif not filtered and not st_variant:
                        for term in crop_terms[:2]:
                            c_resp = await cls._safe_get(
                                client,
                                AGMARKNET_DAILY_URL,
                                {
                                    "api-key": api_key,
                                    "format": "json",
                                    "limit": 80,
                                    "filters[Arrival_Date]": arr_date,
                                    "filters[Commodity]": term.title(),
                                },
                            )
                            if c_resp and c_resp.status_code == 200:
                                c_recs = c_resp.json().get("records", []) or []
                                if c_recs:
                                    filtered = c_recs
                                    break
                    records = filtered

                if records:
                    return (
                        True,
                        arr_date,
                        cls._normalize_records(
                            records[:60],
                            st_variant,
                            district,
                            crop_terms[0] if crop_terms else None,
                            is_daily_schema=True,
                        ),
                    )
        return any_http_ok, latest_date, []

    @classmethod
    async def fetch_prices_with_fallback(
        cls,
        state: Optional[str] = None,
        district: Optional[str] = None,
        crop: Optional[str] = None,
    ) -> Dict[str, Any]:
        """3-tier live Agmarknet lookup (today -> latest trading day -> state broaden) with offline fallback."""
        api_key = settings.DATA_GOV_IN_API_KEY.strip()
        norm_state = normalize_state_name(state) if state and state != "All" else None
        clean_dist = strip_diacritics(district) if district and district != "All" else None
        crop_terms = cls._expand_crop_terms(crop)

        cache_key = (
            (norm_state or "all").lower(),
            (clean_dist or "all").lower(),
            (crop or "all").strip().lower(),
        )
        now = time.monotonic()

        cached = cls._live_cache.get(cache_key)
        if cached and (now - cached[0]) < cls._LIVE_CACHE_TTL_SEC:
            return cached[1]

        if not api_key:
            return {
                "is_fallback": True,
                "fallback_reason": "api_key_not_configured",
                "source": "Live Agmarknet API Key Not Configured",
                "arrival_date": None,
                "broadened_to_state": False,
                "prices": [],
            }

        if now >= cls._cooldown_until:
            cls._last_upstream_error = None
            try:
                async with httpx.AsyncClient(
                    timeout=httpx.Timeout(16.0, connect=8.0),
                    headers=cls._AGMARKNET_HEADERS,
                ) as client:
                    # Tier 1: Today's live feed
                    ok_today, today_rows = await cls._query_today_feed(
                        client, api_key, norm_state, clean_dist, crop_terms
                    )
                    if today_rows:
                        result = {
                            "is_fallback": False,
                            "fallback_reason": None,
                            "upstream_detail": None,
                            "source": "Agmarknet OGD Live Today (data.gov.in)",
                            "arrival_date": today_rows[0]["last_updated"],
                            "broadened_to_state": False,
                            "prices": today_rows,
                        }
                        cls._store_live_cache(cache_key, now, result)
                        return result

                    # Tier 2: Most recent trading day in full Agmarknet daily dataset
                    ok_daily, arr_date, daily_rows = await cls._query_daily_feed(
                        client, api_key, norm_state, clean_dist, crop_terms
                    )
                    if daily_rows:
                        result = {
                            "is_fallback": False,
                            "fallback_reason": None,
                            "upstream_detail": None,
                            "source": f"Agmarknet Latest Market Feed ({arr_date})",
                            "arrival_date": arr_date,
                            "broadened_to_state": False,
                            "prices": daily_rows,
                        }
                        cls._store_live_cache(cache_key, now, result)
                        return result

                    # Tier 3: If a specific district/village had 0 arrivals, broaden to State-level live mandis
                    if norm_state and clean_dist:
                        _, state_today = await cls._query_today_feed(
                            client, api_key, norm_state, None, crop_terms
                        )
                        if state_today:
                            result = {
                                "is_fallback": False,
                                "fallback_reason": None,
                                "upstream_detail": None,
                                "source": "Agmarknet OGD Live Today (State Mandis)",
                                "arrival_date": state_today[0]["last_updated"],
                                "broadened_to_state": True,
                                "prices": state_today,
                            }
                            cls._store_live_cache(cache_key, now, result)
                            return result

                        ok_st_daily, st_date, state_daily = await cls._query_daily_feed(
                            client, api_key, norm_state, None, crop_terms
                        )
                        if state_daily:
                            result = {
                                "is_fallback": False,
                                "fallback_reason": None,
                                "upstream_detail": None,
                                "source": f"Agmarknet Latest State Feed ({st_date})",
                                "arrival_date": st_date,
                                "broadened_to_state": True,
                                "prices": state_daily,
                            }
                            cls._store_live_cache(cache_key, now, result)
                            return result
                        ok_daily = ok_daily or ok_st_daily

                    # If data.gov.in responded cleanly (HTTP 200) with genuinely 0 arrivals for that filter
                    if ok_today or ok_daily:
                        result = {
                            "is_fallback": False,
                            "fallback_reason": "no_live_arrivals",
                            "upstream_detail": None,
                            "source": f"Agmarknet Live ({arr_date or 'Today'}) — 0 Arrivals",
                            "arrival_date": arr_date,
                            "broadened_to_state": False,
                            "prices": [],
                        }
                        cls._store_live_cache(cache_key, now, result)
                        return result

                    cls._cooldown_until = now + cls._FAILURE_COOLDOWN_SEC
            except Exception as exc:
                cls._last_upstream_error = f"Agmarknet request failed ({type(exc).__name__})"
                cls._cooldown_until = now + cls._FAILURE_COOLDOWN_SEC

        return {
            "is_fallback": True,
            "fallback_reason": "upstream_unavailable",
            "upstream_detail": cls._last_upstream_error or "Agmarknet (data.gov.in) did not respond",
            "source": "Agmarknet Live Feed Unavailable",
            "arrival_date": None,
            "broadened_to_state": False,
            "prices": [],
        }

    @classmethod
    def _store_live_cache(
        cls,
        cache_key: Tuple[str, str, str],
        now: float,
        result: Dict[str, Any],
    ) -> None:
        if len(cls._live_cache) >= cls._MAX_CACHE_ENTRIES:
            cls._live_cache.pop(next(iter(cls._live_cache)))
        cls._live_cache[cache_key] = (now, result)
