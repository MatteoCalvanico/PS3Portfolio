import type {
  BoundingBox,
  CountryRecord,
  RegionRecord,
  Ring,
} from "../model/world-data";

export interface GlobeTexturePalette {
  oceanTop: string;
  oceanMid: string;
  oceanBottom: string;
  graticule: string;
  landFill: string;
  landStroke: string;
  contextFill: string;
  visitedFill: string;
  visitedStroke: string;
  selectedVisitedFill: string;
  selectedUnvisitedFill: string;
  selectedStroke: string;
  hoverFill: string;
  hoverStroke: string;
}

const XMB_PALETTE: GlobeTexturePalette = {
  oceanTop: "#051436",
  oceanMid: "#082258",
  oceanBottom: "#04112e",
  graticule: "rgba(130, 180, 255, 0.085)",
  landFill: "#1a3c78",
  landStroke: "rgba(132, 182, 255, 0.38)",
  contextFill: "#36797d",
  visitedFill: "#20d6a0",
  visitedStroke: "rgba(176, 255, 232, 0.9)",
  selectedVisitedFill: "rgba(142, 255, 222, 0.12)",
  selectedUnvisitedFill: "rgba(130, 180, 255, 0.15)",
  selectedStroke: "rgba(240, 250, 255, 0.96)",
  hoverFill: "rgba(190, 224, 255, 0.22)",
  hoverStroke: "rgba(230, 245, 255, 0.75)",
};

function traceRing(
  ctx: CanvasRenderingContext2D,
  ring: Ring,
  width: number,
  height: number,
) {
  if (ring.length < 2) return;
  let prevLon = ring[0][0];
  ctx.moveTo(
    ((prevLon + 180) / 360) * width,
    ((90 - ring[0][1]) / 180) * height,
  );

  for (let i = 1; i < ring.length; i++) {
    const [lon, lat] = ring[i];
    const x = ((lon + 180) / 360) * width;
    const y = ((90 - lat) / 180) * height;
    // Avoid drawing horizontal streaks across the antimeridian seam.
    if (Math.abs(lon - prevLon) > 180) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
    prevLon = lon;
  }
}

type GlobeArea = CountryRecord | RegionRecord;

function drawArea(
  ctx: CanvasRenderingContext2D,
  area: GlobeArea,
  width: number,
  height: number,
  fillStyle: string | null,
  strokeStyle: string,
  lineWidth: number,
  bounds?: BoundingBox,
) {
  let hasPath = false;
  for (const polygon of area.polygons) {
    if (
      bounds &&
      (polygon.bbox.maxLon < bounds.minLon ||
        polygon.bbox.minLon > bounds.maxLon ||
        polygon.bbox.maxLat < bounds.minLat ||
        polygon.bbox.minLat > bounds.maxLat)
    )
      continue;
    if (!hasPath) ctx.beginPath();
    hasPath = true;
    for (const ring of polygon.rings) {
      traceRing(ctx, ring, width, height);
    }
  }
  if (!hasPath) return;
  if (fillStyle) {
    ctx.fillStyle = fillStyle;
    ctx.fill("evenodd");
  }
  if (lineWidth > 0) {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = "round";
    ctx.stroke();
  }
}

/** Rasterize just the selected area; crossing a border never uploads the full globe texture. */
export function createAreaHighlight(area: GlobeArea, selected: boolean) {
  if (!area.polygons.length) return null;
  let west = 180,
    east = -180,
    south = 90,
    north = -90;
  for (const { bbox } of area.polygons) {
    west = Math.min(west, bbox.minLon);
    east = Math.max(east, bbox.maxLon);
    south = Math.min(south, bbox.minLat);
    north = Math.max(north, bbox.maxLat);
  }
  if (east <= west || north <= south) return null;

  const lonSpan = east - west;
  const latSpan = north - south;
  const scale = 512 / Math.max(lonSpan, latSpan);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(lonSpan * scale));
  canvas.height = Math.max(1, Math.ceil(latSpan * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const pxPerLon = canvas.width / lonSpan;
  const pxPerLat = canvas.height / latSpan;
  ctx.translate(-(west + 180) * pxPerLon, -(90 - north) * pxPerLat);
  const selectedFill = area.visited
    ? XMB_PALETTE.selectedVisitedFill
    : XMB_PALETTE.selectedUnvisitedFill;
  drawArea(
    ctx,
    area,
    360 * pxPerLon,
    180 * pxPerLat,
    selected ? selectedFill : XMB_PALETTE.hoverFill,
    selected ? XMB_PALETTE.selectedStroke : XMB_PALETTE.hoverStroke,
    1.5,
  );
  return { canvas, west, north, lonSpan, latSpan };
}

/**
 * A close view gets its own equirectangular map. Use the same regional polygons as
 * picking and vector borders, including the surrounding ocean and unvisited land.
 */
export function createDetailMap(
  countries: readonly CountryRecord[],
  bounds: BoundingBox,
  width: number,
  height: number,
) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const pxPerLon = width / (bounds.maxLon - bounds.minLon);
  const pxPerLat = height / (bounds.maxLat - bounds.minLat);
  const worldWidth = 360 * pxPerLon;
  const worldHeight = 180 * pxPerLat;
  ctx.translate(
    -(bounds.minLon + 180) * pxPerLon,
    -(90 - bounds.maxLat) * pxPerLat,
  );
  const ocean = ctx.createLinearGradient(0, 0, 0, worldHeight);
  ocean.addColorStop(0, XMB_PALETTE.oceanTop);
  ocean.addColorStop(0.5, XMB_PALETTE.oceanMid);
  ocean.addColorStop(1, XMB_PALETTE.oceanBottom);
  ctx.fillStyle = ocean;
  ctx.fillRect(
    (bounds.minLon + 180) * pxPerLon,
    (90 - bounds.maxLat) * pxPerLat,
    width,
    height,
  );

  // A camera looking across the antimeridian sees parts of two world copies.
  const firstCopy = Math.floor((bounds.minLon + 180) / 360);
  const lastCopy = Math.ceil((bounds.maxLon + 180) / 360) - 1;
  for (let copy = firstCopy; copy <= lastCopy; copy++) {
    const localBounds = {
      ...bounds,
      minLon: bounds.minLon - copy * 360,
      maxLon: bounds.maxLon - copy * 360,
    };
    ctx.save();
    ctx.translate(copy * worldWidth, 0);
    for (const country of countries) {
      const byRegion = country.regions.some((region) => region.visited);
      const areas = country.regions.length ? country.regions : [country];
      for (const area of areas) {
        const visited = byRegion ? area.visited : country.visited;
        const fill = visited
          ? XMB_PALETTE.visitedFill
          : country.visited
            ? XMB_PALETTE.contextFill
            : XMB_PALETTE.landFill;
        drawArea(
          ctx,
          area,
          worldWidth,
          worldHeight,
          fill,
          fill,
          0.8,
          localBounds,
        );
      }
    }
    ctx.restore();
  }
  return canvas;
}

export function createGlobeTextures(
  countries: readonly CountryRecord[],
  width: number,
  height: number,
) {
  const colorCanvas = document.createElement("canvas");
  colorCanvas.width = width;
  colorCanvas.height = height;
  const baseCtx = colorCanvas.getContext("2d");

  const specularCanvas = document.createElement("canvas");
  specularCanvas.width = Math.round(width / 2);
  specularCanvas.height = Math.round(height / 2);
  const specCtx = specularCanvas.getContext("2d");

  if (baseCtx) {
    // Deep cobalt XMB ocean backdrop.
    const oceanGradient = baseCtx.createLinearGradient(0, 0, 0, height);
    oceanGradient.addColorStop(0, XMB_PALETTE.oceanTop);
    oceanGradient.addColorStop(0.5, XMB_PALETTE.oceanMid);
    oceanGradient.addColorStop(1, XMB_PALETTE.oceanBottom);
    baseCtx.fillStyle = oceanGradient;
    baseCtx.fillRect(0, 0, width, height);

    // Subtle scientific graticule grid (every 15 degrees).
    baseCtx.strokeStyle = XMB_PALETTE.graticule;
    baseCtx.lineWidth = Math.max(1, width / 2048);
    baseCtx.beginPath();
    for (let lon = -165; lon <= 180; lon += 15) {
      const x = ((lon + 180) / 360) * width;
      baseCtx.moveTo(x, 0);
      baseCtx.lineTo(x, height);
    }
    for (let lat = -75; lat <= 75; lat += 15) {
      const y = ((90 - lat) / 180) * height;
      baseCtx.moveTo(0, y);
      baseCtx.lineTo(width, y);
    }
    baseCtx.stroke();

    // Slightly brighter equator accent.
    baseCtx.strokeStyle = "rgba(155, 200, 255, 0.14)";
    baseCtx.beginPath();
    baseCtx.moveTo(0, height * 0.5);
    baseCtx.lineTo(width, height * 0.5);
    baseCtx.stroke();

    const outlineWidth = Math.max(0.65, width / 4000);
    for (const country of countries) {
      if (!country.visited) {
        drawArea(baseCtx, country, width, height, XMB_PALETTE.landFill, "", 0);
        continue;
      }

      const visitedRegions = country.regions.filter((region) => region.visited);
      if (visitedRegions.length) {
        drawArea(
          baseCtx,
          country,
          width,
          height,
          XMB_PALETTE.contextFill,
          "",
          0,
        );
      }

      baseCtx.save();
      baseCtx.shadowColor = "rgba(58, 255, 198, 0.55)";
      baseCtx.shadowBlur = Math.max(2, width / 1000);
      for (const area of visitedRegions.length ? visitedRegions : [country]) {
        drawArea(
          baseCtx,
          area,
          width,
          height,
          XMB_PALETTE.visitedFill,
          XMB_PALETTE.visitedStroke,
          outlineWidth,
        );
      }
      baseCtx.restore();
    }

    // National outlines remain visible over adjacent regional fills.
    for (const country of countries) {
      drawArea(
        baseCtx,
        country,
        width,
        height,
        null,
        XMB_PALETTE.landStroke,
        outlineWidth,
      );
    }
  }

  // Ocean specular map: oceans glossy (medium-bright), land softly matte.
  if (specCtx) {
    const sw = specularCanvas.width;
    const sh = specularCanvas.height;
    specCtx.fillStyle = "#888888";
    specCtx.fillRect(0, 0, sw, sh);
    for (const country of countries) {
      drawArea(
        specCtx,
        country,
        sw,
        sh,
        country.visited ? "#383838" : "#1c1c1c",
        "#1c1c1c",
        0,
      );
    }
  }

  return { colorCanvas, specularCanvas };
}
