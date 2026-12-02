"use client";

import React, { useState, useEffect, useRef, useId, useCallback } from "react";
import { MapPin, Search, X, Loader2, Navigation } from "lucide-react";
import { Language, LocationSearchResult } from "@/types";
import { searchIndianLocations } from "@/lib/api";

interface LocationComboboxProps {
  lang: Language;
  label: string;
  value: string;
  stateFilter?: string;
  placeholder?: string;
  helperText?: string;
  fallbackDistricts?: string[];
  allowAllOption?: boolean;
  allOptionLabel?: string;
  onSelectLocation: (loc: LocationSearchResult) => void;
  onClearToAll?: () => void;
  onFreeTextChange?: (text: string) => void;
  onSubmitFreeText?: (text: string) => void;
  disabled?: boolean;
}

const KIND_LABELS: Record<string, { en: string; hi: string; badgeClass: string }> = {
  district: {
    en: "District",
    hi: "ज़िला",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  city: {
    en: "Town / City",
    hi: "शहर / कस्बा",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
  },
  mandi: {
    en: "APMC Mandi",
    hi: "मंडी",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
  },
  village: {
    en: "Village / PO",
    hi: "गाँव",
    badgeClass: "bg-stone-100 text-stone-700 border-stone-200",
  },
  pincode: {
    en: "PIN",
    hi: "पिन",
    badgeClass: "bg-purple-50 text-purple-800 border-purple-200",
  },
};

export function LocationCombobox({
  lang,
  label,
  value,
  stateFilter,
  placeholder,
  helperText,
  fallbackDistricts = [],
  allowAllOption = false,
  allOptionLabel,
  onSelectLocation,
  onClearToAll,
  onFreeTextChange,
  onSubmitFreeText,
  disabled = false,
}: LocationComboboxProps) {
  const inputId = useId();
  const listboxId = useId();
  const helpId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [draftQuery, setDraftQuery] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [results, setResults] = useState<LocationSearchResult[]>([]);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [flipUp, setFlipUp] = useState<boolean>(false);

  const query = draftQuery !== null ? draftQuery : value === "All" ? "" : value;

  const computeDropdownPlacement = useCallback(() => {
    if (!containerRef.current || typeof window === "undefined") return;
    const rect = containerRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    setFlipUp(spaceBelow < 260 && spaceAbove > spaceBelow);
  }, []);

  const buildOfflineFallback = useCallback(
    (q: string): LocationSearchResult[] => {
      const clean = q.trim().toLowerCase();
      const targetState = stateFilter && stateFilter !== "All" ? stateFilter : "";
      const filtered = fallbackDistricts
        .filter((d) => !clean || d.toLowerCase().includes(clean))
        .slice(0, 15);
      return filtered.map((d) => ({
        id: `offline-${targetState || "in"}-${d}`,
        name: d,
        district: d,
        state: targetState,
        kind: "district",
        source: "offline_list",
      }));
    },
    [fallbackDistricts, stateFilter]
  );

  // Debounced backend SQLite FTS5 + live village/PIN lookup
  useEffect(() => {
    if (!isOpen) return;

    const timer = window.setTimeout(async () => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;
      setIsSearching(true);

      try {
        const fetched = await searchIndianLocations(
          {
            q: query.trim(),
            state: stateFilter && stateFilter !== "All" ? stateFilter : undefined,
            includeVillages: true,
            limit: 16,
          },
          controller.signal
        );
        setResults(fetched.length > 0 ? fetched : buildOfflineFallback(query));
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        setResults(buildOfflineFallback(query));
      } finally {
        setIsSearching(false);
      }
    }, query.trim().length >= 3 ? 160 : 80);

    return () => {
      window.clearTimeout(timer);
    };
  }, [query, stateFilter, isOpen, buildOfflineFallback]);

  // Close on click outside
  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setActiveIndex(-1);
        setDraftQuery(null);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, []);

  const totalOptions = (allowAllOption ? 1 : 0) + results.length;

  const commitSelection = (loc: LocationSearchResult) => {
    setDraftQuery(null);
    setIsOpen(false);
    setActiveIndex(-1);
    onSelectLocation(loc);
  };

  const commitClearToAll = () => {
    setDraftQuery(null);
    setIsOpen(false);
    setActiveIndex(-1);
    onClearToAll?.();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // IME safety: never intercept Enter while Devanagari/IME composition is active
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) {
        computeDropdownPlacement();
        setIsOpen(true);
      }
      if (totalOptions > 0) {
        setActiveIndex((prev) => (prev + 1) % totalOptions);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (isOpen && totalOptions > 0) {
        setActiveIndex((prev) => (prev <= 0 ? totalOptions - 1 : prev - 1));
      }
    } else if (e.key === "Escape") {
      setIsOpen(false);
      setActiveIndex(-1);
      setDraftQuery(null);
    } else if (e.key === "Enter") {
      if (isOpen && activeIndex >= 0) {
        e.preventDefault();
        if (allowAllOption && activeIndex === 0) {
          commitClearToAll();
        } else {
          const idx = allowAllOption ? activeIndex - 1 : activeIndex;
          const item = results[idx];
          if (item) commitSelection(item);
        }
      } else if (isOpen && results.length > 0 && query.trim()) {
        e.preventDefault();
        commitSelection(results[0]);
      } else if (onSubmitFreeText && query.trim()) {
        e.preventDefault();
        setIsOpen(false);
        setDraftQuery(null);
        onSubmitFreeText(query.trim());
      }
    }
  };

  const activeDescendantId =
    isOpen && activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined;

  return (
    <div ref={containerRef} className="relative w-full">
      <label
        htmlFor={inputId}
        className="block text-xs font-bold text-stone-700 mb-1.5"
      >
        {label}
      </label>

      {helperText && (
        <p id={helpId} className="text-[11px] text-stone-500 mb-1.5">
          {helperText}
        </p>
      )}

      <div className="relative flex items-center">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3.5 h-4 w-4 text-stone-400"
        />
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-activedescendant={activeDescendantId}
          aria-autocomplete="list"
          aria-describedby={helperText ? helpId : undefined}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={disabled}
          value={query}
          onFocus={() => {
            computeDropdownPlacement();
            setDraftQuery(value === "All" ? "" : value);
            setIsOpen(true);
          }}
          onChange={(e) => {
            const val = e.target.value;
            setDraftQuery(val);
            setActiveIndex(-1);
            if (!isOpen) {
              computeDropdownPlacement();
              setIsOpen(true);
            }
            onFreeTextChange?.(val);
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            placeholder ||
            (lang === "hi"
              ? "गाँव, शहर, ज़िला या 6-अंक पिन लिखें..."
              : "Type village, city, district, or PIN...")
          }
          className="w-full min-h-[44px] rounded-xl border border-stone-300 bg-white pl-9 pr-9 py-2 text-base sm:text-sm font-medium text-stone-800 shadow-2xs transition-colors focus:border-emerald-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50 disabled:bg-stone-50"
        />

        {isSearching ? (
          <Loader2
            aria-hidden="true"
            className="absolute right-3 h-4 w-4 animate-spin text-emerald-600"
          />
        ) : query ? (
          <button
            type="button"
            onClick={() => {
              setDraftQuery("");
              setActiveIndex(-1);
              if (allowAllOption && onClearToAll) {
                onClearToAll();
              } else {
                onFreeTextChange?.("");
              }
              inputRef.current?.focus();
            }}
            aria-label={lang === "hi" ? "स्थान साफ़ करें" : "Clear location"}
            className="absolute right-2 flex h-7 w-7 items-center justify-center rounded-lg text-stone-400 hover:bg-stone-100 hover:text-stone-700 focus-visible:outline-2 focus-visible:outline-emerald-600 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>

      {/* Screen reader status announcement (polite, non-intrusive) */}
      <div className="sr-only" aria-live="polite" role="status">
        {isOpen && !isSearching
          ? `${results.length} matching Indian locations`
          : ""}
      </div>

      {isOpen && (
        <ul
          id={listboxId}
          role="listbox"
          aria-label={label}
          className={`absolute left-0 right-0 z-50 max-h-68 overflow-y-auto rounded-2xl border border-stone-200 bg-white p-1.5 shadow-xl ${
            flipUp ? "bottom-full mb-1.5" : "top-full mt-1.5"
          }`}
        >
          {allowAllOption && (
            <li
              id={`${listboxId}-opt-0`}
              role="option"
              aria-selected={value === "All" || !value}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={commitClearToAll}
                className={`flex w-full min-h-[44px] items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-semibold transition-colors cursor-pointer ${
                  activeIndex === 0
                    ? "bg-emerald-50 text-emerald-950"
                    : "text-stone-700 hover:bg-stone-50"
                }`}
              >
                <span className="flex items-center gap-2">
                  <Navigation className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                  <span>
                    {allOptionLabel ||
                      (lang === "hi" ? "सभी ज़िले (All Districts)" : "All Districts")}
                  </span>
                </span>
              </button>
            </li>
          )}

          {results.length === 0 && !isSearching && (
            <li className="px-3 py-4 text-center text-xs text-stone-500">
              {lang === "hi"
                ? "कोई स्थान नहीं मिला। सही स्पेलिंग, ज़िला या 6-अंकीय पिन कोड लिखें।"
                : "No matching town or village found. Try a nearby district or 6-digit PIN code."}
            </li>
          )}

          {results.map((loc, idx) => {
            const optionIdx = allowAllOption ? idx + 1 : idx;
            const isHighlighted = activeIndex === optionIdx;
            const kindMeta = KIND_LABELS[loc.kind] || KIND_LABELS.village;
            return (
              <li
                key={loc.id}
                id={`${listboxId}-opt-${optionIdx}`}
                role="option"
                aria-selected={isHighlighted}
              >
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => commitSelection(loc)}
                  className={`flex w-full min-h-[44px] items-center justify-between gap-2 rounded-xl px-3 py-2 text-left transition-colors cursor-pointer ${
                    isHighlighted
                      ? "bg-emerald-50 text-emerald-950"
                      : "text-stone-800 hover:bg-stone-50"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                      <span className="truncate text-xs sm:text-sm font-semibold text-stone-900">
                        {loc.name}
                      </span>
                      {loc.pincode && (
                        <span className="text-[10px] font-mono text-stone-500">
                          ({loc.pincode})
                        </span>
                      )}
                    </div>
                    <p className="truncate pl-5 text-[11px] text-stone-500">
                      {loc.district && loc.district.toLowerCase() !== loc.name.toLowerCase()
                        ? `${loc.district}, ${loc.state}`
                        : loc.state}
                    </p>
                  </div>

                  <span
                    className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${kindMeta.badgeClass}`}
                  >
                    {lang === "hi" ? kindMeta.hi : kindMeta.en}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
