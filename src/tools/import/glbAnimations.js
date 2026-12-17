/**
 * Kings Lands — GLB Animation Extractor, Auto-Mapper & Clip Builder (pure data, no THREE dependency).
 * (src/tools/import/glbAnimations.js)
 *
 * Samples glTF animation channels (LINEAR, STEP, CUBICSPLINE) and emits `animations.keyframes` clips
 * compatible with Animator3D (relative quaternion `q` + Euler `rot` + optional root-motion `pos` delta).
 */

import { quatCanonical, quatInvert, quatMultiply, quatNormalize, quatSlerp, quatToEulerXYZ, eulerXYZToQuat } from '../studio/rotationMath.js';
import { classifyBoneName } from './glbToUnit.js';
import { simplifyTrack } from './keySimplify.js';

export const IMPORTABLE_CLIP_SLOTS = Object.freeze([
  { id: '', label: '— Skip / Do not import —' },
  { id: 'idle', label: 'idle (עמידה)' },
  { id: 'walk', label: 'walk (הליכה)' },
  { id: 'run', label: 'run (ריצה)' },
  { id: 'charge', label: 'charge (הסתערות)' },
  { id: 'retreat_run', label: 'retreat_run (נסיגה)' },
  { id: 'gallop', label: 'gallop (דהירה - פרשים)' },
  { id: 'attack_slash', label: 'attack_slash (תקיפת חרב/גרזן)' },
  { id: 'attack_thrust', label: 'attack_thrust (דקירת חנית)' },
  { id: 'shoot_bow', label: 'shoot_bow (ירי בקשת)' },
  { id: 'throw_javelin', label: 'throw_javelin (זריקת כידון)' },
  { id: 'attack_bash', label: 'attack_bash (מכת מגן)' },
  { id: 'block', label: 'block (הגנה/חסימה)' },
  { id: 'take_damage', label: 'take_damage (קבלת מכה)' },
  { id: 'knocked_down', label: 'knocked_down (נפילה/העפה)' },
  { id: 'die', label: 'die (מוות)' },
  { id: 'victory_cheer', label: 'victory_cheer (ניצחון)' },
  { id: 'switch_weapon', label: 'switch_weapon (החלפת נשק)' },
  { id: 'worker_build', label: 'worker_build (בנייה)' },
  { id: 'worker_chop', label: 'worker_chop (חטיבה)' },
  { id: 'worker_mine', label: 'worker_mine (חציבה)' }
]);

const LOCOMOTION_SLOTS = new Set(['idle', 'walk', 'run', 'charge', 'retreat_run', 'gallop']);
const WORKER_LOOP_SLOTS = new Set(['worker_build', 'worker_chop', 'worker_mine']);
const FULLBODY_ONCE_SLOTS = new Set(['die', 'knocked_down']);
const RANGED_SLOTS = new Set(['shoot_bow', 'throw_javelin']);
const MELEE_SLOTS = new Set(['attack_slash', 'attack_thrust', 'attack_bash']);

/** Strip common exporter prefixes/namespaces so mesh & animation GLBs match cleanly. */
export function normalizeGlbBoneName(rawName) {
  let s = String(rawName || '').trim();
  s = s.replace(/^.*[:|]/, '');
  s = s.replace(/^Armature[_-]?/i, '');
  s = s.replace(/^mixamorig\d*_?/i, '');
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Auto-guess a Kings Lands animation slot from an arbitrary glTF/Mixamo/Blender clip name. */
export function guessAnimationSlot(rawName) {
  const n = String(rawName || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!n) return '';
  if (/\b(die|death|dead|dying|perish|collapse)\b/.test(n)) return 'die';
  if (/\b(knock|knockdown|knocked|fall|ragdoll|stun|stumble)\b/.test(n)) return 'knocked_down';
  if (/\b(hit|hurt|damage|impact|pain|flinch|recoil)\b/.test(n)) return 'take_damage';
  if (/\b(block|guard|parry|defend|shield)\b/.test(n)) return 'block';
  if (/\b(bow|shoot|arrow|archery|draw|aim|fire|crossbow)\b/.test(n)) return 'shoot_bow';
  if (/\b(throw|javelin|toss|hurl|cast)\b/.test(n)) return 'throw_javelin';
  if (/\b(thrust|stab|poke|spear|lunge|pike)\b/.test(n)) return 'attack_thrust';
  if (/\b(bash|shove|slam|kick)\b/.test(n)) return 'attack_bash';
  if (/\b(attack|slash|swing|strike|cleave|sword|melee|fight|combat)\b/.test(n)) return 'attack_slash';
  if (/\b(retreat|flee|rout|escape)\b/.test(n)) return 'retreat_run';
  if (/\b(charge|sprint|dash|rush)\b/.test(n)) return 'charge';
  if (/\b(gallop|canter|trot)\b/.test(n)) return 'gallop';
  if (/\b(run|running|jog|jogging)\b/.test(n)) return 'run';
  if (/\b(walk|walking|march|marching|stride|patrol|move)\b/.test(n)) return 'walk';
  if (/\b(victory|cheer|celebrate|win|taunt)\b/.test(n)) return 'victory_cheer';
  if (/\b(switch|equip|sheathe|unsheathe|draw weapon)\b/.test(n)) return 'switch_weapon';
  if (/\b(chop|axe|wood|lumber)\b/.test(n)) return 'worker_chop';
  if (/\b(mine|pickaxe|dig|quarry)\b/.test(n)) return 'worker_mine';
  if (/\b(build|hammer|craft|work|repair)\b/.test(n)) return 'worker_build';
  if (/\b(idle|stand|breath|wait|rest|alert)\b/.test(n)) return 'idle';
  return '';
}

function findSegment(times, sec) {
  const n = times.length;
  if (n <= 1 || sec <= times[0]) return { i0: 0, i1: 0, alpha: 0, dt: 0 };
  if (sec >= times[n - 1]) return { i0: n - 1, i1: n - 1, alpha: 0, dt: 0 };
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= sec) lo = mid;
    else hi = mid;
  }
  const dt = times[hi] - times[lo];
  const alpha = dt > 1e-8 ? Math.max(0, Math.min(1, (sec - times[lo]) / dt)) : 0;
  return { i0: lo, i1: hi, alpha, dt };
}

/** Sample a glTF animation channel at time `sec`. Supports LINEAR, STEP, CUBICSPLINE. */
export function sampleChannelAt(channel, sec) {
  const { times, values, interpolation, path } = channel;
  const stride = path === 'rotation' ? 4 : 3;
  const isCubic = interpolation === 'CUBICSPLINE';
  const block = isCubic ? stride * 3 : stride;
  const { i0, i1, alpha, dt } = findSegment(times, sec);
  const valOffset = (idx) => idx * block + (isCubic ? stride : 0);

  if (i0 === i1 || interpolation === 'STEP') {
    const o = valOffset(i0);
    if (stride === 4) {
      return quatNormalize([values[o], values[o + 1], values[o + 2], values[o + 3]]);
    }
    return [values[o], values[o + 1], values[o + 2]];
  }

  if (isCubic) {
    const t = alpha;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    const p0 = i0 * block + stride;
    const b0 = i0 * block + stride * 2;
    const a1 = i1 * block;
    const p1 = i1 * block + stride;
    const out = new Array(stride);
    for (let k = 0; k < stride; k++) {
      out[k] = h00 * values[p0 + k] + h10 * dt * values[b0 + k] + h01 * values[p1 + k] + h11 * dt * values[a1 + k];
    }
    return stride === 4 ? quatNormalize(out) : out;
  }

  const o0 = valOffset(i0);
  const o1 = valOffset(i1);
  if (stride === 4) {
    const q0 = [values[o0], values[o0 + 1], values[o0 + 2], values[o0 + 3]];
    const q1 = [values[o1], values[o1 + 1], values[o1 + 2], values[o1 + 3]];
    return quatSlerp(q0, q1, alpha);
  }
  return [
    values[o0] + (values[o1] - values[o0]) * alpha,
    values[o0 + 1] + (values[o1 + 1] - values[o0 + 1]) * alpha,
    values[o0 + 2] + (values[o1 + 2] - values[o0 + 2]) * alpha
  ];
}

function collectJointNamesRecursive(tree, out = []) {
  for (const [k, node] of Object.entries(tree || {})) {
    out.push(k);
    if (node?.children) collectJointNamesRecursive(node.children, out);
  }
  return out;
}

/**
 * Build nodeIndex -> targetBone mapping from an animation GLB scene onto a target unit definition.
 */
function buildTargetBoneMatcher(animScene, unitDef, rotateYDeg = 0) {
  const targetBones = new Map(); // normalizedName -> { name, worldPosX, scaleToMeters, worldPreQuat }
  const isSkinned = unitDef?.type === 'skinned_3d' && Array.isArray(unitDef?.skeleton?.bones);

  if (isSkinned) {
    for (const b of unitDef.skeleton.bones) {
      const entry = {
        name: b.name,
        rawName: b.rawName || b.name,
        scaleToMeters: Number.isFinite(b.parentScaleToMeters) && b.parentScaleToMeters > 0 ? b.parentScaleToMeters : 1,
        posDeltaQuat: Array.isArray(b.posDeltaQuat) ? b.posDeltaQuat : [0, 0, 0, 1]
      };
      targetBones.set(normalizeGlbBoneName(b.name), entry);
      if (b.rawName) targetBones.set(normalizeGlbBoneName(b.rawName), entry);
    }
  } else {
    const names = collectJointNamesRecursive(unitDef?.hierarchy);
    for (const jn of names) {
      targetBones.set(normalizeGlbBoneName(jn), { name: jn, rawName: jn, scaleToMeters: 1, posDeltaQuat: [0, 0, 0, 1] });
    }
  }

  // Fallback canonical bone mapping when source animation uses e.g. Mixamo names and unit has canonical names
  const usedAnimNodes = (animScene.nodes || []).filter((n) => n.name);
  const rigHasThigh = usedAnimNodes.some((n) => /upleg|upperleg|thigh|femur/.test(classifyBoneName(n.name).compact));

  // Estimate overall height/scale if animation GLB came from Mixamo cm (Armature 0.01 scale etc.)
  let estimatedArmatureScale = 1;
  for (const n of animScene.nodes || []) {
    if (/armature/i.test(n.name) && Array.isArray(n.scale)) {
      const s = Math.abs(n.scale[0] || 1);
      if (s > 1e-5 && s < 0.5) { estimatedArmatureScale = s; break; }
    }
  }

  const mapNodeToTarget = (node) => {
    if (!node) return null;
    const direct = targetBones.get(normalizeGlbBoneName(node.name));
    if (direct) return direct;

    // Try canonical classification (e.g. mixamorig:LeftArm -> arm_L)
    const cls = classifyBoneName(node.name, rigHasThigh);
    if (!cls.part) return null;
    const raw = String(node.name).toLowerCase();
    let side = '';
    // The game's side is the POSITION of the limb (+x = "_R", same rule as the model import in glbToSkinnedUnit.js), not the word
    // "Left"/"Right" in its name: a Mixamo rig faces +z, so its "LeftArm" sits at +x and the model import names it arm_R.
    // Choosing by name here swapped the arms and legs of every clip that was matched through this fallback.
    if (node.world) {
      const yRad = ((rotateYDeg || 0) * Math.PI) / 180;
      const wx = node.world[12] * Math.cos(yRad) + node.world[14] * Math.sin(yRad);
      if (Math.abs(wx) > 1e-4) side = wx > 0 ? 'R' : 'L';
    }
    if (!side) {
      if (/(?:^|[^a-z])(left|lf|l)(?:$|[^a-z0-9])|_l$|\.l$/i.test(raw) || /left/i.test(raw)) side = 'L';
      else if (/(?:^|[^a-z])(right|rt|r)(?:$|[^a-z0-9])|_r$|\.r$/i.test(raw) || /right/i.test(raw)) side = 'R';
    }
    const isLimb = ['arm', 'forearm', 'hand', 'leg', 'shin', 'foot'].includes(cls.part);
    const canonName = isLimb && side ? `${cls.part}_${side}` : cls.part;
    return targetBones.get(normalizeGlbBoneName(canonName)) || (isSkinned ? null : (collectJointNamesRecursive(unitDef?.hierarchy).includes(canonName) ? { name: canonName, scaleToMeters: estimatedArmatureScale, posDeltaQuat: [0, 0, 0, 1] } : null));
  };

  return mapNodeToTarget;
}

/**
 * Which way does the animation file face compared with the character? Returns the Y rotation (degrees) that turns the animation's world
 * onto the character's, or null when it cannot be told (no shared left/right limb pairs).
 * The character's sides are fixed by position (+x = "_R"), so the vector from the animation's matching "_L" bone to its "_R" bone,
 * once turned by this angle, must point along +x. Needs no manual "faces backwards" tick and works for any model turn done at import.
 */
export function detectFacingYawDeg(animScene, unitDef) {
  const bones = unitDef?.skeleton?.bones;
  if (!Array.isArray(bones) || unitDef?.type !== 'skinned_3d') return null;
  const byNorm = new Map();
  for (const n of animScene?.nodes || []) if (n.name && n.world) byNorm.set(normalizeGlbBoneName(n.name), n);
  const nodeOf = (b) => byNorm.get(normalizeGlbBoneName(b.rawName || b.name)) || byNorm.get(normalizeGlbBoneName(b.name));
  const byName = new Map(bones.map((b) => [b.name, b]));
  // Shoulders are far apart (a stable left-right line); the hip joints sit close together and are often offset front/back, so legs
  // are only a fallback.
  for (const part of ['arm', 'leg']) {
    const l = byName.get(`${part}_L`), r = byName.get(`${part}_R`);
    const nl = l ? nodeOf(l) : null, nr = r ? nodeOf(r) : null;
    if (!nl || !nr || nl === nr) continue;
    const vx = nr.world[12] - nl.world[12], vz = nr.world[14] - nl.world[14];
    if (Math.hypot(vx, vz) < 1e-4) continue;
    // Rigs face along an axis, so snap to a quarter turn: a skewed pose or an uneven rest must not leave a few degrees of error.
    const deg = (Math.atan2(vz, vx) * 180) / Math.PI;
    const snapped = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
    return snapped > 180 ? snapped - 360 : snapped;
  }
  return null;
}

function rotateVecByQuat(v, q) {
  const [vx, vy, vz] = v;
  const [qx, qy, qz, qw] = q;
  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx
  ];
}

/**
 * Rotation retargeting onto a SKINNED unit, done in world space.
 *
 * Copying the animation's local delta (inverse(rest) * sample) only works when the animation skeleton and the character use the same
 * local bone axes. Files that went through Blender / another tool (re-oriented bones, an Armature node turned -90 deg) have different
 * axes, and then every limb swings around the wrong axis (arms go sideways instead of forward). Here the motion is measured as a WORLD
 * rotation away from the animation's rest pose, applied to the character's rest pose in world space, and only then turned back into
 * the character's local delta. Same axes -> same result as the local formula; different axes -> still correct.
 */
const vNorm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const vDot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vCross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const quatAxisAngle = (axis, a) => { const s = Math.sin(a / 2); return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(a / 2)]; };
/** Shortest rotation taking unit vector a onto unit vector b. */
function quatArc(a, b) {
  const d = vDot(a, b);
  if (d > 0.999999) return [0, 0, 0, 1];
  if (d < -0.999999) {
    const ax = vNorm(Math.abs(a[0]) < 0.9 ? vCross(a, [1, 0, 0]) : vCross(a, [0, 1, 0]));
    return quatAxisAngle(ax, Math.PI);
  }
  const c = vCross(a, b);
  return quatNormalize([c[0], c[1], c[2], 1 + d]);
}
/** Rotation angle of q about the (unit) axis n, ignoring the swing part. */
function twistAngleAbout(q, n) {
  const p = q[0] * n[0] + q[1] * n[1] + q[2] * n[2];
  return 2 * Math.atan2(p, q[3]);
}
const POSE_MISMATCH_RAD = (8 * Math.PI) / 180;

function createSkinnedRotationRetargeter(animScene, srcAnim, unitDef, byBone, rotYRad) {
  const animNodes = animScene.nodes || [];
  const rotChByNode = new Map();
  for (const ch of srcAnim.channels) if (ch.path === 'rotation' && !rotChByNode.has(ch.targetNode)) rotChByNode.set(ch.targetNode, ch);
  const IDQ = [0, 0, 0, 1];

  const localAnim = (i, t) => {
    const ch = t == null ? null : rotChByNode.get(i);
    return ch ? sampleChannelAt(ch, t) : quatNormalize(animNodes[i]?.rotation || IDQ);
  };
  const worldCache = new Map();           // `${t}|${node}` -> quat
  const animWorld = (i, t) => {
    if (i < 0 || !animNodes[i]) return IDQ;
    const key = `${t}|${i}`;
    let q = worldCache.get(key);
    if (!q) {
      const par = animNodes[i].parent;
      q = quatNormalize(par >= 0 ? quatMultiply(animWorld(par, t), localAnim(i, t)) : localAnim(i, t));
      worldCache.set(key, q);
    }
    return q;
  };

  const bones = new Map((unitDef.skeleton.bones || []).map((b) => [b.name, b]));
  const restWorldCache = new Map();
  const charRestWorld = (name) => {
    let q = restWorldCache.get(name);
    if (!q) {
      const b = bones.get(name);
      const local = quatNormalize(b?.q || IDQ);
      q = b?.parent && bones.has(b.parent) ? quatNormalize(quatMultiply(charRestWorld(b.parent), local)) : local;
      restWorldCache.set(name, q);
    }
    return q;
  };
  const yq = rotYRad ? [0, Math.sin(rotYRad / 2), 0, Math.cos(rotYRad / 2)] : null;
  const yqInv = yq ? quatInvert(yq) : null;
  const childrenOf = new Map();
  for (const b of unitDef.skeleton.bones || []) if (b.parent) { if (!childrenOf.has(b.parent)) childrenOf.set(b.parent, []); childrenOf.get(b.parent).push(b); }
  const AIM_PARTS = new Set(['arm', 'forearm', 'leg', 'shin']);
  const aimCache = new Map();
  /** For limbs whose rest direction differs from the animation's: both "toward the next joint" directions in their own frames. */
  const aimInfo = (name, bucket) => {
    if (aimCache.has(name)) return aimCache.get(name);
    let res = null;
    const b = bones.get(name);
    const cls = classifyBoneName(b?.rawName || name, true);
    const isShoulder = /shoulder|clavicle|collar/.test(cls.compact || '');
    if (b && (AIM_PARTS.has(cls.part) || isShoulder)) {
      let kid = null;
      for (const c of childrenOf.get(name) || []) {
        const cb = byBone.get(c.name);
        if (!cb) continue;
        const len = Math.hypot(c.pos?.[0] || 0, c.pos?.[1] || 0, c.pos?.[2] || 0);
        if (!kid || len > kid.len) kid = { c, cb, len };
      }
      const at = kid ? animNodes[kid.cb.node.index]?.translation : null;
      if (kid && kid.len > 1e-5 && at && Math.hypot(at[0], at[1], at[2]) > 1e-9) {
        const animChildDir = vNorm(at);
        const charChildDir = vNorm(kid.c.pos);
        const dirA0 = vNorm(rotateVecByQuat(animChildDir, animWorld(bucket.node.index, null)));
        const dirC0 = vNorm(rotateVecByQuat(charChildDir, charRestWorld(name)));
        const dirA0y = yq ? rotateVecByQuat(dirA0, yq) : dirA0;
        if (Math.acos(Math.max(-1, Math.min(1, vDot(dirA0y, dirC0)))) > POSE_MISMATCH_RAD) res = { animChildDir, charChildDir };
      }
    }
    aimCache.set(name, res);
    return res;
  };
  const charCache = new Map();
  const charWorld = (name, t) => {
    const key = `${t}|${name}`;
    let q = charCache.get(key);
    if (q) return q;
    const b = bones.get(name);
    const bucket = byBone.get(name);
    const aim = bucket ? aimInfo(name, bucket) : null;
    if (aim) {
      // Pose-independent: the limb must POINT where the animation's limb points at time t (the character may stand in a
      // different rest pose than the animation file, e.g. T-pose vs arms-down), keeping the animation's twist.
      const idx = bucket.node.index;
      let dirA = vNorm(rotateVecByQuat(aim.animChildDir, animWorld(idx, t)));
      if (yq) dirA = rotateVecByQuat(dirA, yq);
      const cw0 = charRestWorld(name);
      const dirC0 = vNorm(rotateVecByQuat(aim.charChildDir, cw0));
      let d = quatMultiply(animWorld(idx, t), quatInvert(animWorld(idx, null)));
      if (yq) d = quatMultiply(quatMultiply(yq, d), yqInv);
      const twist = twistAngleAbout(d, dirC0);
      q = quatNormalize(quatMultiply(quatMultiply(quatArc(dirC0, dirA), quatAxisAngle(dirC0, twist)), cw0));
    } else if (bucket) {
      const idx = bucket.node.index;
      const par = animNodes[idx]?.parent ?? -1;
      const A0 = animWorld(idx, null);
      const K = quatMultiply(quatInvert(yq ? quatMultiply(yq, A0) : A0), charRestWorld(name));   // animation bone frame -> character bone frame
      if (b?.parent && bones.has(b.parent) && par >= 0) {
        // Parent-relative: the bone keeps its own rest bend against its (already moved) parent and adds only the animation's local change.
        // (Otherwise a hand / finger / head would keep its absolute rest orientation while the arm swings away from it.)
        const rel = (tt) => quatMultiply(quatInvert(animWorld(par, tt)), animWorld(idx, tt));
        const delta = quatMultiply(quatInvert(rel(null)), rel(t));
        const dl = quatNormalize(quatMultiply(quatMultiply(quatInvert(K), delta), K));
        q = quatNormalize(quatMultiply(quatMultiply(charWorld(b.parent, t), quatNormalize(b.q || IDQ)), dl));
      } else {
        let d = quatMultiply(animWorld(idx, t), quatInvert(A0));                          // root: world rotation away from the animation's rest
        if (yq) d = quatMultiply(quatMultiply(yq, d), yqInv);
        q = quatNormalize(quatMultiply(d, charRestWorld(name)));
      }
    } else if (b?.parent && bones.has(b.parent)) {
      q = quatNormalize(quatMultiply(charWorld(b.parent, t), quatNormalize(b.q || IDQ)));  // not animated: follows its parent rigidly
    } else {
      q = charRestWorld(name);
    }
    charCache.set(key, q);
    return q;
  };
  /** The character's local rotation delta (to be applied as rest * delta) of `name` at time t. */
  return (name, t) => {
    const b = bones.get(name);
    if (!b) return IDQ;
    const world = charWorld(name, t);
    const local = b.parent && bones.has(b.parent) ? quatMultiply(quatInvert(charWorld(b.parent, t)), world) : world;
    return quatCanonical(quatNormalize(quatMultiply(quatInvert(quatNormalize(b.q || IDQ)), local)));
  };
}

/** Constant vertical shift (metres) that puts the lowest foot of a locomotion cycle on the same ground level as the rest pose. */
export function computeFootGroundOffset(unitDef, byBone, deltaAt, samplePos, rootMotionMode, dur, samples = 24) {
  const bones = unitDef?.skeleton?.bones || [];
  const feet = bones.filter((b) => /foot|toe/i.test(b.rawName || b.name));
  if (!feet.length) return 0;
  const idx = new Map(bones.map((b, i) => [b.name, i]));
  const order = bones.map((_, i) => i);
  const rootBone = bones.find((b) => !b.parent || !idx.has(b.parent));
  const IDQ = [0, 0, 0, 1];
  const minFootY = (t) => {
    const wq = new Array(bones.length), wp = new Array(bones.length);
    for (const i of order) {                        // bones are stored parents-first
      const b = bones[i];
      const d = t == null ? IDQ : deltaAt(b.name, t);
      const local = quatMultiply(quatNormalize(b.q || IDQ), d);
      let pos = b.pos || [0, 0, 0];
      if (b === rootBone && t != null) {
        const bucket = byBone.get(b.name);
        if (bucket?.posCh && rootMotionMode !== 'none') { const dp = samplePos(bucket, true, t); pos = [pos[0] + dp[0], pos[1] + dp[1], pos[2] + dp[2]]; }
      }
      if (b.parent && idx.has(b.parent)) {
        const pi = idx.get(b.parent);
        wq[i] = quatNormalize(quatMultiply(wq[pi], local));
        const r = rotateVecByQuat(pos, wq[pi]);
        wp[i] = [wp[pi][0] + r[0], wp[pi][1] + r[1], wp[pi][2] + r[2]];
      } else { wq[i] = quatNormalize(local); wp[i] = [pos[0], pos[1], pos[2]]; }
    }
    return Math.min(...feet.map((f) => wp[idx.get(f.name)][1]));
  };
  const rest = minFootY(null);
  let lowest = Infinity;
  for (let i = 0; i < samples; i++) lowest = Math.min(lowest, minFootY((i / samples) * dur));
  const off = rest - lowest;
  return Number.isFinite(off) && Math.abs(off) > 0.003 && Math.abs(off) < 0.6 ? off : 0;
}

const r4 = (v) => Math.round(v * 1e4) / 1e4 + 0;
const r5 = (v) => Math.round(v * 1e5) / 1e5 + 0;

/**
 * Convert selected glTF animation clips into Kings Lands keyframe clips.
 *
 * @param {Awaited<ReturnType<import('./glbReader.js').readGlb>>} animScene
 * @param {Array<{ clipIndex: number, targetSlot: string, rootMotionMode?: 'bob_only'|'full'|'none' }>} mappings
 * @param {object} unitDef
 * @param {{ clipKeyFn?: (slot: string) => string, maxKeysPerTrack?: number }} [opts]
 * @returns {Record<string, object>} map of clipKey -> keyframe clip
 */
export function buildKeyframeClipsFromGlb(animScene, mappings, unitDef, opts = {}) {
  const clips = {};
  const anims = animScene?.animations || [];
  // Skinned targets: work out the facing from the rigs themselves (opts.extraYawDeg = optional manual correction on top).
  let rotateYDeg = opts.rotateYDeg || 0;
  if (opts.autoFacing) {
    const auto = detectFacingYawDeg(animScene, unitDef);
    if (auto != null) rotateYDeg = auto + (opts.extraYawDeg || 0);
  }
  const matcher = buildTargetBoneMatcher(animScene, unitDef, rotateYDeg);
  const maxKeys = Math.max(8, opts.maxKeysPerTrack ?? 36);
  const clipKeyFn = opts.clipKeyFn || ((slot) => slot);
  const isSkinnedTarget = unitDef?.type === 'skinned_3d' && Array.isArray(unitDef?.skeleton?.bones);
  const rotYRad = rotateYDeg ? (rotateYDeg * Math.PI) / 180 : 0;
  const cosY = rotYRad ? Math.cos(rotYRad) : 1;
  const sinY = rotYRad ? Math.sin(rotYRad) : 0;

  for (const mapEntry of mappings || []) {
    const slot = mapEntry?.targetSlot ?? mapEntry?.slot;
    if (!slot) continue;
    const clipIdx = (mapEntry?.clipIndex ?? mapEntry?.index) | 0;
    const srcAnim = anims[clipIdx];
    if (!srcAnim || !Array.isArray(srcAnim.channels) || !srcAnim.channels.length) continue;

    const dur = Math.max(0.05, Number(srcAnim.duration) || 1.0);
    // Group channels by target bone name
    const byBone = new Map();
    for (const ch of srcAnim.channels) {
      if (ch.path !== 'rotation' && ch.path !== 'translation') continue;
      const node = animScene.nodes?.[ch.targetNode];
      const match = matcher(node);
      if (!match) continue;
      let bucket = byBone.get(match.name);
      if (!bucket) {
        bucket = { match, node, rotCh: null, posCh: null };
        byBone.set(match.name, bucket);
      }
      if (ch.path === 'rotation' && !bucket.rotCh) bucket.rotCh = ch;
      if (ch.path === 'translation' && !bucket.posCh) bucket.posCh = ch;
    }

    const retargetRot = isSkinnedTarget ? createSkinnedRotationRetargeter(animScene, srcAnim, unitDef, byBone, rotYRad) : null;
    const rootMotionMode = mapEntry.rootMotionMode || (LOCOMOTION_SLOTS.has(slot) ? 'bob_only' : 'full');
    const tracks = {};

    const samplePos = (bucket, isRootBone, tSec) => {
      const { match, node, posCh } = bucket;
      const restPos = node.translation || [0, 0, 0];
      const scaleToMeters = match.scaleToMeters || 1;
      const pSample = sampleChannelAt(posCh, tSec);
      const rawDelta = [(pSample[0] - restPos[0]) * scaleToMeters, (pSample[1] - restPos[1]) * scaleToMeters, (pSample[2] - restPos[2]) * scaleToMeters];
      let rotDelta = rotateVecByQuat(rawDelta, match.posDeltaQuat || [0, 0, 0, 1]);
      if (rotYRad) {
        rotDelta = [rotDelta[0] * cosY + rotDelta[2] * sinY, rotDelta[1], -rotDelta[0] * sinY + rotDelta[2] * cosY];
      }
      return isRootBone && rootMotionMode === 'bob_only' ? [0, rotDelta[1], 0] : rotDelta;
    };
    // Feet on the ground: the character's legs / proportions differ from the animation's, so lift or lower the whole body by one
    // constant so that the lowest foot of the cycle touches the ground exactly like the character's own rest pose does.
    let groundOffset = 0;
    if (retargetRot && opts.groundFeet !== false && LOCOMOTION_SLOTS.has(slot)) {
      groundOffset = computeFootGroundOffset(unitDef, byBone, retargetRot, samplePos, rootMotionMode, dur);
    }

    for (const [boneName, bucket] of byBone.entries()) {
      const { match, node, rotCh, posCh } = bucket;
      const isRootBone = boneName === 'pelvis' || normalizeGlbBoneName(boneName) === 'hips';

      // Collect candidate timestamps from existing channel keys (or uniform resample if super dense)
      const timeSet = new Set([0, dur]);
      for (const ch of [rotCh, posCh]) {
        if (!ch) continue;
        for (let i = 0; i < ch.times.length; i++) {
          const tSec = Math.max(0, Math.min(dur, ch.times[i]));
          timeSet.add(tSec);
        }
      }
      let timesSec = [...timeSet].sort((a, b) => a - b);
      // Deduplicate timestamps within 1ms
      const dedup = [];
      for (const t of timesSec) {
        if (!dedup.length || t - dedup[dedup.length - 1] > 0.002) dedup.push(t);
      }
      if (dedup[dedup.length - 1] < dur - 0.002) dedup[dedup.length - 1] = dur;
      timesSec = dedup;

      if (timesSec.length > maxKeys) {
        const resampled = [];
        for (let i = 0; i < maxKeys; i++) resampled.push((i / (maxKeys - 1)) * dur);
        timesSec = resampled;
      }

      const restQ = quatNormalize(node.rotation || [0, 0, 0, 1]);
      const restQInv = quatInvert(restQ);
      const restPos = node.translation || [0, 0, 0];
      const scaleToMeters = match.scaleToMeters || 1;
      const deltaQ = match.posDeltaQuat || [0, 0, 0, 1];

      const track = [];
      let anyRot = false;
      let anyPos = false;

      for (const tSec of timesSec) {
        const normT = Math.max(0, Math.min(1, dur > 1e-6 ? tSec / dur : 0));
        let qRel = [0, 0, 0, 1];
        let rot = [0, 0, 0];
        let pos = [0, 0, 0];

        if (rotCh) {
          const qSample = sampleChannelAt(rotCh, tSec);
          qRel = retargetRot ? retargetRot(boneName, tSec) : quatCanonical(quatMultiply(restQInv, qSample));
          rot = quatToEulerXYZ(qRel);
          if (Math.abs(qRel[0]) + Math.abs(qRel[1]) + Math.abs(qRel[2]) > 1e-4) anyRot = true;
        }
        if (posCh && !(isRootBone && rootMotionMode === 'none')) {
          pos = samplePos(bucket, isRootBone, tSec);
          if (isRootBone && groundOffset) pos = [pos[0], pos[1] + groundOffset, pos[2]];
          if (Math.hypot(pos[0], pos[1], pos[2]) > 1e-4) anyPos = true;
        } else if (isRootBone && groundOffset) {
          pos = [0, groundOffset, 0];
          anyPos = true;
        }

        track.push({
          t: Math.round(normT * 1000) / 1000,
          rot: [r4(rot[0]), r4(rot[1]), r4(rot[2])],
          pos: [r4(pos[0]), r4(pos[1]), r4(pos[2])],
          q: [r5(qRel[0]), r5(qRel[1]), r5(qRel[2]), r5(qRel[3])],
          easing: 'linear',
          rotKey: Boolean(rotCh),
          posKey: Boolean((posCh && !(isRootBone && rootMotionMode === 'none')) || (isRootBone && groundOffset))
        });
      }

      if (!anyRot && !anyPos) continue;
      // Clean static flags on properties that never changed
      for (const kf of track) {
        if (!anyRot) { kf.rot = [0, 0, 0]; kf.q = [0, 0, 0, 1]; kf.rotKey = false; }
        if (!anyPos) { kf.pos = [0, 0, 0]; kf.posKey = false; }
      }
      if (!anyPos && track.length > 2) {
        // Check rot is actually animating
        const first = track[0].q;
        const variesRot = track.some((k) => Math.abs(k.q[0] - first[0]) + Math.abs(k.q[1] - first[1]) + Math.abs(k.q[2] - first[2]) > 1e-4);
        if (!variesRot) {
          for (const k of track) k.rotKey = false;
        }
      }
      const slim = opts.simplify === false ? track : simplifyTrack(track, opts.simplifyTolerance);
      if (slim.length) tracks[boneName] = slim;
    }

    if (!Object.keys(tracks).length) continue;

    const layer = LOCOMOTION_SLOTS.has(slot)
      ? 'lowerBody'
      : FULLBODY_ONCE_SLOTS.has(slot)
        ? 'fullBody'
        : 'upperBody';
    const loop = LOCOMOTION_SLOTS.has(slot) || WORKER_LOOP_SLOTS.has(slot);
    const clampWhenFinished = FULLBODY_ONCE_SLOTS.has(slot);
    const events = [];
    if (MELEE_SLOTS.has(slot) || WORKER_LOOP_SLOTS.has(slot)) {
      events.push({ time: Math.round(dur * 0.52 * 100) / 100, type: 'hit' });
    } else if (RANGED_SLOTS.has(slot)) {
      events.push({ time: Math.round(dur * 0.65 * 100) / 100, type: 'release' });
    }

    const key = clipKeyFn(slot);
    clips[key] = {
      name: key,
      mode: 'keyframes',
      layer,
      duration: Math.round(dur * 1000) / 1000,
      loop,
      ...(clampWhenFinished ? { clampWhenFinished: true } : {}),
      tracks,
      events
    };
  }

  // Ensure every clip key has tracks compatible with euler fallback just in case
  void eulerXYZToQuat;
  return clips;
}
