import type {
  AdvisoryData,
  CIBRCFormulation,
  Candidate,
  DiagnosisResponse,
  LeafValidationResult,
  WeatherData,
  WeatherTriggers,
} from "@/types";
import type {
  WorkerErrorResult,
  WorkerInferResult,
  WorkerWarmResult,
} from "./offlineInference.worker";

const CACHE_NAME = "cropdoc-v3";
const MODEL_URL = "/models/cropdoc_efficientnet_b0.onnx";
const CLASSES_URL = "/models/cropdoc_classes.json";
const REMEDIES_URL = "/models/remedies.json";
const ORT_WASM_URL = "/ort/ort-wasm-simd-threaded.wasm";
const ORT_MJS_URL = "/ort/ort-wasm-simd-threaded.mjs";

const BLUR_THRESHOLD = 30.0;
const MIN_FOLIAGE_RATIO = 0.10;
const MIN_GREEN_CHROMA_RATIO = 0.03;
const MIN_BRIGHTNESS_WITHOUT_GREEN = 42.0;
const TRASH_CLASS_NAME = "Non_Leaf___Trash";
const TRASH_PROB_THRESHOLD = 0.35;
const CONFIDENCE_REJECT_THRESHOLD = 0.30;

const CROP_HINDI_MAP: Record<string, string> = {
  Apple: "सेब",
  Blueberry: "ब्लूबेरी",
  "Cherry (including sour)": "चेरी",
  Chilli: "मिर्च",
  "Corn (maize)": "मक्का",
  Cotton: "कपास",
  Grape: "अंगूर",
  Onion: "प्याज",
  Orange: "संतरा",
  Peach: "आड़ू",
  "Pepper, bell": "शिमला मिर्च",
  Potato: "आलू",
  Raspberry: "रसभरी",
  Rice: "धान (चावल)",
  Soybean: "सोयाबीन",
  Squash: "कद्दू",
  Strawberry: "स्ट्रॉबेरी",
  Sugarcane: "गन्ना",
  Tomato: "टमाटर",
  Wheat: "गेहूं",
};

interface RemedyEntry {
  crop?: string;
  disease?: string;
  pathogen?: string;
  severity?: string;
  severity_gauge?: "green" | "yellow" | "red";
  symptoms?: string;
  symptoms_hi?: string;
  tanki_quick_dose?: string;
  cibrc_chemical?: CIBRCFormulation[];
  cibrc_organic?: CIBRCFormulation[];
  organic_remedies?: string[];
  chemical_remedies?: string[];
  preventive_practices?: string[];
  weather_triggers?: WeatherTriggers;
}

type RemediesCatalog = Record<string, RemedyEntry>;

let remediesCachePromise: Promise<RemediesCatalog> | null = null;
let sharedWorker: Worker | null = null;
let nextMsgId = 1;
const pendingCallbacks = new Map<
  number,
  { resolve: (value: WorkerInferResult | WorkerWarmResult) => void; reject: (err: Error) => void }
>();

async function fetchJsonWithCache<T>(path: string): Promise<T> {
  const fullUrl = new URL(path, window.location.origin).href;

  if (typeof caches !== "undefined") {
    const cached = (await caches.match(fullUrl)) || (await caches.match(path));
    if (cached && cached.ok) {
      return (await cached.json()) as T;
    }
  }

  const res = await fetch(fullUrl);
  if (!res.ok) {
    throw new Error(`Failed to load ${path} (${res.status})`);
  }

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(fullUrl, res.clone());
    } catch {
      // Ignore quota errors
    }
  }

  return (await res.json()) as T;
}

async function getRemediesCatalog(): Promise<RemediesCatalog> {
  remediesCachePromise ??= fetchJsonWithCache<RemediesCatalog>(REMEDIES_URL).catch((err) => {
    remediesCachePromise = null;
    throw err;
  });
  return remediesCachePromise;
}

function getWorkerInstance(): Worker {
  if (!sharedWorker) {
    sharedWorker = new Worker(new URL("./offlineInference.worker.ts", import.meta.url), {
      type: "module",
    });
    sharedWorker.addEventListener(
      "message",
      (event: MessageEvent<WorkerInferResult | WorkerWarmResult | WorkerErrorResult>) => {
        const msg = event.data;
        if (!msg || typeof msg.id !== "number") return;
        const entry = pendingCallbacks.get(msg.id);
        if (!entry) return;
        pendingCallbacks.delete(msg.id);
        if (msg.type === "error") {
          entry.reject(new Error(msg.message));
        } else {
          entry.resolve(msg);
        }
      }
    );
    sharedWorker.addEventListener("error", (ev) => {
      for (const entry of pendingCallbacks.values()) {
        entry.reject(new Error(ev.message || "Offline ONNX Worker crashed"));
      }
      pendingCallbacks.clear();
      sharedWorker?.terminate();
      sharedWorker = null;
    });
  }
  return sharedWorker;
}

async function runInferenceInWorker(tensorData: Float32Array): Promise<{ classes: string[]; probabilities: number[] }> {
  const worker = getWorkerInstance();
  const id = nextMsgId++;
  const copy = new Float32Array(tensorData);

  const response = await new Promise<WorkerInferResult | WorkerWarmResult>((resolve, reject) => {
    pendingCallbacks.set(id, { resolve, reject });
    worker.postMessage(
      {
        type: "infer",
        id,
        tensorBuffer: copy.buffer,
      },
      [copy.buffer]
    );
  });

  if (response.type !== "result") {
    throw new Error("Unexpected response from offline inference worker");
  }
  return { classes: response.classes, probabilities: response.probabilities };
}

/**
 * Fallback runner when Web Worker is unavailable in restricted embedded browsers.
 */
async function runInferenceDirect(tensorData: Float32Array): Promise<{ classes: string[]; probabilities: number[] }> {
  const ort = await import("onnxruntime-web/wasm");
  const origin = window.location.origin;
  ort.env.wasm.wasmPaths = {
    wasm: `${origin}${ORT_WASM_URL}`,
    mjs: `${origin}${ORT_MJS_URL}`,
  };
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;

  const classesData = await fetchJsonWithCache<{ classes: string[] }>(CLASSES_URL);
  const fullModelUrl = new URL(MODEL_URL, origin).href;
  let modelRes: Response | undefined;
  if (typeof caches !== "undefined") {
    modelRes = (await caches.match(fullModelUrl)) || (await caches.match(MODEL_URL));
  }
  if (!modelRes || !modelRes.ok) {
    modelRes = await fetch(fullModelUrl);
    if (!modelRes.ok) throw new Error(`Failed to load model (${modelRes.status})`);
    if (typeof caches !== "undefined") {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(fullModelUrl, modelRes.clone());
      } catch {
        // Ignore quota errors
      }
    }
  }

  const modelBytes = new Uint8Array(await modelRes.arrayBuffer());
  const session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ["wasm"],
  });
  const inputName = session.inputNames[0] || "input";
  const outputName = session.outputNames[0] || "logits";
  const inputTensor = new ort.Tensor("float32", tensorData, [1, 3, 224, 224]);
  const outputs = await session.run({ [inputName]: inputTensor });
  const logits = outputs[outputName]?.data as Float32Array;

  let maxVal = -Infinity;
  for (let i = 0; i < logits.length; i++) {
    if (logits[i] > maxVal) maxVal = logits[i];
  }
  const probs = new Array<number>(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i++) {
    const e = Math.exp(logits[i] - maxVal);
    probs[i] = e;
    sum += e;
  }
  if (sum > 0) {
    for (let i = 0; i < probs.length; i++) probs[i] /= sum;
  }

  return { classes: classesData.classes, probabilities: probs };
}

/**
 * Checks whether all offline EfficientNet ONNX weights, remedies, and WASM runtime files are stored in Cache Storage.
 */
export async function areOfflineAiAssetsCached(): Promise<boolean> {
  if (typeof window === "undefined" || typeof caches === "undefined") return false;
  const required = [MODEL_URL, CLASSES_URL, REMEDIES_URL, ORT_WASM_URL, ORT_MJS_URL];
  try {
    const cache = await caches.open(CACHE_NAME);
    const checks = await Promise.all(
      required.map(async (path) => {
        const fullUrl = new URL(path, window.location.origin).href;
        return Boolean((await cache.match(fullUrl)) || (await cache.match(path)));
      })
    );
    return checks.every(Boolean);
  } catch {
    return false;
  }
}

/**
 * Warms Cache Storage with offline ONNX weights, class list, remedies catalog, and WASM runtime
 * so offline diagnosis works without internet access later in the field.
 */
export async function warmOfflineAiAssets(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (!navigator.onLine) {
    return areOfflineAiAssetsCached();
  }

  // Respect mobile Data Saver preference for background pre-warming
  const navWithConn = navigator as Navigator & { connection?: { saveData?: boolean } };
  if (navWithConn.connection?.saveData) {
    return areOfflineAiAssetsCached();
  }

  try {
    if (typeof Worker !== "undefined") {
      const worker = getWorkerInstance();
      const id = nextMsgId++;
      const res = await new Promise<WorkerInferResult | WorkerWarmResult>((resolve, reject) => {
        pendingCallbacks.set(id, { resolve, reject });
        worker.postMessage({ type: "warm", id });
      });
      return res.type === "warmed" ? res.ok : false;
    }
    return false;
  } catch {
    return false;
  }
}

async function decodeImageSource(blob: Blob): Promise<{
  width: number;
  height: number;
  drawTo: (ctx: CanvasRenderingContext2D, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) => void;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    return {
      width: bitmap.width,
      height: bitmap.height,
      drawTo: (ctx, sx, sy, sw, sh, dx, dy, dw, dh) => ctx.drawImage(bitmap, sx, sy, sw, sh, dx, dy, dw, dh),
      cleanup: () => bitmap.close(),
    };
  }

  const objectUrl = URL.createObjectURL(blob);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Corrupted or unreadable leaf image"));
    el.src = objectUrl;
  });

  return {
    width: img.naturalWidth,
    height: img.naturalHeight,
    drawTo: (ctx, sx, sy, sw, sh, dx, dy, dw, dh) => ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh),
    cleanup: () => URL.revokeObjectURL(objectUrl),
  };
}

function validateStage1Canvas(
  source: Awaited<ReturnType<typeof decodeImageSource>>
): LeafValidationResult {
  if (source.width < 64 || source.height < 64) {
    return {
      is_valid: false,
      is_blurry: true,
      has_foliage: false,
      blur_score: 0,
      foliage_ratio: 0,
      issue_type: "low_resolution",
      message: "Image resolution is too small (<64px). Capture a closer, sharp photo of the leaf.",
      message_hi: "फोटो बहुत छोटी है (<64px)। कृपया पत्ती के पास से साफ और स्पष्ट फोटो लें।",
    };
  }

  const targetW = 400;
  const targetH = Math.max(1, Math.round((source.height * targetW) / source.width));
  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("2D canvas unavailable for leaf validation");
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  source.drawTo(ctx, 0, 0, source.width, source.height, 0, 0, targetW, targetH);

  const { data } = ctx.getImageData(0, 0, targetW, targetH);
  const totalPixels = targetW * targetH;
  const gray = new Float32Array(totalPixels);

  let greenCount = 0;
  let brownCount = 0;
  let sumV = 0;

  for (let i = 0; i < totalPixels; i++) {
    const p = i * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];

    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;

    const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const delta = max - min;

    const v = max;
    const s = max === 0 ? 0 : Math.round((255 * delta) / max);
    let hDeg = 0;
    if (delta !== 0) {
      if (max === r) hDeg = 60 * ((g - b) / delta);
      else if (max === g) hDeg = 120 + 60 * ((b - r) / delta);
      else hDeg = 240 + 60 * ((r - g) / delta);
      if (hDeg < 0) hDeg += 360;
    }
    // OpenCV H scale: [0..179]
    const hCv = Math.round(hDeg / 2) % 180;

    sumV += v;
    if (hCv >= 25 && hCv <= 95 && s >= 32 && v >= 28) {
      greenCount++;
    } else if (hCv >= 10 && hCv <= 24 && s >= 45 && v >= 35 && v <= 210) {
      brownCount++;
    }
  }

  // Laplacian 4-neighbor variance on interior pixels (matches cv2.Laplacian(gray, CV_64F).var())
  let lapSum = 0;
  let lapSqSum = 0;
  const interiorCount = Math.max(1, (targetW - 2) * (targetH - 2));
  for (let y = 1; y < targetH - 1; y++) {
    const row = y * targetW;
    for (let x = 1; x < targetW - 1; x++) {
      const idx = row + x;
      const lap =
        gray[idx - targetW] +
        gray[idx + targetW] +
        gray[idx - 1] +
        gray[idx + 1] -
        4 * gray[idx];
      lapSum += lap;
      lapSqSum += lap * lap;
    }
  }
  const lapMean = lapSum / interiorCount;
  const blurScore = Math.max(0, Math.round((lapSqSum / interiorCount - lapMean * lapMean) * 100) / 100);

  const greenRatio = greenCount / totalPixels;
  const foliageRatio = (greenCount + brownCount) / totalPixels;
  const foliagePct = Math.round(foliageRatio * 1000) / 10;
  const meanV = sumV / totalPixels;

  if (meanV < MIN_BRIGHTNESS_WITHOUT_GREEN && greenRatio < 0.12) {
    return {
      is_valid: false,
      is_blurry: true,
      has_foliage: false,
      blur_score: blurScore,
      foliage_ratio: foliagePct,
      issue_type: "blurry",
      message: "Photo is too dark or underexposed. Move to natural daylight and capture a clear leaf photo.",
      message_hi: "फोटो में रोशनी बहुत कम है या यह बहुत धुंधली है। कृपया दिन की रोशनी में पत्ती की साफ फोटो लें।",
    };
  }

  if (blurScore < BLUR_THRESHOLD) {
    return {
      is_valid: false,
      is_blurry: true,
      has_foliage: foliageRatio >= MIN_FOLIAGE_RATIO,
      blur_score: blurScore,
      foliage_ratio: foliagePct,
      issue_type: "blurry",
      message: `Image is too blurry (sharpness ${blurScore}, min ${BLUR_THRESHOLD}). Hold steady and focus directly on the leaf.`,
      message_hi: `फोटो बहुत धुंधली है (स्पष्टता ${blurScore})। कैमरा स्थिर रखकर पत्ती पर फोकस करके दोबारा फोटो लें।`,
    };
  }

  if (foliageRatio < MIN_FOLIAGE_RATIO || greenRatio < MIN_GREEN_CHROMA_RATIO) {
    return {
      is_valid: false,
      is_blurry: false,
      has_foliage: false,
      blur_score: blurScore,
      foliage_ratio: foliagePct,
      issue_type: "non_leaf",
      message: `No crop leaf detected cleanly (${foliagePct}% foliar pigment). Center a leaf against a clean background.`,
      message_hi: `फोटो में फसल की पत्ती स्पष्ट नहीं दिख रही है (${foliagePct}% हरियाली)। कृपया कैमरे के सामने पत्ती को केंद्र में रखकर फोटो लें।`,
    };
  }

  return {
    is_valid: true,
    is_blurry: false,
    has_foliage: true,
    blur_score: blurScore,
    foliage_ratio: foliagePct,
    issue_type: null,
    message: "Leaf quality and clarity verified offline.",
    message_hi: "पत्ती की गुणवत्ता और स्पष्टता ऑफ़लाइन सत्यापित हुई।",
  };
}

function buildEfficientNetTensor(
  source: Awaited<ReturnType<typeof decodeImageSource>>
): Float32Array {
  // Match torchvision Resize(256) + CenterCrop(224) + ImageNet normalization
  const scale = 256 / Math.min(source.width, source.height);
  const resizedW = Math.max(224, Math.round(source.width * scale));
  const resizedH = Math.max(224, Math.round(source.height * scale));

  const resizeCanvas = document.createElement("canvas");
  resizeCanvas.width = resizedW;
  resizeCanvas.height = resizedH;
  const rCtx = resizeCanvas.getContext("2d", { willReadFrequently: true });
  if (!rCtx) throw new Error("2D canvas unavailable for model preprocessing");
  rCtx.imageSmoothingEnabled = true;
  rCtx.imageSmoothingQuality = "high";
  source.drawTo(rCtx, 0, 0, source.width, source.height, 0, 0, resizedW, resizedH);

  const cropX = Math.floor((resizedW - 224) / 2);
  const cropY = Math.floor((resizedH - 224) / 2);
  const { data } = rCtx.getImageData(cropX, cropY, 224, 224);

  const planeSize = 224 * 224;
  const tensor = new Float32Array(3 * planeSize);
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];

  for (let i = 0; i < planeSize; i++) {
    const p = i * 4;
    tensor[i] = (data[p] / 255 - mean[0]) / std[0];
    tensor[planeSize + i] = (data[p + 1] / 255 - mean[1]) / std[1];
    tensor[2 * planeSize + i] = (data[p + 2] / 255 - mean[2]) / std[2];
  }

  return tensor;
}

function parseClassLabel(rawLabel: string, remedies: RemediesCatalog, prob: number): Candidate {
  const remedy = remedies[rawLabel];
  const [rawCrop = "Crop", rawCond = "Unknown"] = rawLabel.split("___");
  const cleanCrop = (remedy?.crop || rawCrop.replace(/_/g, " ")).trim();
  const isHealthy = rawCond.toLowerCase().includes("healthy");
  const cleanCond = (remedy?.disease || rawCond.replace(/_/g, " ").replace(/,/g, "")).trim();
  const cropHi = CROP_HINDI_MAP[cleanCrop] || CROP_HINDI_MAP[rawCrop] || cleanCrop;

  return {
    raw_label: rawLabel,
    crop: cleanCrop,
    condition: cleanCond,
    is_healthy: isHealthy,
    display_name: isHealthy ? `${cleanCrop} (Healthy)` : `${cleanCrop} — ${cleanCond}`,
    confidence_score: Math.round(prob * 1000) / 10,
    crop_hi: cropHi,
    condition_hi: isHealthy ? "स्वस्थ फसल" : cleanCond,
  };
}

function buildAdvisory(rawLabel: string, remedies: RemediesCatalog, isHealthy: boolean): AdvisoryData {
  const entry = remedies[rawLabel];
  if (entry) {
    const severityGauge =
      entry.severity_gauge ||
      (isHealthy
        ? "green"
        : entry.severity?.toLowerCase().includes("high") || entry.severity?.toLowerCase().includes("critical")
        ? "red"
        : "yellow");

    return {
      pathogen: entry.pathogen || (isHealthy ? "None (Healthy)" : "Crop Pathology Specimen"),
      severity: entry.severity || (isHealthy ? "Low" : "Moderate"),
      severity_gauge: severityGauge,
      symptoms: entry.symptoms || "Diagnostic leaf lesion pattern matched by on-device EfficientNet-B0 neural network.",
      symptoms_hi: entry.symptoms_hi,
      tanki_quick_dose: entry.tanki_quick_dose,
      cibrc_chemical: entry.cibrc_chemical || [],
      cibrc_organic: entry.cibrc_organic || [],
      organic_remedies: entry.organic_remedies || [],
      chemical_remedies: entry.chemical_remedies || [],
      preventive_practices: entry.preventive_practices || [],
      weather_triggers: entry.weather_triggers,
      ai_insights:
        "Diagnosed completely offline using on-device EfficientNet-B0 ONNX vision weights and local CIBRC agricultural formulation database. Reconnect anytime for live Gemini second-opinion telemetry and real-time OpenWeather spray gating.",
    };
  }

  return {
    pathogen: isHealthy ? "None (Healthy)" : "Foliar Stress / Pathogen",
    severity: isHealthy ? "Low" : "Moderate",
    severity_gauge: isHealthy ? "green" : "yellow",
    symptoms: isHealthy
      ? "Healthy leaf lamina with uniform chlorophyll distribution."
      : "Localized lesions or chlorotic stress patterns matched by offline ONNX classifier.",
    tanki_quick_dose: isHealthy
      ? "No chemical spray required."
      : "Consult local Krishi Vigyan Kendra (KVK) before broad fungicide application.",
    cibrc_chemical: [],
    cibrc_organic: [],
    organic_remedies: ["Apply Neem Oil 10,000 PPM (40 ml per 15L tank) as preventive bio-barrier."],
    chemical_remedies: ["Confirm active symptom spread in daylight before targeted spray."],
    preventive_practices: ["Remove severely affected lower leaves and avoid late-evening overhead irrigation."],
    ai_insights: "Offline ONNX classification completed without server connectivity.",
  };
}

/**
 * Runs complete Stage 1 + Stage 2 EfficientNet-B0 diagnosis + CIBRC prescription lookup
 * 100% locally in the browser (offline capable).
 */
export async function diagnoseCropOffline(
  imageBlob: Blob,
  weatherContext?: WeatherData | null
): Promise<DiagnosisResponse> {
  const source = await decodeImageSource(imageBlob);
  try {
    const validation = validateStage1Canvas(source);
    if (!validation.is_valid) {
      return {
        status: "rejected",
        stage_applied: "stage1_rejected",
        validation,
        diagnosis: null,
        is_confident: false,
        top_candidates: [],
        advisory: null,
        weather_context: weatherContext ?? null,
        is_live_ai: false,
      };
    }

    const tensor = buildEfficientNetTensor(source);
    let inference: { classes: string[]; probabilities: number[] };
    try {
      if (typeof Worker !== "undefined") {
        inference = await runInferenceInWorker(tensor);
      } else {
        inference = await runInferenceDirect(tensor);
      }
    } catch {
      inference = await runInferenceDirect(tensor);
    }

    const remedies = await getRemediesCatalog();

    // Check Non_Leaf___Trash rejection gate matching backend model.py
    const trashIdx = inference.classes.indexOf(TRASH_CLASS_NAME);
    const trashProb = trashIdx >= 0 ? (inference.probabilities[trashIdx] ?? 0) : 0;
    if (trashProb >= TRASH_PROB_THRESHOLD) {
      return {
        status: "rejected",
        stage_applied: "stage2_trash_rejected",
        validation: {
          ...validation,
          is_valid: false,
          has_foliage: false,
          issue_type: "non_leaf",
          message:
            "On-device AI detected a non-leaf background or unrecognizable object. Please capture a single crop leaf in clear light.",
          message_hi:
            "ऑफ़लाइन AI को फोटो में पत्ती की जगह कोई अन्य वस्तु दिखी है। कृपया साफ रोशनी में एक फसल की पत्ती का नजदीकी फोटो लें।",
        },
        diagnosis: null,
        is_confident: false,
        top_candidates: [],
        advisory: null,
        weather_context: weatherContext ?? null,
        is_live_ai: false,
      };
    }

    // Rank pathology classes excluding Non_Leaf___Trash
    const ranked = inference.classes
      .map((label, idx) => ({ label, prob: inference.probabilities[idx] ?? 0 }))
      .filter((item) => item.label !== TRASH_CLASS_NAME)
      .sort((a, b) => b.prob - a.prob);

    const best = ranked[0];
    if (!best || best.prob < CONFIDENCE_REJECT_THRESHOLD) {
      return {
        status: "rejected",
        stage_applied: "stage2_low_confidence_rejected",
        validation: {
          ...validation,
          is_valid: false,
          has_foliage: true,
          issue_type: "non_leaf",
          message:
            "On-device AI could not identify the crop disease with sufficient confidence (<30%). Move closer and photograph the damaged leaf section clearly.",
          message_hi:
            "ऑफ़लाइन AI इस रोग की स्पष्ट पहचान नहीं कर सका। कृपया प्रभावित पत्ती के हिस्से का नजदीकी और साफ फोटो दोबारा लें।",
        },
        diagnosis: null,
        is_confident: false,
        top_candidates: [],
        advisory: null,
        weather_context: weatherContext ?? null,
        is_live_ai: false,
      };
    }

    const topCandidates = ranked.slice(0, 3).map((item) => parseClassLabel(item.label, remedies, item.prob));
    const primary = topCandidates[0];
    const advisory = buildAdvisory(best.label, remedies, primary.is_healthy);

    return {
      status: "success",
      stage_applied: "stage2_offline_onnx",
      validation,
      diagnosis: {
        ...primary,
        visual_reasoning: `Evaluated completely on-device via EfficientNet-B0 ONNX neural model (${primary.confidence_score}% confidence) with local CIBRC prescription matching.`,
      },
      is_confident: best.prob >= 0.65,
      top_candidates: topCandidates,
      advisory,
      weather_context: weatherContext ?? null,
      is_live_ai: false,
    };
  } finally {
    source.cleanup();
  }
}
