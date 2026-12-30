import { useEffect, useRef, useState } from "react";
import { Loader2, MapPin, Search, X } from "lucide-react";
import { searchLocationNominatim } from "../api/client";

const DEBOUNCE_MS = 600;

export default function SearchBar({ onSelectLocation, onClearLocation }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(null);

  const containerRef = useRef(null);
  const timerRef = useRef(null);
  const requestIdRef = useRef(0);

  const runSearch = async (text) => {
    const trimmed = String(text || "").trim();
    if (trimmed.length < 2) {
      setResults([]);
      setOpen(false);
      setError(null);
      return;
    }

    const reqId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const items = await searchLocationNominatim(trimmed);
      if (reqId !== requestIdRef.current) return;
      setResults(items);
      setOpen(true);
    } catch {
      if (reqId !== requestIdRef.current) return;
      setError("Location search failed. Try again.");
      setResults([]);
      setOpen(true);
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  };

  const handleChange = (e) => {
    const val = e.target.value;
    setQuery(val);
    if (timerRef.current) clearTimeout(timerRef.current);

    if (!val.trim()) {
      setResults([]);
      setOpen(false);
      setError(null);
      onClearLocation?.();
      return;
    }

    timerRef.current = setTimeout(() => {
      runSearch(val);
    }, DEBOUNCE_MS);
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (timerRef.current) clearTimeout(timerRef.current);
      runSearch(query);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  const handleSelect = (item) => {
    setQuery(item.display_name.split(",")[0] || item.display_name);
    setOpen(false);
    setResults([]);
    onSelectLocation?.({
      lat: Number(item.lat),
      lon: Number(item.lon),
      bbox: Array.isArray(item.boundingbox)
        ? item.boundingbox.map(Number)
        : null,
      label: item.display_name,
      key: Date.now(),
    });
  };

  const handleClear = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    requestIdRef.current += 1;
    setQuery("");
    setResults([]);
    setOpen(false);
    setError(null);
    setLoading(false);
    onClearLocation?.();
  };

  useEffect(() => {
    const handleOutside = (event) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <div ref={containerRef} className="relative w-full max-w-xs sm:max-w-sm">
      <div className="flex items-center gap-2 rounded-xl border border-slate-700/80 bg-slate-950/92 px-3 py-2 shadow-2xl backdrop-blur-md transition focus-within:border-sky-500/80">
        <Search className="h-4 w-4 shrink-0 text-slate-400" />
        <input
          type="text"
          value={query}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            if (results.length > 0) setOpen(true);
          }}
          placeholder="Search city, street, or locality..."
          className="w-full bg-transparent text-xs text-slate-100 placeholder-slate-400 outline-none"
        />
        {loading && (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
        )}
        {query && !loading && (
          <button
            type="button"
            onClick={handleClear}
            aria-label="Clear search"
            className="rounded-md p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {open && (
        <div className="absolute left-0 right-0 top-full z-40 mt-1.5 overflow-hidden rounded-xl border border-slate-700/80 bg-slate-950/96 shadow-2xl backdrop-blur-md">
          {error ? (
            <div className="px-3 py-2.5 text-xs text-red-300">{error}</div>
          ) : results.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-slate-400">
              No matching locations found.
            </div>
          ) : (
            <ul className="max-h-60 divide-y divide-slate-800/80 overflow-y-auto">
              {results.map((item) => {
                const primary = item.display_name.split(",")[0];
                return (
                  <li key={`${item.place_id}-${item.osm_id}`}>
                    <button
                      type="button"
                      onClick={() => handleSelect(item)}
                      className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition hover:bg-slate-800/80"
                    >
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-slate-100">
                          {primary}
                        </div>
                        <div className="truncate text-[11px] text-slate-400">
                          {item.display_name}
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
