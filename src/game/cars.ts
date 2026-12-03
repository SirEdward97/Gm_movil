import * as THREE from 'three';

import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

import { CarSpec, GlbCarId, QualityLevel } from './types';



declare global {

interface Window {

__CAR_MODELS_B64__?: Record<string, string>;

}

}



// Crisp showroom GT3 car length on mobile

export const TARGET_CAR_LENGTH = 3.05;

const CAR_MODEL_ROTATION_Y: Record<GlbCarId, number> = {
  pors: Math.PI,
  rex: Math.PI,
  ferrari: Math.PI,
  mustang: Math.PI,
  redbull: Math.PI / 2,
};

function isGlbCarId(key: string): key is GlbCarId {
  return Object.prototype.hasOwnProperty.call(CAR_MODEL_ROTATION_Y, key);
}



export interface CarRig {

root: THREE.Group;

body: THREE.Group;

exterior: THREE.Group;

cockpit: THREE.Group;

steeringWheel: THREE.Group;

shiftLeds: THREE.MeshBasicMaterial[];

wheels: {

fl?: THREE.Group;

fr?: THREE.Group;

flSpin?: THREE.Object3D;

frSpin?: THREE.Object3D;

rlSpin?: THREE.Object3D;

rrSpin?: THREE.Object3D;

};

brakeLights: THREE.MeshBasicMaterial;

exhaustFlame: THREE.Mesh;

shadow: THREE.Mesh;

}



const glbCache = new Map<string, THREE.Group>();

let preloadPromise: Promise<void> | null = null;

let sharedShadowTexture: THREE.CanvasTexture | null = null;



function getSoftShadowTexture(): THREE.CanvasTexture {

if (sharedShadowTexture) return sharedShadowTexture;



const canvas = document.createElement('canvas');

canvas.width = 128;

canvas.height = 256;

const ctx = canvas.getContext('2d')!;



const grad = ctx.createRadialGradient(64, 128, 12, 64, 128, 62);

grad.addColorStop(0, 'rgba(5, 7, 12, 0.78)');

grad.addColorStop(0.55, 'rgba(5, 7, 12, 0.42)');

grad.addColorStop(1, 'rgba(5, 7, 12, 0.0)');



ctx.fillStyle = grad;

ctx.fillRect(0, 0, 128, 256);



sharedShadowTexture = new THREE.CanvasTexture(canvas);

sharedShadowTexture.needsUpdate = true;

return sharedShadowTexture;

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



function normalizeGlbScene(
  rawScene: THREE.Group,
  carId: GlbCarId,
): THREE.Group {

const wrapper = new THREE.Group();



// Rotate each imported model so its front faces the game's -Z direction.
rawScene.rotation.y = CAR_MODEL_ROTATION_Y[carId];

rawScene.updateMatrixWorld(true);



const box = new THREE.Box3().setFromObject(rawScene);

const size = new THREE.Vector3();

const center = new THREE.Vector3();

box.getSize(size);

box.getCenter(center);



const maxHoriz = Math.max(size.z, size.x, 0.0001);

const scale = TARGET_CAR_LENGTH / maxHoriz;



rawScene.scale.multiplyScalar(scale);

rawScene.updateMatrixWorld(true);



const scaledBox = new THREE.Box3().setFromObject(rawScene);

const scaledCenter = new THREE.Vector3();

scaledBox.getCenter(scaledCenter);



rawScene.position.set(

-scaledCenter.x,

-scaledBox.min.y,

-scaledCenter.z,

);



const upgradedMats = new Map<THREE.Material, THREE.Material>();



rawScene.traverse(obj => {

if ((obj as THREE.Mesh).isMesh) {

const mesh = obj as THREE.Mesh;

mesh.castShadow = true;

mesh.receiveShadow = true;



const upgradeMat = (m: THREE.Material): THREE.Material => {

if (!m || !(m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {

return m;

}

if (upgradedMats.has(m)) return upgradedMats.get(m)!;



const std = m as THREE.MeshStandardMaterial;

const mName = std.name || '';

if (std.map) {

std.map.colorSpace = THREE.SRGBColorSpace;

std.map.anisotropy = 16;

std.map.minFilter = THREE.LinearMipmapLinearFilter;

std.map.magFilter = THREE.LinearFilter;

std.map.needsUpdate = true;

}



const isGlossyPaint =

/body|paint|coloured|speculartint|window|glass/i.test(mName);

if (isGlossyPaint) {

const phys =
std instanceof THREE.MeshPhysicalMaterial
? std
: new THREE.MeshPhysicalMaterial({

name: std.name,

color: std.color.clone(),

map: std.map || null,
normalMap: std.normalMap || null,
normalScale: std.normalScale.clone(),
roughnessMap: std.roughnessMap || null,
metalnessMap: std.metalnessMap || null,
aoMap: std.aoMap || null,
aoMapIntensity: std.aoMapIntensity,
emissive: std.emissive.clone(),

emissiveMap: std.emissiveMap || null,

emissiveIntensity: std.emissiveIntensity,

roughness: std.roughness,

metalness: std.metalness,

clearcoat: 0.92,

clearcoatRoughness: 0.08,

reflectivity: 0.95,

envMapIntensity: 1.65,

transparent: std.transparent,

opacity: std.opacity,

alphaTest: std.alphaTest,

side: std.side,
});

phys.roughness = Math.min(phys.roughness, 0.18);
phys.clearcoat = Math.max(phys.clearcoat, 0.92);
phys.clearcoatRoughness = Math.min(phys.clearcoatRoughness, 0.08);
phys.reflectivity = 0.95;
phys.envMapIntensity = 1.65;

upgradedMats.set(m, phys);

return phys;

}



std.envMapIntensity = 1.5;

std.needsUpdate = true;

upgradedMats.set(m, std);

return std;

};



if (Array.isArray(mesh.material)) {

mesh.material = mesh.material.map(upgradeMat);

} else if (mesh.material) {

mesh.material = upgradeMat(mesh.material);

}

}

});



wrapper.add(rawScene);

return wrapper;

}



export function preloadCarModels(): Promise<void> {

if (preloadPromise) return preloadPromise;



preloadPromise = (async () => {

const map = window.__CAR_MODELS_B64__;

if (!map) return;



const loader = new GLTFLoader();

for (const key of Object.keys(map)) {
if (!isGlbCarId(key)) {
console.warn('Unsupported GLB car model:', key);
continue;
}

try {

const buf = base64ToArrayBuffer(map[key]);

const gltf = await loader.parseAsync(buf, '');

const normalized = normalizeGlbScene(gltf.scene, key);

glbCache.set(key, normalized);

} catch (err) {

console.warn('Failed to parse GLB car:', key, err);

}

}

})();



return preloadPromise;

}



function buildCockpitRig(primaryHex: number, accentHex: number): {

cockpit: THREE.Group;

steeringWheel: THREE.Group;

shiftLeds: THREE.MeshBasicMaterial[];

} {

const cockpit = new THREE.Group();

cockpit.visible = false;



const hoodMat = new THREE.MeshPhysicalMaterial({

color: primaryHex,

roughness: 0.2,

metalness: 0.3,

clearcoat: 0.9,

clearcoatRoughness: 0.12,

});

const stripeMat = new THREE.MeshStandardMaterial({

color: accentHex,

roughness: 0.28,

metalness: 0.15,

});

const dashMat = new THREE.MeshStandardMaterial({

color: 0x121419,

roughness: 0.85,

});

const carbonMat = new THREE.MeshStandardMaterial({

color: 0x1e222b,

roughness: 0.45,

metalness: 0.35,

});



// Visible front hood & GT3 fender crests ahead of windshield

const hood = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.08, 0.92), hoodMat);

hood.position.set(0, 0.53, -0.92);

hood.rotation.x = 0.08;

cockpit.add(hood);



const hoodVent = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.09, 0.28), dashMat);

hoodVent.position.set(0, 0.55, -0.88);

cockpit.add(hoodVent);



const fenderCrestL = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.86), hoodMat);

fenderCrestL.position.set(-0.52, 0.58, -0.88);

cockpit.add(fenderCrestL);



const fenderCrestR = fenderCrestL.clone();

fenderCrestR.position.x = 0.52;

cockpit.add(fenderCrestR);



const centerStripe = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.085, 0.9), stripeMat);

centerStripe.position.set(0, 0.54, -0.92);

centerStripe.rotation.x = 0.08;

cockpit.add(centerStripe);



// Dashboard cowl & A-pillars framing the 1st-person view

const dash = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.24, 0.44), dashMat);

dash.position.set(0, 0.52, -0.34);

cockpit.add(dash);



const pillarL = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.55, 0.08), dashMat);

pillarL.position.set(-0.56, 0.82, -0.38);

pillarL.rotation.set(0.52, 0, -0.18);

cockpit.add(pillarL);



const pillarR = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.55, 0.08), dashMat);

pillarR.position.set(0.56, 0.82, -0.38);

pillarR.rotation.set(0.52, 0, 0.18);

cockpit.add(pillarR);



const roofHeader = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.07, 0.16), dashMat);

roofHeader.position.set(0, 1.07, -0.25);

cockpit.add(roofHeader);



// GT3 Yoke Steering Wheel

const steeringWheel = new THREE.Group();

steeringWheel.position.set(-0.21, 0.62, -0.16);

steeringWheel.rotation.x = -0.22;



const hub = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.12, 0.04), carbonMat);

steeringWheel.add(hub);



const gripL = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.17, 12), dashMat);

gripL.position.set(-0.115, 0, 0);

steeringWheel.add(gripL);



const gripR = gripL.clone();

gripR.position.x = 0.115;

steeringWheel.add(gripR);



const topBridge = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.025, 0.03), carbonMat);

topBridge.position.set(0, 0.075, 0);

steeringWheel.add(topBridge);



const bottomBridge = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.022, 0.03), carbonMat);

bottomBridge.position.set(0, -0.072, 0);

steeringWheel.add(bottomBridge);



const topMark = new THREE.Mesh(

new THREE.BoxGeometry(0.022, 0.03, 0.034),

new THREE.MeshBasicMaterial({ color: 0xf5ea14 }),

);

topMark.position.set(0, 0.076, 0.002);

steeringWheel.add(topMark);



const shiftLeds: THREE.MeshBasicMaterial[] = [];

const ledColors = [0x22c55e, 0x22c55e, 0xfacc15, 0xef4444, 0xef4444];

for (let i = 0; i < 5; i++) {

const ledMat = new THREE.MeshBasicMaterial({ color: 0x22262e });

ledMat.userData = { activeHex: ledColors[i] };

const led = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.012, 0.01), ledMat);

led.position.set(-0.056 + i * 0.028, 0.042, 0.022);

steeringWheel.add(led);

shiftLeds.push(ledMat);

}



cockpit.add(steeringWheel);

return { cockpit, steeringWheel, shiftLeds };

}



function buildSculptedGt3Exterior(

primaryHex: number,

secondaryHex: number,

accentHex: number,

): {

exterior: THREE.Group;

wheels: CarRig['wheels'];

} {

const exterior = new THREE.Group();



// Glossy automotive clearcoat paint

const paintMat = new THREE.MeshPhysicalMaterial({

color: primaryHex,

roughness: 0.18,

metalness: 0.28,

clearcoat: 1.0,

clearcoatRoughness: 0.1,

reflectivity: 0.9,

});

const secondaryMat = new THREE.MeshPhysicalMaterial({

color: secondaryHex,

roughness: 0.32,

metalness: 0.22,

clearcoat: 0.5,

});

const accentMat = new THREE.MeshStandardMaterial({

color: accentHex,

roughness: 0.25,

metalness: 0.2,

});

const carbonMat = new THREE.MeshStandardMaterial({

color: 0x14161c,

roughness: 0.48,

metalness: 0.35,

});

const glassMat = new THREE.MeshPhysicalMaterial({

color: 0x090d14,

roughness: 0.06,

metalness: 0.85,

clearcoat: 1.0,

clearcoatRoughness: 0.05,

});

const chromeMat = new THREE.MeshStandardMaterial({

color: 0xd8dee9,

roughness: 0.18,

metalness: 0.92,

});

const headlightMat = new THREE.MeshBasicMaterial({ color: 0xfffbeb });

const drlMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });



// Aero floor, front splitter lip & side skirts

const splitter = new THREE.Mesh(new THREE.BoxGeometry(1.28, 0.055, 2.78), carbonMat);

splitter.position.set(0, 0.135, -0.02);

splitter.castShadow = true;

exterior.add(splitter);



const frontLipAccent = new THREE.Mesh(new THREE.BoxGeometry(1.26, 0.022, 0.08), accentMat);

frontLipAccent.position.set(0, 0.145, -1.39);

exterior.add(frontLipAccent);



// Sculpted main GT3 body

const lowerHull = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.3, 2.58), paintMat);

lowerHull.position.set(0, 0.31, 0.02);

lowerHull.castShadow = true;

lowerHull.receiveShadow = true;

exterior.add(lowerHull);



// Sloped aerodynamic front nose & bumper grille

const nose = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.2, 0.72), paintMat);

nose.position.set(0, 0.28, -1.04);

nose.rotation.x = 0.15;

nose.castShadow = true;

exterior.add(nose);



const frontGrille = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.13, 0.08), carbonMat);

frontGrille.position.set(0, 0.22, -1.36);

exterior.add(frontGrille);



// Hood extractor & racing stripes

const hoodPanel = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.04, 0.76), secondaryMat);

hoodPanel.position.set(0, 0.462, -0.82);

hoodPanel.rotation.x = 0.09;

exterior.add(hoodPanel);



const hoodStripe = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.044, 0.78), accentMat);

hoodStripe.position.set(0, 0.466, -0.82);

hoodStripe.rotation.x = 0.09;

exterior.add(hoodStripe);



// Muscular GT3 wide wheel arches with carbon flare trim

const archOffsets: Array<[number, number, number]> = [

[-0.58, 0.32, -0.78],

[0.58, 0.32, -0.78],

[-0.6, 0.34, 0.8],

[0.6, 0.34, 0.8],

];

for (const [ax, ay, az] of archOffsets) {

const arch = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.26, 0.64), paintMat);

arch.position.set(ax, ay, az);

arch.castShadow = true;

exterior.add(arch);



const fenderLip = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.035, 0.65), carbonMat);

fenderLip.position.set(ax * 1.01, ay + 0.12, az);

exterior.add(fenderLip);

}



// Side aero intakes & lower carbon blades

for (const sx of [-0.618, 0.618]) {

const intake = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.2, 0.88), secondaryMat);

intake.position.set(sx, 0.3, 0.08);

exterior.add(intake);



const sideBlade = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.035, 1.15), carbonMat);

sideBlade.position.set(sx * 1.03, 0.15, 0.02);

exterior.add(sideBlade);

}



// Aerodynamic GT3 side mirrors

for (const mx of [-0.67, 0.67]) {

const mirrorArm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.025, 0.04), carbonMat);

mirrorArm.position.set(mx * 0.93, 0.51, -0.34);

exterior.add(mirrorArm);



const mirrorCap = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.065, 0.11), paintMat);

mirrorCap.position.set(mx, 0.53, -0.34);

mirrorCap.castShadow = true;

exterior.add(mirrorCap);

}



// Sleek teardrop GT3 cabin + windshield + roof scoop

const cabin = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.3, 1.18), glassMat);

cabin.position.set(0, 0.56, 0.08);

cabin.castShadow = true;

exterior.add(cabin);



const roof = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.05, 0.86), secondaryMat);

roof.position.set(0, 0.72, 0.12);

roof.castShadow = true;

exterior.add(roof);



const roofScoop = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.065, 0.36), carbonMat);

roofScoop.position.set(0, 0.76, 0.14);

exterior.add(roofScoop);



// Swan-neck GT3 Rear Wing

for (const wx of [-0.32, 0.32]) {

const swanStrut = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.29, 0.18), carbonMat);

swanStrut.position.set(wx, 0.64, 1.16);

swanStrut.rotation.x = -0.2;

exterior.add(swanStrut);

}

const wingDeck = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.045, 0.27), paintMat);

wingDeck.position.set(0, 0.79, 1.24);

wingDeck.rotation.x = 0.08;

wingDeck.castShadow = true;

exterior.add(wingDeck);



const gurneyFlap = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.025, 0.03), carbonMat);

gurneyFlap.position.set(0, 0.81, 1.37);

exterior.add(gurneyFlap);



for (const ex of [-0.65, 0.65]) {

const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.23, 0.31), paintMat);

endplate.position.set(ex, 0.73, 1.24);

exterior.add(endplate);

}



// Rear black GT3 fascia, diffuser fins & twin chrome exhausts

const rearFascia = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.24, 0.08), carbonMat);

rearFascia.position.set(0, 0.28, 1.31);

exterior.add(rearFascia);



for (const fx of [-0.36, -0.18, 0.18, 0.36]) {

const fin = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.11, 0.18), carbonMat);

fin.position.set(fx, 0.16, 1.33);

exterior.add(fin);

}



for (const px of [-0.24, 0.24]) {

const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.16, 14), chromeMat);

pipe.rotation.x = Math.PI / 2;

pipe.position.set(px, 0.18, 1.35);

exterior.add(pipe);

}



const accentStrip = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.028, 0.09), accentMat);

accentStrip.position.set(0, 0.22, 1.32);

exterior.add(accentStrip);



// Recessed Quad LED headlights + DRL strips

for (const hx of [-0.44, 0.44]) {

const housing = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.09, 0.07), carbonMat);

housing.position.set(hx, 0.34, -1.335);

exterior.add(housing);



const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.055, 0.08), headlightMat);

lamp.position.set(hx, 0.345, -1.345);

exterior.add(lamp);



const drl = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.016, 0.085), drlMat);

drl.position.set(hx, 0.31, -1.348);

exterior.add(drl);

}



// High-detail Wheels (24-segment tires, multi-spoke rims, brake rotors & red calipers)

const tireMat = new THREE.MeshStandardMaterial({ color: 0x14161b, roughness: 0.78, metalness: 0.08 });

const rimMat = new THREE.MeshStandardMaterial({

color: 0xd4af37,

roughness: 0.24,

metalness: 0.78,

});

const rotorMat = new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.35, metalness: 0.85 });

const caliperMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.3, metalness: 0.3 });



function makeWheel(x: number, z: number, isLeft: boolean) {

const holder = new THREE.Group();

holder.position.set(x, 0.23, z);



// Fixed brake caliper inside the wheel

const caliper = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.11, 0.09), caliperMat);

caliper.position.set(isLeft ? 0.03 : -0.03, 0.06, -0.07);

holder.add(caliper);



const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.235, 0.235, 0.21, 24), tireMat);

tire.rotation.z = Math.PI / 2;

tire.castShadow = true;



const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.155, 0.216, 18), rimMat);

tire.add(rim);



const rotor = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.12, 16), rotorMat);

tire.add(rotor);



// 5-spoke star pattern on the wheel face

const hubCap = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.224, 12), carbonMat);

tire.add(hubCap);



for (let s = 0; s < 5; s++) {

const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.22, 0.024), rimMat);

spoke.rotation.y = (s * Math.PI) / 5;

tire.add(spoke);

}



holder.add(tire);

exterior.add(holder);

return { holder, tire };

}



const fl = makeWheel(-0.58, -0.78, true);

const fr = makeWheel(0.58, -0.78, false);

const rl = makeWheel(-0.6, 0.8, true);

const rr = makeWheel(0.6, 0.8, false);



return {

exterior,

wheels: {

fl: fl.holder,

fr: fr.holder,

flSpin: fl.tire,

frSpin: fr.tire,

rlSpin: rl.tire,

rrSpin: rr.tire,

},

};

}



export function buildCarMesh(spec: CarSpec, quality: QualityLevel = 'medium'): CarRig {

const root = new THREE.Group();

const body = new THREE.Group();

root.add(body);



// Soft radial gradient contact shadow

const shadow = new THREE.Mesh(

new THREE.PlaneGeometry(1.86, 3.56),

new THREE.MeshBasicMaterial({

map: getSoftShadowTexture(),

transparent: true,

opacity: 0.76,

depthWrite: false,

polygonOffset: true,

polygonOffsetFactor: -1,

polygonOffsetUnits: -1,

}),

);

shadow.rotation.x = -Math.PI / 2;

shadow.position.y = 0.02;

root.add(shadow);



let exterior = new THREE.Group();

let wheels: CarRig['wheels'] = {};



if (spec.glbKey && glbCache.has(spec.glbKey)) {

const glbClone = glbCache.get(spec.glbKey)!.clone(true);

glbClone.traverse(obj => {

if ((obj as THREE.Mesh).isMesh) {

const mesh = obj as THREE.Mesh;

mesh.castShadow = quality !== 'low';

mesh.receiveShadow = quality !== 'low';

}

});

exterior.add(glbClone);

} else {

const built = buildSculptedGt3Exterior(

spec.primaryColor,

spec.secondaryColor,

spec.accentColor,

);

exterior = built.exterior;

wheels = built.wheels;

}



body.add(exterior);



// Full-width GT3 LED Brake Light Bar at rear

const brakeLights = new THREE.MeshBasicMaterial({

color: 0xb91c1c,

});

const brakeBar = new THREE.Mesh(

new THREE.BoxGeometry(1.14, 0.044, 0.05),

brakeLights,

);

brakeBar.position.set(0, 0.46, 1.48);

exterior.add(brakeBar);



// Twin GT3 Exhaust Backfire Flame

const flameMat = new THREE.MeshBasicMaterial({

color: 0xff922b,

transparent: true,

opacity: 0,

});

const exhaustFlame = new THREE.Mesh(

new THREE.ConeGeometry(0.085, 0.36, 8),

flameMat,

);

exhaustFlame.rotation.x = Math.PI / 2;

exhaustFlame.position.set(0, 0.21, 1.62);

exterior.add(exhaustFlame);



// 1st-Person Cockpit View Rig

const cockpitData = buildCockpitRig(spec.primaryColor, spec.secondaryColor);

body.add(cockpitData.cockpit);



return {

root,

body,

exterior,

cockpit: cockpitData.cockpit,

steeringWheel: cockpitData.steeringWheel,

shiftLeds: cockpitData.shiftLeds,

wheels,

brakeLights,

exhaustFlame,

shadow,

};

}



export function buildRivalCarMesh(

variantIndex: number,

quality: QualityLevel = 'medium',

): THREE.Group {

const rivalGroup = new THREE.Group();



// Soft radial contact shadow

const shadow = new THREE.Mesh(

new THREE.PlaneGeometry(1.64, 3.2),

new THREE.MeshBasicMaterial({

map: getSoftShadowTexture(),

transparent: true,

opacity: 0.68,

depthWrite: false,

}),

);

shadow.rotation.x = -Math.PI / 2;

shadow.position.y = 0.022;

rivalGroup.add(shadow);



const palettes: Array<[number, number, number]> = [

[0xf5c414, 0x16181f, 0xe63946], // Yellow/Black GT3

[0x2cc64d, 0x181b22, 0xf5ea14], // Green GT3

[0xe63946, 0x16181f, 0xffffff], // Crimson Red GT3

[0x2563eb, 0xf8fafc, 0xf59e0b], // Cobalt Racing Blue GT3

[0xe5e7eb, 0x1f242d, 0xd92d3a], // Silver Motorsport GT3

];



if (variantIndex === 1 && glbCache.has('rex') && quality !== 'low') {

rivalGroup.add(glbCache.get('rex')!.clone(true));

return rivalGroup;

}



const [p, s, a] = palettes[variantIndex % palettes.length];

const { exterior } = buildSculptedGt3Exterior(p, s, a);



const tailStrip = new THREE.Mesh(

new THREE.BoxGeometry(1.04, 0.042, 0.05),

new THREE.MeshBasicMaterial({ color: 0xe11d48 }),

);

tailStrip.position.set(0, 0.42, 1.34);

exterior.add(tailStrip);



rivalGroup.add(exterior);

return rivalGroup;

} 