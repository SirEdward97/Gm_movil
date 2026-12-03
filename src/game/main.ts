import { RallyGameEngine } from './engine';
import { CAR_SPECS, STAGES } from './stages';
import { BuiltTrack } from './trackBuilder';
import { GamePhase, StageStats } from './types';



const menuVideo = document.getElementById('menu-bg-video') as HTMLVideoElement | null;
if (menuVideo) {
  menuVideo.muted = true;
  menuVideo.play().catch(() => {});
}

function formatTime(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  const whole = Math.floor(rem);
  const ms = Math.floor((rem - whole) * 1000);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

window.addEventListener('DOMContentLoaded', () => {
  const canvasHost = document.getElementById('canvas-host')!;
  const engine = new RallyGameEngine(canvasHost);

  let selectedStage = 0;
  let selectedCar = 0;
  let cachedTrack: BuiltTrack | null = null;

  // Overlays
  const menuOverlay = document.getElementById('menu-overlay')!;
  const hudLayer = document.getElementById('hud-layer')!;
  const mirrorBezel = document.querySelector<HTMLElement>('.gt-mirror-bezel')!;
  const countdownOverlay = document.getElementById('countdown-overlay')!;
  const countdownText = document.getElementById('countdown-text')!;
  const pauseOverlay = document.getElementById('pause-overlay')!;
  const finishOverlay = document.getElementById('finish-overlay')!;

  // Forza Menu Elements
  const menuCarClass = document.getElementById('menu-car-class')!;
  const menuCarPi = document.getElementById('menu-car-pi')!;
  const menuCarTitle = document.getElementById('menu-car-title')!;
  const menuRecordLbl = document.getElementById('menu-record-lbl')!;
  const menuEventBanner = document.getElementById('menu-event-banner')!;
  const mapQuickStrip = document.getElementById('map-quick-strip')!;
  const mapLoadingPill = document.getElementById('map-loading-pill')!;
  const mapLoadingTxt = document.getElementById('map-loading-txt')!;
  const heroStageSub = document.getElementById('hero-stage-sub')!;

  const tileStart = document.getElementById('tile-start')!;
  const tileStage = document.getElementById('tile-stage')!;
  const tileStageVal = document.getElementById('tile-stage-val')!;
  const tileCar = document.getElementById('tile-car')!;
  const tileCarVal = document.getElementById('tile-car-val')!;
  const tileCarImage = document.getElementById(
    'tile-car-img',
  ) as HTMLImageElement;
  const tileGrid = document.getElementById('tile-grid')!;
  const tileGridVal = document.getElementById('tile-grid-val')!;
  const tileOptions = document.getElementById('tile-options')!;
  const tileQualityVal = document.getElementById('tile-quality-val')!;
  const tileCamMenu = document.getElementById('tile-cam-menu')!;
  const tileCamVal = document.getElementById('tile-cam-val')!;

  // GT7 HUD Elements
  const hudPos = document.getElementById('hud-pos')!;
  const hudTime = document.getElementById('hud-time')!;
  const hudSector = document.getElementById('hud-sector')!;
  const hudLeaderboard = document.getElementById('hud-leaderboard')!;
  const minimapCanvas = document.getElementById(
    'minimap-canvas',
  ) as HTMLCanvasElement;
  const minimapCtx = minimapCanvas.getContext('2d')!;

  const hudSpeed = document.getElementById('hud-speed')!;
  const hudGear = document.getElementById('hud-gear')!;
  const hudShiftFill = document.getElementById('hud-shift-fill')!;
  const needleSpeed = document.getElementById('needle-speed')!;
  const needleRpm = document.getElementById('needle-rpm')!;
  const barBrake = document.getElementById('bar-brake')!;
  const barGas = document.getElementById('bar-gas')!;
  const gforceDot = document.getElementById('gforce-dot')!;

  const btnCam = document.getElementById('btn-cam')!;
  const btnReset = document.getElementById('btn-reset')!;
  const btnMute = document.getElementById('btn-mute')!;
  const btnPause = document.getElementById('btn-pause')!;

  // Pause & Finish Elements
  const btnResume = document.getElementById('btn-resume')!;
  const btnRestartPause = document.getElementById('btn-restart-pause')!;
  const btnMenuPause = document.getElementById('btn-menu-pause')!;

  const finishMedal = document.getElementById('finish-medal')!;
  const finishTitle = document.getElementById('finish-title')!;
  const finishPos = document.getElementById('finish-pos')!;
  const finishTime = document.getElementById('finish-time')!;
  const finishBest = document.getElementById('finish-best')!;
  const finishMaxSpeed = document.getElementById('finish-max-speed')!;
  const btnReplay = document.getElementById('btn-replay')!;
  const btnNextStage = document.getElementById('btn-next-stage')!;
  const btnMenuFinish = document.getElementById('btn-menu-finish')!;

  function renderMapQuickStrip() {
    mapQuickStrip.innerHTML = STAGES.map((s, idx) => {
      const isGlb = Boolean(s.glbMapKey);
      const active = idx === selectedStage ? 'active' : '';
      const glbCls = isGlb ? 'glb-chip' : '';
      const shortName = s.glbMapKey
        ? `${s.country} 3D`
        : s.country;
      return `<button type="button" class="map-chip ${glbCls} ${active}" data-stage-idx="${idx}">${shortName}</button>`;
    }).join('');
  }

  mapQuickStrip.addEventListener('click', e => {
    const btn = (e.target as HTMLElement).closest(
      '[data-stage-idx]',
    ) as HTMLElement | null;
    if (!btn) return;
    const idx = Number(btn.getAttribute('data-stage-idx'));
    if (!Number.isNaN(idx) && idx >= 0 && idx < STAGES.length) {
      selectedStage = idx;
      engine.loadStageAndCar(selectedStage, selectedCar);
      syncMenuUi();
    }
  });

  function syncMenuUi() {
    selectedStage = engine.getStageIndex();
    selectedCar = engine.getCarIndex();
    const st = STAGES[selectedStage];
    const car = CAR_SPECS[selectedCar];
    const best = engine.getBestTime(st.id);

    menuCarClass.textContent = car.classTag;
    menuCarPi.textContent = String(car.piRating);
    menuCarTitle.textContent = car.fullTitle;
    menuRecordLbl.textContent =
      best !== undefined ? formatTime(best) : `ORO ${st.goldTime}.00s`;

    menuEventBanner.textContent = st.eventTitle;
    heroStageSub.textContent = `${st.country} · ${st.surfaceLabel} · ${st.lengthLabel}`;
    tileStageVal.textContent = `${st.name} · ${engine.getDifficultyLabel()}`;
    tileCarVal.textContent = car.name;
    if (tileCarImage.getAttribute('src') !== car.menuImage) {
      tileCarImage.src = car.menuImage;
    }
    tileCarImage.alt = `Imagen del auto ${car.name}`;
    tileGridVal.textContent = `POSICIÓN P${engine.getStartingGridPos()} / 6`;
    const isLowQuality = engine.getQuality() === 'low';
    tileQualityVal.textContent = isLowQuality
      ? 'Móvil · hasta 60 FPS'
      : 'Media · hasta 60 FPS';
    mirrorBezel.classList.toggle('hidden', isLowQuality);

    const camLbl =
      engine.getCameraMode() === 'chase' ? 'Trasera' : '1ª Persona';
    const audLbl = engine.isMuted() ? 'Audio OFF' : 'Audio ON';
    tileCamVal.textContent = `${camLbl} · ${audLbl}`;
    btnCam.textContent =
      engine.getCameraMode() === 'chase' ? '🎥 TRASERA' : '🎥 1ª PERS';
    btnMute.textContent = engine.isMuted() ? '🔇' : '🔊';
    renderMapQuickStrip();
  }

  engine.onMapLoadingChange = (loading, stageName) => {
    mapLoadingTxt.textContent = `CARGANDO MAPA 3D · ${stageName.toUpperCase()}...`;
    mapLoadingPill.classList.toggle('hidden', !loading);
  };

  engine.onTrackReady = track => {
    cachedTrack = track;
    syncMenuUi();
  };

  syncMenuUi();

  function drawMinimap(
    playerPt: { x: number; z: number },
    rivalPts: Array<{ x: number; z: number; color: string }>,
  ) {
    if (!cachedTrack) return;
    const w = minimapCanvas.width;
    const h = minimapCanvas.height;
    minimapCtx.clearRect(0, 0, w, h);

    const b = cachedTrack.bounds;
    const spanX = Math.max(1, b.maxX - b.minX);
    const spanZ = Math.max(1, b.maxZ - b.minZ);
    const scale = Math.min((w - 16) / spanX, (h - 16) / spanZ);
    const offX = (w - spanX * scale) * 0.5;
    const offY = (h - spanZ * scale) * 0.5;

    const toMapX = (wx: number) => offX + (wx - b.minX) * scale;
    const toMapY = (wz: number) => offY + (wz - b.minZ) * scale;

    // Outer shadow stroke
    minimapCtx.beginPath();
    const pts = cachedTrack.samples;
    for (let i = 0; i < pts.length; i += 4) {
      const mx = toMapX(pts[i].x);
      const my = toMapY(pts[i].z);
      if (i === 0) minimapCtx.moveTo(mx, my);
      else minimapCtx.lineTo(mx, my);
    }
    if (cachedTrack.isGlbMap) {
      minimapCtx.closePath();
    }
    minimapCtx.strokeStyle = 'rgba(15, 23, 42, 0.75)';
    minimapCtx.lineWidth = 5;
    minimapCtx.lineCap = 'round';
    minimapCtx.lineJoin = 'round';
    minimapCtx.stroke();

    // Main white GT7 minimap track line
    minimapCtx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
    minimapCtx.lineWidth = 2.5;
    minimapCtx.stroke();

    // Rival dots
    for (const r of rivalPts) {
      minimapCtx.beginPath();
      minimapCtx.arc(toMapX(r.x), toMapY(r.z), 2.8, 0, Math.PI * 2);
      minimapCtx.fillStyle = r.color;
      minimapCtx.fill();
    }

    // Player dot (bright glowing cyan/red)
    minimapCtx.beginPath();
    minimapCtx.arc(toMapX(playerPt.x), toMapY(playerPt.z), 4.2, 0, Math.PI * 2);
    minimapCtx.fillStyle = '#f43f5e';
    minimapCtx.fill();
    minimapCtx.lineWidth = 1.5;
    minimapCtx.strokeStyle = '#ffffff';
    minimapCtx.stroke();
  }

  function showPhase(
    phase: GamePhase,
    extra?: {
      countdown?: number;
      stats?: StageStats;
      bestTime?: number;
      isNewBest?: boolean;
    },
  ) {
    menuOverlay.classList.toggle('hidden', phase !== 'menu');
    hudLayer.classList.toggle(
      'hidden',
      phase !== 'racing' && phase !== 'countdown',
    );
    countdownOverlay.classList.toggle('hidden', phase !== 'countdown');
    pauseOverlay.classList.toggle('hidden', phase !== 'paused');
    finishOverlay.classList.toggle('hidden', phase !== 'finished');

    if (phase === 'menu') {
      syncMenuUi();
    }

    if (phase === 'countdown' && extra?.countdown !== undefined) {
      countdownText.textContent = String(extra.countdown);
    }

    if (phase === 'finished' && extra?.stats) {
      const st = engine.getStage();
      const t = extra.stats.time;
      let medal = `P${extra.stats.position} · META`;
      let medalClass = 'medal-finish';
      if (extra.stats.position === 1 && t <= st.goldTime) {
        medal = 'P1 · ORO';
        medalClass = 'medal-gold';
      } else if (extra.stats.position <= 2 || t <= st.silverTime) {
        medal = `P${extra.stats.position} · PLATA`;
        medalClass = 'medal-silver';
      } else if (extra.stats.position <= 3 || t <= st.bronzeTime) {
        medal = `P${extra.stats.position} · BRONCE`;
        medalClass = 'medal-bronze';
      }

      finishMedal.textContent = medal;
      finishMedal.className = `finish-medal ${medalClass}`;
      finishTitle.textContent = extra.isNewBest
        ? '¡Nuevo Récord de Circuito!'
        : `${st.country} · ${st.name}`;
      finishPos.textContent = `P${extra.stats.position} / ${extra.stats.totalCars}`;
      finishTime.textContent = formatTime(t);
      finishBest.textContent =
        extra.bestTime !== undefined
          ? formatTime(extra.bestTime)
          : formatTime(t);
      finishMaxSpeed.textContent = `${extra.stats.maxSpeedKmh} KM/H`;
    }
  }

  engine.onPhaseChange = showPhase;

  engine.onHudUpdate = data => {
    hudPos.textContent = String(data.position);
    hudTime.textContent = formatTime(data.time);
    hudSector.textContent = `${data.sectorIndex + 1}/7`;

    hudSpeed.textContent = String(data.speedKmh);
    hudGear.textContent = data.gear;

    // Analog dials (-118 deg to +118 deg)
    const spdAngle = -118 + Math.min(1, data.speedKmh / 300) * 236;
    const rpmAngle = -118 + Math.min(1, data.rpmNorm) * 236;
    needleSpeed.setAttribute('transform', `rotate(${spdAngle.toFixed(1)} 60 64)`);
    needleRpm.setAttribute('transform', `rotate(${rpmAngle.toFixed(1)} 60 64)`);

    hudShiftFill.style.width = `${Math.round(data.rpmNorm * 100)}%`;
    barBrake.style.height = `${Math.round(data.brakeAmount * 100)}%`;
    barGas.style.height = `${Math.round(data.throttleAmount * 100)}%`;
    gforceDot.style.left = `${50 + data.steeringNorm * 34}%`;

    // Render Leaderboard Rows (GT7 left table)
    hudLeaderboard.innerHTML = data.leaderboard
      .map(
        row => `
        <div class="lb-row ${row.isPlayer ? 'player-row' : ''}">
          <div class="lb-left">
            <span class="lb-pos">${row.pos}</span>
            <span class="lb-dot" style="background:${row.color}"></span>
            <span class="lb-name">${row.name}</span>
          </div>
          <span class="lb-gap">${row.gapLabel}</span>
        </div>
      `,
      )
      .join('');

    drawMinimap(data.playerPoint, data.rivalPoints);
  };

  // --- FORZA MENU TILE ACTIONS ---
  tileStart.addEventListener('click', () => engine.startRace());

  tileStage.addEventListener('click', () => {
    selectedStage = (selectedStage + 1) % STAGES.length;
    if (selectedStage === 0) {
      engine.cycleDifficulty();
    }
    engine.loadStageAndCar(selectedStage, selectedCar);
    syncMenuUi();
  });

  tileCar.addEventListener('click', () => {
    selectedCar = (selectedCar + 1) % CAR_SPECS.length;
    engine.loadStageAndCar(selectedStage, selectedCar);
    syncMenuUi();
  });

  tileGrid.addEventListener('click', () => {
    engine.cycleStartingGrid();
    syncMenuUi();
  });

  tileOptions.addEventListener('click', () => {
    engine.toggleQuality();
    syncMenuUi();
  });

  tileCamMenu.addEventListener('click', () => {
    engine.toggleCamera();
    syncMenuUi();
  });

  // --- MULTI-TOUCH CONTROLS ---
  const bindHoldButton = (
    el: HTMLElement,
    key: 'left' | 'right' | 'gas' | 'brake' | 'handbrake',
  ) => {
    const activePointers = new Set<number>();
    const updateState = () => {
      const pressed = activePointers.size > 0;
      el.classList.toggle('pressed', pressed);
      engine.setInput(key, pressed);
    };
    el.addEventListener('pointerdown', e => {
      e.preventDefault();
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      activePointers.add(e.pointerId);
      updateState();
    });
    const release = (e: PointerEvent) => {
      activePointers.delete(e.pointerId);
      updateState();
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', release);
  };

  const steerZone = document.getElementById('steer-zone')!;
  const btnLeft = document.getElementById('btn-left')!;
  const btnRight = document.getElementById('btn-right')!;
  const steerPointers = new Map<number, 'left' | 'right'>();

  const syncSteer = () => {
    let left = false;
    let right = false;
    for (const dir of steerPointers.values()) {
      if (dir === 'left') left = true;
      if (dir === 'right') right = true;
    }
    btnLeft.classList.toggle('pressed', left);
    btnRight.classList.toggle('pressed', right);
    engine.setInput('left', left);
    engine.setInput('right', right);
  };

  const classifySteer = (clientX: number): 'left' | 'right' => {
    const rect = steerZone.getBoundingClientRect();
    return clientX < rect.left + rect.width * 0.5 ? 'left' : 'right';
  };

  steerZone.addEventListener('pointerdown', e => {
    e.preventDefault();
    try {
      steerZone.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    steerPointers.set(e.pointerId, classifySteer(e.clientX));
    syncSteer();
  });

  steerZone.addEventListener('pointermove', e => {
    if (!steerPointers.has(e.pointerId)) return;
    steerPointers.set(e.pointerId, classifySteer(e.clientX));
    syncSteer();
  });

  const endSteer = (e: PointerEvent) => {
    if (steerPointers.delete(e.pointerId)) syncSteer();
  };
  steerZone.addEventListener('pointerup', endSteer);
  steerZone.addEventListener('pointercancel', endSteer);
  steerZone.addEventListener('lostpointercapture', endSteer);

  bindHoldButton(document.getElementById('btn-gas')!, 'gas');
  bindHoldButton(document.getElementById('btn-brake')!, 'brake');
  bindHoldButton(document.getElementById('btn-handbrake')!, 'handbrake');

  // Keyboard support
  const keyMap: Record<
    string,
    'left' | 'right' | 'gas' | 'brake' | 'handbrake'
  > = {
    ArrowLeft: 'left',
    KeyA: 'left',
    ArrowRight: 'right',
    KeyD: 'right',
    ArrowUp: 'gas',
    KeyW: 'gas',
    ArrowDown: 'brake',
    KeyS: 'brake',
    Space: 'handbrake',
  };

  window.addEventListener('keydown', e => {
    const k = keyMap[e.code];
    if (k) {
      e.preventDefault();
      engine.setInput(k, true);
    } else if (e.code === 'KeyC') {
      const mode = engine.toggleCamera();
      btnCam.textContent = mode === 'chase' ? '🎥 TRASERA' : '🎥 1ª PERS';
    } else if (e.code === 'KeyR') {
      engine.resetToTrack();
    }
  });

  window.addEventListener('keyup', e => {
    const k = keyMap[e.code];
    if (k) engine.setInput(k, false);
  });

  // In-Game & Modal Buttons
  btnPause.addEventListener('click', () => engine.pauseRace());
  btnResume.addEventListener('click', () => engine.resumeRace());
  btnRestartPause.addEventListener('click', () => engine.startRace());
  btnMenuPause.addEventListener('click', () => engine.goToMenu());

  btnReplay.addEventListener('click', () => engine.startRace());
  btnNextStage.addEventListener('click', () => {
    selectedStage = (selectedStage + 1) % STAGES.length;
    engine.loadStageAndCar(selectedStage, selectedCar);
    engine.startRace();
  });
  btnMenuFinish.addEventListener('click', () => engine.goToMenu());

  btnCam.addEventListener('click', () => {
    const mode = engine.toggleCamera();
    btnCam.textContent = mode === 'chase' ? '🎥 TRASERA' : '🎥 1ª PERS';
  });

  btnReset.addEventListener('click', () => engine.resetToTrack());
  btnMute.addEventListener('click', () => {
    const muted = engine.toggleMute();
    btnMute.textContent = muted ? '🔇' : '🔊';
    syncMenuUi();
  });
});
