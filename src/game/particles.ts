import * as THREE from 'three';

interface DustParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  startScale: number;
  endScale: number;
  color: THREE.Color;
}

export class EffectsManager {
  public group = new THREE.Group();

  private dustInst: THREE.InstancedMesh;
  private dustPool: DustParticle[] = [];
  private dustCursor = 0;
  private readonly maxDust = 72;

  private skidInst: THREE.InstancedMesh;
  private skidCursor = 0;
  private readonly maxSkids = 160;

  private dummy = new THREE.Object3D();

  constructor() {
    // Low-poly stylized dust/smoke puffs (mobile lightweight!)
    const dustGeo = new THREE.IcosahedronGeometry(0.32, 0);
    const dustMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.58,
      flatShading: true,
    });
    this.dustInst = new THREE.InstancedMesh(dustGeo, dustMat, this.maxDust);
    this.dustInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.dustInst.frustumCulled = false;

    for (let i = 0; i < this.maxDust; i++) {
      this.dustPool.push({
        active: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 0.8,
        startScale: 0.4,
        endScale: 1.5,
        color: new THREE.Color(0xe6d4be),
      });
      this.dummy.position.set(0, -999, 0);
      this.dummy.scale.set(0.001, 0.001, 0.001);
      this.dummy.updateMatrix();
      this.dustInst.setMatrixAt(i, this.dummy.matrix);
      this.dustInst.setColorAt(i, new THREE.Color(0xe6d4be));
    }
    this.group.add(this.dustInst);

    // Skid marks pool
    const skidGeo = new THREE.PlaneGeometry(0.32, 0.85);
    skidGeo.rotateX(-Math.PI / 2);
    const skidMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.skidInst = new THREE.InstancedMesh(skidGeo, skidMat, this.maxSkids);
    this.skidInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.skidInst.frustumCulled = false;

    for (let i = 0; i < this.maxSkids; i++) {
      this.dummy.position.set(0, -999, 0);
      this.dummy.scale.set(0.001, 0.001, 0.001);
      this.dummy.updateMatrix();
      this.skidInst.setMatrixAt(i, this.dummy.matrix);
      this.skidInst.setColorAt(i, new THREE.Color(0x1f1d22));
    }
    this.group.add(this.skidInst);
  }

  public clear() {
    for (let i = 0; i < this.maxDust; i++) {
      this.dustPool[i].active = false;
      this.dummy.position.set(0, -999, 0);
      this.dummy.scale.set(0.001, 0.001, 0.001);
      this.dummy.updateMatrix();
      this.dustInst.setMatrixAt(i, this.dummy.matrix);
    }
    this.dustInst.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < this.maxSkids; i++) {
      this.dummy.position.set(0, -999, 0);
      this.dummy.scale.set(0.001, 0.001, 0.001);
      this.dummy.updateMatrix();
      this.skidInst.setMatrixAt(i, this.dummy.matrix);
    }
    this.skidInst.instanceMatrix.needsUpdate = true;
  }

  public spawnDust(
    x: number,
    y: number,
    z: number,
    vx: number,
    vz: number,
    colorHex: number,
    intensity = 1,
  ) {
    const p = this.dustPool[this.dustCursor];
    this.dustCursor = (this.dustCursor + 1) % this.maxDust;

    p.active = true;
    p.x = x + (Math.random() - 0.5) * 0.35;
    p.y = y + 0.25 + Math.random() * 0.15;
    p.z = z + (Math.random() - 0.5) * 0.35;
    p.vx = vx * 0.2 + (Math.random() - 0.5) * 1.6;
    p.vy = 0.8 + Math.random() * 1.1 * intensity;
    p.vz = vz * 0.2 + (Math.random() - 0.5) * 1.6;
    p.age = 0;
    p.life = 0.55 + Math.random() * 0.45;
    p.startScale = 0.42 * intensity;
    p.endScale = (1.35 + Math.random() * 0.7) * intensity;
    p.color.setHex(colorHex);
    this.dustInst.setColorAt(
      (this.dustCursor - 1 + this.maxDust) % this.maxDust,
      p.color,
    );
    if (this.dustInst.instanceColor) {
      this.dustInst.instanceColor.needsUpdate = true;
    }
  }

  public spawnSkid(
    x: number,
    y: number,
    z: number,
    heading: number,
    colorHex: number,
    pitch = 0,
  ) {
    const idx = this.skidCursor;
    this.skidCursor = (this.skidCursor + 1) % this.maxSkids;
    this.dummy.position.set(x, y + 0.015, z);
    this.dummy.rotation.order = 'YXZ';
    this.dummy.rotation.set(pitch, heading, 0);
    this.dummy.scale.set(1, 1, 1);
    this.dummy.updateMatrix();
    this.skidInst.setMatrixAt(idx, this.dummy.matrix);
    this.skidInst.setColorAt(idx, new THREE.Color(colorHex));
    this.skidInst.instanceMatrix.needsUpdate = true;
    if (this.skidInst.instanceColor) {
      this.skidInst.instanceColor.needsUpdate = true;
    }
  }

  public update(dt: number) {
    let dirty = false;
    for (let i = 0; i < this.maxDust; i++) {
      const p = this.dustPool[i];
      if (!p.active) continue;
      dirty = true;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        this.dummy.position.set(0, -999, 0);
        this.dummy.scale.set(0.001, 0.001, 0.001);
        this.dummy.updateMatrix();
        this.dustInst.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      const t = p.age / p.life;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vy *= 0.96;

      // Grow quickly then shrink out smoothly
      const scale =
        t < 0.3
          ? p.startScale + (p.endScale - p.startScale) * (t / 0.3)
          : p.endScale * (1 - (t - 0.3) / 0.7);

      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(p.age * 1.4, p.age * 1.1, 0);
      this.dummy.scale.setScalar(Math.max(0.01, scale));
      this.dummy.updateMatrix();
      this.dustInst.setMatrixAt(i, this.dummy.matrix);
    }

    if (dirty) {
      this.dustInst.instanceMatrix.needsUpdate = true;
    }
  }
}
