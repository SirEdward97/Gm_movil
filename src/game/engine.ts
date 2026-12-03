import * as THREE from 'three';
import { RallyAudio } from './audio';
import {
  buildCarMesh,
  buildRivalCarMesh,
  CarRig,
  preloadCarModels,
} from './cars';
import { applyMapQualitySettings, loadGlbMapGroup } from './mapLoader';
import { EffectsManager } from './particles';
import { CAR_SPECS, STAGES } from './stages';
import { buildTrack, BuiltTrack } from './trackBuilder';
import {
  CameraMode,
  CarSpec,
  GamePhase,
  HudUpdatePayload,
  LeaderboardRow,
  QualityLevel,
  StageDefinition,
  StageStats,
} from './types';

interface InputState {
  left: boolean;
  right: boolean;
  gas: boolean;
  brake: boolean;
  handbrake: boolean;
}

interface RivalState {
  name: string;
  color: string;
  mesh: THREE.Group;
  s: number; // arc length along stage
  lateral: number;
  targetLateral: number;
  baseSpeed: number;
  speed: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch: number;
  finishedTime: number | null;
}

const BEST_TIMES_KEY = 'operacion_montana_gt_best_v2';

const RIVAL_ROSTER = [
  { name: 'K. Yamauchi', color: '#f5c414', speedMul: 1.0 },
  { name: 'L. Vanthoor', color: '#2cc64d', speedMul: 0.97 },
  { name: 'M. Campbell', color: '#e63946', speedMul: 0.94 },
  { name: 'R. Dumas', color: '#3b82f6', speedMul: 0.91 },
  { name: 'T. Bernhard', color: '#e2e8f0', speedMul: 0.88 },
];

export class RallyGameEngine {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private mirrorCamera: THREE.PerspectiveCamera;
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private sunTarget = new THREE.Object3D();

  private audio = new RallyAudio();
  private effects = new EffectsManager();

  private stageIndex = 0;
  private carIndex = 0;
  private startingGridPos = 4; // P4 of 6 default
  private difficultyIdx = 1; // 0: Club, 1: Pro, 2: Leyenda
  private quality: QualityLevel = 'low';
  private maxAnisotropy = 8;

  private stage: StageDefinition = STAGES[0];
  private carSpec: CarSpec = CAR_SPECS[0];

  private track: BuiltTrack | null = null;
  private carRig: CarRig | null = null;
  private rivals: RivalState[] = [];
  private stageLoadToken = 0;
  private activeMapPromise: Promise<void> = Promise.resolve();

  private phase: GamePhase = 'menu';
  private cameraMode: CameraMode = 'chase';

  // Player car physics state
  private px = 0;
  private py = 0;
  private pz = 0;
  private vx = 0;
  private vz = 0;
  private heading = 0;
  private roadPitch = 0;
  private roadBank = 0;
  private steerVisual = 0;
  private wheelSpin = 0;
  private bodyRoll = 0;
  private bodyPitch = 0;
  private lastSampleIdx = 0;
  private maxSampleIdx = 0;
  private exhaustFlash = 0;
  private prevGear = 1;
  private wallBumpCooldown = 0;

  // Camera smoothing
  private camPos = new THREE.Vector3(0, 3, 8);
  private camLook = new THREE.Vector3(0, 1, -10);
  private camHeading = 0;
  private camPitch = 0;
  private camShake = 0;
  private menuSwayTime = 0;

  // Race timing & stats
  private countdownTimer = 0;
  private lastCountdownBeep = 4;
  private raceTime = 0;
  private maxSpeedKmh = 0;
  private driftDistance = 0;
  private bestTimes: Record<string, number> = {};

  private input: InputState = {
    left: false,
    right: false,
    gas: false,
    brake: false,
    handbrake: false,
  };

  private rafId = 0;
  private lastFrameTime = 0;
  private hudThrottle = 0;

  public onHudUpdate?: (data: HudUpdatePayload) => void;
  public onTrackReady?: (track: BuiltTrack, stage: StageDefinition) => void;
  public onMapLoadingChange?: (loading: boolean, stageName: string) => void;
  public onPhaseChange?: (
    phase: GamePhase,
    extra?: {
      countdown?: number;
      stats?: StageStats;
      bestTime?: number;
      isNewBest?: boolean;
    },
  ) => void;

  constructor(container: HTMLElement) {
    this.container = container;
    this.loadBestTimes();

    this.renderer = new THREE.WebGLRenderer({
      antialias: true, // Hardware tile-MSAA for crisp car & road edges on mobile
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(this.pixelRatioForQuality());
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = false;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.maxAnisotropy = Math.min(
      this.renderer.capabilities.getMaxAnisotropy() || 8,
      16,
    );
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.add(this.effects.group);
    this.scene.add(this.sunTarget);
    this.buildAutomotiveEnvMap();

    const aspect = container.clientWidth / Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(56, aspect, 0.22, 560);
    this.mirrorCamera = new THREE.PerspectiveCamera(52, 3.4, 0.4, 130);

    this.hemiLight = new THREE.HemisphereLight(0xd6e8ff, 0x3b4d3e, 1.32);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff3de, 1.92);
    this.sunLight.castShadow = this.quality === 'medium';
    this.sunLight.shadow.mapSize.width = 1024;
    this.sunLight.shadow.mapSize.height = 1024;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.camera.near = 4;
    this.sunLight.shadow.camera.far = 130;
    const d = 32;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.target = this.sunTarget;
    this.scene.add(this.sunLight);

    window.addEventListener('resize', this.handleResize);

    // Load initial stage immediately, then swap in GLB car models as soon as parsed
    this.loadStageAndCar(0, 0);
    preloadCarModels().then(() => {
      this.rebuildCarsInPlace();
    });

    this.lastFrameTime = performance.now();
    this.loop(this.lastFrameTime);
  }

  private buildAutomotiveEnvMap() {
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const envScene = new THREE.Scene();
      envScene.background = new THREE.Color(0x8ec0f0);

      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(22, 16, 12),
        new THREE.MeshBasicMaterial({
          color: 0xdbeafe,
          side: THREE.BackSide,
        }),
      );
      envScene.add(dome);

      const horizonRing = new THREE.Mesh(
        new THREE.CylinderGeometry(20, 20, 4.5, 24, 1, true),
        new THREE.MeshBasicMaterial({
          color: 0xfff3dc,
          side: THREE.BackSide,
        }),
      );
      horizonRing.position.y = 1.2;
      envScene.add(horizonRing);

      const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(44, 44),
        new THREE.MeshBasicMaterial({ color: 0x1e232d }),
      );
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = -2;
      envScene.add(ground);

      const stripMain = new THREE.Mesh(
        new THREE.PlaneGeometry(28, 4.2),
        new THREE.MeshBasicMaterial({
          color: 0xffffff,
          side: THREE.DoubleSide,
        }),
      );
      stripMain.rotation.x = Math.PI / 2;
      stripMain.position.set(0, 9.5, -3);
      envScene.add(stripMain);

      const stripSide = new THREE.Mesh(
        new THREE.PlaneGeometry(24, 2.4),
        new THREE.MeshBasicMaterial({
          color: 0xe0f2fe,
          side: THREE.DoubleSide,
        }),
      );
      stripSide.rotation.x = Math.PI / 2;
      stripSide.position.set(6, 7.5, 4);
      envScene.add(stripSide);

      const envRT = pmrem.fromScene(envScene, 0.03);
      this.scene.environment = envRT.texture;
      pmrem.dispose();
    } catch {
      // Fallback gracefully if PMREM unsupported
    }
  }

  private loadBestTimes() {
    try {
      const raw = localStorage.getItem(BEST_TIMES_KEY);
      if (raw) this.bestTimes = JSON.parse(raw);
    } catch {
      this.bestTimes = {};
    }
  }

  private saveBestTime(stageId: string, time: number): boolean {
    const prev = this.bestTimes[stageId];
    if (prev === undefined || time < prev) {
      this.bestTimes[stageId] = time;
      try {
        localStorage.setItem(BEST_TIMES_KEY, JSON.stringify(this.bestTimes));
      } catch {
        // Ignore
      }
      return true;
    }
    return false;
  }

  public getBestTime(stageId: string): number | undefined {
    return this.bestTimes[stageId];
  }

  public getStage(): StageDefinition {
    return this.stage;
  }

  public getStageIndex(): number {
    return this.stageIndex;
  }

  public getCarSpec(): CarSpec {
    return this.carSpec;
  }

  public getCarIndex(): number {
    return this.carIndex;
  }

  public getQuality(): QualityLevel {
    return this.quality;
  }

  private pixelRatioForQuality(): number {
    const dpr = window.devicePixelRatio || 1;
    return this.quality === 'low' ? Math.min(dpr, 1.1) : Math.min(dpr, 1.5);
  }

  public toggleQuality(): QualityLevel {
    this.quality = this.quality === 'low' ? 'medium' : 'low';
    this.renderer.setPixelRatio(this.pixelRatioForQuality());
    this.renderer.shadowMap.enabled = this.quality === 'medium';
    this.sunLight.castShadow = this.quality === 'medium';

    if (this.track && this.track.isGlbMap) {
      applyMapQualitySettings(
        this.track.mapVisualSlot,
        this.quality,
        this.maxAnisotropy,
      );
    }
    this.loadStageAndCar(this.stageIndex, this.carIndex);
    return this.quality;
  }

  public getDifficultyLabel(): string {
    return ['CLUB', 'PRO', 'LEYENDA'][this.difficultyIdx];
  }

  public cycleDifficulty(): string {
    this.difficultyIdx = (this.difficultyIdx + 1) % 3;
    return this.getDifficultyLabel();
  }

  public getStartingGridPos(): number {
    return this.startingGridPos;
  }

  public cycleStartingGrid(): number {
    const order = [1, 2, 4, 6];
    const idx = order.indexOf(this.startingGridPos);
    this.startingGridPos = order[(idx + 1) % order.length];
    if (this.phase === 'menu') {
      this.placeCarsForMenu();
    }
    return this.startingGridPos;
  }

  public getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  public toggleCamera(): CameraMode {
    this.cameraMode =
      this.cameraMode === 'chase' ? 'firstPerson' : 'chase';
    this.applyCameraVisibility();
    return this.cameraMode;
  }

  private applyCameraVisibility() {
    if (!this.carRig) return;
    const isFp = this.phase !== 'menu' && this.cameraMode === 'firstPerson';
    this.carRig.exterior.visible = !isFp;
    this.carRig.shadow.visible = !isFp;
    this.carRig.cockpit.visible = isFp;
  }

  public toggleMute(): boolean {
    this.audio.unlock();
    const next = !this.audio.isMuted();
    this.audio.setMuted(next);
    return next;
  }

  public isMuted(): boolean {
    return this.audio.isMuted();
  }

  public setInput(key: keyof InputState, pressed: boolean) {
    if (pressed) this.audio.unlock();
    this.input[key] = pressed;
  }

  public clearInputs() {
    this.input.left = false;
    this.input.right = false;
    this.input.gas = false;
    this.input.brake = false;
    this.input.handbrake = false;
  }

  private rebuildCarsInPlace() {
    if (!this.track) return;
    if (this.carRig) {
      this.scene.remove(this.carRig.root);
      this.carRig = null;
    }
    for (const r of this.rivals) {
      this.scene.remove(r.mesh);
    }
    this.rivals = [];

    this.carRig = buildCarMesh(this.carSpec, this.quality);
    this.carRig.root.rotation.order = 'YXZ';
    this.scene.add(this.carRig.root);

    this.spawnRivals();
    if (this.phase === 'menu') {
      this.placeCarsForMenu();
    } else if (this.phase === 'countdown') {
      this.placeCarsOnStartingGrid();
    }
    this.applyCameraVisibility();
  }

  public loadStageAndCar(stageIdx: number, carIdx: number) {
    const token = ++this.stageLoadToken;
    this.stageIndex =
      ((stageIdx % STAGES.length) + STAGES.length) % STAGES.length;
    this.carIndex =
      ((carIdx % CAR_SPECS.length) + CAR_SPECS.length) % CAR_SPECS.length;
    this.stage = STAGES[this.stageIndex];
    this.carSpec = CAR_SPECS[this.carIndex];

    if (this.track) {
      this.track.mapVisualSlot.clear();
      this.scene.remove(this.track.group);
      this.track = null;
    }
    if (this.carRig) {
      this.scene.remove(this.carRig.root);
      this.carRig = null;
    }
    for (const r of this.rivals) {
      this.scene.remove(r.mesh);
    }
    this.rivals = [];
    this.effects.clear();

    let fogDensity =
      this.quality === 'low'
        ? (this.stage.fogDensityLow ?? 0.0062)
        : (this.stage.fogDensityMed ?? 0.0048);
    if (this.quality === 'low' && this.stage.glbMapKey) {
      fogDensity = Math.max(fogDensity, 0.0031);
    }

    this.scene.background = new THREE.Color(this.stage.colors.skyBottom);
    this.scene.fog = new THREE.FogExp2(this.stage.colors.fog, fogDensity);
    this.hemiLight.color.setHex(this.stage.colors.hemiSky);
    this.hemiLight.groundColor.setHex(this.stage.colors.hemiGround);
    this.sunLight.color.setHex(this.stage.colors.sunLight);

    const baseFar = this.stage.cameraFar ?? 340;
    let far = this.quality === 'low' ? baseFar * 0.82 : baseFar;
    if (this.quality === 'low' && this.stage.glbMapKey) {
      far = Math.min(far, 480);
    }
    this.camera.far = far;
    this.camera.updateProjectionMatrix();

    this.mirrorCamera.far = this.quality === 'low' ? 78 : 130;
    this.mirrorCamera.updateProjectionMatrix();

    this.track = buildTrack(this.stage, this.quality);
    this.scene.add(this.track.group);

    this.carRig = buildCarMesh(this.carSpec, this.quality);
    this.carRig.root.rotation.order = 'YXZ';
    this.scene.add(this.carRig.root);

    this.spawnRivals();

    if (this.phase === 'menu') {
      this.placeCarsForMenu();
    } else {
      this.placeCarsOnStartingGrid();
    }

    this.applyCameraVisibility();
    this.onTrackReady?.(this.track, this.stage);

    const glbKey = this.stage.glbMapKey;
    if (glbKey) {
      const targetStageName = this.stage.name;
      this.onMapLoadingChange?.(true, targetStageName);
      this.activeMapPromise = loadGlbMapGroup(
        glbKey,
        this.quality,
        this.maxAnisotropy,
      )
        .then(mapGroup => {
          if (token !== this.stageLoadToken || !this.track) return;
          this.track.mapVisualSlot.clear();
          this.track.mapVisualSlot.add(mapGroup);
          // Compile shaders up-front once to avoid first-corner stutter on mobile
          this.renderer.compile(this.scene, this.camera);
        })
        .catch(err => {
          console.warn('Error loading GLB map:', glbKey, err);
        })
        .finally(() => {
          if (token === this.stageLoadToken) {
            this.onMapLoadingChange?.(false, targetStageName);
          }
        });
    } else {
      this.activeMapPromise = Promise.resolve();
      this.onMapLoadingChange?.(false, this.stage.name);
    }
  }

  private spawnRivals() {
    if (!this.track) return;
    const diffBoost = [0.94, 1.01, 1.08][this.difficultyIdx];

    this.rivals = RIVAL_ROSTER.map((info, idx) => {
      const mesh = buildRivalCarMesh(idx, this.quality);
      mesh.rotation.order = 'YXZ';
      this.scene.add(mesh);
      return {
        name: info.name,
        color: info.color,
        mesh,
        s: 20,
        lateral: idx % 2 === 0 ? -2.2 : 2.2,
        targetLateral: idx % 2 === 0 ? -2.2 : 2.2,
        baseSpeed: this.carSpec.maxSpeed * info.speedMul * diffBoost,
        speed: 0,
        x: 0,
        y: 0,
        z: 0,
        heading: 0,
        pitch: 0,
        finishedTime: null,
      };
    });
  }

  private placeCarsForMenu() {
    if (!this.track || !this.carRig) return;
    const offY = this.track.roadSurfaceOffset;
    const heroIdx = Math.max(8, Math.round(this.track.salidaIdx * 1.35));
    const bgIdx = Math.max(3, Math.round(this.track.salidaIdx * 0.75));
    const heroSample = this.track.samples[heroIdx];
    const heroLat = -0.6;
    this.px = heroSample.x + heroSample.nx * heroLat;
    this.py = heroSample.y + heroSample.crossSlope * heroLat + offY;
    this.pz = heroSample.z + heroSample.nz * heroLat;
    this.heading = Math.atan2(-heroSample.tx, -heroSample.tz);
    this.roadPitch = Math.asin(Math.max(-0.4, Math.min(0.4, heroSample.ty)));
    this.roadBank = -Math.atan(heroSample.crossSlope);
    this.camPitch = this.roadPitch;
    this.carRig.root.position.set(this.px, this.py, this.pz);
    this.carRig.root.rotation.set(this.roadPitch, this.heading, this.roadBank);
    this.carRig.exterior.visible = true;
    this.carRig.cockpit.visible = false;

    this.rivals.forEach((r, idx) => {
      if (idx === 1) {
        const bgSample = this.track!.samples[bgIdx];
        const lat = Math.min(2.8, bgSample.halfRight * 0.55);
        const rx = bgSample.x + bgSample.nx * lat;
        const rz = bgSample.z + bgSample.nz * lat;
        const ry = bgSample.y + bgSample.crossSlope * lat + offY;
        const rPitch = Math.asin(Math.max(-0.4, Math.min(0.4, bgSample.ty)));
        const rBank = -Math.atan(bgSample.crossSlope);
        r.mesh.visible = true;
        r.mesh.position.set(rx, ry, rz);
        r.mesh.rotation.set(
          rPitch,
          Math.atan2(-bgSample.tx, -bgSample.tz) + 0.06,
          rBank,
        );
      } else {
        r.mesh.visible = false;
      }
    });
  }

  private placeCarsOnStartingGrid() {
    if (!this.track || !this.carRig) return;
    const offY = this.track.roadSurfaceOffset;
    const slots = [1, 2, 3, 4, 5, 6];
    const playerSlot = this.startingGridPos;
    const rivalSlots = slots.filter(s => s !== playerSlot);

    const placeAtSlot = (slotNum: number) => {
      const sDist = 30 - (slotNum - 1) * 5.2;
      const sampleIdx = Math.max(
        2,
        Math.min(
          this.track!.samples.length - 20,
          Math.round(
            (sDist / this.track!.totalLength) *
              (this.track!.samples.length - 1),
          ),
        ),
      );
      const s = this.track!.samples[sampleIdx];
      const maxSlotLat = Math.min(
        2.1,
        Math.min(s.halfLeft, s.halfRight) * 0.45,
      );
      const lat = slotNum % 2 === 1 ? -maxSlotLat : maxSlotLat;
      return {
        sDist: s.s,
        sampleIdx,
        lat,
        x: s.x + s.nx * lat,
        y: s.y + s.crossSlope * lat + offY,
        z: s.z + s.nz * lat,
        heading: Math.atan2(-s.tx, -s.tz),
        pitch: Math.asin(Math.max(-0.4, Math.min(0.4, s.ty))),
        bank: -Math.atan(s.crossSlope),
      };
    };

    const pGrid = placeAtSlot(playerSlot);
    this.px = pGrid.x;
    this.py = pGrid.y;
    this.pz = pGrid.z;
    this.vx = 0;
    this.vz = 0;
    this.heading = pGrid.heading;
    this.roadPitch = pGrid.pitch;
    this.roadBank = pGrid.bank;
    this.camHeading = this.heading;
    this.camPitch = this.roadPitch;
    this.steerVisual = 0;
    this.bodyRoll = 0;
    this.bodyPitch = 0;
    this.lastSampleIdx = pGrid.sampleIdx;
    this.maxSampleIdx = pGrid.sampleIdx;
    this.prevGear = 1;
    this.exhaustFlash = 0;
    this.wallBumpCooldown = 0;
    this.raceTime = 0;
    this.maxSpeedKmh = 0;
    this.driftDistance = 0;

    this.carRig.root.position.set(this.px, this.py, this.pz);
    this.carRig.root.rotation.set(this.roadPitch, this.heading, 0);

    this.rivals.forEach((r, idx) => {
      const slot = rivalSlots[idx] ?? idx + 2;
      const g = placeAtSlot(slot);
      r.s = g.sDist;
      r.lateral = g.lat;
      r.targetLateral = g.lat;
      r.speed = 0;
      r.x = g.x;
      r.y = g.y;
      r.z = g.z;
      r.heading = g.heading;
      r.pitch = g.pitch;
      r.finishedTime = null;
      r.mesh.visible = true;
      r.mesh.position.set(r.x, r.y, r.z);
      r.mesh.rotation.set(r.pitch, r.heading, 0);
    });

    const fx = -Math.sin(this.heading);
    const fz = -Math.cos(this.heading);
    const slopeY = Math.sin(this.roadPitch);
    this.camera.fov = this.cameraMode === 'firstPerson' ? 62 : 50;
    this.camera.updateProjectionMatrix();
    this.camPos.set(
      this.px - fx * 2.4,
      Math.max(this.py - slopeY * 2.4 + 1.35, this.py + 0.85),
      this.pz - fz * 2.4,
    );
    this.camLook.set(
      this.px + fx * 5.8,
      this.py + 0.68 + slopeY * 5.8,
      this.pz + fz * 5.8,
    );
  }

  public startRace() {
    this.audio.unlock();
    this.clearInputs();
    this.phase = 'countdown';
    this.loadStageAndCar(this.stageIndex, this.carIndex);
    const launchToken = this.stageLoadToken;
    this.countdownTimer = 3.1;
    this.lastCountdownBeep = 4;

    this.activeMapPromise.then(() => {
      if (launchToken !== this.stageLoadToken || this.phase !== 'countdown') {
        return;
      }
      this.countdownTimer = 3.1;
      this.lastCountdownBeep = 4;
      this.onPhaseChange?.('countdown', { countdown: 3 });
    });
  }

  public pauseRace() {
    if (this.phase !== 'racing') return;
    this.phase = 'paused';
    this.clearInputs();
    this.audio.silenceEngine();
    this.onPhaseChange?.('paused');
  }

  public resumeRace() {
    if (this.phase !== 'paused') return;
    this.phase = 'racing';
    this.applyCameraVisibility();
    this.onPhaseChange?.('racing');
  }

  public goToMenu() {
    this.phase = 'menu';
    this.clearInputs();
    this.audio.silenceEngine();
    this.placeCarsForMenu();
    this.onPhaseChange?.('menu');
  }

  public resetToTrack() {
    if (!this.track || this.phase !== 'racing') return;
    const s = this.track.samples[Math.max(4, this.lastSampleIdx)];
    this.px = s.x;
    this.py = s.y + this.track.roadSurfaceOffset;
    this.pz = s.z;
    this.vx = 0;
    this.vz = 0;
    this.heading = Math.atan2(-s.tx, -s.tz);
    this.roadPitch = Math.asin(Math.max(-0.4, Math.min(0.4, s.ty)));
    this.camShake = 0.2;
  }

  private handleResize = () => {
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private loop = (now: number) => {
    this.rafId = requestAnimationFrame(this.loop);
    if (now - this.lastFrameTime < 1000 / 60) return;
    const rawDt = (now - this.lastFrameTime) / 1000;
    this.lastFrameTime = now;
    const dt = Math.min(rawDt, 0.05);

    this.update(dt);
    this.renderScene();
  };

  private renderScene() {
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);

    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, w, h);
    this.renderer.render(this.scene, this.camera);

    // Live GT7 Rear-View Mirror at top-center during race/countdown!
    if (
      (this.phase === 'racing' || this.phase === 'countdown') &&
      this.carRig &&
      this.quality === 'medium'
    ) {
      const mw = Math.round(w * 0.3);
      const mh = Math.round(h * 0.105);
      const mx = Math.round((w - mw) * 0.5);
      const my = h - mh - 10;

      const fx = -Math.sin(this.heading);
      const fz = -Math.cos(this.heading);
      const slopeY = Math.sin(this.roadPitch);

      this.mirrorCamera.aspect = mw / Math.max(1, mh);
      this.mirrorCamera.updateProjectionMatrix();
      this.mirrorCamera.position.set(
        this.px - fx * 1.4,
        this.py + 0.92 - slopeY * 1.4,
        this.pz - fz * 1.4,
      );
      this.mirrorCamera.lookAt(
        this.px - fx * 24,
        this.py + 0.75 - slopeY * 22,
        this.pz - fz * 24,
      );

      const wasCockpit = this.carRig.cockpit.visible;
      const wasExterior = this.carRig.exterior.visible;
      this.carRig.cockpit.visible = false;
      this.carRig.exterior.visible = false;

      this.renderer.setScissorTest(true);
      this.renderer.setViewport(mx, my, mw, mh);
      this.renderer.setScissor(mx, my, mw, mh);
      this.renderer.render(this.scene, this.mirrorCamera);
      this.renderer.setScissorTest(false);

      this.carRig.cockpit.visible = wasCockpit;
      this.carRig.exterior.visible = wasExterior;
    }
  }

  private update(dt: number) {
    if (!this.track || !this.carRig) return;

    if (this.phase === 'menu') {
      this.menuSwayTime += dt * 0.55;
      const fx = -Math.sin(this.heading);
      const fz = -Math.cos(this.heading);
      const rx = Math.cos(this.heading);
      const rz = -Math.sin(this.heading);
      const swayX = Math.sin(this.menuSwayTime) * 0.28;
      const slopeY = Math.sin(this.roadPitch);

      this.camera.fov = 38;
      this.camera.updateProjectionMatrix();
      this.camera.position.set(
        this.px + fx * 4.35 + rx * swayX,
        this.py + 0.96 + slopeY * 4.0 + Math.cos(this.menuSwayTime * 0.8) * 0.04,
        this.pz + fz * 4.35 + rz * swayX,
      );
      this.camera.lookAt(this.px, this.py + 0.52, this.pz);
      this.updateSunPosition();
      return;
    }

    if (this.phase === 'countdown') {
      this.countdownTimer -= dt;
      const sec = Math.ceil(this.countdownTimer);
      if (sec < this.lastCountdownBeep && sec >= 1) {
        this.lastCountdownBeep = sec;
        this.audio.playTone(440, 0.14, 'triangle', 0.08);
        this.onPhaseChange?.('countdown', { countdown: sec });
      }
      if (this.countdownTimer <= 0) {
        this.phase = 'racing';
        this.audio.playTone(880, 0.28, 'triangle', 0.11);
        this.onPhaseChange?.('racing');
      }
      const rev = this.input.gas ? 0.78 : 0.2;
      this.audio.updateEngine(rev, this.input.gas, 0, false);
      this.updateCamera(dt, 0);
      this.updateSunPosition();
      return;
    }

    if (this.phase === 'paused') {
      return;
    }

    if (this.phase === 'finished') {
      this.vx *= Math.pow(0.28, dt);
      this.vz *= Math.pow(0.28, dt);
      this.px += this.vx * dt;
      this.pz += this.vz * dt;
      const nearest = this.track.findClosestSample(
        this.px,
        this.pz,
        this.lastSampleIdx,
        this.py,
      );
      this.lastSampleIdx = nearest.index;
      this.py = nearest.sample.y + this.track.roadSurfaceOffset;
      this.carRig.root.position.set(this.px, this.py, this.pz);
      this.updateRivals(dt);
      this.effects.update(dt);
      this.updateCamera(dt, Math.hypot(this.vx, this.vz));
      this.updateSunPosition();
      return;
    }

    // --- RACING PHASE ---
    this.raceTime += dt;
    if (this.wallBumpCooldown > 0) this.wallBumpCooldown -= dt;

    this.updateRivals(dt);

    const steps = 2;
    const subDt = dt / steps;
    let currentSpeed = 0;
    let driftMag = 0;
    let offTrack = false;

    for (let s = 0; s < steps; s++) {
      const res = this.stepPhysics(subDt);
      currentSpeed = res.speed;
      driftMag = res.driftMag;
      offTrack = res.offTrack;
    }

    this.effects.update(dt);
    this.updateHayBales(dt);

    const speedKmh = Math.round(currentSpeed * 4.6);
    if (speedKmh > this.maxSpeedKmh) this.maxSpeedKmh = speedKmh;

    const fx = -Math.sin(this.heading);
    const fz = -Math.cos(this.heading);
    const vForward = this.vx * fx + this.vz * fz;

    this.wheelSpin -= vForward * dt * 3.1;
    const steerInput = (this.input.right ? 1 : 0) - (this.input.left ? 1 : 0);
    const targetSteer = -steerInput * 0.45;
    this.steerVisual += (targetSteer - this.steerVisual) * Math.min(1, dt * 14);

    if (this.carRig.wheels.fl) this.carRig.wheels.fl.rotation.y = this.steerVisual;
    if (this.carRig.wheels.fr) this.carRig.wheels.fr.rotation.y = this.steerVisual;
    if (this.carRig.wheels.flSpin) this.carRig.wheels.flSpin.rotation.x = this.wheelSpin;
    if (this.carRig.wheels.frSpin) this.carRig.wheels.frSpin.rotation.x = this.wheelSpin;
    if (this.carRig.wheels.rlSpin) this.carRig.wheels.rlSpin.rotation.x = this.wheelSpin;
    if (this.carRig.wheels.rrSpin) this.carRig.wheels.rrSpin.rotation.x = this.wheelSpin;

    this.carRig.steeringWheel.rotation.z = this.steerVisual * 1.65;

    const targetRoll = -steerInput * Math.min(0.065, currentSpeed * 0.0018);
    const targetPitch =
      (this.input.gas ? -0.024 : 0) + (this.input.brake ? 0.036 : 0);
    this.bodyRoll += (targetRoll - this.bodyRoll) * Math.min(1, dt * 10);
    this.bodyPitch += (targetPitch - this.bodyPitch) * Math.min(1, dt * 10);
    this.carRig.body.rotation.z = this.bodyRoll;
    this.carRig.body.rotation.x = this.bodyPitch;

    this.carRig.brakeLights.color.setHex(
      this.input.brake || this.input.handbrake ? 0xff1e2d : 0x7f1119,
    );

    const speedRatio = Math.min(1, currentSpeed / this.carSpec.maxSpeed);
    let gearNum = 1;
    let rpmNorm = 0.22;
    if (vForward < -0.8) {
      gearNum = 0;
      rpmNorm = Math.min(0.95, 0.28 + Math.abs(vForward) / 14);
    } else {
      const thresholds = [0, 0.16, 0.32, 0.5, 0.68, 0.84, 1.04];
      for (let g = 1; g <= 6; g++) {
        if (speedRatio >= thresholds[g - 1]) gearNum = g;
      }
      const lo = thresholds[gearNum - 1];
      const hi = thresholds[gearNum];
      rpmNorm = Math.max(
        0.22,
        Math.min(0.98, 0.28 + ((speedRatio - lo) / (hi - lo)) * 0.7),
      );
    }

    const activeLeds = Math.floor((rpmNorm - 0.45) / 0.1);
    this.carRig.shiftLeds.forEach((mat, idx) => {
      mat.color.setHex(
        idx < activeLeds ? (mat.userData.activeHex as number) : 0x22262e,
      );
    });

    if (gearNum !== this.prevGear && gearNum > this.prevGear && this.prevGear >= 1) {
      this.exhaustFlash = 0.12;
      this.audio.playTone(145, 0.05, 'sawtooth', 0.04);
    }
    this.prevGear = gearNum;

    (this.carRig.exhaustFlame.material as THREE.MeshBasicMaterial).opacity =
      this.exhaustFlash > 0 ? Math.max(0, (this.exhaustFlash -= dt) / 0.12) : 0;

    this.audio.updateEngine(
      rpmNorm,
      this.input.gas,
      driftMag,
      this.stage.surface === 'dirt' || offTrack,
    );

    this.updateCamera(dt, currentSpeed);
    this.updateSunPosition();

    const finishIdx = this.track.metaIdx;
    const finishArcLen = this.track.samples[finishIdx].s;
    const playerProj = this.track.findClosestSample(
      this.px,
      this.pz,
      this.lastSampleIdx,
      this.py,
    );
    const playerArcLen = playerProj.sample.s;
    const progress = Math.min(1, playerArcLen / finishArcLen);

    if (this.lastSampleIdx >= finishIdx) {
      this.finishStage(playerArcLen, finishArcLen);
      return;
    }

    this.hudThrottle += dt;
    if (this.hudThrottle >= 0.04) {
      this.hudThrottle = 0;
      const standings = this.computeLeaderboard(playerArcLen, finishArcLen);
      const playerEntry = standings.find(e => e.isPlayer)!;
      const sectorIndex = Math.min(6, Math.floor(Math.min(0.999, progress) * 7));

      this.onHudUpdate?.({
        speedKmh,
        gear: gearNum === 0 ? 'R' : String(gearNum),
        rpmNorm,
        throttleAmount: this.input.gas ? 1 : 0,
        brakeAmount: this.input.brake ? 1 : this.input.handbrake ? 0.65 : 0,
        steeringNorm: steerInput,
        time: this.raceTime,
        progress,
        sectorIndex,
        position: playerEntry.pos,
        totalCars: standings.length,
        leaderboard: standings,
        playerPoint: { x: this.px, z: this.pz },
        rivalPoints: this.rivals.map(r => ({
          x: r.x,
          z: r.z,
          color: r.color,
        })),
        drifting: driftMag > 0.28 && currentSpeed > 8,
      });
    }
  }

  private updateRivals(dt: number) {
    if (!this.track) return;
    const totalLen = this.track.totalLength;
    const sampleCount = this.track.samples.length;
    const finishS = this.track.samples[sampleCount - 12].s;
    const playerS = this.track.samples[this.lastSampleIdx].s;
    const offY = this.track.roadSurfaceOffset;

    for (let i = 0; i < this.rivals.length; i++) {
      const r = this.rivals[i];
      const u = Math.min(0.995, Math.max(0, r.s / totalLen));
      const idx = Math.min(sampleCount - 2, Math.floor(u * (sampleCount - 1)));
      const lookIdx = Math.min(sampleCount - 1, idx + 9);
      const curSample = this.track.samples[idx];
      const cornerCurv = Math.abs(this.track.samples[lookIdx].curvature);
      const maxLane = Math.min(
        this.stage.roadWidth * 0.34,
        Math.min(curSample.halfLeft, curSample.halfRight) * 0.56,
      );

      const cornerFactor = Math.max(0.76, 1 - cornerCurv * 5.6);
      const behindGap = playerS - r.s;
      const slipstreamBoost =
        behindGap > 3 && behindGap < 48 ? 1.055 : behindGap < -38 ? 0.96 : 1.0;

      const targetSpd = r.baseSpeed * cornerFactor * slipstreamBoost;
      r.speed += (targetSpd - r.speed) * Math.min(1, dt * 4.8);
      r.s = Math.min(totalLen - 8, r.s + r.speed * dt);

      if (r.finishedTime === null && r.s >= finishS) {
        r.finishedTime = this.raceTime;
      }

      if (Math.abs(this.track.samples[lookIdx].curvature) > 0.014) {
        r.targetLateral =
          this.track.samples[lookIdx].curvature > 0 ? maxLane : -maxLane;
      } else if (Math.abs(r.s - playerS) < 8) {
        const playerLat = this.track.findClosestSample(
          this.px,
          this.pz,
          this.lastSampleIdx,
          this.py,
        ).lateral;
        r.targetLateral = playerLat >= 0 ? -maxLane * 0.85 : maxLane * 0.85;
      }
      r.lateral += (r.targetLateral - r.lateral) * Math.min(1, dt * 2.4);

      const newU = Math.min(0.995, r.s / totalLen);
      const fIdx = newU * (sampleCount - 1);
      const i0 = Math.floor(fIdx);
      const i1 = Math.min(sampleCount - 1, i0 + 1);
      const frac = fIdx - i0;
      const s0 = this.track.samples[i0];
      const s1 = this.track.samples[i1];

      const sx = s0.x + (s1.x - s0.x) * frac;
      const sy = s0.y + (s1.y - s0.y) * frac;
      const sz = s0.z + (s1.z - s0.z) * frac;
      const nx = s0.nx + (s1.nx - s0.nx) * frac;
      const nz = s0.nz + (s1.nz - s0.nz) * frac;
      const tx = s0.tx + (s1.tx - s0.tx) * frac;
      const ty = s0.ty + (s1.ty - s0.ty) * frac;
      const tz = s0.tz + (s1.tz - s0.tz) * frac;

      r.x = sx + nx * r.lateral;
      r.y = sy + offY;
      r.z = sz + nz * r.lateral;
      r.heading = Math.atan2(-tx, -tz);
      r.pitch = Math.asin(Math.max(-0.4, Math.min(0.4, ty)));

      r.mesh.position.set(r.x, r.y, r.z);
      r.mesh.rotation.set(r.pitch, r.heading, 0);
    }
  }

  private computeLeaderboard(
    playerS: number,
    finishS: number,
  ): LeaderboardRow[] {
    const raw: Array<{
      name: string;
      isPlayer: boolean;
      s: number;
      color: string;
    }> = [
      {
        name: 'TÚ [PILOTO]',
        isPlayer: true,
        s: playerS,
        color: '#ef4444',
      },
      ...this.rivals.map(r => ({
        name: r.name,
        isPlayer: false,
        s: r.s,
        color: r.color,
      })),
    ];

    raw.sort((a, b) => b.s - a.s);
    const leaderS = raw[0].s;
    const avgSpd = Math.max(22, this.carSpec.maxSpeed * 0.78);

    return raw.map((entry, i) => {
      const gapSec = Math.max(0, (leaderS - entry.s) / avgSpd);
      return {
        pos: i + 1,
        name: entry.name,
        isPlayer: entry.isPlayer,
        gapLabel: i === 0 ? 'LÍDER' : `+${gapSec.toFixed(3)}`,
        u: Math.min(1, entry.s / finishS),
        color: entry.color,
      };
    });
  }

  private stepPhysics(dt: number): {
    speed: number;
    driftMag: number;
    offTrack: boolean;
  } {
    const track = this.track!;
    const carRig = this.carRig!;
    const spec = this.carSpec;

    const nearest = track.findClosestSample(
      this.px,
      this.pz,
      this.lastSampleIdx,
      this.py,
    );
    this.lastSampleIdx = nearest.index;
    if (nearest.index > this.maxSampleIdx) {
      this.maxSampleIdx = nearest.index;
    }

    const roadHalf = this.stage.roadWidth * 0.5;
    const lateralDist = Math.abs(nearest.lateral);
    const maxWallLeft = Math.max(4.2, nearest.sample.halfLeft - 0.72);
    const maxWallRight = Math.max(4.2, nearest.sample.halfRight - 0.72);

    const offTrack = track.isGlbMap
      ? nearest.lateral < -(maxWallLeft - 0.45) ||
        nearest.lateral > maxWallRight - 0.45
      : lateralDist > roadHalf + 0.75;

    const fx = -Math.sin(this.heading);
    const fz = -Math.cos(this.heading);
    const rx = Math.cos(this.heading);
    const rz = -Math.sin(this.heading);

    let vForward = this.vx * fx + this.vz * fz;
    let vRight = this.vx * rx + this.vz * rz;

    const steerInput = (this.input.right ? 1 : 0) - (this.input.left ? 1 : 0);
    const speedMag = Math.hypot(this.vx, this.vz);

    const speedFactor = Math.min(1, speedMag / 7.5);
    const handbrakeYawBoost = this.input.handbrake ? 1.42 : 1.0;
    const forwardSign = vForward >= -0.4 ? 1 : -1;
    const maxUndersteer = this.input.brake || this.input.handbrake ? 0.24 : 0.46;
    const highSpeedSteerDamp =
      1 - Math.min(maxUndersteer, (speedMag / spec.maxSpeed) * maxUndersteer);

    this.heading -=
      steerInput *
      spec.turnRate *
      speedFactor *
      handbrakeYawBoost *
      highSpeedSteerDamp *
      forwardSign *
      dt;

    const nfx = -Math.sin(this.heading);
    const nfz = -Math.cos(this.heading);
    const nrx = Math.cos(this.heading);
    const nrz = -Math.sin(this.heading);

    const surfaceSpeedCap =
      offTrack && !track.isGlbMap
        ? spec.maxSpeed * 0.54
        : this.stage.surface === 'dirt'
          ? spec.maxSpeed * 0.94
          : spec.maxSpeed;

    if (this.input.gas) {
      const accelCurve = 1 - Math.max(0, vForward / surfaceSpeedCap) * 0.52;
      vForward += spec.accel * Math.max(0.2, accelCurve) * dt;
    }

    if (this.input.brake) {
      if (vForward > 1.2) {
        vForward -= spec.accel * 1.55 * dt;
      } else {
        vForward = Math.max(-13, vForward - spec.accel * 0.65 * dt);
      }
    }

    if (this.input.handbrake) {
      vForward *= Math.pow(0.74, dt);
    }

    const rollingDrag = offTrack && !track.isGlbMap ? 0.24 : 0.76;
    if (!this.input.gas && !this.input.brake) {
      vForward *= Math.pow(rollingDrag, dt);
    }
    vForward = Math.max(-14, Math.min(surfaceSpeedCap, vForward));

    const baseGrip =
      this.stage.surface === 'asphalt'
        ? spec.gripAsphalt
        : this.stage.surface === 'mixed'
          ? (spec.gripAsphalt + spec.gripDirt) * 0.5
          : spec.gripDirt;

    let effectiveGrip = baseGrip;
    if (this.input.handbrake) {
      effectiveGrip *= 0.25;
    } else if (offTrack && !track.isGlbMap) {
      effectiveGrip *= 0.52;
    } else if (Math.abs(steerInput) > 0 && speedMag > 16) {
      effectiveGrip *= spec.driftFactor;
    }

    vRight *= Math.exp(-effectiveGrip * dt);

    this.vx = nfx * vForward + nrx * vRight;
    this.vz = nfz * vForward + nrz * vRight;

    this.px += this.vx * dt;
    this.pz += this.vz * dt;

    if (!track.isGlbMap && lateralDist > roadHalf + 22) {
      const sign = Math.sign(nearest.lateral);
      const maxLat = roadHalf + 22;
      this.px = nearest.sample.x + nearest.sample.nx * sign * maxLat;
      this.pz = nearest.sample.z + nearest.sample.nz * sign * maxLat;
      this.vx *= 0.65;
      this.vz *= 0.65;
    }

    const carRadius = 1.05;

    // Rival car gentle contact
    for (const r of this.rivals) {
      const dx = this.px - r.x;
      const dz = this.pz - r.z;
      const dist = Math.hypot(dx, dz);
      const minD = carRadius * 2;
      if (dist < minD && dist > 0.001) {
        const nx = dx / dist;
        const nz = dz / dist;
        const overlap = minD - dist;
        this.px += nx * overlap * 0.7;
        this.pz += nz * overlap * 0.7;
        this.vx += nx * 3.5;
        this.vz += nz * 3.5;
        this.camShake = Math.max(this.camShake, 0.16);
        this.audio.playBump();
      }
    }

    // Hay bales
    for (const bale of track.hayBales) {
      const dx = this.px - bale.x;
      const dz = this.pz - bale.z;
      const dist = Math.hypot(dx, dz);
      const minD = carRadius + bale.radius;
      if (dist < minD && dist > 0.001) {
        const nx = dx / dist;
        const nz = dz / dist;
        const overlap = minD - dist;
        this.px += nx * overlap * 0.3;
        this.pz += nz * overlap * 0.3;
        bale.x -= nx * overlap * 0.7;
        bale.z -= nz * overlap * 0.7;
        if (!bale.knocked) {
          bale.knocked = true;
          this.audio.playBump();
          this.camShake = Math.max(this.camShake, 0.18);
        }
        bale.vx = this.vx * 1.15 - nx * 6;
        bale.vz = this.vz * 1.15 - nz * 6;
        bale.vy = 3.0 + Math.random() * 1.8;
        bale.vrx = (Math.random() - 0.5) * 8;
        bale.vrz = (Math.random() - 0.5) * 8;
        this.vx *= 0.88;
        this.vz *= 0.88;
      }
    }

    // Static colliders
    for (const col of track.staticColliders) {
      const dx = this.px - col.x;
      const dz = this.pz - col.z;
      const dist = Math.hypot(dx, dz);
      const minD = carRadius + col.radius;
      if (dist < minD && dist > 0.001) {
        const nx = dx / dist;
        const nz = dz / dist;
        this.px = col.x + nx * minD;
        this.pz = col.z + nz * minD;
        const vn = this.vx * nx + this.vz * nz;
        if (vn < 0) {
          this.vx -= 1.4 * vn * nx;
          this.vz -= 1.4 * vn * nz;
          this.vx *= 0.65;
          this.vz *= 0.65;
          this.camShake = Math.max(this.camShake, 0.3);
          this.audio.playBump();
        }
      }
    }

    if (track.isGlbMap) {
      const updated = track.findClosestSample(
        this.px,
        this.pz,
        this.lastSampleIdx,
        this.py,
      );
      this.lastSampleIdx = updated.index;
      if (updated.index > this.maxSampleIdx) {
        this.maxSampleIdx = updated.index;
      }

      const limL = Math.max(4.2, updated.sample.halfLeft - 0.72);
      const limR = Math.max(4.2, updated.sample.halfRight - 0.72);
      if (updated.lateral < -limL || updated.lateral > limR) {
        const clampedLat = Math.max(-limL, Math.min(limR, updated.lateral));
        const s = updated.sample;
        this.px = s.x + s.nx * clampedLat;
        this.pz = s.z + s.nz * clampedLat;

        const wallSign = updated.lateral > 0 ? 1 : -1;
        const vn = (this.vx * s.nx + this.vz * s.nz) * wallSign;
        if (vn > 0) {
          this.vx -= s.nx * wallSign * vn * 1.18;
          this.vz -= s.nz * wallSign * vn * 1.18;
          this.vx *= 0.94;
          this.vz *= 0.94;
          if (vn > 3.8 && this.wallBumpCooldown <= 0) {
            this.wallBumpCooldown = 0.22;
            this.camShake = Math.max(this.camShake, Math.min(0.24, vn * 0.02));
            this.audio.playBump();
          }
        }
      }
    }

    const curSample = track.samples[this.lastSampleIdx];
    const groundY =
      track.isGlbMap || !offTrack
        ? curSample.y + track.roadSurfaceOffset
        : track.getHeightAt(this.px, this.pz, this.lastSampleIdx);
    this.py += (groundY - this.py) * Math.min(1, dt * 22);

    if (this.stage.hasWater && this.py < this.stage.waterLevel + 0.2) {
      this.py = this.stage.waterLevel + 0.2;
      this.vx *= 0.92;
      this.vz *= 0.92;
    }

    const align = nfx * curSample.tx + nfz * curSample.tz;
    const targetRoadPitch = Math.asin(
      Math.max(-0.42, Math.min(0.42, align * curSample.ty)),
    );
    this.roadPitch +=
      (targetRoadPitch - this.roadPitch) * Math.min(1, dt * 14);

    carRig.root.position.set(this.px, this.py, this.pz);
    carRig.root.rotation.set(this.roadPitch, this.heading, 0);

    const driftMag = Math.min(
      1,
      Math.abs(vRight) / 10 +
        (this.input.handbrake && speedMag > 6 ? 0.35 : 0),
    );
    if (driftMag > 0.26 && speedMag > 7) {
      this.driftDistance += speedMag * dt;
    }

    const shouldEmitDust =
      (speedMag > 6 && (this.stage.surface === 'dirt' || offTrack)) ||
      (driftMag > 0.26 && speedMag > 8);

    if (shouldEmitDust && Math.random() < 0.45) {
      const rearX = this.px - nfx * 1.1;
      const rearZ = this.pz - nfz * 1.1;
      const side = Math.random() < 0.5 ? -0.55 : 0.55;
      const dustColor = offTrack
        ? this.stage.colors.terrainLow
        : this.stage.surface === 'dirt'
          ? 0xd6b489
          : 0xe2e8f0;

      this.effects.spawnDust(
        rearX + nrx * side,
        this.py,
        rearZ + nrz * side,
        -this.vx * 0.12,
        -this.vz * 0.12,
        dustColor,
        driftMag > 0.3 ? 0.95 : 0.6,
      );

      if (driftMag > 0.26) {
        const skidColor = this.stage.surface === 'dirt' ? 0x6b4a2f : 0x1e1c24;
        this.effects.spawnSkid(
          rearX - nrx * 0.55,
          this.py,
          rearZ - nrz * 0.55,
          this.heading,
          skidColor,
          this.roadPitch,
        );
        this.effects.spawnSkid(
          rearX + nrx * 0.55,
          this.py,
          rearZ + nrz * 0.55,
          this.heading,
          skidColor,
          this.roadPitch,
        );
      }
    }

    return { speed: speedMag, driftMag, offTrack };
  }

  private updateHayBales(dt: number) {
    if (!this.track) return;
    const bales = this.track.hayBales;
    const meshes = this.track.hayBaleMeshes;

    for (let i = 0; i < bales.length; i++) {
      const b = bales[i];
      if (!b.knocked) continue;
      if (Math.hypot(b.vx, b.vz) < 0.05 && Math.abs(b.vy) < 0.05) continue;

      b.vy -= 14 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;
      b.rx += b.vrx * dt;
      b.rz += b.vrz * dt;

      const floorY = this.track.getHeightAt(b.x, b.z) + 0.44;
      if (b.y < floorY) {
        b.y = floorY;
        b.vy = -b.vy * 0.3;
        b.vx *= 0.72;
        b.vz *= 0.72;
      }

      meshes[i].position.set(b.x, b.y, b.z);
      meshes[i].rotation.set(b.rx, 0, b.rz);
    }
  }

  private updateCamera(dt: number, speed: number) {
    const fx = -Math.sin(this.heading);
    const fz = -Math.cos(this.heading);
    const rx = Math.cos(this.heading);
    const rz = -Math.sin(this.heading);
    const speedRatio = Math.min(1, speed / this.carSpec.maxSpeed);
    const slopeY = Math.sin(this.roadPitch);

    if (this.cameraMode === 'firstPerson') {
      const targetFov = 62 + speedRatio * 7;
      if (Math.abs(this.camera.fov - targetFov) > 0.2) {
        this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 8);
        this.camera.updateProjectionMatrix();
      }

      const eyeX = this.px - rx * 0.21 + fx * 0.06;
      const eyeY = this.py + 0.84;
      const eyeZ = this.pz - rz * 0.21 + fz * 0.06;

      if (this.camShake > 0.01) {
        this.camShake *= Math.exp(-9 * dt);
        this.camera.position.set(
          eyeX + (Math.random() - 0.5) * this.camShake * 0.3,
          eyeY + (Math.random() - 0.5) * this.camShake * 0.3,
          eyeZ + (Math.random() - 0.5) * this.camShake * 0.3,
        );
      } else {
        this.camera.position.set(eyeX, eyeY, eyeZ);
      }

      this.camera.lookAt(
        eyeX + fx * 18 - rx * this.steerVisual * 2.2,
        eyeY - 0.25 + slopeY * 18 + this.bodyPitch * 2,
        eyeZ + fz * 18 - rz * this.steerVisual * 2.2,
      );
      return;
    }

    const targetFov = 50 + speedRatio * 5;
    if (Math.abs(this.camera.fov - targetFov) > 0.2) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 8);
      this.camera.updateProjectionMatrix();
    }

    const wrapDiff = (target: number, current: number) => {
      let diff = target - current;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      return diff;
    };

    this.camHeading +=
      wrapDiff(this.heading, this.camHeading) * Math.min(1, dt * 8.2);
    const cfx = -Math.sin(this.camHeading);
    const cfz = -Math.cos(this.camHeading);

    const backDist = 2.4 + speedRatio * 0.25;
    const height = 1.35 + speedRatio * 0.12;

    const targetPos = new THREE.Vector3(
      this.px - cfx * backDist,
      Math.max(this.py - slopeY * backDist + height, this.py + 0.88),
      this.pz - cfz * backDist,
    );
    const targetLook = new THREE.Vector3(
      this.px + cfx * 5.8,
      this.py + 0.68 + slopeY * 5.8,
      this.pz + cfz * 5.8,
    );

    this.camPos.lerp(targetPos, Math.min(1, dt * 10.5));
    this.camLook.lerp(targetLook, Math.min(1, dt * 12));

    if (this.camShake > 0.01) {
      this.camShake *= Math.exp(-8 * dt);
      this.camera.position.set(
        this.camPos.x + (Math.random() - 0.5) * this.camShake,
        this.camPos.y + (Math.random() - 0.5) * this.camShake,
        this.camPos.z + (Math.random() - 0.5) * this.camShake,
      );
    } else {
      this.camera.position.copy(this.camPos);
    }
    this.camera.lookAt(this.camLook);
  }

  private updateSunPosition() {
    this.sunTarget.position.set(this.px, this.py, this.pz);
    this.sunLight.position.set(this.px + 28, this.py + 42, this.pz + 24);
  }

  private finishStage(playerS: number, finishS: number) {
    this.phase = 'finished';
    this.clearInputs();
    this.audio.silenceEngine();
    this.audio.playFinish();

    const standings = this.computeLeaderboard(playerS + 5, finishS);
    const playerEntry = standings.find(e => e.isPlayer)!;
    const isNewBest = this.saveBestTime(this.stage.id, this.raceTime);

    const stats: StageStats = {
      time: this.raceTime,
      position: playerEntry.pos,
      totalCars: standings.length,
      maxSpeedKmh: this.maxSpeedKmh,
      driftDistance: Math.round(this.driftDistance),
    };

    this.onPhaseChange?.('finished', {
      stats,
      bestTime: this.bestTimes[this.stage.id],
      isNewBest,
    });
  }

  public dispose() {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    this.audio.silenceEngine();
    this.renderer.dispose();
  }
}
