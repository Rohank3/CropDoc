import os
from typing import List, Optional
from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import Field

_BACKEND_ENV_PATH = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", ".env")
)

class Settings(BaseSettings):
    API_V1_STR: str = "/api"
    PROJECT_NAME: str = "CropDoc Agricultural Pathology & Advisory API"
    
    # Weather & Agro-Meteorology (OpenWeatherMap)
    OPENWEATHER_API_KEY: str = Field(default="", description="OpenWeatherMap API Key")

    # APMC Mandi Market Prices (Optional data.gov.in Agmarknet OGD API Key)
    DATA_GOV_IN_API_KEY: str = Field(default="", description="Optional data.gov.in API Key for live Agmarknet daily prices")
    
    # Dynamic Multimodal AI reasoning enrichment
    GEMINI_API_KEY: str = Field(default="", description="Google Gemini API Key for dynamic multimodal analysis and advisory")
    
    # ML Model Config
    MODEL_WEIGHTS_PATH: Optional[str] = Field(default=None, description="Path to custom fine-tuned PyTorch checkpoint (.pth)")
    DEVICE: str = Field(default="auto", description="Compute device: 'cuda', 'mps', 'cpu', or 'auto'")
    CONFIDENCE_THRESHOLD: float = Field(default=0.55, description="Minimum top-1 confidence score to accept local diagnosis without Gemini multimodal fallback")
    MIN_ACCEPTABLE_CONFIDENCE: float = Field(default=0.30, description="Minimum fallback confidence when Gemini is unavailable; below this rejects photo as unclear/non-leaf")
    DIAGNOSE_RATE_LIMIT_PER_MIN: int = Field(default=30, description="Max diagnostic requests per client IP per minute")
    
    # CORS
    CORS_ORIGINS: List[str] = ["http://localhost:3000", "http://127.0.0.1:3000", "*"]

    model_config = SettingsConfigDict(
        env_file=(_BACKEND_ENV_PATH, ".env"),
        env_file_encoding="utf-8",
        extra="ignore"
    )

settings = Settings()
