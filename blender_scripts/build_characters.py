import os
import math
import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix, Euler, Quaternion
from mathutils.bvhtree import BVHTree

ROOT_DIR = r"c:\Users\adith\OneDrive\Desktop\mayur\3D works\Car"
SRC_RPM = os.path.join(ROOT_DIR, "readyplayer.me.glb")
OUT_WALKER = os.path.join(ROOT_DIR, "Character_Human.glb")
OUT_DRIVER = os.path.join(ROOT_DIR, "driver_seated.glb")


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


def paint_jacket_material(obj):
    """Paints bespoke Carbon-Slate Motorsport Paddock Bomber Jacket with Rosso Corsa piping & chest crest."""
    W = 1024
    res = rasterize_3d_to_uv(obj, size=W)
    pos, nrm, valid = res
    x, y, z = pos[:, :, 0], pos[:, :, 1], pos[:, :, 2]

    # Fine isotropic twill weave in UV pixel grid (for normal + subtle tone breakup)
    jj, ii = np.mgrid[0:W, 0:W]
    weave_h = 0.5 * np.sin((ii + jj) * 0.85) + 0.5 * np.sin((ii - jj) * 0.85)

    # Base ballistic Carbon-Slate nylon (#1b1f28 linear/sRGB balanced)
    col = np.zeros((W, W, 3), dtype=np.float32)
    col[:, :, 0] = 0.042 + 0.005 * weave_h
    col[:, :, 1] = 0.048 + 0.005 * weave_h
    col[:, :, 2] = 0.064 + 0.007 * weave_h
    rough = np.full((W, W), 0.60, dtype=np.float32)
    metal_mask = np.zeros((W, W), dtype=np.float32)

    # Ribbed matte charcoal knit zones: collar (z > 1.532), bomber waist hem (z < 1.048), sleeve cuffs (|x| > 0.39)
    rib_collar = smoothstep(1.528, 1.540, z)
    rib_hem = 1.0 - smoothstep(1.042, 1.055, z)
    rib_cuff = smoothstep(0.382, 0.396, np.abs(x))
    rib_mask = np.clip(np.maximum(rib_collar, np.maximum(rib_hem, rib_cuff)), 0.0, 1.0)
    rib_stripe = 0.5 + 0.5 * np.sin(np.where(rib_cuff > 0.5, x * 480.0, np.arctan2(y, x) * 90.0))
    rib_col = np.stack([
        0.018 + 0.006 * rib_stripe,
        0.020 + 0.006 * rib_stripe,
        0.026 + 0.008 * rib_stripe,
    ], axis=-1)
    col = col * (1.0 - rib_mask[:, :, None]) + rib_col * rib_mask[:, :, None]
    rough = rough * (1.0 - rib_mask) + 0.84 * rib_mask

    # Shoulder & sleeve Rosso Corsa (#c9151d) + slim pearl-white motorsport racing stripes
    # Clean continuous upper shoulder & sleeve ridge using smooth 3D sleeve centerline curve
    is_sleeve_or_shoulder = (np.abs(x) > 0.085) & (rib_cuff < 0.35)
    sleeve_ridge_z = np.where(np.abs(x) < 0.18, 1.50, 1.50 - 0.98 * (np.abs(x) - 0.18))
    on_top_ridge = (np.abs(y - 0.005) < 0.016) & (z > sleeve_ridge_z - 0.035) & is_sleeve_or_shoulder
    shoulder_stripe = on_top_ridge.astype(np.float32)
    white_edge = ((np.abs(np.abs(y - 0.005) - 0.017) < 0.0035) & (z > sleeve_ridge_z - 0.035) & is_sleeve_or_shoulder).astype(np.float32)

    # Sleek back yoke bar only (keep chest clean without jarring red blocks across V-opening)
    back_yoke = ((np.abs(z - 1.445) < 0.012) & (y < -0.055) & (np.abs(x) < 0.145)).astype(np.float32)

    red_mask = np.clip(np.maximum(shoulder_stripe, back_yoke), 0.0, 1.0)
    rosso_rgb = np.array([0.48, 0.014, 0.016], dtype=np.float32)
    pearl_rgb = np.array([0.78, 0.78, 0.80], dtype=np.float32)

    col = col * (1.0 - red_mask[:, :, None]) + rosso_rgb * red_mask[:, :, None]
    col = col * (1.0 - white_edge[:, :, None]) + pearl_rgb * white_edge[:, :, None]
    rough = rough * (1.0 - red_mask) + 0.38 * red_mask

    # Clean sleek open-collar Motorsport Bomber over matte black technical inner tee (no tuxedo zipper overlap or twin badges!)
    inner_chest = ((np.abs(x) < 0.078) & (y > 0.052) & (z > 1.18) & (z < 1.54)).astype(np.float32)
    col = col * (1.0 - 0.50 * inner_chest[:, :, None]) + np.array([0.014, 0.016, 0.020], dtype=np.float32) * (0.50 * inner_chest[:, :, None])

    # Crisp subtle horizontal Rosso chest-pocket accent seam inside outer lapels (no asymmetric zipper or mirrored yellow squares)
    chest_piping = ((np.abs(z - 1.385) < 0.004) & (y > 0.062) & (np.abs(x) > 0.068) & (np.abs(x) < 0.145)).astype(np.float32)
    col = col * (1.0 - chest_piping[:, :, None]) + np.array([0.48, 0.014, 0.016], dtype=np.float32) * chest_piping[:, :, None]

    # Subtle diagonal racing seam piping across torso
    seam = np.exp(-((np.abs(x) - (0.08 + 0.06 * np.clip(z - 1.15, 0, 0.4))) / 0.0025) ** 2) * (rib_mask < 0.5) * (np.abs(y) > 0.03)
    col = col * (1.0 - 0.5 * seam[:, :, None]) + np.array([0.015, 0.016, 0.020], dtype=np.float32) * (0.5 * seam[:, :, None])

    # Tangent normal map from micro weave + rib height
    h_map = 0.04 * weave_h + 0.08 * rib_mask * rib_stripe
    dx = np.roll(h_map, -1, axis=1) - np.roll(h_map, 1, axis=1)
    dy = np.roll(h_map, -1, axis=0) - np.roll(h_map, 1, axis=0)
    nrm_rgb = np.stack([0.5 - dx * 1.2, 0.5 - dy * 1.2, np.ones_like(dx)], axis=-1)
    nrm_rgb = np.clip(nrm_rgb, 0.0, 1.0)

    col = dilate_uv_mask(col, valid, passes=6)
    rough_rgb = dilate_uv_mask(np.repeat(rough[:, :, None], 3, axis=2), valid, passes=6)
    nrm_rgb = dilate_uv_mask(nrm_rgb, valid, passes=6)

    img_col = make_packed_image("Tex_Jacket_Diff", col, is_srgb=True)
    img_rgh = make_packed_image("Tex_Jacket_Rough", rough_rgb, is_srgb=False)
    img_nrm = make_packed_image("Tex_Jacket_Norm", nrm_rgb, is_srgb=False)
    return build_textured_pbr_mat("Mat_Motorsport_Jacket", img_col, img_rgh, img_nrm, metallic=0.04, norm_strength=0.35)


def paint_trousers_material(obj):
    """Paints obsidian technical racing trousers with Rosso Corsa side seam stripe."""
    W = 512
    pos, nrm, valid = rasterize_3d_to_uv(obj, size=W)
    x, y, z = pos[:, :, 0], pos[:, :, 1], pos[:, :, 2]
    jj, ii = np.mgrid[0:W, 0:W]
    twill = 0.5 * np.sin((ii + jj) * 0.9)

    col = np.zeros((W, W, 3), dtype=np.float32)
    col[:, :, 0] = 0.025 + 0.003 * twill
    col[:, :, 1] = 0.027 + 0.003 * twill
    col[:, :, 2] = 0.034 + 0.004 * twill

    # Outer leg ONLY slim 6mm Rosso Corsa side-seam pinstripe (avoid inner leg!)
    outward_nrm = nrm[:, :, 0] * np.sign(x)
    side_stripe = ((outward_nrm > 0.76) & (np.abs(x) > 0.115) & (np.abs(y + 0.005) < 0.0055) & (z < 1.03)).astype(np.float32)
    col = col * (1.0 - side_stripe[:, :, None]) + np.array([0.46, 0.015, 0.018], dtype=np.float32) * side_stripe[:, :, None]

    # Knee flex articulation shading
    knee_pad = ((np.abs(z - 0.56) < 0.055) & (y > 0.01)).astype(np.float32)
    col = col * (1.0 - 0.25 * knee_pad[:, :, None]) + np.array([0.018, 0.020, 0.026], dtype=np.float32) * (0.25 * knee_pad[:, :, None])

    rough = np.full((W, W), 0.72, dtype=np.float32) - 0.24 * side_stripe
    h_map = 0.035 * twill + 0.04 * knee_pad * np.sin(z * 260.0)
    dx = np.roll(h_map, -1, axis=1) - np.roll(h_map, 1, axis=1)
    dy = np.roll(h_map, -1, axis=0) - np.roll(h_map, 1, axis=0)
    nrm_rgb = np.clip(np.stack([0.5 - dx, 0.5 - dy, np.ones_like(dx)], axis=-1), 0.0, 1.0)

    col = dilate_uv_mask(col, valid, passes=5)
    rough_rgb = dilate_uv_mask(np.repeat(rough[:, :, None], 3, axis=2), valid, passes=5)
    nrm_rgb = dilate_uv_mask(nrm_rgb, valid, passes=5)

    return build_textured_pbr_mat(
        "Mat_Racing_Trousers",
        make_packed_image("Tex_Pants_Diff", col, is_srgb=True),
        make_packed_image("Tex_Pants_Rough", rough_rgb, is_srgb=False),
        make_packed_image("Tex_Pants_Norm", nrm_rgb, is_srgb=False),
        metallic=0.02, norm_strength=0.28
    )


def paint_boots_material(obj):
    """Paints sleek black Nomex/leather racing boots with Rosso heel stripe & matte sole."""
    W = 512
    pos, nrm, valid = rasterize_3d_to_uv(obj, size=W)
    x, y, z = pos[:, :, 0], pos[:, :, 1], pos[:, :, 2]

    col = np.full((W, W, 3), 0.024, dtype=np.float32)
    col[:, :, 2] = 0.030
    sole = (z < 0.022).astype(np.float32)
    heel_red = ((z > 0.055) & (z < 0.095) & (y < -0.015)).astype(np.float32)
    toe_cap = ((y > 0.14) & (z > 0.022)).astype(np.float32)

    col = col * (1.0 - sole[:, :, None]) + np.array([0.012, 0.012, 0.014], dtype=np.float32) * sole[:, :, None]
    col = col * (1.0 - heel_red[:, :, None]) + np.array([0.50, 0.015, 0.016], dtype=np.float32) * heel_red[:, :, None]
    col = col * (1.0 - 0.35 * toe_cap[:, :, None])

    rough = np.full((W, W), 0.48, dtype=np.float32) + 0.38 * sole
    col = dilate_uv_mask(col, valid, passes=5)
    rough_rgb = dilate_uv_mask(np.repeat(rough[:, :, None], 3, axis=2), valid, passes=5)
    return build_textured_pbr_mat(
        "Mat_Racing_Boots",
        make_packed_image("Tex_Boots_Diff", col, is_srgb=True),
        make_packed_image("Tex_Boots_Rough", rough_rgb, is_srgb=False),
        metallic=0.05
    )


def paint_body_gloves_material(obj):
    """Paints black Nomex fireproof driving gloves + Rosso wrist strap on hands/wrists, dark socks on ankles."""
    W = 512
    pos, nrm, valid = rasterize_3d_to_uv(obj, size=W)
    x, y, z = pos[:, :, 0], pos[:, :, 1], pos[:, :, 2]
    jj, ii = np.mgrid[0:W, 0:W]
    perf = 0.5 + 0.5 * np.sin(ii * 1.4) * np.sin(jj * 1.4)

    # Hands & wrists (z > 0.50) vs ankles (z <= 0.50)
    is_hand = (z > 0.50).astype(np.float32)
    cuff_band = ((z > 1.050) & (z < 1.060)).astype(np.float32)

    col = np.zeros((W, W, 3), dtype=np.float32)
    col[:, :, 0] = 0.020 + 0.004 * perf
    col[:, :, 1] = 0.022 + 0.004 * perf
    col[:, :, 2] = 0.026 + 0.005 * perf
    # Subtle slim Rosso cuff piping on Nomex gloves
    col = col * (1.0 - cuff_band[:, :, None]) + np.array([0.38, 0.015, 0.016], dtype=np.float32) * cuff_band[:, :, None]
    # Dark sock ankles
    sock = 1.0 - is_hand
    col = col * (1.0 - sock[:, :, None]) + np.array([0.020, 0.022, 0.028], dtype=np.float32) * sock[:, :, None]

    rough = np.full((W, W), 0.74, dtype=np.float32) - 0.25 * cuff_band
    col = dilate_uv_mask(col, valid, passes=5)
    rough_rgb = dilate_uv_mask(np.repeat(rough[:, :, None], 3, axis=2), valid, passes=5)
    return build_textured_pbr_mat(
        "Mat_Nomex_Gloves",
        make_packed_image("Tex_Gloves_Diff", col, is_srgb=True),
        make_packed_image("Tex_Gloves_Rough", rough_rgb, is_srgb=False),
        metallic=0.02
    )


def paint_hair_material():
    """Creates natural soft matte-satin dark espresso-brown hair material (zero plastic glare/corduroy)."""
    W = 512
    jj, ii = np.mgrid[0:W, 0:W]
    u = ii / float(W)
    v = jj / float(W)
    # Multi-frequency organic strand clusters without uniform periodic stripes
    strand = (
        0.45 * np.sin(u * 210.0 + 3.2 * np.sin(v * 11.0 + u * 5.0))
        + 0.35 * np.sin(u * 430.0 + 1.8 * np.cos(v * 23.0))
        + 0.20 * np.sin(u * 780.0 + v * 37.0)
    )
    macro = 0.5 + 0.5 * np.sin(u * 29.0 + 2.0 * np.cos(v * 17.0))
    col = np.zeros((W, W, 3), dtype=np.float32)
    col[:, :, 0] = 0.036 + 0.010 * strand + 0.008 * macro
    col[:, :, 1] = 0.022 + 0.006 * strand + 0.005 * macro
    col[:, :, 2] = 0.015 + 0.004 * strand + 0.003 * macro
    rough = np.clip(0.76 - 0.08 * strand, 0.65, 0.88)
    rough_rgb = np.repeat(rough[:, :, None], 3, axis=2)

    dx = np.roll(strand, -1, axis=1) - np.roll(strand, 1, axis=1)
    dy = np.roll(strand, -1, axis=0) - np.roll(strand, 1, axis=0)
    nrm_rgb = np.clip(np.stack([0.5 - dx * 0.09, 0.5 - dy * 0.04, np.ones_like(dx)], axis=-1), 0.0, 1.0)

    return build_textured_pbr_mat(
        "Mat_Hair_Espresso",
        make_packed_image("Tex_Hair_Diff", col, is_srgb=True),
        make_packed_image("Tex_Hair_Rough", rough_rgb, is_srgb=False),
        make_packed_image("Tex_Hair_Norm", nrm_rgb, is_srgb=False),
        metallic=0.0, norm_strength=0.18
    )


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


def build_seamless_hair(arm_obj, head_obj):
    """Creates a 100% seamless, smooth sculpted short-cropped hairstyle over Wolf3D_Head (zero mullet/neck flaps, zero crown split)."""
    deps = bpy.context.evaluated_depsgraph_get()
    head_bvh = BVHTree.FromObject(head_obj, deps)

    # Character faces +Y: back of skull is -Y (~-0.086), brow is +Y (~+0.115), top crown is Z~1.833
    skull_center = Vector((0.0, 0.005, 1.732))

    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=5, radius=0.145)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()

    def hairline_z_min(x, y):
        ax = abs(x)
        # Forehead / face opening (+Y)
        if y > 0.025:
            base_front = 1.758 - 0.015 * min(1.0, (ax / 0.062) ** 2)
            sideburn_dip = 0.042 * max(0.0, min(1.0, (ax - 0.058) / 0.018)) * max(0.0, 1.0 - abs(y - 0.030) / 0.022)
            brow_guard = 0.060 * max(0.0, (y - 0.078) / 0.028)
            return base_front - sideburn_dip + brow_guard
        t_back = max(0.0, min(1.0, (-y - 0.012) / 0.050))
        back_z = 1.694 - 0.022 * t_back + 0.024 * min(1.0, (ax / 0.072) ** 1.5)
        # Smooth arch kissing top of ear helix at Z=1.724 without biting into temple
        ear_mask = max(0.0, min(1.0, (ax - 0.058) / 0.014)) * max(0.0, 1.0 - abs(y + 0.004) / 0.030)
        z_ear = 1.690 + 0.034 * ear_mask
        return max(1.672, back_z, z_ear)

    vert_d = {}
    vert_pt = {}

    for v in bm.verts:
        p_probe = skull_center + v.co
        # Reject lower neck probes before projecting so no vertex ever snaps to neck/cheek!
        if p_probe.z < 1.645:
            vert_d[v.index] = -0.01
            vert_pt[v.index] = p_probe
            continue
        loc, norm, idx, dist = head_bvh.find_nearest(p_probe)
        if loc is None or loc.z < 1.660:
            vert_d[v.index] = -0.01
            vert_pt[v.index] = p_probe
            continue

        # Clamp out ear-cartilage protrusion so hair smoothly clears the ear shell without jagged spikes
        if abs(loc.x) > 0.072 and -0.032 < loc.y < 0.026 and loc.z < 1.742:
            loc = Vector((math.copysign(0.072, loc.x), loc.y, loc.z))
            norm = (loc - skull_center).normalized()

        x, y, z = loc.x, loc.y, loc.z
        z_min = hairline_z_min(x, y)
        margin = z - z_min
        if y > 0.088 and z < 1.770:
            margin = min(margin, -0.008)
        if abs(x) > 0.064 and -0.028 < y < 0.024 and z < 1.712:
            margin = min(margin, -0.005)

        if margin <= 0.0:
            d = -0.0020
        else:
            fade = min(1.0, margin / 0.024)
            fade = fade * fade * (3.0 - 2.0 * fade)
            top_full = max(0.0, min(1.0, (z - 1.720) / 0.080))
            top_full = top_full * top_full * (3.0 - 2.0 * top_full)
            part_bump = 0.0025 * math.exp(-((x - 0.028) / 0.050) ** 2) * top_full
            fringe_lift = 0.0035 * max(0.0, min(1.0, (y - 0.045) / 0.045)) * top_full
            d = 0.0040 * fade + 0.0135 * fade * top_full + part_bump + fringe_lift

        rad_dir = (loc - skull_center).normalized()
        out_dir = (norm * 0.40 + rad_dir * 0.60).normalized()
        vert_d[v.index] = d
        vert_pt[v.index] = loc + out_dir * d

    del_faces = [f for f in bm.faces if not any(vert_d[v.index] > -0.0008 for v in f.verts)]
    for v in bm.verts:
        v.co = vert_pt[v.index]

    if del_faces:
        bmesh.ops.delete(bm, geom=del_faces, context='FACES')
    loose_v = [v for v in bm.verts if not v.link_faces]
    if loose_v:
        bmesh.ops.delete(bm, geom=loose_v, context='VERTS')

    # Keep ONLY the main connected crown hair island (eliminates any stray cheek/ear specks!)
    islands = get_islands_bm(bm)
    if len(islands) > 1:
        islands.sort(key=lambda item: len(item[0]), reverse=True)
        stray_faces = []
        for comp, _, _, _ in islands[1:]:
            stray_faces.extend(comp)
        if stray_faces:
            bmesh.ops.delete(bm, geom=stray_faces, context='FACES')
        loose_v = [v for v in bm.verts if not v.link_faces]
        if loose_v:
            bmesh.ops.delete(bm, geom=loose_v, context='VERTS')

    # Smooth ALL non-boundary verts generously for silky rounded cranial contour (zero boxy facets!)
    interior_vs = [v for v in bm.verts if not v.is_boundary]
    bmesh.ops.smooth_vert(bm, verts=interior_vs, factor=0.50, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    bmesh.ops.smooth_vert(bm, verts=interior_vs, factor=0.45, use_axis_x=True, use_axis_y=True, use_axis_z=True)

    # Remove tiny degenerate faces before UV assignment so MikkTSpace tangents are 100% unit length
    deg_faces = [f for f in bm.faces if f.calc_area() < 1e-8]
    if deg_faces:
        bmesh.ops.delete(bm, geom=deg_faces, context='FACES')

    # Smooth seamless stereographic UV projected from inside neck base (0,0,-0.12):
    # ZERO pole on crown, ZERO atan2 wrap seam, 100% strictly positive UV area on every hair face!
    uv_layer = bm.loops.layers.uv.new("UVMap")
    uv_origin = Vector((0.0, 0.0, -0.12))
    for f in bm.faces:
        for l in f.loops:
            d = l.vert.co - skull_center - uv_origin
            inv_r = 0.44 / max(1e-4, d.length)
            l[uv_layer].uv = (0.5 + d.x * inv_r, 0.5 + d.y * inv_r)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new("Wolf3D_Hair_Mesh")
    bm.to_mesh(me)
    bm.free()

    hair_obj = bpy.data.objects.new("Wolf3D_Hair", me)
    bpy.context.scene.collection.objects.link(hair_obj)
    hair_obj.parent = arm_obj
    hair_obj.data.materials.append(paint_hair_material())
    for p in hair_obj.data.polygons:
        p.use_smooth = True

    vg = hair_obj.vertex_groups.new(name="Head")
    vg.add([v.index for v in hair_obj.data.vertices], 1.0, 'REPLACE')
    mod = hair_obj.modifiers.new("Armature", 'ARMATURE')
    mod.object = arm_obj
    return hair_obj


def build_aviator_sunglasses(arm_obj, head_obj):
    """Builds sleek motorsport titanium aviator sunglasses fitted cleanly to eyes & nose bridge."""
    deps = bpy.context.evaluated_depsgraph_get()
    head_bvh = BVHTree.FromObject(head_obj, deps)

    # Locate exact nose bridge forward surface at Z=1.728, X=0 (facing +Y)
    loc_nose, _, _, _ = head_bvh.find_nearest(Vector((0.0, 0.16, 1.726)))
    nose_y = loc_nose.y if loc_nose else 0.115
    lens_y = max(nose_y + 0.003, 0.116)
    eye_z = 1.722

    mat_frame = bpy.data.materials.new("Mat_Titanium_Frame")
    mat_frame.use_nodes = True
    bsdf_f = mat_frame.node_tree.nodes.get("Principled BSDF")
    bsdf_f.inputs["Base Color"].default_value = (0.12, 0.13, 0.15, 1.0)
    bsdf_f.inputs["Metallic"].default_value = 0.92
    bsdf_f.inputs["Roughness"].default_value = 0.22

    mat_lens = bpy.data.materials.new("Mat_Aviator_Lens")
    mat_lens.use_nodes = True
    bsdf_l = mat_lens.node_tree.nodes.get("Principled BSDF")
    bsdf_l.inputs["Base Color"].default_value = (0.04, 0.06, 0.09, 1.0)
    bsdf_l.inputs["Metallic"].default_value = 0.35
    bsdf_l.inputs["Roughness"].default_value = 0.05
    if "Coat Weight" in bsdf_l.inputs:
        bsdf_l.inputs["Coat Weight"].default_value = 1.0
        bsdf_l.inputs["Coat Roughness"].default_value = 0.02
    bsdf_l.inputs["Alpha"].default_value = 0.88

    me = bpy.data.meshes.new("Wolf3D_Sunglasses_Mesh")
    obj = bpy.data.objects.new("Wolf3D_Sunglasses", me)
    bpy.context.scene.collection.objects.link(obj)
    obj.data.materials.append(mat_frame)  # slot 0
    obj.data.materials.append(mat_lens)   # slot 1

    bm = bmesh.new()

    def add_tube(pts, rad=0.0018, segs=8, mat_idx=0):
        rings = []
        for i, p in enumerate(pts):
            if i == 0:
                tang = (pts[1] - pts[0]).normalized()
            elif i == len(pts) - 1:
                tang = (pts[-1] - pts[-2]).normalized()
            else:
                tang = (pts[i + 1] - pts[i - 1]).normalized()
            up = Vector((0, 0, 1)) if abs(tang.z) < 0.9 else Vector((1, 0, 0))
            n1 = tang.cross(up).normalized()
            n2 = tang.cross(n1).normalized()
            ring = []
            for s in range(segs):
                a = 2.0 * math.pi * s / segs
                ring.append(bm.verts.new(p + (n1 * math.cos(a) + n2 * math.sin(a)) * rad))
            rings.append(ring)
        for i in range(len(rings) - 1):
            for s in range(segs):
                sn = (s + 1) % segs
                f = bm.faces.new((rings[i][s], rings[i][sn], rings[i + 1][sn], rings[i + 1][s]))
                f.material_index = mat_idx

    # Sculpted curved lens + rim for left (-X) and right (+X) eye
    for sign in (-1.0, 1.0):
        cx = sign * 0.0325
        ring_pts = []
        n_rim = 24
        for k in range(n_rim + 1):
            a = 2.0 * math.pi * k / n_rim
            # Teardrop aviator contour: slightly wider outward, drops inward/down cleanly
            dx = 0.0235 * math.cos(a)
            dz = 0.0175 * math.sin(a) - 0.003 * max(0.0, -math.sin(a)) * (1.0 - 0.4 * sign * math.cos(a))
            px = cx + dx
            pz = eye_z + dz
            # Wrap lens curvature cleanly around face
            py = lens_y - 0.85 * ((px - sign * 0.018) ** 2) - 0.15 * abs(dz)
            ring_pts.append(Vector((px, py, pz)))
        add_tube(ring_pts, rad=0.0017, segs=8, mat_idx=0)

        # Lens fill fan (slot 1 = dark iridium lens)
        c_y = lens_y - 0.85 * ((cx - sign * 0.018) ** 2) + 0.001
        c_v = bm.verts.new(Vector((cx, c_y, eye_z)))
        rim_vs = [bm.verts.new(p) for p in ring_pts[:-1]]
        for k in range(n_rim):
            f = bm.faces.new((c_v, rim_vs[k], rim_vs[(k + 1) % n_rim]))
            f.material_index = 1

        # Temple arms wrapping back above ear
        hx = cx + sign * 0.023
        hy = lens_y - 0.005
        arm_pts = [
            Vector((hx, hy, eye_z + 0.007)),
            Vector((sign * 0.068, hy - 0.022, eye_z + 0.008)),
            Vector((sign * 0.081, 0.020, eye_z + 0.009)),
            Vector((sign * 0.082, -0.022, eye_z + 0.002)),
            Vector((sign * 0.079, -0.042, eye_z - 0.014)),
        ]
        add_tube(arm_pts, rad=0.0016, segs=8, mat_idx=0)

    # Double bridge & brow bar
    add_tube([
        Vector((-0.013, lens_y + 0.001, eye_z + 0.015)),
        Vector((0.0, lens_y + 0.004, eye_z + 0.016)),
        Vector((0.013, lens_y + 0.001, eye_z + 0.015)),
    ], rad=0.0015, segs=8, mat_idx=0)
    add_tube([
        Vector((-0.011, lens_y + 0.001, eye_z + 0.004)),
        Vector((0.0, lens_y + 0.0045, eye_z + 0.005)),
        Vector((0.011, lens_y + 0.001, eye_z + 0.004)),
    ], rad=0.0014, segs=8, mat_idx=0)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()

    obj.parent = arm_obj
    for p in obj.data.polygons:
        p.use_smooth = True

    vg = obj.vertex_groups.new(name="Head")
    vg.add([v.index for v in obj.data.vertices], 1.0, 'REPLACE')
    mod = obj.modifiers.new("Armature", 'ARMATURE')
    mod.object = arm_obj
    return obj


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
    """Curls fingers naturally (positive/negative bend checked against local bone Z/X)."""
    # After 180° flip, Left is -X, Right is +X; finger rest +Y curls inward toward palm via positive X-rot or negative X-rot?
    # Better: measure palm inward direction dynamically or use clean small bend (tested via LeftHand axis!)
    # Note from inspect: LeftHand X=[0.26, 0.94, -0.22] before flip -> after flip X=[-0.26, -0.94, -0.22] (still pointing forward/inward along palm!),
    # Y (finger direction) = down-out; curling fingers inward bends around local Z/X!
    for f_name, ang in amount_dict.items():
        for seg in ('1', '2', '3'):
            bn = f"{side}Hand{f_name}{seg}"
            pb = arm_obj.pose.bones.get(bn)
            if pb:
                pb.rotation_mode = 'QUATERNION'
                # ReadyPlayerMe fingers curl around local Z (Thumb) or local X (fingers)
                if f_name == 'Thumb':
                    s = -1.0 if side == 'Left' else 1.0
                    pb.rotation_quaternion = Euler((ang * 0.4, 0.0, s * ang * 0.55), 'XYZ').to_quaternion()
                else:
                    pb.rotation_quaternion = Euler((ang, 0.0, 0.0), 'XYZ').to_quaternion()


# ---------------------------------------------------------------------------
# 4. BASE CHARACTER BUILDER (Shared for Walker + Seated Driver)
# ---------------------------------------------------------------------------

def build_clean_motorsport_rig():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=SRC_RPM)
    bpy.context.view_layer.update()

    keep_meshes = {
        'EyeLeft', 'EyeRight', 'Wolf3D_Head', 'Wolf3D_Teeth',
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

    # Build seamless continuous cropped hair + sleek aviator sunglasses
    head_obj = bpy.data.objects['Wolf3D_Head']
    build_seamless_hair(arm, head_obj)
    build_aviator_sunglasses(arm, head_obj)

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
            q_h, _ = aim_bone_local(arm, f'{side}Hand', M_lo, Vector((-sx * 0.15, 0.05, -1.0)), Vector((sx, 0, 0)))
            arm.pose.bones[f'{side}Hand'].rotation_quaternion = q_h
            set_finger_curl(arm, side, {'Thumb': 0.25, 'Index': 0.28, 'Middle': 0.34, 'Ring': 0.40, 'Pinky': 0.46})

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
            q_h, _ = aim_bone_local(arm, f'{side}Hand', M_lo, Vector((-sx * 0.15, 0.35 if is_run else 0.1, -1.0)), Vector((sx, 0, 0)))
            arm.pose.bones[f'{side}Hand'].rotation_quaternion = q_h
            curl = 0.65 if is_run else 0.35
            set_finger_curl(arm, side, {'Thumb': curl * 0.7, 'Index': curl, 'Middle': curl, 'Ring': curl + 0.06, 'Pinky': curl + 0.1})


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

    # Arms wrapping snugly around 9 & 3 o'clock steering wheel rim grips cleanly!
    arm_targets = [
        ('Left', -1.0, Vector((-0.526, 0.312, 0.788)), Vector((-0.62, -0.25, -0.85))),
        ('Right', 1.0, Vector((-0.168, 0.312, 0.786)), Vector((-0.07, -0.25, -0.85))),
    ]
    for side, sx, wrist_tgt, elbow_pole in arm_targets:
        M_sh = chain_mat(arm, f'{side}Shoulder', M_sp2, euler_xyz=(0.0, 0.0, 0.0))
        q_up, q_lo, M_lo = solve_two_bone_ik(arm, f'{side}Arm', f'{side}ForeArm', f'{side}Hand', M_sh, wrist_tgt, elbow_pole)
        arm.pose.bones[f'{side}Arm'].rotation_quaternion = q_up
        arm.pose.bones[f'{side}ForeArm'].rotation_quaternion = q_lo
        q_h, _ = aim_bone_local(arm, f'{side}Hand', M_lo, Vector((-sx * 0.14, 0.90, 0.42)), Vector((-sx * 0.96, 0.0, 0.22)))
        arm.pose.bones[f'{side}Hand'].rotation_quaternion = q_h
        set_finger_curl(arm, side, {'Thumb': 0.85, 'Index': 1.15, 'Middle': 1.25, 'Ring': 1.25, 'Pinky': 1.15})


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

    eye_l = bpy.data.objects.get('EyeLeft')
    if eye_l:
        el_pts = [eye_l.matrix_world @ v.co for v in eye_l.data.vertices]
        c_el = sum(el_pts, Vector((0, 0, 0))) / len(el_pts)
        print(f"    Seated EyeLeft BL={[round(v,4) for v in c_el]} -> Three.js={[round(c_el.x,4), round(c_el.z,4), round(-c_el.y,4)]}")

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


if __name__ == "__main__":
    build_walker_glb()
    build_driver_seated_glb()
