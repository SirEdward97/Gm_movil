import * as THREE from 'three';
import { getMapMeta, RoadHeightSampler } from './mapLoader';
import {
  HayBaleCollider,
  QualityLevel,
  StageDefinition,
  StaticCollider,
  TrackSample,
} from './types';

export interface BuiltTrack {
  group: THREE.Group;
  mapVisualSlot: THREE.Group;
  isGlbMap: boolean;
  roadSurfaceOffset: number;
  salidaIdx: number;
  metaIdx: number;
  visualHeightSampler?: RoadHeightSampler;
  samples: TrackSample[];
  totalLength: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  hayBales: HayBaleCollider[];
  hayBaleMeshes: THREE.Group[];
  staticColliders: StaticCollider[];
  getHeightAt: (x: number, z: number, hintIndex?: number) => number;
  findClosestSample: (
    x: number,
    z: number,
    hintIndex?: number,
    hintY?: number,
  ) => { index: number; sample: TrackSample; distSq: number; lateral: number };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function createRng(seed: number) {
  let state = seed;
  return function () {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

function createSignTexture(
  text: string,
  bg: string,
  fg: string,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 64);

  const sq = 8;
  for (let y = 0; y < 64; y += sq) {
    for (let x = 0; x < 24; x += sq) {
      ctx.fillStyle = (x / sq + y / sq) % 2 === 0 ? '#ffffff' : '#1b1d24';
      ctx.fillRect(x, y, sq, sq);
      ctx.fillRect(256 - 24 + x, y, sq, sq);
    }
  }

  ctx.fillStyle = fg;
  ctx.font = 'bold 28px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 33);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function interpolateSamplePair(
  a: TrackSample,
  b: TrackSample,
  t: number,
): TrackSample {
  if (t <= 0.0001) return a;
  if (t >= 0.9999) return b;

  const txRaw = a.tx + (b.tx - a.tx) * t;
  const tyRaw = a.ty + (b.ty - a.ty) * t;
  const tzRaw = a.tz + (b.tz - a.tz) * t;
  const tLen = Math.hypot(txRaw, tyRaw, tzRaw) || 1;
  const tx = txRaw / tLen;
  const ty = tyRaw / tLen;
  const tz = tzRaw / tLen;

  const hLen = Math.hypot(tx, tz) || 1;
  const nx = -tz / hLen;
  const nz = tx / hLen;

  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    tx,
    ty,
    tz,
    nx,
    nz,
    s: a.s + (b.s - a.s) * t,
    u: a.u + (b.u - a.u) * t,
    curvature: a.curvature + (b.curvature - a.curvature) * t,
    halfLeft: a.halfLeft + (b.halfLeft - a.halfLeft) * t,
    halfRight: a.halfRight + (b.halfRight - a.halfRight) * t,
    crossSlope: a.crossSlope + (b.crossSlope - a.crossSlope) * t,
  };
}

function projectOnSegmentXZ(
  px: number,
  pz: number,
  a: TrackSample,
  b: TrackSample,
): { t: number; distSq: number } {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-8) {
    const ex = px - a.x;
    const ez = pz - a.z;
    return { t: 0, distSq: ex * ex + ez * ez };
  }
  const rawT = ((px - a.x) * dx + (pz - a.z) * dz) / lenSq;
  const t = Math.max(0, Math.min(1, rawT));
  const qx = a.x + dx * t;
  const qz = a.z + dz * t;
  const ex = px - qx;
  const ez = pz - qz;
  return { t, distSq: ex * ex + ez * ez };
}

function createClosestFinder(samples: TrackSample[]) {
  return (
    x: number,
    z: number,
    hintIndex?: number,
    hintY?: number,
  ): { index: number; sample: TrackSample; distSq: number; lateral: number } => {
    let bestIdx = 0;
    let bestScore = Infinity;
    let bestDistSq = Infinity;

    if (hintIndex !== undefined) {
      const radius = Math.min(68, Math.floor((samples.length - 1) / 2));
      for (let offset = -radius; offset <= radius; offset++) {
        const i = (hintIndex + offset + samples.length) % samples.length;
        const s = samples[i];
        const dx = x - s.x;
        const dz = z - s.z;
        const dSq = dx * dx + dz * dz;
        const dyPen =
          hintY !== undefined ? (hintY - s.y) * (hintY - s.y) * 10 : 0;
        const score = dSq + dyPen;
        if (score < bestScore) {
          bestScore = score;
          bestDistSq = dSq;
          bestIdx = i;
        }
      }
      if (bestDistSq > 1600) {
        bestScore = Infinity;
        for (let i = 0; i < samples.length; i++) {
          const s = samples[i];
          const dx = x - s.x;
          const dz = z - s.z;
          const dSq = dx * dx + dz * dz;
          const dyPen =
            hintY !== undefined ? (hintY - s.y) * (hintY - s.y) * 10 : 0;
          const score = dSq + dyPen;
          if (score < bestScore) {
            bestScore = score;
            bestDistSq = dSq;
            bestIdx = i;
          }
        }
      }
    } else {
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        const dx = x - s.x;
        const dz = z - s.z;
        const dSq = dx * dx + dz * dz;
        const dyPen =
          hintY !== undefined ? (hintY - s.y) * (hintY - s.y) * 10 : 0;
        const score = dSq + dyPen;
        if (score < bestScore) {
          bestScore = score;
          bestDistSq = dSq;
          bestIdx = i;
        }
      }
    }

    // Continuous segment projection between adjacent samples eliminates staircase height jumps!
    let chosenA = samples[bestIdx];
    let chosenB = samples[bestIdx];
    let chosenT = 0;
    let chosenDistSq = bestDistSq;
    let chosenIdx = bestIdx;

    const previousIdx = (bestIdx - 1 + samples.length) % samples.length;
    const nextIdx = (bestIdx + 1) % samples.length;
    if (samples.length > 1) {
      const prevProj = projectOnSegmentXZ(
        x,
        z,
        samples[previousIdx],
        samples[bestIdx],
      );
      if (prevProj.distSq <= chosenDistSq) {
        chosenDistSq = prevProj.distSq;
        chosenA = samples[previousIdx];
        chosenB = samples[bestIdx];
        chosenT = prevProj.t;
        chosenIdx = prevProj.t >= 0.5 ? bestIdx : previousIdx;
      }
    }

    if (samples.length > 1) {
      const nextProj = projectOnSegmentXZ(
        x,
        z,
        samples[bestIdx],
        samples[nextIdx],
      );
      if (nextProj.distSq < chosenDistSq) {
        chosenDistSq = nextProj.distSq;
        chosenA = samples[bestIdx];
        chosenB = samples[nextIdx];
        chosenT = nextProj.t;
        chosenIdx = nextProj.t >= 0.5 ? nextIdx : bestIdx;
      }
    }

    const interp = interpolateSamplePair(chosenA, chosenB, chosenT);
    const lateral = (x - interp.x) * interp.nx + (z - interp.z) * interp.nz;
    return {
      index: chosenIdx,
      sample: interp,
      distSq: chosenDistSq,
      lateral,
    };
  };
}

function addGantryToGroup(
  group: THREE.Group,
  sample: TrackSample,
  label: string,
  bgHex: string,
  pillarColor: number,
  groundLineYOffset: number,
) {
  const gantry = new THREE.Group();
  gantry.position.set(sample.x, sample.y, sample.z);
  gantry.rotation.y = Math.atan2(sample.tx, sample.tz);

  const leftSpan = -(sample.halfLeft + 0.65);
  const rightSpan = sample.halfRight + 0.65;
  const centerOff = (leftSpan + rightSpan) * 0.5;
  const totalSpan = rightSpan - leftSpan;

  const pillarGeo = new THREE.BoxGeometry(0.45, 5.4, 0.45);
  const pillarMat = new THREE.MeshLambertMaterial({ color: pillarColor });

  const leftPillar = new THREE.Mesh(pillarGeo, pillarMat);
  leftPillar.position.set(leftSpan, 2.7, 0);
  gantry.add(leftPillar);

  const rightPillar = new THREE.Mesh(pillarGeo, pillarMat);
  rightPillar.position.set(rightSpan, 2.7, 0);
  gantry.add(rightPillar);

  const bannerTex = createSignTexture(label, bgHex, '#ffffff');
  const banner = new THREE.Mesh(
    new THREE.BoxGeometry(totalSpan + 0.5, 1.4, 0.35),
    new THREE.MeshBasicMaterial({ map: bannerTex }),
  );
  banner.position.set(centerOff, 4.9, 0);
  gantry.add(banner);

  const lineGeo = new THREE.PlaneGeometry(Math.max(6, totalSpan - 1.5), 1.25);
  lineGeo.rotateX(-Math.PI / 2);
  const lineMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const groundLine = new THREE.Mesh(lineGeo, lineMat);
  groundLine.position.set(centerOff, groundLineYOffset, 0);
  gantry.add(groundLine);

  group.add(gantry);
}

function buildGlbBackedTrack(stage: StageDefinition): BuiltTrack | null {
  if (!stage.glbMapKey) return null;
  const meta = getMapMeta(stage.glbMapKey);
  if (!meta || !meta.packedSamples || meta.packedSamples.length < 25) {
    return null;
  }

  const group = new THREE.Group();
  const mapVisualSlot = new THREE.Group();
  group.add(mapVisualSlot);

  const packed = meta.packedSamples;
  const stride = meta.stride || 5;
  const count = Math.floor(packed.length / stride);
  const rawPts: Array<{
    x: number;
    y: number;
    z: number;
    hl: number;
    hr: number;
    cs: number;
  }> = [];

  for (let i = 0; i < count; i++) {
    const base = i * stride;
    rawPts.push({
      x: packed[base],
      y: packed[base + 1],
      z: packed[base + 2],
      hl: packed[base + 3],
      hr: packed[base + 4],
      cs: stride >= 6 ? packed[base + 5] : 0,
    });
  }

  const samples: TrackSample[] = [];
  let cumLen = 0;
  const arcLens = new Float64Array(count);
  for (let i = 1; i < count; i++) {
    cumLen += Math.hypot(
      rawPts[i].x - rawPts[i - 1].x,
      rawPts[i].y - rawPts[i - 1].y,
      rawPts[i].z - rawPts[i - 1].z,
    );
    arcLens[i] = cumLen;
  }
  cumLen += Math.hypot(
    rawPts[0].x - rawPts[count - 1].x,
    rawPts[0].y - rawPts[count - 1].y,
    rawPts[0].z - rawPts[count - 1].z,
  );
  const totalLength = Math.max(1, cumLen);

  let trackMinX = Infinity;
  let trackMaxX = -Infinity;
  let trackMinZ = Infinity;
  let trackMaxZ = -Infinity;

  for (let i = 0; i < count; i++) {
    const p = rawPts[i];
    const prev = rawPts[(i - 1 + count) % count];
    const next = rawPts[(i + 1) % count];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    const tx = dx / len;
    const ty = dy / len;
    const tz = dz / len;

    const hLen = Math.hypot(tx, tz) || 1;
    const nx = -tz / hLen;
    const nz = tx / hLen;

    let curvature = 0;
    if (count > 4) {
      const p0 = rawPts[(i - 2 + count) % count];
      const p2 = rawPts[(i + 2) % count];
      const v1x = p.x - p0.x;
      const v1z = p.z - p0.z;
      const v2x = p2.x - p.x;
      const v2z = p2.z - p.z;
      const cross = v1x * v2z - v1z * v2x;
      const denom = Math.hypot(v1x, v1z) * Math.hypot(v2x, v2z) || 1;
      curvature = cross / denom;
    }

    if (p.x < trackMinX) trackMinX = p.x;
    if (p.x > trackMaxX) trackMaxX = p.x;
    if (p.z < trackMinZ) trackMinZ = p.z;
    if (p.z > trackMaxZ) trackMaxZ = p.z;

    samples.push({
      x: p.x,
      y: p.y,
      z: p.z,
      tx,
      ty,
      tz,
      nx,
      nz,
      s: arcLens[i],
      u: arcLens[i] / totalLength,
      curvature,
      halfLeft: p.hl,
      halfRight: p.hr,
      crossSlope: p.cs,
    });
  }

  const salidaIdx = Math.min(20, samples.length - 1);
  const metaIdx = Math.max(salidaIdx + 10, samples.length - 22);

  addGantryToGroup(
    group,
    samples[salidaIdx],
    'SALIDA',
    '#dc2626',
    stage.colors.bannerPrimary,
    0.03,
  );
  addGantryToGroup(
    group,
    samples[metaIdx],
    'META',
    '#181a20',
    stage.colors.bannerPrimary,
    0.03,
  );

  const findClosestSample = createClosestFinder(samples);
  const getHeightAt = (x: number, z: number, hintIndex?: number): number => {
    const res = findClosestSample(x, z, hintIndex);
    const clampedLat = Math.max(
      -res.sample.halfLeft,
      Math.min(res.sample.halfRight, res.lateral),
    );
    return res.sample.y + res.sample.crossSlope * clampedLat;
  };

  return {
    group,
    mapVisualSlot,
    isGlbMap: true,
    roadSurfaceOffset: 0.022,
    salidaIdx,
    metaIdx,
    samples,
    totalLength,
    bounds: {
      minX: trackMinX - 24,
      maxX: trackMaxX + 24,
      minZ: trackMinZ - 24,
      maxZ: trackMaxZ + 24,
    },
    hayBales: [],
    hayBaleMeshes: [],
    staticColliders: [],
    getHeightAt,
    findClosestSample,
  };
}

export function buildTrack(
  stage: StageDefinition,
  quality: QualityLevel = 'low',
): BuiltTrack {
  const glbTrack = buildGlbBackedTrack(stage);
  if (glbTrack) return glbTrack;

  const isMed = quality === 'medium';
  const group = new THREE.Group();
  const mapVisualSlot = new THREE.Group();
  group.add(mapVisualSlot);

  const rng = createRng(
    stage.id === 'japan' ? 101 : stage.id === 'sardinia' ? 202 : 303,
  );

  const curve = new THREE.CatmullRomCurve3(
    stage.controlPoints.map(p => new THREE.Vector3(p[0], p[1], p[2])),
    false,
    'catmullrom',
    0.45,
  );

  const SAMPLE_COUNT = 440;
  const spacedPts = curve.getSpacedPoints(SAMPLE_COUNT - 1);
  const totalLength = curve.getLength();
  const samples: TrackSample[] = [];
  const roadHalf = stage.roadWidth * 0.5;

  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const p = spacedPts[i];
    const prev = spacedPts[Math.max(0, i - 1)];
    const next = spacedPts[Math.min(SAMPLE_COUNT - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    const tx = dx / len;
    const ty = dy / len;
    const tz = dz / len;

    const hLen = Math.hypot(tx, tz) || 1;
    const nx = -tz / hLen;
    const nz = tx / hLen;

    let curvature = 0;
    if (i > 1 && i < SAMPLE_COUNT - 2) {
      const p0 = spacedPts[i - 2];
      const p2 = spacedPts[i + 2];
      const v1x = p.x - p0.x;
      const v1z = p.z - p0.z;
      const v2x = p2.x - p.x;
      const v2z = p2.z - p.z;
      const cross = v1x * v2z - v1z * v2x;
      const denom = Math.hypot(v1x, v1z) * Math.hypot(v2x, v2z) || 1;
      curvature = cross / denom;
    }

    samples.push({
      x: p.x,
      y: p.y,
      z: p.z,
      tx,
      ty,
      tz,
      nx,
      nz,
      s: (i / (SAMPLE_COUNT - 1)) * totalLength,
      u: i / (SAMPLE_COUNT - 1),
      curvature,
      halfLeft: roadHalf,
      halfRight: roadHalf,
      crossSlope: 0,
    });
  }

  let trackMinX = Infinity;
  let trackMaxX = -Infinity;
  let trackMinZ = Infinity;
  let trackMaxZ = -Infinity;
  for (const s of samples) {
    if (s.x < trackMinX) trackMinX = s.x;
    if (s.x > trackMaxX) trackMaxX = s.x;
    if (s.z < trackMinZ) trackMinZ = s.z;
    if (s.z > trackMaxZ) trackMaxZ = s.z;
  }

  const pad = 135;
  const minX = trackMinX - pad;
  const maxX = trackMaxX + pad;
  const minZ = trackMinZ - pad;
  const maxZ = trackMaxZ + pad;

  const findClosestSample = createClosestFinder(samples);
  const coarseSamples = samples.filter((_, i) => i % 4 === 0);

  const rawHillNoise = (x: number, z: number): number => {
    const n1 = Math.sin(x * 0.022) * Math.cos(z * 0.019) * 5.6;
    const n2 = Math.sin(x * 0.055 + 1.3) * Math.sin(z * 0.048 - 0.7) * 1.9;
    const n3 = Math.cos((x + z) * 0.012) * 4.2;
    return n1 + n2 + n3;
  };

  const getHeightAt = (x: number, z: number): number => {
    let bestDistSq = Infinity;
    let bestS = coarseSamples[0];
    for (let i = 0; i < coarseSamples.length; i++) {
      const s = coarseSamples[i];
      const dx = x - s.x;
      const dz = z - s.z;
      const d = dx * dx + dz * dz;
      if (d < bestDistSq) {
        bestDistSq = d;
        bestS = s;
      }
    }
    const dist = Math.sqrt(bestDistSq);
    const flatRadius = roadHalf + 2.4;
    const blendRadius = roadHalf + 26;

    let hillOffset = rawHillNoise(x, z);
    if (stage.id === 'andes') {
      hillOffset *= 1.8;
      if (dist > 28) hillOffset += (dist - 28) * 0.24;
      if (x < -85 && dist > 26) hillOffset = -6.5 + Math.sin(x * 0.04) * 1.2;
    } else if (stage.id === 'sardinia') {
      hillOffset *= 0.65;
      if (x > 65 && dist > 18) {
        hillOffset -= smoothstep(65, 135, x) * 9.5;
      }
      if (x < -75 && dist > 22) {
        hillOffset += Math.abs(x + 75) * 0.16;
      }
    } else if (dist > 26) {
      hillOffset += (dist - 26) * 0.13;
    }

    const blend = smoothstep(flatRadius, blendRadius, dist);
    return (bestS.y - 0.06) * (1 - blend) + (bestS.y + hillOffset) * blend;
  };

  // Mobile-optimized low-poly terrain
  const terrainW = maxX - minX;
  const terrainD = maxZ - minZ;
  const segX = isMed ? 88 : 62;
  const segZ = isMed ? 116 : 82;
  const terrainGeo = new THREE.PlaneGeometry(terrainW, terrainD, segX, segZ);
  terrainGeo.rotateX(-Math.PI / 2);

  const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(posAttr.count * 3);
  const cLow = new THREE.Color(stage.colors.terrainLow);
  const cHigh = new THREE.Color(stage.colors.terrainHigh);
  const cSand = new THREE.Color(stage.colors.sand ?? stage.colors.terrainLow);
  const cSnow = new THREE.Color(0xf1f5f9);
  const tmpColor = new THREE.Color();

  const centerX = (minX + maxX) * 0.5;
  const centerZ = (minZ + maxZ) * 0.5;

  for (let i = 0; i < posAttr.count; i++) {
    const wx = posAttr.getX(i) + centerX;
    const wz = posAttr.getZ(i) + centerZ;
    const wy = getHeightAt(wx, wz);
    posAttr.setXYZ(i, wx, wy, wz);

    tmpColor.copy(cLow).lerp(cHigh, smoothstep(-2, 16, wy));

    if (stage.hasWater && wy < stage.waterLevel + 1.35) {
      tmpColor.lerp(
        cSand,
        1 - smoothstep(stage.waterLevel - 0.5, stage.waterLevel + 1.35, wy),
      );
    }
    if (stage.hasSnowPeaks && wy > 14.5) {
      tmpColor.lerp(cSnow, smoothstep(14.5, 22, wy));
    }

    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }

  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();

  const terrainMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = isMed;
  group.add(terrainMesh);

  if (stage.hasWater) {
    const waterGeo = new THREE.PlaneGeometry(terrainW * 1.3, terrainD * 1.3);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.MeshLambertMaterial({
      color: stage.colors.water ?? 0x4aaec9,
    });
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.position.set(centerX, stage.waterLevel, centerZ);
    group.add(water);
  }

  // Road Ribbon with Motorsport Red/White Curbs
  const curbOut = roadHalf + 0.72;
  const shoulderOut = roadHalf + 2.2;

  const roadPositions: number[] = [];
  const roadColors: number[] = [];
  const roadIndices: number[] = [];

  const cRoad = new THREE.Color(stage.colors.roadSurface);
  const cShoulder = new THREE.Color(stage.colors.roadShoulder);
  const cLine = new THREE.Color(stage.colors.roadLine);
  const cCurbRed = new THREE.Color(0xdc2626);
  const cCurbWhite = new THREE.Color(0xf8fafc);

  const colsPerSample = 8;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const offsets = [
      -shoulderOut,
      -curbOut,
      -roadHalf,
      -roadHalf * 0.5,
      roadHalf * 0.5,
      roadHalf,
      curbOut,
      shoulderOut,
    ];
    const yOffsets = [-0.28, 0.065, 0.075, 0.08, 0.08, 0.075, 0.065, -0.28];
    const isCorner = Math.abs(s.curvature) > 0.011;
    const redStripe = i % 2 === 0;

    for (let j = 0; j < colsPerSample; j++) {
      const off = offsets[j];
      roadPositions.push(
        s.x + s.nx * off,
        s.y + yOffsets[j],
        s.z + s.nz * off,
      );

      const col = cRoad.clone();
      if (j === 0 || j === 7) {
        col.copy(cShoulder);
      } else if (j === 1 || j === 6) {
        if (isCorner) {
          col.copy(redStripe ? cCurbRed : cCurbWhite);
        } else {
          col.copy(cShoulder);
        }
      } else if (j === 2 || j === 5) {
        if (isCorner) {
          col.copy(redStripe ? cCurbRed : cCurbWhite);
        } else if (stage.surface !== 'dirt') {
          col.copy(cLine);
        }
      } else if (stage.surface === 'dirt') {
        col.lerp(cLine, 0.2);
      }

      roadColors.push(col.r, col.g, col.b);
    }

    if (i < samples.length - 1) {
      const row = i * colsPerSample;
      const nextRow = (i + 1) * colsPerSample;
      for (let j = 0; j < colsPerSample - 1; j++) {
        const a = row + j;
        const b = row + j + 1;
        const c = nextRow + j;
        const d = nextRow + j + 1;
        roadIndices.push(a, b, d, a, d, c);
      }
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(roadPositions, 3),
  );
  roadGeo.setAttribute(
    'color',
    new THREE.Float32BufferAttribute(roadColors, 3),
  );
  roadGeo.setIndex(roadIndices);
  roadGeo.computeVertexNormals();

  const roadMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = isMed;
  group.add(roadMesh);

  addGantryToGroup(
    group,
    samples[10],
    'SALIDA',
    '#dc2626',
    stage.colors.bannerPrimary,
    0.095,
  );
  addGantryToGroup(
    group,
    samples[samples.length - 12],
    'META',
    '#181a20',
    stage.colors.bannerPrimary,
    0.095,
  );

  // Guardrails / Hay Bales
  const hayBales: HayBaleCollider[] = [];
  const hayBaleMeshes: THREE.Group[] = [];
  const staticColliders: StaticCollider[] = [];

  const hayMat = new THREE.MeshLambertMaterial({ color: 0xd9b25f });
  const hayBandRed = new THREE.MeshLambertMaterial({
    color: stage.colors.bannerPrimary,
  });
  const hayBandWhite = new THREE.MeshLambertMaterial({ color: 0xf4f4f4 });
  const hayGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.88, 8);
  const hayBandGeo = new THREE.CylinderGeometry(0.57, 0.57, 0.24, 8);

  const railGeo = new THREE.BoxGeometry(0.18, 0.65, 3.6);
  const railMat = new THREE.MeshLambertMaterial({ color: 0xcbd5e1 });
  const railMatrices: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();

  for (let i = 16; i < samples.length - 18; i += 3) {
    const s = samples[i];
    const absCurv = Math.abs(s.curvature);

    if (absCurv > 0.014) {
      const outerSide = s.curvature > 0 ? -1 : 1;
      if (stage.surface === 'asphalt' || stage.surface === 'mixed') {
        const gx = s.x + s.nx * outerSide * (roadHalf + 1.4);
        const gz = s.z + s.nz * outerSide * (roadHalf + 1.4);
        dummy.position.set(gx, s.y + 0.35, gz);
        dummy.rotation.set(0, Math.atan2(s.tx, s.tz), 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        railMatrices.push(dummy.matrix.clone());
      } else if (i % 6 === 0) {
        const bx = s.x + s.nx * outerSide * (roadHalf + 1.35);
        const bz = s.z + s.nz * outerSide * (roadHalf + 1.35);
        const by = Math.max(s.y - 0.1, getHeightAt(bx, bz));

        const bale = new THREE.Group();
        bale.position.set(bx, by + 0.44, bz);
        bale.add(new THREE.Mesh(hayGeo, hayMat));
        bale.add(
          new THREE.Mesh(
            hayBandGeo,
            hayBales.length % 2 === 0 ? hayBandRed : hayBandWhite,
          ),
        );
        group.add(bale);
        hayBaleMeshes.push(bale);
        hayBales.push({
          index: hayBales.length,
          x: bx,
          y: by + 0.44,
          z: bz,
          vx: 0,
          vy: 0,
          vz: 0,
          rx: 0,
          rz: 0,
          vrx: 0,
          vrz: 0,
          radius: 0.65,
          knocked: false,
        });
      }
    }
  }

  if (railMatrices.length > 0) {
    const railInst = new THREE.InstancedMesh(
      railGeo,
      railMat,
      railMatrices.length,
    );
    railMatrices.forEach((m, idx) => railInst.setMatrixAt(idx, m));
    group.add(railInst);
  }

  const treeCountTarget = isMed ? 320 : 180;
  const treePositions: Array<{
    x: number;
    y: number;
    z: number;
    scale: number;
    colorIdx: number;
  }> = [];

  let attempts = 0;
  while (
    treePositions.length < treeCountTarget &&
    attempts < treeCountTarget * 5
  ) {
    attempts++;
    const rx = minX + 18 + rng() * (terrainW - 36);
    const rz = minZ + 18 + rng() * (terrainD - 36);
    const nearest = findClosestSample(rx, rz);
    const dist = Math.sqrt(nearest.distSq);
    if (dist < roadHalf + 5.5) continue;

    const ry = getHeightAt(rx, rz);
    if (stage.hasWater && ry < stage.waterLevel + 1.2) continue;
    if (stage.hasSnowPeaks && ry > 16.5) continue;

    const scale = 0.75 + rng() * 0.85;
    const colorIdx = Math.floor(rng() * stage.colors.treePrimary.length);
    treePositions.push({ x: rx, y: ry, z: rz, scale, colorIdx });

    if (dist < roadHalf + 15) {
      staticColliders.push({ x: rx, z: rz, radius: 0.6 * scale });
    }
  }

  if (treePositions.length > 0) {
    const trunkInst = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.22, 0.32, 2.0, 5),
      new THREE.MeshLambertMaterial({ color: stage.colors.treeTrunk }),
      treePositions.length,
    );
    const isPine = stage.id === 'andes';
    const canopyGeo = isPine
      ? new THREE.ConeGeometry(1.65, 4.1, 6)
      : new THREE.IcosahedronGeometry(1.6, 0);
    const canopyInst = new THREE.InstancedMesh(
      canopyGeo,
      new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }),
      treePositions.length,
    );

    const palette = stage.colors.treePrimary.map(c => new THREE.Color(c));
    treePositions.forEach((t, idx) => {
      dummy.position.set(t.x, t.y + 0.9 * t.scale, t.z);
      dummy.rotation.set(0, idx * 0.7, 0);
      dummy.scale.setScalar(t.scale);
      dummy.updateMatrix();
      trunkInst.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(t.x, t.y + (isPine ? 3.1 : 2.75) * t.scale, t.z);
      dummy.scale.set(t.scale, t.scale * 1.1, t.scale);
      dummy.updateMatrix();
      canopyInst.setMatrixAt(idx, dummy.matrix);
      canopyInst.setColorAt(idx, palette[t.colorIdx]);
    });

    if (canopyInst.instanceColor) canopyInst.instanceColor.needsUpdate = true;
    group.add(trunkInst);
    group.add(canopyInst);
  }

  return {
    group,
    mapVisualSlot,
    isGlbMap: false,
    roadSurfaceOffset: 0.08,
    salidaIdx: 10,
    metaIdx: samples.length - 12,
    samples,
    totalLength,
    bounds: {
      minX: trackMinX - 18,
      maxX: trackMaxX + 18,
      minZ: trackMinZ - 18,
      maxZ: trackMaxZ + 18,
    },
    hayBales,
    hayBaleMeshes,
    staticColliders,
    getHeightAt,
    findClosestSample,
  };
}
