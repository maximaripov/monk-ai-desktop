// Talk, as on the phone (2026-12-22): your words show at the top while you speak, and the reply is spoken a sentence at
// a time while it is still being written.
import { newest, speakParts } from './logic.js';

const { invoke } = window.__TAURI__.core;
const english = () => /^en\b/i.test(navigator.language || 'en');

// Speaks a reply as it grows. feed() takes the text so far; done() the whole of it, and resolves when all has played.
export async function speaker(onStart = () => {}) {
  // Monk's voice is American English; other languages, or no voice file, use the computer's own.
  const monk = english() && (await invoke('voice_state').then((s) => s.voice, () => false));
  let taken = 0;
  let stopped = false;
  let making = Promise.resolve();
  let playing = Promise.resolve();
  let cut = () => {};
  const system = (words) =>
    new Promise((r) => {
      const u = new SpeechSynthesisUtterance(words);
      u.onend = u.onerror = r;
      cut = () => { speechSynthesis.cancel(); r(); };
      speechSynthesis.speak(u);
    });
  const play = async (words, made) => {
    const bytes = await made;
    if (stopped) return;
    onStart();
    if (!bytes) return system(words);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    await new Promise((r) => {
      const a = new Audio(url);
      a.onended = a.onerror = r;
      cut = () => { a.pause(); r(); };
      a.play().catch(r);
    });
    URL.revokeObjectURL(url);
  };
  const take = (text, done) => {
    for (const words of speakParts(text, done).slice(taken)) {
      if (stopped) return;
      taken++;
      // The next sentence is made while one plays, one at a time.
      const made = monk ? making.then(() => (stopped ? null : invoke('speak', { text: words, sid: Number(localStorage.getItem('monk.voice') ?? 6) }).catch(() => null))) : Promise.resolve(null);
      making = made;
      playing = playing.then(() => play(words, made));
    }
  };
  return {
    feed: (text) => take(text, false),
    done: (text) => {
      take(text, true);
      return playing;
    },
    stop: () => {
      stopped = true;
      cut();
    },
  };
}

// The capsule under the header: eight bars that move with the voice, then the words. White words are settled; grey
// ones may still change.
const SHAPE = [0.35, 0.6, 0.85, 1, 0.7, 0.95, 0.65, 0.4];
export function caption(box) {
  const bars = box.querySelector('.bars8');
  const words = box.querySelector('p');
  bars.innerHTML = SHAPE.map(() => '<i></i>').join('');
  return {
    show() {
      words.textContent = 'Listening…';
      this.level(0);
      box.classList.remove('hidden');
    },
    words(w) {
      const { sure, maybe } = newest(w);
      words.textContent = sure;
      const grey = document.createElement('span');
      grey.textContent = `${sure && maybe ? ' ' : ''}${maybe}`;
      words.append(grey);
      this.full = `${w.sure} ${w.maybe}`.trim();
      box.setAttribute('aria-label', `Heard: ${this.full}`);
    },
    // 0 to 1.
    level(x) {
      [...bars.children].forEach((b, i) => (b.style.transform = `scaleY(${0.15 + x * 0.85 * SHAPE[i]})`));
    },
    hide: () => box.classList.add('hidden'),
  };
}
