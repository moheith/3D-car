/**
 * @file src/app/camera.js
 * @description Zero-GC, slope-aware camera rig supporting walking and 5 driving views
 * (`chase`, `cockpit`, `engine`, `hood`, `orbit`).
 */

import * as THREE from '../../lib/three.module.min.js';
import { VEHICLE_SPECS } from '../core/constants.js';
import { clamp, expAlpha, wrapAngle } from '../core/math.js';
import { getTerrainHeight } from '../core/track.js';

export function createCameraRig(camera) {
    const _desiredCamPos = new THREE.Vector3();
    const _lookTarget = new THREE.Vector3();
    const _eyeLocal = new THREE.Vector3();
    const _lookLocal = new THREE.Vector3();
    const _chassisWorldQuat = new THREE.Quaternion();
    const _camUp = new THREE.Vector3(0, 1, 0);

    function setFovSmooth(targetFov, rate, dt, snap) {
        if (Math.abs(camera.fov - targetFov) > 0.005) {
            camera.fov += (targetFov - camera.fov) * (snap ? 1.0 : expAlpha(rate, dt));
            camera.updateProjectionMatrix();
        }
    }

    function update({
        dt,
        totalTimeSec,
        playerMode,
        cameraMode,
        snap,
        camZoom,
        driveLookYaw,
        driveLookPitch,
        lookHoldTimer,
        isPointerDown,
        chaseHeadingYaw,
        orbitYaw,
        orbitPitch,
        walkCamYaw,
        walkCamPitch,
        walkCamDist,
        activeKeys,
        charSys,
        carEntity,
        physicsState
    }) {
        const posAlpha = snap ? 1.0 : expAlpha(13.0, dt);
        let nextDriveLookYaw = driveLookYaw;
        let nextDriveLookPitch = driveLookPitch;
        let nextLookHoldTimer = lookHoldTimer;
        let nextChaseHeadingYaw = chaseHeadingYaw;
        let nextOrbitYaw = orbitYaw;
        let nextWalkCamYaw = walkCamYaw;

        if (playerMode === 'walking') {
            setFovSmooth(58.0, 10.0, dt, snap);
            camera.up.set(0, 1, 0);

            if (!isPointerDown) {
                let rightInput = 0;
                if (activeKeys.d || activeKeys.ArrowRight) rightInput += 1;
                if (activeKeys.a || activeKeys.ArrowLeft) rightInput -= 1;
                if (rightInput !== 0) {
                    nextWalkCamYaw = wrapAngle(nextWalkCamYaw - rightInput * 0.55 * dt);
                }
            }

            const wp = charSys.walkerGroup.position;
            const cosP = Math.cos(walkCamPitch);
            const sinP = Math.sin(walkCamPitch);
            const wx = wp.x + Math.sin(nextWalkCamYaw) * cosP * walkCamDist;
            const wy = wp.y + 1.45 + sinP * walkCamDist;
            const wz = wp.z + Math.cos(nextWalkCamYaw) * cosP * walkCamDist;
            const minGround = getTerrainHeight(wx, wz) + 0.45;
            _desiredCamPos.set(wx, Math.max(wy, minGround), wz);
            camera.position.lerp(_desiredCamPos, posAlpha);
            camera.lookAt(wp.x, wp.y + 1.32, wp.z);

            return {
                driveLookYaw: nextDriveLookYaw,
                driveLookPitch: nextDriveLookPitch,
                lookHoldTimer: nextLookHoldTimer,
                chaseHeadingYaw: nextChaseHeadingYaw,
                orbitYaw: nextOrbitYaw,
                walkCamYaw: nextWalkCamYaw
            };
        }

        const st = physicsState;
        const carRoot = carEntity.carRoot;
        const carChassis = carEntity.carChassis;
        carRoot.updateMatrixWorld(true);

        if (isPointerDown) {
            nextLookHoldTimer = 2.2;
        } else if (nextLookHoldTimer > 0.0) {
            nextLookHoldTimer = Math.max(0.0, nextLookHoldTimer - dt);
        }
        const shouldHoldLook = isPointerDown || nextLookHoldTimer > 0.0 || st.speedKmh < 8;

        if (cameraMode === 'chase') {
            setFovSmooth(52.0 + clamp(st.speedKmh / 320.0, 0.0, 1.0) * 11.0, 8.0, dt, snap);
            camera.up.set(0, 1, 0);

            if (!shouldHoldLook) {
                const spring = expAlpha(1.4, dt);
                nextDriveLookYaw += (0.0 - nextDriveLookYaw) * spring;
                nextDriveLookPitch += (0.0 - nextDriveLookPitch) * spring;
            }

            const carYaw = carRoot.rotation.y;
            if (snap) {
                nextChaseHeadingYaw = carYaw;
            } else {
                let targetHeadingYaw = carYaw;
                if (st.vx > 3.5 && Math.hypot(st.vx, st.vy) > 5.0) {
                    const sinY = Math.sin(carYaw);
                    const cosY = Math.cos(carYaw);
                    const worldVx = -sinY * st.vx - cosY * st.vy;
                    const worldVz = -cosY * st.vx + sinY * st.vy;
                    const velYaw = Math.atan2(-worldVx, -worldVz);
                    targetHeadingYaw = carYaw + 0.30 * wrapAngle(velYaw - carYaw);
                }
                nextChaseHeadingYaw = wrapAngle(nextChaseHeadingYaw + wrapAngle(targetHeadingYaw - nextChaseHeadingYaw) * expAlpha(10.0, dt));
            }

            const chaseDist = 6.1 * camZoom;
            const chaseHeight = 2.08 * Math.sqrt(camZoom);
            const totalYaw = nextChaseHeadingYaw + nextDriveLookYaw;
            const totalPitch = clamp(0.14 + nextDriveLookPitch - st.roadPitch * 0.45, -0.15, 0.72);
            const cosP = Math.cos(totalPitch);

            const cx = carRoot.position.x + Math.sin(totalYaw) * cosP * chaseDist;
            const cy = carRoot.position.y + chaseHeight + Math.sin(totalPitch) * chaseDist;
            const cz = carRoot.position.z + Math.cos(totalYaw) * cosP * chaseDist;
            const minGround = getTerrainHeight(cx, cz) + 0.55;

            _desiredCamPos.set(cx, Math.max(cy, minGround), cz);
            camera.position.lerp(_desiredCamPos, posAlpha);

            _lookTarget.set(0, 0.92, -2.8);
            carRoot.localToWorld(_lookTarget);
            camera.lookAt(_lookTarget);
        } else if (cameraMode === 'cockpit') {
            const cockpitZoom = clamp(camZoom, 0.85, 1.12);
            setFovSmooth(clamp(63.0 * cockpitZoom, 46.0, 82.0), 10.0, dt, snap);

            if (!shouldHoldLook) {
                const spring = expAlpha(1.4, dt);
                nextDriveLookYaw += (0.0 - nextDriveLookYaw) * spring;
                nextDriveLookPitch += (0.0 - nextDriveLookPitch) * spring;
            }

            const speedAmp = clamp(st.speedKmh / 330.0, 0.0, 1.0) * 0.0032;
            const shakeX = Math.sin(totalTimeSec * 47.0) * speedAmp;
            const shakeY = Math.cos(totalTimeSec * 61.0) * speedAmp * 0.7;

            const eye = VEHICLE_SPECS.cockpitEyePos;
            _eyeLocal.set(
                eye[0] + shakeX - clamp(st.latG, -1.8, 1.8) * 0.010,
                eye[1] + shakeY,
                eye[2]
            );
            carChassis.localToWorld(camera.position.copy(_eyeLocal));

            const lookYaw = clamp(nextDriveLookYaw, -1.55, 1.55) + st.steerAngle * 0.14;
            const lookPitch = clamp(nextDriveLookPitch, -0.35, 0.55);
            const cosLP = Math.cos(lookPitch);
            _lookLocal.set(
                eye[0] - Math.sin(lookYaw) * cosLP * 14.0,
                eye[1] - 0.072 - Math.sin(lookPitch) * 14.0,
                eye[2] - Math.cos(lookYaw) * cosLP * 14.0
            );
            carChassis.localToWorld(_lookTarget.copy(_lookLocal));

            carChassis.getWorldQuaternion(_chassisWorldQuat);
            _camUp.set(0, 1, 0).applyQuaternion(_chassisWorldQuat).normalize();
            camera.up.copy(_camUp);
            camera.lookAt(_lookTarget);
        } else if (cameraMode === 'engine') {
            setFovSmooth(50.0, 10.0, dt, snap);
            camera.up.set(0, 1, 0);

            const engDist = 1.85 * camZoom;
            const localYaw = Math.PI * 0.22 + nextDriveLookYaw;
            const localPitch = clamp(0.46 + nextDriveLookPitch, 0.12, 0.92);
            const cosP = Math.cos(localPitch);

            _eyeLocal.set(
                Math.sin(localYaw) * cosP * engDist,
                0.66 + Math.sin(localPitch) * engDist,
                1.12 + Math.cos(localYaw) * cosP * engDist
            );
            carRoot.localToWorld(_desiredCamPos.copy(_eyeLocal));
            const minGround = getTerrainHeight(_desiredCamPos.x, _desiredCamPos.z) + 0.45;
            _desiredCamPos.y = Math.max(_desiredCamPos.y, minGround);
            camera.position.lerp(_desiredCamPos, posAlpha);

            _lookTarget.set(0, 0.62, 1.10);
            carRoot.localToWorld(_lookTarget);
            camera.lookAt(_lookTarget);
        } else if (cameraMode === 'hood') {
            setFovSmooth(clamp(66.0 * camZoom, 48.0, 82.0), 10.0, dt, snap);
            camera.up.set(0, 1, 0);

            _eyeLocal.set(0, 0.92, -1.18);
            carChassis.localToWorld(camera.position.copy(_eyeLocal));

            const lookYaw = clamp(nextDriveLookYaw, -1.25, 1.25);
            const lookPitch = clamp(nextDriveLookPitch, -0.35, 0.45);
            _lookLocal.set(
                -Math.sin(lookYaw) * 22.0,
                0.76 - Math.sin(lookPitch) * 14.0,
                -22.0 * Math.cos(lookYaw)
            );
            carChassis.localToWorld(_lookTarget.copy(_lookLocal));
            camera.lookAt(_lookTarget);
        } else if (cameraMode === 'orbit') {
            setFovSmooth(42.0, 10.0, dt, snap);
            camera.up.set(0, 1, 0);

            if (!isPointerDown) {
                nextOrbitYaw += dt * 0.24;
            }
            const radius = 5.4 * camZoom;
            const pitch = clamp(0.14 + orbitPitch, 0.03, 0.86);
            const cosP = Math.cos(pitch);
            const ox = carRoot.position.x + Math.sin(nextOrbitYaw) * cosP * radius;
            const oy = carRoot.position.y + 0.68 + Math.sin(pitch) * radius;
            const oz = carRoot.position.z + Math.cos(nextOrbitYaw) * cosP * radius;
            const minGround = getTerrainHeight(ox, oz) + 0.55;

            _desiredCamPos.set(ox, Math.max(oy, minGround), oz);
            camera.position.lerp(_desiredCamPos, posAlpha);
            camera.lookAt(carRoot.position.x, carRoot.position.y + 0.62, carRoot.position.z);
        }

        return {
            driveLookYaw: nextDriveLookYaw,
            driveLookPitch: nextDriveLookPitch,
            lookHoldTimer: nextLookHoldTimer,
            chaseHeadingYaw: nextChaseHeadingYaw,
            orbitYaw: nextOrbitYaw,
            walkCamYaw: nextWalkCamYaw
        };
    }

    return { update };
}
