import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GlbMapId, PackedMapMeta, QualityLevel } from './types';

declare global {
  interface Window {
    __MAPS_META__?: Record<string, PackedMapMeta>;
    __MAP_GLB_B64__?: Record<string, string>;
  }
}

interface CachedMapEntry {
  id: GlbMapId;
  group: THREE.Group;
  lastUsed: number;
}

const MAX_CACHED_MAPS = 2;
const mapCache = new Map<GlbMapId, CachedMapEntry>();
const inflightLoads = new Map<GlbMapId, Promise<THREE.Group>>();

export function getMapMeta(mapId: GlbMapId): PackedMapMeta | undefined {
  return window.__MAPS_META__?.[mapId];
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = window.atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function loadMapScriptB64(mapId: GlbMapId): Promise<string> {
  const existing = window.__MAP_GLB_B64__?.[mapId];
  if (existing) {
    delete window.__MAP_GLB_B64__![mapId];
    return Promise.resolve(existing);
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `maps/${mapId}.js`;
    script.async = true;
    script.onload = () => {
      script.remove();
      const data = window.__MAP_GLB_B64__?.[mapId];
      if (data) {
        delete window.__MAP_GLB_B64__![mapId];
        resolve(data);
      } else {
        reject(new Error(`No B64 payload found in maps/${mapId}.js`));
      }
    };
    script.onerror = () => {
      script.remove();
      reject(new Error(`Failed to load maps/${mapId}.js`));
    };
    document.head.appendChild(script);
  });
}

function disposeGroupGpuResources(group: THREE.Group) {
  const textures = new Set<THREE.Texture>();
  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();

  group.traverse(obj => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) geometries.add(mesh.geometry);
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];
      for (const m of mats) {
        if (!m) continue;
        materials.add(m);
        const anyMat = m as THREE.MeshLambertMaterial;
        if (anyMat.map) textures.add(anyMat.map);
      }
    }
  });

  geometries.forEach(g => g.dispose());
  materials.forEach(m => m.dispose());
  textures.forEach(t => t.dispose());
}

function evictOldestIfNeeded(keepId: GlbMapId) {
  if (mapCache.size < MAX_CACHED_MAPS) return;
  let oldestId: GlbMapId | null = null;
  let oldestTime = Infinity;

  for (const [id, entry] of mapCache.entries()) {
    if (id === keepId) continue;
    if (entry.lastUsed < oldestTime) {
      oldestTime = entry.lastUsed;
      oldestId = id;
    }
  }

  if (oldestId) {
    const victim = mapCache.get(oldestId);
    if (victim) {
      if (victim.group.parent) {
        victim.group.parent.remove(victim.group);
      }
      disposeGroupGpuResources(victim.group);
      mapCache.delete(oldestId);
    }
  }
}

const SPLIT_CELL = 200;

function shrinkTexture(tex: THREE.Texture, maxDim: number) {
  const img = tex.image as CanvasImageSource & {
    width?: number;
    height?: number;
  };
  const w = img?.width || 0;
  const h = img?.height || 0;
  if (w <= maxDim && h <= maxDim) return;
  if (typeof document === 'undefined') return;
  const scale = maxDim / Math.max(w, h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  tex.image = canvas;
  tex.needsUpdate = true;
}

function splitOversizedMeshes(root: THREE.Object3D) {
  const meshes: THREE.Mesh[] = [];
  root.traverse(obj => {
    if ((obj as THREE.Mesh).isMesh) meshes.push(obj as THREE.Mesh);
  });

  for (const mesh of meshes) {
    if (Array.isArray(mesh.material)) continue;
    const geo = mesh.geometry;
    if (!geo || geo.groups.length > 1) continue;
    const pos = geo.getAttribute('position');
    if (!pos) continue;
    geo.computeBoundingBox();
    const box = geo.boundingBox;
    if (!box) continue;
    const spanX = box.max.x - box.min.x;
    const spanZ = box.max.z - box.min.z;
    if (spanX < SPLIT_CELL * 1.5 && spanZ < SPLIT_CELL * 1.5) continue;

    const index = geo.getIndex();
    const triCount = index ? index.count / 3 : pos.count / 3;
    if (triCount < 300) continue;

    const normal = geo.getAttribute('normal');
    const uv = geo.getAttribute('uv');
    const buckets = new Map<number, number[]>();
    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
      const cz = (pos.getZ(i0) + pos.getZ(i1) + pos.getZ(i2)) / 3;
      const key =
        ((Math.floor(cx / SPLIT_CELL) + 8192) << 16) ^
        (Math.floor(cz / SPLIT_CELL) + 8192);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = [];
        buckets.set(key, bucket);
      }
      bucket.push(i0, i1, i2);
    }
    if (buckets.size < 2) continue;

    const parent = mesh.parent;
    if (!parent) continue;
    mesh.updateMatrix();
    const remap = new Int32Array(pos.count);
    remap.fill(-1);
    const used: number[] = [];

    for (const tris of buckets.values()) {
      const positions: number[] = [];
      const normals: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];
      const mapV = (vi: number) => {
        let mapped = remap[vi];
        if (mapped !== -1) return mapped;
        mapped = positions.length / 3;
        remap[vi] = mapped;
        used.push(vi);
        positions.push(pos.getX(vi), pos.getY(vi), pos.getZ(vi));
        if (normal) {
          normals.push(normal.getX(vi), normal.getY(vi), normal.getZ(vi));
        }
        if (uv) uvs.push(uv.getX(vi), uv.getY(vi));
        return mapped;
      };
      for (let i = 0; i < tris.length; i += 3) {
        indices.push(mapV(tris[i]), mapV(tris[i + 1]), mapV(tris[i + 2]));
      }
      for (let i = 0; i < used.length; i++) remap[used[i]] = -1;
      used.length = 0;

      const chunkGeo = new THREE.BufferGeometry();
      chunkGeo.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(positions, 3),
      );
      if (normal) {
        chunkGeo.setAttribute(
          'normal',
          new THREE.Float32BufferAttribute(normals, 3),
        );
      }
      if (uv) {
        chunkGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      }
      chunkGeo.setIndex(indices);
      chunkGeo.computeBoundingSphere();

      const chunk = new THREE.Mesh(chunkGeo, mesh.material);
      chunk.name = mesh.name;
      chunk.castShadow = false;
      chunk.receiveShadow = mesh.receiveShadow;
      chunk.frustumCulled = true;
      chunk.matrix.copy(mesh.matrix);
      chunk.matrixAutoUpdate = false;
      parent.add(chunk);
    }

    parent.remove(mesh);
    geo.dispose();
  }
}

function optimizeSceneForMobile(
  scene: THREE.Group,
  quality: QualityLevel,
  maxAnisotropy = 8,
): THREE.Group {
  const convertedMats = new Map<THREE.Material, THREE.MeshLambertMaterial>();
  const aniso =
    quality === 'low'
      ? Math.min(maxAnisotropy, 4)
      : Math.min(maxAnisotropy, 8);
  const roadTextures = new Set<THREE.Texture>();
  const sceneryTextures = new Set<THREE.Texture>();

  scene.updateMatrixWorld(true);

  scene.traverse(obj => {
    obj.matrixAutoUpdate = false;
    obj.updateMatrix();

    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      mesh.frustumCulled = true;
      mesh.castShadow = false;
      mesh.receiveShadow = quality === 'medium';
      const isRoad = /_road$/.test(mesh.name || '');

      if (mesh.geometry) {
        mesh.geometry.deleteAttribute('tangent');
        mesh.geometry.computeBoundingSphere();
        mesh.geometry.computeBoundingBox();
      }

      const convertSingle = (m: THREE.Material): THREE.Material => {
        if (convertedMats.has(m)) return convertedMats.get(m)!;
        if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          const std = m as THREE.MeshStandardMaterial;
          if (std.map) {
            std.map.colorSpace = THREE.SRGBColorSpace;
            std.map.anisotropy = aniso;
            std.map.minFilter = THREE.LinearMipmapLinearFilter;
            std.map.magFilter = THREE.LinearFilter;
            std.map.generateMipmaps = true;
            std.map.needsUpdate = true;
          }
          const lambert = new THREE.MeshLambertMaterial({
            color: std.color.clone(),
            map: std.map || null,
            transparent: std.transparent,
            opacity: std.opacity,
            alphaTest: std.alphaTest > 0 ? std.alphaTest : 0,
            depthWrite: !std.transparent || std.alphaTest > 0,
            side: std.side,
          });
          convertedMats.set(m, lambert);
          std.dispose();
          return lambert;
        }
        return m;
      };

      if (Array.isArray(mesh.material)) {
        mesh.material = mesh.material.map(convertSingle);
      } else if (mesh.material) {
        mesh.material = convertSingle(mesh.material);
      }

      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];
      for (const mat of mats) {
        const map = (mat as THREE.MeshLambertMaterial | null)?.map;
        if (map) (isRoad ? roadTextures : sceneryTextures).add(map);
      }
    }
  });

  const sceneryMax = quality === 'low' ? 384 : 512;
  const roadMax = quality === 'low' ? 640 : 1024;
  for (const tex of sceneryTextures) {
    if (!roadTextures.has(tex)) shrinkTexture(tex, sceneryMax);
  }
  for (const tex of roadTextures) shrinkTexture(tex, roadMax);

  splitOversizedMeshes(scene);
  return scene;
}

export function applyMapQualitySettings(
  group: THREE.Group,
  quality: QualityLevel,
  maxAnisotropy = 8,
) {
  const isMed = quality === 'medium';
  const aniso = isMed
    ? Math.min(maxAnisotropy, 8)
    : Math.min(maxAnisotropy, 4);
  group.traverse(obj => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      mesh.receiveShadow = isMed;
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];
      for (const m of mats) {
        const lam = m as THREE.MeshLambertMaterial;
        if (lam && lam.map) {
          lam.map.anisotropy = aniso;
          lam.map.needsUpdate = true;
        }
      }
    }
  });
}

export function loadGlbMapGroup(
  mapId: GlbMapId,
  quality: QualityLevel,
  maxAnisotropy = 8,
): Promise<THREE.Group> {
  const cached = mapCache.get(mapId);
  if (cached) {
    cached.lastUsed = performance.now();
    applyMapQualitySettings(cached.group, quality, maxAnisotropy);
    return Promise.resolve(cached.group);
  }

  const inflight = inflightLoads.get(mapId);
  if (inflight) return inflight;

  const task = (async () => {
    try {
      const b64 = await loadMapScriptB64(mapId);
      const buf = base64ToArrayBuffer(b64);
      const loader = new GLTFLoader();
      const gltf = await loader.parseAsync(buf, '');
      evictOldestIfNeeded(mapId);
      const group = optimizeSceneForMobile(
        gltf.scene,
        quality,
        maxAnisotropy,
      );
      mapCache.set(mapId, {
        id: mapId,
        group,
        lastUsed: performance.now(),
      });
      return group;
    } finally {
      inflightLoads.delete(mapId);
    }
  })();

  inflightLoads.set(mapId, task);
  return task;
}
