export type SurfaceType = 'asphalt' | 'dirt' | 'mixed';

export type CameraMode = 'chase' | 'firstPerson';

export type QualityLevel = 'low' | 'medium';

export type GamePhase = 'menu' | 'countdown' | 'racing' | 'paused' | 'finished';

export type GlbCarId = 'pors' | 'rex' | 'ferrari' | 'mustang' | 'redbull';

export type GlbMapId =
  | 'monaco'
  | 'monte_carlo'
  | 'lake_como'
  | 'laguna_seca'
  | 'letonia';

export type StageId = GlbMapId | 'japan' | 'sardinia' | 'andes';

export interface PackedMapMeta {
  id: GlbMapId;
  totalLength: number;
  sampleCount: number;
  stride?: number;
  // Flattened sextuplets: [x, y, z, halfLeft, halfRight, crossSlope, ...]
  packedSamples: number[];
}

export interface CarSpec {
  id: GlbCarId | 'gt3evo';
  glbKey?: GlbCarId;
  name: string;
  fullTitle: string;
  menuImage: string;
  classTag: string;
  piRating: number;
  subtitle: string;
  primaryColor: number;
  secondaryColor: number;
  accentColor: number;
  maxSpeed: number; // world units/sec
  accel: number;
  turnRate: number;
  gripAsphalt: number;
  gripDirt: number;
  driftFactor: number;
}

export interface StageColors {
  skyTop: number;
  skyBottom: number;
  fog: number;
  sunLight: number;
  hemiSky: number;
  hemiGround: number;
  terrainLow: number;
  terrainHigh: number;
  terrainSlope: number;
  roadSurface: number;
  roadShoulder: number;
  roadLine: number;
  treePrimary: number[];
  treeTrunk: number;
  rock: number;
  bannerPrimary: number;
  bannerSecondary: number;
  water?: number;
  sand?: number;
}

export interface StageDefinition {
  id: StageId;
  glbMapKey?: GlbMapId;
  name: string;
  eventTitle: string;
  country: string;
  subtitle: string;
  surface: SurfaceType;
  surfaceLabel: string;
  difficulty: string;
  roadWidth: number;
  lengthLabel: string;
  goldTime: number;
  silverTime: number;
  bronzeTime: number;
  hasWater: boolean;
  waterLevel: number;
  hasCottages: boolean;
  hasSnowPeaks: boolean;
  dashedCenterLine: boolean;
  cameraFar?: number;
  fogDensityLow?: number;
  fogDensityMed?: number;
  colors: StageColors;
  controlPoints: Array<[number, number, number]>;
}

export interface TrackSample {
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
  nx: number;
  nz: number;
  s: number;
  u: number;
  curvature: number;
  halfLeft: number;
  halfRight: number;
  crossSlope: number;
}

export interface HayBaleCollider {
  index: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  rz: number;
  vrx: number;
  vrz: number;
  radius: number;
  knocked: boolean;
}

export interface StaticCollider {
  x: number;
  z: number;
  radius: number;
}

export interface LeaderboardRow {
  pos: number;
  name: string;
  isPlayer: boolean;
  gapLabel: string;
  u: number;
  color: string;
}

export interface HudUpdatePayload {
  speedKmh: number;
  gear: string;
  rpmNorm: number;
  throttleAmount: number;
  brakeAmount: number;
  steeringNorm: number;
  time: number;
  progress: number;
  sectorIndex: number;
  position: number;
  totalCars: number;
  leaderboard: LeaderboardRow[];
  playerPoint: { x: number; z: number };
  rivalPoints: Array<{ x: number; z: number; color: string }>;
  drifting: boolean;
}

export interface StageStats {
  time: number;
  position: number;
  totalCars: number;
  maxSpeedKmh: number;
  driftDistance: number;
}
