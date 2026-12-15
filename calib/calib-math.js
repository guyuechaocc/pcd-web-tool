// Rigid-transform math for the extrinsic calibration window.
//
// Conventions (kept identical to calib.js / the export files):
//   p_target = R * p_source + t          (column vectors)
//   rpy      = ZYX intrinsic, degrees: R = Rz(yaw) * Ry(pitch) * Rx(roll)
//   matrix   = 4x4 row-major, homogeneous, last row 0 0 0 1
//   units    = metres (the PCD file's own units)
//
// No third-party library: the rotation is recovered with Horn's closed-form
// quaternion solution, whose 4x4 symmetric matrix is diagonalised by a plain
// Jacobi eigenvalue sweep. A 3-point pair is enough (exactly determined); more
// points give the least-squares fit.
(function () {
  const DEG = Math.PI / 180;

  // --- small helpers -------------------------------------------------------
  function identity3() {
    return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  }

  function mat3MulVec(m, v) {
    return [
      m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
      m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
      m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
    ];
  }

  function mat3Mul(a, b) {
    const r = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        r[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
      }
    }
    return r;
  }

  function mat3Transpose(a) {
    return [[a[0][0], a[1][0], a[2][0]],
            [a[0][1], a[1][1], a[2][1]],
            [a[0][2], a[1][2], a[2][2]]];
  }

  function det3(a) {
    return a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) -
           a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) +
           a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  }

  // --- Jacobi eigenvalue decomposition (symmetric n x n) -------------------
  // Returns eigenvectors as the COLUMNS of `vectors` (vectors[i][k] is the
  // i-th component of the k-th eigenvector).
  function jacobiEigen(Ain, n) {
    const A = Ain.map((row) => row.slice());
    const V = [];
    for (let i = 0; i < n; i++) {
      V.push(new Array(n).fill(0));
      V[i][i] = 1;
    }
    let scale = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) scale += A[i][j] * A[i][j];
    }
    scale = Math.sqrt(scale) || 1;

    for (let sweep = 0; sweep < 60; sweep++) {
      let off = 0;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) off += A[i][j] * A[i][j];
      }
      if (Math.sqrt(off) <= 1e-15 * scale) break;
      for (let p = 0; p < n - 1; p++) {
        for (let q = p + 1; q < n; q++) {
          const apq = A[p][q];
          if (Math.abs(apq) <= 1e-18 * scale) continue;
          const theta = (A[q][q] - A[p][p]) / (2 * apq);
          const t = (theta >= 0 ? 1 : -1) /
                    (Math.abs(theta) + Math.sqrt(theta * theta + 1));
          const c = 1 / Math.sqrt(t * t + 1);
          const s = t * c;

          // A = J^T A J, with J the Givens rotation in the (p,q) plane
          for (let k = 0; k < n; k++) {
            const akp = A[k][p];
            const akq = A[k][q];
            A[k][p] = c * akp - s * akq;
            A[k][q] = s * akp + c * akq;
          }
          for (let k = 0; k < n; k++) {
            const apk = A[p][k];
            const aqk = A[q][k];
            A[p][k] = c * apk - s * aqk;
            A[q][k] = s * apk + c * aqk;
          }
          // accumulate the same rotation into V (V = V * J)
          for (let k = 0; k < n; k++) {
            const vkp = V[k][p];
            const vkq = V[k][q];
            V[k][p] = c * vkp - s * vkq;
            V[k][q] = s * vkp + c * vkq;
          }
        }
      }
    }
    const values = [];
    for (let i = 0; i < n; i++) values.push(A[i][i]);
    return { values, vectors: V };
  }

  // --- rotation <-> quaternion / rpy --------------------------------------
  function quatToMat3(q) {
    const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    const w = q[0] / len, x = q[1] / len, y = q[2] / len, z = q[3] / len;
    return [
      [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
      [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
      [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ];
  }

  function mat3ToQuat(R) {
    const tr = R[0][0] + R[1][1] + R[2][2];
    let w, x, y, z;
    if (tr > 0) {
      const s = Math.sqrt(tr + 1) * 2;
      w = s / 4;
      x = (R[2][1] - R[1][2]) / s;
      y = (R[0][2] - R[2][0]) / s;
      z = (R[1][0] - R[0][1]) / s;
    } else if (R[0][0] > R[1][1] && R[0][0] > R[2][2]) {
      const s = Math.sqrt(1 + R[0][0] - R[1][1] - R[2][2]) * 2;
      w = (R[2][1] - R[1][2]) / s;
      x = s / 4;
      y = (R[0][1] + R[1][0]) / s;
      z = (R[0][2] + R[2][0]) / s;
    } else if (R[1][1] > R[2][2]) {
      const s = Math.sqrt(1 + R[1][1] - R[0][0] - R[2][2]) * 2;
      w = (R[0][2] - R[2][0]) / s;
      x = (R[0][1] + R[1][0]) / s;
      y = s / 4;
      z = (R[1][2] + R[2][1]) / s;
    } else {
      const s = Math.sqrt(1 + R[2][2] - R[0][0] - R[1][1]) * 2;
      w = (R[1][0] - R[0][1]) / s;
      x = (R[0][2] + R[2][0]) / s;
      y = (R[1][2] + R[2][1]) / s;
      z = s / 4;
    }
    return [w, x, y, z];
  }

  // R = Rz(yaw) * Ry(pitch) * Rx(roll); angles in degrees
  function rpyToMat(rpyDeg) {
    const r = rpyDeg[0] * DEG, p = rpyDeg[1] * DEG, y = rpyDeg[2] * DEG;
    const cr = Math.cos(r), sr = Math.sin(r);
    const cp = Math.cos(p), sp = Math.sin(p);
    const cy = Math.cos(y), sy = Math.sin(y);
    return [
      [cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr],
      [sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr],
      [-sp, cp * sr, cp * cr],
    ];
  }

  // inverse of rpyToMat(); at gimbal lock (|pitch| = 90 deg) roll is set to 0
  function matToRpy(R) {
    const sp = Math.max(-1, Math.min(1, -R[2][0]));
    const cp = Math.sqrt(Math.max(0, 1 - sp * sp));
    let roll, pitch, yaw;
    if (cp < 1e-9) {
      // roll is unknowable at gimbal lock: fix it at 0 and fold it into yaw.
      // With roll=0 the second row is [0, cy, sy] for pitch=+90 and
      // [0, cy, -sy] for pitch=-90.
      roll = 0;
      yaw = sp > 0 ? Math.atan2(R[1][2], R[1][1])
                   : Math.atan2(-R[1][2], R[1][1]);
      pitch = sp > 0 ? Math.PI / 2 : -Math.PI / 2;
    } else {
      pitch = Math.atan2(sp, cp);
      roll = Math.atan2(R[2][1], R[2][2]);
      yaw = Math.atan2(R[1][0], R[0][0]);
    }
    return [roll / DEG, pitch / DEG, yaw / DEG];
  }

  // --- 4x4 homogeneous helpers --------------------------------------------
  // matrix is a 16-element row-major array
  function rtToMat4(R, t) {
    return [
      R[0][0], R[0][1], R[0][2], t[0],
      R[1][0], R[1][1], R[1][2], t[1],
      R[2][0], R[2][1], R[2][2], t[2],
      0, 0, 0, 1,
    ];
  }

  // returns { R, t } from a 4x4 (row-major) array; translation = 4th column
  function mat4ToRt(m) {
    const R = [
      [m[0], m[1], m[2]],
      [m[4], m[5], m[6]],
      [m[8], m[9], m[10]],
    ];
    return { R, t: [m[3], m[7], m[11]] };
  }

  function applyRt(R, t, p) {
    return [
      R[0][0] * p[0] + R[0][1] * p[1] + R[0][2] * p[2] + t[0],
      R[1][0] * p[0] + R[1][1] * p[1] + R[1][2] * p[2] + t[1],
      R[2][0] * p[0] + R[2][1] * p[1] + R[2][2] * p[2] + t[2],
    ];
  }

  function invertRt(R, t) {
    const Rt = mat3Transpose(R);
    const ti = mat3MulVec(Rt, t).map((v) => -v);
    return { R: Rt, t: ti };
  }

  function isMat4RowMajor(m) {
    return Math.abs(m[12]) < 1e-12 && Math.abs(m[13]) < 1e-12 &&
           Math.abs(m[14]) < 1e-12 && Math.abs(m[15] - 1) < 1e-12;
  }

  // --- Horn's absolute orientation ----------------------------------------
  // src/dst: arrays of [x,y,z] (same length, >= 3). Returns
  // { R, t, rpy, matrix, rms, maxError, errors } where errors is the residual
  // per pair in metres (source mapped with the fitted transform).
  function solveRigid(src, dst) {
    const n = src.length;
    if (n !== dst.length) throw new Error('point count mismatch');
    if (n < 3) throw new Error('at least 3 point pairs are required');

    const cs = [0, 0, 0], ct = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      cs[0] += src[i][0]; cs[1] += src[i][1]; cs[2] += src[i][2];
      ct[0] += dst[i][0]; ct[1] += dst[i][1]; ct[2] += dst[i][2];
    }
    for (let k = 0; k < 3; k++) { cs[k] /= n; ct[k] /= n; }

    // S = sum (s - cs) (t - ct)^T
    const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    let spread = 0;
    for (let i = 0; i < n; i++) {
      const a = [src[i][0] - cs[0], src[i][1] - cs[1], src[i][2] - cs[2]];
      const b = [dst[i][0] - ct[0], dst[i][1] - ct[1], dst[i][2] - ct[2]];
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) S[r][c] += a[r] * b[c];
      }
      spread += a[0] * a[0] + a[1] * a[1] + a[2] * a[2];
    }
    // all source points (nearly) identical -> rotation undefined
    if (spread < 1e-12) throw new Error('source points are degenerate (all at one position)');

    const Sxx = S[0][0], Sxy = S[0][1], Sxz = S[0][2];
    const Syx = S[1][0], Syy = S[1][1], Syz = S[1][2];
    const Szx = S[2][0], Szy = S[2][1], Szz = S[2][2];
    const N = [
      [Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx],
      [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz],
      [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy],
      [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz],
    ];

    const { values, vectors } = jacobiEigen(N, 4);
    let best = 0;
    for (let i = 1; i < 4; i++) if (values[i] > values[best]) best = i;
    const q = [vectors[0][best], vectors[1][best], vectors[2][best], vectors[3][best]];
    const R = quatToMat3(q);
    const t = [
      ct[0] - (R[0][0] * cs[0] + R[0][1] * cs[1] + R[0][2] * cs[2]),
      ct[1] - (R[1][0] * cs[0] + R[1][1] * cs[1] + R[1][2] * cs[2]),
      ct[2] - (R[2][0] * cs[0] + R[2][1] * cs[1] + R[2][2] * cs[2]),
    ];

    // guard against a mirrored fit (never happens for a proper rotation fit,
    // but a degenerate input could produce one)
    if (det3(R) < 0) {
      const Rm = [[-R[0][0], -R[0][1], -R[0][2]],
                  [R[1][0], R[1][1], R[1][2]],
                  [R[2][0], R[2][1], R[2][2]]];
      return finish(Rm, t, src, dst);
    }
    return finish(R, t, src, dst);
  }

  function finish(R, t, src, dst) {
    const errors = new Array(src.length);
    let sum2 = 0;
    let maxError = 0;
    for (let i = 0; i < src.length; i++) {
      const p = applyRt(R, t, src[i]);
      const e = Math.hypot(p[0] - dst[i][0], p[1] - dst[i][1], p[2] - dst[i][2]);
      errors[i] = e;
      sum2 += e * e;
      if (e > maxError) maxError = e;
    }
    return {
      R,
      t,
      rpy: matToRpy(R),
      matrix: rtToMat4(R, t),
      rms: Math.sqrt(sum2 / src.length),
      maxError,
      errors,
    };
  }

  // residual of an arbitrary 4x4 transform against the pairs (used both after
  // solving and while the user edits the matrix by hand)
  function residuals(m, src, dst) {
    const { R, t } = mat4ToRt(m);
    const errors = new Array(src.length);
    let sum2 = 0;
    let maxError = 0;
    for (let i = 0; i < src.length; i++) {
      const p = applyRt(R, t, src[i]);
      const e = Math.hypot(p[0] - dst[i][0], p[1] - dst[i][1], p[2] - dst[i][2]);
      errors[i] = e;
      sum2 += e * e;
      if (e > maxError) maxError = e;
    }
    return { errors, rms: Math.sqrt(sum2 / src.length), maxError };
  }

  const API = {
    identity3,
    mat3MulVec,
    mat3Mul,
    mat3Transpose,
    det3,
    jacobiEigen,
    quatToMat3,
    mat3ToQuat,
    rpyToMat,
    matToRpy,
    rtToMat4,
    mat4ToRt,
    applyRt,
    invertRt,
    isMat4RowMajor,
    solveRigid,
    residuals,
  };

  if (typeof window !== 'undefined') window.CalibMath = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
