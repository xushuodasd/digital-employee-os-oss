import { meterInfo, voicesForBeat, type Setup } from './music';

type VoiceNode = { oscillator: OscillatorNode; gain: GainNode };
export type AccompanimentPlayer = ReturnType<typeof startAccompaniment>;

export function startAccompaniment(initial: Setup, onBeat: (beat: number, bar: number) => void) {
  const context = new AudioContext();
  const master = context.createGain();
  master.gain.value = 0.65;
  master.connect(context.destination);
  const active = new Set<VoiceNode>();
  const callbacks = new Set<number>();
  let settings = initial;
  let playing = true;
  let ticker: number | undefined;
  let next = 0;
  let beat = 0;
  let bar = 0;

  function detach(voice: VoiceNode) {
    if (!active.delete(voice)) return;
    voice.oscillator.onended = null;
    voice.oscillator.disconnect();
    voice.gain.disconnect();
  }

  function schedule() {
    if (!playing) return;
    const now = context.currentTime;
    if (next < now) next = now + 0.025;
    while (next < now + 0.12) {
      const { beats, seconds } = meterInfo(settings.meter, settings.bpm);
      for (const note of voicesForBeat(settings, beat, bar)) {
        const time = next + note.offset * seconds;
        const end = time + Math.max(0.04, note.length * seconds);
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = note.type;
        oscillator.frequency.value = 440 * 2 ** ((note.note - 69) / 12);
        gain.gain.setValueAtTime(0.001, time);
        gain.gain.exponentialRampToValueAtTime(note.volume, time + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, end);
        oscillator.connect(gain);
        gain.connect(master);
        const voice = { oscillator, gain };
        active.add(voice);
        oscillator.onended = () => detach(voice);
        oscillator.start(time);
        oscillator.stop(end + 0.01);
      }
      const currentBeat = beat;
      const currentBar = bar;
      const callback = window.setTimeout(
        () => {
          callbacks.delete(callback);
          if (playing) onBeat(currentBeat, currentBar);
        },
        (next - now) * 1000,
      );
      callbacks.add(callback);
      beat = (beat + 1) % beats;
      if (beat === 0) bar = (bar + 1) % 4;
      next += seconds;
    }
  }

  function stop() {
    if (!playing) return;
    playing = false;
    window.clearInterval(ticker);
    for (const callback of callbacks) window.clearTimeout(callback);
    callbacks.clear();
    for (const voice of active) detach(voice);
    master.disconnect();
    void context.close().catch(() => undefined);
  }

  const ready = context
    .resume()
    .then(() => {
      if (!playing) return;
      next = context.currentTime + 0.04;
      schedule();
      ticker = window.setInterval(schedule, 25);
    })
    .catch((error: unknown) => {
      stop();
      throw error;
    });

  return {
    ready,
    stop,
    update(current: Setup) {
      if (settings.meter !== current.meter) beat = 0;
      settings = current;
    },
  };
}
