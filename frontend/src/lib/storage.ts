import {
  SavedScan,
  CropDiagnosis,
  AdvisoryData,
  WeatherTelemetry,
  WeatherData,
} from "@/types";
import { get, set, del } from "idb-keyval";

const STORAGE_KEY = "cropdoc_saved_scans";
const IDB_KEY = "cropdoc_scans_idb";
const GUEST_PREFS_KEY = "cropdoc_guest_prefs";
const CUSTOM_CROPS_KEY = "cropdoc_custom_crops";
const WEATHER_CACHE_KEY = "cropdoc_weather_cache_v1";

export interface GuestFarmPreferences {
  state: string;
  district: string;
  village?: string;
  preferred_crops: string[];
}

// Store only non-sensitive UI filter preferences (zero credentials or PII)
export function getGuestFarmPreferences(): GuestFarmPreferences | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(GUEST_PREFS_KEY);
    return raw ? (JSON.parse(raw) as GuestFarmPreferences) : null;
  } catch {
    return null;
  }
}

export function saveGuestFarmPreferences(prefs: GuestFarmPreferences): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(GUEST_PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}

export function getCustomCrops(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(CUSTOM_CROPS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed)
      ? parsed.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function saveCustomCrop(cropName: string): string[] {
  const clean = cropName.trim();
  if (!clean || typeof window === "undefined") return getCustomCrops();
  const existing = getCustomCrops();
  const exists = existing.some((c) => c.toLowerCase() === clean.toLowerCase());
  const next = exists ? existing : [...existing, clean];
  try {
    localStorage.setItem(CUSTOM_CROPS_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

// Request persistent storage on mobile browsers (Safari ITP / Chrome storage cleaner defense)
export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof window !== "undefined" && navigator.storage && navigator.storage.persist) {
    try {
      const isPersisted = await navigator.storage.persist();
      return isPersisted;
    } catch (e) {
      console.warn("Storage persistence request error:", e);
    }
  }
  return false;
}

// Synchronous read from localStorage with fallback
export function getSavedScans(): SavedScan[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    console.error("Failed to read scans from localStorage:", e);
    return [];
  }
}

// Asynchronous read from IndexedDB (survives 7-day Safari purges and holds large capacity)
export async function getSavedScansFromIndexedDB(): Promise<SavedScan[]> {
  if (typeof window === "undefined") return [];
  try {
    const stored = await get<SavedScan[]>(IDB_KEY);
    if (stored && Array.isArray(stored)) {
      // Sync back into localStorage if localStorage was cleared
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(stored.slice(0, 30)));
      } catch {}
      return stored;
    }
    // Fallback to localStorage if IDB was empty
    const local = getSavedScans();
    if (local.length > 0) {
      await set(IDB_KEY, local);
      return local;
    }
    return [];
  } catch (e) {
    console.error("Failed to read scans from IndexedDB:", e);
    return getSavedScans();
  }
}

// Compress data:image or ephemeral blob: URL into a durable <=360px JPEG data URL
export async function compressThumbnail(imageSrc: string): Promise<string> {
  if (
    typeof window === "undefined" ||
    (!imageSrc.startsWith("data:image") && !imageSrc.startsWith("blob:"))
  ) {
    return imageSrc;
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const maxDim = 360;
      let width = img.width;
      let height = img.height;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(imageSrc);
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL("image/jpeg", 0.72));
    };
    img.onerror = () => resolve(imageSrc);
    img.src = imageSrc;
  });
}

async function persistScanToIndexedDB(newScan: SavedScan, imageThumbnail: string): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    const compressed = await compressThumbnail(imageThumbnail);
    const scanWithCompressedImg = { ...newScan, imageThumbnail: compressed };
    const idbScans = await getSavedScansFromIndexedDB();
    const fullList = [scanWithCompressedImg, ...idbScans.filter((s) => s.id !== newScan.id)];
    await set(IDB_KEY, fullList);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(fullList.slice(0, 50)));
    } catch {}
  } catch (err) {
    console.error("IDB save error:", err);
  }
}

function buildSavedScan(
  diagnosis: CropDiagnosis,
  advisory: AdvisoryData,
  imageThumbnail: string,
  weatherSnapshot?: WeatherTelemetry | null
): SavedScan {
  const scans = getSavedScans();
  const newScan: SavedScan = {
    id: `scan_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: Date.now(),
    imageThumbnail,
    diagnosis,
    severity: advisory.severity,
    severity_gauge: advisory.severity_gauge,
    tanki_quick_dose: advisory.tanki_quick_dose,
    advisory,
    weatherSnapshot
  };

  const updatedScans = [newScan, ...scans];

  // Save up to 50 in localStorage
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedScans.slice(0, 50)));
  } catch (e) {
    console.warn("Failed to write scan to localStorage (quota exceeded), writing to IndexedDB:", e);
  }

  return newScan;
}

export function saveScan(
  diagnosis: CropDiagnosis,
  advisory: AdvisoryData,
  imageThumbnail: string,
  weatherSnapshot?: WeatherTelemetry | null
): SavedScan {
  const newScan = buildSavedScan(diagnosis, advisory, imageThumbnail, weatherSnapshot);
  void persistScanToIndexedDB(newScan, imageThumbnail);
  return newScan;
}

export async function saveScanAsync(
  diagnosis: CropDiagnosis,
  advisory: AdvisoryData,
  imageThumbnail: string,
  weatherSnapshot?: WeatherTelemetry | null
): Promise<SavedScan> {
  const durableThumbnail = await compressThumbnail(imageThumbnail);
  const newScan = buildSavedScan(diagnosis, advisory, durableThumbnail, weatherSnapshot);
  await persistScanToIndexedDB(newScan, durableThumbnail);
  return newScan;
}

export function deleteSavedScan(id: string): SavedScan[] {
  const scans = getSavedScans();
  const filtered = scans.filter((s) => s.id !== id);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
  } catch (e) {
    console.error("Failed to delete scan from localStorage:", e);
  }

  if (typeof window !== "undefined") {
    getSavedScansFromIndexedDB().then((idbScans) => {
      const updated = idbScans.filter((s) => s.id !== id);
      set(IDB_KEY, updated).catch((err) => console.error("IDB delete error:", err));
    });
  }

  return filtered;
}

export function clearAllSavedScans(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (e) {
    console.error("Failed to clear scans from localStorage:", e);
  }

  if (typeof window !== "undefined") {
    del(IDB_KEY).catch((err) => console.error("IDB clear error:", err));
  }
}

// Replace/update all local scans (used after downloading cloud sync)
export async function replaceLocalScans(scans: SavedScan[]): Promise<void> {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(scans.slice(0, 50)));
  } catch {}
  try {
    await set(IDB_KEY, scans);
  } catch (err) {
    console.error("Failed to save scans into IndexedDB:", err);
  }
}

export function saveCachedWeather(data: WeatherData): void {
  if (typeof window === "undefined" || !data?.weather || data.field_offline_mode || data.is_fallback) {
    return;
  }
  try {
    localStorage.setItem(
      WEATHER_CACHE_KEY,
      JSON.stringify({
        savedAt: Date.now(),
        data,
      })
    );
  } catch {
    // Ignore quota errors
  }
}

export function getCachedWeather(): WeatherData | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(WEATHER_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; data?: WeatherData };
    if (!parsed?.data?.weather || parsed.data.field_offline_mode || parsed.data.is_fallback) {
      return null;
    }
    const formattedStamp = parsed.savedAt
      ? new Date(parsed.savedAt).toLocaleString("en-IN", {
          day: "2-digit",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : null;

    return {
      ...parsed.data,
      field_offline_mode: true,
      is_fallback: true,
      cached_at: parsed.savedAt,
      source: formattedStamp
        ? `Last Synced Weather (${formattedStamp})`
        : "Last Synced Weather",
    };
  } catch {
    return null;
  }
}
