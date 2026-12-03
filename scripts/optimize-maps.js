const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { Buffer } = require('buffer');
const { execFileSync } = require('child_process');
const THREE = require('three');
const { Document, NodeIO } = require('@gltf-transform/core');
const { ALL_EXTENSIONS, EXTTextureWebP } = require('@gltf-transform/extensions');
const {
  weld,
  simplify,
  quantize,
  prune,
  dedup,
} = require('@gltf-transform/functions');
const { MeshoptSimplifier } = require('meshoptimizer');

const rootDir = path.resolve(__dirname, '..');
const mapsInDir = path.join(rootDir, 'assets', 'mapas');
const mapsOutDir = path.join(
  rootDir,
  'android',
  'app',
  'src',
  'main',
  'assets',
  'game',
  'maps',
);

const MAP_CONFIGS = [
  {
    id: 'monaco',
    file: 'monaco.glb',
    scale: 0.0042,
    routeMode: 'center_route',
    routeShift: -2,
    isRoadDeck: (nodeName, matName) =>
      (/asph|road/i.test(matName) || /_road_|Road/i.test(nodeName)) &&
      !/bld|wall|rail|pillar|sidewalk/i.test(matName),
  },
  {
    id: 'monte_carlo',
    file: 'monte_carlo.glb',
    scale: 0.001,
    routeMode: 'dijkstra',
    routeWaypoints: [
      [-1150, 1000],
      [-900, 990],
      [-700, 850],
      [-550, 600],
      [-450, 400],
      [-250, 350],
      [-100, 180],
      [80, -100],
      [250, -450],
      [400, -700],
      [400, -1100],
      [420, -1500],
      [420, -1900],
      [440, -2250],
    ],
    sceneryRatio: 0.56,
    sceneryError: 0.012,
    textureMaxDim: 512,
    alphaTextureMaxDim: 512,
    roadTextureMaxDim: 1024,
    textureQuality: 86,
    roadTextureQuality: 92,
    isRoadDeck: (_nodeName, matName) => /tarmac_monte/i.test(matName),
    isRoadVisual: (_nodeName, matName) =>
      /tarmac|asph|road|curb|kerb|line/i.test(matName),
  },
  {
    id: 'lake_como',
    file: 'Lake_como.glb',
    scale: 1,
    routeMode: 'dijkstra',
    routeWaypoints: [
      [-1150, -500],
      [-800, -650],
      [-400, -750],
      [0, -780],
      [400, -700],
      [700, -520],
      [650, -350],
      [500, -220],
      [300, -50],
      [0, 0],
      [-350, -180],
      [-750, -180],
      [-1050, -300],
    ],
    sceneryRatio: 0.6,
    sceneryError: 0.012,
    textureMaxDim: 512,
    alphaTextureMaxDim: 512,
    roadTextureMaxDim: 1024,
    textureQuality: 86,
    roadTextureQuality: 92,
    isRoadDeck: (nodeName, matName) =>
      /^Road_road/i.test(nodeName) &&
      /^(?:rood(?:1a|2[a-c]?)?|roud2e)$/i.test(matName),
    isRoadVisual: (nodeName, matName) =>
      /^Road_road/i.test(nodeName) ||
      /rood|start-final/i.test(matName),
  },
  {
    id: 'laguna_seca',
    file: 'lagunaseca.glb',
    scale: 180,
    routeMode: 'dijkstra',
    routeWaypoints: [
      [-100, 875],
      [-180, 850],
      [-250, 600],
      [-420, 400],
      [-600, 300],
      [-620, 0],
      [-550, -250],
      [-350, -500],
      [-180, -850],
      [20, -700],
      [220, -500],
    ],
    sceneryRatio: 0.46,
    sceneryError: 0.012,
    sectorGridN: 1,
    textureMaxDim: 512,
    alphaTextureMaxDim: 512,
    roadTextureMaxDim: 1024,
    textureQuality: 86,
    roadTextureQuality: 92,
    isRoadDeck: (nodeName, _matName) =>
      /^gnd_road_track_\d+_/i.test(nodeName) &&
      !/pit|runoff|dark_patch/i.test(nodeName),
    isRoadVisual: (nodeName, matName) =>
      /gnd_road_track|gnd_conrete|geo_outside_road|asphalt|road_base/i.test(
        `${nodeName} ${matName}`,
      ),
  },
  {
    id: 'letonia',
    file: 'letonia.glb',
    scale: 0.0045,
    routeMode: 'center_route',
    routeShift: -2,
    isRoadDeck: (nodeName, matName) =>
      (/asphalt|insb_road|area1_road|wood|shortcut/i.test(matName) ||
        /_road_/i.test(nodeName)) &&
      !/sidewalk/i.test(matName),
  },
];

function getWorldMatrix(node) {
  const chain = [];
  let cur = node;
  while (cur) {
    chain.unshift(cur);
    cur = cur.getParentNode();
  }
  const mat = new THREE.Matrix4();
  for (const n of chain) {
    const m = n.getMatrix();
    if (m) {
      mat.multiply(new THREE.Matrix4().fromArray(m));
    } else {
      const t = n.getTranslation();
      const r = n.getRotation();
      const s = n.getScale();
      mat.multiply(
        new THREE.Matrix4().compose(
          new THREE.Vector3(t[0], t[1], t[2]),
          new THREE.Quaternion(r[0], r[1], r[2], r[3]),
          new THREE.Vector3(s[0], s[1], s[2]),
        ),
      );
    }
  }
  return mat;
}

function shouldSkipPrimitive(nodeName, matName, mat) {
  const combined = `${nodeName} ${matName}`;
  if (
    /CENTER_ROUTE|customspline|traffic_left|traffic_right|dir_light|Sun_sun|GODRASY/i.test(
      combined,
    )
  ) {
    return true;
  }
  if (/_reverse_/i.test(nodeName)) {
    return true;
  }
  if (/_Xmas_|christmas|_cris_/i.test(combined)) {
    return true;
  }
  if (
    /alp_puddle|third_party_ad_space|fx_glows|fx_mistFlow|alp_clouds_fx/i.test(
      nodeName,
    )
  ) {
    return true;
  }
  if (mat) {
    const col = mat.getBaseColorFactor();
    if (col[3] === 0) return true;
  }
  return false;
}

function optimizeTextureToWebp(buf, maxDim, webpQuality = 90) {
  if (!buf || buf.byteLength < 2048) {
    return { buffer: buf, mimeType: 'image/png' };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maptex-'));
  const inFile = path.join(tmpDir, 'in.png');
  const outFile = path.join(tmpDir, 'out.webp');
  try {
    fs.writeFileSync(inFile, Buffer.from(buf));
    const args = [
      inFile,
      '-resize',
      `${maxDim}x${maxDim}>`,
      '-unsharp',
      '0x0.5+0.45+0.02',
      '-strip',
      '-define',
      'webp:method=4',
      '-quality',
      String(webpQuality),
      outFile,
    ];
    execFileSync('magick', args);
    const outBuf = fs.readFileSync(outFile);
    return {
      buffer: new Uint8Array(outBuf),
      mimeType: 'image/webp',
    };
  } catch (err) {
    console.warn('Texture WebP fallback:', err.message);
    return { buffer: buf, mimeType: 'image/png' };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function collectRoadTriangles(root, scale, roadPred) {
  const tris = [];
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const vc = new THREE.Vector3();

  for (const n of root.listNodes()) {
    const m = n.getMesh();
    if (!m) continue;
    const nodeName = n.getName() || '';
    const wm = getWorldMatrix(n);
    for (const p of m.listPrimitives()) {
      const mat = p.getMaterial();
      const matName = mat ? mat.getName() || '' : '';
      if (shouldSkipPrimitive(nodeName, matName, mat)) continue;
      if (!roadPred(nodeName, matName)) continue;

      const pos = p.getAttribute('POSITION');
      const idx = p.getIndices();
      if (!pos) continue;
      const cnt = idx ? idx.getCount() / 3 : pos.getCount() / 3;
      for (let i = 0; i < cnt; i++) {
        const i0 = idx ? idx.getScalar(i * 3) : i * 3;
        const i1 = idx ? idx.getScalar(i * 3 + 1) : i * 3 + 1;
        const i2 = idx ? idx.getScalar(i * 3 + 2) : i * 3 + 2;
        const e0 = pos.getElement(i0, [0, 0, 0]);
        const e1 = pos.getElement(i1, [0, 0, 0]);
        const e2 = pos.getElement(i2, [0, 0, 0]);
        va.set(e0[0], e0[1], e0[2]).applyMatrix4(wm).multiplyScalar(scale);
        vb.set(e1[0], e1[1], e1[2]).applyMatrix4(wm).multiplyScalar(scale);
        vc.set(e2[0], e2[1], e2[2]).applyMatrix4(wm).multiplyScalar(scale);

        const ux = vb.x - va.x;
        const uy = vb.y - va.y;
        const uz = vb.z - va.z;
        const wx = vc.x - va.x;
        const wy = vc.y - va.y;
        const wz = vc.z - va.z;
        const ny = uz * wx - ux * wz;
        const nx = uy * wz - uz * wy;
        const nz = ux * wy - uy * wx;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        if (Math.abs(ny / nLen) < 0.65) continue;

        tris.push({
          ax: va.x,
          ay: va.y,
          az: va.z,
          bx: vb.x,
          by: vb.y,
          bz: vb.z,
          cx: vc.x,
          cy: vc.y,
          cz: vc.z,
          minX: Math.min(va.x, vb.x, vc.x) - 0.08,
          maxX: Math.max(va.x, vb.x, vc.x) + 0.08,
          minZ: Math.min(va.z, vb.z, vc.z) - 0.08,
          maxZ: Math.max(va.z, vb.z, vc.z) + 0.08,
        });
      }
    }
  }
  return tris;
}

function buildRoadSpatialIndex(tris, cellSize = 16) {
  const cells = new Map();
  for (const tri of tris) {
    const minCellX = Math.floor(tri.minX / cellSize);
    const maxCellX = Math.floor(tri.maxX / cellSize);
    const minCellZ = Math.floor(tri.minZ / cellSize);
    const maxCellZ = Math.floor(tri.maxZ / cellSize);
    for (let cellX = minCellX; cellX <= maxCellX; cellX++) {
      for (let cellZ = minCellZ; cellZ <= maxCellZ; cellZ++) {
        const key = `${cellX},${cellZ}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(tri);
      }
    }
  }
  return { cellSize, cells };
}

function raycastRoadCandidates(tris, x, z, spatialIndex) {
  const hits = [];
  const candidates = spatialIndex
    ? spatialIndex.cells.get(
        `${Math.floor(x / spatialIndex.cellSize)},${Math.floor(
          z / spatialIndex.cellSize,
        )}`,
      ) || []
    : tris;
  for (const t of candidates) {
    if (x < t.minX || x > t.maxX || z < t.minZ || z > t.maxZ) continue;
    const v0x = t.cx - t.ax;
    const v0z = t.cz - t.az;
    const v1x = t.bx - t.ax;
    const v1z = t.bz - t.az;
    const v2x = x - t.ax;
    const v2z = z - t.az;
    const denom = v0x * v1z - v1x * v0z;
    if (Math.abs(denom) < 1e-8) continue;
    const inv = 1 / denom;
    const u = (v2x * v1z - v1x * v2z) * inv;
    if (u < -0.015) continue;
    const v = (v0x * v2z - v2x * v0z) * inv;
    if (v < -0.015 || u + v > 1.015) continue;
    hits.push(t.ay + u * (t.cy - t.ay) + v * (t.by - t.ay));
  }
  return hits;
}

function smoothCyclicArray(arr, passes = 4) {
  const n = arr.length;
  let cur = Float64Array.from(arr);
  let nxt = new Float64Array(n);
  const weights = [1, 4, 6, 4, 1];
  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) {
        sum += cur[(i + k + n) % n] * weights[k + 2];
      }
      nxt[i] = sum / 16;
    }
    const tmp = cur;
    cur = nxt;
    nxt = tmp;
  }
  return cur;
}

function despikeCyclicY(arr) {
  const n = arr.length;
  const out = Float64Array.from(arr);
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < n; i++) {
      const prev = out[(i - 1 + n) % n];
      const next = out[(i + 1) % n];
      const expected = (prev + next) * 0.5;
      if (Math.abs(out[i] - expected) > 0.1) {
        out[i] = expected;
      }
    }
  }
  return out;
}

function extractCenterRouteLoop(root, scale, shift) {
  let rawPts = [];
  for (const n of root.listNodes()) {
    const m = n.getMesh();
    if (!m || !/CENTER_ROUTE/i.test(n.getName() || '')) continue;
    const wm = getWorldMatrix(n);
    const p = m.listPrimitives()[0];
    const pos = p.getAttribute('POSITION');
    const idx = p.getIndices();
    const total = idx ? idx.getCount() : pos.getCount();
    for (let i = 0; i < total; i++) {
      const vi = idx ? idx.getScalar(i) : i;
      const e = pos.getElement(vi, [0, 0, 0]);
      const v = new THREE.Vector3(e[0], e[1], e[2])
        .applyMatrix4(wm)
        .multiplyScalar(scale);
      if (!rawPts.length || v.distanceTo(rawPts[rawPts.length - 1]) > 0.8) {
        rawPts.push(v);
      }
    }
  }
  if (
    rawPts.length > 2 &&
    rawPts[0].distanceTo(rawPts[rawPts.length - 1]) < 1.2
  ) {
    rawPts.pop();
  }
  if (shift !== 0 && rawPts.length > 0) {
    const len = rawPts.length;
    const normShift = ((shift % len) + len) % len;
    rawPts = rawPts.slice(normShift).concat(rawPts.slice(0, normShift));
  }
  return rawPts;
}

function extractAlpsDijkstraLoop(root, scale) {
  const tris = [];
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const vc = new THREE.Vector3();

  for (const n of root.listNodes()) {
    const m = n.getMesh();
    if (!m) continue;
    const nm = n.getName() || '';
    const isMainAsph = /^alp_asphalt_\d\d_(?!shortcut|decals)/i.test(nm);
    const isConc10 = /alp_area_10INT.*ConcreteRoad/i.test(nm);
    if (!isMainAsph && !isConc10) continue;

    const wm = getWorldMatrix(n);
    for (const p of m.listPrimitives()) {
      const pos = p.getAttribute('POSITION');
      const idx = p.getIndices();
      const cnt = idx ? idx.getCount() / 3 : pos.getCount() / 3;
      for (let i = 0; i < cnt; i++) {
        const i0 = idx ? idx.getScalar(i * 3) : i * 3;
        const i1 = idx ? idx.getScalar(i * 3 + 1) : i * 3 + 1;
        const i2 = idx ? idx.getScalar(i * 3 + 2) : i * 3 + 2;
        const e0 = pos.getElement(i0, [0, 0, 0]);
        const e1 = pos.getElement(i1, [0, 0, 0]);
        const e2 = pos.getElement(i2, [0, 0, 0]);
        va.set(e0[0], e0[1], e0[2]).applyMatrix4(wm).multiplyScalar(scale);
        vb.set(e1[0], e1[1], e1[2]).applyMatrix4(wm).multiplyScalar(scale);
        vc.set(e2[0], e2[1], e2[2]).applyMatrix4(wm).multiplyScalar(scale);
        const ux = vb.x - va.x;
        const uy = vb.y - va.y;
        const uz = vb.z - va.z;
        const wx = vc.x - va.x;
        const wy = vc.y - va.y;
        const wz = vc.z - va.z;
        const ny = uz * wx - ux * wz;
        const nx = uy * wz - uz * wy;
        const nz = ux * wy - uy * wx;
        if (Math.abs(ny / (Math.hypot(nx, ny, nz) || 1)) < 0.55) continue;
        tris.push({
          verts: [va.clone(), vb.clone(), vc.clone()],
          center: new THREE.Vector3(
            (va.x + vb.x + vc.x) / 3,
            (va.y + vb.y + vc.y) / 3,
            (va.z + vb.z + vc.z) / 3,
          ),
          nm,
        });
      }
    }
  }

  const keyV = v =>
    `${Math.round(v.x * 3)},${Math.round(v.y * 3)},${Math.round(v.z * 3)}`;
  const edgeMap = new Map();
  tris.forEach((t, ti) => {
    const ks = t.verts.map(keyV);
    for (let e = 0; e < 3; e++) {
      const a = ks[e];
      const b = ks[(e + 1) % 3];
      const ek = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (!edgeMap.has(ek)) edgeMap.set(ek, []);
      edgeMap.get(ek).push({
        ti,
        mid: t.verts[e].clone().add(t.verts[(e + 1) % 3]).multiplyScalar(0.5),
      });
    }
  });

  const adj = Array.from({ length: tris.length }, () => []);
  const boundaryPts = [];
  for (const list of edgeMap.values()) {
    if (list.length === 1) {
      boundaryPts.push(list[0].mid);
    } else {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          adj[list[i].ti].push(list[j].ti);
          adj[list[j].ti].push(list[i].ti);
        }
      }
    }
  }

  const seamDist = 9.0 * scale;
  const seamY = 2.5 * scale;
  for (let i = 0; i < tris.length; i++) {
    if (adj[i].length >= 3) continue;
    for (let j = i + 1; j < tris.length; j++) {
      if (tris[i].nm === tris[j].nm) continue;
      const d = tris[i].center.distanceTo(tris[j].center);
      if (d < seamDist && Math.abs(tris[i].center.y - tris[j].center.y) < seamY) {
        adj[i].push(j);
        adj[j].push(i);
      }
    }
  }

  const clearance = tris.map(t => {
    let minD = Infinity;
    for (let i = 0; i < boundaryPts.length; i++) {
      const dy = Math.abs(t.center.y - boundaryPts[i].y);
      if (dy > 6 * scale) continue;
      const dx = t.center.x - boundaryPts[i].x;
      const dz = t.center.z - boundaryPts[i].z;
      const d = dx * dx + dz * dz;
      if (d < minD) minD = d;
    }
    return Math.sqrt(minD);
  });

  function closestTri(ux, uy, uz) {
    const p = new THREE.Vector3(ux * scale, uy * scale, uz * scale);
    let best = 0;
    let bd = Infinity;
    tris.forEach((t, i) => {
      const d = t.center.distanceTo(p) - Math.min(8 * scale, clearance[i]) * 0.5;
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  }

  function dijkstra(start, goal) {
    const dist = new Float64Array(tris.length).fill(Infinity);
    const prev = new Int32Array(tris.length).fill(-1);
    const used = new Uint8Array(tris.length);
    dist[start] = 0;
    for (let step = 0; step < tris.length; step++) {
      let u = -1;
      let best = Infinity;
      for (let i = 0; i < tris.length; i++) {
        if (!used[i] && dist[i] < best) {
          best = dist[i];
          u = i;
        }
      }
      if (u === -1 || u === goal) break;
      used[u] = 1;
      for (const v of adj[u]) {
        const d = tris[u].center.distanceTo(tris[v].center);
        const c = Math.max(
          1.2 * scale,
          Math.min(10 * scale, (clearance[u] + clearance[v]) * 0.5),
        );
        const w = d * (1 + (28 * scale * scale) / (c * c));
        if (dist[u] + w < dist[v]) {
          dist[v] = dist[u] + w;
          prev[v] = u;
        }
      }
    }
    const path = [];
    let cur = goal;
    while (cur !== -1) {
      path.unshift(cur);
      cur = prev[cur];
    }
    return path;
  }

  const wps = [
    closestTri(240, 17, -178),
    closestTri(-50, 46, -210),
    closestTri(-320, 102, -295),
    closestTri(-798, 183, -218),
    closestTri(-865, 215, -10),
    closestTri(-620, 255, 190),
    closestTri(-310, 320, 355),
    closestTri(40, 345, 399),
    closestTri(450, 255, 385),
    closestTri(720, 145, 230),
    closestTri(910, 103, -20),
    closestTri(640, 37, -165),
  ];

  const rawLoop = [];
  for (let i = 0; i < wps.length; i++) {
    const seg = dijkstra(wps[i], wps[(i + 1) % wps.length]);
    for (let k = i === 0 ? 0 : 1; k < seg.length; k++) {
      rawLoop.push(seg[k]);
    }
  }

  // Stack-based spur pruning eliminates any revisited triangle or out-and-back U-turn!
  const pruned = [];
  for (const ti of rawLoop) {
    let foundIdx = -1;
    const searchStart = Math.max(0, pruned.length - 300);
    for (let j = pruned.length - 1; j >= searchStart; j--) {
      if (pruned[j] === ti) {
        foundIdx = j;
        break;
      }
    }
    if (foundIdx !== -1) {
      pruned.length = foundIdx + 1;
    } else {
      pruned.push(ti);
    }
  }
  while (pruned.length > 10 && pruned[0] === pruned[pruned.length - 1]) {
    pruned.pop();
  }

  const controlPts = [tris[pruned[0]].center.clone()];
  for (let i = 1; i < pruned.length; i++) {
    const pt = tris[pruned[i]].center;
    if (pt.distanceTo(controlPts[controlPts.length - 1]) >= 14) {
      controlPts.push(pt.clone());
    }
  }
  if (
    controlPts.length > 3 &&
    controlPts[0].distanceTo(controlPts[controlPts.length - 1]) < 9
  ) {
    controlPts.pop();
  }
  return controlPts;
}

function extractDijkstraLoop(roadDeckTris, routeWaypoints) {
  const tris = roadDeckTris.map(t => {
    const verts = [
      new THREE.Vector3(t.ax, t.ay, t.az),
      new THREE.Vector3(t.bx, t.by, t.bz),
      new THREE.Vector3(t.cx, t.cy, t.cz),
    ];
    return {
      verts,
      center: verts[0].clone().add(verts[1]).add(verts[2]).multiplyScalar(1 / 3),
    };
  });
  const vertexKey = v =>
    `${Math.round(v.x * 3)},${Math.round(v.y * 3)},${Math.round(v.z * 3)}`;
  const edgeMap = new Map();
  tris.forEach((tri, index) => {
    const keys = tri.verts.map(vertexKey);
    for (let edge = 0; edge < 3; edge++) {
      const start = keys[edge];
      const end = keys[(edge + 1) % 3];
      const key = start < end ? `${start}|${end}` : `${end}|${start}`;
      if (!edgeMap.has(key)) edgeMap.set(key, []);
      edgeMap.get(key).push({
        index,
        midpoint: tri.verts[edge]
          .clone()
          .add(tri.verts[(edge + 1) % 3])
          .multiplyScalar(0.5),
      });
    }
  });

  const adjacency = Array.from({ length: tris.length }, () => []);
  for (const edge of edgeMap.values()) {
    if (edge.length < 2) continue;
    for (let i = 0; i < edge.length; i++) {
      for (let j = i + 1; j < edge.length; j++) {
        adjacency[edge[i].index].push(edge[j].index);
        adjacency[edge[j].index].push(edge[i].index);
      }
    }
  }

  const seen = new Uint8Array(tris.length);
  let mainComponent = [];
  for (let i = 0; i < tris.length; i++) {
    if (seen[i]) continue;
    const queue = [i];
    const component = [];
    seen[i] = 1;
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const current = queue[cursor];
      component.push(current);
      for (const next of adjacency[current]) {
        if (seen[next]) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    if (component.length > mainComponent.length) {
      mainComponent = component;
    }
  }
  if (mainComponent.length === 0) {
    throw new Error('Map has no connected asphalt road mesh.');
  }

  const mainSet = new Set(mainComponent);
  const boundaryPoints = [];
  for (const edge of edgeMap.values()) {
    const mainEdges = edge.filter(entry => mainSet.has(entry.index));
    if (mainEdges.length === 1) {
      boundaryPoints.push(mainEdges[0].midpoint);
    }
  }
  if (boundaryPoints.length === 0) {
    throw new Error('Could not find the map road boundaries.');
  }

  const clearance = new Float32Array(tris.length);
  for (const index of mainComponent) {
    const center = tris[index].center;
    let minDistanceSq = Infinity;
    for (const boundary of boundaryPoints) {
      if (Math.abs(center.y - boundary.y) > 6) continue;
      const dx = center.x - boundary.x;
      const dz = center.z - boundary.z;
      minDistanceSq = Math.min(minDistanceSq, dx * dx + dz * dz);
    }
    clearance[index] =
      minDistanceSq === Infinity ? 0 : Math.sqrt(minDistanceSq);
  }

  function closestTri(x, z) {
    const targetX = x;
    const targetZ = z;
    let bestIndex = -1;
    let bestDistance = Infinity;
    for (const index of mainComponent) {
      const tri = tris[index];
      const distance =
        Math.hypot(tri.center.x - targetX, tri.center.z - targetZ) -
        Math.min(8, clearance[index]) * 0.5;
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    }
    return bestIndex;
  }

  class MinHeap {
    constructor() {
      this.values = [];
    }

    push(cost, index) {
      const item = { cost, index };
      let position = this.values.length;
      this.values.push(item);
      while (position > 0) {
        const parent = Math.floor((position - 1) / 2);
        if (this.values[parent].cost <= item.cost) break;
        this.values[position] = this.values[parent];
        position = parent;
      }
      this.values[position] = item;
    }

    pop() {
      if (this.values.length === 0) return null;
      const first = this.values[0];
      const last = this.values.pop();
      if (this.values.length > 0 && last) {
        let position = 0;
        while (true) {
          let child = position * 2 + 1;
          if (child >= this.values.length) break;
          if (
            child + 1 < this.values.length &&
            this.values[child + 1].cost < this.values[child].cost
          ) {
            child++;
          }
          if (this.values[child].cost >= last.cost) break;
          this.values[position] = this.values[child];
          position = child;
        }
        this.values[position] = last;
      }
      return first;
    }
  }

  function dijkstra(start, goal) {
    const distances = new Float64Array(tris.length).fill(Infinity);
    const previous = new Int32Array(tris.length).fill(-1);
    const heap = new MinHeap();
    distances[start] = 0;
    heap.push(0, start);
    let reached = false;

    while (heap.values.length > 0) {
      const current = heap.pop();
      if (!current || current.cost > distances[current.index]) continue;
      if (current.index === goal) {
        reached = true;
        break;
      }
      for (const next of adjacency[current.index]) {
        const distance = tris[current.index].center.distanceTo(
          tris[next].center,
        );
        const localClearance = Math.max(
          1.2,
          Math.min(10, (clearance[current.index] + clearance[next]) * 0.5),
        );
        const weight = distance * (1 + 28 / localClearance ** 2);
        const candidate = current.cost + weight;
        if (candidate < distances[next]) {
          distances[next] = candidate;
          previous[next] = current.index;
          heap.push(candidate, next);
        }
      }
    }
    if (!reached) {
      throw new Error('Could not connect map route waypoints.');
    }

    const routePath = [];
    for (let current = goal; current !== -1; current = previous[current]) {
      routePath.unshift(current);
    }
    return routePath;
  }

  const waypoints = routeWaypoints.map(([x, z]) => closestTri(x, z));
  if (waypoints.some(index => index < 0)) {
    throw new Error('Could not place map route waypoints.');
  }
  const rawLoop = [];
  for (let i = 0; i < waypoints.length; i++) {
    const segment = dijkstra(waypoints[i], waypoints[(i + 1) % waypoints.length]);
    for (let j = i === 0 ? 0 : 1; j < segment.length; j++) {
      rawLoop.push(segment[j]);
    }
  }

  const controlPoints = [];
  for (const index of rawLoop) {
    const point = tris[index].center;
    if (
      controlPoints.length === 0 ||
      point.distanceTo(controlPoints[controlPoints.length - 1]) >= 7
    ) {
      controlPoints.push(point.clone());
    }
  }
  if (
    controlPoints.length > 3 &&
    controlPoints[0].distanceTo(controlPoints[controlPoints.length - 1]) < 4.5
  ) {
    controlPoints.pop();
  }
  if (controlPoints.length < 4) {
    throw new Error('Map route extraction produced too few points.');
  }
  return controlPoints;
}

function buildPlayableTrackSamples(
  roadDeckTris,
  rawLoopPts,
  spatialIndex,
) {
  const closedCurve = new THREE.CatmullRomCurve3(
    rawLoopPts,
    true,
    'centripetal',
    0.5,
  );
  const LOOP_SAMPLES = 1560;
  const spaced = closedCurve.getSpacedPoints(LOOP_SAMPLES);
  spaced.pop();
  const n = spaced.length;

  // Pass 1: Raycast continuous road deck height Y along the loop
  const ys = new Float64Array(n);
  let prevY = null;
  for (let i = 0; i < n; i++) {
    const p = spaced[i];
    const cands = raycastRoadCandidates(roadDeckTris, p.x, p.z, spatialIndex);
    let y = prevY ?? p.y;
    if (cands.length > 0) {
      const refY = prevY ?? p.y;
      cands.sort((a, b) => Math.abs(a - refY) - Math.abs(b - refY));
      if (prevY === null || Math.abs(cands[0] - prevY) < 1.8) {
        y = cands[0];
      }
    }
    ys[i] = y;
    prevY = y;
  }

  // Pass 2: Gentle lateral recentering between left and right asphalt edges
  const rawShift = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const prev = spaced[(i - 1 + n) % n];
    const next = spaced[(i + 1) % n];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const hLen = Math.hypot(dx, dz) || 1;
    const nx = -dz / hLen;
    const nz = dx / hLen;
    const baseY = ys[i];

    let leftClear = 0;
    let rightClear = 0;
    for (let d = 0.6; d <= 16; d += 0.6) {
      const cands = raycastRoadCandidates(
        roadDeckTris,
        spaced[i].x - nx * d,
        spaced[i].z - nz * d,
        spatialIndex,
      );
      if (cands.some(cy => Math.abs(cy - baseY) < 1.5)) leftClear = d;
      else break;
    }
    for (let d = 0.6; d <= 16; d += 0.6) {
      const cands = raycastRoadCandidates(
        roadDeckTris,
        spaced[i].x + nx * d,
        spaced[i].z + nz * d,
        spatialIndex,
      );
      if (cands.some(cy => Math.abs(cy - baseY) < 1.5)) rightClear = d;
      else break;
    }
    rawShift[i] = Math.max(-2.0, Math.min(2.0, (rightClear - leftClear) * 0.32));
  }

  const smoothShift = smoothCyclicArray(rawShift, 10);
  const xs = new Float64Array(n);
  const zs = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const prev = spaced[(i - 1 + n) % n];
    const next = spaced[(i + 1) % n];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const hLen = Math.hypot(dx, dz) || 1;
    const nx = -dz / hLen;
    const nz = dx / hLen;
    xs[i] = spaced[i].x + nx * smoothShift[i];
    zs[i] = spaced[i].z + nz * smoothShift[i];
  }

  const smoothX = smoothCyclicArray(xs, 6);
  const smoothZ = smoothCyclicArray(zs, 6);

  // Pass 3: Re-raycast pure road deck Y at smoothed XZ, despike & multi-pass smooth!
  const rawY = new Float64Array(n);
  prevY = ys[0];
  for (let i = 0; i < n; i++) {
    const cands = raycastRoadCandidates(
      roadDeckTris,
      smoothX[i],
      smoothZ[i],
      spatialIndex,
    );
    if (cands.length > 0) {
      cands.sort((a, b) => Math.abs(a - prevY) - Math.abs(b - prevY));
      if (Math.abs(cands[0] - prevY) < 1.5) {
        prevY = cands[0];
      }
    }
    rawY[i] = prevY;
  }

  const despikedY = despikeCyclicY(rawY);
  const smoothY = smoothCyclicArray(despikedY, 6);

  // Pass 4: Measure road half-widths & lateral banking
  const halfLeftArr = new Float64Array(n);
  const halfRightArr = new Float64Array(n);
  const crossSlopeArr = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const prevIdx = (i - 1 + n) % n;
    const nextIdx = (i + 1) % n;
    const dx = smoothX[nextIdx] - smoothX[prevIdx];
    const dz = smoothZ[nextIdx] - smoothZ[prevIdx];
    const hLen = Math.hypot(dx, dz) || 1;
    const nx = -dz / hLen;
    const nz = dx / hLen;
    const baseY = smoothY[i];

    let measuredL = 0;
    let measuredR = 0;
    let yAtL = baseY;
    let yAtR = baseY;

    for (let d = 0.5; d <= 15.0; d += 0.5) {
      const cands = raycastRoadCandidates(
        roadDeckTris,
        smoothX[i] - nx * d,
        smoothZ[i] - nz * d,
        spatialIndex,
      );
      const near = cands.filter(cy => Math.abs(cy - baseY) < 1.6);
      if (near.length > 0) {
        measuredL = d;
        if (Math.abs(d - 3.0) < 0.26) yAtL = near[0];
      } else {
        break;
      }
    }
    for (let d = 0.5; d <= 15.0; d += 0.5) {
      const cands = raycastRoadCandidates(
        roadDeckTris,
        smoothX[i] + nx * d,
        smoothZ[i] + nz * d,
        spatialIndex,
      );
      const near = cands.filter(cy => Math.abs(cy - baseY) < 1.6);
      if (near.length > 0) {
        measuredR = d;
        if (Math.abs(d - 3.0) < 0.26) yAtR = near[0];
      } else {
        break;
      }
    }

    const lClear = measuredL >= 3.5 ? measuredL : 5.5;
    const rClear = measuredR >= 3.5 ? measuredR : 5.5;
    halfLeftArr[i] = Math.max(4.8, Math.min(13.5, lClear));
    halfRightArr[i] = Math.max(4.8, Math.min(13.5, rClear));
    crossSlopeArr[i] = Math.max(-0.18, Math.min(0.18, (yAtR - yAtL) / 6.0));
  }

  const smoothHL = smoothCyclicArray(halfLeftArr, 5);
  const smoothHR = smoothCyclicArray(halfRightArr, 5);
  const smoothCS = smoothCyclicArray(crossSlopeArr, 8);

  const finalSamples = [];
  for (let i = 0; i < n; i++) {
    finalSamples.push({
      x: smoothX[i],
      y: smoothY[i],
      z: smoothZ[i],
      halfLeft: smoothHL[i],
      halfRight: smoothHR[i],
      crossSlope: smoothCS[i],
    });
  }
  return finalSamples;
}

async function processMap(cfg) {
  await MeshoptSimplifier.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const inPath = path.join(mapsInDir, cfg.file);
  console.log(`\nProcessing HD WebP map: ${cfg.file} (scale=${cfg.scale})...`);

  const srcDoc = await io.read(inPath);
  const srcRoot = srcDoc.getRoot();

  // 1. Extract pure road deck triangles & smooth 1,560-point 3D loop samples
  const roadDeckTris = collectRoadTriangles(srcRoot, cfg.scale, cfg.isRoadDeck);
  const roadSpatialIndex = buildRoadSpatialIndex(roadDeckTris);
  const rawLoop =
    cfg.routeMode === 'center_route'
      ? extractCenterRouteLoop(srcRoot, cfg.scale, cfg.routeShift)
      : cfg.routeMode === 'dijkstra'
        ? extractDijkstraLoop(
            roadDeckTris,
            cfg.routeWaypoints,
          )
        : extractAlpsDijkstraLoop(srcRoot, cfg.scale);

  const trackSamples = buildPlayableTrackSamples(
    roadDeckTris,
    rawLoop,
    roadSpatialIndex,
  );
  const origin = {
    x: trackSamples[0].x,
    y: trackSamples[0].y,
    z: trackSamples[0].z,
  };

  let totalArcLen = 0;
  for (let i = 0; i < trackSamples.length; i++) {
    trackSamples[i].x -= origin.x;
    trackSamples[i].y -= origin.y;
    trackSamples[i].z -= origin.z;
    if (i > 0) {
      totalArcLen += Math.hypot(
        trackSamples[i].x - trackSamples[i - 1].x,
        trackSamples[i].y - trackSamples[i - 1].y,
        trackSamples[i].z - trackSamples[i - 1].z,
      );
    }
  }
  const first = trackSamples[0];
  const last = trackSamples[trackSamples.length - 1];
  totalArcLen += Math.hypot(
    first.x - last.x,
    first.y - last.y,
    first.z - last.z,
  );

  // 2. Build HD WebP mobile-optimized GLB grouped into 3x3 spatial sectors
  const outDoc = new Document();
  outDoc.createExtension(EXTTextureWebP).setRequired(false);
  const outBuf = outDoc.createBuffer();
  const outScene = outDoc.createScene(cfg.id);

  const texByHash = new Map();
  const mapSrcTexToOut = new Map();

  const alphaSrcTextures = new Set();
  const roadSrcTextures = new Set();
  for (const n of srcRoot.listNodes()) {
    const m = n.getMesh();
    if (!m) continue;
    const nodeName = n.getName() || '';
    for (const p of m.listPrimitives()) {
      const mat = p.getMaterial();
      if (!mat) continue;
      const matName = mat.getName() || '';
      if (shouldSkipPrimitive(nodeName, matName, mat)) continue;
      const tex = mat.getBaseColorTexture();
      if (!tex) continue;
      if (mat.getAlphaMode() !== 'OPAQUE') {
        alphaSrcTextures.add(tex);
      }
      if ((cfg.isRoadVisual || cfg.isRoadDeck)(nodeName, matName)) {
        roadSrcTextures.add(tex);
      }
    }
  }

  // Resize road, scenery, and foliage textures to map-specific mobile limits.
  for (const srcTex of srcRoot.listTextures()) {
    const img = srcTex.getImage();
    if (!img) continue;
    const needsAlpha = alphaSrcTextures.has(srcTex);
    const isRoadTex = roadSrcTextures.has(srcTex);
    const hashKey = `${crypto.createHash('md5').update(img).digest('hex')}_${needsAlpha ? 'A' : isRoadTex ? 'R' : 'O'}`;

    if (texByHash.has(hashKey)) {
      mapSrcTexToOut.set(srcTex, texByHash.get(hashKey));
      continue;
    }

    const maxDim = needsAlpha
      ? cfg.alphaTextureMaxDim || 768
      : isRoadTex
        ? cfg.roadTextureMaxDim || cfg.textureMaxDim || 1024
      : cfg.textureMaxDim || 1024;
    const q = isRoadTex
      ? cfg.roadTextureQuality || 92
      : cfg.textureQuality || 88;
    const opt = optimizeTextureToWebp(img, maxDim, q);
    const outTex = outDoc
      .createTexture(srcTex.getName() || '')
      .setImage(opt.buffer)
      .setMimeType(opt.mimeType);
    texByHash.set(hashKey, outTex);
    mapSrcTexToOut.set(srcTex, outTex);
  }

  const matCache = new Map();
  function getOutMaterial(srcMat) {
    if (!srcMat) {
      if (!matCache.has('__default__')) {
        matCache.set(
          '__default__',
          outDoc
            .createMaterial('default')
            .setBaseColorFactor([0.78, 0.78, 0.8, 1])
            .setRoughnessFactor(0.85)
            .setMetallicFactor(0.05),
        );
      }
      return matCache.get('__default__');
    }
    if (matCache.has(srcMat)) return matCache.get(srcMat);

    const name = srcMat.getName() || 'mat';
    const srcTex = srcMat.getBaseColorTexture();
    const outTex = srcTex ? mapSrcTexToOut.get(srcTex) || null : null;
    const bc = srcMat.getBaseColorFactor();
    const isWater = /water/i.test(name);
    const wasNonOpaque = srcMat.getAlphaMode() !== 'OPAQUE';

    const outMat = outDoc
      .createMaterial(name)
      .setRoughnessFactor(0.85)
      .setMetallicFactor(0.04);

    if (outTex) {
      outMat.setBaseColorTexture(outTex);
    }

    if (isWater) {
      outMat
        .setAlphaMode('BLEND')
        .setBaseColorFactor([bc[0], bc[1], bc[2], 0.88])
        .setDoubleSided(true);
    } else if (wasNonOpaque) {
      outMat
        .setAlphaMode('MASK')
        .setAlphaCutoff(0.4)
        .setBaseColorFactor([bc[0], bc[1], bc[2], 1])
        .setDoubleSided(true);
    } else {
      outMat
        .setAlphaMode('OPAQUE')
        .setBaseColorFactor([bc[0], bc[1], bc[2], 1])
        .setDoubleSided(srcMat.getDoubleSided());
    }

    matCache.set(srcMat, outMat);
    return outMat;
  }

  const bakedItems = [];
  let gMinX = Infinity;
  let gMaxX = -Infinity;
  let gMinZ = Infinity;
  let gMaxZ = -Infinity;
  const v = new THREE.Vector3();
  const nrm = new THREE.Vector3();

  for (const n of srcRoot.listNodes()) {
    const m = n.getMesh();
    if (!m) continue;
    const nodeName = n.getName() || '';
    const wm = getWorldMatrix(n);
    const normalMat = new THREE.Matrix3().getNormalMatrix(wm);
    const flipWinding = wm.determinant() < 0;

    for (const p of m.listPrimitives()) {
      const srcMat = p.getMaterial();
      const matName = srcMat ? srcMat.getName() || '' : '';
      if (shouldSkipPrimitive(nodeName, matName, srcMat)) continue;

      const posAcc = p.getAttribute('POSITION');
      if (!posAcc || posAcc.getCount() === 0) continue;

      const normAcc = p.getAttribute('NORMAL');
      const uvAcc = p.getAttribute('TEXCOORD_0');
      const idxAcc = p.getIndices();
      const vCount = posAcc.getCount();

      const positions = new Float32Array(vCount * 3);
      const normals = normAcc ? new Float32Array(vCount * 3) : null;
      const uvs = uvAcc ? new Float32Array(vCount * 2) : null;

      let cx = 0;
      let cz = 0;
      for (let i = 0; i < vCount; i++) {
        const ep = posAcc.getElement(i, [0, 0, 0]);
        v.set(ep[0], ep[1], ep[2]).applyMatrix4(wm).multiplyScalar(cfg.scale);
        const wx = v.x - origin.x;
        const wy = v.y - origin.y;
        const wz = v.z - origin.z;
        positions[i * 3] = wx;
        positions[i * 3 + 1] = wy;
        positions[i * 3 + 2] = wz;
        cx += wx;
        cz += wz;
        if (wx < gMinX) gMinX = wx;
        if (wx > gMaxX) gMaxX = wx;
        if (wz < gMinZ) gMinZ = wz;
        if (wz > gMaxZ) gMaxZ = wz;

        if (normals && normAcc) {
          const en = normAcc.getElement(i, [0, 1, 0]);
          nrm.set(en[0], en[1], en[2]).applyMatrix3(normalMat).normalize();
          normals[i * 3] = nrm.x;
          normals[i * 3 + 1] = nrm.y;
          normals[i * 3 + 2] = nrm.z;
        }
        if (uvs && uvAcc) {
          const eu = uvAcc.getElement(i, [0, 0]);
          uvs[i * 2] = eu[0];
          uvs[i * 2 + 1] = eu[1];
        }
      }

      let indices;
      if (idxAcc) {
        const ic = idxAcc.getCount();
        indices = new Uint32Array(ic);
        for (let i = 0; i < ic; i += 3) {
          indices[i] = idxAcc.getScalar(i);
          indices[i + 1] = idxAcc.getScalar(flipWinding ? i + 2 : i + 1);
          indices[i + 2] = idxAcc.getScalar(flipWinding ? i + 1 : i + 2);
        }
      } else {
        indices = new Uint32Array(vCount);
        for (let i = 0; i < vCount; i += 3) {
          indices[i] = i;
          indices[i + 1] = flipWinding ? i + 2 : i + 1;
          indices[i + 2] = flipWinding ? i + 1 : i + 2;
        }
      }

      bakedItems.push({
        outMat: getOutMaterial(srcMat),
        isRoad: (cfg.isRoadVisual || cfg.isRoadDeck)(nodeName, matName),
        cx: cx / vCount,
        cz: cz / vCount,
        positions,
        normals,
        uvs,
        indices,
      });
    }
  }

  const GRID_N = cfg.sectorGridN || 3;
  const spanX = Math.max(1, gMaxX - gMinX);
  const spanZ = Math.max(1, gMaxZ - gMinZ);
  const buckets = new Map();

  for (const item of bakedItems) {
    const gx = Math.min(
      GRID_N - 1,
      Math.max(0, Math.floor(((item.cx - gMinX) / spanX) * GRID_N)),
    );
    const gz = Math.min(
      GRID_N - 1,
      Math.max(0, Math.floor(((item.cz - gMinZ) / spanZ) * GRID_N)),
    );
    const hasNrm = !!item.normals;
    const hasUv = !!item.uvs;
    const key = `${gx}_${gz}_${item.isRoad ? 'R' : 'S'}_${hasNrm ? 1 : 0}_${hasUv ? 1 : 0}_${item.outMat.getName()}_${[...matCache.values()].indexOf(item.outMat)}`;
    if (!buckets.has(key)) {
      buckets.set(key, {
        gx,
        gz,
        isRoad: item.isRoad,
        outMat: item.outMat,
        hasNrm,
        hasUv,
        items: [],
      });
    }
    buckets.get(key).items.push(item);
  }

  const sceneryBuckets = [];
  const roadBuckets = [];
  for (const b of buckets.values()) {
    if (b.isRoad) roadBuckets.push(b);
    else sceneryBuckets.push(b);
  }

  function appendBucketsToScene(bucketList) {
    const sectorMeshes = new Map();
    for (const b of bucketList) {
      const outPos = [];
      const outNrm = b.hasNrm ? [] : null;
      const outUv = b.hasUv ? [] : null;
      const outIdx = [];

      for (const it of b.items) {
        const vc = it.positions.length / 3;
        const remap = new Int32Array(vc).fill(-1);

        const emitVert = localVi => {
          let mapped = remap[localVi];
          if (mapped !== -1) return mapped;
          mapped = outPos.length / 3;
          remap[localVi] = mapped;
          outPos.push(
            it.positions[localVi * 3],
            it.positions[localVi * 3 + 1],
            it.positions[localVi * 3 + 2],
          );
          if (outNrm && it.normals) {
            outNrm.push(
              it.normals[localVi * 3],
              it.normals[localVi * 3 + 1],
              it.normals[localVi * 3 + 2],
            );
          }
          if (outUv && it.uvs) {
            outUv.push(it.uvs[localVi * 2], it.uvs[localVi * 2 + 1]);
          }
          return mapped;
        };

        for (let k = 0; k < it.indices.length; k += 3) {
          const a = emitVert(it.indices[k]);
          const c1 = emitVert(it.indices[k + 1]);
          const c2 = emitVert(it.indices[k + 2]);
          if (a !== c1 && c1 !== c2 && a !== c2) {
            outIdx.push(a, c1, c2);
          }
        }
      }

      const finalVc = outPos.length / 3;
      if (outIdx.length < 3 || finalVc === 0) continue;

      const mergedPos = new Float32Array(outPos);
      const mergedNrm = outNrm ? new Float32Array(outNrm) : null;
      const mergedUv = outUv ? new Float32Array(outUv) : null;
      const mergedIdx =
        finalVc > 65535 ? new Uint32Array(outIdx) : new Uint16Array(outIdx);

      const prim = outDoc
        .createPrimitive()
        .setMaterial(b.outMat)
        .setAttribute(
          'POSITION',
          outDoc
            .createAccessor()
            .setType('VEC3')
            .setArray(mergedPos)
            .setBuffer(outBuf),
        )
        .setIndices(
          outDoc
            .createAccessor()
            .setType('SCALAR')
            .setArray(mergedIdx)
            .setBuffer(outBuf),
        );

      if (mergedNrm) {
        prim.setAttribute(
          'NORMAL',
          outDoc
            .createAccessor()
            .setType('VEC3')
            .setArray(mergedNrm)
            .setBuffer(outBuf),
        );
      }
      if (mergedUv) {
        prim.setAttribute(
          'TEXCOORD_0',
          outDoc
            .createAccessor()
            .setType('VEC2')
            .setArray(mergedUv)
            .setBuffer(outBuf),
        );
      }

      const secKey = `${b.gx}_${b.gz}_${b.isRoad ? 'road' : 'scenery'}`;
      if (!sectorMeshes.has(secKey)) {
        const mesh = outDoc.createMesh(secKey);
        const node = outDoc.createNode(secKey).setMesh(mesh);
        outScene.addChild(node);
        sectorMeshes.set(secKey, mesh);
      }
      sectorMeshes.get(secKey).addPrimitive(prim);
    }
  }

  // 1) Simplify scenery while keeping sector borders stable.
  appendBucketsToScene(sceneryBuckets);
  await outDoc.transform(
    weld(),
    simplify({
      simplifier: MeshoptSimplifier,
      ratio: cfg.sceneryRatio || 0.72,
      error: cfg.sceneryError || 0.006,
      lockBorder: true,
    }),
  );

  // 2) Keep road surfaces and trackside details at full precision.
  appendBucketsToScene(roadBuckets);
  await outDoc.transform(
    weld(),
    quantize({ pattern: /^(POSITION|NORMAL)$/ }),
    prune(),
    dedup(),
  );

  let finalTris = 0;
  let finalVerts = 0;
  let finalPrims = 0;
  for (const m of outDoc.getRoot().listMeshes()) {
    for (const p of m.listPrimitives()) {
      finalPrims++;
      finalVerts += p.getAttribute('POSITION').getCount();
      finalTris += p.getIndices().getCount() / 3;
    }
  }

  fs.mkdirSync(mapsOutDir, { recursive: true });
  const glbBytes = Buffer.from(await io.writeBinary(outDoc));
  // Remove stale duplicate .glb inside android assets if present
  const staleGlb = path.join(mapsOutDir, `${cfg.id}.glb`);
  if (fs.existsSync(staleGlb)) fs.unlinkSync(staleGlb);

  const b64 = glbBytes.toString('base64');
  const outJsPath = path.join(mapsOutDir, `${cfg.id}.js`);
  const jsPayload = `window.__MAP_GLB_B64__ = window.__MAP_GLB_B64__ || {};\nwindow.__MAP_GLB_B64__[${JSON.stringify(cfg.id)}] = ${JSON.stringify(b64)};\n`;
  fs.writeFileSync(outJsPath, jsPayload);

  console.log(
    `  -> HD WebP ${cfg.id}: ${(glbBytes.length / 1024 / 1024).toFixed(2)} MB GLB (${(Buffer.byteLength(jsPayload) / 1024 / 1024).toFixed(2)} MB JS), ${Math.round(finalTris)} tris, ${finalVerts} verts, ${finalPrims} sector draw-calls, ${outDoc.getRoot().listTextures().length} HD WebP textures, lapLen=${totalArcLen.toFixed(0)}m, samples=${trackSamples.length}`,
  );

  const packedSamples = [];
  for (const s of trackSamples) {
    packedSamples.push(
      +s.x.toFixed(3),
      +s.y.toFixed(3),
      +s.z.toFixed(3),
      +s.halfLeft.toFixed(2),
      +s.halfRight.toFixed(2),
      +s.crossSlope.toFixed(4),
    );
  }

  return {
    id: cfg.id,
    totalLength: +totalArcLen.toFixed(1),
    sampleCount: trackSamples.length,
    stride: 6,
    packedSamples,
  };
}

async function main() {
  const meta = {};
  for (const cfg of MAP_CONFIGS) {
    const m = await processMap(cfg);
    meta[cfg.id] = m;
  }

  const metaJsPath = path.join(mapsOutDir, 'maps-meta.js');
  const metaContent = `window.__MAPS_META__ = ${JSON.stringify(meta)};\n`;
  fs.writeFileSync(metaJsPath, metaContent);
  console.log(
    `\nWrote HD maps-meta.js (${(Buffer.byteLength(metaContent) / 1024).toFixed(1)} KB)`,
  );
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
