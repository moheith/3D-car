/**
 * @file src/character.js
 * @description Seated Driver Analytical 2-Bone Steering IK + Cockpit Head Hiding,
 * and Free-Roam Walking Driver Animation/Collision Controller for Apex Sovereign GT.
 *
 * Implements `CharacterSystemContract` from `src/contracts.js`:
 * - Loads `driver_seated.glb` (67-bone skinned armature, `carChassis` local coords)
 *   with analytical 2-bone Shoulder->Elbow->Hand IK gripping 9 & 3 o'clock on the
 *   steering wheel (`VEHICLE_SPECS.steeringWheelPos`), torso/head apex G-lean, and
 *   selective cockpit head/hair/eyes/teeth/glasses hiding (`hideHead`).
 * - Loads `Character_Human.glb` (67-bone skinned armature, `-Z` forward, `minY = 0`)
 *   with `THREE.AnimationMixer` smooth `crossFadeTo` across `Idle`, `Walk`, `Run`,
 *   terrain grounding via `queryTrackSurface`, and solid OBB + obstacle collision.
 */

import * as THREE from '../lib/three.module.min.js';
import { GLTFLoader } from '../lib/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from '../lib/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from '../lib/addons/libs/meshopt_decoder.module.js';
import {
    CIRCUIT_CONSTANTS,
    VEHICLE_SPECS,
    queryTrackSurface,
    resolveObstacleCollision,
    SIM_EVENTS,
    SimBus
} from './contracts.js';

const HEAD_NODE_REGEX = /head|hair|eye|teeth|sunglasses/i;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const LOCAL_Y_AXIS = new THREE.Vector3(0, 1, 0);

function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

function wrapAngle(a) {
    let x = a;
    while (x > Math.PI) x -= Math.PI * 2;
    while (x < -Math.PI) x += Math.PI * 2;
    return x;
}

/**
 * Resolves solid 2D oriented bounding-box pushout for the player car against a circle.
 * Prevents the walking character from passing through the car body while sliding smoothly
 * along doors and fenders.
 */
function resolveCarOBBCollision(pos, walkerRadius, carRoot, halfW = 1.12, halfL = 2.35) {
    if (!carRoot) return false;
    const cx = carRoot.position ? carRoot.position.x : carRoot.x;
    const cz = carRoot.position ? carRoot.position.z : carRoot.z;
    if (typeof cx !== 'number' || typeof cz !== 'number') return false;
    const yaw = carRoot.rotation ? carRoot.rotation.y : (carRoot.yaw || 0.0);

    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    // Transform world delta into carRoot local XZ frame (local -Z = forward, +X = right)
    const dx = pos.x - cx;
    const dz = pos.z - cz;
    const lx = dx * cosY - dz * sinY;
    const lz = dx * sinY + dz * cosY;

    const clx = clamp(lx, -halfW, halfW);
    const clz = clamp(lz, -halfL, halfL);
    const ex = lx - clx;
    const ez = lz - clz;
    const distSq = ex * ex + ez * ez;

    if (distSq >= walkerRadius * walkerRadius) return false;

    let pushLX = 0.0;
    let pushLZ = 0.0;
    if (distSq > 1e-8) {
        const dist = Math.sqrt(distSq);
        const pen = walkerRadius - dist;
        pushLX = (ex / dist) * pen;
        pushLZ = (ez / dist) * pen;
    } else {
        // Center inside box: eject out nearest edge
        const dLeft = lx + halfW;
        const dRight = halfW - lx;
        const dFront = lz + halfL;
        const dRear = halfL - lz;
        const m = Math.min(dLeft, dRight, dFront, dRear);
        if (m === dLeft) pushLX = -(dLeft + walkerRadius);
        else if (m === dRight) pushLX = dRight + walkerRadius;
        else if (m === dFront) pushLZ = -(dFront + walkerRadius);
        else pushLZ = dRear + walkerRadius;
    }

    // Rotate pushout vector back to world XZ
    pos.x += pushLX * cosY + pushLZ * sinY;
    pos.z += -pushLX * sinY + pushLZ * cosY;
    return true;
}

/**
 * Creates the seated driver + walking character subsystem matching `CharacterSystemContract`.
 *
 * @param {THREE.Scene} scene
 * @param {typeof SimBus} [simBus=SimBus]
 * @param {Object|null} [shaderSystem=null]
 */
export function createCharacterSystem(scene, simBus = SimBus, shaderSystem = null) {
    const bus = simBus || SimBus;

    const seatedDriver = new THREE.Group();
    seatedDriver.name = 'seatedDriverGroup';

    const walkerGroup = new THREE.Group();
    walkerGroup.name = 'walkerCharacterGroup';
    walkerGroup.visible = false;
    walkerGroup.rotation.order = 'YXZ';

    const spawn = CIRCUIT_CONSTANTS.PLAYER_SPAWN;
    const spawnWalkX = spawn.x + CIRCUIT_CONSTANTS.WALKER_SPAWN_OFFSET.x;
    const spawnWalkZ = spawn.z + CIRCUIT_CONSTANTS.WALKER_SPAWN_OFFSET.z;
    walkerGroup.position.set(spawnWalkX, queryTrackSurface(spawnWalkX, spawnWalkZ).groundY, spawnWalkZ);

    if (scene && typeof scene.add === 'function') {
        scene.add(walkerGroup);
    }

    // ------------------------------------------------------------------------
    // 1. RIG & ANIMATION STATE
    // ------------------------------------------------------------------------
    let seatedModel = null;
    let walkerModel = null;
    let mixer = null;
    const actions = { Idle: null, Walk: null, Run: null };
    let activeClipName = 'Idle';
    let currentHideHead = false;
    let playerMode = (bus && typeof bus.getState === 'function' && bus.getState().playerMode) || 'driving';

    const headNodes = [];
    const bones = {};
    const restQuats = {};
    const armLengths = {
        L1: 0.285,
        L2: 0.252,
        R1: 0.285,
        R2: 0.252
    };

    // Steering wheel geometry matched to apex_gt_master.glb (`VEHICLE_SPECS.steeringWheelPos`)
    const swCenter = new THREE.Vector3(...VEHICLE_SPECS.steeringWheelPos);
    const swBaseQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.919862, 0, 0, 'XYZ'));
    const swShaftAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(swBaseQuat).normalize();
    const STEER_VISUAL_SCALE = typeof VEHICLE_SPECS.visualSteerScale === 'number' ? VEHICLE_SPECS.visualSteerScale : 1.65;
    const RIM_RADIUS = 0.180;
    const WRIST_BACK_OFFSET = -0.045; // Matches driver_seated.glb rest wrist pocket on back/outside of steering_leather (+0.022)
    const WRIST_DROP_OFFSET = -0.030; // Aligns cupped Nomex palm & knuckles flush around 9/3 o'clock leather tube
    const _restLocalL = new THREE.Vector3(-RIM_RADIUS, WRIST_BACK_OFFSET, WRIST_DROP_OFFSET);
    const _restLocalR = new THREE.Vector3(RIM_RADIUS, WRIST_BACK_OFFSET, WRIST_DROP_OFFSET);
    const restHandDriverQuats = {};
    const _tmpVecA = new THREE.Vector3();
    const _tmpVecB = new THREE.Vector3();
    const _tmpQuatA = new THREE.Quaternion();
    const _swBaseInvQ = swBaseQuat.clone().invert();

    // Pre-allocated scratch math objects (ZERO per-frame GC in updateSeatedDriverIK & updateWalker!)
    const _steerSpinQ = new THREE.Quaternion();
    const _swWorldQ = new THREE.Quaternion();
    const _swInvQ = new THREE.Quaternion();
    const _targetL = new THREE.Vector3();
    const _targetR = new THREE.Vector3();
    const _poleL = new THREE.Vector3();
    const _poleR = new THREE.Vector3();

    const _shoulderPos = new THREE.Vector3();
    const _elbowPos = new THREE.Vector3();
    const _clampedTarget = new THREE.Vector3();
    const _dir = new THREE.Vector3();
    const _poleVec = new THREE.Vector3();
    const _bendDir = new THREE.Vector3();
    const _upperDir = new THREE.Vector3();
    const _lowerDir = new THREE.Vector3();
    const _curDir = new THREE.Vector3();
    const _worldQ = new THREE.Quaternion();
    const _parentWorldQ = new THREE.Quaternion();
    const _parentInvQ = new THREE.Quaternion();
    const _swingQ = new THREE.Quaternion();
    const _eulerTmp = new THREE.Euler(0, 0, 0, 'XYZ');
    const _deltaQ = new THREE.Quaternion();
    const _handLocalUp = new THREE.Vector3();
    const _handWheelTargetQ = new THREE.Quaternion();

    function applyChassisDelta(bone, rx, ry, rz) {
        if (!bone || !restQuats[bone.name]) return;
        bone.quaternion.copy(restQuats[bone.name]);
        if (bone.parent) bone.parent.updateMatrixWorld(true);
        bone.getWorldQuaternion(_parentWorldQ);
        _eulerTmp.set(rx, ry, rz, 'YXZ');
        _deltaQ.setFromEuler(_eulerTmp);
        _parentInvQ.copy(_worldQ).invert();
        _swingQ.copy(_worldQ).multiply(_deltaQ).multiply(_parentInvQ);
        _parentWorldQ.premultiply(_swingQ);
        if (bone.parent) {
            bone.parent.getWorldQuaternion(_parentInvQ).invert();
            bone.quaternion.copy(_parentInvQ).multiply(_parentWorldQ);
        } else {
            bone.quaternion.copy(_parentWorldQ);
        }
        bone.updateMatrixWorld(true);
    }

    // Walker physics & grounding scratch objects
    const walkVel = new THREE.Vector3();
    const walkSurfScratch = {};
    const walkColScratch = {};
    const _doorWorldPos = new THREE.Vector3();
    const _carCenterPos = new THREE.Vector3();
    const _filteredObstacles = [];
    let smoothLatG = 0.0;
    let smoothThrottle = 0.0;
    let smoothSteer = 0.0;
    let isLoaded = false;

    // ------------------------------------------------------------------------
    // 2. GLTF WIRE HELPERS
    // ------------------------------------------------------------------------
    function makeLoader() {
        const loader = new GLTFLoader();
        if (typeof DRACOLoader === 'function') {
            const draco = new DRACOLoader();
            draco.setDecoderPath('lib/addons/libs/draco/');
            loader.setDRACOLoader(draco);
        }
        if (MeshoptDecoder) {
            loader.setMeshoptDecoder(MeshoptDecoder);
        }
        return loader;
    }

    async function loadSource(loader, source) {
        if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
            const buf = source instanceof ArrayBuffer
                ? source
                : source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
            return loader.parseAsync(buf, '');
        }
        return loader.loadAsync(source);
    }

    function applyDriverSpaceTilt(bone, axisX, axisY, axisZ, angleRad) {
        if (!bone) return;
        if (bone.parent) bone.parent.updateMatrixWorld(true);
        bone.updateMatrixWorld(true);
        seatedDriver.getWorldQuaternion(_worldQ);
        _tmpVecA.set(axisX, axisY, axisZ).normalize().applyQuaternion(_worldQ);
        _deltaQ.setFromAxisAngle(_tmpVecA, angleRad);
        bone.getWorldQuaternion(_parentWorldQ);
        _parentWorldQ.premultiply(_deltaQ);
        if (bone.parent) {
            bone.parent.getWorldQuaternion(_parentInvQ).invert();
            bone.quaternion.copy(_parentInvQ).multiply(_parentWorldQ);
        } else {
            bone.quaternion.copy(_parentWorldQ);
        }
        bone.updateMatrixWorld(true);
    }

    function wireSeatedDriver(gltf) {
        if (seatedModel) seatedDriver.remove(seatedModel);
        headNodes.length = 0;
        for (const k of Object.keys(bones)) delete bones[k];
        for (const k of Object.keys(restQuats)) delete restQuats[k];
        for (const k of Object.keys(restHandDriverQuats)) delete restHandDriverQuats[k];

        seatedModel = gltf.scene;
        seatedModel.name = 'driverSeatedModel';
        seatedDriver.add(seatedModel);
        seatedDriver.updateMatrixWorld(true);

        const wantedBones = [
            'Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head',
            'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand',
            'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand'
        ];
        const fingerMap = {};

        seatedModel.traverse((node) => {
            if (node.isMesh) {
                node.castShadow = true;
                node.receiveShadow = true;
                node.frustumCulled = false; // Skinned cockpit meshes stay visible even near near-plane
            }
            if (node.name && HEAD_NODE_REGEX.test(node.name)) {
                // Capture head/hair/eyes/teeth/sunglasses meshes + sunglasses wrapper
                if (node.isMesh || node.name === 'Wolf3D_Sunglasses') {
                    headNodes.push(node);
                }
            }
            if (node.isBone) {
                if (wantedBones.includes(node.name)) {
                    bones[node.name] = node;
                    restQuats[node.name] = node.quaternion.clone();
                }
                if (/^(Left|Right)Hand(Thumb|Index|Middle|Ring|Pinky)[1-3]$/.test(node.name)) {
                    fingerMap[node.name] = node;
                }
            }
        });

        // Sculpted anatomical thumb & finger grip pose in driver_seated.glb:
        // Pull thumbs down (-Y) & forward (-Z) onto the 9/3 inside rim thumb bolsters (instead of sticking vertically up),
        // and curl proximal/intermediate finger joints snugly around the 3.4cm steering_leather tube cross-section.
        for (const side of ['Left', 'Right']) {
            const sx = side === 'Left' ? -1.0 : 1.0; // Left hand at -X, Right hand at +X
            const t1 = fingerMap[`${side}HandThumb1`];
            const t2 = fingerMap[`${side}HandThumb2`];
            const t3 = fingerMap[`${side}HandThumb3`];
            // (-sx * Y) swings thumb forward (-Z), (sx * Z) drops thumb downward (-Y) onto thumb bolster
            applyDriverSpaceTilt(t1, 0.0, -sx * 0.48, sx * 0.88, 0.42);
            applyDriverSpaceTilt(t2, 0.0, -sx * 0.25, sx * 0.96, 0.26);
            applyDriverSpaceTilt(t3, 0.0, -sx * 0.15, sx * 0.98, 0.24);

            for (const fName of ['Index', 'Middle', 'Ring', 'Pinky']) {
                const f1 = fingerMap[`${side}Hand${fName}1`];
                const f2 = fingerMap[`${side}Hand${fName}2`];
                const f3 = fingerMap[`${side}Hand${fName}3`];
                // Curl fingers downward/backward around rim tube: (sx * Z) curls Left (+X -> -Y) and Right (-X -> -Y)
                applyDriverSpaceTilt(f1, 0.0, -sx * 0.22, sx * 0.97, 0.14);
                applyDriverSpaceTilt(f2, 0.0, -sx * 0.15, sx * 0.98, 0.14);
                applyDriverSpaceTilt(f3, 0.0, -sx * 0.10, sx * 0.99, 0.10);
            }
        }

        // Compute exact bone segment lengths from GLB rig
        if (bones.LeftForeArm) armLengths.L1 = Math.max(0.15, bones.LeftForeArm.position.length());
        if (bones.LeftHand) armLengths.L2 = Math.max(0.15, bones.LeftHand.position.length());
        if (bones.RightForeArm) armLengths.R1 = Math.max(0.15, bones.RightForeArm.position.length());
        if (bones.RightHand) armLengths.R2 = Math.max(0.15, bones.RightHand.position.length());

        // Compute exact rim-pocket wrist offsets from Blender-fitted rest wrists in steeringWheel local frame
        seatedDriver.updateMatrixWorld(true);
        const invDriverQ = seatedDriver.getWorldQuaternion(_tmpQuatA).invert();
        if (bones.LeftHand) {
            bones.LeftHand.getWorldPosition(_tmpVecA);
            seatedDriver.worldToLocal(_tmpVecA);
            _tmpVecA.sub(swCenter).applyQuaternion(_swBaseInvQ);
            _restLocalL.set(
                clamp(_tmpVecA.x, -0.188, -0.172),
                clamp(_tmpVecA.y, -0.052, -0.040),
                clamp(_tmpVecA.z, -0.036, -0.022)
            );
            restHandDriverQuats.LeftHand = bones.LeftHand.getWorldQuaternion(new THREE.Quaternion()).premultiply(invDriverQ);
        }
        if (bones.RightHand) {
            bones.RightHand.getWorldPosition(_tmpVecB);
            seatedDriver.worldToLocal(_tmpVecB);
            _tmpVecB.sub(swCenter).applyQuaternion(_swBaseInvQ);
            _restLocalR.set(
                clamp(_tmpVecB.x, 0.172, 0.188),
                clamp(_tmpVecB.y, -0.052, -0.040),
                clamp(_tmpVecB.z, -0.036, -0.022)
            );
            restHandDriverQuats.RightHand = bones.RightHand.getWorldQuaternion(new THREE.Quaternion()).premultiply(invDriverQ);
        }

        // Apply initial visibility & neutral wheel grip pose
        setHeadHidden(currentHideHead);
        seatedDriver.visible = (playerMode !== 'walking');
        updateSeatedDriverIK(0.016, 0.0, currentHideHead, 0.0, 0.0);
    }

    function wireWalker(gltf) {
        if (walkerModel) walkerGroup.remove(walkerModel);
        if (mixer) {
            mixer.stopAllAction();
            mixer = null;
        }
        actions.Idle = null;
        actions.Walk = null;
        actions.Run = null;

        walkerModel = gltf.scene;
        walkerModel.name = 'characterHumanModel';
        walkerGroup.add(walkerModel);

        walkerModel.traverse((node) => {
            if (node.isMesh) {
                node.castShadow = true;
                node.receiveShadow = true;
                node.frustumCulled = false;
            }
        });

        mixer = new THREE.AnimationMixer(walkerModel);
        const clips = gltf.animations || [];
        for (const clip of clips) {
            const act = mixer.clipAction(clip);
            act.setLoop(THREE.LoopRepeat, Infinity);
            if (clip.name === 'Idle' || clip.name === 'Walk' || clip.name === 'Run') {
                actions[clip.name] = act;
            }
        }
        // Fallback matching if clip casing varies
        if (!actions.Idle && clips.length > 0) actions.Idle = mixer.clipAction(clips[0]);
        if (!actions.Walk) actions.Walk = actions.Idle;
        if (!actions.Run) actions.Run = actions.Walk;

        activeClipName = 'Idle';
        if (actions.Idle) {
            actions.Idle.reset().play();
        }
        walkerGroup.visible = (playerMode === 'walking');
    }

    /**
     * Loads both `driver_seated.glb` and `Character_Human.glb`.
     * Accepts optional `{ seated, walker }` URL strings or ArrayBuffers for offline Node testing.
     *
     * @param {{ seated?: string|ArrayBuffer, walker?: string|ArrayBuffer }} [sources={}]
     */
    async function load(sources = {}) {
        const loader = makeLoader();
        const seatedSrc = sources.seated || 'driver_seated.glb';
        const walkerSrc = sources.walker || 'Character_Human.glb';

        const [seatedGltf, walkerGltf] = await Promise.all([
            loadSource(loader, seatedSrc),
            loadSource(loader, walkerSrc)
        ]);

        wireSeatedDriver(seatedGltf);
        wireWalker(walkerGltf);
        isLoaded = true;
        return { seatedGltf, walkerGltf };
    }

    // ------------------------------------------------------------------------
    // 3. SEATED DRIVER ANALYTICAL 2-BONE ARM IK + HEAD HIDING
    // ------------------------------------------------------------------------
    function setHeadHidden(hideHead) {
        currentHideHead = Boolean(hideHead);
        for (let i = 0; i < headNodes.length; i++) {
            headNodes[i].visible = !currentHideHead;
        }
    }

    /**
     * Solves analytical 2-bone Shoulder -> Elbow -> Hand IK in `seatedDriver` local frame.
     * Every arm bone in `driver_seated.glb` extends along its local `+Y` axis.
     */
    function solveTwoBoneArmIK(armBone, foreArmBone, handBone, targetPos, polePos, L1, L2) {
        if (!armBone || !foreArmBone || !restQuats[armBone.name] || !restQuats[foreArmBone.name]) return;

        // 1. Reset arm & forearm to rest pose so we preserve anatomical twist and prevent drift
        armBone.quaternion.copy(restQuats[armBone.name]);
        foreArmBone.quaternion.copy(restQuats[foreArmBone.name]);
        if (armBone.parent) armBone.parent.updateMatrixWorld(true);

        // Compute shoulder position in seatedDriver local space (independent of chassis world transform)
        seatedDriver.updateMatrixWorld(true);
        _shoulderPos.setFromMatrixPosition(armBone.matrixWorld);
        seatedDriver.worldToLocal(_shoulderPos);

        // 2. Law of Cosines triangle solution in seatedDriver local frame
        _dir.subVectors(targetPos, _shoulderPos);
        const rawDist = _dir.length();
        if (rawDist < 1e-5) return;
        _dir.multiplyScalar(1.0 / rawDist);

        const maxReach = (L1 + L2) * 0.996;
        const minReach = Math.max(0.06, Math.abs(L1 - L2) + 0.02);
        const dist = clamp(rawDist, minReach, maxReach);
        _clampedTarget.copy(_shoulderPos).addScaledVector(_dir, dist);

        // Orthogonalize elbow pole direction perpendicular to shoulder->target axis
        _poleVec.subVectors(polePos, _shoulderPos);
        _bendDir.copy(_poleVec).addScaledVector(_dir, -_poleVec.dot(_dir));
        if (_bendDir.lengthSq() < 1e-6) {
            _bendDir.set(0, -1, 0).addScaledVector(_dir, -(-_dir.y));
        }
        _bendDir.normalize();

        const cosA = clamp((L1 * L1 + dist * dist - L2 * L2) / (2.0 * L1 * dist), -1.0, 1.0);
        const sinA = Math.sqrt(Math.max(0.0, 1.0 - cosA * cosA));

        _elbowPos.copy(_shoulderPos)
            .addScaledVector(_dir, L1 * cosA)
            .addScaledVector(_bendDir, L1 * sinA);

        _upperDir.subVectors(_elbowPos, _shoulderPos).normalize();
        _lowerDir.subVectors(_clampedTarget, _elbowPos).normalize();

        // Convert seatedDriver-local directions into world directions to align bone world +Y cleanly
        seatedDriver.getWorldQuaternion(_worldQ);
        _upperDir.applyQuaternion(_worldQ).normalize();
        _lowerDir.applyQuaternion(_worldQ).normalize();

        // 3. Apply minimal swing to Arm bone (preserving natural anatomical roll)
        armBone.getWorldQuaternion(_parentWorldQ); // current rest world quat
        _curDir.copy(LOCAL_Y_AXIS).applyQuaternion(_parentWorldQ).normalize();
        _swingQ.setFromUnitVectors(_curDir, _upperDir);
        _parentWorldQ.premultiply(_swingQ);

        if (armBone.parent) {
            armBone.parent.getWorldQuaternion(_parentInvQ).invert();
            armBone.quaternion.copy(_parentInvQ).multiply(_parentWorldQ);
        } else {
            armBone.quaternion.copy(_parentWorldQ);
        }
        armBone.updateMatrixWorld(true);

        // 4. Apply minimal swing to ForeArm bone
        foreArmBone.getWorldQuaternion(_parentWorldQ);
        _curDir.copy(LOCAL_Y_AXIS).applyQuaternion(_parentWorldQ).normalize();
        _swingQ.setFromUnitVectors(_curDir, _lowerDir);
        _parentWorldQ.premultiply(_swingQ);

        armBone.getWorldQuaternion(_parentInvQ).invert();
        foreArmBone.quaternion.copy(_parentInvQ).multiply(_parentWorldQ);
        foreArmBone.updateMatrixWorld(true);

        // 5. Lock hand palm/finger curl to rotating steering wheel (smooth blend with forearm for zero wrist snap)
        if (handBone && restQuats[handBone.name]) {
            const restHandDriverQ = restHandDriverQuats[handBone.name];
            if (restHandDriverQ) {
                _handWheelTargetQ.copy(_steerSpinQ).multiply(restHandDriverQ).premultiply(_worldQ);
                foreArmBone.getWorldQuaternion(_parentInvQ).invert();
                handBone.quaternion.copy(_parentInvQ).multiply(_handWheelTargetQ);

                handBone.updateMatrixWorld(true);
                handBone.getWorldQuaternion(_parentWorldQ);
                _handLocalUp.copy(LOCAL_Y_AXIS).applyQuaternion(_parentWorldQ).normalize();
                _swingQ.setFromUnitVectors(_handLocalUp, _lowerDir);
                _deltaQ.identity().slerp(_swingQ, 0.14);
                _parentWorldQ.premultiply(_deltaQ);
                handBone.quaternion.copy(_parentInvQ).multiply(_parentWorldQ);
                handBone.updateMatrixWorld(true);
            } else {
                handBone.quaternion.copy(restQuats[handBone.name]);
                handBone.updateMatrixWorld(true);
                handBone.getWorldQuaternion(_parentWorldQ);
                _handLocalUp.copy(LOCAL_Y_AXIS).applyQuaternion(_parentWorldQ).normalize();
                _swingQ.setFromUnitVectors(_handLocalUp, _lowerDir);
                _parentWorldQ.premultiply(_swingQ);
                foreArmBone.getWorldQuaternion(_parentInvQ).invert();
                handBone.quaternion.copy(_parentInvQ).multiply(_parentWorldQ);
                handBone.updateMatrixWorld(true);
            }
        }
    }

    function updateSeatedDriverIK(dt = 0.016, steerAngle = 0.0, hideHead = false, latG = 0.0, throttle = 0.0) {
        setHeadHidden(hideHead);
        if (playerMode === 'walking') {
            seatedDriver.visible = false;
            return;
        }
        seatedDriver.visible = true;
        if (!seatedModel || !bones.Spine2) return;

        const safeDt = clamp(dt || 0.016, 0.0, 0.05);
        const alpha = 1.0 - Math.exp(-16.0 * safeDt);
        const safeSteer = clamp(typeof steerAngle === 'number' && Number.isFinite(steerAngle) ? steerAngle : 0.0, -0.7, 0.7);
        const safeLatG = clamp(typeof latG === 'number' && Number.isFinite(latG) ? latG : 0.0, -2.5, 2.5);
        const safeThrottle = clamp(typeof throttle === 'number' && Number.isFinite(throttle) ? throttle : 0.0, 0.0, 1.0);

        smoothSteer += (safeSteer - smoothSteer) * alpha;
        smoothLatG += (safeLatG - smoothLatG) * (1.0 - Math.exp(-10.0 * safeDt));
        smoothThrottle += (safeThrottle - smoothThrottle) * (1.0 - Math.exp(-10.0 * safeDt));

        // 1. Torso & Head Apex G-Lean + Forward Athletic Driving Posture (world/chassis-relative rotation!)
        const leanRoll = clamp(-smoothLatG * 0.055, -0.11, 0.11);
        const throttlePress = -smoothThrottle * 0.022;
        seatedDriver.getWorldQuaternion(_worldQ);

        // Note: in Three.js -Z forward, rotating -X pitches forward toward windshield/wheel!
        applyChassisDelta(bones.Spine,   -0.068 - throttlePress * 0.35, 0, leanRoll * 0.35);
        applyChassisDelta(bones.Spine1,  -0.068 - throttlePress * 0.35, 0, leanRoll * 0.35);
        applyChassisDelta(bones.Spine2,  -0.055 - throttlePress * 0.30, smoothSteer * 0.14, leanRoll * 0.35);
        applyChassisDelta(bones.Neck,    0.075, smoothSteer * 0.20, leanRoll * 0.20);
        applyChassisDelta(bones.Head,    0.055, smoothSteer * 0.16, leanRoll * 0.20);

        // 2. Compute Exact 9 & 3 O'Clock Steering Rim Wrist Targets in seatedDriver Local Frame
        // Matches entities.js steeringWheel rotation: swBaseQuat * Quat(LOCAL_Y, -steerAngle * STEER_VISUAL_SCALE)
        const wheelRollAngle = -smoothSteer * STEER_VISUAL_SCALE;
        _steerSpinQ.setFromAxisAngle(LOCAL_Y_AXIS, wheelRollAngle);
        _swWorldQ.copy(swBaseQuat).multiply(_steerSpinQ);
        _steerSpinQ.setFromAxisAngle(swShaftAxis, wheelRollAngle);

        _targetL.copy(_restLocalL).applyQuaternion(_swWorldQ).add(swCenter);
        _targetR.copy(_restLocalR).applyQuaternion(_swWorldQ).add(swCenter);

        // Dynamic clavicle protraction: eliminates full-lock elbow lockout while keeping forearms low & out of tach view
        const wheelTurnFrac = clamp(smoothSteer / CIRCUIT_CONSTANTS.MAX_STEER, -1.0, 1.0);
        const leftProtract = 0.16 + clamp(-wheelTurnFrac, 0.0, 1.0) * 0.34;
        const rightProtract = 0.16 + clamp(wheelTurnFrac, 0.0, 1.0) * 0.34;
        applyChassisDelta(bones.LeftShoulder, 0.0, -leftProtract, -0.05 * clamp(-wheelTurnFrac, 0.0, 1.0));
        applyChassisDelta(bones.RightShoulder, 0.0, rightProtract, 0.05 * clamp(wheelTurnFrac, 0.0, 1.0));

        // Wide & low ergonomic elbow poles toward outer bolsters so central tachometer stays unobstructed even at full lock
        _poleL.set(-0.78, 0.08, 0.06);
        _poleR.set(0.08, 0.08, 0.06);

        // 3. Solve Analytical 2-Bone Arm IK for Left & Right Arms
        solveTwoBoneArmIK(
            bones.LeftArm, bones.LeftForeArm, bones.LeftHand,
            _targetL, _poleL, armLengths.L1, armLengths.L2
        );
        solveTwoBoneArmIK(
            bones.RightArm, bones.RightForeArm, bones.RightHand,
            _targetR, _poleR, armLengths.R1, armLengths.R2
        );
    }

    function syncSeatedToCar(carChassis) {
        if (!carChassis) return;
        if (seatedDriver.parent !== carChassis) {
            carChassis.add(seatedDriver);
        }
        seatedDriver.position.set(0, 0, 0);
        seatedDriver.rotation.set(0, 0, 0);
        seatedDriver.scale.set(1, 1, 1);
    }

    // ------------------------------------------------------------------------
    // 4. FREE-ROAM WALKER MOVEMENT, ANIMATION BLENDING & SOLID COLLISION
    // ------------------------------------------------------------------------
    function crossFadeToClip(nextName, duration = 0.22) {
        if (activeClipName === nextName) return;
        const prevAction = actions[activeClipName];
        const nextAction = actions[nextName];
        activeClipName = nextName;
        if (!nextAction) return;
        nextAction.reset();
        nextAction.setEffectiveTimeScale(1.0);
        nextAction.setEffectiveWeight(1.0);
        nextAction.play();
        if (prevAction && prevAction !== nextAction) {
            prevAction.crossFadeTo(nextAction, duration, true);
        }
    }

    function isKeyDown(keys, code, altChar = null) {
        if (!keys) return false;
        if (keys[code]) return true;
        if (altChar && (keys[altChar] || keys[altChar.toUpperCase()])) return true;
        return false;
    }

    /**
     * Updates the walking driver: camera-relative WASD/Arrows + Shift sprint,
     * smooth clip crossfade (`Idle`/`Walk`/`Run`), solid car OBB + barrier/building
     * collision resolution, and exact `groundY` footing.
     */
    function updateWalker(dt = 0.016, keys = {}, camYaw = 0.0, dynamicObstacles = null) {
        if (playerMode !== 'walking') {
            walkerGroup.visible = false;
            return;
        }
        walkerGroup.visible = true;

        const safeDt = clamp(dt || 0.016, 0.0, 0.05);
        const yaw = typeof camYaw === 'number' && Number.isFinite(camYaw) ? camYaw : 0.0;

        let forwardInput = 0;
        let rightInput = 0;
        if (isKeyDown(keys, 'KeyW', 'w') || isKeyDown(keys, 'ArrowUp')) forwardInput += 1;
        if (isKeyDown(keys, 'KeyS', 's') || isKeyDown(keys, 'ArrowDown')) forwardInput -= 1;
        if (isKeyDown(keys, 'KeyD', 'd') || isKeyDown(keys, 'ArrowRight')) rightInput += 1;
        if (isKeyDown(keys, 'KeyA', 'a') || isKeyDown(keys, 'ArrowLeft')) rightInput -= 1;

        const sprinting = isKeyDown(keys, 'ShiftLeft') || isKeyDown(keys, 'ShiftRight') || Boolean(keys.Shift || keys.shift);
        const moveMag = Math.hypot(forwardInput, rightInput);

        // Camera forward on XZ plane is (-sin(camYaw), -cos(camYaw)); right is (cos(camYaw), -sin(camYaw))
        const fwdX = -Math.sin(yaw);
        const fwdZ = -Math.cos(yaw);
        const rgtX = Math.cos(yaw);
        const rgtZ = -Math.sin(yaw);

        let targetVx = 0.0;
        let targetVz = 0.0;
        const maxSpeed = sprinting ? 6.6 : 3.4;

        if (moveMag > 0.01) {
            const normF = forwardInput / moveMag;
            const normR = rightInput / moveMag;
            const moveDirX = fwdX * normF + rgtX * normR;
            const moveDirZ = fwdZ * normF + rgtZ * normR;
            targetVx = moveDirX * maxSpeed;
            targetVz = moveDirZ * maxSpeed;

            // Character_Human.glb faces -Z at rotation.y = 0 -> forward (-sin(y), -cos(y))
            const targetYaw = Math.atan2(-moveDirX, -moveDirZ);
            const yawDiff = wrapAngle(targetYaw - walkerGroup.rotation.y);
            walkerGroup.rotation.y += yawDiff * (1.0 - Math.exp(-15.0 * safeDt));
        }

        const velAlpha = 1.0 - Math.exp(-(moveMag > 0.01 ? 22.0 : 24.0) * safeDt);
        walkVel.x += (targetVx - walkVel.x) * velAlpha;
        walkVel.z += (targetVz - walkVel.z) * velAlpha;

        walkerGroup.position.x += walkVel.x * safeDt;
        walkerGroup.position.z += walkVel.z * safeDt;

        // Resolve solid world obstacles (barriers, pit wall, buildings, AI rivals) + player car OBB
        // If dynamicObstacles includes player carRoot, pull it out and resolve full OBB separately
        let playerCarObj = null;
        let filteredObstacles = dynamicObstacles;
        if (Array.isArray(dynamicObstacles) && dynamicObstacles.length > 0) {
            for (let i = 0; i < dynamicObstacles.length; i++) {
                const o = dynamicObstacles[i];
                if (o && (o.isPlayerCar || o.name === 'carRoot')) {
                    playerCarObj = o;
                    break;
                }
            }
            if (playerCarObj) {
                _filteredObstacles.length = 0;
                for (let i = 0; i < dynamicObstacles.length; i++) {
                    if (dynamicObstacles[i] !== playerCarObj) _filteredObstacles.push(dynamicObstacles[i]);
                }
                filteredObstacles = _filteredObstacles;
            }
        }

        const walkRad = CIRCUIT_CONSTANTS.WALKER_RADIUS;
        if (playerCarObj) {
            resolveCarOBBCollision(walkerGroup.position, walkRad, playerCarObj);
        }
        resolveObstacleCollision(walkerGroup.position, walkRad, false, filteredObstacles, walkColScratch);
        if (playerCarObj) {
            resolveCarOBBCollision(walkerGroup.position, walkRad, playerCarObj);
        }

        // Exact C2-continuous ground footing (`Character_Human.glb` minY = 0.000)
        const surf = queryTrackSurface(walkerGroup.position.x, walkerGroup.position.z, walkSurfScratch);
        walkerGroup.position.y = surf.groundY;

        // Animation state machine & smooth crossFade
        const horizSpeed = Math.hypot(walkVel.x, walkVel.z);
        if (horizSpeed > 4.4) {
            crossFadeToClip('Run', 0.18);
            if (actions.Run) actions.Run.setEffectiveTimeScale(clamp(horizSpeed / 6.0, 0.80, 1.35));
        } else if (horizSpeed > 0.32) {
            crossFadeToClip('Walk', 0.18);
            if (actions.Walk) actions.Walk.setEffectiveTimeScale(clamp(horizSpeed / 2.9, 0.70, 1.35));
        } else {
            crossFadeToClip('Idle', 0.22);
        }

        if (mixer) {
            mixer.update(safeDt);
        }
    }

    function enterWalkerFromCar(carRoot) {
        playerMode = 'walking';
        seatedDriver.visible = false;
        walkerGroup.visible = true;
        walkVel.set(0, 0, 0);

        if (carRoot) {
            const yaw = carRoot.rotation ? carRoot.rotation.y : 0.0;
            const cosY = Math.cos(yaw);
            const sinY = Math.sin(yaw);

            // Try left driver-side exit offset (-1.75, -0.15) first; verify it isn't blocked by barrier
            const off = CIRCUIT_CONSTANTS.WALKER_SPAWN_OFFSET;
            const wxL = carRoot.position.x + (off.x * cosY + off.z * sinY);
            const wzL = carRoot.position.z + (-off.x * sinY + off.z * cosY);

            walkerGroup.position.set(wxL, 0, wzL);
            resolveCarOBBCollision(walkerGroup.position, CIRCUIT_CONSTANTS.WALKER_RADIUS, carRoot);
            const colTest = resolveObstacleCollision(walkerGroup.position, CIRCUIT_CONSTANTS.WALKER_RADIUS, false, null, walkColScratch);

            // If left exit collided heavily into a wall/barrier, spawn cleanly on passenger right side
            if (colTest.collided && colTest.penetration > 0.45) {
                const rx = -off.x;
                const wxR = carRoot.position.x + (rx * cosY + off.z * sinY);
                const wzR = carRoot.position.z + (-rx * sinY + off.z * cosY);
                walkerGroup.position.set(wxR, 0, wzR);
                resolveCarOBBCollision(walkerGroup.position, CIRCUIT_CONSTANTS.WALKER_RADIUS, carRoot);
                resolveObstacleCollision(walkerGroup.position, CIRCUIT_CONSTANTS.WALKER_RADIUS, false, null, walkColScratch);
            }

            // Face forward parallel to car
            walkerGroup.rotation.y = yaw;
        }

        const surf = queryTrackSurface(walkerGroup.position.x, walkerGroup.position.z, walkSurfScratch);
        walkerGroup.position.y = surf.groundY;
        crossFadeToClip('Idle', 0.12);
        if (mixer) mixer.update(0.0);
    }

    function canEnterCar(carRoot) {
        if (!carRoot) return false;
        const yaw = carRoot.rotation ? carRoot.rotation.y : 0.0;
        const cosY = Math.cos(yaw);
        const sinY = Math.sin(yaw);
        const dOff = CIRCUIT_CONSTANTS.DOOR_OFFSET;

        _doorWorldPos.set(
            carRoot.position.x + (dOff.x * cosY + dOff.z * sinY),
            carRoot.position.y,
            carRoot.position.z + (-dOff.x * sinY + dOff.z * cosY)
        );
        _carCenterPos.copy(carRoot.position);

        const dxDoor = walkerGroup.position.x - _doorWorldPos.x;
        const dzDoor = walkerGroup.position.z - _doorWorldPos.z;
        const doorDist = Math.hypot(dxDoor, dzDoor);

        const dxCar = walkerGroup.position.x - _carCenterPos.x;
        const dzCar = walkerGroup.position.z - _carCenterPos.z;
        const carDist = Math.hypot(dxCar, dzCar);

        return doorDist <= 2.65 || carDist <= 3.35;
    }

    if (bus && typeof bus.on === 'function') {
        bus.on(SIM_EVENTS.PLAYER_MODE_CHANGED, (payload) => {
            if (!payload || !payload.mode) return;
            playerMode = payload.mode;
            if (playerMode === 'walking') {
                seatedDriver.visible = false;
                walkerGroup.visible = true;
            } else {
                walkerGroup.visible = false;
                seatedDriver.visible = true;
            }
        });
    }

    function getState() {
        return {
            loaded: isLoaded,
            playerMode,
            activeClip: activeClipName,
            hideHead: currentHideHead,
            seatedVisible: seatedDriver.visible,
            walkerVisible: walkerGroup.visible,
            walkerPos: walkerGroup.position.toArray(),
            headNodeCount: headNodes.length,
            boneNames: Object.keys(bones)
        };
    }

    return {
        seatedDriver,
        walkerGroup,
        load,
        updateWalker,
        updateSeatedDriverIK,
        enterWalkerFromCar,
        syncSeatedToCar,
        canEnterCar,
        resolveCarOBBCollision,
        getState
    };
}
