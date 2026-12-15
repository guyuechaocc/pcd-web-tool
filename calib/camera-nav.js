// Shared keyboard camera navigation for the point cloud windows (viewer +
// calibration). Extracted from viewer.js so both windows behave identically:
//   WASD   - view-relative move (camera + trackball target together)
//   arrows - first-person yaw/pitch around the camera itself, no pole guard
//   Q/E    - roll around the sight line (Q = scene turns CCW, E = CW)
//   Space  - optional host callback (viewer: pause toggle)
// All math is view-relative (camera.up follows trackball rotation / pole
// flips); nothing is hardcoded to a world axis, so it works in both the Z-up
// and the zForward presets.
import * as THREE from './vendor/three.module.js';

// Keyboard navigation must never hijack editing: while an input/textarea has
// focus (filter ranges, extrinsic numbers, pair coordinates...), arrows /
// space / WASD belong to the control, not to the camera.
export function isTypingTarget(el) {
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ||
                  el.tagName === 'SELECT' || el.isContentEditable);
}

// opts:
//   camera, controls  - THREE camera + TrackballControls (required)
//   moveSpeed         - () => m/s for WASD (default 8, the viewer's default)
//   crosshairEl       - optional element lit while any nav key is held
//   onSpace           - optional () => void, called once per Space press
// Returns { handleKeys(dt), keysDown }; call handleKeys(dt) once per frame
// BEFORE controls.update().
export function createCameraNav({ camera, controls, moveSpeed = () => 8, crosshairEl = null, onSpace = null }) {
  const keysDown = new Set();
  window.addEventListener('keydown', (e) => {
    if (isTypingTarget(e.target)) return;   // editing a panel input: no navigation
    if (e.code === 'Space' && onSpace) {
      // preventDefault: page scroll, and the button's keyup "click" when it
      // holds focus (would double-toggle). Kept out of keysDown so the
      // crosshair does not light up.
      e.preventDefault();
      if (!e.repeat) onSpace();
      return;
    }
    keysDown.add(e.code);
    if (e.code.startsWith('Arrow')) e.preventDefault();  // avoid page scrolling
  });
  window.addEventListener('keyup', (e) => {
    keysDown.delete(e.code);
  });
  window.addEventListener('blur', () => keysDown.clear());

  function handleKeys(dt) {
    if (crosshairEl) crosshairEl.classList.toggle('active', keysDown.size > 0);
    if (keysDown.size === 0) return;
    const moveDist = moveSpeed() * dt;   // m this frame
    const rotSpeed = 1.2 * dt;  // rad/s

    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    const right = new THREE.Vector3().crossVectors(dir, camera.up).normalize();

    // WASD: translate camera and target together (view-relative pan/dolly)
    const move = new THREE.Vector3();
    if (keysDown.has('KeyW')) move.add(dir);          // forward
    if (keysDown.has('KeyS')) move.sub(dir);          // backward
    if (keysDown.has('KeyD')) move.add(right);        // right
    if (keysDown.has('KeyA')) move.sub(right);        // left
    if (move.lengthSq() > 0) {
      move.normalize().multiplyScalar(moveDist);
      camera.position.add(move);
      controls.target.add(move);
    }

    // Arrow keys: first-person style rotation around the CAMERA itself (the
    // point you reached with WASD). View-relative, no world axis: yaw around
    // the current camera.up (it also follows trackball rotation / pole flips),
    // pitch around the screen right axis. No pole guard - pitch can loop
    // continuously, same as a mouse drag.
    let yaw = 0, pitch = 0;
    if (keysDown.has('ArrowLeft')) yaw += rotSpeed;
    if (keysDown.has('ArrowRight')) yaw -= rotSpeed;
    if (keysDown.has('ArrowUp')) pitch += rotSpeed;
    if (keysDown.has('ArrowDown')) pitch -= rotSpeed;
    if (yaw !== 0 || pitch !== 0) {
      const dist = camera.position.distanceTo(controls.target);
      const up = camera.up.clone().normalize();
      const newDir = new THREE.Vector3();
      camera.getWorldDirection(newDir);
      if (yaw !== 0) {
        newDir.applyAxisAngle(up, yaw);   // rotating around up leaves up unchanged
      }
      if (pitch !== 0) {
        newDir.applyAxisAngle(right, pitch);
        // rotate up with the view (like TrackballControls does) so it stays
        // perpendicular to the sight line and the horizon does not roll
        camera.up.applyAxisAngle(right, pitch);
      }
      // keep the same view distance, only the direction changes
      controls.target.copy(camera.position).addScaledVector(newDir, dist);
    }

    // Q/E: roll around the sight line - only camera.up spins, position/target
    // stay put. Sign is from the viewer's perspective (how the scene appears
    // to turn): Q = counterclockwise, E = clockwise. dir points INTO the
    // screen, so a positive angle about it tilts up to the right, i.e. the
    // scene turns CCW.
    let roll = 0;
    if (keysDown.has('KeyQ')) roll += rotSpeed;
    if (keysDown.has('KeyE')) roll -= rotSpeed;
    if (roll !== 0) camera.up.applyAxisAngle(dir, roll);
  }

  return { handleKeys, keysDown };
}