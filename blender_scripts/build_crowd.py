"""
Builds crowd_personas.glb (6 sculpted anatomical low-poly pose meshes ~290-335 tris each)
plus packed 512x512 RGBA semantic tint atlas Crowd_Atlas_Diff in Blender 5.2 LTS.

Pipeline:
1. Imports Character_Human.glb to extract real skin tone & jacket luminance + exact skeleton proportions.
2. Analytically poses Character_Human.glb's full skeleton (including LeftShoulder / RightShoulder) via
   Law-of-Cosines 2-bone IK and directional bone aiming for all 6 racing personas.
3. Builds clean, manifold, connected bone-fitted anatomical low-poly meshes (torso/pelvis, sculpted head
   with nose/jaw/brow, hair/cap/visored pit helmet, biceps/forearms/hands, thighs/knees/calves/sneakers,
   smartphone, radio headset) directly around the posed joint hierarchy (~292-332 tris each).
4. Exports crowd_personas.glb (Y+ up, facing +Z, exact grounded/seated origins), patches material
   alphaMode to OPAQUE while preserving the 32-bit RGBA PNG tint mask, and renders visual preview.
"""

import math
import os
import struct
import json
import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix, Euler

ROOT_DIR = r"c:\Users\adith\OneDrive\Desktop\mayur\3D works\Car"
SRC_CHAR_GLB = os.path.join(ROOT_DIR, "assets", "models", "Character_Human.glb")
OUT_GLB = os.path.join(ROOT_DIR, "assets", "models", "crowd_personas.glb")
PREVIEW_DIR = r"C:\Users\adith\.gemini\antigravity\brain\5f507e82-6982-47ab-b104-7a11ef51e78f\scratch\wave22_m4"
PREVIEW_PNG = os.path.join(PREVIEW_DIR, "crowd_blender_preview.png")

ATLAS_SIZE = 512
S_CHAR = 1.74 / 1.865  # Exact scale from 1.865m Character_Human to ~1.74m Three.js standing height

# Padded UV boxes [u0, u1, v0, v1] inside 512x512 Crowd_Atlas_Diff (v=0 bottom .. v=1 top in Blender)
# Top half (v >= 0.50): Alpha = 0 (NON-tintable). Bottom half (v < 0.50): Alpha = 255 (TINTABLE).
UV_TILES = {
    "HEAD":         (8/512,   248/512, 264/512, 504/512),  # 240x240 cylindrical portrait head, Alpha=0
    "HAIR":         (0.515,   0.735,   0.765,   0.985),    # 128x128 dark espresso hair, Alpha=0
    "BARE_SKIN":    (0.765,   0.985,   0.765,   0.985),    # 128x128 warm hand skin, Alpha=0
    "BOTTOM":       (0.515,   0.735,   0.515,   0.735),    # 128x128 dark navy/slate denim, Alpha=0
    "FOOTWEAR":     (0.762,   0.863,   0.515,   0.735),    # 64x128 charcoal sneaker + midsole stripe, Alpha=0
    "GLOVE_VISOR":  (0.890,   0.985,   0.515,   0.610),    # 64x64 smoked visor / gloves / headset, Alpha=0
    "PHONE_SCREEN": (0.890,   0.985,   0.640,   0.735),    # 64x64 glowing cyan phone feed, Alpha=0
    "TOP":          (8/512,   248/512, 8/512,   248/512),  # 240x240 neutral bright jacket/tee folds, Alpha=255
    "CAP_HELMET":   (0.515,   0.735,   0.265,   0.485),    # 128x128 bright shell/cap, Alpha=255
    "VEST_OVERALLS":(0.765,   0.985,   0.015,   0.485),    # 128x256 bright overalls/hi-vis vest, Alpha=255
}


# ---------------------------------------------------------------------------
# Analytical IK Helpers (including full Spine2 -> Shoulder -> Arm -> Hand)
# ---------------------------------------------------------------------------

def solve_two_bone_ik(arm_obj, up_name, lo_name, end_name, parent_arm_mat, target_pos, pole_dir):
    up_b = arm_obj.data.bones[up_name]
    lo_b = arm_obj.data.bones[lo_name]
    end_b = arm_obj.data.bones[end_name]
    par_b = up_b.parent

    rel_up = (par_b.matrix_local.inverted() @ up_b.matrix_local) if par_b else up_b.matrix_local
    M_up_base = parent_arm_mat @ rel_up
    P0 = M_up_base.translation.copy()

    L1 = (lo_b.head_local - up_b.head_local).length
    L2 = (end_b.head_local - lo_b.head_local).length

    v = target_pos - P0
    dist = min(max(v.length, abs(L1 - L2) + 0.008), (L1 + L2) - 0.004)
    u = v.normalized()

    cos_a = max(-1.0, min(1.0, (L1 * L1 + dist * dist - L2 * L2) / (2.0 * L1 * dist)))
    sin_a = math.sqrt(max(0.0, 1.0 - cos_a * cos_a))
    perp = pole_dir - u * pole_dir.dot(u)
    if perp.length < 1e-5:
        perp = Vector((0, 0, 1)).cross(u)
        if perp.length < 1e-5:
            perp = Vector((1, 0, 0)).cross(u)
    perp.normalize()
    P1 = P0 + u * (L1 * cos_a) + perp * (L1 * sin_a)

    d1 = (P1 - P0).normalized()
    R_up_base = M_up_base.to_3x3()
    y_up_base = (R_up_base @ Vector((0, 1, 0))).normalized()
    q_up_arm = y_up_base.rotation_difference(d1)
    q_up_local = (R_up_base.inverted() @ q_up_arm.to_matrix() @ R_up_base).to_quaternion()

    M_up_posed = M_up_base @ q_up_local.to_matrix().to_4x4()
    rel_lo = up_b.matrix_local.inverted() @ lo_b.matrix_local
    M_lo_base = M_up_posed @ rel_lo
    P1_actual = M_lo_base.translation.copy()

    d2 = (target_pos - P1_actual).normalized()
    R_lo_base = M_lo_base.to_3x3()
    y_lo_base = (R_lo_base @ Vector((0, 1, 0))).normalized()
    q_lo_arm = y_lo_base.rotation_difference(d2)
    q_lo_local = (R_lo_base.inverted() @ q_lo_arm.to_matrix() @ R_lo_base).to_quaternion()

    M_lo_posed = M_lo_base @ q_lo_local.to_matrix().to_4x4()
    return q_up_local, q_lo_local, M_lo_posed


def aim_bone_local(arm_obj, bone_name, parent_arm_mat, target_dir, up_hint=None):
    b = arm_obj.data.bones[bone_name]
    par_b = b.parent
    rel = (par_b.matrix_local.inverted() @ b.matrix_local) if par_b else b.matrix_local
    M_base = parent_arm_mat @ rel
    R_base = M_base.to_3x3()
    y_cur = (R_base @ Vector((0, 1, 0))).normalized()
    d = target_dir.normalized()
    q_arm = y_cur.rotation_difference(d)

    if up_hint is not None:
        z_cur = (q_arm.to_matrix() @ R_base @ Vector((0, 0, 1))).normalized()
        uh = up_hint - d * up_hint.dot(d)
        zc = z_cur - d * z_cur.dot(d)
        if uh.length > 1e-4 and zc.length > 1e-4:
            uh.normalize()
            zc.normalize()
            q_arm = zc.rotation_difference(uh) @ q_arm

    q_local = (R_base.inverted() @ q_arm.to_matrix() @ R_base).to_quaternion()
    M_posed = M_base @ q_local.to_matrix().to_4x4()
    return q_local, M_posed


def chain_mat(arm_obj, bone_name, parent_arm_mat, euler_xyz=(0.0, 0.0, 0.0), loc_delta=(0.0, 0.0, 0.0)):
    b = arm_obj.data.bones[bone_name]
    par_b = b.parent
    rel = (par_b.matrix_local.inverted() @ b.matrix_local) if par_b else b.matrix_local
    M_base = parent_arm_mat @ rel
    q_local = Euler(euler_xyz, "XYZ").to_quaternion()
    pb = arm_obj.pose.bones[bone_name]
    pb.rotation_mode = "QUATERNION"
    pb.rotation_quaternion = q_local
    pb.location = Vector(loc_delta)
    T = Matrix.Translation(Vector(loc_delta)) @ q_local.to_matrix().to_4x4()
    return M_base @ T


def set_bone_aim(arm_obj, bone_name, parent_mat, target_dir, up_hint=None):
    q, M = aim_bone_local(arm_obj, bone_name, parent_mat, target_dir, up_hint=up_hint)
    pb = arm_obj.pose.bones[bone_name]
    pb.rotation_mode = "QUATERNION"
    pb.rotation_quaternion = q
    return M


def set_ik(arm_obj, up_n, lo_n, end_n, par_mat, target_pos, pole_dir):
    q_up, q_lo, M_lo = solve_two_bone_ik(arm_obj, up_n, lo_n, end_n, par_mat, Vector(target_pos), Vector(pole_dir))
    for name, q in ((up_n, q_up), (lo_n, q_lo)):
        pb = arm_obj.pose.bones[name]
        pb.rotation_mode = "QUATERNION"
        pb.rotation_quaternion = q
    rel_end = arm_obj.data.bones[lo_n].matrix_local.inverted() @ arm_obj.data.bones[end_n].matrix_local
    return M_lo @ rel_end


# ---------------------------------------------------------------------------
# 512x512 RGBA Semantic Atlas Construction
# ---------------------------------------------------------------------------

def _get_img_rgba_float(img_name):
    img = bpy.data.images.get(img_name)
    if img is None or img.size[0] == 0:
        return None
    w, h = img.size[0], img.size[1]
    arr = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(arr)
    return arr.reshape((h, w, 4))


def _bilinear_resize(src, out_h, out_w):
    sh, sw, _ = src.shape
    ys = np.linspace(0.0, sh - 1.0, out_h, dtype=np.float32)
    xs = np.linspace(0.0, sw - 1.0, out_w, dtype=np.float32)
    y0 = np.floor(ys).astype(np.int32)
    x0 = np.floor(xs).astype(np.int32)
    y1 = np.minimum(y0 + 1, sh - 1)
    x1 = np.minimum(x0 + 1, sw - 1)
    wy = (ys - y0)[:, None, None]
    wx = (xs - x0)[None, :, None]
    top = src[y0][:, x0] * (1.0 - wx) + src[y0][:, x1] * wx
    bot = src[y1][:, x0] * (1.0 - wx) + src[y1][:, x1] * wx
    return top * (1.0 - wy) + bot * wy


def _fill_padded_box(atlas, x0, y0, x1, y1, pad, block, alpha_val):
    inner_h = (y1 - y0) - 2 * pad
    inner_w = (x1 - x0) - 2 * pad
    resized = _bilinear_resize(block, inner_h, inner_w)
    atlas[y0 + pad:y1 - pad, x0 + pad:x1 - pad, :3] = np.clip(resized[:, :, :3], 0.0, 1.0)
    for p in range(pad):
        atlas[y0 + p, x0 + pad:x1 - pad, :3] = atlas[y0 + pad, x0 + pad:x1 - pad, :3]
        atlas[y1 - 1 - p, x0 + pad:x1 - pad, :3] = atlas[y1 - pad - 1, x0 + pad:x1 - pad, :3]
    for p in range(pad):
        atlas[y0:y1, x0 + p, :3] = atlas[y0:y1, x0 + pad, :3]
        atlas[y0:y1, x1 - 1 - p, :3] = atlas[y0:y1, x1 - pad - 1, :3]
    atlas[y0:y1, x0:x1, 3] = alpha_val


def build_crowd_atlas_image():
    """Creates packed 512x512 RGBA image Crowd_Atlas_Diff in Blender bottom-to-top UV space."""
    S = ATLAS_SIZE
    atlas = np.zeros((S, S, 4), dtype=np.float32)

    # Extract true median skin color from Character_Human's Wolf3D_Head baseColor.001
    head_src = _get_img_rgba_float("baseColor.001")
    if head_src is not None:
        cheek = head_src[int(head_src.shape[0]*0.45):int(head_src.shape[0]*0.60),
                         int(head_src.shape[1]*0.30):int(head_src.shape[1]*0.45), :3]
        skin_rgb = np.median(cheek.reshape(-1, 3), axis=0) if cheek.size else np.array([0.82, 0.60, 0.48], dtype=np.float32)
        skin_rgb = np.clip(skin_rgb * 1.10, 0.55, 0.92)
    else:
        skin_rgb = np.array([0.82, 0.60, 0.48], dtype=np.float32)

    # 1. CYLINDRICAL PORTRAIT HEAD (Alpha=0, 240x240)
    # u=0.5 is dead-center nose/eyes; v=0 is bottom neck, v=1 is top forehead/crown
    H = 240
    hu = np.linspace(0.0, 1.0, H, dtype=np.float32)[None, :]
    hv = np.linspace(0.0, 1.0, H, dtype=np.float32)[:, None]
    face = np.ones((H, H, 4), dtype=np.float32)
    # Natural warm skin tone + subtle cheek warmth + jaw/neck shadow
    chin_shadow = 1.0 - 0.22 * np.exp(-((hv - 0.16) ** 2) / 0.008)
    nose_hi = 1.0 + 0.06 * np.exp(-((hu - 0.50) ** 2) / 0.003) * np.exp(-((hv - 0.56) ** 2) / 0.020)
    face[:, :, 0] = np.clip(skin_rgb[0] * chin_shadow * nose_hi, 0.0, 1.0)
    face[:, :, 1] = np.clip(skin_rgb[1] * chin_shadow * nose_hi * 0.98, 0.0, 1.0)
    face[:, :, 2] = np.clip(skin_rgb[2] * chin_shadow * nose_hi * 0.95, 0.0, 1.0)

    # Subtle cheekbone blush
    for sx in (0.39, 0.61):
        cheek_w = np.exp(-((hu - sx) ** 2) / 0.0022 - ((hv - 0.49) ** 2) / 0.004)
        face[:, :, 0] = np.clip(face[:, :, 0] + 0.05 * cheek_w, 0.0, 1.0)
        face[:, :, 1] = np.clip(face[:, :, 1] - 0.01 * cheek_w, 0.0, 1.0)

    # Eyes (sclera + dark espresso iris) & eyebrows aligned cleanly to ring 2-3 (hv ~ 0.54..0.61)
    for sx in (0.420, 0.580):
        eye_socket = np.exp(-((hu - sx) ** 2) / 0.0018 - ((hv - 0.54) ** 2) / 0.0014)
        face[:, :, :3] *= (1.0 - 0.16 * eye_socket)[:, :, None]
        sclera = np.exp(-((hu - sx) ** 2) / 0.00075 - ((hv - 0.54) ** 2) / 0.00035)
        sclera_m = np.clip((sclera - 0.32) * 3.0, 0.0, 1.0)[:, :, None]
        face[:, :, :3] = face[:, :, :3] * (1.0 - sclera_m) + np.array([0.93, 0.91, 0.89]) * sclera_m
        iris = np.exp(-((hu - sx) ** 2) / 0.00024 - ((hv - 0.54) ** 2) / 0.00025)
        iris_m = np.clip((iris - 0.32) * 4.0, 0.0, 1.0)[:, :, None]
        face[:, :, :3] = face[:, :, :3] * (1.0 - iris_m) + np.array([0.11, 0.07, 0.05]) * iris_m
        brow = np.exp(-((hu - sx) ** 2) / 0.0012 - ((hv - 0.615) ** 2) / 0.00022)
        brow_m = np.clip((brow - 0.25) * 2.5, 0.0, 1.0)[:, :, None]
        face[:, :, :3] = face[:, :, :3] * (1.0 - brow_m * 0.78) + np.array([0.15, 0.10, 0.07]) * (brow_m * 0.78)

    # Natural lips at v ~ 0.35, u ~ 0.50
    mouth = np.exp(-((hu - 0.50) ** 2) / 0.0015 - ((hv - 0.35) ** 2) / 0.00030)
    mouth_m = np.clip((mouth - 0.25) * 2.4, 0.0, 1.0)[:, :, None]
    face[:, :, :3] = face[:, :, :3] * (1.0 - mouth_m * 0.65) + np.array([0.62, 0.34, 0.30]) * (mouth_m * 0.65)

    # Subtle hair sideburns & nape fade on outer |u - 0.5| > 0.24 & top/back
    side_mask = np.clip((np.abs(hu - 0.50) - 0.25) * 14.0, 0.0, 1.0) * np.clip((hv - 0.26) * 5.0, 0.0, 1.0)
    top_mask = np.clip((hv - 0.82) * 10.0, 0.0, 1.0)
    nape_hair = np.maximum(side_mask, top_mask)[:, :, None]
    face[:, :, :3] = face[:, :, :3] * (1.0 - nape_hair * 0.85) + np.array([0.17, 0.12, 0.09]) * (nape_hair * 0.85)

    _fill_padded_box(atlas, 0, 256, 256, 512, 8, face, 0.0)

    # 2. BARE_SKIN (Alpha=0) - warm natural hand skin
    yy, xx = np.mgrid[0:112, 0:112]
    hand_shade = (0.94 + 0.06 * np.sin((yy / 112.0) * math.pi))[:, :, None]
    hand_block = np.ones((112, 112, 4), dtype=np.float32)
    hand_block[:, :, :3] = skin_rgb[None, None, :] * hand_shade
    _fill_padded_box(atlas, 384, 384, 512, 512, 6, hand_block, 0.0)

    # 3. HAIR (Alpha=0) - dark espresso hair strand texture
    rng = np.random.default_rng(1414)
    hair_u = np.arange(112, dtype=np.float32)[None, :]
    strand = 0.84 + 0.16 * np.sin(hair_u * 0.90) + rng.normal(0.0, 0.03, (112, 112)).astype(np.float32)
    hair_block = np.ones((112, 112, 4), dtype=np.float32)
    hair_block[:, :, 0] = 0.21 * strand
    hair_block[:, :, 1] = 0.15 * strand
    hair_block[:, :, 2] = 0.11 * strand
    _fill_padded_box(atlas, 256, 384, 384, 512, 6, hair_block, 0.0)

    # 4. TROUSERS / DENIM (Alpha=0) - crisp indigo/slate denim weave + seam shading
    twill = 0.92 + 0.08 * np.sin((xx + yy) * 0.85) + 0.04 * np.cos(yy * 0.25)
    denim_block = np.ones((112, 112, 4), dtype=np.float32)
    knee_hi = 1.0 + 0.10 * np.sin((yy / 112.0) * math.pi)
    denim_block[:, :, 0] = 0.17 * twill * knee_hi
    denim_block[:, :, 1] = 0.20 * twill * knee_hi
    denim_block[:, :, 2] = 0.28 * twill * knee_hi
    _fill_padded_box(atlas, 256, 256, 384, 384, 6, denim_block, 0.0)

    # 5. FOOTWEAR (Alpha=0) - charcoal sneakers with bright rubber midsole along v < 0.22
    boot_block = np.ones((116, 52, 4), dtype=np.float32)
    by = np.linspace(0.0, 1.0, 116, dtype=np.float32)[:, None]
    boot_lum = 0.14 + 0.06 * by
    boot_block[:, :, :3] = boot_lum[:, :, None] * np.array([0.92, 0.95, 1.05], dtype=np.float32)
    boot_block[:24, :, :3] = [0.78, 0.79, 0.81]
    _fill_padded_box(atlas, 384, 256, 448, 384, 5, boot_block, 0.0)

    # 6. GLOVE_VISOR (Alpha=0) - smoked helmet visor / dark Nomex gloves / headset
    vis_block = np.ones((52, 52, 4), dtype=np.float32)
    vy = np.linspace(0.0, 1.0, 52, dtype=np.float32)[:, None]
    vx = np.linspace(0.0, 1.0, 52, dtype=np.float32)[None, :]
    sheen = np.exp(-((vy - 0.65 - 0.18 * vx) ** 2) / 0.018) * 0.34
    vis_block[:, :, 0] = 0.10 + sheen * 0.78
    vis_block[:, :, 1] = 0.12 + sheen * 0.92
    vis_block[:, :, 2] = 0.16 + sheen * 1.18
    _fill_padded_box(atlas, 448, 256, 512, 320, 5, vis_block, 0.0)

    # 7. PHONE_SCREEN (Alpha=0) - crisp bright F1 broadcast cyan-white glow + dark frame
    ph_block = np.full((52, 52, 4), [0.08, 0.09, 0.12, 0.0], dtype=np.float32)
    py_g = np.linspace(0.0, 1.0, 42, dtype=np.float32)[:, None]
    px_g = np.linspace(0.0, 1.0, 42, dtype=np.float32)[None, :]
    ph_block[5:47, 5:47, 0] = 0.38 + 0.50 * (1.0 - py_g) * (0.5 + 0.5 * px_g)
    ph_block[5:47, 5:47, 1] = 0.80 + 0.18 * (1.0 - py_g)
    ph_block[5:47, 5:47, 2] = 0.98
    ph_block[12:18, 12:36, :3] = [0.95, 0.22, 0.18]
    _fill_padded_box(atlas, 448, 320, 512, 384, 5, ph_block, 0.0)

    # 8. OUTFIT_TOP (Alpha=255) - tailored team jacket/hoodie fabric (clean subtle vertical zip, weave & vertical shading, no limb bands!)
    tu = np.linspace(0.0, 1.0, 240, dtype=np.float32)[None, :]
    tv = np.linspace(0.0, 1.0, 240, dtype=np.float32)[:, None]
    zip_fold = np.exp(-((tu - 0.50) ** 2) / 0.0006) * 0.16
    collar_rim = np.exp(-((tv - 0.92) ** 2) / 0.0014) * 0.18
    waist_hem = np.exp(-((tv - 0.06) ** 2) / 0.0016) * 0.18
    fold_rip = 0.028 * np.sin(tu * 22.0 + tv * 5.0)
    weave = 0.022 * np.sin(tu * 115.0) * np.cos(tv * 115.0)
    top_lum = np.clip(0.90 - zip_fold - collar_rim - waist_hem + fold_rip + weave, 0.56, 0.97)
    top_block = np.ones((240, 240, 4), dtype=np.float32)
    top_block[:, :, :3] = top_lum[:, :, None]
    _fill_padded_box(atlas, 0, 0, 256, 256, 8, top_block, 1.0)

    # 9. CAP_HELMET (Alpha=255) - sculpted pit helmet / peaked cap shell with racing crown stripe & rim seal
    ch_y = np.linspace(0.0, 1.0, 112, dtype=np.float32)[:, None]
    ch_x = np.linspace(0.0, 1.0, 112, dtype=np.float32)[None, :]
    ch_stripe = np.exp(-((ch_x - 0.50) ** 2) / 0.0040) * 0.18
    ch_rim = np.exp(-((ch_y - 0.06) ** 2) / 0.0020) * 0.26
    ch_shade = np.clip(0.88 + 0.10 * np.sin(ch_y * math.pi) - 0.06 * np.abs(ch_x - 0.5) - ch_rim + ch_stripe * 0.65, 0.48, 0.99)
    ch_block = np.ones((112, 112, 4), dtype=np.float32)
    ch_block[:, :, :3] = ch_shade[:, :, None]
    _fill_padded_box(atlas, 256, 128, 384, 256, 6, ch_block, 1.0)

    # 10. VEST_OVERALLS (Alpha=255) - clean FIA woven Nomex overalls / hi-vis vest (subtle vertical zip & weave, no repeating limb stripes!)
    vx = np.linspace(0.0, 1.0, 112, dtype=np.float32)[None, :]
    vy = np.linspace(0.0, 1.0, 240, dtype=np.float32)[:, None]
    zip_l = np.exp(-((vx - 0.50) ** 2) / 0.0010) * 0.16
    weave_v = 0.025 * np.sin(vx * 92.0) * np.cos(vy * 140.0)
    side_shade = np.clip((np.abs(vx - 0.50) - 0.34) * 10.0, 0.0, 1.0) * 0.12
    vo_lum = np.clip(0.90 + 0.06 * np.sin(vy * math.pi) - zip_l - side_shade + weave_v, 0.58, 0.96)
    vo_block = np.ones((240, 112, 4), dtype=np.float32)
    vo_block[:, :, :3] = vo_lum[:, :, None]
    _fill_padded_box(atlas, 384, 0, 512, 256, 6, vo_block, 1.0)

    # Safety fill bottom-center spare area
    atlas[0:128, 256:384, :3] = 0.85
    atlas[0:128, 256:384, 3] = 1.0

    img = bpy.data.images.new("Crowd_Atlas_Diff", width=S, height=S, alpha=True)
    img.colorspace_settings.name = "sRGB"
    img.alpha_mode = "STRAIGHT"
    img.pixels.foreach_set(atlas.ravel())
    img.pack()
    return img


def get_or_create_crowd_material(atlas_img):
    mat = bpy.data.materials.get("Mat_Crowd_Atlas")
    if mat is not None:
        return mat
    mat = bpy.data.materials.new("Mat_Crowd_Atlas")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.72
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.25

    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = atlas_img
    tex.interpolation = "Linear"
    tex.extension = "EXTEND"

    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    # Connect Alpha during glTF export so Blender writes RGBA (32-bit) PNG; post-step sets alphaMode=OPAQUE
    nt.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


# ---------------------------------------------------------------------------
# Skeleton Posing (with complete Spine2 -> Shoulder -> Arm -> Hand chain!)
# ---------------------------------------------------------------------------

def pose_persona(arm_obj, spec_name):
    """Analytically poses Character_Human (+Y forward, +Z up) for each of the 6 racing roles."""
    if spec_name == "Spectator_Seated_Watch":
        M_hips = chain_mat(arm_obj, "Hips", Matrix.Identity(4), (0, 0, 0), (0, 0, 0))
        M_sp = set_bone_aim(arm_obj, "Spine", M_hips, Vector((0, 0.06, 1.0)), Vector((0, 1, 0)))
        M_sp1 = set_bone_aim(arm_obj, "Spine1", M_sp, Vector((0, 0.04, 1.0)), Vector((0, 1, 0)))
        M_sp2 = set_bone_aim(arm_obj, "Spine2", M_sp1, Vector((0, 0.02, 1.0)), Vector((0, 1, 0)))
        M_nk = set_bone_aim(arm_obj, "Neck", M_sp2, Vector((0, 0.04, 1.0)), Vector((0, 1, 0)))
        set_bone_aim(arm_obj, "Head", M_nk, Vector((-0.05, 0.12, 1.0)), Vector((0, 1, 0)))

        # Seated 90° knees (forward knees at +0.39, ankles straight down at +0.41, 0.56)
        M_lf = set_ik(arm_obj, "LeftUpLeg", "LeftLeg", "LeftFoot", M_hips, (-0.125, 0.415, 0.565), (0, 1, 0.35))
        M_rf = set_ik(arm_obj, "RightUpLeg", "RightLeg", "RightFoot", M_hips, (0.125, 0.415, 0.565), (0, 1, 0.35))
        set_bone_aim(arm_obj, "LeftToeBase", M_lf, Vector((0, 1, -0.05)), Vector((0, 0, 1)))
        set_bone_aim(arm_obj, "RightToeBase", M_rf, Vector((0, 1, -0.05)), Vector((0, 0, 1)))

        M_lsh = chain_mat(arm_obj, "LeftShoulder", M_sp2)
        M_rsh = chain_mat(arm_obj, "RightShoulder", M_sp2)
        set_ik(arm_obj, "LeftArm", "LeftForeArm", "LeftHand", M_lsh, (-0.10, 0.33, 1.18), (-0.75, -0.15, -0.55))
        set_ik(arm_obj, "RightArm", "RightForeArm", "RightHand", M_rsh, (0.10, 0.33, 1.18), (0.75, -0.15, -0.55))

    elif spec_name == "Spectator_Seated_Cheer":
        M_hips = chain_mat(arm_obj, "Hips", Matrix.Identity(4), (0, 0, 0), (0, 0, 0))
        M_sp = set_bone_aim(arm_obj, "Spine", M_hips, Vector((0, 0.18, 1.0)), Vector((0, 1, 0)))
        M_sp1 = set_bone_aim(arm_obj, "Spine1", M_sp, Vector((0, 0.20, 1.0)), Vector((0, 1, 0)))
        M_sp2 = set_bone_aim(arm_obj, "Spine2", M_sp1, Vector((0, 0.14, 1.0)), Vector((0, 1, 0)))
        M_nk = set_bone_aim(arm_obj, "Neck", M_sp2, Vector((0, 0.04, 1.0)), Vector((0, 1, 0)))
        set_bone_aim(arm_obj, "Head", M_nk, Vector((0.06, 0.05, 1.0)), Vector((0, 1, 0)))

        M_lf = set_ik(arm_obj, "LeftUpLeg", "LeftLeg", "LeftFoot", M_hips, (-0.13, 0.415, 0.565), (0, 1, 0.35))
        M_rf = set_ik(arm_obj, "RightUpLeg", "RightLeg", "RightFoot", M_hips, (0.13, 0.415, 0.565), (0, 1, 0.35))
        set_bone_aim(arm_obj, "LeftToeBase", M_lf, Vector((0, 1, -0.05)), Vector((0, 0, 1)))
        set_bone_aim(arm_obj, "RightToeBase", M_rf, Vector((0, 1, -0.05)), Vector((0, 0, 1)))

        # Shoulders raised slightly for authentic cheering fists overhead (y ~ +0.85..+1.05m above seat)
        M_lsh = set_bone_aim(arm_obj, "LeftShoulder", M_sp2, Vector((-1.0, 0.0, 0.25)), Vector((0, 1, 0)))
        M_rsh = set_bone_aim(arm_obj, "RightShoulder", M_sp2, Vector((1.0, 0.0, 0.25)), Vector((0, 1, 0)))
        set_ik(arm_obj, "LeftArm", "LeftForeArm", "LeftHand", M_lsh, (-0.26, 0.26, 1.94), (-0.75, 0.30, -0.40))
        set_ik(arm_obj, "RightArm", "RightForeArm", "RightHand", M_rsh, (0.29, 0.30, 1.82), (0.75, 0.30, -0.40))

    elif spec_name == "Spectator_Standing_Cheer":
        M_hips = chain_mat(arm_obj, "Hips", Matrix.Identity(4), (0, 0, 0), (0, 0, -0.015))
        M_sp = set_bone_aim(arm_obj, "Spine", M_hips, Vector((0, -0.03, 1.0)), Vector((0, 1, 0)))
        M_sp1 = set_bone_aim(arm_obj, "Spine1", M_sp, Vector((0, -0.04, 1.0)), Vector((0, 1, 0)))
        M_sp2 = set_bone_aim(arm_obj, "Spine2", M_sp1, Vector((0, -0.02, 1.0)), Vector((0, 1, 0)))
        M_nk = set_bone_aim(arm_obj, "Neck", M_sp2, Vector((0, 0.03, 1.0)), Vector((0, 1, 0)))
        set_bone_aim(arm_obj, "Head", M_nk, Vector((-0.04, 0.05, 1.0)), Vector((0, 1, 0)))

        M_lf = set_ik(arm_obj, "LeftUpLeg", "LeftLeg", "LeftFoot", M_hips, (-0.155, 0.02, 0.12), (0, 1, 0))
        M_rf = set_ik(arm_obj, "RightUpLeg", "RightLeg", "RightFoot", M_hips, (0.155, -0.02, 0.12), (0, 1, 0))
        set_bone_aim(arm_obj, "LeftToeBase", M_lf, Vector((0, 1, -0.05)), Vector((0, 0, 1)))
        set_bone_aim(arm_obj, "RightToeBase", M_rf, Vector((0, 1, -0.05)), Vector((0, 0, 1)))

        M_lsh = set_bone_aim(arm_obj, "LeftShoulder", M_sp2, Vector((-1.0, 0.0, 0.28)), Vector((0, 1, 0)))
        M_rsh = set_bone_aim(arm_obj, "RightShoulder", M_sp2, Vector((1.0, 0.0, 0.28)), Vector((0, 1, 0)))
        set_ik(arm_obj, "LeftArm", "LeftForeArm", "LeftHand", M_lsh, (-0.28, 0.16, 1.98), (-0.75, 0.25, -0.45))
        set_ik(arm_obj, "RightArm", "RightForeArm", "RightHand", M_rsh, (0.31, 0.18, 1.92), (0.75, 0.25, -0.45))

    elif spec_name == "Spectator_Standing_Phone":
        M_hips = chain_mat(arm_obj, "Hips", Matrix.Identity(4), (0, 0, 0), (0, 0, -0.01))
        M_sp = set_bone_aim(arm_obj, "Spine", M_hips, Vector((0, 0.03, 1.0)), Vector((0, 1, 0)))
        M_sp1 = set_bone_aim(arm_obj, "Spine1", M_sp, Vector((0, 0.03, 1.0)), Vector((0, 1, 0)))
        M_sp2 = set_bone_aim(arm_obj, "Spine2", M_sp1, Vector((0, 0.02, 1.0)), Vector((0, 1, 0)))
        M_nk = set_bone_aim(arm_obj, "Neck", M_sp2, Vector((0, 0.12, 1.0)), Vector((0, 1, 0)))
        set_bone_aim(arm_obj, "Head", M_nk, Vector((0.0, 0.18, 1.0)), Vector((0, 1, 0)))

        M_lf = set_ik(arm_obj, "LeftUpLeg", "LeftLeg", "LeftFoot", M_hips, (-0.145, -0.01, 0.12), (0, 1, 0))
        M_rf = set_ik(arm_obj, "RightUpLeg", "RightLeg", "RightFoot", M_hips, (0.145, 0.02, 0.12), (0, 1, 0))
        set_bone_aim(arm_obj, "LeftToeBase", M_lf, Vector((0, 1, -0.05)), Vector((0, 0, 1)))
        set_bone_aim(arm_obj, "RightToeBase", M_rf, Vector((0, 1, -0.05)), Vector((0, 0, 1)))

        M_lsh = chain_mat(arm_obj, "LeftShoulder", M_sp2)
        M_rsh = chain_mat(arm_obj, "RightShoulder", M_sp2)
        set_ik(arm_obj, "LeftArm", "LeftForeArm", "LeftHand", M_lsh, (-0.06, 0.36, 1.43), (-0.75, 0.10, -0.55))
        set_ik(arm_obj, "RightArm", "RightForeArm", "RightHand", M_rsh, (0.06, 0.37, 1.47), (0.75, 0.10, -0.55))

    elif spec_name == "Marshal_Trackside":
        M_hips = chain_mat(arm_obj, "Hips", Matrix.Identity(4), (0, 0, 0), (0, 0, -0.01))
        M_sp = set_bone_aim(arm_obj, "Spine", M_hips, Vector((0, 0.03, 1.0)), Vector((0, 1, 0)))
        M_sp1 = set_bone_aim(arm_obj, "Spine1", M_sp, Vector((0, 0.02, 1.0)), Vector((0, 1, 0)))
        M_sp2 = set_bone_aim(arm_obj, "Spine2", M_sp1, Vector((0, 0.0, 1.0)), Vector((0, 1, 0)))
        M_nk = set_bone_aim(arm_obj, "Neck", M_sp2, Vector((0, 0.04, 1.0)), Vector((0, 1, 0)))
        set_bone_aim(arm_obj, "Head", M_nk, Vector((0.04, 0.06, 1.0)), Vector((0, 1, 0)))

        M_lf = set_ik(arm_obj, "LeftUpLeg", "LeftLeg", "LeftFoot", M_hips, (-0.16, 0.03, 0.12), (0, 1, 0))
        M_rf = set_ik(arm_obj, "RightUpLeg", "RightLeg", "RightFoot", M_hips, (0.165, -0.03, 0.12), (0, 1, 0))
        set_bone_aim(arm_obj, "LeftToeBase", M_lf, Vector((0, 1, -0.05)), Vector((0, 0, 1)))
        set_bone_aim(arm_obj, "RightToeBase", M_rf, Vector((0, 1, -0.05)), Vector((0, 0, 1)))

        M_lsh = chain_mat(arm_obj, "LeftShoulder", M_sp2)
        M_rsh = chain_mat(arm_obj, "RightShoulder", M_sp2)
        # Left arm braced near hip; Right arm extended forward & out ready to wave flag (y ~ 1.15-1.26m)
        set_ik(arm_obj, "LeftArm", "LeftForeArm", "LeftHand", M_lsh, (-0.24, 0.08, 1.04), (-0.80, -0.30, -0.35))
        set_ik(arm_obj, "RightArm", "RightForeArm", "RightHand", M_rsh, (0.36, 0.38, 1.32), (0.65, 0.10, -0.65))

    elif spec_name == "Pit_Mechanic":
        # Ready crouched athletic pit stance
        M_hips = chain_mat(arm_obj, "Hips", Matrix.Identity(4), (0, 0, 0), (0, -0.04, -0.11))
        M_sp = set_bone_aim(arm_obj, "Spine", M_hips, Vector((0, 0.24, 1.0)), Vector((0, 1, 0)))
        M_sp1 = set_bone_aim(arm_obj, "Spine1", M_sp, Vector((0, 0.24, 1.0)), Vector((0, 1, 0)))
        M_sp2 = set_bone_aim(arm_obj, "Spine2", M_sp1, Vector((0, 0.16, 1.0)), Vector((0, 1, 0)))
        M_nk = set_bone_aim(arm_obj, "Neck", M_sp2, Vector((0, -0.08, 1.0)), Vector((0, 1, 0)))
        set_bone_aim(arm_obj, "Head", M_nk, Vector((0.0, -0.10, 1.0)), Vector((0, 1, 0)))

        M_lf = set_ik(arm_obj, "LeftUpLeg", "LeftLeg", "LeftFoot", M_hips, (-0.18, -0.03, 0.12), (0, 1, 0.30))
        M_rf = set_ik(arm_obj, "RightUpLeg", "RightLeg", "RightFoot", M_hips, (0.18, 0.04, 0.12), (0, 1, 0.30))
        set_bone_aim(arm_obj, "LeftToeBase", M_lf, Vector((0, 1, -0.05)), Vector((0, 0, 1)))
        set_bone_aim(arm_obj, "RightToeBase", M_rf, Vector((0, 1, -0.05)), Vector((0, 0, 1)))

        M_lsh = chain_mat(arm_obj, "LeftShoulder", M_sp2)
        M_rsh = chain_mat(arm_obj, "RightShoulder", M_sp2)
        set_ik(arm_obj, "LeftArm", "LeftForeArm", "LeftHand", M_lsh, (-0.21, 0.44, 1.14), (-0.80, -0.25, -0.45))
        set_ik(arm_obj, "RightArm", "RightForeArm", "RightHand", M_rsh, (0.21, 0.44, 1.16), (0.80, -0.25, -0.45))

    bpy.context.view_layer.update()


# ---------------------------------------------------------------------------
# Clean Bone-Fitted Anatomical Sculpt Builder (~290-335 tris, zero holes!)
# ---------------------------------------------------------------------------

def _pose_pt(arm_obj, bname, use_tail=False):
    pb = arm_obj.pose.bones[bname]
    p = pb.tail if use_tail else pb.head
    return (arm_obj.matrix_world @ p).copy()


def _bone_basis(arm_obj, bname):
    """Returns orthonormal (right_X, fwd_Z, up_Y) of posed bone matrix in Blender space."""
    pb = arm_obj.pose.bones[bname]
    R = (arm_obj.matrix_world @ pb.matrix).to_3x3()
    up = (R @ Vector((0, 1, 0))).normalized()
    fwd = (R @ Vector((0, 0, 1))).normalized()
    right = up.cross(fwd)
    if right.length < 1e-4:
        right = Vector((1, 0, 0))
    right.normalize()
    fwd = right.cross(up).normalized()
    return right, fwd, up


def _loft_rings(bm, rings, uv_lay, tile_key, cap_start=False, cap_end=False, u_offset=0.0):
    """Lofts closed polygon rings into triangulated tube segments with clean cylindrical UVs."""
    u0, u1, v0, v1 = UV_TILES[tile_key]
    n_sides = len(rings[0])
    n_rings = len(rings)
    faces = []

    for r in range(n_rings - 1):
        va_ring = rings[r]
        vb_ring = rings[r + 1]
        va_t = r / float(n_rings - 1)
        vb_t = (r + 1) / float(n_rings - 1)
        v_a = v0 + va_t * (v1 - v0)
        v_b = v0 + vb_t * (v1 - v0)

        for i in range(n_sides):
            j = (i + 1) % n_sides
            ua = u0 + ((i + u_offset) / float(n_sides)) * (u1 - u0)
            ub = u0 + ((i + 1 + u_offset) / float(n_sides)) * (u1 - u0)
            ua = max(u0, min(u1, ua))
            ub = max(u0, min(u1, ub))

            f1 = bm.faces.new((va_ring[i], va_ring[j], vb_ring[j]))
            f2 = bm.faces.new((va_ring[i], vb_ring[j], vb_ring[i]))
            f1.loops[0][uv_lay].uv = (ua, v_a)
            f1.loops[1][uv_lay].uv = (ub, v_a)
            f1.loops[2][uv_lay].uv = (ub, v_b)
            f2.loops[0][uv_lay].uv = (ua, v_a)
            f2.loops[1][uv_lay].uv = (ub, v_b)
            f2.loops[2][uv_lay].uv = (ua, v_b)
            faces.extend((f1, f2))

    if cap_start:
        c = sum((v.co for v in rings[0]), Vector((0, 0, 0))) / float(n_sides)
        vc = bm.verts.new(c)
        uc = 0.5 * (u0 + u1)
        for i in range(n_sides):
            j = (i + 1) % n_sides
            f = bm.faces.new((rings[0][j], rings[0][i], vc))
            for lp in f.loops:
                lp[uv_lay].uv = (uc, v0)
            faces.append(f)

    if cap_end:
        c = sum((v.co for v in rings[-1]), Vector((0, 0, 0))) / float(n_sides)
        vc = bm.verts.new(c)
        uc = 0.5 * (u0 + u1)
        for i in range(n_sides):
            j = (i + 1) % n_sides
            f = bm.faces.new((rings[-1][i], rings[-1][j], vc))
            for lp in f.loops:
                lp[uv_lay].uv = (uc, v1)
            faces.append(f)

    return faces


def _make_ellipse_ring(bm, center, rx_vec, ry_vec, n_sides, angle_offset=0.0):
    verts = []
    for i in range(n_sides):
        ang = angle_offset + i * (2.0 * math.pi / n_sides)
        # Counter-clockwise around up vector: angle 0 = +fwd, pi/2 = -right or +right
        verts.append(bm.verts.new(center + rx_vec * math.sin(ang) + ry_vec * math.cos(ang)))
    return verts


def _set_uv_tile(faces, uv_lay, tile_key):
    u0, u1, v0, v1 = UV_TILES[tile_key]
    coords = [v.co for f in faces for v in f.verts]
    xs = [c.x for c in coords] or [0.0]
    zs = [c.z for c in coords] or [0.0]
    xmin, xspan = min(xs), max(1e-4, max(xs) - min(xs))
    zmin, zspan = min(zs), max(1e-4, max(zs) - min(zs))
    for f in faces:
        for lp in f.loops:
            u = max(0.0, min(1.0, (lp.vert.co.x - xmin) / xspan))
            v = max(0.0, min(1.0, (lp.vert.co.z - zmin) / zspan))
            lp[uv_lay].uv = (u0 + u * (u1 - u0), v0 + v * (v1 - v0))


def _build_head_and_hair(bm, uv_lay, arm_obj, spec_name):
    """Builds sculpted 8-sided head (with chin, nose, brow, cranium) + short hair / cap / helmet."""
    w_neck = _pose_pt(arm_obj, "Neck")
    w_head = _pose_pt(arm_obj, "Head")
    w_crown = _pose_pt(arm_obj, "HeadTop_End")
    up = (w_crown - w_head).normalized()

    # Robust face-forward vector from posed Eye bones
    eye_l = _pose_pt(arm_obj, "LeftEye")
    eye_r = _pose_pt(arm_obj, "RightEye")
    eye_mid = 0.5 * (eye_l + eye_r)
    fwd = (eye_mid - w_head)
    fwd = (fwd - up * fwd.dot(up))
    if fwd.length < 1e-4:
        _, fwd, _ = _bone_basis(arm_obj, "Head")
    fwd.normalize()
    right = fwd.cross(up).normalized()

    if spec_name == "Pit_Mechanic":
        # Balaclava dark collar rooted solidly inside torso collar -> chin (zero neck gap!)
        r0 = _make_ellipse_ring(bm, w_neck - up * 0.035, right * 0.078, fwd * 0.078, 8)
        r1 = _make_ellipse_ring(bm, w_head + up * 0.032, right * 0.072, fwd * 0.076, 8)
        _loft_rings(bm, [r0, r1], uv_lay, "GLOVE_VISOR", cap_start=True, cap_end=True)

        # Full-face motorsport pit helmet (~56 tris, shell Alpha=255, wrap visor Alpha=0)
        h_bm = bmesh.new()
        h_uv = h_bm.loops.layers.uv.verify()
        res = bmesh.ops.create_uvsphere(h_bm, u_segments=8, v_segments=5, radius=0.126)
        head_c = w_head + up * 0.105 + fwd * 0.012
        for v in res["verts"]:
            lx, lf, lu = v.co.x * 0.94, v.co.y * 1.14, v.co.z * 1.10
            if lf > 0.04 and lu < -0.01:
                lf += 0.025  # sculpted jaw/chin bar forward
            v.co = head_c + right * lx + fwd * lf + up * lu
        bmesh.ops.triangulate(h_bm, faces=h_bm.faces[:])

        visor_f, shell_f = [], []
        for f in h_bm.faces:
            rel = f.calc_center_median() - head_c
            rf = rel.dot(fwd)
            ru = rel.dot(up)
            rx = abs(rel.dot(right))
            if rf > 0.068 and -0.025 < ru < 0.062 and rx < 0.108:
                visor_f.append(f)
            else:
                shell_f.append(f)
        _set_uv_tile(shell_f, h_uv, "CAP_HELMET")
        _set_uv_tile(visor_f, h_uv, "GLOVE_VISOR")

        # Merge helmet bmesh cleanly into main bm
        tmp = bpy.data.meshes.new("_tmp_h")
        h_bm.to_mesh(tmp)
        h_bm.free()
        bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)
        return

    # Sculpted 8-sided anatomical head (Neck -> Chin/Jaw -> Nose/Cheek -> Brow -> Upper Crown -> Apex)
    # 8 angles around: 0=Front(Nose), 1=Front-Right, 2=Side-Right, 3=Back-Right, 4=Back, 5=Back-Left, 6=Side-Left, 7=Front-Left
    # Note cylindrical UV puts i=0 at u=0.50 (nose center!), wrapping +/-0.5 outward around nape
    ring_specs = [
        (-0.155, 0.056, 0.062, 0.058, 0.000),  # 0: Deep neck root seated seamlessly inside shirt collar!
        (-0.018, 0.074, 0.096, 0.074, 0.008),  # 1: Chin & jaw
        ( 0.052, 0.084, 0.098, 0.094, 0.024),  # 2: Cheekbones & sculpted nose ridge
        ( 0.114, 0.082, 0.096, 0.098, 0.006),  # 3: Brow & temples
        ( 0.172, 0.058, 0.072, 0.076, 0.000),  # 4: Upper crown
    ]
    head_rings = []
    for dz, rx, rf_f, rf_b, nose_jut in ring_specs:
        ring = []
        c = w_head + up * dz
        for k in range(8):
            ang = k * (math.pi * 0.25)
            sa = math.sin(ang)
            ca = math.cos(ang)
            rad_f = rf_f if ca >= 0 else rf_b
            jut = nose_jut if k == 0 else 0.0
            p = c + right * (sa * rx) + fwd * (ca * rad_f + jut)
            ring.append(bm.verts.new(p))
        head_rings.append(ring)

    # Custom cylindrical UV mapping so u=0.5 is dead-front (k=0 nose/eyes!) and |u-0.5| wraps to back (k=4)
    u0, u1, v0, v1 = UV_TILES["HEAD"]
    # Angle index -> symmetric wrap around u=0.5 (k=0->0.5, k=1->0.60, k=2->0.72, k=3->0.84, k=4->0.96 / 0.04, ...)
    k_to_u_pos = [0.50, 0.62, 0.74, 0.87, 0.98]
    k_to_u_neg = [0.50, 0.38, 0.26, 0.13, 0.02]

    def head_u(k_idx, other_k):
        if k_idx == 4:
            u_rel = 0.98 if other_k in (3, 4) else 0.02
        elif k_idx < 4:
            u_rel = k_to_u_pos[k_idx]
        else:
            u_rel = k_to_u_neg[8 - k_idx]
        return u0 + u_rel * (u1 - u0)

    n_rings = len(head_rings)
    for r in range(n_rings - 1):
        va_r = head_rings[r]
        vb_r = head_rings[r + 1]
        v_a = v0 + (r / float(n_rings)) * (v1 - v0)
        v_b = v0 + ((r + 1) / float(n_rings)) * (v1 - v0)
        for i in range(8):
            j = (i + 1) % 8
            ui = head_u(i, j)
            uj = head_u(j, i)
            f1 = bm.faces.new((va_r[i], va_r[j], vb_r[j]))
            f2 = bm.faces.new((va_r[i], vb_r[j], vb_r[i]))
            f1.loops[0][uv_lay].uv = (ui, v_a)
            f1.loops[1][uv_lay].uv = (uj, v_a)
            f1.loops[2][uv_lay].uv = (uj, v_b)
            f2.loops[0][uv_lay].uv = (ui, v_a)
            f2.loops[1][uv_lay].uv = (uj, v_b)
            f2.loops[2][uv_lay].uv = (ui, v_b)

    # Cap crown apex cleanly
    apex = bm.verts.new(w_head + up * 0.205)
    v_top = v0 + 0.92 * (v1 - v0)
    for i in range(8):
        j = (i + 1) % 8
        f = bm.faces.new((head_rings[-1][i], head_rings[-1][j], apex))
        for lp in f.loops:
            lp[uv_lay].uv = (u0 + 0.90 * (u1 - u0), v_top)

    if spec_name == "Marshal_Trackside":
        # Peaked FIA marshal cap (Alpha=255) + left-ear radio headset (Alpha=0)
        cap_c = w_head + up * 0.135
        top_v = bm.verts.new(cap_c + up * 0.084)
        rmid, rrim = [], []
        for k in range(6):
            ang = k * (math.pi / 3.0)
            ox = math.sin(ang) * 0.092
            oz = math.cos(ang) * 0.106 + 0.002
            rmid.append(bm.verts.new(cap_c + right * (ox * 0.72) + fwd * (oz * 0.72) + up * 0.058))
            rrim.append(bm.verts.new(cap_c + right * ox + fwd * oz + up * (-0.006 if k in (2,3,4) else 0.004)))
        cap_f = []
        for k in range(6):
            nk = (k + 1) % 6
            cap_f.append(bm.faces.new((top_v, rmid[k], rmid[nk])))
            cap_f.append(bm.faces.new((rmid[k], rrim[k], rrim[nk])))
            cap_f.append(bm.faces.new((rmid[k], rrim[nk], rmid[nk])))
        # Peaked brim forward (+fwd)
        bl = bm.verts.new(cap_c - right * 0.088 + fwd * 0.072 + up * 0.002)
        br = bm.verts.new(cap_c + right * 0.088 + fwd * 0.072 + up * 0.002)
        bfl = bm.verts.new(cap_c - right * 0.070 + fwd * 0.184 - up * 0.020)
        bfr = bm.verts.new(cap_c + right * 0.070 + fwd * 0.184 - up * 0.020)
        cap_f.append(bm.faces.new((bl, br, bfr)))
        cap_f.append(bm.faces.new((bl, bfr, bfl)))
        _set_uv_tile(cap_f, uv_lay, "CAP_HELMET")

        # Headset cup on left ear (Alpha=0)
        hs_bm = bmesh.new()
        hs_uv = hs_bm.loops.layers.uv.verify()
        cup = bmesh.ops.create_cube(hs_bm, size=1.0)
        for v in cup["verts"]:
            v.co = (w_head + up * 0.072 - right * 0.094 +
                    right * (v.co.x * 0.026) + up * (v.co.z * 0.056) + fwd * (v.co.y * 0.052))
        bmesh.ops.triangulate(hs_bm, faces=hs_bm.faces[:])
        _set_uv_tile(hs_bm.faces[:], hs_uv, "GLOVE_VISOR")
        tmp = bpy.data.meshes.new("_tmp_hs")
        hs_bm.to_mesh(tmp)
        hs_bm.free()
        bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)
    else:
        # Short sculpted hairstyle crown, temples & nape (18 tris, HAIR Alpha=0)
        hair_c = w_head + up * 0.125
        h_top = bm.verts.new(hair_c + up * 0.096 - fwd * 0.008)
        h_mid, h_rim = [], []
        for k in range(6):
            ang = k * (math.pi / 3.0)
            sa, ca = math.sin(ang), math.cos(ang)
            rx = 0.092
            rf = 0.100 if ca >= 0 else 0.110
            rim_z = 0.006 if k in (5, 0, 1) else -0.055
            mid_z = 0.062 if k in (5, 0, 1) else 0.044
            h_mid.append(bm.verts.new(hair_c + right * (sa * rx * 0.80) + fwd * (ca * rf * 0.82) + up * mid_z))
            h_rim.append(bm.verts.new(hair_c + right * (sa * rx) + fwd * (ca * rf) + up * rim_z))
        hair_f = []
        for k in range(6):
            nk = (k + 1) % 6
            hair_f.append(bm.faces.new((h_top, h_mid[k], h_mid[nk])))
            hair_f.append(bm.faces.new((h_mid[k], h_rim[k], h_rim[nk])))
            hair_f.append(bm.faces.new((h_mid[k], h_rim[nk], h_mid[nk])))
        _set_uv_tile(hair_f, uv_lay, "HAIR")


def build_anatomical_mesh(spec_name, arm_obj, mat_atlas):
    """Builds a solid, clean ~292-332 tri anatomical low-poly figure around posed Armature bones."""
    bm = bmesh.new()
    uv_lay = bm.loops.layers.uv.verify()

    w_hips = _pose_pt(arm_obj, "Hips")
    w_sp = _pose_pt(arm_obj, "Spine")
    w_sp2 = _pose_pt(arm_obj, "Spine2")
    w_nk = _pose_pt(arm_obj, "Neck")

    r_h, f_h, _ = _bone_basis(arm_obj, "Hips")
    r_w, f_w, _ = _bone_basis(arm_obj, "Spine")
    r_c, f_c, _ = _bone_basis(arm_obj, "Spine2")
    r_n, f_n, _ = _bone_basis(arm_obj, "Neck")

    # 1. TORSO & PELVIS (6-sided oval cross-sections: Pelvis Bottom -> Hip -> Waist -> Chest -> Shoulders -> Collar)
    # Pelvis seat/crotch cap uses BOTTOM (or OVERALLS for Pit_Mechanic) so pants extend cleanly to hips!
    bot_tile = "VEST_OVERALLS" if spec_name == "Pit_Mechanic" else "BOTTOM"
    top_tile = "VEST_OVERALLS" if spec_name in ("Marshal_Trackside", "Pit_Mechanic") else "TOP"

    pelvis_rings = [
        _make_ellipse_ring(bm, w_hips - Vector((0, 0, 0.085)), r_h * 0.160, f_h * 0.110, 6),
        _make_ellipse_ring(bm, w_hips + Vector((0, 0, 0.065)), r_h * 0.176, f_h * 0.120, 6),
    ]
    _loft_rings(bm, pelvis_rings, uv_lay, bot_tile, cap_start=True, cap_end=False)

    torso_rings = [
        _make_ellipse_ring(bm, w_hips + Vector((0, 0, 0.055)), r_h * 0.168, f_h * 0.118, 6),
        _make_ellipse_ring(bm, w_sp + f_w * 0.005, r_w * 0.148, f_w * 0.105, 6),
        _make_ellipse_ring(bm, w_sp2 + Vector((0, 0, 0.032)) + f_c * 0.014, r_c * 0.192, f_c * 0.125, 6),
        _make_ellipse_ring(bm, w_nk + Vector((0, 0, 0.010)), r_n * 0.124, f_n * 0.090, 6),
    ]
    _loft_rings(bm, torso_rings, uv_lay, top_tile, cap_start=False, cap_end=True)

    # 2. SCULPTED HEAD + HAIR / CAP / HELMET
    _build_head_and_hair(bm, uv_lay, arm_obj, spec_name)

    # 3. TWO SCULPTED ARMS + SLEEVES + MITTEN HANDS (5-sided smooth limbs)
    hand_tile = "GLOVE_VISOR" if spec_name == "Pit_Mechanic" else "BARE_SKIN"
    is_cheer = "Cheer" in spec_name
    for side in ("Left", "Right"):
        p_sh = _pose_pt(arm_obj, f"{side}Arm")
        p_el = _pose_pt(arm_obj, f"{side}ForeArm")
        p_wr = _pose_pt(arm_obj, f"{side}Hand")
        p_fg = _pose_pt(arm_obj, f"{side}HandMiddle3")

        # Anchor arm root 6cm INSIDE spine2 shoulder socket so shoulder joins torso seamlessly!
        spine_sh = Vector((0.0, p_sh.y, p_sh.z))
        to_spine = (spine_sh - p_sh).normalized()
        p_sh_in = p_sh + to_spine * 0.068

        def seg_axes(p0, p1, fallback_f):
            u = (p1 - p0).normalized()
            r1 = u.cross(fallback_f)
            if r1.length < 1e-4:
                r1 = u.cross(Vector((0, 0, 1)))
            r1.normalize()
            r2 = r1.cross(u).normalized()
            return r1, r2

        r1a, r2a = seg_axes(p_sh_in, p_el, f_c)
        r1b, r2b = seg_axes(p_el, p_wr, f_c)
        arm_rings = [
            _make_ellipse_ring(bm, p_sh_in, r1a * 0.062, r2a * 0.058, 5),
            _make_ellipse_ring(bm, p_el, (r1a + r1b).normalized() * 0.045, (r2a + r2b).normalized() * 0.045, 5),
            _make_ellipse_ring(bm, p_wr, r1b * 0.036, r2b * 0.034, 5),
        ]
        _loft_rings(bm, arm_rings, uv_lay, top_tile, cap_start=False, cap_end=True)

        # Compact natural fist/hand extending from wrist p_wr (short compact fist on cheering poses!)
        h_fwd = (p_fg - p_wr)
        raw_len = max(0.075, h_fwd.length)
        h_len = raw_len * 0.90 if is_cheer else raw_len * 1.15
        h_fwd.normalize()
        _, h_side, _ = _bone_basis(arm_obj, f"{side}Hand")
        h_palm = h_fwd.cross(h_side)
        if h_palm.length < 1e-4:
            h_palm = Vector((1, 0, 0)).cross(h_fwd)
        h_palm.normalize()
        h_side = h_palm.cross(h_fwd).normalized()

        palm_thick = 0.028 if is_cheer else 0.020
        hand_rings = [
            _make_ellipse_ring(bm, p_wr - h_fwd * 0.008, h_side * 0.036, h_palm * palm_thick, 4, math.pi * 0.25),
            _make_ellipse_ring(bm, p_wr + h_fwd * h_len, h_side * 0.032, h_palm * (palm_thick * 0.85), 4, math.pi * 0.25),
        ]
        _loft_rings(bm, hand_rings, uv_lay, hand_tile, cap_start=False, cap_end=True)

    # 4. TWO SCULPTED LEGS + KNEES + CONNECTED SNEAKERS
    for side in ("Left", "Right"):
        p_hip = _pose_pt(arm_obj, f"{side}UpLeg")
        p_knee = _pose_pt(arm_obj, f"{side}Leg")
        p_ank = _pose_pt(arm_obj, f"{side}Foot")
        p_toe = _pose_pt(arm_obj, f"{side}ToeBase")
        p_end = _pose_pt(arm_obj, f"{side}Toe_End")

        # Pull upper thigh ring slightly inward inside pelvis smoothly so zero hip notch appears
        in_x = -0.024 if side == "Right" else 0.024
        p_hip_in = p_hip + Vector((in_x, 0, 0.032))
        u_th = (p_knee - p_hip_in).normalized()
        u_sh = (p_ank - p_knee).normalized()

        leg_r = Vector((1, 0, 0))
        leg_f1 = u_th.cross(leg_r).normalized()
        leg_f2 = u_sh.cross(leg_r).normalized()
        leg_f_mid = (leg_f1 + leg_f2).normalized()

        leg_rings = [
            _make_ellipse_ring(bm, p_hip_in, leg_r * 0.074, leg_f1 * 0.082, 5),
            _make_ellipse_ring(bm, p_knee, leg_r * 0.062, leg_f_mid * 0.064, 5),
            _make_ellipse_ring(bm, p_ank - Vector((0, 0, 0.025)), leg_r * 0.046, leg_f2 * 0.046, 5),
        ]
        _loft_rings(bm, leg_rings, uv_lay, bot_tile, cap_start=False, cap_end=False)

        # Crisp connected sneaker/boot from heel -> toe-box -> horizontal sole! (16 tris/foot)
        f_fwd = (p_end - p_ank)
        f_fwd.z = 0.0
        if f_fwd.length < 1e-4:
            f_fwd = f_h
        f_fwd.normalize()
        f_right = f_fwd.cross(Vector((0, 0, 1))).normalized()
        sole_z = min(p_toe.z, p_end.z) - 0.038

        heel_c = Vector((p_ank.x, p_ank.y, sole_z + 0.045)) - f_fwd * 0.042
        toe_c = Vector((p_toe.x, p_toe.y, sole_z + 0.030)) + f_fwd * 0.086
        shoe_rings = [
            _make_ellipse_ring(bm, heel_c, f_right * 0.049, Vector((0, 0, 0.045)), 4, math.pi * 0.25),
            _make_ellipse_ring(bm, toe_c, f_right * 0.047, Vector((0, 0, 0.028)), 4, math.pi * 0.25),
        ]
        _loft_rings(bm, shoe_rings, uv_lay, "FOOTWEAR", cap_start=True, cap_end=True)

    # 5. SMARTPHONE PROP (for Spectator_Standing_Phone)
    if spec_name == "Spectator_Standing_Phone":
        wr_r = _pose_pt(arm_obj, "RightHand")
        wr_l = _pose_pt(arm_obj, "LeftHand")
        center = 0.5 * (wr_r + wr_l) + Vector((0.0, 0.055, 0.095))
        p_bm = bmesh.new()
        p_uv = p_bm.loops.layers.uv.verify()
        res = bmesh.ops.create_cube(p_bm, size=1.0)
        bmesh.ops.scale(p_bm, vec=(0.084, 0.014, 0.160), verts=res["verts"])
        bmesh.ops.rotate(p_bm, verts=res["verts"], matrix=Euler((math.radians(-16.0), 0.0, 0.0), "XYZ").to_matrix())
        bmesh.ops.translate(p_bm, vec=center, verts=res["verts"])
        bmesh.ops.triangulate(p_bm, faces=p_bm.faces[:])
        scr_f = [f for f in p_bm.faces if f.normal.y < -0.5]
        case_f = [f for f in p_bm.faces if f not in scr_f]
        _set_uv_tile(scr_f, p_uv, "PHONE_SCREEN")
        _set_uv_tile(case_f, p_uv, "GLOVE_VISOR")
        tmp = bpy.data.meshes.new("_tmp_ph")
        p_bm.to_mesh(tmp)
        p_bm.free()
        bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bmesh.ops.triangulate(bm, faces=bm.faces)

    me = bpy.data.meshes.new(f"{spec_name}_Mesh")
    bm.to_mesh(me)
    bm.free()
    me.uv_layers[0].name = "UVMap"
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.validate(clean_customdata=False)

    obj = bpy.data.objects.new(spec_name, me)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat_atlas)
    return obj


def build_single_persona(spec_name, mat_atlas):
    """Imports Character_Human rig, poses it via exact IK, builds anatomical mesh, scales & grounds."""
    bpy.ops.import_scene.gltf(filepath=SRC_CHAR_GLB)
    arm_obj = bpy.data.objects["Armature"]

    pose_persona(arm_obj, spec_name)
    obj = build_anatomical_mesh(spec_name, arm_obj, mat_atlas)

    # Remove all temporary imported rig/meshes
    for o in list(bpy.data.objects):
        if o != obj and not o.name.startswith(("Spectator_", "Marshal_", "Pit_")):
            bpy.data.objects.remove(o, do_unlink=True)

    # Scale to ~1.74m standing height and rotate 180° around Blender Z so character faces -Y (+Z in Three.js)
    M_orient = Matrix.Rotation(math.pi, 4, "Z") @ Matrix.Scale(S_CHAR, 4)
    obj.data.transform(M_orient)

    # Enforce exact vertical origin:
    # - Standing: shoe soles minZ == 0.0
    # - Seated: bottom of seated hips/thighs (-0.24 < y_bl < +0.20 in rotated Blender coords) == 0.0
    verts = obj.data.vertices
    if spec_name.startswith("Spectator_Seated"):
        seat_zs = [v.co.z for v in verts if -0.24 < v.co.y < 0.20]
        z_ref = min(seat_zs) if seat_zs else min(v.co.z for v in verts)
    else:
        z_ref = min(v.co.z for v in verts)

    for v in verts:
        v.co.z -= z_ref

    obj.data.update()
    return obj


def patch_glb_opaque_preserve_rgba(glb_path):
    """Patches glTF JSON chunk to alphaMode=OPAQUE while preserving the 32-bit RGBA PNG atlas."""
    with open(glb_path, "rb") as f:
        data = f.read()

    magic, version, _ = struct.unpack_from("<III", data, 0)
    assert magic == 0x46546C67 and version == 2, "Invalid GLB header"

    json_len, json_type = struct.unpack_from("<II", data, 12)
    assert json_type == 0x4E4F534A
    json_bytes = data[20:20 + json_len]
    bin_rest = data[20 + json_len:]

    gltf = json.loads(json_bytes.decode("utf-8").rstrip("\x00 "))
    for m in gltf.get("materials", []):
        m["alphaMode"] = "OPAQUE"

    bin_len, bin_type = struct.unpack_from("<II", bin_rest, 0)
    assert bin_type == 0x004E4942
    bin_payload = bin_rest[8:8 + bin_len]
    img_bv = gltf["bufferViews"][gltf["images"][0]["bufferView"]]
    png_bytes = bin_payload[img_bv["byteOffset"]:img_bv["byteOffset"] + img_bv["byteLength"]]
    assert png_bytes[:8] == b"\x89PNG\r\n\x1a\n", "Embedded atlas is not PNG"
    w, h, bit_depth, color_type = struct.unpack_from(">IIBB", png_bytes, 16)
    assert (w, h, color_type) == (ATLAS_SIZE, ATLAS_SIZE, 6), f"Atlas PNG invalid: {w}x{h} color_type={color_type}"

    new_json = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    pad = (4 - (len(new_json) % 4)) % 4
    new_json += b" " * pad
    total_len = 12 + 8 + len(new_json) + len(bin_rest)

    out = struct.pack("<IIIII", magic, version, total_len, len(new_json), 0x4E4F534A) + new_json + bin_rest
    with open(glb_path, "wb") as f:
        f.write(out)
    print(f"GLB verified & patched OPAQUE with RGBA PNG ({w}x{h}, bitDepth={bit_depth}, colorType={color_type})")


def render_preview(objs, atlas_img):
    """Renders multi-pose lineup with semantic jacket tints (CHANNEL_PACKED so Alpha=0 skin stays bright)."""
    os.makedirs(PREVIEW_DIR, exist_ok=True)
    # Critical for Cycles ShaderNodeTexImage: prevent STRAIGHT alpha=0 from zeroing skin/hair RGB!
    atlas_img.alpha_mode = "CHANNEL_PACKED"

    tint_colors = {
        "Spectator_Seated_Watch":   (0.14, 0.25, 0.48, 1.0),  # Navy
        "Spectator_Seated_Cheer":   (0.86, 0.14, 0.16, 1.0),  # Ferrari Rosso
        "Spectator_Standing_Cheer": (0.88, 0.64, 0.18, 1.0),  # Mustard Gold
        "Spectator_Standing_Phone": (0.94, 0.95, 0.97, 1.0),  # Crisp White
        "Marshal_Trackside":        (0.84, 0.94, 0.16, 1.0),  # FIA Hi-Vis Lime
        "Pit_Mechanic":             (0.80, 0.12, 0.14, 1.0),  # Scuderia Pit Red
    }

    for idx, obj in enumerate(objs):
        x_pos = (idx - 2.5) * 0.88
        z_lift = 0.44 if obj.name.startswith("Spectator_Seated") else 0.0
        obj.location = (x_pos, 0.0, z_lift)

        pm = bpy.data.materials.new(f"Prev_{obj.name}")
        pm.use_nodes = True
        nt = pm.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Roughness"].default_value = 0.62

        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = atlas_img

        mix_c = nt.nodes.new("ShaderNodeMix")
        mix_c.data_type = "RGBA"
        mix_c.inputs[6].default_value = (1.0, 1.0, 1.0, 1.0)
        mix_c.inputs[7].default_value = tint_colors[obj.name]

        mult = nt.nodes.new("ShaderNodeMix")
        mult.data_type = "RGBA"
        mult.blend_type = "MULTIPLY"
        mult.inputs[0].default_value = 1.0

        nt.links.new(tex.outputs["Alpha"], mix_c.inputs[0])
        nt.links.new(tex.outputs["Color"], mult.inputs[6])
        nt.links.new(mix_c.outputs[2], mult.inputs[7])
        nt.links.new(mult.outputs[2], bsdf.inputs["Base Color"])
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

        obj.data.materials.clear()
        obj.data.materials.append(pm)

        if obj.name.startswith("Spectator_Seated"):
            bpy.ops.mesh.primitive_cube_add(size=1.0, location=(x_pos, 0.02, 0.22))
            bench = bpy.context.active_object
            bench.scale = (0.48, 0.34, 0.44)

    bpy.ops.mesh.primitive_plane_add(size=14.0, location=(0.0, 0.0, 0.0))
    gnd = bpy.context.active_object
    gm = bpy.data.materials.new("Gnd")
    gm.use_nodes = True
    gm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.20, 0.22, 0.25, 1.0)
    gnd.data.materials.append(gm)

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens = 40.0
    cam = bpy.data.objects.new("PreviewCam", cam_data)
    bpy.context.collection.objects.link(cam)
    cam.location = (2.15, -6.45, 2.05)
    direction = Vector((0.0, 0.0, 0.88)) - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam

    sun_d = bpy.data.lights.new("Sun", type="SUN")
    sun_d.energy = 3.2
    sun = bpy.data.objects.new("Sun", sun_d)
    bpy.context.collection.objects.link(sun)
    sun.rotation_euler = (math.radians(48), math.radians(-18), math.radians(32))

    fill_d = bpy.data.lights.new("Fill", type="AREA")
    fill_d.energy = 150.0
    fill_d.size = 4.0
    fill = bpy.data.objects.new("Fill", fill_d)
    bpy.context.collection.objects.link(fill)
    fill.location = (-2.2, -4.2, 2.5)
    fill.rotation_euler = (Vector((0, 0, 1)) - fill.location).to_track_quat("-Z", "Y").to_euler()

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 16
    scene.cycles.max_bounces = 4
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 640
    scene.render.filepath = PREVIEW_PNG
    if scene.world is None:
        scene.world = bpy.data.worlds.new("World")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.48, 0.56, 0.66, 1.0)
    scene.world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.70
    bpy.ops.render.render(write_still=True)
    print(f"Rendered preview: {PREVIEW_PNG}")


def main():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()

    bpy.ops.import_scene.gltf(filepath=SRC_CHAR_GLB)
    atlas_img = build_crowd_atlas_image()
    mat_atlas = get_or_create_crowd_material(atlas_img)

    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)

    personas = [
        "Spectator_Seated_Watch",
        "Spectator_Seated_Cheer",
        "Spectator_Standing_Cheer",
        "Spectator_Standing_Phone",
        "Marshal_Trackside",
        "Pit_Mechanic",
    ]

    built = []
    for pname in personas:
        built.append(build_single_persona(pname, mat_atlas))

    keep_names = {o.name for o in built}
    for obj in list(bpy.data.objects):
        if obj.name not in keep_names:
            bpy.data.objects.remove(obj, do_unlink=True)
    for img in list(bpy.data.images):
        if img != atlas_img and img.name not in ("Render Result", "Viewer Node"):
            bpy.data.images.remove(img)
    for mat in list(bpy.data.materials):
        if mat != mat_atlas:
            bpy.data.materials.remove(mat)

    print("=== CROWD PERSONAS EXPORT AUDIT (Three.js Y-up, +Z forward) ===")
    for obj in built:
        tris = len(obj.data.polygons)
        xs = [v.co.x for v in obj.data.vertices]
        ys = [v.co.z for v in obj.data.vertices]
        zs = [-v.co.y for v in obj.data.vertices]
        has_nan = any(math.isnan(c) or math.isinf(c) for v in obj.data.vertices for c in v.co)
        assert not has_nan, f"NaN/Inf detected in {obj.name}"
        assert 200 <= tris <= 360, f"Tri count out of range on {obj.name}: {tris}"
        print(
            f"  {obj.name:26s} | tris={tris:3d} | "
            f"X=[{min(xs):+.3f},{max(xs):+.3f}] Y=[{min(ys):+.3f},{max(ys):+.3f}] Z=[{min(zs):+.3f},{max(zs):+.3f}]"
        )

    bpy.ops.object.select_all(action="DESELECT")
    for o in built:
        o.select_set(True)
    bpy.context.view_layer.objects.active = built[0]
    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=False,
        export_materials="EXPORT",
    )
    patch_glb_opaque_preserve_rgba(OUT_GLB)

    render_preview(built, atlas_img)


if __name__ == "__main__":
    main()
