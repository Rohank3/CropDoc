import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, "..");
const srcDir = join(rootDir, "node_modules", "onnxruntime-web", "dist");
const destDir = join(rootDir, "public", "ort");

const FILES = [
  "ort-wasm-simd-threaded.wasm",
  "ort-wasm-simd-threaded.mjs",
];

if (!existsSync(srcDir)) {
  console.warn("[sync-ort] onnxruntime-web dist folder not found yet, skipping.");
  process.exit(0);
}

mkdirSync(destDir, { recursive: true });

for (const file of FILES) {
  const from = join(srcDir, file);
  const to = join(destDir, file);
  if (!existsSync(from)) {
    throw new Error(`[sync-ort] Missing expected asset: ${from}`);
  }
  copyFileSync(from, to);
}

console.log(`[sync-ort] Synced ${FILES.length} ONNX WebAssembly runtime assets to public/ort/`);
