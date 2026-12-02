"use client";

import React, { useState, useEffect, useId } from "react";
import {
  TrendingUp,
  TrendingDown,
  Minus,
  MapPin,
  Store,
  Loader2,
  Search,
  ShieldAlert,
  LocateFixed,
  Info,
  WifiOff,
  RefreshCw,
} from "lucide-react";
import {
  Language,
  MandiPriceRecord,
  MandiMetaResponse,
  LocationSearchResult,
} from "@/types";
import { translations } from "@/lib/i18n";
import {
  fetchMandiMetadata,
  fetchMandiPrices,
  fetchNearestMandiRegion,
} from "@/lib/api";
import { ALL_INDIAN_STATES } from "@/lib/indiaRegions";
import {
  getGuestFarmPreferences,
  getCustomCrops,
  saveCustomCrop,
} from "@/lib/storage";
import { LocationCombobox } from "./LocationCombobox";
import { CropCombobox } from "./CropCombobox";

interface MandiTrackerProps {
  lang: Language;
}

export function MandiTracker({ lang }: MandiTrackerProps) {
  const t = translations[lang];
  const stateSelectId = useId();

  const [metadata, setMetadata] = useState<MandiMetaResponse | null>(null);
  const [selectedState, setSelectedState] = useState<string>("All");
  const [selectedDistrict, setSelectedDistrict] = useState<string>("All");
  const [selectedLocationLabel, setSelectedLocationLabel] = useState<string>("");
  const [selectedCrop, setSelectedCrop] = useState<string>("All");
  const [customCrops, setCustomCrops] = useState<string[]>([]);

  const [prices, setPrices] = useState<MandiPriceRecord[]>([]);
  const [isFallback, setIsFallback] = useState<boolean>(false);
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);
  const [upstreamDetail, setUpstreamDetail] = useState<string | null>(null);
  const [arrivalDate, setArrivalDate] = useState<string | null>(null);
  const [broadenedToState, setBroadenedToState] = useState<boolean>(false);
  const [dataSource, setDataSource] = useState<string>("");
  const [gpsLocationLabel, setGpsLocationLabel] = useState<string | null>(null);
  const [isLocating, setIsLocating] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isBrowserOffline, setIsBrowserOffline] = useState<boolean>(false);
  const [refreshNonce, setRefreshNonce] = useState<number>(0);

  const detectNearestStateFromGps = React.useCallback(() => {
    if (typeof window === "undefined" || !navigator.geolocation) {
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const nearest = await fetchNearestMandiRegion(
            pos.coords.latitude,
            pos.coords.longitude
          );
          setSelectedState(nearest.state);
          setSelectedDistrict("All");
          setSelectedLocationLabel("");
          setGpsLocationLabel(
            nearest.distance_km > 0
              ? `${nearest.state} (~${Math.round(nearest.distance_km)} km)`
              : nearest.district
                ? `${nearest.state} (${nearest.district})`
                : nearest.state
          );
        } catch {
          // Ignore GPS reverse lookup errors cleanly
        } finally {
          setIsLocating(false);
        }
      },
      () => {
        setIsLocating(false);
      },
      { timeout: 5000 }
    );
  }, []);

  const handleLocateClick = () => {
    if (typeof window === "undefined" || !navigator.geolocation) return;
    setIsLocating(true);
    detectNearestStateFromGps();
  };

  // Load Metadata, saved custom crops, and apply GPS / saved farm state
  useEffect(() => {
    async function loadMeta() {
      const prefs = getGuestFarmPreferences();
      if (prefs?.preferred_crops?.length) {
        for (const c of prefs.preferred_crops) {
          saveCustomCrop(c);
        }
      }
      setCustomCrops(getCustomCrops());

      try {
        const meta = await fetchMandiMetadata();
        setMetadata(meta);
        if (prefs?.state && meta.states.includes(prefs.state)) {
          setSelectedState(prefs.state);
        }
      } catch (err: unknown) {
        console.warn("Failed loading Mandi metadata:", err);
      }
    }
    void loadMeta();
    detectNearestStateFromGps();
  }, [detectNearestStateFromGps]);

  // Track browser connectivity so going online refreshes live rates automatically
  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncNetworkState = () => {
      const offline = !navigator.onLine;
      setIsBrowserOffline(offline);
      if (!offline) {
        setRefreshNonce((n) => n + 1);
      }
    };
    window.addEventListener("online", syncNetworkState);
    window.addEventListener("offline", syncNetworkState);
    return () => {
      window.removeEventListener("online", syncNetworkState);
      window.removeEventListener("offline", syncNetworkState);
    };
  }, []);

  // Fetch prices on filter changes (with AbortController to eliminate stale response races)
  useEffect(() => {
    const controller = new AbortController();
    let isCurrent = true;

    async function loadPrices() {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setIsBrowserOffline(true);
        setPrices([]);
        setIsFallback(true);
        setFallbackReason("browser_offline");
        setUpstreamDetail(null);
        setErrorMsg(null);
        setIsLoading(false);
        return;
      }

      setIsLoading(true);
      setErrorMsg(null);
      setUpstreamDetail(null);
      setIsBrowserOffline(false);
      try {
        const data = await fetchMandiPrices(
          {
            state: selectedState,
            district: selectedDistrict,
            crop: selectedCrop,
          },
          controller.signal
        );
        if (!isCurrent) return;
        setPrices(data.prices || []);
        setIsFallback(data.is_fallback ?? false);
        setFallbackReason(data.fallback_reason || null);
        setUpstreamDetail(data.upstream_detail || null);
        setArrivalDate(data.arrival_date || null);
        setBroadenedToState(Boolean(data.broadened_to_state));
        setDataSource(data.source || "");
      } catch (err: unknown) {
        if (!isCurrent || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
        setPrices([]);
        setIsFallback(true);
        setFallbackReason("network_error");
        const message =
          err instanceof Error ? err.message : "Failed to retrieve Mandi prices";
        setErrorMsg(message);
      } finally {
        if (isCurrent) {
          setIsLoading(false);
        }
      }
    }
    void loadPrices();

    return () => {
      isCurrent = false;
      controller.abort();
    };
  }, [selectedState, selectedDistrict, selectedCrop, refreshNonce]);

  // Handle State Change -> Reset District
  const handleStateChange = (state: string) => {
    setSelectedState(state);
    setSelectedDistrict("All");
    setSelectedLocationLabel("");
    if (state === "All") {
      setGpsLocationLabel(null);
    }
  };

  const handleSelectLocation = (loc: LocationSearchResult) => {
    if (loc.state) {
      setSelectedState(loc.state);
    }
    const targetDistrict = loc.district || loc.name;
    setSelectedDistrict(targetDistrict);
    setSelectedLocationLabel(
      loc.name && loc.name.toLowerCase() !== targetDistrict.toLowerCase()
        ? `${loc.name} (${targetDistrict})`
        : targetDistrict
    );
  };

  const handleSelectCrop = (cropName: string, isCustom: boolean) => {
    if (isCustom) {
      const updated = saveCustomCrop(cropName);
      setCustomCrops(updated);
    }
    setSelectedCrop(cropName);
  };

  const availableDistricts =
    selectedState !== "All" && metadata?.districts_by_state[selectedState]
      ? metadata.districts_by_state[selectedState]
      : [];

  return (
    <div className="w-full space-y-6">
      {/* Header Banner */}
      <div className="rounded-3xl border border-stone-200 bg-white p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-stone-200 pb-5">
          <div className="flex items-center gap-3">
            <div className="p-3 rounded-2xl bg-emerald-100 text-emerald-800 border border-emerald-200 shrink-0">
              <Store className="w-7 h-7" />
            </div>
            <div>
              <h2 className="text-xl sm:text-2xl font-black text-stone-900 tracking-tight">
                {t.mandiHeading}
              </h2>
              <p className="text-xs sm:text-sm text-stone-600 mt-0.5">
                {t.mandiSubtitle}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              onClick={handleLocateClick}
              disabled={isLocating}
              className="flex min-h-[38px] items-center gap-1.5 rounded-xl border border-stone-200 bg-stone-50 hover:bg-stone-100 active:bg-stone-200 focus-visible:outline-2 focus-visible:outline-emerald-600 px-3 py-1.5 text-xs font-semibold text-stone-700 transition-colors cursor-pointer disabled:opacity-50"
            >
              <LocateFixed
                className={`w-3.5 h-3.5 text-emerald-700 ${isLocating ? "animate-spin" : ""}`}
              />
              <span>
                {gpsLocationLabel
                  ? `${lang === "hi" ? "नज़दीकी" : "Near"}: ${gpsLocationLabel}`
                  : lang === "hi"
                    ? "मेरा स्थान (GPS)"
                    : "Near Me (GPS)"}
              </span>
            </button>

            <div
              title={dataSource || undefined}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-bold ${
                isLoading && prices.length === 0
                  ? "bg-stone-50 border-stone-200 text-stone-600"
                  : isBrowserOffline || errorMsg || isFallback
                    ? "bg-amber-50 border-amber-200 text-amber-900"
                    : "bg-emerald-50 border-emerald-200 text-emerald-900"
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  isLoading && prices.length === 0
                    ? "bg-stone-400 animate-pulse"
                    : isBrowserOffline || errorMsg || isFallback
                      ? "bg-amber-500"
                      : "bg-emerald-600 animate-ping"
                }`}
              />
              <span>
                {isLoading && prices.length === 0
                  ? lang === "hi"
                    ? "लाइव डेटा जांचा जा रहा है..."
                    : "Checking Live Feed..."
                  : isBrowserOffline || errorMsg || fallbackReason === "browser_offline" || fallbackReason === "network_error"
                    ? lang === "hi"
                      ? "इंटरनेट आवश्यक है"
                      : "Internet Required"
                    : isFallback && fallbackReason === "api_key_not_configured"
                      ? lang === "hi"
                        ? "सर्वर API कुंजी आवश्यक"
                        : "Server Setup Needed"
                      : isFallback
                        ? lang === "hi"
                          ? "Agmarknet सर्वर व्यस्त"
                          : "Agmarknet Unavailable"
                        : arrivalDate
                          ? lang === "hi"
                            ? `लाइव Agmarknet (${arrivalDate})`
                            : `Live Agmarknet (${arrivalDate})`
                          : lang === "hi"
                            ? "लाइव Agmarknet OGD"
                            : "Live Agmarknet OGD"}
              </span>
            </div>
          </div>
        </div>

        {/* Filter Bar: State + Fast District/Village Search + Searchable/Custom Crop */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-5">
          {/* State Selector */}
          <div>
            <label
              htmlFor={stateSelectId}
              className="block text-xs font-bold text-stone-700 mb-1.5"
            >
              {t.selectState}
            </label>
            <select
              id={stateSelectId}
              value={selectedState}
              onChange={(e) => handleStateChange(e.target.value)}
              className="w-full min-h-[44px] rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-base sm:text-sm font-medium text-stone-800 shadow-2xs focus:border-emerald-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 cursor-pointer"
            >
              <option value="All">
                {lang === "hi" ? "सभी राज्य (All States)" : "All States"}
              </option>
              {(metadata?.states?.length ? metadata.states : ALL_INDIAN_STATES).map(
                (st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                )
              )}
            </select>
          </div>

          {/* District / City / Village / PIN Typeahead */}
          <LocationCombobox
            lang={lang}
            label={
              lang === "hi"
                ? "ज़िला / शहर / गाँव / पिन कोड"
                : "District / City / Village / PIN"
            }
            value={selectedLocationLabel || selectedDistrict}
            stateFilter={selectedState}
            fallbackDistricts={availableDistricts}
            allowAllOption={true}
            allOptionLabel={
              lang === "hi" ? "सभी ज़िले (All Districts)" : "All Districts"
            }
            placeholder={
              lang === "hi"
                ? "ज़िला, गाँव या पिन टाइप करें..."
                : "Type district, village, or PIN..."
            }
            onSelectLocation={handleSelectLocation}
            onClearToAll={() => {
              setSelectedDistrict("All");
              setSelectedLocationLabel("");
            }}
          />

          {/* Searchable + Custom Crop Combobox */}
          <CropCombobox
            lang={lang}
            label={t.selectCrop}
            mode="filter"
            value={selectedCrop}
            catalog={metadata?.crop_catalog}
            customCrops={customCrops}
            placeholder={
              lang === "hi"
                ? "फसल खोजें या नई लिखें..."
                : "Type crop or add custom..."
            }
            onSelectCrop={handleSelectCrop}
            onClearToAll={() => setSelectedCrop("All")}
          />
        </div>

        {/* Helpful Broadened Notice */}
        {!isLoading && !isFallback && broadenedToState && selectedDistrict !== "All" && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900">
            <Info className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            <span>
              {lang === "hi"
                ? `${selectedDistrict} में अभी इस फसल की सीधी आवक रिपोर्ट नहीं है — पूरे ${selectedState} की लाइव मंडियां दिखाई जा रही हैं।`
                : `No direct arrivals reported in ${selectedDistrict} for this filter right now — showing live ${selectedState} APMC mandis instead.`}
            </span>
          </div>
        )}
      </div>

      {/* Loading State */}
      {isLoading && (
        <div className="flex flex-col items-center justify-center py-12 rounded-3xl bg-white border border-stone-200">
          <Loader2 className="w-8 h-8 animate-spin text-emerald-700 mb-2" />
          <p className="text-sm font-bold text-stone-700">
            {lang === "hi"
              ? "APMC मंडी भाव लोड हो रहे हैं..."
              : "Loading APMC Mandi rates..."}
          </p>
        </div>
      )}

      {/* Offline / Live Feed Unavailable State (no hardcoded fallback rates shown) */}
      {!isLoading && (isBrowserOffline || errorMsg || isFallback) && (
        <div
          role="alert"
          className="p-8 sm:p-10 text-center rounded-3xl bg-white border border-amber-200 shadow-xs space-y-3"
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 border border-amber-200 text-amber-700">
            {fallbackReason === "api_key_not_configured" || fallbackReason === "upstream_unavailable" ? (
              <ShieldAlert className="w-6 h-6" />
            ) : (
              <WifiOff className="w-6 h-6" />
            )}
          </div>
          <h3 className="text-base font-bold text-stone-900">
            {fallbackReason === "api_key_not_configured"
              ? lang === "hi"
                ? "लाइव Agmarknet मंडी सेवा कॉन्फ़िगर नहीं है"
                : "Live Agmarknet Feed Not Configured on Server"
              : fallbackReason === "upstream_unavailable"
                ? lang === "hi"
                  ? "सरकारी Agmarknet (data.gov.in) सर्वर से अभी उत्तर नहीं मिला"
                  : "Agmarknet (data.gov.in) Server Temporarily Slow or Unavailable"
                : lang === "hi"
                  ? "लाइव मंडी भाव देखने के लिए इंटरनेट से जुड़ें"
                  : "Connect to the Internet to Access Live APMC Mandi Prices"}
          </h3>
          <p className="mx-auto max-w-md text-xs sm:text-sm text-stone-600 leading-relaxed">
            {fallbackReason === "api_key_not_configured"
              ? lang === "hi"
                ? "गलत या पुराने भाव न दिखें इसलिए नकली डेटा हटा दिया गया है। बैकएंड सर्वर पर DATA_GOV_IN_API_KEY सेट करें।"
                : "Hardcoded prices are disabled to avoid showing inaccurate rates. Configure DATA_GOV_IN_API_KEY on the backend service to enable live Agmarknet rates."
              : fallbackReason === "upstream_unavailable"
                ? lang === "hi"
                  ? "आपका इंटरनेट जुड़ा है, लेकिन सरकारी Agmarknet API ने समय पर उत्तर नहीं दिया। नकली भाव नहीं दिखाए जा रहे—कृपया कुछ सेकंड बाद पुनः प्रयास करें।"
                  : "Your device is online, but the government Agmarknet API did not respond in time. To avoid showing wrong rates, no fallback prices are shown—please retry in a moment."
                : lang === "hi"
                  ? "गलत या पुराने भाव से बचने के लिए हम केवल वास्तविक Agmarknet डेटा दिखाते हैं। कृपया इंटरनेट चालू करें और पुनः प्रयास करें।"
                  : "To avoid showing inaccurate or outdated rates, CropDoc only displays real Agmarknet market data. Please check your internet connection and retry."}
          </p>
          {(upstreamDetail || (errorMsg && fallbackReason === "network_error")) && (
            <p className="text-[11px] text-stone-500 font-mono">
              {upstreamDetail || errorMsg}
            </p>
          )}
          <button
            type="button"
            onClick={() => setRefreshNonce((n) => n + 1)}
            className="mt-2 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 px-5 py-2.5 text-xs font-bold text-white shadow-xs transition-colors cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            <span>{lang === "hi" ? "पुनः प्रयास करें" : "Retry Live Fetch"}</span>
          </button>
        </div>
      )}

      {/* Mandi Cards List */}
      {!isLoading && !isBrowserOffline && !errorMsg && !isFallback && prices.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {prices.map((item) => (
            <div
              key={item.id}
              className="overflow-hidden rounded-3xl border border-stone-200 bg-white p-5 shadow-xs hover:border-emerald-400 transition-all hover:shadow-md"
            >
              {/* Card Header: Crop & Market */}
              <div className="flex items-start justify-between gap-3 border-b border-stone-100 pb-3.5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-lg bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-900">
                      {lang === "hi" ? item.crop_hi : item.crop}
                    </span>
                    <span className="text-xs text-stone-500 font-medium">
                      {item.variety}
                    </span>
                  </div>
                  <h3 className="text-base font-bold text-stone-900 mt-1 flex items-center gap-1.5">
                    <MapPin className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span className="truncate">{item.market}</span>
                  </h3>
                  <p className="text-xs text-stone-500 ml-5">
                    {lang === "hi"
                      ? `${item.district_hi}, ${item.state_hi}`
                      : `${item.district}, ${item.state}`}
                  </p>
                </div>

                {/* Trend Badge */}
                <div
                  className={`px-2.5 py-1 rounded-xl text-xs font-bold flex items-center gap-1 shrink-0 ${
                    item.trend === "up"
                      ? "bg-emerald-100 text-emerald-900 border border-emerald-300"
                      : item.trend === "down"
                        ? "bg-rose-100 text-rose-900 border border-rose-300"
                        : "bg-slate-100 text-slate-800 border border-slate-300"
                  }`}
                >
                  {item.trend === "up" ? (
                    <>
                      <TrendingUp className="w-3.5 h-3.5 text-emerald-700" />
                      <span>+{item.trend_pct}%</span>
                    </>
                  ) : item.trend === "down" ? (
                    <>
                      <TrendingDown className="w-3.5 h-3.5 text-rose-700" />
                      <span>{item.trend_pct}%</span>
                    </>
                  ) : (
                    <>
                      <Minus className="w-3.5 h-3.5 text-slate-600" />
                      <span>{lang === "hi" ? "स्थिर" : "Stable"}</span>
                    </>
                  )}
                </div>
              </div>

              {/* Price Hero Section */}
              <div className="py-4 flex items-baseline justify-between border-b border-stone-100">
                <div>
                  <span className="text-xs text-stone-500 font-medium block">
                    {t.modalPrice}
                  </span>
                  <div className="flex items-baseline gap-1 mt-0.5">
                    <span className="text-2xl sm:text-3xl font-black text-stone-900 tracking-tight">
                      ₹{item.modal_price.toLocaleString("en-IN")}
                    </span>
                    <span className="text-xs text-stone-500 font-medium">
                      / {item.price_unit.split("/")[1] || "Qtl"}
                    </span>
                  </div>
                </div>

                <div className="text-right">
                  <span className="text-xs text-stone-500 font-medium block">
                    {t.priceRange}
                  </span>
                  <span className="text-sm font-bold text-stone-800 mt-0.5 block">
                    ₹{item.min_price} - ₹{item.max_price}
                  </span>
                </div>
              </div>

              {/* Secondary Details: Arrivals & MSP */}
              <div className="pt-3 grid grid-cols-2 gap-2 text-xs">
                <div className="bg-stone-50 p-2.5 rounded-xl border border-stone-200">
                  <span className="text-stone-500 block">{t.arrivals}</span>
                  <strong className="text-stone-800 font-bold mt-0.5 block">
                    {item.arrival_tonnes !== null && item.arrival_tonnes !== undefined
                      ? `${item.arrival_tonnes} Tonnes`
                      : item.last_updated || "Agmarknet"}
                  </strong>
                </div>

                <div className="bg-stone-50 p-2.5 rounded-xl border border-stone-200">
                  <span className="text-stone-500 block">Govt MSP Rate</span>
                  <strong className="text-stone-800 font-bold mt-0.5 block">
                    {item.msp_benchmark ? `₹${item.msp_benchmark} / Qtl` : "Open Market"}
                  </strong>
                </div>
              </div>

              {/* Nearby Mandis comparison tags */}
              {item.nearby_mandis && item.nearby_mandis.length > 0 && (
                <div className="mt-3 pt-3 border-t border-stone-100">
                  <span className="text-[11px] font-bold text-stone-500 block mb-1.5">
                    {t.nearbyMandis}:
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {item.nearby_mandis.map((nb, i) => (
                      <span
                        key={i}
                        className="rounded-lg bg-stone-100 px-2.5 py-1 text-[11px] font-medium text-stone-700 border border-stone-200 flex items-center gap-1"
                      >
                        <span>{nb.market}:</span>
                        <strong className="text-emerald-800">₹{nb.modal_price}</strong>
                        <span className="text-stone-400">({nb.distance_km}km)</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Empty State (online live check succeeded, genuinely 0 arrivals for filter) */}
      {!isLoading && !isBrowserOffline && !errorMsg && !isFallback && prices.length === 0 && (
        <div className="p-12 text-center rounded-3xl bg-white border border-stone-200">
          <Search className="w-10 h-10 text-stone-300 mx-auto mb-2" />
          <p className="text-base font-bold text-stone-800">
            {!isFallback && selectedCrop !== "All"
              ? lang === "hi"
                ? `${selectedState === "All" ? "भारत" : selectedState} में अभी "${selectedCrop}" की कोई लाइव आवक दर्ज नहीं है।`
                : `No live Agmarknet arrivals reported right now for "${selectedCrop}"${selectedState !== "All" ? ` in ${selectedState}` : ""}.`
              : t.noMandiResults}
          </p>
          <p className="text-xs text-stone-500 mt-1">
            {lang === "hi"
              ? "कृपया 'सभी राज्य' चुनें या दूसरी फसल फ़िल्टर करके देखें।"
              : "Try selecting 'All States' or searching another crop."}
          </p>
          {(selectedState !== "All" ||
            selectedDistrict !== "All" ||
            selectedCrop !== "All") && (
            <button
              type="button"
              onClick={() => {
                setSelectedState("All");
                setSelectedDistrict("All");
                setSelectedLocationLabel("");
                setSelectedCrop("All");
                setGpsLocationLabel(null);
              }}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition-colors cursor-pointer"
            >
              {lang === "hi" ? "सभी राज्य और फसलें दिखाएं" : "Reset All Filters"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
