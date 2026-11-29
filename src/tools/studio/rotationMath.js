/**
 * Pure quaternion & Euler ('XYZ') rotation math helpers shared by Studio & Runtime Animator.
 * Zero Three.js or DOM dependencies so unit tests & headless tools can run directly in Node.
 */

const EPS = 1e-7;

/**
 * Convert intrinsic 'XYZ' Euler angles [rx, ry, rz] (matching Three.js Euler order 'XYZ')
 * into a unit quaternion [x, y, z, w].
 */
export function eulerXYZToQuat(rot = [0, 0, 0], out = null) {
  const rx = (rot?.[0] || 0) * 0.5;
  const ry = (rot?.[1] || 0) * 0.5;
  const rz = (rot?.[2] || 0) * 0.5;

  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);

  const qx = sx * cy * cz + cx * sy * sz;
  const qy = cx * sy * cz - sx * cy * sz;
  const qz = cx * cy * sz + sx * sy * cz;
  const qw = cx * cy * cz - sx * sy * sz;

  const res = out || [0, 0, 0, 1];
  res[0] = qx;
  res[1] = qy;
  res[2] = qz;
  res[3] = qw;
  return res;
}

/** Normalize quaternion [x, y, z, w] -> [x, y, z, w]. */
export function quatNormalize(q, out = null) {
  const x = q?.[0] || 0;
  const y = q?.[1] || 0;
  const z = q?.[2] || 0;
  const w = q?.[3] ?? 1;
  const len = Math.hypot(x, y, z, w);
  const res = out || [0, 0, 0, 1];
  if (len < EPS) {
    res[0] = 0; res[1] = 0; res[2] = 0; res[3] = 1;
    return res;
  }
  const inv = 1 / len;
  res[0] = x * inv;
  res[1] = y * inv;
  res[2] = z * inv;
  res[3] = w * inv;
  return res;
}

/** Canonicalize quaternion sign so qw >= 0 (helps consistency; slerp always takes shortest arc). */
export function quatCanonical(q, out = null) {
  const n = quatNormalize(q, out);
  if (n[3] < 0) {
    n[0] = -n[0]; n[1] = -n[1]; n[2] = -n[2]; n[3] = -n[3];
  }
  return n;
}

/** Conjugate / inverse of a unit quaternion [x, y, z, w]. */
export function quatInvert(q, out = null) {
  const res = out || [0, 0, 0, 1];
  res[0] = -(q?.[0] || 0);
  res[1] = -(q?.[1] || 0);
  res[2] = -(q?.[2] || 0);
  res[3] = q?.[3] ?? 1;
  return res;
}

/** Hamilton product a * b of two quaternions [x, y, z, w]. */
export function quatMultiply(a, b, out = null) {
  const ax = a?.[0] || 0, ay = a?.[1] || 0, az = a?.[2] || 0, aw = a?.[3] ?? 1;
  const bx = b?.[0] || 0, by = b?.[1] || 0, bz = b?.[2] || 0, bw = b?.[3] ?? 1;
  const res = out || [0, 0, 0, 1];
  res[0] = aw * bx + ax * bw + ay * bz - az * by;
  res[1] = aw * by - ax * bz + ay * bw + az * bx;
  res[2] = aw * bz + ax * by - ay * bx + az * bw;
  res[3] = aw * bw - ax * bx - ay * by - az * bz;
  return quatNormalize(res, res);
}

/** Convert unit quaternion [x, y, z, w] to intrinsic 'XYZ' Euler angles [rx, ry, rz] (matches Three.js). */
export function quatToEulerXYZ(q, out = null) {
  const n = quatNormalize(q);
  const x = n[0], y = n[1], z = n[2], w = n[3];

  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;

  const m11 = 1 - (yy + zz);
  const m12 = xy - wz;
  const m13 = xz + wy;
  const m22 = 1 - (xx + zz);
  const m23 = yz - wx;
  const m32 = yz + wx;
  const m33 = 1 - (xx + yy);

  const clamped13 = Math.max(-1, Math.min(1, m13));
  const ry = Math.asin(clamped13);
  let rx;
  let rz;
  if (Math.abs(clamped13) < 0.9999999) {
    rx = Math.atan2(-m23, m33);
    rz = Math.atan2(-m12, m11);
  } else {
    rx = Math.atan2(m32, m22);
    rz = 0;
  }
  const res = out || [0, 0, 0];
  res[0] = rx;
  res[1] = ry;
  res[2] = rz;
  return res;
}

/** Shortest-arc spherical linear interpolation between unit quaternions a and b at t in [0, 1]. */
export function quatSlerp(a, b, t, out = null) {
  const res = out || [0, 0, 0, 1];
  const u = Math.max(0, Math.min(1, t));
  if (u <= 0) return quatNormalize(a, res);
  if (u >= 1) return quatNormalize(b, res);

  const ax = a?.[0] || 0, ay = a?.[1] || 0, az = a?.[2] || 0, aw = a?.[3] ?? 1;
  let bx = b?.[0] || 0, by = b?.[1] || 0, bz = b?.[2] || 0, bw = b?.[3] ?? 1;

  let cosHalfTheta = ax * bx + ay * by + az * bz + aw * bw;
  if (cosHalfTheta < 0) {
    bx = -bx; by = -by; bz = -bz; bw = -bw;
    cosHalfTheta = -cosHalfTheta;
  }
  if (cosHalfTheta >= 1.0 - 1e-6) {
    res[0] = ax + (bx - ax) * u;
    res[1] = ay + (by - ay) * u;
    res[2] = az + (bz - az) * u;
    res[3] = aw + (bw - aw) * u;
    return quatNormalize(res, res);
  }
  const sinHalfTheta = Math.sqrt(Math.max(0, 1.0 - cosHalfTheta * cosHalfTheta));
  if (sinHalfTheta < 1e-5) {
    res[0] = 0.5 * (ax + bx);
    res[1] = 0.5 * (ay + by);
    res[2] = 0.5 * (az + bz);
    res[3] = 0.5 * (aw + bw);
    return quatNormalize(res, res);
  }
  const halfTheta = Math.atan2(sinHalfTheta, cosHalfTheta);
  const ratioA = Math.sin((1 - u) * halfTheta) / sinHalfTheta;
  const ratioB = Math.sin(u * halfTheta) / sinHalfTheta;
  res[0] = ax * ratioA + bx * ratioB;
  res[1] = ay * ratioA + by * ratioB;
  res[2] = az * ratioA + bz * ratioB;
  res[3] = aw * ratioA + bw * ratioB;
  return res;
}

/** Dot product of two quaternions [x, y, z, w]. */
export function quatDot(a, b) {
  return (
    (a?.[0] || 0) * (b?.[0] || 0) +
    (a?.[1] || 0) * (b?.[1] || 0) +
    (a?.[2] || 0) * (b?.[2] || 0) +
    (a?.[3] ?? 1) * (b?.[3] ?? 1)
  );
}

/** Rotate 3D vector [x, y, z] by unit quaternion [x, y, z, w]. */
export function rotateVecByQuat(v, q, out = null) {
  const vx = v?.[0] || 0, vy = v?.[1] || 0, vz = v?.[2] || 0;
  const qx = q?.[0] || 0, qy = q?.[1] || 0, qz = q?.[2] || 0, qw = q?.[3] ?? 1;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  const res = out || [0, 0, 0];
  res[0] = vx + qw * tx + (qy * tz - qz * ty);
  res[1] = vy + qw * ty + (qz * tx - qx * tz);
  res[2] = vz + qw * tz + (qx * ty - qy * tx);
  return res;
}

const _eulSyncScratch = [0, 0, 0];

/**
 * Apply unit quaternion [x, y, z, w] onto a Three.js Object3D (or mock Object3D).
 * Ensures mock objects without Quaternion->_onChange Euler syncing also update .rotation.
 */
export function applyObjectQuat(obj, q) {
  if (!obj || !q) return;
  const x = q[0] || 0, y = q[1] || 0, z = q[2] || 0, w = q[3] ?? 1;
  if (obj.quaternion) {
    if (typeof obj.quaternion.set === 'function') obj.quaternion.set(x, y, z, w);
    else {
      obj.quaternion.x = x;
      obj.quaternion.y = y;
      obj.quaternion.z = z;
      obj.quaternion.w = w;
    }
  }
  if (obj.rotation && !obj.quaternion?._onChangeCallback) {
    quatToEulerXYZ(q, _eulSyncScratch);
    if (typeof obj.rotation.set === 'function') {
      obj.rotation.set(_eulSyncScratch[0], _eulSyncScratch[1], _eulSyncScratch[2]);
    } else {
      obj.rotation.x = _eulSyncScratch[0];
      obj.rotation.y = _eulSyncScratch[1];
      obj.rotation.z = _eulSyncScratch[2];
    }
  }
}

/** Relative quaternion q_rel = q_rest^-1 * q_pose (normalized, w >= 0). */
export function relativeQuat(qRest, qPose, out = null) {
  const inv = quatInvert(qRest);
  return quatCanonical(quatMultiply(inv, qPose, out), out);
}

/** Compose rest quaternion and relative quaternion: q_goal = q_rest * q_rel. */
export function composeQuat(qRest, qRel, out = null) {
  return quatMultiply(qRest, qRel, out);
}

/**
 * Rotate quaternion around an orthonormal local axis (0|'x', 1|'y', 2|'z') by deltaRad.
 * Avoids Euler gimbal lock so Y and Z sliders always spin orthogonal axes.
 */
export function applyOrthogonalAxisDelta(quat, axisIndex, deltaRad, space = 'local') {
  const idx = axisIndex === 'x' ? 0 : axisIndex === 'y' ? 1 : axisIndex === 'z' ? 2 : axisIndex;
  const half = (deltaRad || 0) * 0.5;
  const s = Math.sin(half);
  const c = Math.cos(half);
  const dq = [
    idx === 0 ? s : 0,
    idx === 1 ? s : 0,
    idx === 2 ? s : 0,
    c
  ];
  return space === 'world' ? quatMultiply(dq, quat) : quatMultiply(quat, dq);
}

/** Normalize angle into (-180, 180] degrees near reference angle to avoid ±180 jumps in UI. */
export function unwrapDegNear(deg, prevDeg = null) {
  let d = Number(deg) || 0;
  if (prevDeg === null || !Number.isFinite(prevDeg)) {
    while (d > 180) d -= 360;
    while (d <= -180) d += 360;
    return d;
  }
  while (d - prevDeg > 180) d -= 360;
  while (d - prevDeg < -180) d += 360;
  return d;
}
