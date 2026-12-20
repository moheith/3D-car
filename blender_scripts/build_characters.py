import os
import math
import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix, Euler, Quaternion
from mathutils.bvhtree import BVHTree

ROOT_DIR = r"c:\Users\adith\OneDrive\Desktop\mayur\3D works\Car"
SRC_RPM = os.path.join(ROOT_DIR, "blender_scripts", "sources", "readyplayer.me.glb")
OUT_WALKER = os.path.join(ROOT_DIR, "assets", "models", "Character_Human.glb")
OUT_DRIVER = os.path.join(ROOT_DIR, "assets", "models", "driver_seated.glb")


# ---------------------------------------------------------------------------
# 1. TEXTURE & MATERIAL UTILITIES (NumPy 3D->UV Barycentric Rasterizer + Pack)
# ---------------------------------------------------------------------------

def smoothstep(edge0, edge1, x):
    t = np.clip((x - edge0) / max(1e-7, (edge1 - edge0)), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def make_packed_image(name, rgb_or_rgba, is_srgb=True):
    """Creates a Blender Image from HxWx3 or HxWx4 float32 [0..1] array (row 0 = bottom) and packs it."""
    h, w, c = rgb_or_rgba.shape
    img = bpy.data.images.new(name, width=w, height=h, alpha=(c == 4), float_buffer=False)
    img.colorspace_settings.name = 'sRGB' if is_srgb else 'Non-Color'
    if c == 3:
        rgba = np.ones((h, w, 4), dtype=np.float32)
        rgba[:, :, :3] = np.clip(rgb_or_rgba, 0.0, 1.0)
    else:
        rgba = np.clip(rgb_or_rgba, 0.0, 1.0).astype(np.float32)
    img.pixels.foreach_set(rgba.ravel())
    img.pack()
    return img


def dilate_uv_mask(img_arr, valid_mask, passes=5):
    """Bleeds valid UV island border texels outward to prevent mipmap/filter seams."""
    h, w, c = img_arr.shape
    out = img_arr.copy()
    mask = valid_mask.copy()
    for _ in range(passes):
        if mask.all():
            break
        acc = np.zeros_like(out)
        cnt = np.zeros((h, w, 1), dtype=np.float32)
        for dy, dx in [(-1, 0), (1, 0), (0, -1), (0, 1)]:
            shifted_m = np.roll(np.roll(mask, dy, axis=0), dx, axis=1)
            shifted_v = np.roll(np.roll(out, dy, axis=0), dx, axis=1)
            acc += shifted_v * shifted_m[:, :, None]
            cnt += shifted_m[:, :, None]
        fill = (~mask) & (cnt[:, :, 0] > 0)
        out[fill] = acc[fill] / cnt[fill]
        mask = mask | fill
    return out


def rasterize_3d_to_uv(obj, size=1024):
    """Rasterizes object's UV triangles so every covered texel gets exact 3D (x, y, z) and normal."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    uv_layer = bm.loops.layers.uv.active
    if uv_layer is None:
        bm.free()
        return None

    pos_buf = np.zeros((size, size, 3), dtype=np.float32)
    nrm_buf = np.zeros((size, size, 3), dtype=np.float32)
    valid = np.zeros((size, size), dtype=bool)

    for f in bm.faces:
        if len(f.loops) < 3:
            continue
        l0, l1, l2 = f.loops[0], f.loops[1], f.loops[2]
        u0, v0 = l0[uv_layer].uv.x * size, l0[uv_layer].uv.y * size
        u1, v1 = l1[uv_layer].uv.x * size, l1[uv_layer].uv.y * size
        u2, v2 = l2[uv_layer].uv.x * size, l2[uv_layer].uv.y * size

        area = (u1 - u0) * (v2 - v0) - (v1 - v0) * (u2 - u0)
        if abs(area) < 1e-6:
            continue

        x_min = max(0, int(math.floor(min(u0, u1, u2))))
        x_max = min(size - 1, int(math.ceil(max(u0, u1, u2))))
        y_min = max(0, int(math.floor(min(v0, v1, v2))))
        y_max = min(size - 1, int(math.ceil(max(v0, v1, v2))))
        if x_min > x_max or y_min > y_max:
            continue

        xs = np.arange(x_min, x_max + 1, dtype=np.float32) + 0.5
        ys = np.arange(y_min, y_max + 1, dtype=np.float32) + 0.5
        gx, gy = np.meshgrid(xs, ys)

        # Barycentric coordinates
        w0 = ((u1 - gx) * (v2 - gy) - (v1 - gy) * (u2 - gx)) / area
        w1 = ((u2 - gx) * (v0 - gy) - (v2 - gy) * (u0 - gx)) / area
        w2 = 1.0 - w0 - w1
        inside = (w0 >= -0.02) & (w1 >= -0.02) & (w2 >= -0.02)
        if not inside.any():
            continue

        p0 = np.array(l0.vert.co, dtype=np.float32)
        p1 = np.array(l1.vert.co, dtype=np.float32)
        p2 = np.array(l2.vert.co, dtype=np.float32)
        n0 = np.array(l0.vert.normal, dtype=np.float32)
        n1 = np.array(l1.vert.normal, dtype=np.float32)
        n2 = np.array(l2.vert.normal, dtype=np.float32)

        sub_valid = valid[y_min:y_max + 1, x_min:x_max + 1]
        write_m = inside & (~sub_valid)
        if not write_m.any():
            write_m = inside

        ww0 = w0[write_m][:, None]
        ww1 = w1[write_m][:, None]
        ww2 = w2[write_m][:, None]
        pos_buf[y_min:y_max + 1, x_min:x_max + 1][write_m] = ww0 * p0 + ww1 * p1 + ww2 * p2
        n_interp = ww0 * n0 + ww1 * n1 + ww2 * n2
        n_len = np.maximum(1e-6, np.linalg.norm(n_interp, axis=-1, keepdims=True))
        nrm_buf[y_min:y_max + 1, x_min:x_max + 1][write_m] = n_interp / n_len
        sub_valid |= write_m

    bm.free()
    return pos_buf, nrm_buf, valid


def build_textured_pbr_mat(name, base_img, rough_img=None, norm_img=None, metallic=0.0, rough_scale=1.0, norm_strength=0.35):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    bsdf.inputs['Metallic'].default_value = metallic
    nt.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])

    tex_coord = nt.nodes.new('ShaderNodeTexCoord')

    if base_img is not None:
        t_col = nt.nodes.new('ShaderNodeTexImage')
        t_col.image = base_img
        nt.links.new(tex_coord.outputs['UV'], t_col.inputs['Vector'])
        nt.links.new(t_col.outputs['Color'], bsdf.inputs['Base Color'])

    if rough_img is not None:
        t_rgh = nt.nodes.new('ShaderNodeTexImage')
        t_rgh.image = rough_img
        nt.links.new(tex_coord.outputs['UV'], t_rgh.inputs['Vector'])
        nt.links.new(t_rgh.outputs['Color'], bsdf.inputs['Roughness'])
    else:
        bsdf.inputs['Roughness'].default_value = rough_scale

    if norm_img is not None:
        t_nrm = nt.nodes.new('ShaderNodeTexImage')
        t_nrm.image = norm_img
        nrm_map = nt.nodes.new('ShaderNodeNormalMap')
        nrm_map.inputs['Strength'].default_value = norm_strength
        nt.links.new(tex_coord.outputs['UV'], t_nrm.inputs['Vector'])
        nt.links.new(t_nrm.outputs['Color'], nrm_map.inputs['Color'])
        nt.links.new(nrm_map.outputs['Normal'], bsdf.inputs['Normal'])

    return mat


def _twill_carbon_pattern(ii, jj, scale=0.38):
    """Returns crisp 2x2 diagonal twill carbon fiber shade in [0..1] for UV pixel grids."""
    u = ii * scale
    v = jj * scale
    phase = (np.floor(u) + np.floor(v)) % 4.0
    fu = u - np.floor(u)
    fv = v - np.floor(v)
    warp = (phase < 2.0).astype(np.float32)
    sheen_warp = 0.5 + 0.5 * np.sin(fv * math.pi)
    sheen_weft = 0.5 + 0.5 * np.sin(fu * math.pi)
    return warp * (0.28 + 0.72 * sheen_warp) + (1.0 - warp) * (0.08 + 0.35 * sheen_weft)


def _quilted_stitch_height(x, y, z):
    """Returns crisp FIA Nomex suit horizontal box-quilt stitch relief & seam height."""
    q_h = np.abs(np.sin(z * 52.0)) ** 0.35
    q_v = np.abs(np.sin(x * 46.0)) ** 0.25
    return 0.65 * q_h + 0.35 * q_v


def paint_jacket_material(obj):
    """Paints bespoke FIA Grade-1 One-Piece Quilted Nomex Racing Suit (Rosso Corsa / Graphite / Pearl White)."""
    W = 1024
    res = rasterize_3d_to_uv(obj, size=W)
    pos, nrm, valid = res
    x, y, z = pos[:, :, 0], pos[:, :, 1], pos[:, :, 2]

    jj, ii = np.mgrid[0:W, 0:W]
    micro_weave = 0.5 * np.sin((ii + jj) * 2.1) + 0.5 * np.sin((ii - jj) * 2.1)
    quilt = _quilted_stitch_height(x, y, z)
    ax = np.abs(x)

    # Matte Nomex fabric base: rich Scuderia Rosso Corsa (#a21218)
    col = np.zeros((W, W, 3), dtype=np.float32)
    col[:, :, 0] = 0.36 + 0.014 * (quilt - 0.5) + 0.006 * micro_weave
    col[:, :, 1] = 0.012 + 0.002 * (quilt - 0.5) + 0.002 * micro_weave
    col[:, :, 2] = 0.015 + 0.002 * (quilt - 0.5) + 0.002 * micro_weave
    rough = np.full((W, W), 0.78, dtype=np.float32) - 0.04 * (quilt - 0.5)

    # Dark Graphite Carbon-Charcoal technical stretch panels: flanks, underarms, lower waist, elbow bellows, collar & cuffs
    is_sleeve = ax > 0.195
    flank_panel = ((~is_sleeve) & (ax > 0.112) & (z > 1.03) & (z < 1.43)).astype(np.float32)
    underarm_panel = (is_sleeve & (y < -0.005) & (z < 1.46)).astype(np.float32)
    waist_band_dark = ((~is_sleeve) & (z < 1.068)).astype(np.float32)
    elbow_bellows = (is_sleeve & (ax > 0.275) & (ax < 0.335)).astype(np.float32)
    collar_dark = smoothstep(1.522, 1.540, z)
    cuff_dark = smoothstep(0.378, 0.394, ax)
    charcoal_mask = np.clip(
        np.maximum(flank_panel, np.maximum(underarm_panel, np.maximum(waist_band_dark, np.maximum(elbow_bellows, np.maximum(collar_dark, cuff_dark))))),
        0.0, 1.0
    )
    rib_bellow = 0.5 + 0.5 * np.sin(np.where(elbow_bellows > 0.5, x * 420.0, z * 340.0))
    char_col = np.stack([
        0.020 + 0.005 * micro_weave + 0.006 * elbow_bellows * rib_bellow,
        0.022 + 0.005 * micro_weave + 0.006 * elbow_bellows * rib_bellow,
        0.028 + 0.006 * micro_weave + 0.008 * elbow_bellows * rib_bellow,
    ], axis=-1)
    col = col * (1.0 - charcoal_mask[:, :, None]) + char_col * charcoal_mask[:, :, None]
    rough = rough * (1.0 - charcoal_mask) + 0.84 * charcoal_mask

    # Clean minimal motorsport styling (NO jagged crossing white '#' grid lines on chest/back/sleeves!)
    # Sleek charcoal shoulder epaulets framed cleanly at outer shoulder edge only
    epaulet_fill = ((ax > 0.115) & (ax < 0.205) & (z > 1.482) & (np.abs(y) < 0.036)).astype(np.float32)
    col = col * (1.0 - 0.90 * epaulet_fill[:, :, None]) + np.array([0.018, 0.020, 0.026], dtype=np.float32) * (0.90 * epaulet_fill[:, :, None])

    # Crisp subtle pearl-white ONLY along clean continuous back yoke curve & shoulder cuff seam
    back_yoke_trim = ((~is_sleeve) & (y < -0.060) & (np.abs(z - 1.430) < 0.0055) & (ax < 0.115)).astype(np.float32)
    cuff_trim = (is_sleeve & (np.abs(ax - 0.376) < 0.0045)).astype(np.float32)
    white_mask = np.clip(np.maximum(back_yoke_trim, cuff_trim), 0.0, 1.0)
    col = col * (1.0 - white_mask[:, :, None]) + np.array([0.78, 0.78, 0.76], dtype=np.float32) * white_mask[:, :, None]
    rough = rough * (1.0 - white_mask) + 0.60 * white_mask

    # Crisp dark center inner seam on front jacket panel (keep lapels clean & symmetrical)
    lapel_dark = ((~is_sleeve) & (y > 0.055) & (ax < 0.060) & (z > 1.06) & (z < 1.53)).astype(np.float32)
    col = col * (1.0 - 0.85 * lapel_dark[:, :, None]) + np.array([0.016, 0.018, 0.022], dtype=np.float32) * (0.85 * lapel_dark[:, :, None])

    # Normal map combining micro weave + quilted box relief + ribbed bellows
    h_map = 0.028 * micro_weave + 0.072 * quilt * (1.0 - charcoal_mask) + 0.09 * elbow_bellows * rib_bellow
    dx = np.roll(h_map, -1, axis=1) - np.roll(h_map, 1, axis=1)
    dy = np.roll(h_map, -1, axis=0) - np.roll(h_map, 1, axis=0)
    nrm_rgb = np.clip(np.stack([0.5 - dx * 1.15, 0.5 - dy * 1.15, np.ones_like(dx)], axis=-1), 0.0, 1.0)

    col = dilate_uv_mask(col, valid, passes=6)
    rough_rgb = dilate_uv_mask(np.repeat(rough[:, :, None], 3, axis=2), valid, passes=6)
    nrm_rgb = dilate_uv_mask(nrm_rgb, valid, passes=6)

    img_col = make_packed_image("Tex_Jacket_Diff", col, is_srgb=True)
    img_rgh = make_packed_image("Tex_Jacket_Rough", rough_rgb, is_srgb=False)
    img_nrm = make_packed_image("Tex_Jacket_Norm", nrm_rgb, is_srgb=False)
    return build_textured_pbr_mat("Mat_Nomex_Suit_Top", img_col, img_rgh, img_nrm, metallic=0.03, norm_strength=0.40)


def paint_trousers_material(obj):
    """Paints matching FIA One-Piece Quilted Nomex lower suit (Rosso Corsa upper / Graphite lower / White piping)."""
    W = 1024
    pos, nrm, valid = rasterize_3d_to_uv(obj, size=W)
    x, y, z = pos[:, :, 0], pos[:, :, 1], pos[:, :, 2]
    jj, ii = np.mgrid[0:W, 0:W]
    micro_weave = 0.5 * np.sin((ii + jj) * 2.0) + 0.5 * np.sin((ii - jj) * 2.0)
    quilt = _quilted_stitch_height(x, y, z)
    ax = np.abs(x)

    # Match upper suit Rosso Corsa (#a21218) cleanly for unified one-piece racing overalls!
    col = np.zeros((W, W, 3), dtype=np.float32)
    col[:, :, 0] = 0.38 + 0.015 * (quilt - 0.5) + 0.006 * micro_weave
    col[:, :, 1] = 0.012 + 0.003 * (quilt - 0.5) + 0.002 * micro_weave
    col[:, :, 2] = 0.015 + 0.003 * (quilt - 0.5) + 0.002 * micro_weave
    rough = np.full((W, W), 0.78, dtype=np.float32)

    # Dark Graphite lower legs, knee gussets, inner-thigh wear panels & crotch panel (crisp tailored seams!)
    lower_dark = (1.0 - smoothstep(0.695, 0.715, z))
    knee_pad = ((np.abs(z - 0.56) < 0.065) & (y > -0.01)).astype(np.float32)
    inner_thigh = ((ax < 0.058) & (z < 0.96)).astype(np.float32)
    hip_waist_dark = smoothstep(0.965, 0.985, z)
    char_mask = np.clip(np.maximum(lower_dark * 0.95, np.maximum(knee_pad, np.maximum(inner_thigh, hip_waist_dark))), 0.0, 1.0)
    knee_rib = 0.5 + 0.5 * np.sin(z * 320.0)
    char_col = np.stack([
        0.020 + 0.005 * micro_weave + 0.008 * knee_pad * knee_rib,
        0.022 + 0.005 * micro_weave + 0.008 * knee_pad * knee_rib,
        0.028 + 0.006 * micro_weave + 0.010 * knee_pad * knee_rib,
    ], axis=-1)
    col = col * (1.0 - char_mask[:, :, None]) + char_col * char_mask[:, :, None]
    rough = rough * (1.0 - char_mask) + 0.84 * char_mask

    # Outer leg crisp pearl-white racing pinstripe
    outward_nrm = nrm[:, :, 0] * np.sign(x)
    side_pipe = ((outward_nrm > 0.72) & (ax > 0.09) & (np.abs(y) < 0.012) & (z < 0.98) & (z > 0.14)).astype(np.float32)
    col = col * (1.0 - side_pipe[:, :, None]) + np.array([0.82, 0.82, 0.80], dtype=np.float32) * side_pipe[:, :, None]
    rough = rough * (1.0 - side_pipe) + 0.60 * side_pipe

    h_map = 0.025 * micro_weave + 0.05 * quilt * (1.0 - char_mask) + 0.09 * knee_pad * knee_rib
    dx = np.roll(h_map, -1, axis=1) - np.roll(h_map, 1, axis=1)
    dy = np.roll(h_map, -1, axis=0) - np.roll(h_map, 1, axis=0)
    nrm_rgb = np.clip(np.stack([0.5 - dx * 1.1, 0.5 - dy * 1.1, np.ones_like(dx)], axis=-1), 0.0, 1.0)

    col = dilate_uv_mask(col, valid, passes=5)
    rough_rgb = dilate_uv_mask(np.repeat(rough[:, :, None], 3, axis=2), valid, passes=5)
    nrm_rgb = dilate_uv_mask(nrm_rgb, valid, passes=5)

    return build_textured_pbr_mat(
        "Mat_Nomex_Suit_Bottom",
        make_packed_image("Tex_Pants_Diff", col, is_srgb=True),
        make_packed_image("Tex_Pants_Rough", rough_rgb, is_srgb=False),
        make_packed_image("Tex_Pants_Norm", nrm_rgb, is_srgb=False),
        metallic=0.03, norm_strength=0.38
    )


def paint_boots_material(obj):
    """Paints high-top matte Alcantara motorsport boots with Rosso heel cup, Velcro ankle strap & white racing sole trim."""
    W = 512
    pos, nrm, valid = rasterize_3d_to_uv(obj, size=W)
    x, y, z = pos[:, :, 0], pos[:, :, 1], pos[:, :, 2]

    col = np.full((W, W, 3), 0.022, dtype=np.float32)
    col[:, :, 2] = 0.026
    sole_bot = (z < 0.016).astype(np.float32)
    sole_trim = ((z >= 0.016) & (z < 0.026)).astype(np.float32)
    heel_red = ((z > 0.032) & (z < 0.095) & (y < -0.01)).astype(np.float32)
    ankle_strap = ((z > 0.095) & (z < 0.118)).astype(np.float32)
    toe_cap = ((y > 0.145) & (z > 0.026)).astype(np.float32)

    col = col * (1.0 - sole_bot[:, :, None]) + np.array([0.010, 0.010, 0.012], dtype=np.float32) * sole_bot[:, :, None]
    col = col * (1.0 - sole_trim[:, :, None]) + np.array([0.78, 0.78, 0.76], dtype=np.float32) * sole_trim[:, :, None]
    col = col * (1.0 - heel_red[:, :, None]) + np.array([0.42, 0.014, 0.016], dtype=np.float32) * heel_red[:, :, None]
    col = col * (1.0 - ankle_strap[:, :, None]) + np.array([0.42, 0.014, 0.016], dtype=np.float32) * ankle_strap[:, :, None]
    col = col * (1.0 - 0.30 * toe_cap[:, :, None])

    rough = np.full((W, W), 0.68, dtype=np.float32) + 0.20 * sole_bot - 0.20 * heel_red
    col = dilate_uv_mask(col, valid, passes=5)
    rough_rgb = dilate_uv_mask(np.repeat(rough[:, :, None], 3, axis=2), valid, passes=5)
    return build_textured_pbr_mat(
        "Mat_Racing_Boots",
        make_packed_image("Tex_Boots_Diff", col, is_srgb=True),
        make_packed_image("Tex_Boots_Rough", rough_rgb, is_srgb=False),
        metallic=0.04
    )


def paint_body_gloves_material(obj):
    """Paints crisp 1024px armored Alcantara/Nomex driving gloves w/ carbon knuckle strip & Rosso gauntlet cuff."""
    W = 1024
    pos, nrm, valid = rasterize_3d_to_uv(obj, size=W)
    x, y, z = pos[:, :, 0], pos[:, :, 1], pos[:, :, 2]
    jj, ii = np.mgrid[0:W, 0:W]
    carbon = _twill_carbon_pattern(ii, jj, scale=0.32)
    perf = 0.5 + 0.5 * np.sin(ii * 2.4) * np.sin(jj * 2.4)
    ax = np.abs(x)

    # Hands/forearms (z > 0.50) — zero exposed pink skin anywhere!
    is_hand = (z > 0.50).astype(np.float32)
    # Carbon dorsal knuckle shield across back-of-hand (outward X normal or dorsal zone)
    knuckle_zone = ((ax > 0.435) & (ax < 0.495) & (z > 0.995) & (z < 1.045) & (nrm[:, :, 0] * np.sign(x) > 0.22)).astype(np.float32)
    cuff_strap = ((ax > 0.398) & (ax < 0.422) & (z > 1.045)).astype(np.float32)
    white_stitch = ((ax > 0.422) & (ax < 0.428) & (z > 1.040)).astype(np.float32)

    col = np.zeros((W, W, 3), dtype=np.float32)
    col[:, :, 0] = 0.022 + 0.005 * perf
    col[:, :, 1] = 0.023 + 0.005 * perf
    col[:, :, 2] = 0.027 + 0.006 * perf
    carbon_col = np.stack([0.03 + 0.09 * carbon, 0.03 + 0.09 * carbon, 0.035 + 0.10 * carbon], axis=-1)
    col = col * (1.0 - knuckle_zone[:, :, None]) + carbon_col * knuckle_zone[:, :, None]
    col = col * (1.0 - cuff_strap[:, :, None]) + np.array([0.42, 0.014, 0.016], dtype=np.float32) * cuff_strap[:, :, None]
    col = col * (1.0 - white_stitch[:, :, None]) + np.array([0.78, 0.78, 0.76], dtype=np.float32) * white_stitch[:, :, None]
    # Dark sock/balaclava tone on ankles / upper neck if any Wolf3D_Body tris sit there
    sock = 1.0 - is_hand
    col = col * (1.0 - sock[:, :, None]) + np.array([0.018, 0.020, 0.025], dtype=np.float32) * sock[:, :, None]
    neck_cover = (z > 1.40).astype(np.float32)
    col = col * (1.0 - neck_cover[:, :, None]) + np.array([0.015, 0.016, 0.020], dtype=np.float32) * neck_cover[:, :, None]

    rough = np.full((W, W), 0.76, dtype=np.float32) - 0.50 * knuckle_zone - 0.22 * cuff_strap
    h_map = 0.02 * perf + 0.05 * carbon * knuckle_zone
    dx = np.roll(h_map, -1, axis=1) - np.roll(h_map, 1, axis=1)
    dy = np.roll(h_map, -1, axis=0) - np.roll(h_map, 1, axis=0)
    nrm_rgb = np.clip(np.stack([0.5 - dx, 0.5 - dy, np.ones_like(dx)], axis=-1), 0.0, 1.0)

    col = dilate_uv_mask(col, valid, passes=5)
    rough_rgb = dilate_uv_mask(np.repeat(rough[:, :, None], 3, axis=2), valid, passes=5)
    nrm_rgb = dilate_uv_mask(nrm_rgb, valid, passes=5)
    return build_textured_pbr_mat(
        "Mat_Nomex_Gloves",
        make_packed_image("Tex_Gloves_Diff", col, is_srgb=True),
        make_packed_image("Tex_Gloves_Rough", rough_rgb, is_srgb=False),
        make_packed_image("Tex_Gloves_Norm", nrm_rgb, is_srgb=False),
        metallic=0.05, norm_strength=0.35
    )


def _bind_object_to_bone(obj, arm_obj, bone_name):
    obj.parent = arm_obj
    for p in obj.data.polygons:
        p.use_smooth = True
    obj.data.update()
    vg = obj.vertex_groups.new(name=bone_name)
    vg.add([v.index for v in obj.data.vertices], 1.0, 'REPLACE')
    mod = obj.modifiers.new("Armature", 'ARMATURE')
    mod.object = arm_obj


def _make_carbon_mat(name="Mat_Carbon_Twill", rough_val=0.22, clearcoat=0.85):
    W = 512
    jj, ii = np.mgrid[0:W, 0:W]
    c = _twill_carbon_pattern(ii, jj, scale=0.22)
    col = np.stack([0.018 + 0.058 * c, 0.020 + 0.060 * c, 0.024 + 0.068 * c], axis=-1)
    rgh = np.repeat((rough_val + 0.08 * (1.0 - c))[:, :, None], 3, axis=2)
    dx = np.roll(c, -1, axis=1) - np.roll(c, 1, axis=1)
    dy = np.roll(c, -1, axis=0) - np.roll(c, 1, axis=0)
    nrm = np.clip(np.stack([0.5 - dx * 0.25, 0.5 - dy * 0.25, np.ones_like(dx)], axis=-1), 0.0, 1.0)
    mat = build_textured_pbr_mat(
        name,
        make_packed_image(f"Tex_{name}_Diff", col, is_srgb=True),
        make_packed_image(f"Tex_{name}_Rough", rgh, is_srgb=False),
        make_packed_image(f"Tex_{name}_Norm", nrm, is_srgb=False),
        metallic=0.32, norm_strength=0.32
    )
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = clearcoat
        bsdf.inputs["Coat Roughness"].default_value = 0.06
    return mat


def paint_helmet_livery_mat(helmet_obj):
    """Paints bespoke FIA 8860 Full-Face Helmet: Gloss Rosso Corsa + exposed Twill Carbon + Pearl swooshes + Italian Tricolore."""
    W = 1024
    res = rasterize_3d_to_uv(helmet_obj, size=W)
    pos, nrm, valid = res
    x, y, z = pos[:, :, 0], pos[:, :, 1], pos[:, :, 2]
    ax = np.abs(x)
    jj, ii = np.mgrid[0:W, 0:W]
    carbon = _twill_carbon_pattern(ii, jj, scale=0.25)

    # Gloss Rosso Corsa base
    col = np.zeros((W, W, 3), dtype=np.float32)
    col[:, :, 0] = 0.44
    col[:, :, 1] = 0.012
    col[:, :, 2] = 0.015
    rough = np.full((W, W), 0.14, dtype=np.float32)

    # Exposed diagonal twill carbon lower skirt, chin spoiler & rear ducktail diffuser
    chin_skirt = (z < 1.678 + 0.025 * np.clip((y - 0.02) / 0.12, 0.0, 1.0)).astype(np.float32)
    rear_diff = ((y < -0.095) & (z < 1.742)).astype(np.float32)
    carbon_mask = np.clip(np.maximum(chin_skirt, rear_diff), 0.0, 1.0)
    c_col = np.stack([0.016 + 0.062 * carbon, 0.018 + 0.065 * carbon, 0.022 + 0.072 * carbon], axis=-1)
    col = col * (1.0 - carbon_mask[:, :, None]) + c_col * carbon_mask[:, :, None]
    rough = rough * (1.0 - carbon_mask) + 0.24 * carbon_mask

    # Crisp rubber neck gasket along bottom rim
    rubber_rim = (z < 1.622).astype(np.float32)
    col = col * (1.0 - rubber_rim[:, :, None]) + np.array([0.012, 0.012, 0.014], dtype=np.float32) * rubber_rim[:, :, None]
    rough = rough * (1.0 - rubber_rim) + 0.86 * rubber_rim

    # Sweeping Pearl-White sleek aero side swooshes leading back toward rear ducktail spoiler
    swoosh_z = 1.682 + 0.055 * np.clip((0.08 - y) / 0.22, 0.0, 1.0)
    swoosh = ((ax > 0.064) & (np.abs(z - swoosh_z) < 0.0075) & (y < 0.085)).astype(np.float32)
    col = col * (1.0 - swoosh[:, :, None]) + np.array([0.84, 0.84, 0.82], dtype=np.float32) * swoosh[:, :, None]

    # Slim Italian Tricolore crown racing stripe (y from front brow over top to rear ducktail)
    in_stripe = (z > 1.755) | (y < -0.06)
    g_band = in_stripe & (x > -0.022) & (x < -0.008)
    w_band = in_stripe & (ax <= 0.008)
    r_band = in_stripe & (x > 0.008) & (x < 0.022)
    col[g_band] = np.array([0.012, 0.26, 0.07], dtype=np.float32)
    col[w_band] = np.array([0.86, 0.86, 0.84], dtype=np.float32)
    col[r_band] = np.array([0.52, 0.015, 0.018], dtype=np.float32)

    # Dark anodized chin-vent recess & twin crown intake ducts
    chin_vent = ((y > 0.130) & (z > 1.648) & (z < 1.676) & (ax < 0.044)).astype(np.float32)
    col = col * (1.0 - chin_vent[:, :, None]) + np.array([0.012, 0.012, 0.015], dtype=np.float32) * chin_vent[:, :, None]
    rough = rough * (1.0 - chin_vent) + 0.65 * chin_vent

    col = dilate_uv_mask(col, valid, passes=6)
    rough_rgb = dilate_uv_mask(np.repeat(rough[:, :, None], 3, axis=2), valid, passes=6)
    mat = build_textured_pbr_mat(
        "Mat_Driver_Helmet",
        make_packed_image("Tex_Helmet_Diff", col, is_srgb=True),
        make_packed_image("Tex_Helmet_Rough", rough_rgb, is_srgb=False),
        metallic=0.38
    )
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 1.0
        bsdf.inputs["Coat Roughness"].default_value = 0.04
    return mat


def paint_visor_mat():
    """Creates glossy dark iridium-gold smoked mirror visor with charcoal top motorsport sun-strip."""
    W = 512
    jj, ii = np.mgrid[0:W, 0:W]
    v = jj / float(W)
    u = ii / float(W)
    col = np.zeros((W, W, 3), dtype=np.float32)
    # Subtle iridium blue-gold gradient across curved shield
    col[:, :, 0] = 0.05 + 0.14 * np.sin(u * math.pi) * (1.0 - v)
    col[:, :, 1] = 0.06 + 0.09 * np.sin(u * math.pi)
    col[:, :, 2] = 0.11 + 0.10 * np.cos((u - 0.5) * math.pi)
    # Top 22% matte charcoal sun strip + thin Rosso accent line
    strip = (v > 0.78).astype(np.float32)
    pin = ((v > 0.755) & (v <= 0.78)).astype(np.float32)
    col = col * (1.0 - strip[:, :, None]) + np.array([0.015, 0.016, 0.020], dtype=np.float32) * strip[:, :, None]
    col = col * (1.0 - pin[:, :, None]) + np.array([0.52, 0.016, 0.018], dtype=np.float32) * pin[:, :, None]
    rough = np.full((W, W), 0.04, dtype=np.float32) + 0.55 * strip
    mat = build_textured_pbr_mat(
        "Mat_Driver_Visor",
        make_packed_image("Tex_Visor_Diff", col, is_srgb=True),
        make_packed_image("Tex_Visor_Rough", np.repeat(rough[:, :, None], 3, axis=2), is_srgb=False),
        metallic=0.86
    )
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 1.0
        bsdf.inputs["Coat Roughness"].default_value = 0.02
    return mat


def paint_hair_material():
    return _make_carbon_mat("Mat_Hair_Unused")


# ---------------------------------------------------------------------------
# 2. GEOMETRY CLEANING, SEAMLESS SCULPTED HAIR & AVIATOR SUNGLASSES
# ---------------------------------------------------------------------------

def get_islands_bm(bm):
    bm.faces.ensure_lookup_table()
    visited = set()
    islands = []
    for f in bm.faces:
        if f.index in visited:
            continue
        stack = [f]
        visited.add(f.index)
        comp = []
        vs = set()
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for v in cur.verts:
                vs.add(v)
                for lf in v.link_faces:
                    if lf.index not in visited:
                        visited.add(lf.index)
                        stack.append(lf)
        pts = [v.co for v in vs]
        mn = [min(p[i] for p in pts) for i in range(3)]
        mx = [max(p[i] for p in pts) for i in range(3)]
        ct = [(mn[i] + mx[i]) * 0.5 for i in range(3)]
        islands.append((comp, mn, mx, ct))
    return islands


def clean_jacket_geometry(top_obj):
    """Deletes bowtie, lapel rose, cuff/waistcoat buttons, and trims tuxedo coat-tails into a cropped bomber jacket."""
    bm = bmesh.new()
    bm.from_mesh(top_obj.data)
    islands = get_islands_bm(bm)
    to_del_faces = set()
    for comp, mn, mx, ct in islands:
        fc = len(comp)
        # Small buttons, bowtie fragments, lapel rose fragments
        if fc <= 85:
            to_del_faces.update(comp)
            continue
        # Bowtie zone (front neck center, character faces +Y)
        if mn[2] > 1.48 and abs(ct[0]) < 0.085 and ct[1] > 0.035:
            to_del_faces.update(comp)
            continue
        # Lapel rose boutonniere (upper chest side)
        if ct[1] > 0.04 and 1.34 < ct[2] < 1.49 and abs(ct[0]) > 0.055 and fc < 200:
            to_del_faces.update(comp)
            continue

    # Trim swallowtail coat-tails below waist Z < 1.005
    for f in bm.faces:
        if f.calc_center_median().z < 1.005:
            to_del_faces.add(f)

    if to_del_faces:
        bmesh.ops.delete(bm, geom=list(to_del_faces), context='FACES')
    loose_v = [v for v in bm.verts if not v.link_faces]
    if loose_v:
        bmesh.ops.delete(bm, geom=loose_v, context='VERTS')

    # Cleanly level bottom waist border vertices onto Z >= 1.006 so hem is crisp & straight
    for e in bm.edges:
        if e.is_boundary:
            for v in e.verts:
                if 0.96 < v.co.z < 1.028:
                    v.co.z = max(1.008, v.co.z)

    bm.to_mesh(top_obj.data)
    bm.free()

    # In Edit Mode extrude bottom waist boundary ring slightly inward + down (preserving dvert vertex skin weights!)
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = top_obj
    bpy.ops.object.mode_set(mode='EDIT')
    bm = bmesh.from_edit_mesh(top_obj.data)
    waist_edges = [
        e for e in bm.edges
        if e.is_boundary and abs(e.verts[0].co.z - 1.012) < 0.025 and abs(e.verts[1].co.z - 1.012) < 0.025
        and abs(e.verts[0].co.x) < 0.25 and abs(e.verts[1].co.x) < 0.25
    ]
    if waist_edges:
        ret = bmesh.ops.extrude_edge_only(bm, edges=waist_edges)
        new_verts = [g for g in ret['geom'] if isinstance(g, bmesh.types.BMVert)]
        for v in new_verts:
            v.co.x *= 0.88
            v.co.y *= 0.88
            v.co.z -= 0.012
    bmesh.update_edit_mesh(top_obj.data)
    bpy.ops.object.mode_set(mode='OBJECT')

    for p in top_obj.data.polygons:
        p.use_smooth = True
    top_obj.data.update()


def build_fia_helmet_and_gear(arm_obj):
    """Builds sculpted FIA 8860 Full-Face Helmet, Iridium Mirror Visor, Balaclava, Carbon HANS, Nomex Collar & Waist Belt."""
    carbon_mat = _make_carbon_mat("Mat_Driver_Carbon", rough_val=0.22, clearcoat=0.85)

    mat_balaclava = bpy.data.materials.new("Mat_Nomex_Balaclava")
    mat_balaclava.use_nodes = True
    bsdf_b = mat_balaclava.node_tree.nodes.get("Principled BSDF")
    bsdf_b.inputs["Base Color"].default_value = (0.014, 0.015, 0.019, 1.0)
    bsdf_b.inputs["Roughness"].default_value = 0.90

    mat_metal = bpy.data.materials.new("Mat_Helmet_Titanium")
    mat_metal.use_nodes = True
    bsdf_m = mat_metal.node_tree.nodes.get("Principled BSDF")
    bsdf_m.inputs["Base Color"].default_value = (0.62, 0.64, 0.68, 1.0)
    bsdf_m.inputs["Metallic"].default_value = 0.94
    bsdf_m.inputs["Roughness"].default_value = 0.22

    # 1. Wolf3D_Head_Balaclava: seamless matte charcoal Nomex neck sleeve bridging collar -> inside helmet base
    bm_bl = bmesh.new()
    rings = []
    for zi, rx, ry, yoff in [
        (1.485, 0.072, 0.078, -0.002),
        (1.545, 0.068, 0.076,  0.002),
        (1.615, 0.076, 0.088,  0.012),
        (1.690, 0.086, 0.100,  0.018),
    ]:
        ring = []
        for s in range(24):
            a = 2.0 * math.pi * s / 24.0
            ring.append(bm_bl.verts.new(Vector((math.sin(a) * rx, yoff + math.cos(a) * ry, zi))))
        rings.append(ring)
    for r in range(len(rings) - 1):
        for s in range(24):
            sn = (s + 1) % 24
            bm_bl.faces.new((rings[r][s], rings[r][sn], rings[r + 1][sn], rings[r + 1][s]))
    bmesh.ops.recalc_face_normals(bm_bl, faces=bm_bl.faces)
    me_bl = bpy.data.meshes.new("Wolf3D_Head_Balaclava_Mesh")
    bm_bl.to_mesh(me_bl)
    bm_bl.free()
    obj_bl = bpy.data.objects.new("Wolf3D_Head_Balaclava", me_bl)
    bpy.context.scene.collection.objects.link(obj_bl)
    obj_bl.data.materials.append(mat_balaclava)
    _bind_object_to_bone(obj_bl, arm_obj, "Neck")

    # 2. Wolf3D_Helmet: sculpted Bell HP7 / Schuberth SF4 aero full-face shell + chin bar + rear ducktail + sleek carbon vents
    hc = Vector((0.0, 0.014, 1.706))
    bm_h = bmesh.new()
    bmesh.ops.create_uvsphere(bm_h, u_segments=44, v_segments=28, radius=1.0)
    for v in bm_h.verts:
        nx, ny, nz = v.co.x, v.co.y, v.co.z
        rx = 0.128
        ry = 0.148
        rz = 0.132
        # Soft chin/skirt taper below equator
        skirt = 1.0 - 0.14 * max(0.0, (-nz - 0.25) / 0.75) ** 1.4
        px = nx * rx * skirt
        py = ny * ry * skirt
        pz = nz * rz
        # Cut flat ergonomic base opening around neck
        if pz < -0.104:
            pz = -0.104 - 0.012 * ((pz + 0.104) / -0.028)
        # Forward aerodynamic chin bar + subtle spoiler lip (+Y)
        if ny > 0.28 and -0.78 < nz < -0.10:
            chin_w = max(0.0, (ny - 0.28) / 0.72) ** 1.2 * max(0.0, 1.0 - abs(nz + 0.45) / 0.38)
            py += 0.026 * chin_w
            px *= (1.0 - 0.08 * chin_w)
        # Rear ducktail aero wing (-Y)
        if ny < -0.35 and -0.25 < nz < 0.72:
            tail_w = max(0.0, (-ny - 0.35) / 0.65) ** 1.4 * max(0.0, 1.0 - abs(nz - 0.26) / 0.48)
            py -= 0.036 * tail_w
            pz += 0.008 * tail_w
        # Recessed eyeport bezel pocket behind curved visor
        ang_front = math.atan2(abs(nx), max(1e-4, ny))
        if ny > 0.22 and ang_front < 1.10 and -0.20 < nz < 0.38:
            ez_in = (1.0 - max(0.0, abs(nz - 0.09) - 0.22) / 0.07)
            ea_in = (1.0 - max(0.0, ang_front - 0.96) / 0.14)
            recess = max(0.0, min(1.0, ez_in)) * max(0.0, min(1.0, ea_in))
            py -= 0.008 * recess
            px *= (1.0 - 0.025 * recess)
        v.co = hc + Vector((px, py, pz))

    # Sleek low-profile dark carbon crown scoop ducts (separate carbon material so no red knobs!)
    bm_sc = bmesh.new()
    for sx in (-1.0, 1.0):
        res_s = bmesh.ops.create_cube(bm_sc, size=1.0)
        for v in res_s["verts"]:
            vx = v.co.x * 0.022
            vy = v.co.y * 0.072
            vz = v.co.z * 0.010 * (0.45 if v.co.y > 0 else 1.0)
            v.co = hc + Vector((sx * 0.036 + vx, -0.012 + vy, 0.125 + vz))
    me_sc = bpy.data.meshes.new("Wolf3D_Helmet_Vents_Mesh")
    bm_sc.to_mesh(me_sc)
    bm_sc.free()
    obj_sc = bpy.data.objects.new("Wolf3D_Helmet_Vents", me_sc)
    bpy.context.scene.collection.objects.link(obj_sc)
    obj_sc.data.materials.append(carbon_mat)
    _bind_object_to_bone(obj_sc, arm_obj, "Head")

    # Seamless spherical-equirectangular UV without pole overlap
    uv_l = bm_h.loops.layers.uv.new("UVMap")
    for f in bm_h.faces:
        us = []
        for l in f.loops:
            d = (l.vert.co - hc).normalized()
            u = 0.5 + math.atan2(d.x, d.y) / (2.0 * math.pi)
            v = 0.5 + math.asin(max(-1.0, min(1.0, d.z))) / math.pi
            us.append(u)
            l[uv_l].uv = (u, v)
        if max(us) - min(us) > 0.5:
            for l in f.loops:
                if l[uv_l].uv.x < 0.25:
                    l[uv_l].uv.x += 1.0

    bmesh.ops.recalc_face_normals(bm_h, faces=bm_h.faces)
    me_h = bpy.data.meshes.new("Wolf3D_Helmet_Mesh")
    bm_h.to_mesh(me_h)
    bm_h.free()
    obj_h = bpy.data.objects.new("Wolf3D_Helmet", me_h)
    bpy.context.scene.collection.objects.link(obj_h)
    obj_h.data.materials.append(paint_helmet_livery_mat(obj_h))
    _bind_object_to_bone(obj_h, arm_obj, "Head")

    # Twin Titanium Visor Pivot Hinges on Helmet temples
    bm_pv = bmesh.new()
    for sx in (-1.0, 1.0):
        res_c = bmesh.ops.create_cone(bm_pv, cap_ends=True, cap_tris=False, segments=16, radius1=0.016, radius2=0.014, depth=0.012)
        rot_y = Matrix.Rotation(sx * math.pi * 0.5, 4, 'Y')
        for v in res_c["verts"]:
            v.co = (rot_y @ v.co) + hc + Vector((sx * 0.125, 0.022, 0.016))
    me_pv = bpy.data.meshes.new("Wolf3D_Helmet_Pivots_Mesh")
    bm_pv.to_mesh(me_pv)
    bm_pv.free()
    obj_pv = bpy.data.objects.new("Wolf3D_Helmet_Pivots", me_pv)
    bpy.context.scene.collection.objects.link(obj_pv)
    obj_pv.data.materials.append(mat_metal)
    _bind_object_to_bone(obj_pv, arm_obj, "Head")

    # 3. Wolf3D_Visor: curved mirror-tinted iridium shield wrapping flush into recessed eyeport bezel
    bm_v = bmesh.new()
    nu, nv = 32, 10
    v_grid = []
    for iv in range(nv + 1):
        tv = iv / float(nv)
        nz = -0.17 + tv * 0.53  # z ~ 1.706 .. 1.776
        row = []
        for iu in range(nu + 1):
            tu = iu / float(nu)
            ang = (tu - 0.5) * 2.0 * math.radians(66.0)
            r_scale = math.sqrt(max(0.15, 1.0 - nz * nz))
            px = math.sin(ang) * 0.130 * r_scale
            py = math.cos(ang) * 0.151 * r_scale
            pz = nz * 0.132
            row.append(bm_v.verts.new(hc + Vector((px, py, pz))))
        v_grid.append(row)
    uv_v = bm_v.loops.layers.uv.new("UVMap")
    for iv in range(nv):
        for iu in range(nu):
            f = bm_v.faces.new((v_grid[iv][iu], v_grid[iv][iu + 1], v_grid[iv + 1][iu + 1], v_grid[iv + 1][iu]))
            f.loops[0][uv_v].uv = (iu / float(nu), iv / float(nv))
            f.loops[1][uv_v].uv = ((iu + 1) / float(nu), iv / float(nv))
            f.loops[2][uv_v].uv = ((iu + 1) / float(nu), (iv + 1) / float(nv))
            f.loops[3][uv_v].uv = (iu / float(nu), (iv + 1) / float(nv))
    bmesh.ops.solidify(bm_v, geom=bm_v.faces[:], thickness=0.003)
    bmesh.ops.recalc_face_normals(bm_v, faces=bm_v.faces)
    me_v = bpy.data.meshes.new("Wolf3D_Visor_Mesh")
    bm_v.to_mesh(me_v)
    bm_v.free()
    obj_v = bpy.data.objects.new("Wolf3D_Visor", me_v)
    bpy.context.scene.collection.objects.link(obj_v)
    obj_v.data.materials.append(paint_visor_mat())
    _bind_object_to_bone(obj_v, arm_obj, "Head")

    # 4. Driver_Suit_Collar: crisp tailored high Nomex fireproof collar eliminating tuxedo V-neck completely!
    bm_cl = bmesh.new()
    cl_rings = []
    for zi, rx, ry, yoff in [
        (1.485, 0.088, 0.088, -0.002),
        (1.525, 0.082, 0.084,  0.002),
        (1.565, 0.076, 0.079,  0.004),
    ]:
        ring = []
        for s in range(28):
            a = 2.0 * math.pi * s / 28.0
            ring.append(bm_cl.verts.new(Vector((math.sin(a) * rx, yoff + math.cos(a) * ry, zi))))
        cl_rings.append(ring)
    for r in range(len(cl_rings) - 1):
        for s in range(28):
            sn = (s + 1) % 28
            bm_cl.faces.new((cl_rings[r][s], cl_rings[r][sn], cl_rings[r + 1][sn], cl_rings[r + 1][s]))
    # Front Velcro throat latch tab
    res_tb = bmesh.ops.create_cube(bm_cl, size=1.0)
    for v in res_tb["verts"]:
        v.co = Vector((v.co.x * 0.056, 0.082 + v.co.y * 0.014, 1.540 + v.co.z * 0.032))
    bmesh.ops.solidify(bm_cl, geom=bm_cl.faces[:], thickness=0.008)
    bmesh.ops.recalc_face_normals(bm_cl, faces=bm_cl.faces)
    me_cl = bpy.data.meshes.new("Driver_Suit_Collar_Mesh")
    bm_cl.to_mesh(me_cl)
    bm_cl.free()
    obj_cl = bpy.data.objects.new("Driver_Suit_Collar", me_cl)
    bpy.context.scene.collection.objects.link(obj_cl)
    obj_cl.data.materials.append(mat_balaclava)
    _bind_object_to_bone(obj_cl, arm_obj, "Spine2")

    # 4B. Driver_Suit_Chest_Insert: covers exact Wolf3D_Outfit_Top vest max_y (0.159..0.151) symmetrically!
    bm_ch = bmesh.new()
    ch_rings = []
    for zi, rx, y_front in [
        (1.030, 0.105, 0.161),
        (1.160, 0.106, 0.161),
        (1.300, 0.108, 0.157),
        (1.425, 0.102, 0.152),
        (1.515, 0.078, 0.104),
    ]:
        ring = []
        for s in range(13):
            t = (s / 12.0) * 2.0 - 1.0
            px = t * rx
            py = y_front - 0.042 * (t * t)
            ring.append(bm_ch.verts.new(Vector((px, py, zi))))
        ch_rings.append(ring)
    for r in range(len(ch_rings) - 1):
        for s in range(12):
            bm_ch.faces.new((ch_rings[r][s], ch_rings[r][s + 1], ch_rings[r + 1][s + 1], ch_rings[r + 1][s]))
    bmesh.ops.solidify(bm_ch, geom=bm_ch.faces[:], thickness=0.014)
    bmesh.ops.recalc_face_normals(bm_ch, faces=bm_ch.faces)
    me_ch = bpy.data.meshes.new("Driver_Suit_Chest_Mesh")
    bm_ch.to_mesh(me_ch)
    bm_ch.free()
    obj_ch = bpy.data.objects.new("Driver_Suit_Chest", me_ch)
    bpy.context.scene.collection.objects.link(obj_ch)
    obj_ch.data.materials.append(mat_balaclava)
    _bind_object_to_bone(obj_ch, arm_obj, "Spine2")

    # Center brushed metallic racing zipper strip on chest insert
    bm_zp = bmesh.new()
    res_zp = bmesh.ops.create_cube(bm_zp, size=1.0)
    for v in res_zp["verts"]:
        tz = 0.5 + v.co.z
        # Match exact curved front chest insert profile so full silver zipper stays 100% visible!
        z_v = 1.045 + tz * 0.455
        if z_v < 1.42:
            y_base = 0.165 - 0.009 * ((z_v - 1.045) / 0.375)
        else:
            y_base = 0.156 - 0.048 * ((z_v - 1.42) / 0.085)
        v.co = Vector((v.co.x * 0.012, y_base + v.co.y * 0.006, z_v))
    me_zp = bpy.data.meshes.new("Driver_Suit_Zip_Mesh")
    bm_zp.to_mesh(me_zp)
    bm_zp.free()
    obj_zp = bpy.data.objects.new("Driver_Suit_Zip", me_zp)
    bpy.context.scene.collection.objects.link(obj_zp)
    obj_zp.data.materials.append(mat_metal)
    _bind_object_to_bone(obj_zp, arm_obj, "Spine2")

    # 5. Driver_Suit_Belt: seamless fitted motorsport Velcro waist belt eliminating jacket/trouser gap 100%!
    bm_bt = bmesh.new()
    bt_rings = []
    for zi, rx, ry, yoff in [
        (0.985, 0.168, 0.118, 0.008),
        (1.022, 0.172, 0.122, 0.010),
        (1.058, 0.169, 0.119, 0.008),
    ]:
        ring = []
        for s in range(32):
            a = 2.0 * math.pi * s / 32.0
            ring.append(bm_bt.verts.new(Vector((math.sin(a) * rx, yoff + math.cos(a) * ry, zi))))
        bt_rings.append(ring)
    for r in range(len(bt_rings) - 1):
        for s in range(32):
            sn = (s + 1) % 32
            bm_bt.faces.new((bt_rings[r][s], bt_rings[r][sn], bt_rings[r + 1][sn], bt_rings[r + 1][s]))
    # Front racing buckle block
    res_bk = bmesh.ops.create_cube(bm_bt, size=1.0)
    for v in res_bk["verts"]:
        v.co = Vector((v.co.x * 0.072, 0.129 + v.co.y * 0.018, 1.022 + v.co.z * 0.044))
    bmesh.ops.solidify(bm_bt, geom=bm_bt.faces[:], thickness=0.010)
    bmesh.ops.recalc_face_normals(bm_bt, faces=bm_bt.faces)
    me_bt = bpy.data.meshes.new("Driver_Suit_Belt_Mesh")
    bm_bt.to_mesh(me_bt)
    bm_bt.free()
    obj_bt = bpy.data.objects.new("Driver_Suit_Belt", me_bt)
    bpy.context.scene.collection.objects.link(obj_bt)
    obj_bt.data.materials.append(mat_balaclava)
    _bind_object_to_bone(obj_bt, arm_obj, "Hips")

    # 6. Driver_HANS: sculpted carbon fiber horseshoe Head-and-Neck Support collar sitting on shoulders
    bm_hn = bmesh.new()
    nu_h = 26
    h_pts = []
    for i in range(nu_h + 1):
        t = (i / float(nu_h)) * 2.0 - 1.0  # -1 = left front, 0 = rear neck arch, +1 = right front
        ang = t * math.radians(122.0)
        x_p = math.sin(ang) * 0.118
        y_p = -math.cos(ang) * 0.112 + 0.008
        rear_lift = 0.088 * math.exp(-(t * t) / 0.16)
        z_p = 1.505 + rear_lift + 0.025 * (1.0 - abs(t))
        h_pts.append(Vector((x_p, y_p, z_p)))
    rings = []
    for i, p in enumerate(h_pts):
        tang = (h_pts[min(nu_h, i + 1)] - h_pts[max(0, i - 1)]).normalized()
        up = Vector((0, 0, 1))
        lat = tang.cross(up).normalized()
        t_abs = abs((i / float(nu_h)) * 2.0 - 1.0)
        w = 0.024 + 0.012 * (1.0 - t_abs)
        th = 0.012
        rings.append([
            bm_hn.verts.new(p - lat * w - up * th),
            bm_hn.verts.new(p + lat * w - up * th),
            bm_hn.verts.new(p + lat * w + up * th),
            bm_hn.verts.new(p - lat * w + up * th),
        ])
    for i in range(len(rings) - 1):
        for s in range(4):
            sn = (s + 1) % 4
            bm_hn.faces.new((rings[i][s], rings[i][sn], rings[i + 1][sn], rings[i + 1][s]))
    bm_hn.faces.new((rings[0][3], rings[0][2], rings[0][1], rings[0][0]))
    bm_hn.faces.new((rings[-1][0], rings[-1][1], rings[-1][2], rings[-1][3]))
    # Twin helmet tether straps tucked cleanly from rear HANS arch into helmet lower skirt
    for sx in (-1.0, 1.0):
        res_st = bmesh.ops.create_cube(bm_hn, size=1.0)
        for v in res_st["verts"]:
            tz = 0.5 + v.co.z
            v.co = Vector((
                sx * (0.064 + 0.032 * tz) + v.co.x * 0.014,
                -0.090 + 0.058 * tz + v.co.y * 0.005,
                1.575 + 0.048 * tz
            ))
    bmesh.ops.recalc_face_normals(bm_hn, faces=bm_hn.faces)
    uv_hn = bm_hn.loops.layers.uv.new("UVMap")
    for f in bm_hn.faces:
        for l in f.loops:
            l[uv_hn].uv = (l.vert.co.x * 4.0 + 0.5, l.vert.co.y * 4.0 + l.vert.co.z * 2.0)
    me_hn = bpy.data.meshes.new("Driver_HANS_Mesh")
    bm_hn.to_mesh(me_hn)
    bm_hn.free()
    obj_hn = bpy.data.objects.new("Driver_HANS", me_hn)
    bpy.context.scene.collection.objects.link(obj_hn)
    obj_hn.data.materials.append(carbon_mat)
    _bind_object_to_bone(obj_hn, arm_obj, "Spine2")

    return obj_h, obj_v, obj_bl, obj_hn


# ---------------------------------------------------------------------------
# 3. ANALYTICAL POSE & 2-BONE IK HELPERS (Blender Armature Space)
# ---------------------------------------------------------------------------

def get_bone_chain_rest(arm_obj, names):
    return [arm_obj.data.bones[n] for n in names]


def solve_two_bone_ik(arm_obj, up_name, lo_name, end_name, parent_arm_mat, target_pos, pole_dir):
    """Computes exact upper and lower PoseBone local quaternions in Armature space via Law of Cosines."""
    up_b = arm_obj.data.bones[up_name]
    lo_b = arm_obj.data.bones[lo_name]
    end_b = arm_obj.data.bones[end_name]
    par_b = up_b.parent

    # Unrotated local matrix of upper bone in Armature space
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

    # Upper bone rotation: rotate base +Y to d1 = (P1 - P0).normalized()
    d1 = (P1 - P0).normalized()
    R_up_base = M_up_base.to_3x3()
    y_up_base = (R_up_base @ Vector((0, 1, 0))).normalized()
    q_up_arm = y_up_base.rotation_difference(d1)
    # Local basis quaternion in upper bone's frame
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
    """Aims a single bone's +Y axis toward target_dir (and optional +Z twist hint toward up_hint)."""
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
        uh = (up_hint - d * up_hint.dot(d))
        zc = (z_cur - d * z_cur.dot(d))
        if uh.length > 1e-4 and zc.length > 1e-4:
            uh.normalize()
            zc.normalize()
            q_twist = zc.rotation_difference(uh)
            # Only apply twist around d
            q_arm = q_twist @ q_arm

    q_local = (R_base.inverted() @ q_arm.to_matrix() @ R_base).to_quaternion()
    M_posed = M_base @ q_local.to_matrix().to_4x4()
    return q_local, M_posed


def chain_mat(arm_obj, bone_name, parent_arm_mat, euler_xyz=(0.0, 0.0, 0.0), loc_delta=(0.0, 0.0, 0.0)):
    """Applies local Euler rotation + loc_delta to bone_name and returns new Armature-space pose matrix."""
    b = arm_obj.data.bones[bone_name]
    par_b = b.parent
    rel = (par_b.matrix_local.inverted() @ b.matrix_local) if par_b else b.matrix_local
    M_base = parent_arm_mat @ rel
    q_local = Euler(euler_xyz, 'XYZ').to_quaternion()
    pb = arm_obj.pose.bones[bone_name]
    pb.rotation_mode = 'QUATERNION'
    pb.rotation_quaternion = q_local
    pb.location = Vector(loc_delta)
    T = Matrix.Translation(Vector(loc_delta)) @ q_local.to_matrix().to_4x4()
    return M_base @ T


def set_finger_curl(arm_obj, side, amount_dict):
    """Curls fingers naturally around palm (+Z) with graduated proximal/intermediate/distal flexion."""
    # Confirmed from readyplayer.me.glb bone axes:
    # LeftHand  localX = [-0.26, -0.94, -0.22] (Index->Pinky), localZ = [+0.83, -0.10, -0.54] (PALM!)
    # RightHand localX = [-0.26, +0.94, +0.22] (Pinky->Index), localZ = [-0.83, -0.10, -0.54] (PALM!)
    # Positive rotation around localX curls both Left & Right fingers inward toward PALM (+Z)!
    seg_weights = {'1': 0.85, '2': 1.05, '3': 0.65}
    for f_name, ang in amount_dict.items():
        for seg in ('1', '2', '3'):
            bn = f"{side}Hand{f_name}{seg}"
            pb = arm_obj.pose.bones.get(bn)
            if pb:
                pb.rotation_mode = 'QUATERNION'
                w = seg_weights[seg]
                if f_name == 'Thumb':
                    # Tuck thumb softly forward & inward onto inner steering wheel rim bolster
                    s = -1.0 if side == 'Left' else 1.0
                    pb.rotation_quaternion = Euler((ang * 0.42 * w, 0.0, s * ang * 0.48 * w), 'XYZ').to_quaternion()
                else:
                    pb.rotation_quaternion = Euler((ang * w, 0.0, 0.0), 'XYZ').to_quaternion()


# ---------------------------------------------------------------------------
# 4. BASE CHARACTER BUILDER (Shared for Walker + Seated Driver)
# ---------------------------------------------------------------------------

def build_clean_motorsport_rig():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=SRC_RPM)
    bpy.context.view_layer.update()

    keep_meshes = {
        'Wolf3D_Body', 'Wolf3D_Outfit_Bottom', 'Wolf3D_Outfit_Footwear', 'Wolf3D_Outfit_Top',
    }
    for o in list(bpy.data.objects):
        if o.type == 'MESH':
            if o.name not in keep_meshes:
                bpy.data.objects.remove(o, do_unlink=True)
                continue
            # Clear ARKit/Viseme ShapeKeys BEFORE transforming mesh vertices so Basis doesn't snap head back to -Y!
            if o.data.shape_keys:
                o.shape_key_clear()

    arm = bpy.data.objects['Armature']
    arm.location = (0, 0, 0)
    arm.rotation_mode = 'XYZ'
    arm.rotation_euler = (0, 0, 0)
    arm.scale = (1, 1, 1)
    # Clear any RPM custom bone shapes (prevents Icosphere bone-shape leakage on export)
    for pb in arm.pose.bones:
        pb.custom_shape = None

    # Rotate 180 deg around Z cleanly in EditBones + Mesh vertex data so character faces +Y (Three.js -Z)
    rot_z = Matrix.Rotation(math.pi, 4, 'Z')
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    for eb in arm.data.edit_bones:
        eb.transform(rot_z)
    bpy.ops.object.mode_set(mode='OBJECT')

    for o in bpy.data.objects:
        if o.type == 'MESH':
            mw = o.matrix_world.copy()
            o.parent = arm
            o.matrix_parent_inverse = Matrix.Identity(4)
            o.location = (0, 0, 0)
            o.rotation_mode = 'XYZ'
            o.rotation_euler = (0, 0, 0)
            o.scale = (1, 1, 1)
            o.data.transform(rot_z @ mw)
            o.data.update()

    # Strictly ground footwear at Z = 0.0000 (minY = 0 in Three.js!)
    fw = bpy.data.objects['Wolf3D_Outfit_Footwear']
    min_z = min(v.co.z for v in fw.data.vertices)
    shift = Matrix.Translation((0.0, 0.0, -min_z))
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    for eb in arm.data.edit_bones:
        eb.transform(shift)
    bpy.ops.object.mode_set(mode='OBJECT')
    for o in bpy.data.objects:
        if o.type == 'MESH':
            o.data.transform(shift)
            o.data.update()
    bpy.context.view_layer.update()

    # Clean tuxedo geometry & build bespoke textures
    top_obj = bpy.data.objects['Wolf3D_Outfit_Top']
    clean_jacket_geometry(top_obj)
    top_obj.data.materials.clear()
    top_obj.data.materials.append(paint_jacket_material(top_obj))

    bot_obj = bpy.data.objects['Wolf3D_Outfit_Bottom']
    bot_obj.data.materials.clear()
    bot_obj.data.materials.append(paint_trousers_material(bot_obj))

    fw.data.materials.clear()
    fw.data.materials.append(paint_boots_material(fw))

    body_obj = bpy.data.objects['Wolf3D_Body']
    body_obj.data.materials.clear()
    body_obj.data.materials.append(paint_body_gloves_material(body_obj))

    # Build FIA 8860 Full-Face Helmet, Mirror Visor, Balaclava, Carbon HANS, Nomex Collar & Waist Belt
    build_fia_helmet_and_gear(arm)

    for o in bpy.data.objects:
        if o.type == 'MESH':
            for p in o.data.polygons:
                p.use_smooth = True
            o.data.update()

    bpy.ops.outliner.orphans_purge(do_recursive=True)
    return arm


# ---------------------------------------------------------------------------
# 5. EXPORT A: CHARACTER_HUMAN.GLB (Idle, Walk, Run NLA Clips; +Y BL = -Z 3JS)
# ---------------------------------------------------------------------------

def solve_walker_pose(arm, pose_fn, prev_quats):
    """Evaluates pose_fn(arm) analytically and updates PoseBones with consistent quaternion hemisphere."""
    pose_fn(arm)
    for pb in arm.pose.bones:
        q = pb.rotation_quaternion.copy()
        if pb.name in prev_quats and q.dot(prev_quats[pb.name]) < 0.0:
            q = -q
            pb.rotation_quaternion = q
        prev_quats[pb.name] = q


def pose_walker_frame(arm, mode, phase):
    """Analytic zero-twitch walking/running/idle generator using 2-bone leg & arm aiming."""
    s = math.sin(phase)
    c = math.cos(phase)
    s2 = math.sin(2.0 * phase)
    c2 = math.cos(2.0 * phase)

    # Clear previous frame
    for pb in arm.pose.bones:
        pb.rotation_mode = 'QUATERNION'
        pb.rotation_quaternion = Quaternion((1, 0, 0, 0))
        pb.location = Vector((0, 0, 0))

    if mode == 'Idle':
        breath = 0.5 - 0.5 * c
        hip_z = -0.004 * breath
        M_hips = chain_mat(arm, 'Hips', Matrix.Identity(4),
                           euler_xyz=(0.015, 0.0, 0.01 * s),
                           loc_delta=(0.0, hip_z, 0.0))
        M_sp = chain_mat(arm, 'Spine', M_hips, euler_xyz=(0.02 * breath, 0.0, 0.0))
        M_sp1 = chain_mat(arm, 'Spine1', M_sp, euler_xyz=(-0.025 * breath, 0.0, 0.0))
        M_sp2 = chain_mat(arm, 'Spine2', M_sp1, euler_xyz=(-0.030 * breath, 0.0, 0.0))
        M_nk = chain_mat(arm, 'Neck', M_sp2, euler_xyz=(0.02, 0.025 * s, 0.0))
        chain_mat(arm, 'Head', M_nk, euler_xyz=(-0.02, 0.035 * math.sin(phase + 0.5), 0.0))

        # Relaxed arms hanging cleanly at sides (no T-pose!)
        for side, sx in (('Left', -1.0), ('Right', 1.0)):
            M_sh = chain_mat(arm, f'{side}Shoulder', M_sp2, euler_xyz=(0.0, 0.0, 0.0))
            hand_tgt = Vector((sx * 0.255, 0.035 + 0.008 * s * sx, 0.895 + 0.006 * breath))
            pole = Vector((sx * 0.4, -0.8, 0.0))
            q_up, q_lo, M_lo = solve_two_bone_ik(arm, f'{side}Arm', f'{side}ForeArm', f'{side}Hand', M_sh, hand_tgt, pole)
            arm.pose.bones[f'{side}Arm'].rotation_quaternion = q_up
            arm.pose.bones[f'{side}ForeArm'].rotation_quaternion = q_lo
            q_h, _ = aim_bone_local(
                arm,
                f'{side}Hand',
                M_lo,
                Vector((-sx * 0.06, 0.10, -1.0)),
                Vector((-sx * 0.96, -0.28, 0.0))
            )
            arm.pose.bones[f'{side}Hand'].rotation_quaternion = q_h
            set_finger_curl(arm, side, {'Thumb': 0.12, 'Index': 0.15, 'Middle': 0.19, 'Ring': 0.23, 'Pinky': 0.28})

        # Solid planted feet (Z_ankle = 0.126 -> footwear sole strictly at Z = 0.000!)
        for side, sx in (('Left', -1.0), ('Right', 1.0)):
            ankle_tgt = Vector((sx * 0.115, 0.015, 0.126))
            q_up, q_lo, M_lo = solve_two_bone_ik(arm, f'{side}UpLeg', f'{side}Leg', f'{side}Foot', M_hips, ankle_tgt, Vector((sx * 0.15, 1.0, 0.0)))
            arm.pose.bones[f'{side}UpLeg'].rotation_quaternion = q_up
            arm.pose.bones[f'{side}Leg'].rotation_quaternion = q_lo
            q_f, _ = aim_bone_local(arm, f'{side}Foot', M_lo, Vector((0.0, 0.85, -0.52)), Vector((0.0, 0.52, 0.85)))
            arm.pose.bones[f'{side}Foot'].rotation_quaternion = q_f

    else:
        is_run = (mode == 'Run')
        stride_y = 0.44 if is_run else 0.30
        lift_z = 0.145 if is_run else 0.068
        fwd_lean = 0.18 if is_run else 0.055
        bob_amp = 0.036 if is_run else 0.018
        drop_base = -0.058 if is_run else -0.022
        twist_amp = 0.11 if is_run else 0.075

        hip_bob = drop_base + bob_amp * (-c2)
        M_hips = chain_mat(
            arm, 'Hips', Matrix.Identity(4),
            euler_xyz=(fwd_lean * 0.35, -twist_amp * s, -0.03 * s),
            loc_delta=(0.014 * c, hip_bob, 0.0)
        )
        M_sp = chain_mat(arm, 'Spine', M_hips, euler_xyz=(fwd_lean * 0.35, twist_amp * 0.45 * s, 0.0))
        M_sp1 = chain_mat(arm, 'Spine1', M_sp, euler_xyz=(fwd_lean * 0.25, twist_amp * 0.55 * s, 0.0))
        M_sp2 = chain_mat(arm, 'Spine2', M_sp1, euler_xyz=(fwd_lean * 0.15, twist_amp * 0.50 * s, 0.02 * s))
        M_nk = chain_mat(arm, 'Neck', M_sp2, euler_xyz=(-fwd_lean * 0.55, -twist_amp * 0.7 * s, 0.0))
        chain_mat(arm, 'Head', M_nk, euler_xyz=(-fwd_lean * 0.35, -twist_amp * 0.5 * s, 0.0))

        # Legs: left at phase, right at phase + pi
        for side, sx, ph in (('Left', -1.0, phase), ('Right', 1.0, phase + math.pi)):
            foot_y = stride_y * math.sin(ph)
            # Lift foot smoothly only on swing phase (cos(ph) > 0 means swinging forward!)
            swing = max(0.0, math.cos(ph))
            foot_z = 0.126 + lift_z * (swing ** 1.15)
            # Stance foot plants firmly on ground (Z >= 0.126)
            ankle_tgt = Vector((sx * 0.112, foot_y, foot_z))
            q_up, q_lo, M_lo = solve_two_bone_ik(arm, f'{side}UpLeg', f'{side}Leg', f'{side}Foot', M_hips, ankle_tgt, Vector((sx * 0.12, 1.0, 0.0)))
            arm.pose.bones[f'{side}UpLeg'].rotation_quaternion = q_up
            arm.pose.bones[f'{side}Leg'].rotation_quaternion = q_lo

            # Natural ankle heel-strike / toe-push pitch
            foot_pitch = -0.35 * math.sin(ph) * (0.6 if is_run else 0.45)
            foot_dir = Vector((0.0, 0.85 * math.cos(foot_pitch) - 0.52 * math.sin(foot_pitch),
                               -0.52 * math.cos(foot_pitch) - 0.85 * math.sin(foot_pitch)))
            q_f, _ = aim_bone_local(arm, f'{side}Foot', M_lo, foot_dir, Vector((0.0, 0.45, 0.88)))
            arm.pose.bones[f'{side}Foot'].rotation_quaternion = q_f

        # Arms swing cleanly in opposition to legs (Left arm forward when Right leg forward -> -sin(phase))
        for side, sx, arm_ph in (('Left', -1.0, phase + math.pi), ('Right', 1.0, phase)):
            M_sh = chain_mat(arm, f'{side}Shoulder', M_sp2, euler_xyz=(0.0, 0.0, 0.0))
            sa = math.sin(arm_ph)
            ca = math.cos(arm_ph)
            if is_run:
                hand_tgt = Vector((sx * 0.245, 0.18 + 0.24 * sa, 1.04 + 0.12 * max(0.0, sa) - 0.04 * ca))
                pole = Vector((sx * 0.45, -0.85, -0.15))
            else:
                hand_tgt = Vector((sx * 0.255, 0.03 + 0.22 * sa, 0.905 + 0.035 * abs(sa)))
                pole = Vector((sx * 0.35, -0.85, 0.0))
            q_up, q_lo, M_lo = solve_two_bone_ik(arm, f'{side}Arm', f'{side}ForeArm', f'{side}Hand', M_sh, hand_tgt, pole)
            arm.pose.bones[f'{side}Arm'].rotation_quaternion = q_up
            arm.pose.bones[f'{side}ForeArm'].rotation_quaternion = q_lo
            hand_dir = Vector((-sx * 0.06, 0.26 + 0.20 * sa, -0.94)) if is_run else Vector((-sx * 0.06, 0.12 + 0.10 * sa, -1.0))
            palm_in = Vector((-sx * 0.96, -0.10, -0.22)) if is_run else Vector((-sx * 0.94, -0.30, 0.0))
            q_h, _ = aim_bone_local(arm, f'{side}Hand', M_lo, hand_dir, palm_in)
            arm.pose.bones[f'{side}Hand'].rotation_quaternion = q_h
            if is_run:
                set_finger_curl(arm, side, {'Thumb': 0.30, 'Index': 0.54, 'Middle': 0.60, 'Ring': 0.64, 'Pinky': 0.68})
            else:
                set_finger_curl(arm, side, {'Thumb': 0.15, 'Index': 0.19, 'Middle': 0.24, 'Ring': 0.29, 'Pinky': 0.34})


def bake_action_clip(arm, clip_name, n_frames, fps=30):
    act = bpy.data.actions.new(name=clip_name)
    if not arm.animation_data:
        arm.animation_data_create()
    arm.animation_data.action = act

    # Force slot on Blender 5.x layered Actions if needed
    if hasattr(act, "slots") and len(act.slots) == 0:
        try:
            slot = act.slots.new(id_type='OBJECT', name=arm.name)
            arm.animation_data.action_slot = slot
        except Exception:
            pass

    prev_quats = {}
    key_bones = [
        'Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head',
        'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand',
        'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand',
        'LeftUpLeg', 'LeftLeg', 'LeftFoot',
        'RightUpLeg', 'RightLeg', 'RightFoot',
    ]
    for side in ('Left', 'Right'):
        for f_name in ('Thumb', 'Index', 'Middle', 'Ring', 'Pinky'):
            for seg in ('1', '2', '3'):
                key_bones.append(f"{side}Hand{f_name}{seg}")

    for frame in range(n_frames + 1):
        bpy.context.scene.frame_set(frame)
        phase = 2.0 * math.pi * (frame / n_frames)
        solve_walker_pose(arm, lambda a: pose_walker_frame(a, clip_name, phase), prev_quats)
        for bn in key_bones:
            pb = arm.pose.bones.get(bn)
            if not pb:
                continue
            pb.keyframe_insert(data_path='rotation_quaternion', frame=frame)
            if bn == 'Hips':
                pb.keyframe_insert(data_path='location', frame=frame)

    # Set linear/smooth interpolation & push onto dedicated NLA track
    track = arm.animation_data.nla_tracks.new()
    track.name = clip_name
    strip = track.strips.new(clip_name, 0, act)
    strip.action_frame_start = 0
    strip.action_frame_end = n_frames
    arm.animation_data.action = None
    return act


def build_walker_glb():
    print("\n=== BUILDING CHARACTER_HUMAN.GLB (IDLE / WALK / RUN) ===")
    arm = build_clean_motorsport_rig()
    bpy.context.scene.render.fps = 30

    bake_action_clip(arm, "Idle", n_frames=90, fps=30)   # 3.0s
    bake_action_clip(arm, "Walk", n_frames=30, fps=30)   # 1.0s
    bake_action_clip(arm, "Run", n_frames=22, fps=30)    # 0.733s

    # Reset to frame 0 clean Idle stance before export
    bpy.context.scene.frame_set(0)
    pose_walker_frame(arm, 'Idle', 0.0)
    bpy.context.view_layer.update()

    bpy.ops.export_scene.gltf(
        filepath=OUT_WALKER,
        export_format='GLB',
        export_yup=True,
        export_apply=False,
        export_tangents=True,
        export_materials='EXPORT',
        export_animations=True,
        export_animation_mode='NLA_TRACKS',
        export_nla_strips=True,
        export_draco_mesh_compression_enable=False
    )
    print(f"Exported {OUT_WALKER} cleanly!")

    # Render front & rear hero views of standing driver
    prev_dir = r"C:\Users\adith\.gemini\antigravity\brain\5f507e82-6982-47ab-b104-7a11ef51e78f\scratch\wave22_m5"
    os.makedirs(prev_dir, exist_ok=True)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = 16
    sc.render.resolution_x = 768
    sc.render.resolution_y = 960
    if sc.world is None:
        sc.world = bpy.data.worlds.new("W")
    sc.world.use_nodes = True
    sc.world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.35, 0.42, 0.50, 1.0)
    sc.world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.85
    ld = bpy.data.lights.new("Sun", type='SUN')
    ld.energy = 3.2
    sun = bpy.data.objects.new("Sun", ld)
    sc.collection.objects.link(sun)
    sun.rotation_euler = (math.radians(52), math.radians(-18), math.radians(32))
    cd = bpy.data.cameras.new("Cam")
    cd.lens = 50.0
    cam = bpy.data.objects.new("Cam", cd)
    sc.collection.objects.link(cam)
    sc.camera = cam

    cam.location = (0.85, 2.75, 1.35)
    cam.rotation_euler = (Vector((0.0, 0.0, 1.00)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
    sc.render.filepath = os.path.join(prev_dir, "blender_walker_front.png")
    bpy.ops.render.render(write_still=True)

    cam.location = (-0.85, -2.65, 1.45)
    cam.rotation_euler = (Vector((0.0, 0.0, 1.05)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
    sc.render.filepath = os.path.join(prev_dir, "blender_walker_back.png")
    bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------------------
# 6. EXPORT B: SKINNED IK-READY DRIVER_SEATED.GLB (FULL 67-BONE ARMATURE!)
# ---------------------------------------------------------------------------

def pose_driver_seated(arm):
    """Poses full 67-bone Armature cleanly inside Ferrari 458 cockpit:
    Steering wheel at (-0.346, 0.3457, 0.7989), grips at (-0.505, 0.365, 0.804) & (-0.187, 0.365, 0.802).
    """
    for pb in arm.pose.bones:
        pb.rotation_mode = 'QUATERNION'
        pb.rotation_quaternion = Quaternion((1, 0, 0, 0))
        pb.location = Vector((0, 0, 0))

    # Seat pocket: Hips center at X=-0.346, Y=-0.075, Z=0.320 (deep in Ferrari leather seat pocket)
    rest_hips = arm.data.bones['Hips'].head_local
    target_hips = Vector((-0.346, -0.075, 0.320))
    hips_delta_arm = target_hips - rest_hips
    hips_local_mat = arm.data.bones['Hips'].matrix_local.to_3x3()
    hips_loc_delta = hips_local_mat.inverted() @ hips_delta_arm

    # Recline pelvis/spine naturally against backrest (-Y), keeping head level looking forward (+Y)
    M_hips = chain_mat(arm, 'Hips', Matrix.Identity(4),
                       euler_xyz=(-0.22, 0.0, 0.0),
                       loc_delta=tuple(hips_loc_delta))
    M_sp = chain_mat(arm, 'Spine', M_hips, euler_xyz=(-0.08, 0.0, 0.0))
    M_sp1 = chain_mat(arm, 'Spine1', M_sp, euler_xyz=(0.04, 0.0, 0.0))
    M_sp2 = chain_mat(arm, 'Spine2', M_sp1, euler_xyz=(0.06, 0.0, 0.0))
    M_nk = chain_mat(arm, 'Neck', M_sp2, euler_xyz=(0.10, 0.0, 0.0))
    chain_mat(arm, 'Head', M_nk, euler_xyz=(0.08, 0.0, 0.0))

    # Legs planted into cockpit footwell (carpet floor minZ=0.214, heels >= 0.235)
    leg_targets = [
        ('Left', Vector((-0.445, 0.775, 0.295)), Vector((-0.52, 0.35, 1.0))),   # dead pedal / clutch rest
        ('Right', Vector((-0.255, 0.815, 0.285)), Vector((-0.18, 0.35, 1.0))),  # throttle pedal
    ]
    for side, ankle_tgt, knee_pole in leg_targets:
        q_up, q_lo, M_lo = solve_two_bone_ik(arm, f'{side}UpLeg', f'{side}Leg', f'{side}Foot', M_hips, ankle_tgt, knee_pole)
        arm.pose.bones[f'{side}UpLeg'].rotation_quaternion = q_up
        arm.pose.bones[f'{side}Leg'].rotation_quaternion = q_lo
        q_f, _ = aim_bone_local(arm, f'{side}Foot', M_lo, Vector((0.0, 0.55, 0.84)), Vector((0.0, -0.84, 0.55)))
        arm.pose.bones[f'{side}Foot'].rotation_quaternion = q_f

    # Arms wrapping snugly around EXACT apex_gt_master.glb steering_leather rim center:
    # 9-o'clock BL=(-0.4996, 0.3710, 0.7962), 3-o'clock BL=(-0.1925, 0.3706, 0.7952), rim_R=0.1535m, tube_r~0.017m.
    # Hand->Middle1 MCP length is ~0.100m, so place wrist joint ~0.090m behind & slightly outside/below tube center!
    # Shift wrist slightly outward (+1.6cm), back (-0.7cm) & lower (-1.4cm) so fingertips hug
    # the outer steering_leather rim cleanly with ZERO overlap onto carbon spokes/buttons!
    arm_targets = [
        ('Left',  -1.0, Vector((-0.552, 0.276, 0.764)), Vector((-0.70, -0.18, -0.60))),
        ('Right',  1.0, Vector((-0.140, 0.276, 0.763)), Vector(( 0.01, -0.18, -0.60))),
    ]
    for side, sx, wrist_tgt, elbow_pole in arm_targets:
        M_sh = chain_mat(arm, f'{side}Shoulder', M_sp2, euler_xyz=(0.0, 0.0, 0.0))
        q_up, q_lo, M_lo = solve_two_bone_ik(arm, f'{side}Arm', f'{side}ForeArm', f'{side}Hand', M_sh, wrist_tgt, elbow_pole)
        arm.pose.bones[f'{side}Arm'].rotation_quaternion = q_up
        arm.pose.bones[f'{side}ForeArm'].rotation_quaternion = q_lo
        # Aim +Y (fingers) forward along wheel edge, +Z (PALM!) strictly INWARD toward steering hub (-sx * X)!
        finger_dir = Vector((-sx * 0.16, 0.95, 0.25)).normalized()
        palm_inward = Vector((-sx * 0.94, -0.22, -0.24)).normalized()
        q_h, _ = aim_bone_local(arm, f'{side}Hand', M_lo, finger_dir, palm_inward)
        arm.pose.bones[f'{side}Hand'].rotation_quaternion = q_h
        # Natural C-wrap hugging the 3.4cm rim cylinder cleanly!
        set_finger_curl(arm, side, {'Thumb': 0.30, 'Index': 0.62, 'Middle': 0.68, 'Ring': 0.72, 'Pinky': 0.68})


def build_driver_seated_glb():
    print("\n=== BUILDING SKINNED IK-READY DRIVER_SEATED.GLB (67 BONES INTACT) ===")
    arm = build_clean_motorsport_rig()

    if arm.animation_data:
        arm.animation_data_clear()

    pose_driver_seated(arm)
    bpy.context.view_layer.update()

    # Bake seated posture as the clean REST/BIND POSE while keeping ALL 67 bones + skin weights intact!
    # This ensures driver_seated.glb loads ALREADY seated on frame 0 in Three.js even without AnimationMixer,
    # while runtime JS can drive 2-bone LeftArm->LeftForeArm->LeftHand & RightArm->RightForeArm->RightHand IK!
    deps = bpy.context.evaluated_depsgraph_get()
    for obj in bpy.data.objects:
        if obj.type == 'MESH' and obj.parent == arm:
            ev = obj.evaluated_get(deps)
            ev_mesh = ev.to_mesh()
            if len(ev_mesh.vertices) == len(obj.data.vertices):
                coords = [0.0] * (len(ev_mesh.vertices) * 3)
                ev_mesh.vertices.foreach_get('co', coords)
                obj.data.vertices.foreach_set('co', coords)
                obj.data.update()
            ev.to_mesh_clear()

    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='POSE')
    bpy.ops.pose.armature_apply(selected=False)
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.context.view_layer.update()

    # Print exact world bone & head coordinates for verification and JS contract reporting
    print("  Skeleton bone count:", len(arm.data.bones))
    for bn in ['Hips', 'Spine', 'Spine2', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'RightUpLeg', 'RightLeg', 'RightFoot']:
        pb = arm.pose.bones[bn]
        p = arm.matrix_world @ pb.head
        print(f"    {bn:15s} rest_head_BL={[round(v,4) for v in p]}")

    visor_obj = bpy.data.objects.get('Wolf3D_Visor')
    if visor_obj:
        vp = [visor_obj.matrix_world @ v.co for v in visor_obj.data.vertices]
        cv = sum(vp, Vector((0, 0, 0))) / len(vp)
        print(f"    Seated Visor BL={[round(v,4) for v in cv]} -> Three.js={[round(cv.x,4), round(cv.z,4), round(-cv.y,4)]}")

    bpy.ops.export_scene.gltf(
        filepath=OUT_DRIVER,
        export_format='GLB',
        export_yup=True,
        export_apply=False,
        export_tangents=True,
        export_materials='EXPORT',
        export_animations=False,
        export_def_bones=False,
        export_draco_mesh_compression_enable=False
    )
    print(f"Exported {OUT_DRIVER} cleanly!")

    # Render fast Cycles close-up checks against real apex_gt_master.glb steering wheel!
    prev_dir = r"C:\Users\adith\.gemini\antigravity\brain\5f507e82-6982-47ab-b104-7a11ef51e78f\scratch\wave22_m5"
    os.makedirs(prev_dir, exist_ok=True)
    existing = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT_DIR, "assets", "models", "apex_gt_master.glb"))
    for o in list(bpy.data.objects):
        if o not in existing and not any(k in o.name.lower() for k in ("steer",)):
            bpy.data.objects.remove(o, do_unlink=True)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = 16
    sc.render.resolution_x = 960
    sc.render.resolution_y = 640
    if sc.world is None:
        sc.world = bpy.data.worlds.new("W")
    sc.world.use_nodes = True
    sc.world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.38, 0.44, 0.52, 1.0)
    sc.world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.9
    ld = bpy.data.lights.new("Sun", type='SUN')
    ld.energy = 3.5
    sun = bpy.data.objects.new("Sun", ld)
    sc.collection.objects.link(sun)
    sun.rotation_euler = (math.radians(52), math.radians(-18), math.radians(32))
    cd = bpy.data.cameras.new("Cam")
    cd.lens = 35.0
    cam = bpy.data.objects.new("Cam", cd)
    sc.collection.objects.link(cam)
    sc.camera = cam

    # 1. Cockpit eye view of hands gripping actual steering_leather wheel
    cam.location = (-0.346, -0.06, 0.98)
    cam.rotation_euler = (Vector((-0.346, 0.36, 0.80)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
    sc.render.filepath = os.path.join(prev_dir, "blender_cockpit_hands.png")
    bpy.ops.render.render(write_still=True)

    # 2. Front-left 3/4 view of hands on wheel
    cam.location = (-0.72, 0.06, 1.02)
    cam.rotation_euler = (Vector((-0.38, 0.35, 0.79)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
    sc.render.filepath = os.path.join(prev_dir, "blender_hands_angle.png")
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    build_walker_glb()
    build_driver_seated_glb()
