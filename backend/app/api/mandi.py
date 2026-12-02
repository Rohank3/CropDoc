from fastapi import APIRouter, Query
from typing import Optional
from app.services.mandi import MandiService

router = APIRouter(prefix="/mandi", tags=["Mandi Prices"])

@router.get("/meta")
async def get_mandi_metadata():
    """Returns available Indian states, districts mapping, and tracked crops for Mandi search."""
    return MandiService.get_metadata()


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
    crop: Optional[str] = Query(None, description="Crop name (e.g. Onion, Wheat, Cotton)")
):
    """Retrieves live Agmarknet prices (if DATA_GOV_IN_API_KEY is set) or curated offline APMC fallback."""
    result = await MandiService.fetch_prices_with_fallback(state=state, district=district, crop=crop)
    prices = result["prices"]
    return {
        "status": "success",
        "is_fallback": result["is_fallback"],
        "source": result["source"],
        "count": len(prices),
        "query": {
            "state": state,
            "district": district,
            "crop": crop
        },
        "prices": prices
    }
