import * as ort from "onnxruntime-web/wasm";

const CACHE_NAME = "cropdoc-v3";
const MODEL_URL = "/models/cropdoc_efficientnet_b0.onnx";
const CLASSES_URL = "/models/cropdoc_classes.json";
const REMEDIES_URL = "/models/remedies.json";

interface ClassesManifest {
  arch?: string;
  classes: string[];
}

export interface WorkerInferRequest {
  type: "infer";
  id: number;
  tensorBuffer: ArrayBuffer;
}

export interface WorkerWarmRequest {
  type: "warm";
  id: number;
}

export type WorkerRequest = WorkerInferRequest | WorkerWarmRequest;

export interface WorkerInferResult {
  type: "result";
  id: number;
  classes: string[];
  probabilities: number[];
}

export interface WorkerWarmResult {
  type: "warmed";
  id: number;
  ok: boolean;
  error?: string;
}

export interface WorkerErrorResult {
  type: "error";
  id: number;
  message: string;
}

let sessionPromise: Promise<ort.InferenceSession> | null = null;
let classesPromise: Promise<string[]> | null = null;
let queue: Promise<void> = Promise.resolve();
let ortConfigured = false;

function configureOrt(): void {
  if (ortConfigured) return;
  const origin = self.location.origin;
  ort.env.wasm.wasmPaths = {
    wasm: `${origin}/ort/ort-wasm-simd-threaded.wasm`,
    mjs: `${origin}/ort/ort-wasm-simd-threaded.mjs`,
  };
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ortConfigured = true;
}

async function fetchWithCache(urlPath: string): Promise<Response> {
  const fullUrl = new URL(urlPath, self.location.origin).href;

  if (typeof caches !== "undefined") {
    const cached = await caches.match(fullUrl);
    if (cached && cached.ok) {
      return cached;
    }
    // Also check relative path match in case SW stored it under relative URL
    const relCached = await caches.match(urlPath);
    if (relCached && relCached.ok) {
      return relCached;
    }
  }

  const response = await fetch(fullUrl);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${urlPath} (${response.status})`);
  }

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(fullUrl, response.clone());
    } catch {
      // Non-fatal: continue even if storage quota prevents persistence
    }
  }

  return response;
}

async function getClasses(): Promise<string[]> {
  classesPromise ??= (async () => {
    const res = await fetchWithCache(CLASSES_URL);
    const data = (await res.json()) as ClassesManifest;
    if (!Array.isArray(data.classes) || data.classes.length === 0) {
      throw new Error("Invalid cropdoc_classes.json manifest");
    }
    return data.classes;
  })().catch((err) => {
    classesPromise = null;
    throw err;
  });
  return classesPromise;
}

async function getSession(): Promise<ort.InferenceSession> {
  configureOrt();
  sessionPromise ??= (async () => {
    const res = await fetchWithCache(MODEL_URL);
    const modelBuffer = await res.arrayBuffer();
    return ort.InferenceSession.create(new Uint8Array(modelBuffer), {
      executionProviders: ["wasm"],
    });
  })().catch((err) => {
    sessionPromise = null;
    throw err;
  });
  return sessionPromise;
}

function softmax(logits: Float32Array): number[] {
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
    for (let i = 0; i < probs.length; i++) {
      probs[i] /= sum;
    }
  }
  return probs;
}

async function handleWarm(id: number): Promise<void> {
  try {
    await Promise.all([
      getClasses(),
      fetchWithCache(REMEDIES_URL),
      fetchWithCache("/ort/ort-wasm-simd-threaded.mjs"),
      fetchWithCache("/ort/ort-wasm-simd-threaded.wasm"),
      getSession(),
    ]);
    const msg: WorkerWarmResult = { type: "warmed", id, ok: true };
    self.postMessage(msg);
  } catch (err) {
    const msg: WorkerWarmResult = {
      type: "warmed",
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(msg);
  }
}

async function handleInfer(req: WorkerInferRequest): Promise<void> {
  try {
    const [session, classes] = await Promise.all([getSession(), getClasses()]);
    const floatInput = new Float32Array(req.tensorBuffer);
    const inputName = session.inputNames[0] || "input";
    const outputName = session.outputNames[0] || "logits";
    const inputTensor = new ort.Tensor("float32", floatInput, [1, 3, 224, 224]);
    const outputs = await session.run({ [inputName]: inputTensor });
    const rawLogits = outputs[outputName]?.data as Float32Array | undefined;

    if (!rawLogits) {
      throw new Error("Missing logits output from offline ONNX model");
    }

    const probabilities = softmax(rawLogits);
    const msg: WorkerInferResult = {
      type: "result",
      id: req.id,
      classes,
      probabilities,
    };
    self.postMessage(msg);
  } catch (err) {
    const msg: WorkerErrorResult = {
      type: "error",
      id: req.id,
      message: err instanceof Error ? err.message : "Offline ONNX inference failed",
    };
    self.postMessage(msg);
  }
}

self.addEventListener("message", (event: MessageEvent<WorkerRequest>) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;

  queue = queue.then(async () => {
    if (data.type === "warm") {
      await handleWarm(data.id);
    } else if (data.type === "infer") {
      await handleInfer(data);
    }
  });
});
