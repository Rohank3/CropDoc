import Link from "next/link";
import { ArrowLeft, ShieldCheck, Sprout } from "lucide-react";

export default function PrivacyPolicyPage() {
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
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-stone-900">Privacy Policy</h1>
              <p className="text-xs text-stone-500">CropDoc Agricultural Health &amp; Mandi Intelligence</p>
            </div>
          </div>

          <section className="space-y-2 text-sm text-stone-700 leading-relaxed">
            <h2 className="text-base font-bold text-stone-900">1. Information We Process</h2>
            <p>
              <strong>Leaf Photos:</strong> Uploaded crop leaf images are analyzed in memory to detect foliar diseases and are only stored if you explicitly save a scan locally or choose to sync your history via optional Google Sign-In.
            </p>
            <p>
              <strong>Location (GPS):</strong> If granted browser permission, GPS coordinates are used strictly to fetch local agro-weather advisories and resolve your nearest APMC mandi state.
            </p>
            <p>
              <strong>Optional Google Sign-In:</strong> When you sign in with Google via Supabase Authentication, CropDoc accesses only your basic profile name, email address, and avatar to associate your cloud-synced scan history and farm preferences.
            </p>
          </section>

          <section className="space-y-2 text-sm text-stone-700 leading-relaxed">
            <h2 className="text-base font-bold text-stone-900">2. Local-First Storage &amp; Security</h2>
            <p>
              Scan history works offline without login using your browser&apos;s LocalStorage and IndexedDB. Cloud sync uses Supabase Row-Level Security (RLS) so only your authenticated account can read or modify your synced records. We do not sell personal data or images to third parties.
            </p>
          </section>

          <section className="space-y-2 text-sm text-stone-700 leading-relaxed">
            <h2 className="text-base font-bold text-stone-900">3. Data Deletion &amp; Contact</h2>
            <p>
              You can clear local scans anytime from the <strong>Saved Scans</strong> tab. For questions or cloud record removal requests, contact the project maintainer via the{" "}
              <a
                href="https://github.com/Rohank3/CropDoc"
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-emerald-800 underline"
              >
                CropDoc GitHub repository
              </a>
              .
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
