import { feature, mergeArcs, mesh } from "topojson-client";
import type { Geometry } from "geojson";
import type { GeometryCollection, Topology } from "topojson-specification";
import countriesTopology from "world-atlas/countries-50m.json";
import {
  FULLY_VISITED_COUNTRIES,
  REGION_SEARCH_ALIASES,
  VISITED_REGION_IDS,
} from "../data/visited-regions";
import {
  CONTINENT_BY_RAW_NAME,
  DISPLAY_NAME_OVERRIDES,
  FOCUS_OVERRIDES,
  INHABITED_CONTINENTS,
  MICROSTATE_NUMERIC_IDS,
  SEARCH_ALIASES,
  VISITED_EXCLUDED_RAW_NAMES,
  VISITED_NUMERIC_TO_ALPHA2,
  type Continent,
} from "../data/travel-data";

export type LngLat = readonly [lon: number, lat: number];
export type Ring = readonly LngLat[];
export type PolygonCoords = readonly Ring[];

export interface BoundingBox {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

export interface CountryPolygon {
  rings: PolygonCoords;
  bbox: BoundingBox;
}

interface MapPlace {
  key: string;
  name: string;
  visited: boolean;
  lat: number;
  lon: number;
  zoomDistance: number;
  aliases: readonly string[];
  searchTokens: string;
  polygons: readonly CountryPolygon[];
}

export interface RegionRecord extends MapPlace {
  countryKey: string;
}

export interface CountryRecord extends MapPlace {
  isoNumeric: string | null;
  isoAlpha2: string | null;
  rawName: string;
  continent: Continent;
  microstate: boolean;
  regions: readonly RegionRecord[];
  bounds: BoundingBox;
}

export interface ContinentStat {
  continent: Continent;
  visited: number;
  total: number;
}

export interface TravelStats {
  visitedCount: number;
  visitedRegionCount: number;
  totalCount: number;
  worldPercentage: number;
  visitedContinents: number;
  totalInhabitedContinents: number;
  byContinent: readonly ContinentStat[];
}

export interface WorldDataset {
  countries: readonly CountryRecord[];
  regions: readonly RegionRecord[];
  visitedCountries: readonly CountryRecord[];
  borders: readonly (readonly LngLat[])[];
  regionBorders: readonly (readonly LngLat[])[];
  stats: TravelStats;
}

interface CountryProps {
  name?: string;
}

type WorldTopology = Topology<{
  countries: GeometryCollection<CountryProps>;
}>;

interface RegionProps {
  country: string;
  name: string;
  aliases?: string[];
}

export type RegionTopology = Topology<{
  regions: GeometryCollection<RegionProps>;
}>;

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function latLonToVector3(
  lat: number,
  lon: number,
  radius = 1,
): { x: number; y: number; z: number } {
  const phi = (90 - lat) * DEG2RAD;
  const theta = (lon + 180) * DEG2RAD;
  const sinPhi = Math.sin(phi);
  return {
    x: -radius * Math.cos(theta) * sinPhi,
    y: radius * Math.cos(phi),
    z: radius * Math.sin(theta) * sinPhi,
  };
}

export function vector3ToLatLon(
  x: number,
  y: number,
  z: number,
): { lat: number; lon: number } {
  const radius = Math.hypot(x, y, z);
  if (radius === 0) return { lat: 0, lon: 0 };
  const clampedY = Math.max(-1, Math.min(1, y / radius));
  const lat = Math.asin(clampedY) * RAD2DEG;
  const lon = Math.atan2(-z, x) * RAD2DEG;
  return { lat, lon };
}

export function formatCoordinates(lat: number, lon: number): string {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(2)}° ${ns}, ${Math.abs(lon).toFixed(2)}° ${ew}`;
}

export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function slugify(value: string): string {
  return normalizeText(value)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function ringBoundsAndArea(ring: Ring): {
  bbox: BoundingBox;
  area: number;
  centroidLat: number;
  centroidLon: number;
} {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  let signedArea = 0;
  let cx = 0;
  let cy = 0;

  for (let i = 0; i < ring.length; i++) {
    const [lon, lat] = ring[i];
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;

    const [nextLon, nextLat] = ring[(i + 1) % ring.length];
    const cross = lon * nextLat - nextLon * lat;
    signedArea += cross;
    cx += (lon + nextLon) * cross;
    cy += (lat + nextLat) * cross;
  }

  const area = Math.abs(signedArea) * 0.5;
  if (Math.abs(signedArea) > 1e-8) {
    return {
      bbox: { minLon, minLat, maxLon, maxLat },
      area,
      centroidLon: cx / (3 * signedArea),
      centroidLat: cy / (3 * signedArea),
    };
  }

  return {
    bbox: { minLon, minLat, maxLon, maxLat },
    area,
    centroidLon: (minLon + maxLon) * 0.5,
    centroidLat: (minLat + maxLat) * 0.5,
  };
}

function computeZoomDistance(maxSpanDeg: number, microstate: boolean): number {
  if (microstate) return 1.58;
  if (maxSpanDeg < 3) return 1.72;
  if (maxSpanDeg < 8) return 1.92;
  if (maxSpanDeg < 18) return 2.15;
  if (maxSpanDeg < 35) return 2.4;
  return 2.75;
}

/** Use the largest land polygon so offshore islands do not pull the camera away. */
function measureGeometry(geometry: Geometry) {
  const coordinates =
    geometry.type === "Polygon"
      ? [geometry.coordinates]
      : geometry.type === "MultiPolygon"
        ? geometry.coordinates
        : [];
  const polygons: CountryPolygon[] = [];
  let largestArea = -1;
  let lat = 0;
  let lon = 0;
  let span = 10;

  for (const coordinatesOfPolygon of coordinates) {
    const rings = coordinatesOfPolygon as unknown as PolygonCoords;
    if (!rings[0]?.length) continue;
    const { bbox, area, centroidLat, centroidLon } = ringBoundsAndArea(
      rings[0],
    );
    polygons.push({ bbox, rings });
    if (area <= largestArea) continue;
    largestArea = area;
    lat = centroidLat;
    lon = centroidLon;
    span = Math.max(bbox.maxLon - bbox.minLon, bbox.maxLat - bbox.minLat);
  }
  return { polygons, lat, lon, span };
}

function pointInRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];

    // Skip antimeridian wrap edges so they don't create phantom crossings.
    if (Math.abs(xi - xj) > 180) continue;

    const intersects =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function boundsContain(bounds: BoundingBox, lon: number, lat: number): boolean {
  return (
    lat >= bounds.minLat &&
    lat <= bounds.maxLat &&
    lon >= bounds.minLon &&
    lon <= bounds.maxLon
  );
}

function extendBounds(bounds: BoundingBox, box: BoundingBox): void {
  bounds.minLon = Math.min(bounds.minLon, box.minLon);
  bounds.minLat = Math.min(bounds.minLat, box.minLat);
  bounds.maxLon = Math.max(bounds.maxLon, box.maxLon);
  bounds.maxLat = Math.max(bounds.maxLat, box.maxLat);
}

function pointInPolygon(
  lon: number,
  lat: number,
  polygon: CountryPolygon,
): boolean {
  const { bbox, rings } = polygon;
  if (!boundsContain(bbox, lon, lat)) return false;
  if (!rings.length || !pointInRing(lon, lat, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lon, lat, rings[i])) return false;
  }
  return true;
}

export function angularDistanceDeg(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const p1 = lat1 * DEG2RAD;
  const p2 = lat2 * DEG2RAD;
  const dp = (lat2 - lat1) * DEG2RAD;
  const dl = (lon2 - lon1) * DEG2RAD;
  const a =
    Math.sin(dp * 0.5) ** 2 +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dl * 0.5) ** 2;
  return 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a))) * RAD2DEG;
}

export function findCountryAtLatLon(
  countries: readonly CountryRecord[],
  lat: number,
  lon: number,
  microstateToleranceDeg = 0.75,
): CountryRecord | null {
  // Prioritize microstates (e.g. San Marino and Vatican City inside Italy)
  // so clicking their luminous markers selects them instead of the enclosing country.
  let closestMicrostate: CountryRecord | null = null;
  let closestDistance = microstateToleranceDeg;

  for (const country of countries) {
    if (!country.microstate) continue;
    const distance = angularDistanceDeg(lat, lon, country.lat, country.lon);
    if (distance < closestDistance) {
      closestDistance = distance;
      closestMicrostate = country;
    }
  }
  if (closestMicrostate) return closestMicrostate;

  for (const country of countries) {
    if (!boundsContain(country.bounds, lon, lat)) continue;
    for (const polygon of country.polygons) {
      if (pointInPolygon(lon, lat, polygon)) {
        return country;
      }
    }
  }

  // The regional atlas retains coastal islands omitted by the coarser national layer.
  for (const country of countries) {
    if (
      boundsContain(country.bounds, lon, lat) &&
      findRegionAtLatLon(country, lat, lon)
    )
      return country;
  }
  return null;
}

export function findRegionAtLatLon(
  country: CountryRecord,
  lat: number,
  lon: number,
): RegionRecord | null {
  return (
    country.regions.find((region) =>
      region.polygons.some((polygon) => pointInPolygon(lon, lat, polygon)),
    ) ?? null
  );
}

export function computeTravelStats(
  countries: readonly CountryRecord[],
): TravelStats {
  const totalCount = countries.length;
  const visitedCount = countries.reduce(
    (sum, country) => sum + (country.visited ? 1 : 0),
    0,
  );
  const byContinent: ContinentStat[] = INHABITED_CONTINENTS.map((continent) => {
    let visited = 0;
    let total = 0;
    for (const country of countries) {
      if (country.continent !== continent) continue;
      total++;
      if (country.visited) visited++;
    }
    return { continent, visited, total };
  });

  const visitedContinents = byContinent.filter(
    (entry) => entry.visited > 0,
  ).length;

  return {
    visitedCount,
    visitedRegionCount: countries.reduce(
      (count, country) =>
        count + country.regions.filter((region) => region.visited).length,
      0,
    ),
    totalCount,
    worldPercentage:
      totalCount > 0 ? Math.round((visitedCount / totalCount) * 100) : 0,
    visitedContinents,
    totalInhabitedContinents: INHABITED_CONTINENTS.length,
    byContinent,
  };
}

export type CountryFilter = "all" | "visited" | "unvisited";

export function searchCountries(
  countries: readonly CountryRecord[],
  query: string,
  filter: CountryFilter = "all",
  continent: Continent | "all" = "all",
): CountryRecord[] {
  const normalized = normalizeText(query);

  const filtered = countries.filter((country) => {
    if (filter === "visited" && !country.visited) return false;
    if (filter === "unvisited" && country.visited) return false;
    if (continent !== "all" && country.continent !== continent) return false;
    if (!normalized) return true;
    return country.searchTokens.includes(normalized);
  });

  if (!normalized) {
    return filtered.sort((a, b) => {
      if (a.visited !== b.visited) return a.visited ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  return filtered.sort((a, b) => {
    const score = (country: CountryRecord): number => {
      const name = normalizeText(country.name);
      if (name === normalized) return 0;
      if (country.isoAlpha2 && normalizeText(country.isoAlpha2) === normalized)
        return 1;
      if (country.aliases.some((alias) => normalizeText(alias) === normalized))
        return 2;
      if (name.startsWith(normalized)) return country.visited ? 3 : 4;
      if (
        country.aliases.some((alias) =>
          normalizeText(alias).startsWith(normalized),
        )
      ) {
        return country.visited ? 5 : 6;
      }
      return country.visited ? 7 : 8;
    };

    const diff = score(a) - score(b);
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });
}

export function searchPlaces(
  world: WorldDataset,
  query: string,
  limit = 60,
): (CountryRecord | RegionRecord)[] {
  const term = normalizeText(query);
  if (!term) return searchCountries(world.countries, "").slice(0, limit);
  const matches = [...world.countries, ...world.regions]
    .filter((place) => place.searchTokens.includes(term))
    .map((place) => {
      const name = normalizeText(place.name);
      const code = "countryKey" in place ? place.key : place.isoAlpha2;
      const exactAlias = place.aliases.some(
        (alias) => normalizeText(alias) === term,
      );
      let rank = 3;
      if (name === term || code?.toLowerCase() === term) rank = 0;
      else if (exactAlias) rank = 1;
      else if (name.startsWith(term)) rank = 2;
      return { place, rank };
    });
  matches.sort(
    (a, b) =>
      a.rank - b.rank ||
      Number(b.place.visited) - Number(a.place.visited) ||
      Number("countryKey" in a.place) - Number("countryKey" in b.place) ||
      a.place.name.localeCompare(b.place.name),
  );
  return matches.slice(0, limit).map((match) => match.place);
}

let cachedDataset: WorldDataset | null = null;

export function buildWorldDataset(
  topology: WorldTopology = countriesTopology as unknown as WorldTopology,
): WorldDataset {
  const source = topology.objects.countries;
  // The travel log counts Cyprus once. World Atlas splits its land into two features.
  const cyprusParts = source.geometries
    .filter((item) => item.type === "Polygon" || item.type === "MultiPolygon")
    .filter(
      (item) =>
        String(item.id) === "196" || item.properties?.name === "N. Cyprus",
    );
  const countriesObject =
    cyprusParts.length === 2
      ? {
          ...source,
          geometries: [
            ...source.geometries.filter(
              (item) => !cyprusParts.some((part) => part === item),
            ),
            {
              ...mergeArcs(topology, cyprusParts),
              id: "196",
              properties: { name: "Cyprus" },
            },
          ],
        }
      : source;
  const collection = feature(topology, countriesObject);
  const borderMesh = mesh(topology, countriesObject);
  const seenKeys = new Set<string>();
  const countries: CountryRecord[] = [];

  for (const item of collection.features) {
    const rawName = item.properties?.name?.trim() || "Unknown";
    const isoNumeric =
      item.id !== undefined && item.id !== null
        ? String(item.id).padStart(3, "0")
        : null;
    const isExcludedDuplicate = VISITED_EXCLUDED_RAW_NAMES.has(rawName);
    const isoAlpha2 =
      isoNumeric && !isExcludedDuplicate
        ? (VISITED_NUMERIC_TO_ALPHA2[isoNumeric] ?? null)
        : null;
    const visited = Boolean(isoAlpha2);
    const microstate = Boolean(
      isoNumeric &&
      !isExcludedDuplicate &&
      MICROSTATE_NUMERIC_IDS.has(isoNumeric),
    );
    const name = DISPLAY_NAME_OVERRIDES[rawName] ?? rawName;
    const continent = CONTINENT_BY_RAW_NAME[rawName] ?? "Europe";

    const shape = measureGeometry(item.geometry);
    const bounds = { minLon: 180, maxLon: -180, minLat: 90, maxLat: -90 };
    for (const polygon of shape.polygons) extendBounds(bounds, polygon.bbox);
    const focusOverride =
      isoNumeric && !isExcludedDuplicate
        ? FOCUS_OVERRIDES[isoNumeric]
        : undefined;
    const lat = focusOverride?.lat ?? shape.lat;
    const lon = focusOverride?.lon ?? shape.lon;
    const zoomDistance =
      focusOverride?.distance ?? computeZoomDistance(shape.span, microstate);

    let key =
      isoNumeric && !isExcludedDuplicate
        ? `iso-${isoNumeric}`
        : `region-${slugify(rawName)}`;
    if (seenKeys.has(key)) {
      key = `${key}-${slugify(rawName)}`;
    }
    seenKeys.add(key);

    const aliases =
      isoNumeric && !isExcludedDuplicate
        ? (SEARCH_ALIASES[isoNumeric] ?? [])
        : [];
    const searchTokens = normalizeText(
      [name, rawName, isoAlpha2 ?? "", continent, ...aliases].join(" "),
    );

    countries.push({
      key,
      isoNumeric: isExcludedDuplicate ? null : isoNumeric,
      isoAlpha2,
      name,
      rawName,
      continent,
      visited,
      microstate,
      lat,
      lon,
      zoomDistance,
      aliases,
      searchTokens,
      polygons: shape.polygons,
      regions: [],
      bounds,
    });
  }

  countries.sort((a, b) => a.name.localeCompare(b.name));
  const visitedCountries = countries.filter((country) => country.visited);
  const stats = computeTravelStats(countries);
  const borders = (borderMesh.coordinates ?? []) as unknown as LngLat[][];

  return {
    countries,
    visitedCountries,
    regions: [],
    borders,
    regionBorders: [],
    stats,
  };
}

export function loadWorldDataset(): WorldDataset {
  if (!cachedDataset) {
    cachedDataset = buildWorldDataset();
  }
  return cachedDataset;
}

export function withRegionTopology(
  world: WorldDataset,
  topology: RegionTopology,
): WorldDataset {
  const countryBySource = new Map<string, CountryRecord>();
  for (const country of world.countries) {
    countryBySource.set(country.rawName, country);
    if (country.isoNumeric) countryBySource.set(country.isoNumeric, country);
  }
  const regionsByCountry = new Map<string, RegionRecord[]>();
  const regions: RegionRecord[] = [];
  const layer = topology.objects.regions;
  for (const item of feature(topology, layer).features) {
    const { name, aliases = [], country: source } = item.properties;
    const country = countryBySource.get(source);
    if (!country || !item.id) continue;

    const key = String(item.id);
    const shape = measureGeometry(item.geometry);
    const allAliases = [...aliases, ...(REGION_SEARCH_ALIASES[key] ?? [])];
    const region: RegionRecord = {
      key,
      name,
      countryKey: country.key,
      visited:
        FULLY_VISITED_COUNTRIES.has(source) || VISITED_REGION_IDS.has(key),
      aliases: allAliases,
      searchTokens: normalizeText([name, key, ...allAliases].join(" ")),
      polygons: shape.polygons,
      lat: shape.lat,
      lon: shape.lon,
      // Camera distance is measured from the centre of the unit sphere.
      zoomDistance:
        1 + Math.max(0.018, Math.min(1.75, shape.span * DEG2RAD * 1.65)),
    };
    const group = regionsByCountry.get(country.key);
    if (group) group.push(region);
    else regionsByCountry.set(country.key, [region]);
    regions.push(region);
  }
  const countries = world.countries.map((country) => {
    const group = regionsByCountry.get(country.key);
    if (!group) return country;
    group.sort((a, b) => a.name.localeCompare(b.name));
    const bounds = { ...country.bounds };
    for (const region of group) {
      for (const polygon of region.polygons) extendBounds(bounds, polygon.bbox);
    }
    return {
      ...country,
      bounds,
      regions: group,
      visited: country.visited || group.some((region) => region.visited),
    };
  });
  const internalBorders = mesh(topology, layer, (a, b) => {
    const first = a.properties;
    const second = b.properties;
    return (
      a !== b &&
      !!first &&
      !!second &&
      "country" in first &&
      "country" in second &&
      first.country === second.country
    );
  });
  return {
    ...world,
    countries,
    regions,
    regionBorders: internalBorders.coordinates as unknown as LngLat[][],
    visitedCountries: countries.filter((country) => country.visited),
    stats: computeTravelStats(countries),
  };
}

let regionWorldPromise: Promise<WorldDataset> | undefined;

export function loadRegionWorld(): Promise<WorldDataset> {
  if (!regionWorldPromise) {
    regionWorldPromise = fetch(
      `${import.meta.env.BASE_URL}data/travel/regions.topo.json`,
    )
      .then(async (response) => {
        if (!response.ok)
          throw new Error(`Region map request failed (${response.status})`);
        const topology: RegionTopology = await response.json();
        return withRegionTopology(loadWorldDataset(), topology);
      })
      .catch((error: unknown) => {
        regionWorldPromise = undefined;
        throw error;
      });
  }
  return regionWorldPromise;
}
