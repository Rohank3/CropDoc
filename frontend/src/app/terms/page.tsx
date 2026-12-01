import Link from "next/link";
import { ArrowLeft, FileText, Sprout } from "lucide-react";

export default function TermsOfServicePage() {
  return (
    <div className="min-h-screen bg-[#F8FAF8] text-stone-900 flex flex-col font-sans">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4 sm:px-6">
          <Link href="/" className="flex items-center gap-2 font-bold text-stone-900 hover:text-emerald-800 transition-colors">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-800 text-white">
              <Sprout className="h-4 w-4" />
            </div>
            <span>CropDoc</span>
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to App</span>
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
        <div className="rounded-3xl border border-stone-200 bg-white p-6 sm:p-8 shadow-xs space-y-6">
          <div className="flex items-center gap-3 border-b border-stone-100 pb-4">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-800">
              <FileText className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-stone-900">Terms of Service</h1>
              <p className="text-xs text-stone-500">CropDoc Agricultural Health &amp; Mandi Intelligence</p>
            </div>
          </div>

          <section className="space-y-2 text-sm text-stone-700 leading-relaxed">
            <h2 className="text-base font-bold text-stone-900">1. Educational &amp; Advisory Use</h2>
            <p>
              CropDoc is an academic/prototype agricultural decision-support tool combining computer vision diagnostics, CIBRC reference dosages, weather spray windows, and APMC mandi reference/open-data feeds. Always verify chemical dosages, Pre-Harvest Intervals (PHI), and local crop advisories with your nearest Krishi Vigyan Kendra (KVK) officer or product label before field application.
            </p>
          </section>

          <section className="space-y-2 text-sm text-stone-700 leading-relaxed">
            <h2 className="text-base font-bold text-stone-900">2. Acceptable Use</h2>
            <p>
              You agree to upload valid agricultural plant imagery and not attempt to abuse, overload, or bypass rate limits on diagnostic and text-to-speech endpoints.
            </p>
          </section>

          <section className="space-y-2 text-sm text-stone-700 leading-relaxed">
            <h2 className="text-base font-bold text-stone-900">3. Service Availability</h2>
            <p>
              External third-party services (Agmarknet data.gov.in, OpenWeatherMap, Gemini AI, and Supabase sync) may fall back to cached or offline datasets when unavailable. CropDoc is provided &ldquo;as is&rdquo; without warranty.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
