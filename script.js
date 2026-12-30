(() => {
  'use strict';

  const doc = document.documentElement;
  const body = document.body;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));

  /* ---------------------------------------------------------
     Main song + quiet generated fallback. The supplied MP3 plays
     first; the small ambient piece only runs if the file cannot load.
     --------------------------------------------------------- */

  class AmbientMusic {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.dry = null;
      this.wet = null;
      this.playing = false;
      this.timer = null;
      this.nextStepTime = 0;
      this.stepIndex = 0;
      this.bpm = 66;
      this.stepDuration = 60 / this.bpm / 2;
      this.chords = [
        [53, 57, 60, 64], // Fmaj7
        [45, 52, 55, 60, 64], // Am7
        [50, 57, 60, 65], // Dm7
        [46, 53, 57, 62], // Bbmaj7
        [53, 57, 60, 64], // Fmaj7
        [48, 55, 57, 62], // C6/9
        [50, 53, 57, 60], // Dm9
        [46, 53, 58, 62] // Bbadd9
      ];
      this.melodies = [
        [72, 69, 67, 64],
        [64, 67, 69, 72],
        [74, 72, 69, 65],
        [62, 65, 69, 67],
        [72, 76, 74, 72],
        [67, 69, 72, 74],
        [72, 69, 65, 62],
        [65, 69, 72, 69]
      ];
      this.arpPattern = [0, 1, 2, 3, 2, 1, 3, 2];
      this.suspendTimer = null;
    }

    noteToHz(midi) {
      return 440 * Math.pow(2, (midi - 69) / 12);
    }

    init() {
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) return false;

      this.ctx = new AudioCtor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.0001;
      this.master.connect(this.ctx.destination);

      // A soft room made from a generated decaying-noise impulse.
      const length = Math.floor(this.ctx.sampleRate * 2.15);
      const impulse = this.ctx.createBuffer(2, length, this.ctx.sampleRate);
      for (let channel = 0; channel < 2; channel += 1) {
        const data = impulse.getChannelData(channel);
        for (let i = 0; i < length; i += 1) {
          const decay = Math.pow(1 - i / length, 2.35);
          data[i] = (Math.random() * 2 - 1) * decay;
        }
      }

      const reverb = this.ctx.createConvolver();
      reverb.buffer = impulse;

      this.dry = this.ctx.createGain();
      this.dry.gain.value = 0.88;
      this.dry.connect(this.master);

      this.wet = this.ctx.createGain();
      this.wet.gain.value = 0.27;
      this.wet.connect(reverb);
      reverb.connect(this.master);

      return true;
    }

    async start() {
      if (this.playing) return true;
      if (!this.ctx && !this.init()) return false;

      try {
        await this.ctx.resume();
      } catch (error) {
        return false;
      }

      this.playing = true;
      window.clearTimeout(this.suspendTimer);

      const now = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setValueAtTime(Math.max(0.0001, this.master.gain.value), now);
      this.master.gain.exponentialRampToValueAtTime(0.68, now + 2.2);

      this.nextStepTime = now + 0.1;
      this.stepIndex = 0;
      window.clearInterval(this.timer);
      this.timer = window.setInterval(() => this.tick(), 75);
      this.tick();
      return true;
    }

    pause() {
      if (!this.playing || !this.ctx) return;
      this.playing = false;
      window.clearInterval(this.timer);
      this.timer = null;

      const now = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setValueAtTime(Math.max(0.0001, this.master.gain.value), now);
      this.master.gain.exponentialRampToValueAtTime(0.0001, now + 0.55);

      window.clearTimeout(this.suspendTimer);
      this.suspendTimer = window.setTimeout(() => {
        if (!this.playing && this.ctx && this.ctx.state === 'running') {
          this.ctx.suspend().catch(() => {});
        }
      }, 700);
    }

    async toggle() {
      if (this.playing) {
        this.pause();
        return false;
      }
      return this.start();
    }

    tick() {
      if (!this.playing || !this.ctx || this.ctx.state !== 'running') return;

      // If timers were throttled by a background tab, resume cleanly from now.
      if (this.nextStepTime < this.ctx.currentTime - 0.35) {
        this.nextStepTime = this.ctx.currentTime + 0.08;
      }

      while (this.nextStepTime < this.ctx.currentTime + 0.28) {
        this.scheduleStep(this.stepIndex, this.nextStepTime);
        this.stepIndex = (this.stepIndex + 1) % 64;
        this.nextStepTime += this.stepDuration;
      }
    }

    scheduleStep(stepIndex, time) {
      const bar = Math.floor(stepIndex / 8);
      const pos = stepIndex % 8;
      const chord = this.chords[bar];

      if (pos === 0) {
        this.scheduleNote(this.noteToHz(chord[0] - 12), time, 3.8, 0.052, 'bass');
        chord.forEach((midi, index) => {
          this.scheduleNote(this.noteToHz(midi), time + index * 0.028, 4.3, 0.024, 'pad');
        });
      }

      const arpMidi = chord[this.arpPattern[pos]] + 12;
      this.scheduleNote(
        this.noteToHz(arpMidi),
        time,
        1.22,
        pos % 2 === 0 ? 0.064 : 0.048,
        'soft'
      );

      if (pos % 2 === 0) {
        const melodyMidi = this.melodies[bar][pos / 2];
        this.scheduleNote(this.noteToHz(melodyMidi), time + 0.025, 1.85, 0.076, 'bell');
      }
    }

    scheduleNote(frequency, startTime, duration, volume, voice) {
      const ctx = this.ctx;
      const fundamental = ctx.createOscillator();
      const gain = ctx.createGain();
      const filter = ctx.createBiquadFilter();

      fundamental.type = 'sine';
      fundamental.frequency.setValueAtTime(frequency, startTime);

      filter.type = 'lowpass';
      filter.Q.value = 0.35;
      filter.frequency.setValueAtTime(voice === 'pad' ? 1150 : 2450, startTime);
      filter.frequency.exponentialRampToValueAtTime(voice === 'pad' ? 560 : 880, startTime + duration);

      const attack = voice === 'pad' ? 0.55 : 0.022;
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume), startTime + attack);

      if (voice === 'pad') {
        gain.gain.setValueAtTime(Math.max(0.0002, volume), startTime + duration * 0.48);
      } else {
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume * 0.48), startTime + Math.min(0.42, duration * 0.38));
      }
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      fundamental.connect(gain);

      // A quiet octave partial gives the notes a soft felt-piano glow.
      let harmonic = null;
      let harmonicGain = null;
      if (voice === 'soft' || voice === 'bell') {
        harmonic = ctx.createOscillator();
        harmonicGain = ctx.createGain();
        harmonic.type = 'triangle';
        harmonic.frequency.setValueAtTime(frequency * 2.002, startTime);
        harmonicGain.gain.setValueAtTime(voice === 'bell' ? 0.16 : 0.09, startTime);
        harmonicGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration * 0.72);
        harmonic.connect(harmonicGain);
        harmonicGain.connect(gain);
      }

      gain.connect(filter);
      filter.connect(this.dry);
      filter.connect(this.wet);

      fundamental.start(startTime);
      fundamental.stop(startTime + duration + 0.08);
      if (harmonic) {
        harmonic.start(startTime);
        harmonic.stop(startTime + duration + 0.08);
      }
    }
  }

  class LetterMusic {
    constructor(audio) {
      this.audio = audio || null;
      this.ambient = new AmbientMusic();
      this.mode = this.audio && this.audio.getAttribute('src') ? 'song' : 'ambient';
      this.songAvailable = this.mode === 'song';
      this.playing = false;
      this.starting = null;

      if (this.audio) {
        this.audio.volume = 0.68;
        this.audio.loop = true;
        this.audio.addEventListener('error', () => this.handleSongError());
      }
    }

    notifyChange() {
      if (typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
        window.dispatchEvent(new Event('lettermusicchange'));
      }
    }

    handleSongError() {
      if (!this.songAvailable && this.mode === 'ambient') return;
      this.songAvailable = false;
      if (this.mode === 'song') {
        this.playing = false;
        this.mode = 'ambient';
      }
      this.notifyChange();
    }

    async start() {
      if (this.playing) return true;
      if (this.starting) return this.starting;
      this.starting = this.begin().finally(() => {
        this.starting = null;
      });
      return this.starting;
    }

    async begin() {
      if (this.songAvailable && this.audio) {
        try {
          this.audio.volume = 0.68;
          await this.audio.play();
          this.mode = 'song';
          this.playing = true;
          return true;
        } catch (error) {
          // A blocked autoplay should wait for the next tap instead of switching songs.
          if (error && error.name === 'NotAllowedError') return false;
          this.songAvailable = false;
        }
      }

      const started = await this.ambient.start();
      if (started) {
        this.mode = 'ambient';
        this.playing = true;
      }
      return started;
    }

    pause() {
      if (!this.playing) return;
      if (this.mode === 'song' && this.audio) this.audio.pause();
      else this.ambient.pause();
      this.playing = false;
    }

    async toggle() {
      if (this.playing) {
        this.pause();
        return false;
      }
      return this.start();
    }

    handleVisibility(hidden) {
      // The real song keeps playing naturally if the reader switches tabs.
      if (this.mode === 'song') return;
      const ctx = this.ambient.ctx;
      if (!ctx) return;
      if (hidden && this.playing && ctx.state === 'running') ctx.suspend().catch(() => {});
      else if (!hidden && this.playing && ctx.state === 'suspended') ctx.resume().catch(() => {});
    }
  }

  const music = new LetterMusic($('#songPlayer'));
  const musicToggle = $('#musicToggle');
  const musicTitle = $('#musicTitle');
  const musicState = $('#musicState');

  function updateMusicUI() {
    const playing = music.playing;
    const isSong = music.mode === 'song' && music.songAvailable;
    musicToggle.classList.toggle('is-playing', playing);
    musicToggle.setAttribute('aria-pressed', String(playing));
    if (isSong) {
      musicTitle.textContent = '夏夜最后的烟火';
      musicState.textContent = playing ? '颜人中 · 播放中' : '颜人中 · 原版伴奏';
      musicToggle.setAttribute('aria-label', `${playing ? '暂停' : '播放'}背景音乐：夏夜最后的烟火，颜人中`);
    } else {
      musicTitle.textContent = '旧唱片';
      musicState.textContent = playing ? '正在播放' : '轻触播放';
      musicToggle.setAttribute('aria-label', playing ? '暂停背景音乐' : '播放背景音乐');
    }
  }

  musicToggle.addEventListener('click', async () => {
    const wasPlaying = music.playing;
    const started = await music.toggle();
    updateMusicUI();
    if (!wasPlaying && started === false) {
      showToast('当前浏览器无法播放音乐，不影响继续读信。');
    }
  });

  window.addEventListener('lettermusicchange', updateMusicUI);

  document.addEventListener('visibilitychange', () => {
    music.handleVisibility(document.hidden);
  });

  /* ---------------------------------------------------------
     Toast + petals
     --------------------------------------------------------- */

  const toast = $('#toast');
  let toastTimer = null;

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 2600);
  }

  const petalField = $('#petalField');
  const petalColors = ['#e8b3b7', '#f1c9c3', '#d895a0', '#f5d8ce', '#efd9bf', '#f7e3db'];

  function releasePetals(count = 22) {
    if (reduceMotion || !petalField) return;
    for (let i = 0; i < count; i += 1) {
      const petal = document.createElement('i');
      petal.className = 'petal';
      petal.style.setProperty('--x', `${Math.random() * 100}%`);
      petal.style.setProperty('--size', `${8 + Math.random() * 11}px`);
      petal.style.setProperty('--drift', `${(Math.random() - 0.5) * 300}px`);
      petal.style.setProperty('--spin', `${320 + Math.random() * 760}deg`);
      petal.style.setProperty('--duration', `${5.8 + Math.random() * 4.3}s`);
      petal.style.setProperty('--delay', `${Math.random() * 0.95}s`);
      petal.style.setProperty('--opacity', `${0.48 + Math.random() * 0.34}`);
      petal.style.setProperty('--color', petalColors[Math.floor(Math.random() * petalColors.length)]);
      petalField.appendChild(petal);
      petal.addEventListener('animationend', () => petal.remove(), { once: true });
      window.setTimeout(() => petal.remove(), 12000);
    }
  }

  /* ---------------------------------------------------------
     Scroll reveals
     --------------------------------------------------------- */

  const revealElements = $$('.reveal');
  revealElements.forEach((element) => {
    const siblings = Array.from(element.parentElement.children).filter((child) => child.classList.contains('reveal'));
    const position = siblings.indexOf(element);
    element.style.setProperty('--delay', `${Math.min(Math.max(position, 0), 5) * 0.075}s`);
  });

  let revealObserver = null;

  if (reduceMotion || !('IntersectionObserver' in window)) {
    revealElements.forEach((element) => element.classList.add('is-visible'));
  } else {
    revealObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.08, rootMargin: '0px 0px -6% 0px' });
    revealElements.forEach((element) => revealObserver.observe(element));
  }

  /* ---------------------------------------------------------
     Opening the letter
     --------------------------------------------------------- */

  const cover = $('#cover');
  const enterButton = $('#enterLetter');
  let entered = false;

  function finishEntering() {
    doc.classList.add('has-entered');
    cover.classList.add('is-leaving');
    cover.setAttribute('aria-hidden', 'true');
    body.classList.remove('is-locked');
    window.scrollTo(0, 0);
    releasePetals(24);
    updateReadingProgress();

    const brand = $('.site-bar__brand');
    if (brand) brand.focus({ preventScroll: true });

    window.setTimeout(() => {
      if (cover && cover.parentNode) cover.style.display = 'none';
    }, 1000);
  }

  function enterLetter({ instant = false, withMusic = true } = {}) {
    if (entered) return;
    entered = true;

    if (instant || reduceMotion) {
      finishEntering();
      return;
    }

    cover.classList.add('is-opening');

    if (withMusic) {
      music.start().then((started) => {
        updateMusicUI();
        if (!started) showToast('当前浏览器无法播放音乐，不影响继续读信。');
      });
    }

    window.setTimeout(finishEntering, 820);
  }

  enterButton.addEventListener('click', () => enterLetter({ withMusic: true }));

  // A quiet shortcut for previewing the letter without the opening animation.
  if (window.location.hash === '#read') {
    enterLetter({ instant: true, withMusic: false });
  }

  /* ---------------------------------------------------------
     Reading progress + active chapter
     --------------------------------------------------------- */

  const progressBar = $('#progressBar');
  const sections = $$('.chapter');
  const railLinks = $$('.reading-rail a');
  let progressQueued = false;

  function updateReadingProgress() {
    progressQueued = false;
    const scrollTop = window.scrollY || doc.scrollTop;
    const scrollHeight = doc.scrollHeight - window.innerHeight;
    const progress = scrollHeight > 0 ? Math.min(1, Math.max(0, scrollTop / scrollHeight)) : 0;

    if (progressBar) progressBar.style.transform = `scaleX(${progress})`;
    if (!sections.length) return;

    const probe = scrollTop + window.innerHeight * 0.38;
    let current = sections[0];
    sections.forEach((section) => {
      const top = section.getBoundingClientRect().top + scrollTop;
      if (top <= probe) current = section;
    });

    railLinks.forEach((link) => {
      const active = link.dataset.rail === current.id;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }

  function queueProgressUpdate() {
    if (progressQueued) return;
    progressQueued = true;
    window.requestAnimationFrame(updateReadingProgress);
  }

  window.addEventListener('scroll', queueProgressUpdate, { passive: true });
  window.addEventListener('resize', queueProgressUpdate, { passive: true });

  /* ---------------------------------------------------------
     Small interactions
     --------------------------------------------------------- */

  const doubaoBubble = $('#doubaoBubble');
  if (doubaoBubble) {
    doubaoBubble.addEventListener('click', () => {
      doubaoBubble.classList.remove('is-popping');
      // Restart the small boop animation on every press.
      void doubaoBubble.offsetWidth;
      doubaoBubble.classList.add('is-popping');
      window.setTimeout(() => doubaoBubble.classList.remove('is-popping'), 650);
    });
  }

  /* ---------------------------------------------------------
     North Gate reply card
     --------------------------------------------------------- */

  const moment = $('#moment');
  const acceptInvite = $('#acceptInvite');
  const momentCard = $('.moment__card', moment);
  let focusBeforeMoment = null;

  function getMomentFocusables() {
    return $$('button, [href], [tabindex]:not([tabindex="-1"])', moment).filter((element) => {
      return !element.disabled && element.getClientRects().length > 0;
    });
  }

  function openMoment() {
    focusBeforeMoment = document.activeElement;
    moment.classList.add('is-open');
    moment.setAttribute('aria-hidden', 'false');
    body.classList.add('modal-open');
    releasePetals(30);
    window.setTimeout(() => momentCard.focus({ preventScroll: true }), 80);
  }

  function closeMoment() {
    if (!moment.classList.contains('is-open')) return;
    moment.classList.remove('is-open');
    moment.setAttribute('aria-hidden', 'true');
    body.classList.remove('modal-open');
    if (focusBeforeMoment && typeof focusBeforeMoment.focus === 'function') {
      focusBeforeMoment.focus({ preventScroll: true });
    }
  }

  if (acceptInvite && moment) {
    acceptInvite.addEventListener('click', openMoment);
    $$('[data-close-moment]', moment).forEach((element) => element.addEventListener('click', closeMoment));

    document.addEventListener('keydown', (event) => {
      if (!moment.classList.contains('is-open')) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        closeMoment();
        return;
      }

      if (event.key !== 'Tab') return;
      const focusable = getMomentFocusables();
      if (!focusable.length) {
        event.preventDefault();
        momentCard.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (event.shiftKey && (active === first || active === momentCard)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  updateMusicUI();
  updateReadingProgress();
})();
