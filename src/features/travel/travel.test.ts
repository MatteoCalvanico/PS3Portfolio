import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { VISITED_REGION_IDS } from "./data/visited-regions";
import {
  CONTINENT_BY_RAW_NAME,
  VISITED_ALPHA2_CODES,
} from "./data/travel-data";
import {
  findCountryAtLatLon,
  findRegionAtLatLon,
  latLonToVector3,
  loadRegionWorld,
  loadWorldDataset,
  searchCountries,
  searchPlaces,
  vector3ToLatLon,
  withRegionTopology,
  type RegionTopology,
} from "./model/world-data";

describe("travel world dataset", () => {
  const dataset = loadWorldDataset();

  it("marks all 23 visited countries with unique keys", () => {
    expect(dataset.visitedCountries).toHaveLength(VISITED_ALPHA2_CODES.length);
    const visitedCodes = dataset.visitedCountries
      .map((country) => country.isoAlpha2?.toLowerCase())
      .sort();
    expect(visitedCodes).toEqual([...VISITED_ALPHA2_CODES].sort());

    const keys = new Set(dataset.countries.map((country) => country.key));
    expect(keys.size).toBe(dataset.countries.length);
  });

  it("does not leak Australia's visited status to Ashmore and Cartier Is.", () => {
    const ashmore = dataset.countries.find(
      (country) => country.rawName === "Ashmore and Cartier Is.",
    );
    const australia = dataset.countries.find(
      (country) => country.name === "Australia",
    );
    expect(australia?.visited).toBe(true);
    expect(ashmore?.visited).toBe(false);
  });

  it("maps every Natural Earth feature to an explicit continent", () => {
    const unmapped = dataset.countries.filter(
      (country) => !(country.rawName in CONTINENT_BY_RAW_NAME),
    );
    expect(unmapped).toEqual([]);
  });

  it("computes accurate travel statistics across continents", () => {
    expect(dataset.stats.visitedCount).toBe(23);
    expect(dataset.stats.visitedContinents).toBe(5);
    expect(dataset.stats.totalInhabitedContinents).toBe(6);

    const byName = Object.fromEntries(
      dataset.stats.byContinent.map((entry) => [
        entry.continent,
        entry.visited,
      ]),
    );
    expect(byName).toEqual({
      Europe: 18,
      Asia: 1,
      Africa: 2,
      "North America": 1,
      "South America": 0,
      Oceania: 1,
    });
  });

  it("flags San Marino and Vatican City as visited microstates", () => {
    const sanMarino = dataset.countries.find(
      (country) => country.name === "San Marino",
    );
    const vatican = dataset.countries.find(
      (country) => country.name === "Vatican City",
    );
    expect(sanMarino?.visited).toBe(true);
    expect(sanMarino?.microstate).toBe(true);
    expect(vatican?.visited).toBe(true);
    expect(vatican?.microstate).toBe(true);
  });
});

describe("regional travel atlas", () => {
  const topology: RegionTopology = JSON.parse(
    readFileSync(
      new URL("../../../public/data/travel/regions.topo.json", import.meta.url),
      "utf8",
    ),
  );
  const base = loadWorldDataset();
  const world = withRegionTopology(base, topology);
  const countryByCode = (code: string) =>
    world.countries.find((country) => country.isoAlpha2 === code)!;

  it("links worldwide subdivision IDs to countries without modifying the country-only fallback", () => {
    expect(
      world.countries.filter((country) => country.regions.length).length,
    ).toBeGreaterThan(175);
    expect(world.regions.length).toBeGreaterThan(2500);
    expect(base.regions).toHaveLength(0);
    expect(new Set(world.regions.map((region) => region.key)).size).toBe(
      world.regions.length,
    );
    expect(world.regionBorders.length).toBeGreaterThan(0);
    for (const country of world.countries) {
      expect(
        country.regions.every((region) => region.countryKey === country.key),
      ).toBe(true);
    }
  });

  it("counts confirmed visits once at each level, including whole-country visits", () => {
    const recorded = new Set(
      world.regions
        .filter((region) => region.visited)
        .map((region) => region.key),
    );
    expect([...VISITED_REGION_IDS].filter((key) => !recorded.has(key))).toEqual(
      [],
    );
    expect(world.stats.visitedCount).toBe(23);
    expect(world.stats.visitedRegionCount).toBe(recorded.size);
    const italy = countryByCode("IT");
    expect(italy.regions).toHaveLength(20);
    expect(
      italy.regions
        .filter((region) => !region.visited)
        .map((region) => region.key)
        .sort(),
    ).toEqual(["IT-67", "IT-75", "IT-77", "IT-78", "IT-88"]);
    for (const [code, total] of [
      ["CY", 6],
      ["SM", 9],
    ] as const) {
      const country = countryByCode(code);
      expect(country.regions).toHaveLength(total);
      expect(country.regions.every((region) => region.visited)).toBe(true);
    }
    expect(countryByCode("VA")).toMatchObject({
      visited: true,
      microstate: true,
      regions: [],
    });
    expect(
      countryByCode("RO").regions.filter((region) => region.visited),
    ).toHaveLength(11);
    expect(
      countryByCode("JP").regions.filter((region) => region.visited),
    ).toHaveLength(6);
  });

  it.each([
    ["IT", 45.4642, 9.19, "IT-25", true], // Milan
    ["IT", 41.1171, 16.8719, "IT-75", false], // Bari
    ["JP", 35.232, 139.106, "JP-14", true], // Hakone
    ["US", 38.8977, -77.0365, "US-DC", true],
    ["US", 40.713, -74.006, "US-NY", true], // Lower Manhattan
    ["GR", 39.623, 19.921, "GR-F", true], // Corfu town
    ["US", 37.775, -122.419, "US-CA", true], // San Francisco
    ["IE", 53.35, -6.26, "IE-D", true], // Dublin
    ["IE", 52.9715, -9.4309, "IE-CE", true], // Cliffs of Moher (Clare)
    ["IE", 53.28, -9.05, "IE-G", true], // Galway
    ["IE", 53.012, -6.3298, "IE-WW", true], // Glendalough (Wicklow)
    ["ES", 39.86, -4.03, "ES-CM", true], // Toledo
    ["AU", -25.3444, 131.0369, "AU-NT", true], // Uluṟu
    ["MA", 31.08, -4.01, "MA-08", true], // Merzouga
    ["CY", 35.335, 33.318, "CY-06", true], // Kyrenia, northern Cyprus
  ] as const)("picks %s at (%d, %d) as %s", (code, lat, lon, key, visited) => {
    const country = findCountryAtLatLon(world.countries, lat, lon);
    expect(country?.isoAlpha2).toBe(code);
    expect(findRegionAtLatLon(country!, lat, lon)).toMatchObject({
      key,
      visited,
    });
  });

  it("searches subdivision names, multilingual aliases, city names and ISO codes", () => {
    for (const [term, expected] of [
      ["California", "US-CA"],
      ["Toscana", "IT-52"],
      ["Tuscany", "IT-52"],
      ["Kyoto", "JP-26"],
      ["Kamakura", "JP-14"],
      ["Parigi", "FR-IDF"],
      ["Cliffs of Moher", "IE-CE"],
      ["Glendalough", "IE-WW"],
      ["Galway", "IE-G"],
      ["US-DC", "US-DC"],
    ]) {
      expect(searchPlaces(world, term, 1)[0]?.key).toBe(expected);
    }
    expect(searchPlaces(world, "Giappone")[0]?.name).toBe("Japan");
  });

  it("derives a country visit from its regions", () => {
    const countries = base.countries.map((country) => ({
      ...country,
      visited: false,
    }));
    const rebuilt = withRegionTopology({ ...base, countries }, topology);
    expect(
      rebuilt.visitedCountries.find((country) => country.isoAlpha2 === "IT")
        ?.visited,
    ).toBe(true);
  });

  it("retries a failed download and shares a successful request across sessions", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json(topology));
    vi.stubGlobal("fetch", request);
    try {
      await expect(loadRegionWorld()).rejects.toThrow("503");
      const first = loadRegionWorld();
      expect(loadRegionWorld()).toBe(first);
      expect((await first).regions.length).toBe(world.regions.length);
      expect(loadRegionWorld()).toBe(first);
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("travel country search", () => {
  const { countries } = loadWorldDataset();

  it("finds countries by display name, alias, ISO code, and continent", () => {
    expect(searchCountries(countries, "USA")[0]?.name).toBe("United States");
    expect(searchCountries(countries, "UK")[0]?.name).toBe("United Kingdom");
    expect(searchCountries(countries, "Czech Republic")[0]?.name).toBe(
      "Czechia",
    );
    expect(searchCountries(countries, "Vatican")[0]?.name).toBe("Vatican City");
    expect(searchCountries(countries, "Giappone")[0]?.name).toBe("Japan");
    expect(searchCountries(countries, "brasile")[0]?.name).toBe("Brazil");
  });

  it("supports filtering by visited status and continent", () => {
    const visitedAfrica = searchCountries(countries, "", "visited", "Africa");
    expect(visitedAfrica.map((country) => country.name)).toEqual([
      "Morocco",
      "South Africa",
    ]);

    const visitedOnly = searchCountries(countries, "bra", "visited");
    expect(visitedOnly).toEqual([]);

    const allCountries = searchCountries(countries, "bra", "all");
    expect(allCountries.some((country) => country.name === "Brazil")).toBe(
      true,
    );
  });
});

describe("globe coordinate math & country picking", () => {
  const { countries } = loadWorldDataset();

  it.each([
    { lat: 0, lon: 0 },
    { lat: 41.9, lon: 12.45 },
    { lat: 35.68, lon: 139.69 },
    { lat: 40.71, lon: -74.01 },
    { lat: -33.87, lon: 151.21 },
    { lat: -33.92, lon: 18.42 },
  ])(
    "round-trips lat/lon through Three.js sphere coordinates: %o",
    ({ lat, lon }) => {
      const vec = latLonToVector3(lat, lon, 2.5);
      const back = vector3ToLatLon(vec.x, vec.y, vec.z);
      expect(back.lat).toBeCloseTo(lat, 5);
      expect(back.lon).toBeCloseTo(lon, 5);
    },
  );

  it("aligns prime meridian and hemispheres with Three.js SphereGeometry", () => {
    const prime = latLonToVector3(0, 0, 1);
    expect(prime.x).toBeCloseTo(1, 5);
    expect(prime.y).toBeCloseTo(0, 5);
    expect(prime.z).toBeCloseTo(0, 5);

    const east = latLonToVector3(0, 90, 1);
    expect(east.x).toBeCloseTo(0, 5);
    expect(east.z).toBeCloseTo(-1, 5);

    const west = latLonToVector3(0, -90, 1);
    expect(west.x).toBeCloseTo(0, 5);
    expect(west.z).toBeCloseTo(1, 5);
  });

  it("picks countries and microstates accurately from globe coordinates", () => {
    expect(findCountryAtLatLon(countries, 43.9424, 12.4578)?.name).toBe(
      "San Marino",
    );
    expect(findCountryAtLatLon(countries, 41.9029, 12.4534)?.name).toBe(
      "Vatican City",
    );
    expect(findCountryAtLatLon(countries, 45.4642, 9.19)?.name).toBe("Italy");
    expect(findCountryAtLatLon(countries, 35.6762, 139.6503)?.name).toBe(
      "Japan",
    );
    expect(findCountryAtLatLon(countries, -25.2744, 133.7751)?.name).toBe(
      "Australia",
    );
    expect(findCountryAtLatLon(countries, -30.5595, 22.9375)?.name).toBe(
      "South Africa",
    );
    expect(findCountryAtLatLon(countries, 39.8283, -98.5795)?.name).toBe(
      "United States",
    );
    expect(findCountryAtLatLon(countries, 0, -140)).toBeNull();
  });
});
