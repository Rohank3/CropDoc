"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  CloudSun,
  Droplets,
  Wind,
  CloudRain,
  Thermometer,
  MapPin,
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  Loader2,
  WifiOff,
  Clock,
  RefreshCw,
} from "lucide-react";
import { WeatherData, Language, LocationSearchResult } from "@/types";
import { translations } from "@/lib/i18n";
import { fetchAgroWeather } from "@/lib/api";
import { getCachedWeather, saveCachedWeather } from "@/lib/storage";
import { LocationCombobox } from "./LocationCombobox";

interface WeatherCardProps {
  lang: Language;
  initialData?: WeatherData | null;
}

export function WeatherCard({ lang, initialData }: WeatherCardProps) {
  const t = translations[lang];
  const [weatherData, setWeatherData] = useState<WeatherData | null>(initialData || null);
  const [loading, setLoading] = useState<boolean>(!initialData);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [offlineUnavailableReason, setOfflineUnavailableReason] = useState<"offline" | "upstream_error" | null>(null);
  const [upstreamDetailMsg, setUpstreamDetailMsg] = useState<string | null>(null);
  const [cityInput, setCityInput] = useState<string>("");
  const lastQueryRef = useRef<{ lat?: number; lon?: number; city?: string; label?: string } | null>(null);
  const [activeLocationName, setActiveLocationName] = useState<string>(
    initialData?.location.city
      ? `${initialData.location.city}, ${initialData.location.country}`
      : "Farm Location"
  );

  const agroAdvisory = weatherData?.agro_risk_assessment || weatherData?.agro_advisory;

  const isTransportFailure = (err: unknown): boolean => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return true;
    if (err instanceof TypeError) return true;
    const msg = err instanceof Error ? err.message : "";
    return /(Failed to fetch|Weather service unavailable|Unable to reach OpenWeatherMap|Live weather service|Live weather upstream|HTTP 50[0234]|NetworkError|Load failed|not found \(404\))/i.test(msg);
  };

  const applyOfflineWeatherFallback = (upstreamDetail?: string) => {
    const cached = getCachedWeather();
    if (cached) {
      setWeatherData(cached);
      setOfflineUnavailableReason(null);
      setUpstreamDetailMsg(null);
      setActiveLocationName(
        cached.location.city
          ? `${cached.location.city}, ${cached.location.country || "IN"}`
          : "Last Synced Farm Location"
      );
      return;
    }

    setWeatherData(null);
    const offline = typeof navigator !== "undefined" && !navigator.onLine;
    setOfflineUnavailableReason(offline ? "offline" : "upstream_error");
    setUpstreamDetailMsg(!offline && upstreamDetail ? upstreamDetail : null);
  };

  const loadWeatherByCoords = (lat: number, lon: number, customLabel?: string) => {
    lastQueryRef.current = { lat, lon, label: customLabel };
    setLoading(true);
    setErrorMsg(null);
    setOfflineUnavailableReason(null);
    setUpstreamDetailMsg(null);
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      applyOfflineWeatherFallback();
      setLoading(false);
      return;
    }
    fetchAgroWeather({ lat, lon })
      .then((data) => {
        if (data.field_offline_mode || data.is_fallback) {
          applyOfflineWeatherFallback();
          return;
        }
        setWeatherData(data);
        setOfflineUnavailableReason(null);
        saveCachedWeather(data);
        if (customLabel) {
          setActiveLocationName(customLabel);
        } else {
          setActiveLocationName(
            data.location.city
              ? `${data.location.city}, ${data.location.country}`
              : "Farm Coordinates"
          );
        }
      })
      .catch((err) => {
        if (isTransportFailure(err)) {
          applyOfflineWeatherFallback(err instanceof Error ? err.message : undefined);
        } else {
          setErrorMsg(err instanceof Error ? err.message : "Weather unavailable");
        }
      })
      .finally(() => setLoading(false));
  };

  const loadWeatherByCity = (city: string, customLabel?: string) => {
    if (!city.trim()) return;
    lastQueryRef.current = { city: city.trim(), label: customLabel };
    setLoading(true);
    setErrorMsg(null);
    setOfflineUnavailableReason(null);
    setUpstreamDetailMsg(null);
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      applyOfflineWeatherFallback();
      setLoading(false);
      return;
    }
    fetchAgroWeather({ city: city.trim() })
      .then((data) => {
        if (data.field_offline_mode || data.is_fallback) {
          applyOfflineWeatherFallback();
          return;
        }
        setWeatherData(data);
        setOfflineUnavailableReason(null);
        saveCachedWeather(data);
        setActiveLocationName(
          customLabel || `${data.location.city}, ${data.location.country}`
        );
      })
      .catch((err) => {
        if (isTransportFailure(err)) {
          applyOfflineWeatherFallback(err instanceof Error ? err.message : undefined);
        } else {
          setErrorMsg(err instanceof Error ? err.message : "Weather unavailable");
        }
      })
      .finally(() => setLoading(false));
  };

  const handleRetryFetch = () => {
    const last = lastQueryRef.current;
    if (last?.lat !== undefined && last?.lon !== undefined) {
      loadWeatherByCoords(last.lat, last.lon, last.label);
    } else if (last?.city) {
      loadWeatherByCity(last.city, last.label);
    } else {
      handleUseGps();
    }
  };

  const handleSelectLocation = (loc: LocationSearchResult) => {
    const label =
      loc.district && loc.district.toLowerCase() !== loc.name.toLowerCase()
        ? `${loc.name}, ${loc.district}, ${loc.state}`
        : `${loc.name}, ${loc.state}`;
    setCityInput(loc.name);

    if (loc.latitude !== null && loc.latitude !== undefined && loc.longitude !== null && loc.longitude !== undefined) {
      loadWeatherByCoords(loc.latitude, loc.longitude, label);
    } else {
      loadWeatherByCity(loc.district || loc.name, label);
    }
  };

  const handleUseGps = () => {
    if (!navigator.geolocation) {
      setErrorMsg("Geolocation is not supported by your browser.");
      return;
    }
    setLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        loadWeatherByCoords(pos.coords.latitude, pos.coords.longitude);
      },
      () => {
        setErrorMsg(t.locationDenied);
        setLoading(false);
      },
      { timeout: 8000 }
    );
  };

  useEffect(() => {
    if (initialData) return;

    let isMounted = true;
    const fetchDefault = async () => {
      try {
        if (navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              if (isMounted) loadWeatherByCoords(pos.coords.latitude, pos.coords.longitude);
            },
            () => {
              if (isMounted) loadWeatherByCity("Ludhiana");
            },
            { timeout: 5000 }
          );
        } else {
          if (isMounted) loadWeatherByCity("Ludhiana");
        }
      } catch {
        if (isMounted) loadWeatherByCity("Ludhiana");
      }
    };

    void fetchDefault();
    return () => {
      isMounted = false;
    };
  }, [initialData]);

  const getFungalBadge = (risk?: string) => {
    const r = (risk || "Low").toLowerCase();
    switch (r) {
      case "critical":
      case "high":
        return {
          bg: "bg-rose-100 text-rose-900 ring-1 ring-rose-400",
          icon: ShieldAlert,
        };
      case "moderate":
        return {
          bg: "bg-amber-100 text-amber-900 ring-1 ring-amber-400",
          icon: AlertTriangle,
        };
      default:
        return {
          bg: "bg-emerald-100 text-emerald-900 ring-1 ring-emerald-400",
          icon: CheckCircle2,
        };
    }
  };

  return (
    <div className="w-full space-y-5">
      {/* Search & Location Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="w-full sm:max-w-md">
          <LocationCombobox
            lang={lang}
            label={
              lang === "hi"
                ? "खेत का शहर, गाँव, ज़िला या पिन कोड चुनें"
                : "Search Village, City, District, or PIN"
            }
            value={cityInput}
            placeholder={t.searchCity}
            onFreeTextChange={(txt) => setCityInput(txt)}
            onSelectLocation={handleSelectLocation}
            onSubmitFreeText={(txt) => loadWeatherByCity(txt)}
          />
        </div>

        <button
          type="button"
          onClick={handleUseGps}
          disabled={loading}
          className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-xs font-semibold text-stone-700 transition-colors hover:bg-stone-50 active:scale-95 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:opacity-50 shadow-2xs cursor-pointer shrink-0"
        >
          <MapPin className="h-4 w-4 text-emerald-800" />
          <span>{t.useMyLocation}</span>
        </button>
      </div>

      {/* Saved / Historical Live Weather Banner when showing cached telemetry */}
      {weatherData?.field_offline_mode && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          <div className="flex items-start gap-2.5">
            <Clock className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <strong className="font-bold block text-amber-950">{t.fieldOfflineMode}</strong>
              <span className="text-amber-800">
                {weatherData.cached_at
                  ? lang === "hi"
                    ? `${activeLocationName} के लिए ${new Date(weatherData.cached_at).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })} पर रिकॉर्ड किया गया पुराना लाइव डेटा दिखाया जा रहा है। ताज़ा मौसम के लिए इंटरनेट से जुड़ें।`
                    : `Showing previously recorded live weather for ${activeLocationName} from ${new Date(weatherData.cached_at).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}. Reconnect to refresh live conditions.`
                  : weatherData.source || (lang === "hi" ? "अंतिम सहेजा गया लाइव मौसम डेटा।" : "Showing last recorded live telemetry.")}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={handleRetryFetch}
            disabled={loading}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-800 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-amber-900 transition active:scale-95 disabled:opacity-50 shrink-0 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{lang === "hi" ? "ताज़ा मौसम जांचें" : "Refresh Live"}</span>
          </button>
        </div>
      )}

      {/* Honest Empty State when Offline/Unavailable and no prior real telemetry is cached */}
      {!loading && !weatherData && offlineUnavailableReason && (
        <div className="flex flex-col items-center justify-center gap-3 rounded-3xl border border-amber-200 bg-amber-50/70 p-8 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
            <WifiOff className="h-6 w-6" />
          </div>
          <h3 className="text-base font-bold text-stone-900">
            {offlineUnavailableReason === "offline"
              ? lang === "hi"
                ? "ताज़ा मौसम देखने के लिए इंटरनेट से जुड़ें"
                : "Connect to the Internet for Live Field Weather"
              : lang === "hi"
              ? "मौसम सर्वर से अभी संपर्क नहीं हो पा रहा है"
              : "Live Weather Server Temporarily Unavailable"}
          </h3>
          <p className="max-w-md text-xs leading-relaxed text-stone-600">
            {offlineUnavailableReason === "offline"
              ? lang === "hi"
                ? "गलत या अनुमानित मौसम दिखाने से बचने के लिए CropDoc कोई नकली डेटा नहीं दिखाता। एक बार इंटरनेट पर लाइव मौसम लोड होने के बाद वह पुराने समय के साथ यहाँ ऑफ़लाइन भी सुरक्षित रहेगा।"
                : "To avoid showing inaccurate or hardcoded numbers, CropDoc only displays real recorded OpenWeather telemetry. Load live weather once while connected to save it with its timestamp for offline review."
              : lang === "hi"
              ? "ओपनवेदर सर्वर से अभी ताज़ा डेटा प्राप्त नहीं हुआ और इस डिवाइस में कोई पुराना रिकॉर्ड सहेजा नहीं गया है। कृपया थोड़ी देर बाद पुनः प्रयास करें।"
              : "Could not reach live weather servers right now, and no prior recorded telemetry is saved on this device. Please retry shortly."}
          </p>
          {upstreamDetailMsg && (
            <p className="max-w-md rounded-lg bg-amber-100/80 px-2.5 py-1 text-[11px] font-mono text-amber-900">
              {upstreamDetailMsg}
            </p>
          )}
          <button
            type="button"
            onClick={handleRetryFetch}
            disabled={loading}
            className="mt-1 inline-flex items-center gap-2 rounded-xl bg-emerald-800 px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-900 transition active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{lang === "hi" ? "पुनः प्रयास करें" : "Retry Live Weather"}</span>
          </button>
        </div>
      )}

      {/* Error Notice */}
      {errorMsg && (
        <div
          role="alert"
          className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 sm:text-sm"
        >
          <AlertTriangle className="h-5 w-5 flex-shrink-0 text-amber-700" />
          <div className="space-y-0.5">
            <p className="font-semibold text-amber-950">Weather Notice:</p>
            <p>{errorMsg}</p>
          </div>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && (
        <div className="flex h-64 w-full flex-col items-center justify-center gap-3 rounded-3xl border border-stone-200 bg-white p-8 shadow-xs">
          <Loader2 className="h-7 w-7 animate-spin text-emerald-800" />
          <p className="text-sm font-medium text-stone-600">{t.fetchingWeather}</p>
        </div>
      )}

      {/* Weather Dashboard Card */}
      {!loading && weatherData && (
        <div className="space-y-4">
          {/* Main Weather Card */}
          <div className="overflow-hidden rounded-3xl border border-stone-200 bg-white p-5 sm:p-7 shadow-sm">
            <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="flex items-center gap-2 text-xs font-medium text-stone-500">
                  <MapPin className="h-3.5 w-3.5 text-emerald-800" />
                  <span>{activeLocationName}</span>
                </div>

                <div className="mt-2 flex items-baseline gap-3">
                  <span className="text-4xl font-extrabold tracking-tight text-stone-900 sm:text-5xl">
                    {Math.round(weatherData.weather.temperature_c)}°C
                  </span>
                  <span className="text-sm text-stone-500 font-medium">
                    Feels like {Math.round(weatherData.weather.feels_like_c)}°C
                  </span>
                </div>

                <p className="mt-1 text-sm font-semibold capitalize text-emerald-800">
                  {lang === "hi" && weatherData.weather.condition_hi
                    ? weatherData.weather.condition_hi
                    : weatherData.weather.description || weatherData.weather.condition}
                </p>
              </div>

              {/* Weather Graphic / Icon */}
              <div className="flex items-center gap-3">
                <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-stone-100 text-stone-700">
                  <CloudSun className="h-8 w-8 text-emerald-800" />
                </div>
              </div>
            </div>

            {/* Meteorological Grid */}
            <div className="mt-6 grid grid-cols-2 gap-3 border-t border-stone-100 pt-5 sm:grid-cols-4">
              <div className="rounded-2xl border border-stone-100 bg-stone-50/80 p-3 text-center">
                <Droplets className="mx-auto h-4 w-4 text-emerald-800 mb-1" />
                <span className="text-[11px] text-stone-500 uppercase block font-semibold">
                  {t.humidity}
                </span>
                <span className="text-base font-bold text-stone-900">
                  {weatherData.weather.humidity_percent}%
                </span>
              </div>

              <div className="rounded-2xl border border-stone-100 bg-stone-50/80 p-3 text-center">
                <Wind className="mx-auto h-4 w-4 text-emerald-800 mb-1" />
                <span className="text-[11px] text-stone-500 uppercase block font-semibold">
                  {t.windSpeed}
                </span>
                <span className="text-base font-bold text-stone-900">
                  {weatherData.weather.wind_speed_kmh} km/h
                </span>
              </div>

              <div className="rounded-2xl border border-stone-100 bg-stone-50/80 p-3 text-center">
                <CloudRain className="mx-auto h-4 w-4 text-emerald-800 mb-1" />
                <span className="text-[11px] text-stone-500 uppercase block font-semibold">
                  {t.rainfall}
                </span>
                <span className="text-base font-bold text-stone-900">
                  {weatherData.weather.rain_1h_mm} mm
                </span>
              </div>

              <div className="rounded-2xl border border-stone-100 bg-stone-50/80 p-3 text-center">
                <Thermometer className="mx-auto h-4 w-4 text-emerald-800 mb-1" />
                <span className="text-[11px] text-stone-500 uppercase block font-semibold">
                  Atmospheric
                </span>
                <span className="text-base font-bold text-stone-900">
                  {weatherData.weather.pressure_hpa} hPa
                </span>
              </div>
            </div>
          </div>

          {/* Spraying Window & Agro-Risk Cards */}
          {agroAdvisory && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {/* Spraying Window Box */}
              <div
                className={`overflow-hidden rounded-3xl border p-5 shadow-xs ${
                  agroAdvisory.is_spraying_favorable
                    ? "border-emerald-300 bg-emerald-50/90"
                    : "border-amber-300 bg-amber-50/90"
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5">
                    {agroAdvisory.is_spraying_favorable ? (
                      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-200 text-emerald-900">
                        <CheckCircle2 className="h-5 w-5" />
                      </div>
                    ) : (
                      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-200 text-amber-900">
                        <AlertTriangle className="h-5 w-5" />
                      </div>
                    )}
                    <div>
                      <h4 className="text-sm font-bold text-stone-900">
                        {t.sprayingWindow}
                      </h4>
                      <span
                        className={`text-xs font-black ${
                          agroAdvisory.is_spraying_favorable
                            ? "text-emerald-800"
                            : "text-amber-800"
                        }`}
                      >
                        {agroAdvisory.is_spraying_favorable
                          ? t.safeToSpray
                          : t.dangerToSpray}
                      </span>
                    </div>
                  </div>

                  {agroAdvisory.recommended_hours && (
                    <span className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-bold text-stone-700 border border-stone-200 flex items-center gap-1">
                      <Clock className="w-3 h-3 text-emerald-700" />
                      <span>{agroAdvisory.recommended_hours}</span>
                    </span>
                  )}
                </div>

                <p className="mt-3 text-xs leading-relaxed text-stone-800 sm:text-sm font-medium">
                  {lang === "hi" && agroAdvisory.spraying_advisory_hi
                    ? agroAdvisory.spraying_advisory_hi
                    : agroAdvisory.spraying_advisory}
                </p>
              </div>

              {/* Fungal Outbreak Risk Box */}
              <div className="overflow-hidden rounded-3xl border border-stone-200 bg-white p-5 shadow-xs">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="h-4.5 w-4.5 text-stone-600" />
                    <h4 className="text-sm font-bold text-stone-900">{t.weatherRisk}</h4>
                  </div>
                  <span
                    className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                      getFungalBadge(agroAdvisory.fungal_outbreak_risk).bg
                    }`}
                  >
                    {agroAdvisory.fungal_outbreak_risk}
                  </span>
                </div>

                <ul className="mt-3 space-y-1.5 text-xs leading-relaxed text-stone-700">
                  {(lang === "hi" && agroAdvisory.risk_factors_hi?.length
                    ? agroAdvisory.risk_factors_hi
                    : agroAdvisory.risk_factors || []
                  ).map((factor, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span className="text-stone-400 font-bold">•</span>
                      <span>{factor}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
