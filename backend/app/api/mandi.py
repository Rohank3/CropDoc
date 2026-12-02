from typing import Optional
from fastapi import APIRouter, Query
from app.services.location_search import LocationSearchService
from app.services.mandi import MandiService

router = APIRouter(prefix="/mandi", tags=["Mandi Prices"])


@router.get("/meta")
async def get_mandi_metadata():
    """Returns all 36 Indian states/UTs, indexed districts mapping, and tracked crops catalog."""
    return MandiService.get_metadata()


@router.get("/locations/search")
async def search_locations(
    q: str = Query("", description="Prefix, city, district, village name, or 6-digit PIN code"),
    state: Optional[str] = Query(None, description="Optional State filter"),
    include_villages: bool = Query(True, description="Include live All-India village/PIN resolution"),
    limit: int = Query(15, ge=1, le=40),
):
    """Fast SQLite FTS5 + live India Post/GeoNames village & PIN autocomplete."""
    results = await LocationSearchService.search_locations(
        query=q,
        state=state,
        include_villages=include_villages,
        limit=limit,
    )
    return {
        "status": "success",
        "count": len(results),
        "results": results,
    }


@router.get("/crops/search")
async def search_crops(
    q: str = Query("", description="Crop name or Hindi/local alias"),
    limit: int = Query(25, ge=1, le=100),
):
    """Fast crop autocomplete across 220+ Agmarknet commodities & Hindi/local aliases."""
    results = LocationSearchService.search_crops(query=q, limit=limit)
    return {
        "status": "success",
        "count": len(results),
        "results": results,
    }


@router.get("/nearest")
async def get_nearest_mandi_region(
    lat: float = Query(..., description="GPS Latitude"),
    lon: float = Query(..., description="GPS Longitude"),
):
    """Maps GPS coordinates to the nearest Indian state and city/district."""
    location = await MandiService.find_nearest_location(lat=lat, lon=lon)
    return {
        "status": "success",
        **location,
    }


@router.get("/prices")
async def get_mandi_prices(
    state: Optional[str] = Query(None, description="State name (e.g. Maharashtra, Punjab)"),
    district: Optional[str] = Query(None, description="District name (e.g. Nashik, Ludhiana)"),
    crop: Optional[str] = Query(None, description="Crop name (e.g. Onion, Wheat, or custom crop)"),
):
    """Retrieves 3-tier live Agmarknet prices (today -> latest trading day -> state broaden); returns empty + reason if offline/unavailable."""
    result = await MandiService.fetch_prices_with_fallback(state=state, district=district, crop=crop)
    prices = result["prices"]
    return {
        "status": "success",
        "is_fallback": result["is_fallback"],
        "fallback_reason": result.get("fallback_reason"),
        "upstream_detail": result.get("upstream_detail"),
        "source": result["source"],
        "arrival_date": result.get("arrival_date"),
        "broadened_to_state": result.get("broadened_to_state", False),
        "count": len(prices),
        "query": {
            "state": state,
            "district": district,
            "crop": crop,
        },
        "prices": prices,
    }
