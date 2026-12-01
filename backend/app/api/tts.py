import asyncio
import io
from typing import Literal
from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

router = APIRouter(prefix="/tts", tags=["Text-to-Speech"])


class TTSRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1200)
    lang: Literal["en", "hi"] = "hi"


def _synthesize_mp3(text: str, lang: str) -> bytes:
    from gtts import gTTS

    buf = io.BytesIO()
    tts = gTTS(text=text, lang=lang, tld="co.in", slow=False)
    tts.write_to_fp(buf)
    return buf.getvalue()


@router.post("")
async def generate_speech(payload: TTSRequest):
    """Synthesizes Hindi or English prescription audio (MP3) as fallback when browser SpeechSynthesis lacks hi-IN voices."""
    clean_text = payload.text.strip()
    if not clean_text:
        raise HTTPException(status_code=400, detail="Text cannot be empty.")

    try:
        audio_bytes = await asyncio.to_thread(_synthesize_mp3, clean_text, payload.lang)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Speech synthesis unavailable: {str(exc)}")

    return Response(
        content=audio_bytes,
        media_type="audio/mpeg",
        headers={"Cache-Control": "public, max-age=3600"},
    )
