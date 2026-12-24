import { MOVEMENT, PACING } from './config.js';
import { Engine } from './core/Engine.js';
import { FirstPersonController } from './controls/FirstPersonController.js';
import { createAwakeningIntro } from './controls/AwakeningIntro.js';
import { WindField } from './world/WindField.js';
import { ProceduralTextures } from './materials/ProceduralTextures.js';
import { SpatialAudio } from './audio/SpatialAudio.js';
import { createFestivalAudioEnricher } from './audio/FestivalAudioEnricher.js';
import { createValley } from './world/ValleyVerticalSlice.js';

const $ = (id) => document.getElementById(id);
const whisper = $('whisper');
const SETTLE_MS = 1100; // the fade of the entry page in styles.css
const TOUCH_AIDS = ['touch-pause', 'touch-run']; // shown during and just after a touch

// Private windows can refuse storage. The scene works without it.
const settings = {
  read(key) { try { return localStorage.getItem(`elsewhere.japan.${key}`); } catch { return null; } },
  write(key, value) { try { localStorage.setItem(`elsewhere.japan.${key}`, value); } catch { /* not saved */ } },
};

/** The loading page. The bar glides to each real milestone and never runs ahead of it. With reduced motion it goes there at once. */
const loader = {
  target: 0,
  shown: 0,
  frame: 0,
  drawnAt: 0,
  draw(percent) {
    loader.shown = percent;
    $('load-bar').style.transform = `scaleX(${percent / 100})`;
  },
  glide(now) {
    loader.frame = 0;
    const left = loader.target - loader.shown;
    if (left <= 0) return;
    const dt = Math.min(100, Math.max(0, now - loader.drawnAt)); // after a stall it glides on and does not jump
    loader.drawnAt = now;
    loader.draw(left < 0.1 ? loader.target : loader.shown + left * (1 - Math.exp(-dt / 450)));
    loader.frame = requestAnimationFrame(loader.glide);
  },
  to(percent, words, count = '') {
    loader.target = percent;
    $('load-track').setAttribute('aria-valuenow', String(percent));
    if ($('load-words').textContent !== words) $('load-words').textContent = words; // a screen reader says each new line once
    $('load-count').textContent = count;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) loader.draw(percent);
    else if (!loader.frame) loader.frame = requestAnimationFrame(loader.glide);
  },
  /** No frame of the loader runs after this. The end of the bar is a transition in styles.css. */
  stop() {
    window.cancelAnimationFrame?.(loader.frame);
    loader.frame = 0;
    loader.target = loader.shown;
  },
  /** Call it as the state turns to ready: the page fades by its state, and then it is out of the layout for good. */
  finish() {
    loader.stop();
    loader.target = 100;
    loader.draw(100);
    $('load-track').setAttribute('aria-valuenow', '100');
    const gone = () => { $('dusk').hidden = true; $('load').hidden = true; };
    $('dusk').addEventListener('transitionend', gone, { once: true });
    setTimeout(gone, 900); // a hidden tab can skip the transition
  },
};
/** Lets the browser paint before a long piece of work. The timer is for a hidden tab, which draws no frames. */
const painted = () => new Promise((resolve) => {
  const late = setTimeout(resolve, 100);
  requestAnimationFrame(() => { clearTimeout(late); setTimeout(resolve, 0); });
});

async function start() {
  const engine = new Engine({ canvas: $('view'), quality: settings.read('quality') ?? 'auto' });
  const wind = new WindField();
  const audio = new SpatialAudio({ windField: wind, muted: settings.read('sound') === 'off' });
  const festival = createFestivalAudioEnricher({ windField: wind });
  const sounds = audio.prepare().then(festival.prepare); // made between the textures, so the entry click has none to make
  const textures = new ProceduralTextures(engine.renderer);
  await textures.load(['washi', 'granite', 'forestFloor', 'timber', 'cherryBark', 'gravel', 'water', 'blossom', 'flora', 'kawara', 'vapor'], (done, total) => {
    loader.to(Math.round((15 * done) / total), 'Preparing textures…', `${done} / ${total}`);
  });
  loader.to(15, 'Shaping the valley and river…', '15%');
  await painted(); // createValley holds the page until the whole valley stands
  const loaded = performance.now();
  // ?stairShadow=1 draws real shadow maps for the lamps at the shrine stairs, for a comparison.
  const stairShadow = new URLSearchParams(window.location.search).get('stairShadow') === '1';
  // ?skipIntro=1 starts the walk at once, as a test needs it.
  const skipIntro = new URLSearchParams(window.location.search).get('skipIntro') === '1';
  let intro = null;
  if (!skipIntro) { // before the valley adds its own update, so the lamps and the air see where the head is in this frame
    engine.onUpdate((dt) => {
      if (!intro?.active || intro.paused) return;
      const { completed, eyesClear, pose, visual, audioClarity } = intro.update(dt);
      player.setCameraOverride(completed ? null : pose);
      engine.setAwakeningEffect(eyesClear ? undefined : visual); // with clear eyes the plain output shader is back, also while the visitor still rises
      audio.setAwakeningMuffle(audioClarity);
      player.held = !completed;
      if (completed) showRun();
    });
  }
  const stage = createValley(engine, textures, wind, { stairShadow });
  const built = performance.now();
  loader.to(30, 'Shaping the valley and river…', '30%');

  festival.setAnchors(stage.soundAnchors);

  let fade = 0;
  const showRun = () => {
    $('run-badge').classList.toggle('on', player.running && player.enabled && !player.held);
    $('touch-run').setAttribute('aria-pressed', String(player.running));
  };
  const player = new FirstPersonController({
    camera: engine.camera,
    domElement: engine.canvas,
    getGroundInfo: stage.getGroundInfo,
    resolveCollision: stage.resolveCollision,
    onStep: (step) => audio.playFootstep(step),
    onPause: () => {
      intro.pause();
      audio.setPaused(true);
      festival.setPaused(true);
      for (const id of TOUCH_AIDS) $(id).classList.remove('on');
      showRun();
      whisper.dataset.state = 'paused';
      $('resume').focus({ preventScroll: true });
    },
    onTouch: () => {
      $('touch-pause').classList.add('on');
      $('touch-run').classList.toggle('on', !player.held); // nobody runs before they stand
      clearTimeout(fade);
      fade = setTimeout(() => { for (const id of TOUCH_AIDS) $(id).classList.remove('on'); }, 2500);
    },
    onRunChange: showRun,
  });
  engine.attachPlayer(player);
  // A portrait screen is narrow: stand a step back and turn a little, so the whole lantern is in the first view.
  const narrow = window.innerWidth < window.innerHeight * 0.8;
  const spawn = { x: stage.spawn.x, z: stage.spawn.z + (narrow ? 0.8 : 0), yaw: stage.spawn.yaw - (narrow ? 0.09 : 0), pitch: stage.spawn.pitch };
  player.teleport(spawn.x, null, spawn.z, spawn.yaw, spawn.pitch);
  intro = createAwakeningIntro({ spawn, narrow, getGroundInfo: stage.getGroundInfo, reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches, skipped: skipIntro });
  if (!skipIntro) {
    const { pose, visual } = intro.beforeEnterPose();
    player.setCameraOverride(pose);
    engine.setAwakeningEffect(visual);
    audio.setAwakeningMuffle(0);
  }
  audio.setRiver(stage.river);
  audio.setLanterns(stage.lanterns);
  audio.setBell(stage.bell);

  let revealed = false;
  engine.onUpdate((dt, time) => {
    wind.update(time);
    engine.camera.updateMatrixWorld();
    audio.update(dt, time, engine.camera);
    festival.update(dt, time, engine.camera.position);
    const { x, z, radius } = stage.reveal;
    if (!revealed && Math.hypot(player.position.x - x, player.position.z - z) < radius) revealed = audio.ringBell();
  });
  let paceMode = null;
  const setPaceMode = (mode) => {
    paceMode = Object.hasOwn(PACING.scales, mode) ? mode : PACING.defaultMode;
    stage.setPaceScale?.(PACING.scales[paceMode]);
  };
  setPaceMode(settings.read('pace'));

  const loadMs = { textures: textures.loadMs, build: built - loaded };
  let entryTiming = null; // for tests: where the time of the click on Enter went
  engine.exposeDebug({
    getAudioState: () => audio.getState(),
    getLanternAndPetalSamples: stage.samples,
    getSceneCounts: () => ({ ...stage.counts, loadMs }),
    getReviewPoses: () => stage.poses,
    hasRevealed: () => revealed,
    setAscentPhase: stage.setAscentPhase,
    getAscentPhase: stage.getAscentPhase,
    getAscentState: stage.getAscentState,
    getFestivalAudioState: () => festival.getState(),
    getEntryTiming: () => entryTiming,
    getLoaderState: () => ({ target: loader.target, shown: loader.shown, active: loader.frame !== 0, duskHidden: $('dusk').hidden, loadHidden: $('load').hidden }),
    /** paceScale is what the festival really uses, read from the valley. */
    getMovementState: () => ({
      running: player.running, speed: Math.hypot(player.velocity.x, player.velocity.z), walkSpeed: MOVEMENT.walkSpeed, runSpeed: MOVEMENT.runSpeed,
      paceMode, paceScale: stage.getAscentState().paceScale,
    }),
    setPaceMode: (mode) => { setPaceMode(mode); label(); },
    getAwakeningState: () => ({ ...intro.getState(), held: player.held, cameraRoll: engine.camera.rotation.z, plainOutput: engine.plainOutput, filtered: audio.filtered }),
  });

  let enteredAt = -Infinity;
  const walk = (from, event) => {
    const clickAtMs = performance.now();
    enteredAt = event.timeStamp;
    whisper.dataset.from = from;
    whisper.dataset.state = 'walking';
    if (!intro.start()) intro.resume();
    player.held = intro.active;
    const shownAt = performance.now();
    // The sound and the mouse both need the visitor's click, tap or key press. The walk never waits for the sound, and a missing device
    // only makes it silent.
    audio.unlock().then(() => festival.attach(audio.context, audio.bus));
    const unlockedAt = performance.now();
    festival.setPaused(false);
    const unpausedAt = performance.now();
    player.enter({ touch: event.pointerType === 'touch' });
    if (from !== 'entry') { showRun(); return; }
    const endedAt = performance.now();
    entryTiming = {
      from, clickAtMs, eventTimeStamp: event.timeStamp, domStateMs: shownAt - clickAtMs, audioUnlockSyncMs: unlockedAt - shownAt,
      festivalUnpauseMs: unpausedAt - unlockedAt, playerEnterMs: endedAt - unpausedAt, clickTotalMs: endedAt - clickAtMs,
    };
  };
  $('enter').addEventListener('click', (event) => walk('entry', event));
  $('resume').addEventListener('click', (event) => walk('pause', event));
  $('touch-pause').addEventListener('click', () => player.pause());
  $('touch-run').addEventListener('click', () => {
    player.setRunning(!player.running);
    player.onTouch(); // both buttons stay for another moment
  });

  // A sky lantern beside the visitor: E, a click with the pointer held, or a tap lets it go. Nothing on the screen says so.
  window.addEventListener('keydown', (event) => {
    if (event.code === 'KeyE' && !event.repeat && player.enabled && !player.held) stage.releaseLantern(player.position);
  });
  // Space, Enter or a tap ends the waking early with one smooth move. A walking key does so once the visitor is nearly upright.
  window.addEventListener('keydown', (event) => {
    if (event.repeat || !player.enabled || !player.held) return;
    if (/^(Space|Enter|NumpadEnter)$/.test(event.code)) intro.skip();
    else if (/^(Key[WASD]|Arrow)/.test(event.code)) intro.skip({ toWalk: true });
  });
  engine.canvas.addEventListener('pointerdown', (event) => { if (event.pointerType === 'touch' && player.held) intro.skip(); });
  // The visitor enters within reach of the first lantern. So a press counts only after the entry page has faded, and never when it
  // is the press that catches the mouse. The time of the event itself also holds when a slow frame delays a double click.
  let deliberate = false;
  engine.canvas.addEventListener('pointerdown', (event) => {
    deliberate = !player.held && event.timeStamp - enteredAt >= SETTLE_MS && (player.locked || event.pointerType === 'touch');
  });
  engine.canvas.addEventListener('click', () => {
    if (deliberate && player.enabled) stage.releaseLantern(player.position);
    deliberate = false;
  });

  const label = () => {
    $('sound').textContent = audio.muted ? 'Sound off' : 'Sound on';
    $('sound').setAttribute('aria-pressed', String(!audio.muted));
    $('quality').textContent = engine.qualityMode === 'max' ? 'Quality Max' : 'Quality Adaptive';
    $('pace').textContent = paceMode === 'fast' ? 'Pace Fast' : 'Pace Normal';
    $('pace').setAttribute('aria-pressed', String(paceMode === 'fast'));
  };
  $('sound').addEventListener('click', () => {
    audio.setMuted(!audio.muted);
    settings.write('sound', audio.muted ? 'off' : 'on');
    label();
  });
  $('quality').addEventListener('click', () => {
    engine.setQuality(engine.qualityMode === 'max' ? 'adaptive' : 'max');
    settings.write('quality', engine.qualityMode);
    label();
  });
  $('pace').addEventListener('click', () => {
    setPaceMode(paceMode === 'fast' ? 'normal' : 'fast');
    settings.write('pace', paceMode);
    label();
  });
  label();

  await engine.warmUp((share, words) => {
    const percent = Math.min(99, Math.round(30 + 68 * share));
    loader.to(percent, words, `${percent}%`);
  });
  await sounds;
  loadMs.firstFrame = performance.now() - built;
  engine.start();
  await painted(); // the first live frame is on the canvas before the loading page fades
  whisper.dataset.state = 'ready';
  loader.finish();
  $('enter').disabled = false;
  $('enter').focus({ preventScroll: true });
}

start().catch((error) => {
  console.error(error);
  $('problem').textContent = 'This browser cannot draw the valley. Turn on WebGL 2.';
  $('enter').hidden = true;
  loader.stop();
  $('load').hidden = true;
  $('emblem').hidden = true;
});
