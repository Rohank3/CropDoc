import { getSupabaseClient, isSupabaseConfigured } from "./supabase";
import { SavedScan, KisanProfile, SyncStatus } from "@/types";
import { getSavedScansFromIndexedDB, replaceLocalScans } from "./storage";

export interface SyncResult {
  status: SyncStatus;
  message?: string;
  errorCode?: "permission_denied" | "schema_missing" | "network" | "unknown";
  isEmpty?: boolean;
  syncedCount?: number;
  scans?: SavedScan[];
}

function classifySupabaseError(err: { code?: string; message?: string } | null | undefined): {
  errorCode: SyncResult["errorCode"];
  message: string;
} {
  const code = err?.code || "";
  const raw = err?.message || "Sync failed";
  const lower = raw.toLowerCase();

  if (code === "42501" || lower.includes("permission denied")) {
    return {
      errorCode: "permission_denied",
      message:
        "Cloud table permission denied for `scans`. Run the updated `supabase/schema.sql` GRANT statements in your Supabase SQL Editor to enable sync.",
    };
  }
  if (code === "42P01" || code === "PGRST205" || lower.includes("does not exist")) {
    return {
      errorCode: "schema_missing",
      message:
        "Cloud `scans` table is not initialized yet. Run `supabase/schema.sql` in your Supabase SQL Editor.",
    };
  }
  return { errorCode: "unknown", message: raw };
}

// Convert base64 data URL to Blob for Supabase Storage upload
function base64ToBlob(base64: string): Blob | null {
  try {
    const parts = base64.split(";base64,");
    if (parts.length !== 2) return null;
    const contentType = parts[0].split(":")[1] || "image/jpeg";
    const raw = window.atob(parts[1]);
    const rawLength = raw.length;
    const uInt8Array = new Uint8Array(rawLength);
    for (let i = 0; i < rawLength; ++i) {
      uInt8Array[i] = raw.charCodeAt(i);
    }
    return new Blob([uInt8Array], { type: contentType });
  } catch (e) {
    console.error("Base64 to blob conversion failed:", e);
    return null;
  }
}

// Upload leaf scan image to Supabase Storage
export async function uploadLeafImageToStorage(
  userId: string,
  scanId: string,
  imageSrc: string
): Promise<string | null> {
  const supabase = getSupabaseClient();
  if (!supabase || !imageSrc || !imageSrc.startsWith("data:image")) {
    return null;
  }

  try {
    const blob = base64ToBlob(imageSrc);
    if (!blob) return null;

    const fileName = `${userId}/${scanId}.jpg`;
    const { data, error } = await supabase.storage
      .from("scans")
      .upload(fileName, blob, {
        contentType: "image/jpeg",
        upsert: true,
      });

    if (error) {
      console.warn("Storage upload error (using thumbnail fallback):", error.message);
      return null;
    }

    const { data: publicUrlData } = supabase.storage
      .from("scans")
      .getPublicUrl(data.path);

    return publicUrlData?.publicUrl || null;
  } catch (err) {
    console.warn("Failed to upload scan image to bucket:", err);
    return null;
  }
}

// Google OAuth Sign In
export async function signInWithGoogle(): Promise<{ error: Error | null }> {
  const supabase = getSupabaseClient();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!supabase || !supabaseUrl) {
    return { error: new Error("Supabase is not configured. Please add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to .env.local") };
  }

  // Pre-flight check so a paused/unreachable Supabase project shows an in-app notice instead of a browser DNS error
  if (typeof window !== "undefined") {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 4500);
      await fetch(supabaseUrl.replace(/\/$/, ""), {
        method: "HEAD",
        mode: "no-cors",
        signal: controller.signal,
      });
      window.clearTimeout(timer);
    } catch {
      return {
        error: new Error(
          "Cloud sync server is unreachable or paused. Scans still work offline without login — verify your Supabase project is active and retry."
        ),
      };
    }
  }

  try {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: typeof window !== "undefined" ? window.location.origin : undefined,
        queryParams: {
          access_type: "offline",
          prompt: "consent",
        },
      },
    });
    return { error: error ? new Error(error.message) : null };
  } catch (err: unknown) {
    return { error: err instanceof Error ? err : new Error("Failed to initialize Google login.") };
  }
}

// Sign Out
export async function signOut(): Promise<{ error: Error | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: null };

  try {
    const { error } = await supabase.auth.signOut();
    return { error: error ? new Error(error.message) : null };
  } catch (err: unknown) {
    return { error: err instanceof Error ? err : new Error("Failed to sign out.") };
  }
}

// Fetch Farmer Profile
export async function fetchKisanProfile(): Promise<KisanProfile | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;

  try {
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return null;

    const { data: profile, error } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .maybeSingle();

    if (error) {
      console.warn("Error fetching profile from DB:", error.message);
    }

    if (profile) {
      return {
        id: profile.id,
        email: profile.email || user.email,
        full_name: profile.full_name || user.user_metadata?.full_name || "Kisan Brother",
        avatar_url: profile.avatar_url || user.user_metadata?.avatar_url,
        state: profile.state || "Punjab",
        district: profile.district || "Ludhiana",
        village: profile.village || undefined,
        preferred_crops: profile.preferred_crops || ["Wheat", "Paddy / Rice"],
        updated_at: profile.updated_at,
      };
    }

    // Default profile from auth metadata
    return {
      id: user.id,
      email: user.email,
      full_name: user.user_metadata?.full_name || user.user_metadata?.name || "Kisan Brother",
      avatar_url: user.user_metadata?.avatar_url,
      state: "Punjab",
      district: "Ludhiana",
      village: undefined,
      preferred_crops: ["Wheat", "Paddy / Rice"],
    };
  } catch (err) {
    console.error("fetchKisanProfile exception:", err);
    return null;
  }
}

// Update Farmer Profile
export async function saveKisanProfile(
  profile: Partial<KisanProfile>
): Promise<{ ok: boolean; error?: string }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { ok: false, error: "Supabase not configured" };

  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Not signed in" };

    const basePayload = {
      id: user.id,
      full_name: profile.full_name,
      email: user.email,
      avatar_url: profile.avatar_url || user.user_metadata?.avatar_url,
      state: profile.state,
      district: profile.district,
      preferred_crops: profile.preferred_crops,
      updated_at: new Date().toISOString(),
    };

    const payloadWithVillage = {
      ...basePayload,
      village: profile.village?.trim() || null,
    };

    let { error } = await supabase.from("profiles").upsert(payloadWithVillage);

    // Graceful fallback if the cloud profiles table hasn't added the `village` column yet
    if (error && (error.code === "PGRST204" || error.message?.toLowerCase().includes("village"))) {
      const retry = await supabase.from("profiles").upsert(basePayload);
      error = retry.error;
    }

    if (error) {
      console.error("Failed to update profile:", error);
      const classified = classifySupabaseError(error);
      return { ok: false, error: classified.message };
    }
    return { ok: true };
  } catch (err) {
    console.error("saveKisanProfile exception:", err);
    return { ok: false, error: err instanceof Error ? err.message : "Failed to save profile" };
  }
}

// Auto-Merge & Sync All Scans between IndexedDB & Supabase
export async function syncScansWithCloud(): Promise<SyncResult> {
  if (!isSupabaseConfigured()) {
    return {
      status: "idle",
      message: "Supabase credentials not configured in environment.",
    };
  }

  const supabase = getSupabaseClient();
  if (!supabase) {
    return { status: "offline", message: "Database offline" };
  }

  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return { status: "idle", message: "Not signed in; scans remain safely stored on this device." };
    }

    // 1. Get all local scans from IndexedDB and existing cloud scans in parallel
    const [localScans, cloudFetchResult] = await Promise.all([
      getSavedScansFromIndexedDB(),
      supabase
        .from("scans")
        .select("*")
        .eq("user_id", user.id)
        .order("timestamp", { ascending: false }),
    ]);

    if (cloudFetchResult.error) {
      console.error("Failed to fetch cloud scans:", cloudFetchResult.error.message);
      const classified = classifySupabaseError(cloudFetchResult.error);
      return {
        status: "error",
        errorCode: classified.errorCode,
        message: classified.message,
      };
    }

    const cloudRows = cloudFetchResult.data || [];

    if (localScans.length === 0 && cloudRows.length === 0) {
      return {
        status: "synced",
        syncedCount: 0,
        scans: [],
        isEmpty: true,
        message: "No diagnostic scans yet — scan a crop leaf and tap 'Save to Device' to back it up here.",
      };
    }

    const cloudRowById = new Map(cloudRows.map((row) => [row.id, row]));

    // 2. Identify only local scans missing from cloud or missing uploaded storage image
    const pendingScans = localScans.filter((scan) => {
      const existing = cloudRowById.get(scan.id);
      if (!existing) return true;
      return !existing.image_url && Boolean(scan.imageThumbnail?.startsWith("data:image"));
    });

    // Upload missing leaf images in bounded batches of 4, then batch upsert rows
    const rowsToUpsert: Array<{
      id: string;
      user_id: string;
      timestamp: number;
      image_url: string | null;
      image_thumbnail: string;
      diagnosis: SavedScan["diagnosis"];
      severity: string;
      severity_gauge: string | null;
      tanki_quick_dose: string | null;
      advisory: SavedScan["advisory"];
      weather_snapshot: SavedScan["weatherSnapshot"] | null;
    }> = [];

    const BATCH_SIZE = 4;
    for (let i = 0; i < pendingScans.length; i += BATCH_SIZE) {
      const chunk = pendingScans.slice(i, i + BATCH_SIZE);
      const prepared = await Promise.all(
        chunk.map(async (scan) => {
          let cloudImageUrl = scan.imageUrl || cloudRowById.get(scan.id)?.image_url || undefined;
          if (!cloudImageUrl && scan.imageThumbnail?.startsWith("data:image")) {
            cloudImageUrl = (await uploadLeafImageToStorage(user.id, scan.id, scan.imageThumbnail)) || undefined;
          }
          return {
            id: scan.id,
            user_id: user.id,
            timestamp: scan.timestamp,
            image_url: cloudImageUrl || null,
            image_thumbnail: scan.imageThumbnail,
            diagnosis: scan.diagnosis,
            severity: scan.severity,
            severity_gauge: scan.severity_gauge || null,
            tanki_quick_dose: scan.tanki_quick_dose || null,
            advisory: scan.advisory,
            weather_snapshot: scan.weatherSnapshot || null,
          };
        })
      );
      rowsToUpsert.push(...prepared);
    }

    if (rowsToUpsert.length > 0) {
      const { error: upsertErr } = await supabase
        .from("scans")
        .upsert(rowsToUpsert, { onConflict: "id" });
      if (upsertErr) {
        console.error("Failed to batch upsert cloud scans:", upsertErr.message);
        const classified = classifySupabaseError(upsertErr);
        return {
          status: "error",
          errorCode: classified.errorCode,
          message: classified.message,
        };
      }
    }

    // 3. Merge cloud rows, newly pushed rows, and any remaining local scans into a unified list
    const cloudScans: SavedScan[] = cloudRows.map((row) => ({
      id: row.id,
      timestamp: row.timestamp,
      imageThumbnail: row.image_thumbnail || row.image_url || "",
      imageUrl: row.image_url || undefined,
      diagnosis: row.diagnosis,
      severity: row.severity,
      severity_gauge: row.severity_gauge,
      tanki_quick_dose: row.tanki_quick_dose,
      advisory: row.advisory,
      weatherSnapshot: row.weather_snapshot,
      synced_to_cloud: true,
    }));

    const scanMap = new Map<string, SavedScan>();
    for (const s of cloudScans) scanMap.set(s.id, s);
    for (const pushed of rowsToUpsert) {
      scanMap.set(pushed.id, {
        id: pushed.id,
        timestamp: pushed.timestamp,
        imageThumbnail: pushed.image_thumbnail || pushed.image_url || "",
        imageUrl: pushed.image_url || undefined,
        diagnosis: pushed.diagnosis,
        severity: pushed.severity,
        severity_gauge: (pushed.severity_gauge as SavedScan["severity_gauge"]) || undefined,
        tanki_quick_dose: pushed.tanki_quick_dose || undefined,
        advisory: pushed.advisory,
        weatherSnapshot: pushed.weather_snapshot,
        synced_to_cloud: true,
      });
    }
    for (const s of localScans) {
      if (!scanMap.has(s.id)) {
        scanMap.set(s.id, { ...s, synced_to_cloud: true });
      }
    }

    const mergedScans = Array.from(scanMap.values()).sort((a, b) => b.timestamp - a.timestamp);

    // Save unified merged scans back to IndexedDB and localStorage
    await replaceLocalScans(mergedScans);

    return {
      status: "synced",
      syncedCount: mergedScans.length,
      scans: mergedScans,
      message: `Successfully synced ${mergedScans.length} diagnostic scans with cloud.`,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Sync error";
    console.error("syncScansWithCloud exception:", err);
    return { status: "error", message: msg };
  }
}
