/**
 * @file src/core/collision.js
 * @description Zero-GC barrier, pit-wall, static AABB building, and dynamic entity collision solver.
 */

import { CIRCUIT_CONSTANTS, STATIC_COLLIDERS } from './constants.js';
import { clamp } from './math.js';
import { queryTrackSurface } from './track.js';

const _collisionSurfaceScratch = {};
const _defaultCollisionOut = { collided: false, normalX: 0, normalZ: 0, penetration: 0, hitType: 'none' };
const _aabbHitScratch = { nx: 0, nz: 0, pen: 0 };

function pushOutAABB2D(pos, radius, minX, maxX, minZ, maxZ, out) {
    const cx = clamp(pos.x, minX, maxX);
    const cz = clamp(pos.z, minZ, maxZ);
    const dx = pos.x - cx;
    const dz = pos.z - cz;
    const distSq = dx * dx + dz * dz;
    if (distSq >= radius * radius) return false;

    if (distSq > 1e-8) {
        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const nz = dz / dist;
        const pen = radius - dist;
        pos.x += nx * pen;
        pos.z += nz * pen;
        out.nx = nx;
        out.nz = nz;
        out.pen = pen;
        return true;
    }

    const dLeft = pos.x - minX;
    const dRight = maxX - pos.x;
    const dBack = pos.z - minZ;
    const dFront = maxZ - pos.z;
    const minEdge = Math.min(dLeft, dRight, dBack, dFront);

    if (minEdge === dLeft) {
        pos.x = minX - radius;
        out.nx = -1; out.nz = 0; out.pen = dLeft + radius;
    } else if (minEdge === dRight) {
        pos.x = maxX + radius;
        out.nx = 1; out.nz = 0; out.pen = dRight + radius;
    } else if (minEdge === dBack) {
        pos.z = minZ - radius;
        out.nx = 0; out.nz = -1; out.pen = dBack + radius;
    } else {
        pos.z = maxZ + radius;
        out.nx = 0; out.nz = 1; out.pen = dFront + radius;
    }
    return true;
}

/**
 * Resolves Armco track barrier and pit-wall collisions for vehicles or the walking hero.
 * @param {{x: number, y?: number, z: number}} pos
 * @param {number} [radius=1.35]
 * @param {boolean} [isCar=true]
 * @param {Object} [outObj]
 */
export function resolveBarrierCollision(pos, radius = CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS, isCar = true, outObj = _defaultCollisionOut) {
    outObj.collided = false;
    outObj.normalX = 0.0;
    outObj.normalZ = 0.0;
    outObj.penetration = 0.0;
    outObj.hitType = 'none';

    const surf = queryTrackSurface(pos.x, pos.z, _collisionSurfaceScratch);
    const d = surf.signedOffset;
    const absD = Math.abs(d);
    const bnx = surf.binormal.x;
    const bnz = surf.binormal.z;
    const barrierOff = CIRCUIT_CONSTANTS.BARRIER_OFFSET;
    const inPitCorridor = (pos.x > -2.0 && pos.x < 25.0 && pos.z > CIRCUIT_CONSTANTS.PIT_EXIT_Z && pos.z < CIRCUIT_CONSTANTS.PIT_ENTRY_Z);

    if (isCar) {
        if (d < 0.0 && absD < barrierOff + 4.5 && (d - radius) < -barrierOff) {
            const pen = -barrierOff - (d - radius);
            pos.x += bnx * pen;
            pos.z += bnz * pen;
            outObj.collided = true; outObj.normalX = bnx; outObj.normalZ = bnz; outObj.penetration = pen; outObj.hitType = 'barrier';
            return outObj;
        }
        if (!inPitCorridor && d > 0.0 && absD < barrierOff + 4.5 && (d + radius) > barrierOff) {
            const pen = (d + radius) - barrierOff;
            pos.x -= bnx * pen;
            pos.z -= bnz * pen;
            outObj.collided = true; outObj.normalX = -bnx; outObj.normalZ = -bnz; outObj.penetration = pen; outObj.hitType = 'barrier';
            return outObj;
        }
    } else {
        const railHalfThick = 0.25;
        if (Math.abs(d + barrierOff) < (radius + railHalfThick)) {
            const sign = (d + barrierOff) >= 0 ? 1.0 : -1.0;
            const delta = (-barrierOff + sign * (radius + railHalfThick)) - d;
            pos.x += bnx * delta;
            pos.z += bnz * delta;
            outObj.collided = true; outObj.normalX = bnx * sign; outObj.normalZ = bnz * sign; outObj.penetration = Math.abs(delta); outObj.hitType = 'barrier';
            return outObj;
        }
        if (!inPitCorridor && Math.abs(d - barrierOff) < (radius + railHalfThick)) {
            const sign = (d - barrierOff) >= 0 ? 1.0 : -1.0;
            const delta = (barrierOff + sign * (radius + railHalfThick)) - d;
            pos.x += bnx * delta;
            pos.z += bnz * delta;
            outObj.collided = true; outObj.normalX = bnx * sign; outObj.normalZ = bnz * sign; outObj.penetration = Math.abs(delta); outObj.hitType = 'barrier';
            return outObj;
        }
    }

    if (inPitCorridor) {
        if (isCar && pos.x + radius > CIRCUIT_CONSTANTS.PIT_OUTER_BARRIER_X) {
            const pen = (pos.x + radius) - CIRCUIT_CONSTANTS.PIT_OUTER_BARRIER_X;
            pos.x -= pen;
            outObj.collided = true; outObj.normalX = -1.0; outObj.normalZ = 0.0; outObj.penetration = pen; outObj.hitType = 'barrier';
            return outObj;
        }
        if (pos.z <= CIRCUIT_CONSTANTS.PIT_WALL_START_Z && pos.z >= CIRCUIT_CONSTANTS.PIT_WALL_END_Z) {
            const wallX = CIRCUIT_CONSTANTS.PIT_WALL_X;
            const halfT = CIRCUIT_CONSTANTS.PIT_WALL_HALF_THICKNESS;
            if (Math.abs(pos.x - wallX) < (radius + halfT)) {
                const sign = pos.x < wallX ? -1.0 : 1.0;
                const targetX = wallX + sign * (radius + halfT);
                const pen = Math.abs(targetX - pos.x);
                pos.x = targetX;
                outObj.collided = true; outObj.normalX = sign; outObj.normalZ = 0.0; outObj.penetration = pen; outObj.hitType = 'pitwall';
                return outObj;
            }
        }
    }
    return outObj;
}

/**
 * Full solid-world collision resolver (barriers, pit wall, buildings, dynamic entities).
 * @param {{x: number, y?: number, z: number}} pos
 * @param {number} [radius=1.35]
 * @param {boolean} [isCar=true]
 * @param {Array|null} [dynamicObstacles=null]
 * @param {Object} [outObj]
 */
export function resolveObstacleCollision(
    pos,
    radius = CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS,
    isCar = true,
    dynamicObstacles = null,
    outObj = _defaultCollisionOut
) {
    resolveBarrierCollision(pos, radius, isCar, outObj);
    let maxPen = outObj.penetration;

    for (let i = 0; i < STATIC_COLLIDERS.length; i++) {
        const b = STATIC_COLLIDERS[i];
        if (pushOutAABB2D(pos, radius, b.minX, b.maxX, b.minZ, b.maxZ, _aabbHitScratch) && _aabbHitScratch.pen >= maxPen) {
            maxPen = _aabbHitScratch.pen;
            outObj.collided = true;
            outObj.normalX = _aabbHitScratch.nx;
            outObj.normalZ = _aabbHitScratch.nz;
            outObj.penetration = _aabbHitScratch.pen;
            outObj.hitType = 'building';
        }
    }

    if (dynamicObstacles && dynamicObstacles.length > 0) {
        for (let i = 0; i < dynamicObstacles.length; i++) {
            const obs = dynamicObstacles[i];
            if (!obs) continue;
            const ox = obs.position ? obs.position.x : obs.x;
            const oz = obs.position ? obs.position.z : obs.z;
            const orad = obs.radius !== undefined ? obs.radius : CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS;
            const dx = pos.x - ox;
            const dz = pos.z - oz;
            const minDist = radius + orad;
            const distSq = dx * dx + dz * dz;
            if (distSq > 1e-7 && distSq < minDist * minDist) {
                const dist = Math.sqrt(distSq);
                const nx = dx / dist;
                const nz = dz / dist;
                const pen = minDist - dist;
                pos.x += nx * pen;
                pos.z += nz * pen;
                if (pen >= maxPen) {
                    maxPen = pen;
                    outObj.collided = true;
                    outObj.normalX = nx;
                    outObj.normalZ = nz;
                    outObj.penetration = pen;
                    outObj.hitType = 'vehicle';
                }
            }
        }
    }

    return outObj;
}
