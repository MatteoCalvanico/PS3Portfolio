import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Continent } from "./data/travel-data";
import {
  formatCoordinates,
  loadRegionWorld,
  loadWorldDataset,
  searchCountries,
  searchPlaces,
  type CountryFilter,
  type CountryRecord,
  type RegionRecord,
} from "./model/world-data";
import TravelGlobeCanvas, {
  type TravelGlobeCanvasHandle,
} from "./components/travel-globe-canvas";
import "./travel-globe.css";

interface TravelGlobeDialogProps {
  reducedMotion: boolean;
  onClose: () => void;
}

type Place = CountryRecord | RegionRecord;
const SEARCH_LIMIT = 60;

function visitStatus(place: Place, country: CountryRecord) {
  if (place.visited) return { label: "Visited", className: "visited" };
  if (country.visited)
    return { label: "Country visited", className: "country-visited" };
  return { label: "Not yet visited", className: "" };
}

function PlaceDetails({
  country,
  region,
  onSelect,
  onCenter,
  onClose,
}: {
  country: CountryRecord;
  region: RegionRecord | null;
  onSelect: (place: Place) => void;
  onCenter?: () => void;
  onClose: () => void;
}) {
  const place = region ?? country;
  const visitedRegions = country.regions.filter((item) => item.visited);
  const status = visitStatus(place, country);

  return (
    <article
      className="travel-country-card"
      aria-labelledby="travel-detail-title"
    >
      <div className="travel-card-top">
        <span className={`travel-card-pill ${status.className}`}>
          <span
            className={`travel-status-dot ${status.className}`}
            aria-hidden="true"
          />
          {status.label}
        </span>
        <button
          type="button"
          className="travel-card-close"
          aria-label="Clear selection"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <h2 id="travel-detail-title" aria-live="polite">
        {place.name}
        {region
          ? ` · ${country.name}`
          : country.isoAlpha2
            ? ` (${country.isoAlpha2})`
            : ""}
      </h2>
      <p className="travel-card-meta">
        {country.continent}
        {country.microstate ? " · Microstate beacon" : ""} ·{" "}
        {formatCoordinates(place.lat, place.lon)}
      </p>
      {country.regions.length > 0 && (
        <div className="travel-region-progress">
          <label htmlFor="travel-region-progress">
            {visitedRegions.length} / {country.regions.length} regions{" "}
            {country.visited && !visitedRegions.length ? "recorded" : "visited"}
          </label>
          <progress
            id="travel-region-progress"
            value={visitedRegions.length}
            max={country.regions.length}
          />
          {visitedRegions.length > 0 && (
            <div
              className="travel-region-chips"
              role="group"
              aria-label={`Visited regions in ${country.name}`}
            >
              {visitedRegions.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={item.key === region?.key}
                  onClick={() => onSelect(item)}
                >
                  {item.name}
                </button>
              ))}
            </div>
          )}
          <select
            aria-label={`Explore a region in ${country.name}`}
            value={region?.key ?? ""}
            onChange={(event) => {
              const next = country.regions.find(
                (item) => item.key === event.target.value,
              );
              onSelect(next ?? country);
            }}
          >
            <option value="">
              {region ? `View all of ${country.name}` : "Explore a region…"}
            </option>
            {country.regions.map((item) => (
              <option key={item.key} value={item.key}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {onCenter && (
        <div className="travel-card-actions">
          <button type="button" onClick={onCenter}>
            Center on globe
          </button>
        </div>
      )}
    </article>
  );
}

export default function TravelGlobeDialog({
  reducedMotion,
  onClose,
}: TravelGlobeDialogProps) {
  const [dataset, setDataset] = useState(loadWorldDataset);
  const [regionStatus, setRegionStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [attempt, setAttempt] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const canvasHandleRef = useRef<TravelGlobeCanvasHandle>(null);
  const resultsRef = useRef<HTMLUListElement>(null);
  const panelToggleRef = useRef<HTMLButtonElement>(null);

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CountryFilter>("visited");
  const [continentFilter, setContinentFilter] = useState<Continent | "all">(
    "all",
  );
  const [selection, setSelection] = useState<{
    countryKey: string;
    regionKey?: string;
  } | null>(null);
  const [autoRotate, setAutoRotate] = useState(() => !reducedMotion);
  const [webglFailed, setWebglFailed] = useState(false);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);

  useEffect(() => {
    let active = true;
    loadRegionWorld().then(
      (world) => {
        if (active) {
          setDataset(world);
          setRegionStatus("ready");
        }
      },
      () => {
        if (active) setRegionStatus("error");
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const searching = Boolean(query.trim());
  // Keep the country filters for browsing and search all places as soon as the user types.
  const effectiveFilter: CountryFilter = searching ? "all" : filter;

  const countriesByKey = useMemo(
    () => new Map(dataset.countries.map((country) => [country.key, country])),
    [dataset.countries],
  );
  const selectedCountry = selection
    ? (countriesByKey.get(selection.countryKey) ?? null)
    : null;
  const selectedRegion =
    selectedCountry?.regions.find(
      (item) => item.key === selection?.regionKey,
    ) ?? null;
  const matches = useMemo(() => {
    if (!searching)
      return searchCountries(
        dataset.countries,
        "",
        effectiveFilter,
        continentFilter,
      );
    if (continentFilter === "all")
      return searchPlaces(dataset, query, SEARCH_LIMIT + 1);
    return searchPlaces(dataset, query, Infinity).filter((place) => {
      const country =
        "countryKey" in place ? countriesByKey.get(place.countryKey) : place;
      return country?.continent === continentFilter;
    });
  }, [
    dataset,
    searching,
    query,
    effectiveFilter,
    continentFilter,
    countriesByKey,
  ]);
  const visiblePlaces = searching ? matches.slice(0, SEARCH_LIMIT) : matches;

  function handleSelect(place: Place | null) {
    if (!place) {
      setSelection(null);
      return;
    }
    if (place.key === (selectedRegion ?? selectedCountry)?.key) {
      canvasHandleRef.current?.flyToCountry(place);
    }
    setSelection(
      "countryKey" in place
        ? { countryKey: place.countryKey, regionKey: place.key }
        : { countryKey: place.key },
    );
    setAutoRotate(false);
    if (mobilePanelOpen) {
      panelToggleRef.current?.focus();
      setMobilePanelOpen(false);
    }
  }

  const handleUserInteract = useCallback(() => {
    setAutoRotate(false);
  }, []);

  const handleResetView = useCallback(() => {
    setSelection(null);
    canvasHandleRef.current?.resetView();
  }, []);

  const { stats } = dataset;
  const waitingForMap = regionStatus === "loading" && attempt === 0;
  const hasCanvas = !webglFailed && !waitingForMap;

  return (
    <dialog
      ref={dialogRef}
      className="travel-globe-dialog"
      aria-labelledby="travel-globe-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="travel-globe-toolbar">
        <button
          type="button"
          className="travel-globe-exit"
          onClick={onClose}
          aria-label="Back to Travel"
        >
          <span className="controller-symbol circle" aria-hidden="true">
            ○
          </span>
          Back to Travel <kbd>Esc</kbd>
        </button>

        <div className="travel-globe-heading">
          <h1 id="travel-globe-title">Travel Globe</h1>
          <p>
            {stats.visitedCount} countries visited ·{" "}
            {regionStatus === "ready" &&
              `${stats.visitedRegionCount} regions · `}
            {stats.visitedContinents} continents · {stats.worldPercentage}% of
            the world
          </p>
        </div>

        <div className="travel-globe-actions">
          <button
            type="button"
            className="travel-panel-toggle"
            ref={panelToggleRef}
            aria-expanded={mobilePanelOpen}
            aria-controls="travel-explorer"
            onClick={() => setMobilePanelOpen((open) => !open)}
          >
            {mobilePanelOpen ? "Hide list" : "Explore"}
          </button>
          <button
            type="button"
            className="travel-action-autorotate"
            disabled={reducedMotion || !hasCanvas}
            aria-pressed={autoRotate && !reducedMotion}
            onClick={() => setAutoRotate((value) => !value)}
          >
            Auto-rotate
          </button>
          <button type="button" disabled={!hasCanvas} onClick={handleResetView}>
            Reset view
          </button>
        </div>
      </header>

      <div className="travel-globe-body">
        {mobilePanelOpen ? (
          <button
            type="button"
            className="travel-sidebar-backdrop"
            aria-label="Close explorer"
            onClick={() => setMobilePanelOpen(false)}
          />
        ) : null}
        <aside
          id="travel-explorer"
          className={`travel-sidebar ${mobilePanelOpen ? "open" : ""}`}
          aria-label="Travel statistics and place search"
        >
          <section className="travel-stats" aria-label="Travel statistics">
            <div className="travel-stats-grid">
              <div className="travel-stat-tile">
                <span className="travel-stat-value accent">
                  {stats.visitedCount}
                </span>
                <span className="travel-stat-label">Countries</span>
              </div>
              <div className="travel-stat-tile">
                <span className="travel-stat-value accent">
                  {regionStatus === "ready" ? stats.visitedRegionCount : "—"}
                </span>
                <span className="travel-stat-label">Regions</span>
              </div>
              <div className="travel-stat-tile">
                <span className="travel-stat-value">
                  {stats.visitedContinents}/{stats.totalInhabitedContinents}
                </span>
                <span className="travel-stat-label">Continents</span>
              </div>
              <div className="travel-stat-tile">
                <span className="travel-stat-value">
                  {stats.worldPercentage}%
                </span>
                <span className="travel-stat-label">World map</span>
              </div>
            </div>

            <div
              className="travel-continents"
              role="group"
              aria-label="Filter by continent"
            >
              {stats.byContinent.map((entry) => {
                const ratio =
                  entry.total > 0
                    ? Math.round((entry.visited / entry.total) * 100)
                    : 0;
                const active = continentFilter === entry.continent;
                return (
                  <button
                    key={entry.continent}
                    type="button"
                    className="travel-continent-chip"
                    aria-pressed={active}
                    onClick={() =>
                      setContinentFilter((current) =>
                        current === entry.continent ? "all" : entry.continent,
                      )
                    }
                  >
                    <span className="travel-continent-row">
                      <span className="travel-continent-name">
                        {entry.continent}
                      </span>
                      <span
                        className={`travel-continent-count ${entry.visited > 0 ? "has-visited" : ""}`}
                      >
                        {entry.visited}/{entry.total}
                      </span>
                    </span>
                    <span className="travel-continent-bar" aria-hidden="true">
                      <span
                        className="travel-continent-fill"
                        style={{ width: `${ratio}%` }}
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <div className="travel-search-block">
            <div className="travel-search-field">
              <input
                type="search"
                className="travel-search-input"
                value={query}
                placeholder="Search countries and regions…"
                aria-label="Search countries and regions"
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  // Capture Escape while search has text so it clears the search
                  // instead of closing the entire fullscreen modal dialog.
                  if (event.key === "Escape" && query.length > 0) {
                    event.preventDefault();
                    event.stopPropagation();
                    setQuery("");
                    return;
                  }
                  if (event.key === "ArrowDown" && visiblePlaces.length > 0) {
                    event.preventDefault();
                    resultsRef.current?.querySelector("button")?.focus();
                  } else if (event.key === "Enter" && visiblePlaces[0]) {
                    event.preventDefault();
                    handleSelect(visiblePlaces[0]);
                  }
                }}
              />
            </div>

            <div
              className="travel-filter-row"
              role="group"
              aria-label="Country list filter"
            >
              <button
                type="button"
                className="travel-filter-tab"
                aria-pressed={effectiveFilter === "visited"}
                onClick={() => {
                  setFilter("visited");
                  setQuery("");
                }}
              >
                Visited ({stats.visitedCount})
              </button>
              <button
                type="button"
                className="travel-filter-tab"
                aria-pressed={effectiveFilter === "all"}
                onClick={() => {
                  setFilter("all");
                }}
              >
                All ({stats.totalCount})
              </button>
            </div>

            {continentFilter !== "all" ? (
              <div className="travel-active-continent">
                <span>Continent: {continentFilter}</span>
                <button type="button" onClick={() => setContinentFilter("all")}>
                  Show all
                </button>
              </div>
            ) : null}
          </div>

          {visiblePlaces.length > 0 ? (
            <ul
              ref={resultsRef}
              className="travel-country-list"
              aria-label="Matching places"
            >
              {visiblePlaces.map((place) => {
                const country =
                  "countryKey" in place
                    ? countriesByKey.get(place.countryKey)
                    : place;
                if (!country) return null;
                const isSelected =
                  (selectedRegion ?? selectedCountry)?.key === place.key;
                const status = visitStatus(place, country);
                return (
                  <li key={place.key} className="travel-country-item">
                    <button
                      type="button"
                      className={`travel-country-button ${isSelected ? "selected" : ""}`}
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => handleSelect(place)}
                      onKeyDown={(event) => {
                        if (
                          event.key !== "ArrowDown" &&
                          event.key !== "ArrowUp"
                        )
                          return;
                        event.preventDefault();
                        const row = event.currentTarget.closest("li");
                        const next =
                          event.key === "ArrowDown"
                            ? row?.nextElementSibling
                            : row?.previousElementSibling;
                        next?.querySelector("button")?.focus();
                      }}
                    >
                      <span className="travel-country-main">
                        <span
                          className={`travel-status-dot ${status.className}`}
                          aria-hidden="true"
                        />
                        <span className="travel-country-text">
                          <span className="travel-country-name">
                            {place.name}
                          </span>
                          <span className="travel-country-sub">
                            {"countryKey" in place
                              ? country.name
                              : country.continent}
                            {country.microstate ? " · Microstate" : ""}
                          </span>
                        </span>
                      </span>
                      {country.visited ? (
                        <span
                          className={`travel-country-badge ${status.className}`}
                        >
                          {status.label}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="travel-empty-state" role="status">
              <p>
                {regionStatus === "loading" && searching
                  ? "Searching countries while regions load…"
                  : `No places match “${query || continentFilter}”.`}
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setContinentFilter("all");
                  setFilter("all");
                }}
              >
                Reset filters
              </button>
            </div>
          )}

          <footer className="travel-sidebar-footer">
            <div className="travel-legend" role="group" aria-label="Map legend">
              <span>
                <i className="travel-legend-swatch visited" />
                Visited region
              </span>
              <span>
                <i className="travel-legend-swatch country-visited" />
                Other regions in a visited country
              </span>
              <span>
                <i className="travel-legend-swatch unvisited" />
                Unvisited
              </span>
              <span>
                <i className="travel-legend-swatch beacon" />
                Microstate
              </span>
            </div>
            <a
              href={`${import.meta.env.BASE_URL}data/travel/attribution.txt`}
              target="_blank"
              rel="noreferrer"
            >
              © OpenStreetMap contributors · Map credits
            </a>
            <span>
              {searching
                ? matches.length > SEARCH_LIMIT
                  ? `First ${SEARCH_LIMIT} matches`
                  : `${matches.length} matching places`
                : `${visiblePlaces.length} of ${stats.totalCount} countries`}
            </span>
          </footer>
        </aside>

        <section
          className="travel-globe-stage"
          aria-label="Interactive 3D world globe"
        >
          {webglFailed ? (
            <div className="travel-webgl-fallback" role="status">
              <p className="travel-webgl-fallback-title">
                3D globe unavailable in this browser
              </p>
              <p>
                Interactive 3D globe rendering requires WebGL, which is
                unavailable right now. Use the explorer to search countries and
                regions and view their details.
              </p>
            </div>
          ) : waitingForMap ? (
            <div className="travel-webgl-fallback" role="status">
              <p>Loading regional map…</p>
            </div>
          ) : (
            <TravelGlobeCanvas
              ref={canvasHandleRef}
              dataset={dataset}
              selectedCountry={selectedCountry}
              selectedRegion={selectedRegion}
              reducedMotion={reducedMotion}
              autoRotate={autoRotate}
              onSelectCountry={(country, region) =>
                handleSelect(region ?? country)
              }
              onUserInteract={handleUserInteract}
              onWebGLError={() => setWebglFailed(true)}
            />
          )}

          {regionStatus === "error" && (
            <div className="travel-region-error" role="status">
              Regional map unavailable.
              <button
                type="button"
                onClick={() => {
                  setRegionStatus("loading");
                  setAttempt((value) => value + 1);
                }}
              >
                Retry
              </button>
            </div>
          )}

          {selectedCountry && (
            <PlaceDetails
              country={selectedCountry}
              region={selectedRegion}
              onSelect={handleSelect}
              onClose={() => handleSelect(null)}
              onCenter={
                hasCanvas
                  ? () =>
                      canvasHandleRef.current?.flyToCountry(
                        selectedRegion ?? selectedCountry,
                      )
                  : undefined
              }
            />
          )}

          {hasCanvas ? (
            <div className="travel-stage-hud">
              <div
                className="travel-zoom-controls"
                role="group"
                aria-label="Globe camera controls"
              >
                <button
                  type="button"
                  aria-label="Zoom in"
                  title="Zoom in"
                  onClick={() => canvasHandleRef.current?.zoomIn()}
                >
                  +
                </button>
                <button
                  type="button"
                  aria-label="Zoom out"
                  title="Zoom out"
                  onClick={() => canvasHandleRef.current?.zoomOut()}
                >
                  −
                </button>
                <button
                  type="button"
                  aria-label="Reset globe view"
                  title="Reset view"
                  onClick={handleResetView}
                >
                  ⌖
                </button>
              </div>

              <p className="travel-stage-hint">
                Drag to rotate · Scroll to zoom · Select a country or region
              </p>
            </div>
          ) : null}
        </section>
      </div>
    </dialog>
  );
}
