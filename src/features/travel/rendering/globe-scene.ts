import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  findCountryAtLatLon,
  findRegionAtLatLon,
  latLonToVector3,
  vector3ToLatLon,
  type CountryRecord,
  type LngLat,
  type RegionRecord,
  type WorldDataset,
} from "../model/world-data";
import {
  createAreaHighlight,
  createDetailMap,
  createGlobeTextures,
} from "./globe-texture";

const GLOBE_RADIUS = 1;
const MIN_DISTANCE = 1.018;
const MAX_DISTANCE = 4.2;
const DEFAULT_LAT = 41.5;
const DEFAULT_LON = 13.5;
const DEFAULT_DISTANCE = 2.65;

const outerAtmosphereVertex = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewPosition;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    vViewPosition = -mvPosition.xyz;
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const outerAtmosphereFragment = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewPosition;
  void main() {
    vec3 viewDir = normalize(vViewPosition);
    // On a BackSide shell, dot(vNormal, -viewDir) is 0 at the outer boundary and
    // peaks at the Earth's horizon, creating a soft halo that fades seamlessly into space.
    float rim = clamp(dot(vNormal, -viewDir) / 0.52, 0.0, 1.0);
    float glowStrength = pow(rim, 2.6);
    vec3 glow = mix(vec3(0.14, 0.45, 1.0), vec3(0.58, 0.88, 1.0), glowStrength);
    gl_FragColor = vec4(glow, glowStrength * 0.78);
  }
`;

const innerRimFragment = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewPosition;
  void main() {
    vec3 viewDir = normalize(vViewPosition);
    float rim = pow(1.0 - max(0.0, dot(vNormal, viewDir)), 3.4);
    vec3 color = mix(vec3(0.18, 0.56, 1.0), vec3(0.75, 0.93, 1.0), rim);
    gl_FragColor = vec4(color, rim * 0.34);
  }
`;

type GlobeArea = CountryRecord | RegionRecord;

interface GlobeHit {
  country: CountryRecord;
  region: RegionRecord | null;
}

export interface HoverPayload extends GlobeHit {
  x: number;
  y: number;
}

export interface GlobeSceneCallbacks {
  onSelectCountry: (
    country: CountryRecord | null,
    region: RegionRecord | null,
  ) => void;
  onHoverCountry: (hover: HoverPayload | null) => void;
  onInteractionStart?: () => void;
  onWebGLError: () => void;
}

export interface GlobeSceneController {
  setSelectedCountry: (
    country: CountryRecord | null,
    region: RegionRecord | null,
    animate?: boolean,
  ) => void;
  flyToCountry: (area: GlobeArea) => void;
  resetView: () => void;
  zoomBy: (multiplier: number) => void;
  setAutoRotate: (enabled: boolean) => void;
  setReducedMotion: (reduced: boolean) => void;
  dispose: () => void;
}

interface FlyAnimation {
  startDir: THREE.Vector3;
  endDir: THREE.Vector3;
  startDist: number;
  endDist: number;
  startTime: number;
  durationMs: number;
}

function buildLineSegmentsFromPaths(
  paths: readonly (readonly LngLat[])[],
  radius: number,
): THREE.BufferGeometry {
  // Subdivide long segments so their chords stay above the surface at close zoom.
  const stepsBetween = (a: LngLat, b: LngLat) => {
    const lonSpan = Math.abs(b[0] - a[0]);
    if (lonSpan > 180) return 0;
    return Math.max(1, Math.ceil(Math.hypot(lonSpan, b[1] - a[1]) / 1.75));
  };
  let segmentCount = 0;
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      segmentCount += stepsBetween(path[i - 1], path[i]);
    }
  }

  const positions = new Float32Array(segmentCount * 6);
  let offset = 0;
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const b = path[i];
      const steps = stepsBetween(a, b);
      let previous = latLonToVector3(a[1], a[0], radius);
      for (let step = 1; step <= steps; step++) {
        const t = step / steps;
        const next = latLonToVector3(
          a[1] + (b[1] - a[1]) * t,
          a[0] + (b[0] - a[0]) * t,
          radius,
        );
        positions[offset++] = previous.x;
        positions[offset++] = previous.y;
        positions[offset++] = previous.z;
        positions[offset++] = next.x;
        positions[offset++] = next.y;
        positions[offset++] = next.z;
        previous = next;
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  return geometry;
}

function buildOutlineGeometry(areas: readonly GlobeArea[], radius: number) {
  const paths: (readonly LngLat[])[] = [];
  for (const area of areas) {
    for (const polygon of area.polygons) {
      paths.push(...polygon.rings);
    }
  }
  return buildLineSegmentsFromPaths(paths, radius);
}

function patchGeometry(
  west: number,
  north: number,
  lonSpan: number,
  latSpan: number,
  radius: number,
) {
  const radians = Math.PI / 180;
  return new THREE.SphereGeometry(
    radius,
    Math.max(3, Math.ceil(lonSpan)),
    Math.max(2, Math.ceil(latSpan)),
    (west + 180) * radians,
    lonSpan * radians,
    (90 - north) * radians,
    latSpan * radians,
  );
}

function createHighlightSurface(area: GlobeArea, selected: boolean) {
  const patch = createAreaHighlight(area, selected);
  if (!patch) return null;
  const geometry = patchGeometry(
    patch.west,
    patch.north,
    patch.lonSpan,
    patch.latSpan,
    GLOBE_RADIUS * 1.0003,
  );
  const texture = new THREE.CanvasTexture(patch.canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const surface = new THREE.Mesh(geometry, material);
  surface.renderOrder = selected ? 1 : 2;
  return surface;
}

function removeHighlight(
  scene: THREE.Scene,
  surface: ReturnType<typeof createHighlightSurface>,
) {
  if (!surface) return;
  scene.remove(surface);
  surface.geometry.dispose();
  surface.material.map?.dispose();
  surface.material.dispose();
}

function createStarfield(): THREE.Points {
  const count = 850;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);

  // Deterministic pseudo-random stars so visual appearance is stable across renders.
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < count; i++) {
    const u = rand();
    const v = rand();
    const theta = u * Math.PI * 2;
    const phi = Math.acos(2 * v - 1);
    const radius = 26 + rand() * 24;

    positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = radius * Math.cos(phi);
    positions[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);

    const tint = 0.72 + rand() * 0.28;
    colors[i * 3] = tint * 0.85;
    colors[i * 3 + 1] = tint * 0.92;
    colors[i * 3 + 2] = tint;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));

  const material = new THREE.PointsMaterial({
    size: 0.14,
    vertexColors: true,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    sizeAttenuation: true,
  });

  return new THREE.Points(geometry, material);
}

function orientOnSurface(
  object: THREE.Object3D,
  lat: number,
  lon: number,
  radius: number,
) {
  const pos = latLonToVector3(lat, lon, radius);
  object.position.set(pos.x, pos.y, pos.z);
  const normal = new THREE.Vector3(pos.x, pos.y, pos.z).normalize();
  object.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
}

export function createGlobeScene(
  container: HTMLElement,
  dataset: WorldDataset,
  initialReducedMotion: boolean,
  initialAutoRotate: boolean,
  callbacks: GlobeSceneCallbacks,
): GlobeSceneController | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: "high-performance",
    });
  } catch {
    callbacks.onWebGLError();
    return null;
  }

  const canvas = renderer.domElement;
  canvas.className = "travel-globe-canvas";
  canvas.setAttribute("role", "img");
  canvas.setAttribute(
    "aria-label",
    `Interactive 3D globe of visited regions in ${dataset.stats.visitedCount} countries`,
  );
  container.appendChild(canvas);

  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const scene = new THREE.Scene();

  const camera = new THREE.PerspectiveCamera(42, 1, 0.003, 100);
  const initialPos = latLonToVector3(
    DEFAULT_LAT,
    DEFAULT_LON,
    DEFAULT_DISTANCE,
  );
  camera.position.set(initialPos.x, initialPos.y, initialPos.z);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = !initialReducedMotion;
  controls.dampingFactor = 0.075;
  controls.enablePan = false;
  controls.minDistance = MIN_DISTANCE;
  controls.maxDistance = MAX_DISTANCE;
  controls.rotateSpeed = 0.55;
  controls.zoomSpeed = 0.85;
  controls.autoRotateSpeed = 0.38;

  // Lighting tuned for luminous PS3/XMB glass aesthetic.
  const ambientLight = new THREE.AmbientLight(0x8cb8ff, 1.45);
  scene.add(ambientLight);

  const keyLight = new THREE.DirectionalLight(0xeef6ff, 1.7);
  keyLight.position.set(4.5, 3.2, 4.0);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x3a82ff, 0.95);
  rimLight.position.set(-4.5, -2.0, -3.5);
  scene.add(rimLight);

  const hemiLight = new THREE.HemisphereLight(0xb2d5ff, 0x0a1c44, 0.55);
  scene.add(hemiLight);

  const starfield = createStarfield();
  scene.add(starfield);

  // High-resolution dynamic canvas texture for crisp countries + ocean specular mask.
  const isCompact =
    Math.min(window.innerWidth, window.innerHeight) < 700 ||
    (window.devicePixelRatio || 1) <= 1;
  const texWidth = isCompact ? 2048 : 4096;
  const texHeight = texWidth / 2;
  const dynamicTextures = createGlobeTextures(
    dataset.countries,
    texWidth,
    texHeight,
  );

  const colorTexture = new THREE.CanvasTexture(dynamicTextures.colorCanvas);
  colorTexture.colorSpace = THREE.SRGBColorSpace;
  colorTexture.anisotropy = Math.min(
    8,
    renderer.capabilities.getMaxAnisotropy(),
  );
  colorTexture.needsUpdate = true;

  const specularTexture = new THREE.CanvasTexture(
    dynamicTextures.specularCanvas,
  );
  specularTexture.needsUpdate = true;

  const globeGeometry = new THREE.SphereGeometry(GLOBE_RADIUS, 192, 128);
  const globeMaterial = new THREE.MeshPhongMaterial({
    map: colorTexture,
    specularMap: specularTexture,
    specular: new THREE.Color(0x4a82d8),
    shininess: 22,
    emissive: new THREE.Color(0x041230),
    emissiveIntensity: 0.35,
  });
  const globeMesh = new THREE.Mesh(globeGeometry, globeMaterial);
  scene.add(globeMesh);

  // Keep the overview texture resident. Redraw only the camera's neighborhood
  // once the user zooms close enough for individual atlas pixels to be visible.
  const detailMaterial = globeMaterial.clone();
  detailMaterial.map = null;
  detailMaterial.specularMap = null;
  detailMaterial.specular.multiplyScalar(0.12);
  let detailSurface: THREE.Mesh<
    THREE.SphereGeometry,
    THREE.MeshPhongMaterial
  > | null = null;
  let detailWindow: {
    lat: number;
    lon: number;
    latRadius: number;
    lonRadius: number;
    altitude: number;
    aspect: number;
  } | null = null;
  let nextDetailCheck = 0;

  const refreshDetailMap = (now: number, altitude: number) => {
    if (altitude > 0.32) {
      if (detailSurface) detailSurface.visible = false;
      return;
    }
    if (now < nextDetailCheck) return;
    nextDetailCheck = now + 180;
    const { lat, lon } = vector3ToLatLon(
      camera.position.x,
      camera.position.y,
      camera.position.z,
    );
    const aspect = camera.aspect;
    if (detailSurface && detailWindow) {
      const lonDrift = Math.abs(
        THREE.MathUtils.euclideanModulo(lon - detailWindow.lon + 180, 360) -
          180,
      );
      if (
        Math.abs(lat - detailWindow.lat) < detailWindow.latRadius * 0.2 &&
        lonDrift < detailWindow.lonRadius * 0.2 &&
        altitude > detailWindow.altitude * 0.64 &&
        altitude < detailWindow.altitude * 1.18 &&
        Math.abs(aspect / detailWindow.aspect - 1) < 0.08
      ) {
        detailSurface.visible = true;
        return;
      }
    }

    const latRadius =
      THREE.MathUtils.radToDeg(
        altitude * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)),
      ) * 1.9;
    const maxAbsLat = Math.min(89, Math.abs(lat) + latRadius);
    const lonRadius = Math.min(
      180,
      (latRadius * aspect) / Math.cos(THREE.MathUtils.degToRad(maxAbsLat)),
    );
    const bounds = {
      minLon: lon - lonRadius,
      maxLon: lon + lonRadius,
      minLat: Math.max(-90, lat - latRadius),
      maxLat: Math.min(90, lat + latRadius),
    };
    const resolution = isCompact ? 1024 : 1536;
    const width = Math.min(resolution, Math.ceil(resolution * aspect));
    const height = Math.min(resolution, Math.ceil(resolution / aspect));
    const map = createDetailMap(dataset.countries, bounds, width, height);
    if (!map) return;
    const texture = new THREE.CanvasTexture(map);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = colorTexture.anisotropy;
    detailMaterial.map?.dispose();
    detailMaterial.map = texture;
    const geometry = patchGeometry(
      bounds.minLon,
      bounds.maxLat,
      lonRadius * 2,
      bounds.maxLat - bounds.minLat,
      GLOBE_RADIUS * 1.00013,
    );
    if (detailSurface) {
      detailSurface.geometry.dispose();
      detailSurface.geometry = geometry;
      detailSurface.visible = true;
    } else {
      detailSurface = new THREE.Mesh(geometry, detailMaterial);
      scene.add(detailSurface);
    }
    detailWindow = { lat, lon, latRadius, lonRadius, altitude, aspect };
  };

  // Crisp 3D vector borders directly over the sphere.
  const allBordersGeometry = buildLineSegmentsFromPaths(
    dataset.borders,
    GLOBE_RADIUS * 1.00045,
  );
  const allBordersMaterial = new THREE.LineBasicMaterial({
    color: 0x8cc0ff,
    transparent: true,
    opacity: 0.32,
  });
  const allBordersLines = new THREE.LineSegments(
    allBordersGeometry,
    allBordersMaterial,
  );
  scene.add(allBordersLines);

  // Shared Admin-1 edges are drawn once; distant regional borders fade away.
  const regionBordersGeometry = buildLineSegmentsFromPaths(
    dataset.regionBorders,
    GLOBE_RADIUS * 1.00035,
  );
  const regionBordersMaterial = new THREE.LineBasicMaterial({
    color: 0xb5d5eb,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const regionBorders = new THREE.LineSegments(
    regionBordersGeometry,
    regionBordersMaterial,
  );
  scene.add(regionBorders);

  const visitedAreas: GlobeArea[] = [];
  for (const country of dataset.visitedCountries) {
    const regions = country.regions.filter((region) => region.visited);
    if (regions.length) visitedAreas.push(...regions);
    else visitedAreas.push(country);
  }
  const visitedBordersGeometry = buildOutlineGeometry(
    visitedAreas,
    GLOBE_RADIUS * 1.00055,
  );
  const visitedBordersMaterial = new THREE.LineBasicMaterial({
    color: 0x9effe6,
    transparent: true,
    opacity: 0.82,
  });
  const visitedBordersLines = new THREE.LineSegments(
    visitedBordersGeometry,
    visitedBordersMaterial,
  );
  scene.add(visitedBordersLines);

  // Emphasize the selected country’s subdivisions above the worldwide border layer.
  const selectedBorderMaterial = new THREE.LineBasicMaterial({
    color: 0xf4fbff,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
  });
  let selectedBorderLines: THREE.LineSegments | null = null;

  // Atmospheric Fresnel outer halo & subtle inner glass rim.
  const outerAtmosphereGeo = new THREE.SphereGeometry(
    GLOBE_RADIUS * 1.13,
    64,
    48,
  );
  const outerAtmosphereMat = new THREE.ShaderMaterial({
    vertexShader: outerAtmosphereVertex,
    fragmentShader: outerAtmosphereFragment,
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  const outerAtmosphereMesh = new THREE.Mesh(
    outerAtmosphereGeo,
    outerAtmosphereMat,
  );
  scene.add(outerAtmosphereMesh);

  const innerRimGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.012, 64, 48);
  const innerRimMat = new THREE.ShaderMaterial({
    vertexShader: outerAtmosphereVertex,
    fragmentShader: innerRimFragment,
    side: THREE.FrontSide,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  const innerRimMesh = new THREE.Mesh(innerRimGeo, innerRimMat);
  scene.add(innerRimMesh);

  // Dedicated luminous 3D beacons for visited microstates (San Marino, Vatican City).
  const beaconGroup = new THREE.Group();
  scene.add(beaconGroup);

  const microstateHitTargets: THREE.Mesh[] = [];
  const pulsingRings: THREE.Mesh[] = [];
  const stemGeo = new THREE.CylinderGeometry(0.0022, 0.0014, 0.036, 8);
  stemGeo.translate(0, 0.018, 0);
  const capGeo = new THREE.SphereGeometry(0.0085, 16, 16);
  const ringGeo = new THREE.RingGeometry(0.011, 0.0165, 32);
  ringGeo.rotateX(-Math.PI / 2);
  const hitGeo = new THREE.SphereGeometry(0.026, 12, 12);

  const beaconStemMat = new THREE.MeshBasicMaterial({
    color: 0x9cffea,
    transparent: true,
    opacity: 0.9,
  });
  const beaconCapMat = new THREE.MeshBasicMaterial({
    color: 0x64ffd4,
  });
  const beaconRingMat = new THREE.MeshBasicMaterial({
    color: 0x7affde,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });

  const visitedMicrostates = dataset.visitedCountries.filter(
    (country) => country.microstate,
  );

  for (const microstate of visitedMicrostates) {
    const marker = new THREE.Group();
    orientOnSurface(
      marker,
      microstate.lat,
      microstate.lon,
      GLOBE_RADIUS * 1.001,
    );

    const stem = new THREE.Mesh(stemGeo, beaconStemMat);
    const cap = new THREE.Mesh(capGeo, beaconCapMat);
    cap.position.y = 0.038;

    const ring = new THREE.Mesh(ringGeo, beaconRingMat.clone());
    ring.position.y = 0.0025;
    pulsingRings.push(ring);

    const hitSphere = new THREE.Mesh(hitGeo, hitMat);
    hitSphere.position.y = 0.02;
    hitSphere.userData = { country: microstate };
    microstateHitTargets.push(hitSphere);

    marker.add(stem, cap, ring, hitSphere);
    beaconGroup.add(marker);
  }

  // Dynamic focus beacon for whichever country is currently selected.
  const focusBeacon = new THREE.Group();
  focusBeacon.visible = false;
  const focusRingGeo = new THREE.RingGeometry(0.016, 0.024, 40);
  focusRingGeo.rotateX(-Math.PI / 2);
  const focusRingMat = new THREE.MeshBasicMaterial({
    color: 0xf0f9ff,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  const focusRingMesh = new THREE.Mesh(focusRingGeo, focusRingMat);
  focusRingMesh.position.y = 0.0045;

  const focusDotGeo = new THREE.SphereGeometry(0.007, 16, 16);
  const focusDotMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const focusDotMesh = new THREE.Mesh(focusDotGeo, focusDotMat);
  focusDotMesh.position.y = 0.008;

  focusBeacon.add(focusRingMesh, focusDotMesh);
  scene.add(focusBeacon);

  // Runtime state
  let disposed = false;
  let contextLost = false;
  let frameId = 0;
  let reducedMotion = initialReducedMotion;
  let autoRotate = initialAutoRotate && !initialReducedMotion;
  let selectedSurface: ReturnType<typeof createHighlightSurface> = null;
  let hoverSurface: ReturnType<typeof createHighlightSurface> = null;
  let hoveredArea: GlobeArea | null = null;
  let flyAnim: FlyAnimation | null = null;
  let isPointerDown = false;
  let pointerDownX = 0;
  let pointerDownY = 0;
  let lastHoverCheck = 0;

  controls.autoRotate = autoRotate;

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  const updateSelectedVisuals = (
    country: CountryRecord | null,
    region: RegionRecord | null,
  ) => {
    removeHighlight(scene, selectedSurface);
    selectedSurface = null;
    if (selectedBorderLines) {
      scene.remove(selectedBorderLines);
      selectedBorderLines.geometry.dispose();
      selectedBorderLines = null;
    }

    const area = region ?? country;
    focusBeacon.visible = Boolean(country && !region && !country.microstate);
    if (!area || !country) return;

    selectedSurface = createHighlightSurface(area, true);
    if (selectedSurface) scene.add(selectedSurface);

    const outlines = region ? [region] : [country, ...country.regions];
    const geometry = buildOutlineGeometry(outlines, GLOBE_RADIUS * 1.0007);
    selectedBorderMaterial.opacity = region ? 0.94 : 0.32;
    selectedBorderLines = new THREE.LineSegments(
      geometry,
      selectedBorderMaterial,
    );
    selectedBorderLines.renderOrder = 3;
    scene.add(selectedBorderLines);

    orientOnSurface(focusBeacon, area.lat, area.lon, GLOBE_RADIUS * 1.0006);
    focusRingMat.color.setHex(area.visited ? 0x9effee : 0xc7e2ff);
  };

  const clearHover = () => {
    if (!hoveredArea) return;
    removeHighlight(scene, hoverSurface);
    hoverSurface = null;
    hoveredArea = null;
    callbacks.onHoverCountry(null);
  };

  const startFlyTo = (lat: number, lon: number, targetDistance: number) => {
    clearHover();
    const endVec = latLonToVector3(lat, lon, 1);
    const endDir = new THREE.Vector3(endVec.x, endVec.y, endVec.z).normalize();
    const clampedDist = Math.max(
      MIN_DISTANCE,
      Math.min(MAX_DISTANCE, targetDistance),
    );

    if (reducedMotion) {
      flyAnim = null;
      camera.position.copy(endDir.multiplyScalar(clampedDist));
      controls.update();
      renderOnce();
      return;
    }

    const startDist = camera.position.length();
    const startDir = camera.position.clone().normalize();
    flyAnim = {
      startDir,
      endDir,
      startDist,
      endDist: clampedDist,
      startTime: performance.now(),
      durationMs: 850,
    };
  };

  const globeSphere = new THREE.Sphere(new THREE.Vector3(), GLOBE_RADIUS);
  const globePoint = new THREE.Vector3();
  const pickFromEvent = (event: PointerEvent): GlobeHit | null => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    ndc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
    const point = raycaster.ray.intersectSphere(globeSphere, globePoint);

    // Prioritize visible beacons, including those just outside the globe's silhouette.
    const [beacon] = raycaster.intersectObjects(microstateHitTargets, false);
    if (
      beacon &&
      (!point || beacon.distance <= camera.position.distanceTo(point))
    ) {
      const country = beacon.object.userData.country as CountryRecord;
      if (point && camera.position.length() < 1.15) {
        const { lat, lon } = vector3ToLatLon(point.x, point.y, point.z);
        return { country, region: findRegionAtLatLon(country, lat, lon) };
      }
      return { country, region: null };
    }
    if (!point) return null;

    const { lat, lon } = vector3ToLatLon(point.x, point.y, point.z);
    const altitude = camera.position.length() - GLOBE_RADIUS;
    const tolerance = Math.min(1.1, altitude * 0.45);
    const country = findCountryAtLatLon(dataset.countries, lat, lon, tolerance);
    if (!country) return null;
    const region = findRegionAtLatLon(country, lat, lon);
    return { country, region };
  };

  const activePointers = new Set<number>();
  let primaryPointerId: number | null = null;
  let wasMultiTouch = false;

  const onPointerDown = (event: PointerEvent) => {
    activePointers.add(event.pointerId);
    if (activePointers.size > 1) {
      wasMultiTouch = true;
      isPointerDown = false;
      primaryPointerId = null;
      return;
    }
    wasMultiTouch = false;
    primaryPointerId = event.pointerId;
    isPointerDown = true;
    pointerDownX = event.clientX;
    pointerDownY = event.clientY;
    if (flyAnim) {
      flyAnim = null;
    }
    callbacks.onInteractionStart?.();
  };

  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    if (isPointerDown) {
      canvas.style.cursor = "grabbing";
      clearHover();
      return;
    }

    const now = performance.now();
    if (now - lastHoverCheck < 32) return;
    lastHoverCheck = now;

    const hit = pickFromEvent(event);
    if (!hit) {
      canvas.style.cursor = "grab";
      clearHover();
      return;
    }

    canvas.style.cursor = "pointer";
    const area = hit.region ?? hit.country;
    if (hoveredArea !== area) {
      removeHighlight(scene, hoverSurface);
      hoverSurface = createHighlightSurface(area, false);
      if (hoverSurface) scene.add(hoverSurface);
      hoveredArea = area;
    }
    const rect = canvas.getBoundingClientRect();
    callbacks.onHoverCountry({
      ...hit,
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    });
  };

  const onPointerUp = (event: PointerEvent) => {
    activePointers.delete(event.pointerId);
    const isPrimary = primaryPointerId === event.pointerId;
    if (activePointers.size === 0) {
      primaryPointerId = null;
    }
    if (!isPointerDown || !isPrimary || wasMultiTouch) {
      if (activePointers.size === 0) {
        isPointerDown = false;
        wasMultiTouch = false;
      }
      return;
    }
    isPointerDown = false;
    const moved = Math.hypot(
      event.clientX - pointerDownX,
      event.clientY - pointerDownY,
    );
    const tapTolerance = event.pointerType === "touch" ? 12 : 6;
    if (moved > tapTolerance) {
      canvas.style.cursor = "grab";
      return;
    }

    const picked = pickFromEvent(event);
    if (picked) {
      clearHover();
      callbacks.onSelectCountry(picked.country, picked.region);
    }
  };

  const onPointerLeave = () => {
    activePointers.clear();
    primaryPointerId = null;
    wasMultiTouch = false;
    isPointerDown = false;
    clearHover();
  };

  const onWheel = () => {
    if (flyAnim) flyAnim = null;
    clearHover();
    callbacks.onInteractionStart?.();
  };

  const renderOnce = () => {
    if (!disposed && !contextLost) {
      renderer.render(scene, camera);
    }
  };

  const slerpAxis = new THREE.Vector3();
  const slerpQuat = new THREE.Quaternion();
  const currentDir = new THREE.Vector3();

  const tick = (now: number) => {
    frameId = 0;
    if (disposed || contextLost || document.hidden) return;

    if (flyAnim) {
      const t = Math.min(1, (now - flyAnim.startTime) / flyAnim.durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const dot = Math.max(
        -1,
        Math.min(1, flyAnim.startDir.dot(flyAnim.endDir)),
      );
      const angle = Math.acos(dot);

      if (angle > 1e-4) {
        slerpAxis.crossVectors(flyAnim.startDir, flyAnim.endDir);
        if (slerpAxis.lengthSq() < 1e-6) {
          slerpAxis.set(0, 1, 0);
        } else {
          slerpAxis.normalize();
        }
        slerpQuat.setFromAxisAngle(slerpAxis, angle * eased);
        currentDir
          .copy(flyAnim.startDir)
          .applyQuaternion(slerpQuat)
          .normalize();
      } else {
        currentDir.copy(flyAnim.endDir);
      }

      const dist =
        flyAnim.startDist + (flyAnim.endDist - flyAnim.startDist) * eased;
      camera.position.copy(currentDir.multiplyScalar(dist));

      if (t >= 1) {
        flyAnim = null;
      }
    }

    // Scale orbit sensitivity smoothly as user zooms closer to small countries.
    const camDist = camera.position.length();
    const altitude = camDist - GLOBE_RADIUS;
    regionBordersMaterial.opacity =
      0.28 * (1 - THREE.MathUtils.smoothstep(camDist, 1.35, 2.45));
    regionBorders.visible = regionBordersMaterial.opacity > 0.01;
    if (!flyAnim) refreshDetailMap(now, altitude);
    const markerScale = Math.min(
      1,
      altitude * 0.34 + 0.65 * THREE.MathUtils.smoothstep(altitude, 0.35, 1.3),
    );
    for (const marker of beaconGroup.children)
      marker.scale.setScalar(markerScale);
    focusBeacon.scale.setScalar(markerScale);
    controls.zoomSpeed = Math.min(0.85, altitude * 1.6);
    controls.rotateSpeed = Math.max(0.008, Math.min(0.68, altitude * 0.34));
    controls.autoRotate =
      autoRotate && !reducedMotion && !flyAnim && !hoveredArea;
    controls.update();

    // Gentle pulse on microstate beacons and active focus ring.
    if (!reducedMotion) {
      const pulse = (now * 0.0014) % 1;
      for (let i = 0; i < pulsingRings.length; i++) {
        const phase = (pulse + i * 0.37) % 1;
        const scale = 0.85 + phase * 1.45;
        pulsingRings[i].scale.setScalar(scale);
        const mat = pulsingRings[i].material as THREE.MeshBasicMaterial;
        mat.opacity = (1 - phase) * 0.72;
      }

      if (focusBeacon.visible) {
        const fScale = 0.9 + pulse * 1.15;
        focusRingMesh.scale.setScalar(fScale);
        focusRingMat.opacity = (1 - pulse) * 0.9;
      }
    } else {
      for (const ring of pulsingRings) {
        ring.scale.setScalar(1.1);
        (ring.material as THREE.MeshBasicMaterial).opacity = 0.65;
      }
      if (focusBeacon.visible) {
        focusRingMesh.scale.setScalar(1.1);
        focusRingMat.opacity = 0.85;
      }
    }

    renderOnce();
    frameId = window.requestAnimationFrame(tick);
  };

  const stopLoop = () => {
    if (frameId) {
      window.cancelAnimationFrame(frameId);
      frameId = 0;
    }
  };

  const startLoop = () => {
    if (disposed || contextLost || document.hidden || frameId) return;
    frameId = window.requestAnimationFrame(tick);
  };

  const resize = () => {
    if (disposed || contextLost) return;
    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    const pixelCap = width < 768 ? 1.5 : 2;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelCap));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderOnce();
  };

  const onVisibilityChange = () => {
    if (document.hidden) stopLoop();
    else startLoop();
  };

  const onContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    clearHover();
    stopLoop();
  };

  const onContextRestored = () => {
    contextLost = false;
    colorTexture.needsUpdate = true;
    specularTexture.needsUpdate = true;
    resize();
    startLoop();
  };

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);
  document.addEventListener("visibilitychange", onVisibilityChange);
  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerLeave);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("wheel", onWheel, { passive: true });
  canvas.style.cursor = "grab";

  resize();
  startLoop();

  return {
    setSelectedCountry(country, region, animate = true) {
      clearHover();
      updateSelectedVisuals(country, region);
      const area = region ?? country;
      if (area && animate) {
        startFlyTo(area.lat, area.lon, area.zoomDistance);
      }
    },
    flyToCountry(country) {
      startFlyTo(country.lat, country.lon, country.zoomDistance);
    },
    resetView() {
      startFlyTo(DEFAULT_LAT, DEFAULT_LON, DEFAULT_DISTANCE);
    },
    zoomBy(multiplier) {
      const current = camera.position.length();
      const target = Math.max(
        MIN_DISTANCE,
        Math.min(
          MAX_DISTANCE,
          GLOBE_RADIUS + (current - GLOBE_RADIUS) * multiplier,
        ),
      );
      const { lat, lon } = vector3ToLatLon(
        camera.position.x,
        camera.position.y,
        camera.position.z,
      );
      startFlyTo(lat, lon, target);
    },
    setAutoRotate(enabled) {
      autoRotate = enabled;
      controls.autoRotate = autoRotate && !reducedMotion;
    },
    setReducedMotion(reduced) {
      reducedMotion = reduced;
      controls.enableDamping = !reduced;
      controls.autoRotate = autoRotate && !reducedMotion;
      if (reduced && flyAnim) {
        camera.position.copy(flyAnim.endDir).multiplyScalar(flyAnim.endDist);
        flyAnim = null;
        controls.update();
        renderOnce();
      }
    },
    dispose() {
      disposed = true;
      stopLoop();
      resizeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerLeave);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("wheel", onWheel);
      controls.dispose();

      globeGeometry.dispose();
      globeMaterial.dispose();
      detailSurface?.geometry.dispose();
      detailMaterial.map?.dispose();
      detailMaterial.dispose();
      colorTexture.dispose();
      specularTexture.dispose();
      allBordersGeometry.dispose();
      allBordersMaterial.dispose();
      visitedBordersGeometry.dispose();
      visitedBordersMaterial.dispose();
      if (selectedBorderLines) {
        selectedBorderLines.geometry.dispose();
      }
      selectedBorderMaterial.dispose();
      regionBordersGeometry.dispose();
      regionBordersMaterial.dispose();
      removeHighlight(scene, selectedSurface);
      removeHighlight(scene, hoverSurface);
      outerAtmosphereGeo.dispose();
      outerAtmosphereMat.dispose();
      innerRimGeo.dispose();
      innerRimMat.dispose();
      starfield.geometry.dispose();
      (starfield.material as THREE.Material).dispose();
      stemGeo.dispose();
      capGeo.dispose();
      ringGeo.dispose();
      hitGeo.dispose();
      beaconStemMat.dispose();
      beaconCapMat.dispose();
      beaconRingMat.dispose();
      hitMat.dispose();
      for (const ring of pulsingRings) {
        (ring.material as THREE.Material).dispose();
      }
      focusRingGeo.dispose();
      focusRingMat.dispose();
      focusDotGeo.dispose();
      focusDotMat.dispose();

      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
