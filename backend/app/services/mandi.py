"""APMC Mandi commodity market price intelligence (optional Agmarknet data.gov.in live API + curated offline fallback)."""

import math
import time
import httpx
from typing import List, Dict, Any, Optional, Tuple
from app.core.config import settings

AGMARKNET_RESOURCE_URL = "https://api.data.gov.in/resource/9ef84268-d588-465a-a308-a864a43d0070"

# Representative coordinates covering all 28 Indian States & 8 Union Territories (offline GPS fallback)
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

STATE_NAME_ALIASES: Dict[str, str] = {
    "nct of delhi": "Delhi",
    "national capital territory of delhi": "Delhi",
    "orissa": "Odisha",
    "pondicherry": "Puducherry",
    "jammu & kashmir": "Jammu and Kashmir",
    "andaman & nicobar islands": "Andaman and Nicobar Islands",
    "dadra & nagar haveli": "Dadra and Nagar Haveli and Daman and Diu",
    "daman and diu": "Dadra and Nagar Haveli and Daman and Diu",
}

MANDI_DATABASE: List[Dict[str, Any]] = [
    # Punjab
    {
        "id": "pb-ludhiana-wheat",
        "state": "Punjab",
        "state_hi": "पंजाब",
        "district": "Ludhiana",
        "district_hi": "लुधियाना",
        "market": "Khanna APMC (Asia's Largest Grain Mandi)",
        "crop": "Wheat",
        "crop_hi": "गेहूँ",
        "variety": "HD 3086 / PBW 725",
        "arrival_tonnes": 1420.0,
        "min_price": 2275,
        "max_price": 2450,
        "modal_price": 2360,
        "price_unit": "₹/Quintal",
        "msp_benchmark": 2275,
        "trend": "up",
        "trend_pct": 2.1,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Ludhiana City APMC", "modal_price": 2340, "distance_km": 28},
            {"market": "Samrala APMC", "modal_price": 2355, "distance_km": 16}
        ]
    },
    {
        "id": "pb-ludhiana-paddy",
        "state": "Punjab",
        "state_hi": "पंजाब",
        "district": "Ludhiana",
        "district_hi": "लुधियाना",
        "market": "Khanna APMC",
        "crop": "Paddy",
        "crop_hi": "धान",
        "variety": "PR 126 / Basmati 1121",
        "arrival_tonnes": 1850.0,
        "min_price": 2320,
        "max_price": 3800,
        "modal_price": 3450,
        "price_unit": "₹/Quintal",
        "msp_benchmark": 2320,
        "trend": "stable",
        "trend_pct": 0.0,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Doraha APMC", "modal_price": 3400, "distance_km": 12}
        ]
    },
    {
        "id": "pb-bathinda-cotton",
        "state": "Punjab",
        "state_hi": "पंजाब",
        "district": "Bathinda",
        "district_hi": "बठिंडा",
        "market": "Bathinda APMC",
        "crop": "Cotton",
        "crop_hi": "कपास",
        "variety": "Medium Staple Narma",
        "arrival_tonnes": 380.0,
        "min_price": 6800,
        "max_price": 7550,
        "modal_price": 7250,
        "price_unit": "₹/Quintal",
        "msp_benchmark": 7122,
        "trend": "up",
        "trend_pct": 1.8,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Mansa APMC", "modal_price": 7200, "distance_km": 45},
            {"market": "Rampura Phul APMC", "modal_price": 7180, "distance_km": 30}
        ]
    },

    # Maharashtra
    {
        "id": "mh-nashik-onion",
        "state": "Maharashtra",
        "state_hi": "महाराष्ट्र",
        "district": "Nashik",
        "district_hi": "नासिक",
        "market": "Lasalgaon APMC (Asia's Major Onion Market)",
        "crop": "Onion",
        "crop_hi": "प्याज़",
        "variety": "Red Summer / Garva",
        "arrival_tonnes": 890.0,
        "min_price": 1400,
        "max_price": 2150,
        "modal_price": 1820,
        "price_unit": "₹/Quintal",
        "msp_benchmark": None,
        "trend": "down",
        "trend_pct": -3.5,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Pimpalgaon Baswant APMC", "modal_price": 1850, "distance_km": 22},
            {"market": "Yeola APMC", "modal_price": 1780, "distance_km": 28}
        ]
    },
    {
        "id": "mh-nashik-tomato",
        "state": "Maharashtra",
        "state_hi": "महाराष्ट्र",
        "district": "Nashik",
        "district_hi": "नासिक",
        "market": "Pimpalgaon APMC",
        "crop": "Tomato",
        "crop_hi": "टमाटर",
        "variety": "Abhinav / Local Hybrid",
        "arrival_tonnes": 450.0,
        "min_price": 900,
        "max_price": 1650,
        "modal_price": 1350,
        "price_unit": "₹/Quintal",
        "msp_benchmark": None,
        "trend": "up",
        "trend_pct": 5.4,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Dindori APMC", "modal_price": 1320, "distance_km": 18}
        ]
    },
    {
        "id": "mh-pune-sugarcane",
        "state": "Maharashtra",
        "state_hi": "महाराष्ट्र",
        "district": "Pune",
        "district_hi": "पुणे",
        "market": "Baramati APMC",
        "crop": "Sugarcane",
        "crop_hi": "गन्ना",
        "variety": "Co 86032",
        "arrival_tonnes": 3200.0,
        "min_price": 3150,
        "max_price": 3400,
        "modal_price": 3250,
        "price_unit": "₹/Tonne (FRP)",
        "msp_benchmark": 3150,
        "trend": "stable",
        "trend_pct": 0.0,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Indapur APMC", "modal_price": 3200, "distance_km": 35}
        ]
    },

    # Uttar Pradesh
    {
        "id": "up-agra-potato",
        "state": "Uttar Pradesh",
        "state_hi": "उत्तर प्रदेश",
        "district": "Agra",
        "district_hi": "आगरा",
        "market": "Agra (Fatehabad Road) APMC",
        "crop": "Potato",
        "crop_hi": "आलू",
        "variety": "Kufri Bahar / Chipsona",
        "arrival_tonnes": 1150.0,
        "min_price": 1100,
        "max_price": 1650,
        "modal_price": 1420,
        "price_unit": "₹/Quintal",
        "msp_benchmark": None,
        "trend": "up",
        "trend_pct": 4.1,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Shamsabad APMC", "modal_price": 1400, "distance_km": 20},
            {"market": "Khandauli APMC", "modal_price": 1440, "distance_km": 15}
        ]
    },
    {
        "id": "up-aligarh-mustard",
        "state": "Uttar Pradesh",
        "state_hi": "उत्तर प्रदेश",
        "district": "Aligarh",
        "district_hi": "अलीगढ़",
        "market": "Aligarh APMC",
        "crop": "Mustard",
        "crop_hi": "सरसों",
        "variety": "Pusa Bold / Pioneer 45S46",
        "arrival_tonnes": 520.0,
        "min_price": 5450,
        "max_price": 6100,
        "modal_price": 5850,
        "price_unit": "₹/Quintal",
        "msp_benchmark": 5650,
        "trend": "up",
        "trend_pct": 1.5,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Hathras APMC", "modal_price": 5820, "distance_km": 32}
        ]
    },
    {
        "id": "up-meerut-sugarcane",
        "state": "Uttar Pradesh",
        "state_hi": "उत्तर प्रदेश",
        "district": "Meerut",
        "district_hi": "मेरठ",
        "market": "Meerut Sugar Mill Gate",
        "crop": "Sugarcane",
        "crop_hi": "गन्ना",
        "variety": "Co 0238 / Co 15023",
        "arrival_tonnes": 4100.0,
        "min_price": 3600,
        "max_price": 3750,
        "modal_price": 3700,
        "price_unit": "₹/Tonne (SAP)",
        "msp_benchmark": 3600,
        "trend": "stable",
        "trend_pct": 0.0,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Mawana APMC", "modal_price": 3700, "distance_km": 25}
        ]
    },

    # Madhya Pradesh
    {
        "id": "mp-indore-wheat",
        "state": "Madhya Pradesh",
        "state_hi": "मध्य प्रदेश",
        "district": "Indore",
        "district_hi": "इंदौर",
        "market": "Indore (Chhavani) APMC",
        "crop": "Wheat",
        "crop_hi": "गेहूँ",
        "variety": "Malwa Lokwan / Sharbati",
        "arrival_tonnes": 920.0,
        "min_price": 2450,
        "max_price": 3200,
        "modal_price": 2780,
        "price_unit": "₹/Quintal",
        "msp_benchmark": 2275,
        "trend": "up",
        "trend_pct": 3.0,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Dewas APMC", "modal_price": 2720, "distance_km": 35},
            {"market": "Ujjain APMC", "modal_price": 2750, "distance_km": 50}
        ]
    },
    {
        "id": "mp-indore-onion",
        "state": "Madhya Pradesh",
        "state_hi": "मध्य प्रदेश",
        "district": "Indore",
        "district_hi": "इंदौर",
        "market": "Indore Choithram APMC",
        "crop": "Onion",
        "crop_hi": "प्याज़",
        "variety": "Nasik Red / Desi Red",
        "arrival_tonnes": 680.0,
        "min_price": 1300,
        "max_price": 1950,
        "modal_price": 1720,
        "price_unit": "₹/Quintal",
        "msp_benchmark": None,
        "trend": "stable",
        "trend_pct": 0.5,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Khandwa APMC", "modal_price": 1680, "distance_km": 120}
        ]
    },

    # Andhra Pradesh & Telangana
    {
        "id": "ap-guntur-chilli",
        "state": "Andhra Pradesh",
        "state_hi": "आंध्र प्रदेश",
        "district": "Guntur",
        "district_hi": "गुंटूर",
        "market": "Guntur Mirchi Yard (Asia's Largest Chilli Market)",
        "crop": "Chilli",
        "crop_hi": "मिर्च",
        "variety": "Teja / Guntur Sannam (S4)",
        "arrival_tonnes": 720.0,
        "min_price": 16500,
        "max_price": 22400,
        "modal_price": 19800,
        "price_unit": "₹/Quintal",
        "msp_benchmark": None,
        "trend": "up",
        "trend_pct": 4.5,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Khammam APMC", "modal_price": 19400, "distance_km": 95},
            {"market": "Warangal APMC", "modal_price": 19200, "distance_km": 180}
        ]
    },
    {
        "id": "ap-guntur-cotton",
        "state": "Andhra Pradesh",
        "state_hi": "आंध्र प्रदेश",
        "district": "Guntur",
        "district_hi": "गुंटूर",
        "market": "Guntur APMC",
        "crop": "Cotton",
        "crop_hi": "कपास",
        "variety": "Long Staple Bunny",
        "arrival_tonnes": 340.0,
        "min_price": 6950,
        "max_price": 7600,
        "modal_price": 7380,
        "price_unit": "₹/Quintal",
        "msp_benchmark": 7122,
        "trend": "up",
        "trend_pct": 1.2,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Narasaraopet APMC", "modal_price": 7300, "distance_km": 48}
        ]
    },

    # Gujarat
    {
        "id": "gj-rajkot-cotton",
        "state": "Gujarat",
        "state_hi": "गुजरात",
        "district": "Rajkot",
        "district_hi": "राजकोट",
        "market": "Rajkot (Bedi Yard) APMC",
        "crop": "Cotton",
        "crop_hi": "कपास",
        "variety": "Shankar-6 (S-6)",
        "arrival_tonnes": 950.0,
        "min_price": 7100,
        "max_price": 7800,
        "modal_price": 7450,
        "price_unit": "₹/Quintal",
        "msp_benchmark": 7122,
        "trend": "up",
        "trend_pct": 2.0,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Gondal APMC", "modal_price": 7480, "distance_km": 38},
            {"market": "Morbi APMC", "modal_price": 7400, "distance_km": 65}
        ]
    },
    {
        "id": "gj-gondal-chilli",
        "state": "Gujarat",
        "state_hi": "गुजरात",
        "district": "Rajkot",
        "district_hi": "राजकोट",
        "market": "Gondal APMC",
        "crop": "Chilli",
        "crop_hi": "मिर्च",
        "variety": "Resham Patti / Kashmiri Dry",
        "arrival_tonnes": 290.0,
        "min_price": 17000,
        "max_price": 24000,
        "modal_price": 21500,
        "price_unit": "₹/Quintal",
        "msp_benchmark": None,
        "trend": "up",
        "trend_pct": 3.2,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Rajkot APMC", "modal_price": 21000, "distance_km": 38}
        ]
    },

    # Rajasthan
    {
        "id": "rj-ganganagar-mustard",
        "state": "Rajasthan",
        "state_hi": "राजस्थान",
        "district": "Sri Ganganagar",
        "district_hi": "श्री गंगानगर",
        "market": "Sri Ganganagar Grain APMC",
        "crop": "Mustard",
        "crop_hi": "सरसों",
        "variety": "42% Oil Content Bold",
        "arrival_tonnes": 840.0,
        "min_price": 5500,
        "max_price": 6250,
        "modal_price": 5980,
        "price_unit": "₹/Quintal",
        "msp_benchmark": 5650,
        "trend": "up",
        "trend_pct": 2.5,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Hanumangarh APMC", "modal_price": 5920, "distance_km": 60},
            {"market": "Padampur APMC", "modal_price": 5950, "distance_km": 35}
        ]
    },
    {
        "id": "rj-kota-wheat",
        "state": "Rajasthan",
        "state_hi": "राजस्थान",
        "district": "Kota",
        "district_hi": "कोटा",
        "market": "Kota (Bhamashah Mandi) APMC",
        "crop": "Wheat",
        "crop_hi": "गेहूँ",
        "variety": "Mill Quality / Lokwan",
        "arrival_tonnes": 1100.0,
        "min_price": 2350,
        "max_price": 2600,
        "modal_price": 2480,
        "price_unit": "₹/Quintal",
        "msp_benchmark": 2275,
        "trend": "stable",
        "trend_pct": 0.5,
        "last_updated": "Curated APMC Reference",
        "nearby_mandis": [
            {"market": "Baran APMC", "modal_price": 2450, "distance_km": 70}
        ]
    }
]

class MandiService:
    _LIVE_CACHE_TTL_SEC = 300.0
    _FAILURE_COOLDOWN_SEC = 60.0
    _MAX_CACHE_ENTRIES = 64
    _live_cache: Dict[Tuple[str, str, str], Tuple[float, Dict[str, Any]]] = {}
    _cooldown_until: float = 0.0

    @classmethod
    def find_nearest_offline(cls, lat: float, lon: float) -> Dict[str, Any]:
        """Resolves GPS coordinates to the nearest Indian state and city offline via Haversine distance."""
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
                                normalized_state = STATE_NAME_ALIASES.get(raw_state.lower(), raw_state)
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
        """Returns all Indian states/UTs, district mappings, and tracked crops."""
        all_states = {st for st, _, _, _ in ALL_INDIA_REGIONS}
        districts_by_state: Dict[str, set] = {st: set() for st in all_states}

        for st, dist, _, _ in ALL_INDIA_REGIONS:
            districts_by_state.setdefault(st, set()).add(dist)
        for m in MANDI_DATABASE:
            st = m["state"]
            all_states.add(st)
            districts_by_state.setdefault(st, set()).add(m["district"])

        formatted_districts = {st: sorted(list(dists)) for st, dists in districts_by_state.items()}
        crops = sorted(list(
            {m["crop"] for m in MANDI_DATABASE}
            | {"Rice", "Maize", "Soyabean", "Groundnut", "Turmeric"}
        ))

        return {
            "states": sorted(list(all_states)),
            "districts_by_state": formatted_districts,
            "crops": crops,
            "total_markets_tracked": len(MANDI_DATABASE),
        }

    @classmethod
    def search_prices(
        cls, 
        state: Optional[str] = None, 
        district: Optional[str] = None, 
        crop: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        """Filters APMC records by state, district, and/or crop with price trend calculations."""
        results = MANDI_DATABASE

        if state and state.strip() and state != "All":
            results = [r for r in results if r["state"].lower() == state.strip().lower()]

        if district and district.strip() and district != "All":
            results = [r for r in results if r["district"].lower() == district.strip().lower()]

        if crop and crop.strip() and crop != "All":
            results = [r for r in results if r["crop"].lower() == crop.strip().lower()]

        return results

    @staticmethod
    def _parse_int(val: Any, default: int = 0) -> int:
        try:
            return int(float(str(val).strip()))
        except (TypeError, ValueError):
            return default

    @classmethod
    async def fetch_prices_with_fallback(
        cls,
        state: Optional[str] = None,
        district: Optional[str] = None,
        crop: Optional[str] = None
    ) -> Dict[str, Any]:
        """Queries Agmarknet via data.gov.in if DATA_GOV_IN_API_KEY is configured, else returns curated offline cache."""
        api_key = settings.DATA_GOV_IN_API_KEY.strip()
        cache_key = (
            (state or "All").strip().lower(),
            (district or "All").strip().lower(),
            (crop or "All").strip().lower(),
        )
        now = time.monotonic()

        cached = cls._live_cache.get(cache_key)
        if cached and (now - cached[0]) < cls._LIVE_CACHE_TTL_SEC:
            return cached[1]

        if api_key and now >= cls._cooldown_until:
            params: Dict[str, Any] = {
                "api-key": api_key,
                "format": "json",
                "limit": 40,
            }
            if state and state.strip() and state != "All":
                params["filters[state.keyword]"] = state.strip()
            if district and district.strip() and district != "All":
                params["filters[district.keyword]"] = district.strip()
            substring_crop_filter: Optional[str] = None
            if crop and crop.strip() and crop != "All":
                clean_crop = crop.strip()
                if clean_crop.lower() in ("paddy", "chilli"):
                    # Agmarknet uses variants like 'Paddy(Basmati)', 'Paddy(Dhan)(Common)', 'Green Chilli'
                    substring_crop_filter = clean_crop.lower()
                    params["limit"] = 100
                else:
                    params["filters[commodity]"] = clean_crop

            try:
                # data.gov.in WAF drops default httpx client UAs; send standard browser UA
                async with httpx.AsyncClient(
                    timeout=8.0,
                    headers={"User-Agent": "Mozilla/5.0"},
                ) as client:
                    resp = await client.get(AGMARKNET_RESOURCE_URL, params=params)
                    if resp.status_code == 200:
                        payload = resp.json()
                        records = payload.get("records", [])
                        if substring_crop_filter:
                            records = [
                                r for r in records
                                if substring_crop_filter in str(r.get("commodity", "")).lower()
                            ]
                        if records:
                            live_prices: List[Dict[str, Any]] = []
                            for idx, rec in enumerate(records):
                                crop_name = str(rec.get("commodity", crop or "Commodity")).strip()
                                st_name = str(rec.get("state", state or "")).strip()
                                dist_name = str(rec.get("district", district or "")).strip()
                                mkt_name = str(rec.get("market", "APMC Market")).strip()
                                live_prices.append({
                                    "id": f"ogd-{idx}-{st_name}-{mkt_name}".lower().replace(" ", "-"),
                                    "state": st_name,
                                    "state_hi": st_name,
                                    "district": dist_name,
                                    "district_hi": dist_name,
                                    "market": mkt_name,
                                    "crop": crop_name,
                                    "crop_hi": crop_name,
                                    "variety": str(rec.get("variety", "Standard")).strip() or "Standard",
                                    "arrival_tonnes": None,
                                    "min_price": cls._parse_int(rec.get("min_price")),
                                    "max_price": cls._parse_int(rec.get("max_price")),
                                    "modal_price": cls._parse_int(rec.get("modal_price")),
                                    "price_unit": "₹/Quintal",
                                    "msp_benchmark": None,
                                    "trend": "stable",
                                    "trend_pct": 0.0,
                                    "last_updated": str(rec.get("arrival_date", "Agmarknet Daily Feed")).strip(),
                                    "nearby_mandis": [],
                                })
                            result = {
                                "is_fallback": False,
                                "source": "Agmarknet OGD Live API (data.gov.in)",
                                "prices": live_prices,
                            }
                            if len(cls._live_cache) >= cls._MAX_CACHE_ENTRIES:
                                cls._live_cache.pop(next(iter(cls._live_cache)))
                            cls._live_cache[cache_key] = (now, result)
                            return result
                    else:
                        cls._cooldown_until = now + cls._FAILURE_COOLDOWN_SEC
            except Exception:
                cls._cooldown_until = now + cls._FAILURE_COOLDOWN_SEC

        return {
            "is_fallback": True,
            "source": "Curated APMC Reference Dataset (Offline Fallback)",
            "prices": cls.search_prices(state=state, district=district, crop=crop),
        }
