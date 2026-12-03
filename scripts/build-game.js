const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const esbuild = require('esbuild');

const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(rootDir, 'src', 'game');
const outDir = path.join(
  rootDir,
  'android',
  'app',
  'src',
  'main',
  'assets',
  'game',
);

fs.mkdirSync(outDir, { recursive: true });

const modelsDataPath = path.join(outDir, 'models-data.js');
if (!fs.existsSync(modelsDataPath)) {
  console.log('models-data.js not found, running optimize-models.js...');
  execFileSync('node', [path.join(__dirname, 'optimize-models.js')], {
    stdio: 'inherit',
  });
}

const mapsMetaPath = path.join(outDir, 'maps', 'maps-meta.js');
if (!fs.existsSync(mapsMetaPath)) {
  console.log('maps/maps-meta.js not found, running optimize-maps.js...');
  execFileSync('node', [path.join(__dirname, 'optimize-maps.js')], {
    stdio: 'inherit',
  });
}

esbuild.buildSync({
  entryPoints: [path.join(srcDir, 'main.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020'],
  outfile: path.join(outDir, 'bundle.js'),
});

fs.copyFileSync(
  path.join(srcDir, 'index.html'),
  path.join(outDir, 'index.html'),
);
fs.copyFileSync(
  path.join(srcDir, 'styles.css'),
  path.join(outDir, 'styles.css'),
);

console.log('Built game assets to', outDir);
