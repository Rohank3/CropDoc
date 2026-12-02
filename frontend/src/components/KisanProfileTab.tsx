"use client";

import React, { useState, useEffect, useCallback, useRef, useMemo, useId } from "react";
import {
  User,
  ShieldCheck,
  Cloud,
  CheckCircle2,
  RefreshCw,
  LogOut,
  MapPin,
  Sprout,
  AlertCircle,
  HardDrive,
  LocateFixed,
  Loader2
} from "lucide-react";
import { Language, KisanProfile, SyncStatus, SavedScan, LocationSearchResult, CropOption } from "@/types";
import { translations } from "@/lib/i18n";
import {
  signInWithGoogle,
  signOut,
  fetchKisanProfile,
  saveKisanProfile,
  syncScansWithCloud
} from "@/lib/syncService";
import { isSupabaseConfigured, getSupabaseClient } from "@/lib/supabase";
import {
  getSavedScansFromIndexedDB,
  getGuestFarmPreferences,
  saveGuestFarmPreferences,
  getCustomCrops,
  saveCustomCrop,
} from "@/lib/storage";
import { fetchMandiMetadata, fetchNearestMandiRegion } from "@/lib/api";
import { ALL_INDIAN_STATES } from "@/lib/indiaRegions";
import { LocationCombobox } from "./LocationCombobox";
import { CropCombobox } from "./CropCombobox";

interface KisanProfileTabProps {
  lang: Language;
  onScansSynced?: (scans: SavedScan[]) => void;
  onProfileUpdated?: (profile: KisanProfile) => void;
}

const COMMON_CROPS = [
  { en: "Wheat", hi: "गेहूँ" },
  { en: "Paddy / Rice", hi: "धान / चावल" },
  { en: "Cotton", hi: "कपास" },
  { en: "Sugarcane", hi: "गन्ना" },
  { en: "Mustard", hi: "सरसों" },
  { en: "Chilli", hi: "मिर्च" },
  { en: "Onion", hi: "प्याज़" },
  { en: "Tomato", hi: "टमाटर" },
  { en: "Potato", hi: "आलू" },
  { en: "Maize (Corn)", hi: "मक्का" },
  { en: "Soybean", hi: "सोयाबीन" },
  { en: "Apple", hi: "सेब" }
];

export function KisanProfileTab({
  lang,
  onScansSynced,
  onProfileUpdated
}: KisanProfileTabProps) {
  const t = translations[lang];
  const [profile, setProfile] = useState<KisanProfile | null>(null);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("idle");
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncErrorCode, setSyncErrorCode] = useState<string | null>(null);
  const [syncIsEmpty, setSyncIsEmpty] = useState<boolean>(false);
  const [localScansCount, setLocalScansCount] = useState<number>(0);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Form states for profile personalization
  const stateSelectId = useId();
  const [selectedState, setSelectedState] = useState<string>("Punjab");
  const [district, setDistrict] = useState<string>("Ludhiana");
  const [village, setVillage] = useState<string>("");
  const [selectedCrops, setSelectedCrops] = useState<string[]>(["Wheat", "Paddy / Rice"]);
  const [customCrops, setCustomCrops] = useState<string[]>([]);
  const [cropCatalog, setCropCatalog] = useState<CropOption[] | undefined>(undefined);
  const [districtsByState, setDistrictsByState] = useState<Record<string, string[]>>({});
  const [isLocating, setIsLocating] = useState<boolean>(false);
  const [gpsLocationLabel, setGpsLocationLabel] = useState<string | null>(null);
  const [gpsErrorCode, setGpsErrorCode] = useState<"unsupported" | "denied" | "failed" | null>(null);
  const hasEditedLocationRef = useRef<boolean>(false);
  const hasExplicitSavedPrefsRef = useRef<boolean>(false);

  const allCropChips = useMemo(() => {
    const baseMap = new Map<string, { en: string; hi: string; isCustom?: boolean }>();
    for (const c of COMMON_CROPS) {
      baseMap.set(c.en.toLowerCase(), c);
    }
    for (const custom of [...customCrops, ...selectedCrops]) {
      const clean = custom.trim();
      if (clean && !baseMap.has(clean.toLowerCase())) {
        baseMap.set(clean.toLowerCase(), { en: clean, hi: clean, isCustom: true });
      }
    }
    return Array.from(baseMap.values());
  }, [customCrops, selectedCrops]);

  const stateOptions = useMemo(() => {
    if (!selectedState || ALL_INDIAN_STATES.includes(selectedState)) {
      return ALL_INDIAN_STATES;
    }
    return [selectedState, ...ALL_INDIAN_STATES];
  }, [selectedState]);

  const isConfigured = isSupabaseConfigured();
  const onScansSyncedRef = useRef(onScansSynced);
  const onProfileUpdatedRef = useRef(onProfileUpdated);

  useEffect(() => {
    onScansSyncedRef.current = onScansSynced;
    onProfileUpdatedRef.current = onProfileUpdated;
  }, [onScansSynced, onProfileUpdated]);

  const detectGpsLocation = useCallback((forceOverride: boolean) => {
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
          if (!forceOverride && (hasEditedLocationRef.current || hasExplicitSavedPrefsRef.current)) {
            return;
          }
          setSelectedState(nearest.state);
          setDistrict(nearest.district);
          setVillage("");
          setGpsLocationLabel(
            nearest.distance_km > 0
              ? `${nearest.state} (~${Math.round(nearest.distance_km)} km)`
              : nearest.district
                ? `${nearest.state} (${nearest.district})`
                : nearest.state
          );
          setGpsErrorCode(null);
        } catch {
          if (forceOverride) {
            setGpsErrorCode("failed");
          }
        } finally {
          setIsLocating(false);
        }
      },
      () => {
        if (forceOverride) {
          setGpsErrorCode("denied");
        }
        setIsLocating(false);
      },
      { timeout: 6000 }
    );
  }, []);

  const handleUseGpsClick = () => {
    if (typeof window === "undefined" || !navigator.geolocation) {
      setGpsErrorCode("unsupported");
      return;
    }
    hasEditedLocationRef.current = false;
    setGpsErrorCode(null);
    setIsLocating(true);
    detectGpsLocation(true);
  };

  const triggerAutoSync = useCallback(async () => {
    setSyncStatus("syncing");
    setSyncErrorCode(null);
    setSyncIsEmpty(false);
    setSyncMessage(lang === "hi" ? "स्कैन रिपोर्ट सिंक हो रही हैं..." : "Syncing scans with cloud...");
    const result = await syncScansWithCloud();
    setSyncStatus(result.status);
    setSyncErrorCode(result.errorCode || null);
    setSyncIsEmpty(Boolean(result.isEmpty));
    setSyncMessage(result.message || null);
    if (result.scans) {
      onScansSyncedRef.current?.(result.scans);
      setLocalScansCount(result.scans.length);
    }
  }, [lang]);

  // Load auth state, scan count, GPS default, metadata, and profile on mount
  useEffect(() => {
    let isMounted = true;

    void fetchMandiMetadata()
      .then((meta) => {
        if (!isMounted) return;
        if (meta.crop_catalog) setCropCatalog(meta.crop_catalog);
        if (meta.districts_by_state) setDistrictsByState(meta.districts_by_state);
      })
      .catch(() => {});

    void getSavedScansFromIndexedDB().then((scans) => {
      if (!isMounted) return;
      setCustomCrops(getCustomCrops());
      setLocalScansCount(scans.length);
      const guestPrefs = getGuestFarmPreferences();
      if (guestPrefs) {
        hasExplicitSavedPrefsRef.current = true;
        setSelectedState(guestPrefs.state || "Punjab");
        setDistrict(guestPrefs.district || "Ludhiana");
        setVillage(guestPrefs.village || "");
        setSelectedCrops(guestPrefs.preferred_crops || ["Wheat", "Paddy / Rice"]);
      } else {
        detectGpsLocation(false);
      }
    });

    async function checkAuth() {
      if (!isConfigured) {
        setIsLoadingAuth(false);
        return;
      }

      const supabase = getSupabaseClient();
      if (!supabase) {
        setIsLoadingAuth(false);
        return;
      }

      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user && isMounted) {
          const userProfile = await fetchKisanProfile();
          if (userProfile && isMounted) {
            setProfile(userProfile);
            const guestPrefs = getGuestFarmPreferences();
            const isDefaultPlaceholder =
              userProfile.state === "Punjab" &&
              userProfile.district === "Ludhiana" &&
              !userProfile.village;
            if (!guestPrefs && isDefaultPlaceholder) {
              setSelectedCrops(userProfile.preferred_crops || ["Wheat", "Paddy / Rice"]);
              onProfileUpdatedRef.current?.(userProfile);
            } else if (!hasEditedLocationRef.current) {
              hasExplicitSavedPrefsRef.current = true;
              setSelectedState(userProfile.state || "Punjab");
              setDistrict(userProfile.district || "Ludhiana");
              setVillage(userProfile.village || "");
              setSelectedCrops(userProfile.preferred_crops || ["Wheat", "Paddy / Rice"]);
              onProfileUpdatedRef.current?.(userProfile);
            }
          }
        }
      } catch (e) {
        console.error("Auth check failed:", e);
      } finally {
        if (isMounted) setIsLoadingAuth(false);
      }
    }

    checkAuth();

    // Listen for auth state changes (e.g. redirect from Google OAuth)
    const supabase = getSupabaseClient();
    const authListener = supabase?.auth.onAuthStateChange(async (event, session) => {
      if (session?.user && isMounted) {
        const updated = await fetchKisanProfile();
        if (updated && isMounted) {
          setProfile(updated);
          const guestPrefs = getGuestFarmPreferences();
          const isDefaultPlaceholder =
            updated.state === "Punjab" &&
            updated.district === "Ludhiana" &&
            !updated.village;
          if (!guestPrefs && isDefaultPlaceholder) {
            setSelectedCrops(updated.preferred_crops || ["Wheat", "Paddy / Rice"]);
          } else if (!hasEditedLocationRef.current) {
            hasExplicitSavedPrefsRef.current = true;
            setSelectedState(updated.state || "Punjab");
            setDistrict(updated.district || "Ludhiana");
            setVillage(updated.village || "");
            setSelectedCrops(updated.preferred_crops || ["Wheat", "Paddy / Rice"]);
          }
          onProfileUpdatedRef.current?.(updated);
          // Trigger automatic auto-merge of guest scans
          void triggerAutoSync();
        }
      } else if (event === "SIGNED_OUT" && isMounted) {
        setProfile(null);
      }
    });

    return () => {
      isMounted = false;
      authListener?.data?.subscription?.unsubscribe();
    };
  }, [isConfigured, triggerAutoSync, detectGpsLocation]);

  const handleGoogleLogin = async () => {
    setIsLoggingIn(true);
    setLoginError(null);
    const { error } = await signInWithGoogle();
    if (error) {
      setLoginError(error.message);
      setIsLoggingIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut();
    setProfile(null);
    setSyncStatus("idle");
    setSyncMessage(null);
  };

  const handleToggleCrop = (cropName: string) => {
    setSelectedCrops((prev) =>
      prev.includes(cropName) ? prev.filter((c) => c !== cropName) : [...prev, cropName]
    );
  };

  const handleAddCropFromCombobox = (cropName: string) => {
    const clean = cropName.trim();
    if (!clean) return;
    const isBuiltIn = COMMON_CROPS.some((c) => c.en.toLowerCase() === clean.toLowerCase());
    if (!isBuiltIn) {
      setCustomCrops(saveCustomCrop(clean));
    }
    setSelectedCrops((prev) =>
      prev.some((c) => c.toLowerCase() === clean.toLowerCase()) ? prev : [...prev, clean]
    );
  };

  const handleSelectProfileLocation = (loc: LocationSearchResult) => {
    hasEditedLocationRef.current = true;
    setGpsLocationLabel(null);
    setGpsErrorCode(null);
    if (loc.state) {
      setSelectedState(loc.state);
    }
    const targetDist = loc.district || loc.name;
    setDistrict(targetDist);
    setVillage(
      loc.name && loc.name.toLowerCase() !== targetDist.toLowerCase()
        ? loc.name
        : ""
    );
  };

  const handleSaveProfileForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingProfile(true);
    setSaveSuccess(false);
    setSaveError(null);

    const cleanDistrict = district.trim();
    const cleanVillage = village.trim();

    const updatedProfile: Partial<KisanProfile> = {
      state: selectedState,
      district: cleanDistrict,
      village: cleanVillage || undefined,
      preferred_crops: selectedCrops
    };

    if (profile) {
      const result = await saveKisanProfile(updatedProfile);
      if (result.ok) {
        hasExplicitSavedPrefsRef.current = true;
        saveGuestFarmPreferences({
          state: selectedState,
          district: cleanDistrict,
          village: cleanVillage || undefined,
          preferred_crops: selectedCrops,
        });
        const fresh = { ...profile, ...updatedProfile } as KisanProfile;
        setProfile(fresh);
        if (onProfileUpdated) onProfileUpdated(fresh);
        setSaveSuccess(true);
        setTimeout(() => setSaveSuccess(false), 3000);
      } else {
        setSaveError(
          result.error ||
            (lang === "hi"
              ? "प्रोफ़ाइल क्लाउड पर सहेजी नहीं जा सकी।"
              : "Could not save profile to cloud.")
        );
      }
    } else {
      // Guest mode local preference (non-sensitive filter preferences only)
      hasExplicitSavedPrefsRef.current = true;
      saveGuestFarmPreferences({
        state: selectedState,
        district: cleanDistrict,
        village: cleanVillage || undefined,
        preferred_crops: selectedCrops,
      });
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 3000);
    }
    setIsSavingProfile(false);
  };

  if (isLoadingAuth) {
    return (
      <div className="w-full py-12 flex flex-col items-center justify-center space-y-3">
        <div className="w-8 h-8 border-3 border-emerald-600 border-t-transparent rounded-full animate-spin" />
        <p className="text-sm text-stone-500 font-medium">
          {lang === "hi" ? "किसान प्रोफ़ाइल लोड हो रही है..." : "Loading Kisan Profile..."}
        </p>
      </div>
    );
  }

  return (
    <div className="w-full space-y-6 max-w-2xl mx-auto">
      {/* Configuration Helper Callout if Supabase keys not set */}
      {!isConfigured && (
        <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/70 text-amber-900 text-sm flex gap-3 items-start shadow-xs">
          <AlertCircle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold text-amber-950">
              {lang === "hi" ? "क्लाउड सिंक सेटअप सूचना" : "Supabase Cloud Setup Active"}
            </p>
            <p className="text-xs text-amber-800 leading-relaxed">
              {lang === "hi"
                ? "ऐप वर्तमान में सुरक्षित ऑफलाइन मोड (IndexedDB) में चल रहा है। किसी भी समय .env.local में Supabase कुंजियां जोड़कर गूगल क्लाउड बैकअप शुरू किया जा सकता है।"
                : "CropDoc is operating in persistent Offline/Guest mode (IndexedDB). Add your NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to .env.local to activate instant Google Cloud Sync."}
            </p>
          </div>
        </div>
      )}

      {/* Main Account Card */}
      {!profile ? (
        /* GUEST MODE CARD */
        <div className="bg-white rounded-2xl border border-stone-200 p-6 shadow-xs space-y-5">
          <div className="flex items-start justify-between">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                <HardDrive className="h-3.5 w-3.5" />
                {t.guestModeTitle}
              </div>
              <h2 className="text-xl font-bold text-stone-900 pt-1">
                {lang === "hi" ? "नमस्ते किसान भाई!" : "Welcome, Kisan Brother!"}
              </h2>
            </div>
            <div className="w-12 h-12 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700">
              <User className="h-6 w-6" />
            </div>
          </div>

          <p className="text-sm text-stone-600 leading-relaxed">
            {t.guestModeDesc}
          </p>

          <div className="p-3.5 rounded-xl bg-stone-50 border border-stone-200/80 flex items-center justify-between text-xs text-stone-600">
            <span className="flex items-center gap-2 font-medium">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              {lang === "hi" ? "इस फोन पर सुरक्षित पर्चे:" : "Scans saved on this phone:"}
            </span>
            <span className="font-bold text-stone-900 bg-white px-2.5 py-1 rounded-md border border-stone-200">
              {localScansCount}
            </span>
          </div>

          {loginError && (
            <p className="text-xs text-red-600 bg-red-50 p-2.5 rounded-lg border border-red-200">
              {loginError}
            </p>
          )}

          <button
            type="button"
            onClick={handleGoogleLogin}
            disabled={isLoggingIn || !isConfigured}
            className={`w-full py-3 px-4 rounded-xl font-medium text-sm flex items-center justify-center gap-3 transition-all shadow-xs cursor-pointer ${
              !isConfigured
                ? "bg-stone-100 text-stone-400 border border-stone-200 cursor-not-allowed"
                : "bg-white hover:bg-stone-50 text-stone-800 border border-stone-300 hover:border-stone-400 active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-emerald-500"
            }`}
          >
            {isLoggingIn ? (
              <RefreshCw className="h-4 w-4 animate-spin text-stone-600" />
            ) : (
              <svg className="h-4.5 w-4.5 shrink-0" viewBox="0 0 24 24">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.8-2.4 3.66v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.15z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.24v3.15C3.26 21.36 7.34 24 12 24z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.24C.45 8.14 0 9.9 0 12s.45 3.86 1.24 5.42l4.04-3.15z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.34 0 3.26 2.64 1.24 6.58l4.04 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
                />
              </svg>
            )}
            <span>{t.signInWithGoogle}</span>
          </button>
        </div>
      ) : (
        /* LOGGED IN USER CARD */
        <div className="bg-white rounded-2xl border border-stone-200 p-6 shadow-xs space-y-5">
          <div className="flex items-center justify-between pb-4 border-b border-stone-100">
            <div className="flex items-center gap-3.5">
              {profile.avatar_url ? (
                <img
                  src={profile.avatar_url}
                  alt={profile.full_name}
                  className="w-12 h-12 rounded-full border-2 border-emerald-500 object-cover"
                />
              ) : (
                <div className="w-12 h-12 rounded-full bg-emerald-700 text-white font-bold flex items-center justify-center text-lg">
                  {profile.full_name?.charAt(0) || "K"}
                </div>
              )}
              <div>
                <h2 className="text-base font-bold text-stone-900">{profile.full_name}</h2>
                <p className="text-xs text-stone-500">{profile.email}</p>
                <span className="inline-flex items-center gap-1 mt-1 text-[11px] font-medium text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                  <ShieldCheck className="h-3 w-3" />
                  {lang === "hi" ? "गूगल प्रमाणित किसान" : "Google Verified Kisan"}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleSignOut}
              className="p-2 text-stone-400 hover:text-stone-700 hover:bg-stone-100 rounded-lg transition-colors cursor-pointer"
              title={t.signOut}
            >
              <LogOut className="h-5 w-5" />
            </button>
          </div>

          {/* Cloud Sync Status Box */}
          <div
            role={syncStatus === "error" ? "alert" : "status"}
            aria-live="polite"
            className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
              syncStatus === "error"
                ? "bg-rose-50/80 border-rose-200"
                : syncStatus === "offline"
                ? "bg-amber-50/80 border-amber-200"
                : syncStatus === "synced" && syncIsEmpty
                ? "bg-stone-50 border-stone-200"
                : "bg-emerald-50/60 border-emerald-200/80"
            }`}
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                {syncStatus === "error" ? (
                  <AlertCircle className="h-4.5 w-4.5 text-rose-600 shrink-0" />
                ) : syncStatus === "offline" ? (
                  <AlertCircle className="h-4.5 w-4.5 text-amber-600 shrink-0" />
                ) : (
                  <Cloud className={`h-4.5 w-4.5 shrink-0 ${syncStatus === "synced" && syncIsEmpty ? "text-stone-600" : "text-emerald-600"}`} />
                )}
                <span
                  className={`text-sm font-semibold ${
                    syncStatus === "error"
                      ? "text-rose-950"
                      : syncStatus === "offline"
                      ? "text-amber-950"
                      : syncStatus === "synced" && syncIsEmpty
                      ? "text-stone-900"
                      : "text-emerald-950"
                  }`}
                >
                  {syncStatus === "error"
                    ? syncErrorCode === "permission_denied"
                      ? lang === "hi"
                        ? "क्लाउड डेटाबेस अनुमति आवश्यक है"
                        : "Cloud Database Permissions Needed"
                      : lang === "hi"
                      ? "क्लाउड सिंक त्रुटि"
                      : "Cloud Sync Error"
                    : syncStatus === "offline"
                    ? lang === "hi"
                      ? "ऑफ़लाइन मोड सक्रिय"
                      : "Cloud Offline"
                    : syncStatus === "synced" && syncIsEmpty
                    ? lang === "hi"
                      ? "अभी कोई स्कैन सहेजा नहीं गया है"
                      : "No Scans Saved Yet"
                    : syncStatus === "synced"
                    ? t.synced
                    : syncStatus === "syncing"
                    ? t.syncing
                    : lang === "hi"
                    ? "क्लाउड बैकअप सक्रिय"
                    : "Cloud Sync Ready"}
                </span>
              </div>
              <p
                className={`text-xs ${
                  syncStatus === "error"
                    ? "text-rose-800"
                    : syncStatus === "offline"
                    ? "text-amber-800"
                    : syncStatus === "synced" && syncIsEmpty
                    ? "text-stone-600"
                    : "text-emerald-800"
                }`}
              >
                {syncStatus === "synced" && syncIsEmpty
                  ? lang === "hi"
                    ? "पत्ती की जांच करें और 'मोबाइल में सहेजें' पर टैप करें—तभी क्लाउड बैकअप शुरू होगा।"
                    : "No diagnostic scans yet — diagnose a leaf and tap 'Save to Device' to back it up here."
                  : syncMessage ||
                    (localScansCount === 0
                      ? lang === "hi"
                        ? "स्थानीय डिवाइस पर अभी कोई स्कैन नहीं है (सिंक दबाने पर क्लाउड बैकअप की जांच होगी)।"
                        : "No scans saved on this device yet (sync checks for cloud backups)."
                      : lang === "hi"
                      ? `${localScansCount} पर्चे सिंक के लिए उपलब्ध हैं`
                      : `${localScansCount} scans available`)}
              </p>
            </div>

            <button
              type="button"
              onClick={triggerAutoSync}
              disabled={syncStatus === "syncing"}
              className={`inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg text-white text-xs font-medium transition-colors shadow-xs cursor-pointer disabled:opacity-60 shrink-0 ${
                syncStatus === "error"
                  ? "bg-rose-600 hover:bg-rose-700 active:bg-rose-800"
                  : "bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800"
              }`}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncStatus === "syncing" ? "animate-spin" : ""}`} />
              <span>{syncStatus === "error" ? (lang === "hi" ? "पुनः प्रयास करें" : "Retry Sync") : t.syncNow}</span>
            </button>
          </div>
        </div>
      )}

      {/* Farm Personalization & Preferred Crops Form */}
      <form
        onSubmit={handleSaveProfileForm}
        className="bg-white rounded-2xl border border-stone-200 p-6 shadow-xs space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-stone-100">
          <div className="flex items-center gap-2.5">
            <MapPin className="h-5 w-5 text-emerald-600 shrink-0" />
            <h3 className="text-base font-bold text-stone-900">{t.farmPreferences}</h3>
          </div>

          <div className="flex items-center gap-2">
            {gpsLocationLabel && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
                <LocateFixed className="h-3 w-3 text-emerald-600" />
                <span>{lang === "hi" ? `GPS: ${gpsLocationLabel}` : `GPS: ${gpsLocationLabel}`}</span>
              </span>
            )}
            <button
              type="button"
              onClick={handleUseGpsClick}
              disabled={isLocating}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 active:bg-emerald-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {isLocating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LocateFixed className="h-3.5 w-3.5" />
              )}
              <span>{lang === "hi" ? "GPS से चुनें" : "Use GPS"}</span>
            </button>
          </div>
        </div>

        {gpsErrorCode && (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
            {gpsErrorCode === "unsupported"
              ? lang === "hi"
                ? "इस ब्राउज़र में GPS उपलब्ध नहीं है। कृपया नीचे अपना राज्य और ज़िला स्वयं चुनें।"
                : "GPS is not supported in this browser. Please select your State and District manually."
              : gpsErrorCode === "denied"
                ? lang === "hi"
                  ? "GPS अनुमति नहीं मिली। आप नीचे अपना राज्य और ज़िला स्वयं बदल सकते हैं।"
                  : "GPS permission denied or timed out. You can select your State and District manually."
                : lang === "hi"
                  ? "GPS से स्थान पहचानने में समस्या आई। कृपया राज्य और ज़िला स्वयं चुनें।"
                  : "Could not resolve GPS location right now. Please select your State and District manually."}
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
              onChange={(e) => {
                hasEditedLocationRef.current = true;
                setGpsLocationLabel(null);
                setGpsErrorCode(null);
                setSelectedState(e.target.value);
                setVillage("");
              }}
              className="w-full min-h-[44px] text-base sm:text-sm rounded-xl border border-stone-300 bg-white px-3 py-2 text-stone-800 focus:outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer"
            >
              {stateOptions.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <LocationCombobox
              lang={lang}
              label={
                lang === "hi"
                  ? "ज़िला, कस्बा, गाँव या पिन कोड"
                  : "District, Town, Village, or PIN"
              }
              value={village || district}
              stateFilter={selectedState}
              fallbackDistricts={districtsByState[selectedState] || []}
              placeholder={
                lang === "hi"
                  ? "गाँव, शहर, ज़िला या पिन लिखें..."
                  : "Type village, town, district, or PIN..."
              }
              onSelectLocation={handleSelectProfileLocation}
              onFreeTextChange={(txt) => {
                hasEditedLocationRef.current = true;
                setGpsLocationLabel(null);
                setGpsErrorCode(null);
                setDistrict(txt);
                setVillage("");
              }}
            />
            {district && (
              <p className="text-[11px] text-stone-500 px-1">
                {village
                  ? lang === "hi"
                    ? `चयनित स्थान: ${village} • ज़िला: ${district}, ${selectedState}`
                    : `Locality: ${village} • District: ${district}, ${selectedState}`
                  : lang === "hi"
                    ? `चयनित ज़िला: ${district}, ${selectedState}`
                    : `District: ${district}, ${selectedState}`}
              </p>
            )}
          </div>
        </div>

        {/* Crops Selection + Custom Crop Adder */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-700">
            <Sprout className="h-4 w-4 text-emerald-600" />
            <span>
              {lang === "hi"
                ? "मेरी मुख्य फसलें (टैप करें या कोई भी नई फसल जोड़ें):"
                : "My Primary Crops (tap to toggle or add any custom crop):"}
            </span>
          </div>

          <CropCombobox
            lang={lang}
            label={
              lang === "hi"
                ? "सूची में न होने वाली फसल खोजें या जोड़ें"
                : "Search or add a crop not listed below"
            }
            mode="add"
            catalog={cropCatalog}
            customCrops={customCrops}
            selectedCrops={selectedCrops}
            placeholder={
              lang === "hi"
                ? "जैसे: भिंडी, केला, जीरा, हल्दी, ड्रैगन फ्रूट..."
                : "e.g. Bhindi, Banana, Jeera, Turmeric, Dragon Fruit..."
            }
            onSelectCrop={handleAddCropFromCombobox}
          />

          <div className="flex flex-wrap gap-2 pt-1">
            {allCropChips.map((crop) => {
              const isSelected = selectedCrops.some(
                (c) => c.toLowerCase() === crop.en.toLowerCase()
              );
              return (
                <button
                  type="button"
                  key={crop.en}
                  onClick={() => handleToggleCrop(crop.en)}
                  className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer border focus-visible:outline-2 focus-visible:outline-emerald-600 ${
                    isSelected
                      ? "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                      : "bg-stone-50 text-stone-700 border-stone-200 hover:border-stone-300 hover:bg-stone-100"
                  }`}
                >
                  {lang === "hi" ? crop.hi : crop.en}
                  {crop.isCustom ? " ★" : ""}
                </button>
              );
            })}
          </div>
        </div>

        {saveError && (
          <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
            <span>{saveError}</span>
          </div>
        )}

        {saveSuccess && (
          <div role="status" aria-live="polite" className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>{t.preferencesSaved}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={isSavingProfile}
          className="w-full py-2.5 px-4 rounded-xl font-medium text-sm bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white shadow-xs transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
        >
          {isSavingProfile ? (
            <RefreshCw className="h-4 w-4 animate-spin" />
          ) : (
            <CheckCircle2 className="h-4 w-4" />
          )}
          <span>{t.savePreferences}</span>
        </button>
      </form>
    </div>
  );
}
