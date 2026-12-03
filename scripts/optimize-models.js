const fs = require('fs');
const path = require('path');
const os = require('os');
const { Buffer } = require('buffer');
const { execFileSync } = require('child_process');
const { NodeIO } = require('@gltf-transform/core');
const { ALL_EXTENSIONS, EXTTextureWebP } = require('@gltf-transform/extensions');
const {
  weld,
  simplify,
  flatten,
  join,
  quantize,
  prune,
  dedup,
} = require('@gltf-transform/functions');
const { MeshoptSimplifier } = require('meshoptimizer');

const rootDir = path.resolve(__dirname, '..');
const modelsInDir = path.join(rootDir, 'assets', 'models');
const modelsOutDir = path.join(
  rootDir,
  'android',
  'app',
  'src',
  'main',
  'assets',
  'game',
  'models',
);
const generatedJsPath = path.join(
  rootDir,
  'android',
  'app',
  'src',
  'main',
  'assets',
  'game',
  'models-data.js',
);

const MODEL_CONFIGS = [
  { id: 'pors', targetRatio: 0.55 },
  { id: 'rex', targetRatio: 0.5 },
  { id: 'ferrari', targetRatio: 0.45 },
  { id: 'mustang', targetRatio: 0.45 },
  { id: 'redbull', targetRatio: 0.45 },
];

function resizeImageToWebp(buf, sourceMimeType, maxDim, quality = 90) {
  if (!buf || buf.byteLength < 2048) {
    return { buffer: buf, mimeType: sourceMimeType };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glbtex-'));
  const inputExtension =
    sourceMimeType === 'image/jpeg' ? 'jpg' : 'png';
  const inFile = path.join(tmpDir, `in.${inputExtension}`);
  const outFile = path.join(tmpDir, 'out.webp');
  try {
    fs.writeFileSync(inFile, Buffer.from(buf));
    const args = [
      inFile,
      '-resize',
      `${maxDim}x${maxDim}>`,
      '-unsharp',
      '0x0.55+0.55+0.02',
      '-strip',
      '-define',
      'webp:method=5',
      '-quality',
      String(quality),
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
    return { buffer: buf, mimeType: sourceMimeType };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function optimizeGlb(inputName, outputName, targetRatio) {
  await MeshoptSimplifier.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const inPath = path.join(modelsInDir, inputName);
  const doc = await io.read(inPath);
  const root = doc.getRoot();

  // Keep the source PBR extensions so Three.js can load clearcoat and glass.
  doc.createExtension(EXTTextureWebP).setRequired(false);

  // 2. Remove skins & unused joint attributes
  for (const node of root.listNodes()) {
    if (node.getSkin()) node.setSkin(null);
  }
  for (const skin of root.listSkins()) {
    skin.dispose();
  }

  // 3. Strip unseen cabin/seatbelt primitives behind tinted racing windows
  for (const mesh of root.listMeshes()) {
    const mName = mesh.getName() || '';
    for (const prim of mesh.listPrimitives()) {
      prim.setAttribute('JOINTS_0', null);
      prim.setAttribute('WEIGHTS_0', null);
      prim.setAttribute('TANGENT', null);
      const matName = prim.getMaterial()?.getName() || '';
      if (
        /interior|seatbelt/i.test(matName) ||
        /seatbelt|interior/i.test(mName)
      ) {
        prim.dispose();
      }
    }
  }

  // 4. Upgrade car materials & keep normal maps for panel seams, vents & tire tread
  const normalTextures = new Set();
  for (const mat of root.listMaterials()) {
    const name = mat.getName() || '';

    const normTex = mat.getNormalTexture();
    if (normTex) normalTextures.add(normTex);

    const isRedGlass = /red_glass|taillight/i.test(name);
    const isWindow = /window/i.test(name);
    const isGlass = /glass/i.test(name);
    const isDecalOrGrille = /badge|grillealpha|emiss/i.test(name);

    if (isRedGlass) {
      mat.setAlphaMode('OPAQUE');
      mat.setBaseColorFactor([0.85, 0.06, 0.08, 1]);
      mat.setEmissiveFactor([0.9, 0.06, 0.06]);
      mat.setRoughnessFactor(0.16);
      mat.setMetallicFactor(0.15);
    } else if (isWindow) {
      mat.setAlphaMode('OPAQUE');
      mat.setBaseColorFactor([0.05, 0.07, 0.11, 1]);
      mat.setRoughnessFactor(0.08);
      mat.setMetallicFactor(0.65);
    } else if (isGlass) {
      mat.setAlphaMode('BLEND');
      mat.setRoughnessFactor(0.1);
      mat.setMetallicFactor(0.45);
      const bc = mat.getBaseColorFactor();
      if (!mat.getBaseColorTexture()) {
        mat.setBaseColorFactor([0.07, 0.09, 0.14, 0.84]);
      } else {
        mat.setBaseColorFactor([
          Math.max(0.92, bc[0]),
          Math.max(0.92, bc[1]),
          Math.max(0.92, bc[2]),
          0.9,
        ]);
      }
    } else if (isDecalOrGrille) {
      mat.setAlphaMode('MASK');
      mat.setAlphaCutoff(0.35);
    } else {
      mat.setAlphaMode('OPAQUE');
      if (/body|paint|coloured|speculartint|textured/i.test(name)) {
        if (mat.getBaseColorTexture()) {
          mat.setBaseColorFactor([1, 1, 1, 1]);
        }
        mat.setRoughnessFactor(0.18);
        mat.setMetallicFactor(0.24);
      } else if (/wheel|calliper/i.test(name)) {
        if (mat.getBaseColorTexture()) {
          mat.setBaseColorFactor([1, 1, 1, 1]);
        }
        mat.setRoughnessFactor(0.24);
        mat.setMetallicFactor(0.62);
      } else if (/tire|chassis/i.test(name)) {
        if (mat.getBaseColorTexture()) {
          mat.setBaseColorFactor([1, 1, 1, 1]);
        }
        mat.setRoughnessFactor(0.76);
        mat.setMetallicFactor(0.1);
      } else {
        mat.setRoughnessFactor(0.32);
        mat.setMetallicFactor(0.26);
      }
    }
  }

  await doc.transform(prune(), dedup());

  // Preserve livery detail while keeping the five mobile car assets manageable.
  let webpCount = 0;
  for (const tex of root.listTextures()) {
    const img = tex.getImage();
    if (!img) continue;
    const isNorm = normalTextures.has(tex);
    const maxDim = isNorm ? 512 : 1280;
    const q = isNorm ? 86 : 92;
    const resized = resizeImageToWebp(
      img,
      tex.getMimeType() || 'image/png',
      maxDim,
      q,
    );
    tex.setImage(resized.buffer);
    tex.setMimeType(resized.mimeType);
    if (resized.mimeType === 'image/webp') webpCount++;
  }
  if (webpCount === 0) {
    for (const ext of root.listExtensionsUsed()) {
      if (ext.extensionName === 'EXT_texture_webp') ext.dispose();
    }
  }

  // 6. Flatten, join by material, and simplify with TIGHT error (0.004) + lockBorder: true
  await doc.transform(
    flatten(),
    join(),
    weld(),
    simplify({
      simplifier: MeshoptSimplifier,
      ratio: targetRatio,
      error: 0.004,
      lockBorder: true,
    }),
    quantize({ pattern: /^(POSITION|NORMAL)$/ }),
    prune(),
    dedup(),
  );

  let finalVerts = 0;
  let finalTris = 0;
  let finalPrims = 0;
  for (const m of root.listMeshes()) {
    for (const p of m.listPrimitives()) {
      finalPrims++;
      const pos = p.getAttribute('POSITION');
      const idx = p.getIndices();
      if (pos) finalVerts += pos.getCount();
      if (idx) finalTris += idx.getCount() / 3;
    }
  }

  fs.mkdirSync(modelsOutDir, { recursive: true });
  const outPath = path.join(modelsOutDir, outputName);
  await io.write(outPath, doc);
  const outBuf = fs.readFileSync(outPath);
  console.log(
    `Optimized HD WebP ${inputName} -> ${outputName}: ${(outBuf.length / 1024).toFixed(1)} KB, ${Math.round(finalTris)} tris, ${finalVerts} verts, ${finalPrims} draw calls, ${root.listTextures().length} textures`,
  );
  return outBuf.toString('base64');
}

async function main() {
  const carModels = {};
  for (const { id, targetRatio } of MODEL_CONFIGS) {
    const inputName = `${id}.glb`;
    if (!fs.existsSync(path.join(modelsInDir, inputName))) {
      throw new Error(`Missing car model: ${inputName}`);
    }
    carModels[id] = await optimizeGlb(
      inputName,
      inputName,
      targetRatio,
    );
  }

  const jsContent = `window.__CAR_MODELS_B64__ = ${JSON.stringify(carModels)};\n`;
  fs.writeFileSync(generatedJsPath, jsContent);
  console.log(
    `Wrote HD WebP models-data.js (${(Buffer.byteLength(jsContent) / 1024 / 1024).toFixed(2)} MB)`,
  );
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
