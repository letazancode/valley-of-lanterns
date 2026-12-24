/**
 * The numbers to tune: how the visitor walks, and how fast the festival grows. Plain data with no imports, so Node tests can read it too.
 * Lengths are metres, times are seconds and angles are radians. A "tau" is an easing time: after one tau, 63% of a change is done.
 */

/** Walking, running and looking. src/controls/FirstPersonController.js reads these. */
export const MOVEMENT = {
  walkSpeed: 3.2, // metres per second
  runSpeed: 6.2, // metres per second while Run is on (Shift, or the touch button)
  backFactor: 0.8, // share of the speed when walking straight back

  eyeHeight: 1.62, // eyes above the ground
  radius: 0.3, // half the width of the body, for collisions

  accelTau: 0.14, // speeding up and turning
  stopTau: 0.10, // slowing down after the last key goes up
  lookTau: 0.018, // the view follows the mouse
  groundTau: 0.08, // the eyes follow steps and slopes

  mouseSensitivity: 0.0021, // radians per pixel with the mouse captured
  dragSensitivity: 0.0038, // radians per pixel while a mouse button drags the view
  touchSensitivity: 0.0052, // radians per pixel for the right thumb
  maxPitch: 1.45, // how far up or down the view turns. Straight up is 1.57

  stepUp: 0.45, // the highest step the visitor climbs
  stepDown: 0.8, // the deepest step the visitor goes down
  maxMove: 0.12, // the longest move between two collision checks. Keep it below the radius, or a runner can pass through thin walls
};

/**
 * The festival. src/world/Ascent.js reads these. A "phase" is the share of the festival that has begun: 0 is quiet dusk, 1 is the whole valley.
 * All times are for a pace scale of 1. A scale of 2 halves them.
 */
export const PACING = {
  defaultMode: 'normal', // the pace of a first visit: a name in scales
  scales: { normal: 1.0, fast: 2.2 }, // the two choices in the pause menu
  minScale: 0.5, // the limits of setPaceScale()
  maxScale: 4.0,

  waiting: 0.006, // phase per second after the first answer, while the visitor stays on the shrine side
  crescendo: 0.084, // phase per second from the bridge: the whole valley is up 11 to 14 seconds after the first plank
  swell: 6, // seconds from the first plank to that pace
  cueLength: 20, // seconds from the evening's own start to the whole festival, for a visitor who lets no lantern go
  patience: 35, // seconds of walking time after which the valley goes on without the visitor
  linger: [0.0365, 4], // [phase per second after that wait, seconds to reach it]
};
