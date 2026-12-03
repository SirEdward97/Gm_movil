export class RallyAudio {
  private ctx: AudioContext | null = null;
  private engineOsc: OscillatorNode | null = null;
  private subOsc: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private skidGain: GainNode | null = null;
  private skidFilter: BiquadFilterNode | null = null;
  private muted = false;
  private started = false;

  public unlock() {
    if (this.started) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      // Engine synth
      const engineFilter = this.ctx.createBiquadFilter();
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 340;

      this.engineGain = this.ctx.createGain();
      this.engineGain.gain.value = 0;

      this.engineOsc = this.ctx.createOscillator();
      this.engineOsc.type = 'sawtooth';
      this.engineOsc.frequency.value = 65;

      this.subOsc = this.ctx.createOscillator();
      this.subOsc.type = 'triangle';
      this.subOsc.frequency.value = 32.5;

      this.engineOsc.connect(engineFilter);
      this.subOsc.connect(engineFilter);
      engineFilter.connect(this.engineGain);
      this.engineGain.connect(this.ctx.destination);

      this.engineOsc.start();
      this.subOsc.start();

      // Tire/gravel skid noise
      const bufSize = this.ctx.sampleRate * 1.5;
      const noiseBuf = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) {
        data[i] = Math.random() * 2 - 1;
      }

      const noiseSrc = this.ctx.createBufferSource();
      noiseSrc.buffer = noiseBuf;
      noiseSrc.loop = true;

      this.skidFilter = this.ctx.createBiquadFilter();
      this.skidFilter.type = 'bandpass';
      this.skidFilter.frequency.value = 1200;
      this.skidFilter.Q.value = 2.0;

      this.skidGain = this.ctx.createGain();
      this.skidGain.gain.value = 0;

      noiseSrc.connect(this.skidFilter);
      this.skidFilter.connect(this.skidGain);
      this.skidGain.connect(this.ctx.destination);
      noiseSrc.start();

      this.started = true;
    } catch {
      // Ignore audio errors on restricted devices
    }
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (muted) {
      this.silenceEngine();
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public silenceEngine() {
    if (!this.ctx || !this.engineGain || !this.skidGain) return;
    const now = this.ctx.currentTime;
    this.engineGain.gain.setTargetAtTime(0, now, 0.05);
    this.skidGain.gain.setTargetAtTime(0, now, 0.05);
  }

  public updateEngine(rpmNorm: number, throttle: boolean, driftIntensity: number, isDirt: boolean) {
    if (!this.ctx || !this.engineOsc || !this.subOsc || !this.engineGain || !this.skidGain || !this.skidFilter) {
      return;
    }
    if (this.muted) {
      this.silenceEngine();
      return;
    }
    const now = this.ctx.currentTime;
    const freq = 52 + rpmNorm * 135;
    this.engineOsc.frequency.setTargetAtTime(freq, now, 0.03);
    this.subOsc.frequency.setTargetAtTime(freq * 0.5, now, 0.03);

    const vol = (throttle ? 0.065 : 0.03) + rpmNorm * 0.035;
    this.engineGain.gain.setTargetAtTime(vol, now, 0.04);

    if (driftIntensity > 0.12) {
      this.skidFilter.frequency.setTargetAtTime(isDirt ? 720 : 1650, now, 0.04);
      this.skidFilter.Q.setTargetAtTime(isDirt ? 0.9 : 3.4, now, 0.04);
      this.skidGain.gain.setTargetAtTime(Math.min(0.08, driftIntensity * 0.075), now, 0.04);
    } else {
      this.skidGain.gain.setTargetAtTime(0, now, 0.06);
    }
  }

  public playTone(freq: number, duration: number, type: OscillatorType = 'sine', volume = 0.09) {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  public playBump() {
    this.playTone(95, 0.14, 'triangle', 0.11);
  }

  public playFinish() {
    this.playTone(523.25, 0.16, 'triangle', 0.09);
    setTimeout(() => this.playTone(659.25, 0.16, 'triangle', 0.09), 110);
    setTimeout(() => this.playTone(783.99, 0.34, 'triangle', 0.11), 220);
  }
}
