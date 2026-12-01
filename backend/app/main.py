from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.core.config import settings
from app.api.diagnose import router as diagnose_router
from app.api.weather import router as weather_router
from app.api.mandi import router as mandi_router
from app.api.tts import router as tts_router
from app.ml.labels import ALL_CROP_CLASSES
from app.ml.model import plant_disease_model
import torch

app = FastAPI(
    title=settings.PROJECT_NAME,
    description="Crop disease detection, Indian CIBRC remediation, APMC Mandi prices, and agro-weather advisory for farmers.",
    version="2.0.0",
    docs_url="/docs",
    redoc_url="/redoc"
)

# CORS Middleware (browsers reject allow_credentials=True with wildcard '*')
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials="*" not in settings.CORS_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Register Sub-routers
app.include_router(diagnose_router, prefix=settings.API_V1_STR)
app.include_router(weather_router, prefix=settings.API_V1_STR)
app.include_router(mandi_router, prefix=settings.API_V1_STR)
app.include_router(tts_router, prefix=settings.API_V1_STR)

@app.get("/")
def root():
    return {
        "project": "CropDoc",
        "description": "Plant pathology classification, APMC Mandi rates, and agro-meteorological advisory system for Indian farmers",
        "docs": "/docs",
        "health": "/api/health"
    }

@app.get("/api/health")
def health_check():
    return {
        "status": "healthy",
        "version": "2.0.0",
        "cuda_available": torch.cuda.is_available(),
        "device_name": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU",
        "model_arch": plant_disease_model.arch,
        "model_classes_count": len(plant_disease_model.custom_classes or plant_disease_model.classes),
        "supported_classes_count": len(ALL_CROP_CLASSES),
        "weather_service_configured": bool(settings.OPENWEATHER_API_KEY.strip()),
        "ai_advisory_configured": bool(settings.GEMINI_API_KEY.strip()),
        "mandi_service_active": True,
        "mandi_live_configured": bool(settings.DATA_GOV_IN_API_KEY.strip())
    }
