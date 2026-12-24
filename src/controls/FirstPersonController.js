import * as THREE from 'three';
import { MOVEMENT } from '../config.js';

const MOVE_KEYS = {
  KeyW: [0, 1], ArrowUp: [0, 1],
  KeyS: [0, -1], ArrowDown: [0, -1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0],
  KeyD: [1, 0], ArrowRight: [1, 0],
};
const STICK_RADIUS = 56;
// Chrome refuses a new lock for about 1.25 s after the visitor presses Escape.
const RELOCK_DELAY = 1350;
// Some browsers send one false, very large movement around a lock change.
const MAX_MOUSE_EVENT = 600;
const SLIDE_ANGLES = [0, 0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.35, -1.35];

/**
 * Walking view with pointer lock, a drag fallback and touch.
 *
 * getGroundInfo(x, z, y) returns { y, surface, walkable }. The current height lets layered ground choose a level.
 * resolveCollision(position, radius) pushes the position out of solid objects.
 * onStep({ surface, speed, side }) runs at each footfall.
 * onPause() runs when the visitor leaves. onTouch() runs at each touch.
 * onRunChange(running) runs when Run goes on or off. Shift turns it on and off, and it stays so through a pause.
 */
export class FirstPersonController {
  constructor({ camera, domElement, getGroundInfo, resolveCollision, onStep, onPause, onTouch, onRunChange }) {
    this.camera = camera;
    this.element = domElement;
    this.getGroundInfo = getGroundInfo;
    this.resolveCollision = resolveCollision;
    this.onStep = onStep;
    this.onPause = onPause;
    this.onTouch = onTouch;
    this.onRunChange = onRunChange;

    this.position = new THREE.Vector3(); // feet
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.enabled = false;
    this.running = false;
    this.locked = false;
    this.surface = 'gravel';

    this._targetYaw = 0;
    this._targetPitch = 0;
    this._keys = new Set();
    this._stick = { id: null, x: 0, y: 0, startX: 0, startY: 0 };
    this._drag = { id: null, x: 0, y: 0, scale: 0 };
    this._eyeGround = 0;
    this._phase = 0;
    this._bob = 0;
    this._override = null;
    /** The scene leads the head now: no walk and no look. Escape still pauses, and a walking key that is held counts as soon as this ends. */
    this.held = false;
    this._lockPending = false;
    this._skipMouse = false;
    this._unlockedAt = -Infinity;
    this._retry = 0;
    this._next = new THREE.Vector3();

    this._reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

    this._listen();
  }

  /* ---------- entry and exit ---------- */

  /** Call from a click or key press, because pointer lock needs one. */
  enter({ touch = false } = {}) {
    this._clearInput();
    this.enabled = true;
    this.element.focus({ preventScroll: true });
    if (!touch) this._requestLock();
  }

  pause() {
    if (!this.enabled) return;
    this.enabled = false;
    this._clearInput();
    if (document.pointerLockElement === this.element) document.exitPointerLock();
    this.onPause?.();
  }

  setRunning(value) {
    const running = Boolean(value);
    if (running === this.running) return;
    this.running = running;
    this.onRunChange?.(running);
  }

  async _requestLock() {
    if (this._lockPending || this.locked || !this.element.requestPointerLock) return;
    clearTimeout(this._retry);
    this._lockPending = true;
    try {
      await this.element.requestPointerLock();
    } catch {
      // Dragging already works. Try once more after the browser's cool-down.
      const wait = this._unlockedAt + RELOCK_DELAY - performance.now();
      if (wait > 0) this._retry = setTimeout(() => { if (this.enabled) this._requestLock(); }, wait);
    } finally {
      this._lockPending = false;
    }
  }

  _clearInput() {
    clearTimeout(this._retry);
    this._keys.clear();
    this._stick.id = null;
    this._stick.x = this._stick.y = 0;
    this._drag.id = null;
    this._stickElement?.classList.remove('on');
    // Drop unfinished smoothing, so the view does not drift after a return.
    this._targetYaw = this.yaw;
    this._targetPitch = this.pitch;
    this.velocity.set(0, 0, 0);
  }

  /* ---------- input ---------- */

  _listen() {
    const element = this.element;

    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement === element) {
        if (!this.enabled) { document.exitPointerLock(); return; }
        this.locked = true;
        this._skipMouse = true;
        this._drag.id = null;
      } else if (this.locked) {
        this.locked = false;
        this._unlockedAt = performance.now();
        this.pause();
      }
    });
    // Older browsers report a refusal here and not through the promise.
    document.addEventListener('pointerlockerror', () => { this._lockPending = false; });

    document.addEventListener('mousemove', (event) => {
      if (!this.enabled || !this.locked) return;
      if (this._skipMouse) { this._skipMouse = false; return; }
      if (Math.abs(event.movementX) > MAX_MOUSE_EVENT || Math.abs(event.movementY) > MAX_MOUSE_EVENT) return;
      this._look(event.movementX * MOVEMENT.mouseSensitivity, event.movementY * MOVEMENT.mouseSensitivity);
    });

    element.addEventListener('pointerdown', (event) => {
      if (!this.enabled || this.locked) return;
      if (event.pointerType === 'touch') { this._touchDown(event); return; }
      if (event.button !== 0) return;
      this._startDrag(event, MOVEMENT.dragSensitivity);
      this._requestLock();
    });
    element.addEventListener('pointermove', (event) => {
      if (event.pointerId === this._stick.id) this._moveStick(event);
      else if (event.pointerId === this._drag.id) {
        this._look((event.clientX - this._drag.x) * this._drag.scale, (event.clientY - this._drag.y) * this._drag.scale);
        this._drag.x = event.clientX;
        this._drag.y = event.clientY;
      }
    });
    const release = (event) => {
      if (event.pointerId === this._drag.id) this._drag.id = null;
      if (event.pointerId === this._stick.id) {
        this._stick.id = null;
        this._stick.x = this._stick.y = 0;
        this._stickElement.classList.remove('on');
      }
    };
    element.addEventListener('pointerup', release);
    element.addEventListener('pointercancel', release);
    element.addEventListener('lostpointercapture', release);
    element.addEventListener('contextmenu', (event) => event.preventDefault());

    window.addEventListener('keydown', (event) => {
      if (!this.enabled) return;
      if (event.code === 'Escape') { this.pause(); return; }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'Shift') {
        if (event.repeat) return; // a held key turns Run on or off only once
        this.setRunning(!this.running);
        event.preventDefault();
      } else if (MOVE_KEYS[event.code]) {
        this._keys.add(event.code);
        event.preventDefault();
      }
    });
    window.addEventListener('keyup', (event) => {
      this._keys.delete(event.code);
      // macOS sends no keyup for keys released while Command is down.
      if (event.key === 'Meta') this._keys.clear();
    });
    // A key released outside the window never sends keyup.
    window.addEventListener('blur', () => this._keys.clear());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.pause(); });
  }

  _look(dx, dy) {
    if (this.held) return;
    this._override = null;
    this._targetYaw -= dx;
    this._targetPitch = THREE.MathUtils.clamp(this._targetPitch - dy, -MOVEMENT.maxPitch, MOVEMENT.maxPitch);
  }

  _startDrag(event, scale) {
    this._drag.id = event.pointerId;
    this._drag.x = event.clientX;
    this._drag.y = event.clientY;
    this._drag.scale = scale;
    this.element.setPointerCapture(event.pointerId);
  }

  _touchDown(event) {
    this.onTouch?.();
    if (event.clientX >= window.innerWidth / 2) {
      if (this._drag.id === null) this._startDrag(event, MOVEMENT.touchSensitivity);
      return;
    }
    if (this._stick.id !== null) return;
    if (!this._stickElement) {
      this._stickElement = document.createElement('div');
      this._stickElement.className = 'stick';
      this._stickElement.append(document.createElement('span'));
      document.body.append(this._stickElement);
    }
    this._stick.id = event.pointerId;
    this._stick.startX = event.clientX;
    this._stick.startY = event.clientY;
    this._stickElement.style.left = `${event.clientX}px`;
    this._stickElement.style.top = `${event.clientY}px`;
    this._stickElement.classList.add('on');
    this.element.setPointerCapture(event.pointerId);
    this._moveStick(event);
  }

  _moveStick(event) {
    const dx = event.clientX - this._stick.startX;
    const dy = event.clientY - this._stick.startY;
    const length = Math.hypot(dx, dy);
    const shown = Math.min(length, STICK_RADIUS) / (length || 1);
    this._stickElement.firstChild.style.transform = `translate(${dx * shown}px, ${dy * shown}px)`;
    // The rim is a full walk, and a pull to 1.6 times the rim is a run. While Run is on, the rim is already a run.
    const force = Math.max(0, Math.min(length / STICK_RADIUS, 1.6) - 0.12) / 0.88;
    this._stick.x = (dx / (length || 1)) * force;
    this._stick.y = (-dy / (length || 1)) * force;
  }

  /* ---------- poses ---------- */

  teleport(x, y, z, yaw = 0, pitch = 0) {
    this._override = null;
    const ground = this.getGroundInfo(x, z, y ?? 0);
    this.position.set(x, y ?? ground.y, z);
    this.surface = ground.surface;
    this.velocity.set(0, 0, 0);
    this.yaw = this._targetYaw = yaw;
    this.pitch = this._targetPitch = THREE.MathUtils.clamp(pitch, -MOVEMENT.maxPitch, MOVEMENT.maxPitch);
    this._eyeGround = this.position.y;
    this._phase = 0.5;
    this._bob = 0;
    this._applyCamera();
  }

  setCameraOverride(pose) {
    this._override = pose;
    this._applyCamera();
  }

  /* ---------- simulation ---------- */

  update(dt) {
    if (this.held) { this._applyCamera(); return; }
    const look = 1 - Math.exp(-dt / MOVEMENT.lookTau);
    this.yaw += (this._targetYaw - this.yaw) * look;
    this.pitch += (this._targetPitch - this.pitch) * look;
    if (this.enabled) this._walk(dt);
    this._applyCamera(dt);
  }

  _walk(dt) {
    let strafe = this._stick.x;
    let forward = this._stick.y;
    for (const code of this._keys) {
      const move = MOVE_KEYS[code];
      if (move) { strafe += move[0]; forward += move[1]; }
    }
    const input = Math.hypot(strafe, forward);
    const keyed = Math.min(input, 1);
    let speed = keyed * (this.running ? MOVEMENT.runSpeed : MOVEMENT.walkSpeed);
    if (!this.running && this._stick.id !== null && input > 1) {
      speed = THREE.MathUtils.mapLinear(Math.min(input, 1.68), 1, 1.68, MOVEMENT.walkSpeed, MOVEMENT.runSpeed);
    }
    if (forward < 0) speed *= THREE.MathUtils.lerp(1, MOVEMENT.backFactor, -forward / input);
    if (input > 0) this._override = null;

    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const unit = input ? speed / input : 0;
    const targetX = (strafe * cos - forward * sin) * unit;
    const targetZ = (-strafe * sin - forward * cos) * unit;
    const ease = 1 - Math.exp(-dt / (input ? MOVEMENT.accelTau : MOVEMENT.stopTau));
    if (input && this.velocity.lengthSq() < 0.01) this._phase = Math.floor(this._phase) + 0.55; // first footfall comes soon
    this.velocity.x += (targetX - this.velocity.x) * ease;
    this.velocity.z += (targetZ - this.velocity.z) * ease;
    if (!input && this.velocity.lengthSq() < 1e-5) this.velocity.set(0, 0, 0);

    const distance = Math.hypot(this.velocity.x, this.velocity.z) * dt;
    if (distance === 0) return;
    const parts = Math.ceil(distance / MOVEMENT.maxMove);
    let travelled = 0;
    for (let i = 0; i < parts; i++) {
      const moved = this._move(this.velocity.x * dt / parts, this.velocity.z * dt / parts);
      travelled += moved;
      if (moved === 0) break;
    }
    if (travelled < distance * 0.05) this.velocity.multiplyScalar(0.5); // a blocked walk settles
    this._footfalls(travelled, travelled / dt);
  }

  /** Moves one substep and slides along the edge of ground that is not walkable. */
  _move(dx, dz) {
    for (const angle of SLIDE_ANGLES) {
      const scale = Math.cos(angle);
      const sin = Math.sin(angle) * scale;
      const cos = scale * scale;
      const next = this._next.copy(this.position);
      next.x += dx * cos - dz * sin;
      next.z += dx * sin + dz * cos;
      this.resolveCollision?.(next, MOVEMENT.radius);
      const ground = this.getGroundInfo(next.x, next.z, this.position.y);
      const rise = ground.y - this.position.y;
      if (!ground.walkable || rise > MOVEMENT.stepUp || rise < -MOVEMENT.stepDown) continue;
      const moved = Math.hypot(next.x - this.position.x, next.z - this.position.z);
      this.position.set(next.x, ground.y, next.z);
      this.surface = ground.surface;
      return moved;
    }
    return 0;
  }

  _footfalls(travelled, speed) {
    const stride = THREE.MathUtils.clamp(0.45 + speed * 0.22, 0.55, 1.55);
    const before = Math.floor(this._phase);
    this._phase += travelled / stride;
    if (Math.floor(this._phase) > before) {
      this.onStep?.({ surface: this.surface, speed, side: Math.floor(this._phase) % 2 ? 1 : -1 });
    }
  }

  _applyCamera(dt = 0) {
    const camera = this.camera;
    this._eyeGround += (this.position.y - this._eyeGround) * (1 - Math.exp(-dt / MOVEMENT.groundTau));
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    this._bob += (Math.min(speed / MOVEMENT.walkSpeed, 1.25) - this._bob) * (1 - Math.exp(-dt / 0.18));
    if (this._reducedMotion.matches) this._bob = 0;
    if (this._override) {
      const { x, y, z, yaw, pitch, roll = 0 } = this._override;
      camera.position.set(x, y, z);
      camera.rotation.set(pitch, yaw, roll);
      return;
    }
    // The head is lowest and over the standing foot at each footfall.
    const drop = -0.016 * this._bob * (0.5 + 0.5 * Math.cos(this._phase * 2 * Math.PI));
    const sway = 0.009 * this._bob * Math.cos(this._phase * Math.PI);
    camera.position.set(
      this.position.x + Math.cos(this.yaw) * sway,
      this._eyeGround + MOVEMENT.eyeHeight + drop,
      this.position.z - Math.sin(this.yaw) * sway,
    );
    camera.rotation.set(this.pitch, this.yaw, 0);
  }
}
