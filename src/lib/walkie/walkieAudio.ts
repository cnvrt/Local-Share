import { getAndroidBridge } from '@/lib/networking/androidBridge';

const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 2048; // ~128 ms per PCM frame

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToInt16(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

function downsampleTo16kInt16(input: Float32Array, inputRate: number): Int16Array {
  if (inputRate === TARGET_SAMPLE_RATE) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  const ratio = inputRate / TARGET_SAMPLE_RATE;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIdx = Math.min(input.length - 1, Math.floor(i * ratio));
    const s = Math.max(-1, Math.min(1, input[srcIdx]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export class WalkieAudioEngine {
  private ctx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private nextPlayTime = 0;
  private usingAndroidBridge = false;
  private pcmBuffer: number[] = [];

  public async unlockAudio(): Promise<void> {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
  }

  public playRogerBeep(kind: 'start' | 'end'): void {
    if (!this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';

      if (kind === 'start') {
        osc.frequency.setValueAtTime(780, now);
        osc.frequency.exponentialRampToValueAtTime(1180, now + 0.065);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.095);
      } else {
        osc.frequency.setValueAtTime(1240, now);
        osc.frequency.setValueAtTime(920, now + 0.06);
        gain.gain.setValueAtTime(0.09, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + 0.15);
      }
    } catch {
      // ignore beep errors
    }
  }

  public async startTransmitting(
    onChunk: (pcmBase64: string, level: number) => void
  ): Promise<void> {
    await this.unlockAudio();

    const android = getAndroidBridge();
    if (android) {
      if (!android.hasMicPermission()) {
        android.requestMicPermission();
        throw new Error('ANDROID_MIC_PERMISSION_REQUESTED');
      }
      window.__onAndroidMicChunk = (pcmBase64: string, level: number) => {
        onChunk(pcmBase64, level);
      };
      const started = android.startMicCapture();
      if (!started) {
        throw new Error('Unable to start Android native microphone capture.');
      }
      this.usingAndroidBridge = true;
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia
    ) {
      throw new Error('NEEDS_HTTPS_OR_APP');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });

    if (!this.ctx) await this.unlockAudio();
    const ctx = this.ctx!;
    this.micStream = stream;
    this.micSource = ctx.createMediaStreamSource(stream);
    this.processor = ctx.createScriptProcessor(4096, 1, 1);
    this.silentGain = ctx.createGain();
    this.silentGain.gain.value = 0;
    this.pcmBuffer = [];

    this.processor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const downsampled = downsampleTo16kInt16(input, ctx.sampleRate);
      for (let i = 0; i < downsampled.length; i++) {
        this.pcmBuffer.push(downsampled[i]);
      }

      while (this.pcmBuffer.length >= CHUNK_SAMPLES) {
        const frame = new Int16Array(this.pcmBuffer.splice(0, CHUNK_SAMPLES));
        let sumSq = 0;
        for (let i = 0; i < frame.length; i++) {
          const norm = frame[i] / 32768;
          sumSq += norm * norm;
        }
        const rms = Math.min(1, Math.sqrt(sumSq / frame.length) * 3.5);
        const bytes = new Uint8Array(frame.buffer);
        onChunk(uint8ToBase64(bytes), rms);
      }
    };

    this.micSource.connect(this.processor);
    this.processor.connect(this.silentGain);
    this.silentGain.connect(ctx.destination);
  }

  public stopTransmitting(): void {
    if (this.usingAndroidBridge) {
      getAndroidBridge()?.stopMicCapture();
      window.__onAndroidMicChunk = undefined;
      this.usingAndroidBridge = false;
    }

    try {
      this.processor?.disconnect();
      this.micSource?.disconnect();
      this.silentGain?.disconnect();
    } catch {
      // ignore
    }
    this.processor = null;
    this.micSource = null;
    this.silentGain = null;
    this.pcmBuffer = [];

    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }
  }

  public playIncomingChunk(pcmBase64: string, sampleRate = TARGET_SAMPLE_RATE): number {
    if (!this.ctx) {
      // Best-effort lazy init
      try {
        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        this.ctx = new Ctx();
      } catch {
        return 0;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    const int16 = base64ToInt16(pcmBase64);
    const float32 = new Float32Array(int16.length);
    let sumSq = 0;
    for (let i = 0; i < int16.length; i++) {
      const f = int16[i] / 32768;
      float32[i] = f;
      sumSq += f * f;
    }

    const buffer = this.ctx.createBuffer(1, float32.length, sampleRate);
    buffer.copyToChannel(float32, 0);

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.ctx.destination);

    const now = this.ctx.currentTime;
    if (this.nextPlayTime < now || this.nextPlayTime > now + 0.6) {
      this.nextPlayTime = now + 0.04;
    }
    source.start(this.nextPlayTime);
    this.nextPlayTime += buffer.duration;

    return Math.min(1, Math.sqrt(sumSq / float32.length) * 3.5);
  }
}

export const walkieAudioEngine = new WalkieAudioEngine();
