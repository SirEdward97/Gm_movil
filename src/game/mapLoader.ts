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

// Keep at most 2 heavy 3D worlds in mobile GPU VRAM simultaneously to prevent OOM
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

function optimizeSceneForMobile(
  scene: THREE.Group,
  quality: QualityLevel,
  maxAnisotropy = 8,
): THREE.Group {
  const convertedMats = new Map<THREE.Material, THREE.MeshLambertMaterial>();
  const aniso =
    quality === 'low'
      ? Math.min(maxAnisotropy, 8)
      : Math.min(maxAnisotropy, 16);

  scene.updateMatrixWorld(true);

  scene.traverse(obj => {
    obj.matrixAutoUpdate = false;
    obj.updateMatrix();

    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      mesh.frustumCulled = true;
      mesh.castShadow = false;
      mesh.receiveShadow = quality === 'medium';

      if (mesh.geometry) {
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
    }
  });

  return scene;
}

export function applyMapQualitySettings(
  group: THREE.Group,
  quality: QualityLevel,
  maxAnisotropy = 8,
) {
  const isMed = quality === 'medium';
  const aniso = isMed
    ? Math.min(maxAnisotropy, 16)
    : Math.min(maxAnisotropy, 8);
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
  const mapQuality = mapId === 'spa_francorchamps' ? 'low' : quality;
  const mapAnisotropy =
    mapId === 'spa_francorchamps' ? Math.min(maxAnisotropy, 4) : maxAnisotropy;
  const cached = mapCache.get(mapId);
  if (cached) {
    cached.lastUsed = performance.now();
    applyMapQualitySettings(cached.group, mapQuality, mapAnisotropy);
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
      const optimized = optimizeSceneForMobile(
        gltf.scene,
        mapQuality,
        mapAnisotropy,
      );
      mapCache.set(mapId, {
        id: mapId,
        group: optimized,
        lastUsed: performance.now(),
      });
      return optimized;
    } finally {
      inflightLoads.delete(mapId);
    }
  })();

  inflightLoads.set(mapId, task);
  return task;
}
