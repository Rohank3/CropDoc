"use client";

import React, { useState, useEffect, useRef, useId, useMemo, useCallback } from "react";
import { Sprout, Search, Plus, X, Check } from "lucide-react";
import { CropOption, Language } from "@/types";
import { DEFAULT_CROP_CATALOG } from "@/lib/indiaRegions";

interface CropComboboxProps {
  lang: Language;
  label: string;
  mode: "filter" | "add";
  value?: string;
  catalog?: CropOption[];
  customCrops?: string[];
  selectedCrops?: string[];
  placeholder?: string;
  onSelectCrop: (cropName: string, isCustom: boolean) => void;
  onClearToAll?: () => void;
}

export function CropCombobox({
  lang,
  label,
  mode,
  value = "",
  catalog,
  customCrops = [],
  selectedCrops = [],
  placeholder,
  onSelectCrop,
  onClearToAll,
}: CropComboboxProps) {
  const inputId = useId();
  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [draftQuery, setDraftQuery] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [flipUp, setFlipUp] = useState<boolean>(false);

  const query =
    mode === "filter"
      ? draftQuery !== null
        ? draftQuery
        : value === "All"
          ? ""
          : value
      : draftQuery ?? "";

  const computeDropdownPlacement = useCallback(() => {
    if (!containerRef.current || typeof window === "undefined") return;
    const rect = containerRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    setFlipUp(spaceBelow < 260 && spaceAbove > spaceBelow);
  }, []);

  // Merge backend catalog (or fallback) + user-saved custom crops without duplicates
  const mergedCatalog = useMemo<CropOption[]>(() => {
    const base = catalog && catalog.length > 0 ? catalog : DEFAULT_CROP_CATALOG;
    const map = new Map<string, CropOption>();
    for (const item of base) {
      map.set(item.name.toLowerCase(), item);
    }
    for (const custom of customCrops) {
      const clean = custom.trim();
      if (clean && !map.has(clean.toLowerCase())) {
        map.set(clean.toLowerCase(), {
          name: clean,
          name_hi: clean,
          aliases: [],
          is_custom: true,
        });
      }
    }
    return Array.from(map.values());
  }, [catalog, customCrops]);

  const filteredOptions = useMemo<CropOption[]>(() => {
    const cleanQ = query.trim().toLowerCase();
    if (!cleanQ) {
      return mergedCatalog.slice(0, 35);
    }

    const scored: Array<{ tier: number; item: CropOption }> = [];
    for (const item of mergedCatalog) {
      const en = item.name.toLowerCase();
      const hi = (item.name_hi || "").toLowerCase();
      const aliases = (item.aliases || []).map((a) => a.toLowerCase());

      if (en === cleanQ || aliases.includes(cleanQ)) {
        scored.push({ tier: 0, item });
      } else if (en.startsWith(cleanQ) || aliases.some((a) => a.startsWith(cleanQ))) {
        scored.push({ tier: 1, item });
      } else if (en.includes(cleanQ) || hi.includes(cleanQ) || aliases.some((a) => a.includes(cleanQ))) {
        scored.push({ tier: 2, item });
      }
    }

    scored.sort((a, b) => a.tier - b.tier || a.item.name.localeCompare(b.item.name));
    return scored.slice(0, 25).map((s) => s.item);
  }, [query, mergedCatalog]);

  const cleanTrimmed = query.trim();
  const hasExactMatch = useMemo(() => {
    if (!cleanTrimmed) return true;
    const low = cleanTrimmed.toLowerCase();
    return mergedCatalog.some((c) => c.name.toLowerCase() === low);
  }, [cleanTrimmed, mergedCatalog]);

  const showAddCustomOption = Boolean(cleanTrimmed && !hasExactMatch);
  const showAllOption = mode === "filter";
  const totalRows =
    (showAllOption ? 1 : 0) + filteredOptions.length + (showAddCustomOption ? 1 : 0);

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

  const handleChoose = (cropName: string, isCustom: boolean) => {
    setDraftQuery(null);
    setIsOpen(false);
    setActiveIndex(-1);
    onSelectCrop(cropName, isCustom);
  };

  const handleChooseAll = () => {
    setDraftQuery(null);
    setIsOpen(false);
    setActiveIndex(-1);
    onClearToAll?.();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) {
        computeDropdownPlacement();
        setIsOpen(true);
      }
      if (totalRows > 0) {
        setActiveIndex((prev) => (prev + 1) % totalRows);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (isOpen && totalRows > 0) {
        setActiveIndex((prev) => (prev <= 0 ? totalRows - 1 : prev - 1));
      }
    } else if (e.key === "Escape") {
      setIsOpen(false);
      setActiveIndex(-1);
      setDraftQuery(null);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (isOpen && activeIndex >= 0) {
        let cursor = activeIndex;
        if (showAllOption) {
          if (cursor === 0) {
            handleChooseAll();
            return;
          }
          cursor -= 1;
        }
        if (cursor < filteredOptions.length) {
          const item = filteredOptions[cursor];
          handleChoose(item.name, Boolean(item.is_custom));
          return;
        }
        if (showAddCustomOption) {
          handleChoose(cleanTrimmed, true);
          return;
        }
      } else if (cleanTrimmed) {
        if (filteredOptions.length > 0 && filteredOptions[0].name.toLowerCase() === cleanTrimmed.toLowerCase()) {
          handleChoose(filteredOptions[0].name, Boolean(filteredOptions[0].is_custom));
        } else if (filteredOptions.length === 1 && mode === "filter") {
          handleChoose(filteredOptions[0].name, Boolean(filteredOptions[0].is_custom));
        } else {
          handleChoose(cleanTrimmed, !hasExactMatch);
        }
      }
    }
  };

  const activeDescendantId =
    isOpen && activeIndex >= 0 ? `${listboxId}-crop-${activeIndex}` : undefined;

  return (
    <div ref={containerRef} className="relative w-full">
      <label
        htmlFor={inputId}
        className="block text-xs font-bold text-stone-700 mb-1.5"
      >
        {label}
      </label>

      <div className="relative flex items-center gap-2">
        <div className="relative flex-1 flex items-center">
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
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={query}
            onFocus={() => {
              computeDropdownPlacement();
              if (mode === "filter") {
                setDraftQuery(value === "All" ? "" : value);
              }
              setIsOpen(true);
            }}
            onChange={(e) => {
              setDraftQuery(e.target.value);
              setActiveIndex(-1);
              if (!isOpen) {
                computeDropdownPlacement();
                setIsOpen(true);
              }
            }}
            onKeyDown={handleKeyDown}
            placeholder={
              placeholder ||
              (lang === "hi"
                ? "कोई भी फसल खोजें या नई जोड़ें..."
                : "Search or type any crop (e.g. Banana, Jeera)...")
            }
            className="w-full min-h-[44px] rounded-xl border border-stone-300 bg-white pl-9 pr-9 py-2 text-base sm:text-sm font-medium text-stone-800 shadow-2xs transition-colors focus:border-emerald-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          />

          {query && (
            <button
              type="button"
              onClick={() => {
                setDraftQuery("");
                setActiveIndex(-1);
                if (mode === "filter" && onClearToAll) {
                  onClearToAll();
                }
                inputRef.current?.focus();
              }}
              aria-label={lang === "hi" ? "फसल साफ़ करें" : "Clear crop"}
              className="absolute right-2 flex h-7 w-7 items-center justify-center rounded-lg text-stone-400 hover:bg-stone-100 hover:text-stone-700 focus-visible:outline-2 focus-visible:outline-emerald-600 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {mode === "add" && cleanTrimmed && (
          <button
            type="button"
            onClick={() => handleChoose(cleanTrimmed, !hasExactMatch)}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>{lang === "hi" ? "जोड़ें" : "Add"}</span>
          </button>
        )}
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
          {showAllOption && (
            <li
              id={`${listboxId}-crop-0`}
              role="option"
              aria-selected={value === "All" || !value}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleChooseAll}
                className={`flex w-full min-h-[44px] items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-semibold transition-colors cursor-pointer ${
                  activeIndex === 0
                    ? "bg-emerald-50 text-emerald-950"
                    : "text-stone-700 hover:bg-stone-50"
                }`}
              >
                <span className="flex items-center gap-2">
                  <Sprout className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                  <span>{lang === "hi" ? "सभी फसलें (All Crops)" : "All Crops"}</span>
                </span>
              </button>
            </li>
          )}

          {filteredOptions.map((crop, idx) => {
            const optionIdx = (showAllOption ? 1 : 0) + idx;
            const isHighlighted = activeIndex === optionIdx;
            const isSelected =
              mode === "add"
                ? selectedCrops.some((c) => c.toLowerCase() === crop.name.toLowerCase())
                : value.toLowerCase() === crop.name.toLowerCase();

            return (
              <li
                key={crop.name}
                id={`${listboxId}-crop-${optionIdx}`}
                role="option"
                aria-selected={isSelected}
              >
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleChoose(crop.name, Boolean(crop.is_custom))}
                  className={`flex w-full min-h-[44px] items-center justify-between gap-2 rounded-xl px-3 py-2 text-left transition-colors cursor-pointer ${
                    isHighlighted
                      ? "bg-emerald-50 text-emerald-950"
                      : "text-stone-800 hover:bg-stone-50"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <span className="block truncate text-xs sm:text-sm font-semibold text-stone-900">
                      {lang === "hi" && crop.name_hi && crop.name_hi !== crop.name
                        ? `${crop.name_hi} (${crop.name})`
                        : crop.name}
                    </span>
                    {lang === "en" && crop.name_hi && crop.name_hi !== crop.name && (
                      <span className="block truncate text-[11px] text-stone-500">
                        {crop.name_hi}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {crop.is_custom && (
                      <span className="rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                        {lang === "hi" ? "कस्टम" : "Custom"}
                      </span>
                    )}
                    {isSelected && <Check className="h-3.5 w-3.5 text-emerald-700" />}
                  </div>
                </button>
              </li>
            );
          })}

          {showAddCustomOption && (
            <li
              id={`${listboxId}-crop-${(showAllOption ? 1 : 0) + filteredOptions.length}`}
              role="option"
              aria-selected={false}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleChoose(cleanTrimmed, true)}
                className={`flex w-full min-h-[44px] items-center gap-2 rounded-xl border border-dashed border-emerald-300 bg-emerald-50/70 px-3 py-2 text-left text-xs font-bold text-emerald-900 transition-colors hover:bg-emerald-100/80 cursor-pointer ${
                  activeIndex === (showAllOption ? 1 : 0) + filteredOptions.length
                    ? "ring-2 ring-emerald-500"
                    : ""
                }`}
              >
                <Plus className="h-4 w-4 text-emerald-700 shrink-0" />
                <span>
                  {lang === "hi"
                    ? `"${cleanTrimmed}" को नई फसल के रूप में जोड़ें और खोजें`
                    : `Add & search "${cleanTrimmed}" as custom crop`}
                </span>
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
