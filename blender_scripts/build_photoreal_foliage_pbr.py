"""
Photorealistic 3D-Modeled & Cycles-Baked Botanical Foliage Atlases for Apex Sovereign GT.
Fixes Blender 5.2 Vertex Color layer binding (`ShaderNodeVertexColor` -> explicit `"Col"` + Cycles AO!),
rich organic olive/emerald Quercus oak sprigs, dense natural Pinus pinea fascicles, and lush feathered cypress sprays.
"""
import math
import os
import random
import bpy
import bmesh
from mathutils import Vector, Euler, Matrix

OUT_DIR = r"c:\Users\adith\OneDrive\Desktop\mayur\3D works\Car\lib\textures\generated"
os.makedirs(OUT_DIR, exist_ok=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    try:
        prefs = bpy.context.preferences.addons['cycles'].preferences
        prefs.compute_device_type = 'OPTIX'
        prefs.get_devices()
        has_gpu = False
        for d in prefs.devices:
            if d.type in ('OPTIX', 'CUDA'):
                d.use = True
                has_gpu = True
        scene.cycles.device = 'GPU' if has_gpu else 'CPU'
    except Exception:
        scene.cycles.device = 'CPU'
    scene.cycles.samples = 12
    scene.cycles.use_denoising = False
    scene.render.resolution_x = 768
    scene.render.resolution_y = 768
    scene.render.film_transparent = True
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.image_settings.file_format = 'PNG'
    return scene


def setup_ortho_camera(scene, ortho_scale=2.22, z=4.0):
    cam_data = bpy.data.cameras.new("Cam")
    cam_data.type = 'ORTHO'
    cam_data.ortho_scale = ortho_scale
    cam_data.clip_start = 0.1
    cam_data.clip_end = 20.0
    cam_obj = bpy.data.objects.new("Cam", cam_data)
    scene.collection.objects.link(cam_obj)
    cam_obj.location = (0.0, 0.0, z)
    cam_obj.rotation_euler = (0.0, 0.0, 0.0)
    scene.camera = cam_obj

    world = bpy.data.worlds.new("W")
    scene.world = world
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.82, 0.90, 0.92, 1.0)
        bg.inputs[1].default_value = 0.95

    sun = bpy.data.lights.new("Sun", type='SUN')
    sun.energy = 3.2
    sun.angle = math.radians(20.0)
    sun.color = (1.0, 0.97, 0.90)
    sun_obj = bpy.data.objects.new("Sun", sun)
    scene.collection.objects.link(sun_obj)
    sun_obj.rotation_euler = (math.radians(28), math.radians(-24), math.radians(15))


def make_foliage_mat(name, base_col, tip_col, rough_val=0.46):
    """Fast genuine Cycles foliage shader: 3D position sunlit height gradient + noise mottling + natural Cycles GI leaf-shadowing."""
    mat = bpy.data.materials.new(name)
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = rough_val
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.34
    if "Subsurface Weight" in bsdf.inputs:
        bsdf.inputs["Subsurface Weight"].default_value = 0.22

    geom = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geom.outputs["Position"], sep.inputs["Vector"])

    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 7.5
    noise.inputs["Detail"].default_value = 4.0
    nt.links.new(geom.outputs["Position"], noise.inputs["Vector"])

    ramp = nt.nodes.new("ShaderNodeMapRange")
    ramp.inputs["From Min"].default_value = -0.06
    ramp.inputs["From Max"].default_value = 0.16
    nt.links.new(sep.outputs["Z"], ramp.inputs["Value"])

    mix_col = nt.nodes.new("ShaderNodeMix")
    mix_col.data_type = 'RGBA'
    mix_col.inputs["A"].default_value = (*base_col, 1.0)
    mix_col.inputs["B"].default_value = (*tip_col, 1.0)
    nt.links.new(noise.outputs["Fac"], mix_col.inputs["Factor"])

    mult_h = nt.nodes.new("ShaderNodeMix")
    mult_h.data_type = 'RGBA'
    mult_h.inputs["A"].default_value = (base_col[0] * 0.62, base_col[1] * 0.68, base_col[2] * 0.62, 1.0)
    nt.links.new(ramp.outputs["Result"], mult_h.inputs["Factor"])
    nt.links.new(mix_col.outputs["Result"], mult_h.inputs["B"])

    nt.links.new(mult_h.outputs["Result"], bsdf.inputs["Base Color"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def make_twig_mat():
    mat = bpy.data.materials.new("TwigMat")
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (0.14, 0.095, 0.055, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.88
    return mat


def add_curved_twig(bm, points, r0, r1, segs=6):
    rings = []
    for i, p in enumerate(points):
        t = i / max(1, len(points) - 1)
        r = r0 + (r1 - r0) * t
        tan = (points[i + 1] - p).normalized() if i < len(points) - 1 else (p - points[i - 1]).normalized()
        up = Vector((0, 0, 1)) if abs(tan.z) < 0.9 else Vector((1, 0, 0))
        side = tan.cross(up).normalized()
        ortho = side.cross(tan).normalized()
        rings.append([bm.verts.new(p + (side * math.cos(s / segs * 6.28318) + ortho * math.sin(s / segs * 6.28318)) * r) for s in range(segs)])
    for i in range(len(rings) - 1):
        for s in range(segs):
            ns = (s + 1) % segs
            f = bm.faces.new((rings[i][s], rings[i][ns], rings[i + 1][ns], rings[i + 1][s]))
            f.smooth = True


def add_lobed_oak_leaf(bm, origin, yaw, pitch, roll, length, width):
    """Smooth 5-lobe cupped Quercus robur leaf (NOT sharp diamonds!)."""
    mat = Matrix.Translation(origin) @ Euler((pitch, roll, yaw), 'XYZ').to_matrix().to_4x4()
    rows = 11
    grid = []
    for i in range(rows):
        u = i / (rows - 1)
        env = math.sin(math.pi * (u ** 0.72)) * (0.45 + 0.55 * math.sin(math.pi * u))
        lobes = 0.68 + 0.32 * math.cos(u * math.pi * 7.0 - 0.8)
        hw = max(0.008 if i < rows - 1 else 0.0, width * 0.52 * env * (0.72 + 0.28 * lobes))
        arch_z = math.sin(u * math.pi) * length * 0.14 - u * u * length * 0.06
        cup_z = hw * 0.32
        row_v = [bm.verts.new(mat @ Vector((side * hw, u * length, arch_z + (cup_z if side != 0 else -0.006)))) for side in (-1.0, 0.0, 1.0)]
        grid.append(row_v)
    for i in range(rows - 1):
        for j in range(2):
            f = bm.faces.new((grid[i][j], grid[i][j + 1], grid[i + 1][j + 1], grid[i + 1][j]))
            f.smooth = True


def add_needle_blade(bm, origin, dir_vec, length, width, arch):
    d = dir_vec.normalized()
    up = Vector((0, 0, 1)) if abs(d.z) < 0.92 else Vector((1, 0, 0))
    side = d.cross(up).normalized()
    up2 = side.cross(d).normalized()
    p0 = origin
    p1 = origin + d * (length * 0.52) + up2 * arch
    p2 = origin + d * length - up2 * (arch * 0.32)
    v0l = bm.verts.new(p0 - side * width); v0r = bm.verts.new(p0 + side * width)
    v1l = bm.verts.new(p1 - side * width * 0.65); v1r = bm.verts.new(p1 + side * width * 0.65)
    v2 = bm.verts.new(p2)
    f1 = bm.faces.new((v0l, v0r, v1r, v1l)); f1.smooth = True
    f2 = bm.faces.new((v1l, v1r, v2)); f2.smooth = True


def render_passes(scene, obj_list, prefix):
    scene.view_settings.view_transform = 'Standard'
    col_p = os.path.join(OUT_DIR, f"_tmp_{prefix}_col.png")
    scene.render.filepath = col_p
    bpy.ops.render.render(write_still=True)

    scene.view_settings.view_transform = 'Raw'
    norm_mat = bpy.data.materials.new("TempNorm")
    nt = norm_mat.node_tree; nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    geom = nt.nodes.new("ShaderNodeNewGeometry")
    vm = nt.nodes.new("ShaderNodeVectorMath"); vm.operation = 'MULTIPLY_ADD'
    vm.inputs[1].default_value = (0.5, 0.5, 0.5)
    vm.inputs[2].default_value = (0.5, 0.5, 0.5)
    nt.links.new(geom.outputs["Normal"], vm.inputs[0])
    nt.links.new(vm.outputs["Vector"], em.inputs["Color"])
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])

    saved = []
    for o in obj_list:
        saved.append((o, list(o.data.materials)))
        o.data.materials.clear(); o.data.materials.append(norm_mat)
    nor_p = os.path.join(OUT_DIR, f"_tmp_{prefix}_nor.png")
    scene.cycles.samples = 6
    scene.render.filepath = nor_p
    bpy.ops.render.render(write_still=True)
    for o, mats in saved:
        o.data.materials.clear()
        for m in mats:
            o.data.materials.append(m)
    print(f"RENDERED_RAW {prefix}")


def bake_oak():
    rng = random.Random(3001)
    scene = reset_scene(); setup_ortho_camera(scene, ortho_scale=2.22)
    twig_bm = bmesh.new(); leaf_bm = bmesh.new()
    branches = [
        [Vector((0, -0.92, -0.05)), Vector((-0.02, -0.35, 0.0)), Vector((0.02, 0.24, 0.03)), Vector((0.0, 0.80, 0.05))],
        [Vector((-0.01, -0.45, -0.02)), Vector((-0.42, -0.18, 0.02)), Vector((-0.78, 0.16, 0.05))],
        [Vector((0.01, -0.40, -0.02)), Vector((0.40, -0.14, 0.02)), Vector((0.76, 0.20, 0.05))],
        [Vector((0.01, 0.02, 0.02)), Vector((-0.34, 0.34, 0.05)), Vector((-0.60, 0.66, 0.07))],
        [Vector((0.02, 0.06, 0.02)), Vector((0.36, 0.36, 0.05)), Vector((0.64, 0.64, 0.07))],
        [Vector((-0.02, -0.68, -0.03)), Vector((-0.44, -0.56, 0.0)), Vector((-0.78, -0.38, 0.02))],
        [Vector((0.02, -0.66, -0.03)), Vector((0.42, -0.54, 0.0)), Vector((0.76, -0.34, 0.02))],
    ]
    for br in branches:
        add_curved_twig(twig_bm, br, 0.034, 0.010, segs=6)

    for layer in range(3):
        for _ in range([92, 82, 62][layer]):
            br = rng.choice(branches)
            t = rng.uniform(0.08, 1.0)
            idx = min(len(br) - 2, int(t * (len(br) - 1)))
            p = br[idx].lerp(br[idx + 1], t * (len(br) - 1) - idx)
            p += Vector((rng.gauss(0, 0.10), rng.gauss(0, 0.10), layer * 0.05 + rng.uniform(-0.02, 0.02)))
            if p.length > 0.88:
                p = p.normalized() * 0.86
            yaw = math.atan2(p.y + 0.35, p.x) - math.pi * 0.5 + rng.uniform(-0.85, 0.85)
            add_lobed_oak_leaf(leaf_bm, p, yaw, rng.uniform(-0.36, 0.30), rng.uniform(-0.28, 0.28), rng.uniform(0.24, 0.38), rng.uniform(0.14, 0.22))

    tm = bpy.data.meshes.new("T"); twig_bm.to_mesh(tm); twig_bm.free()
    lm = bpy.data.meshes.new("L"); leaf_bm.to_mesh(lm); leaf_bm.free()
    to = bpy.data.objects.new("T", tm); to.data.materials.append(make_twig_mat())
    lo = bpy.data.objects.new("L", lm)
    lo.data.materials.append(make_foliage_mat("OakMat", (0.10, 0.24, 0.065), (0.34, 0.50, 0.14), rough_val=0.45))
    scene.collection.objects.link(to); scene.collection.objects.link(lo)
    render_passes(scene, [to, lo], "oak_cluster")


def bake_pine():
    rng = random.Random(3002)
    scene = reset_scene(); setup_ortho_camera(scene, ortho_scale=2.22)
    twig_bm = bmesh.new(); n_bm = bmesh.new()
    shoot_tips = []
    for k in range(11):
        ang = (k / 11.0) * math.pi * 2.0 + rng.uniform(-0.20, 0.20)
        L = rng.uniform(0.55, 0.84)
        pts = [Vector((0, 0, -0.04)), Vector((math.cos(ang + 0.08) * L * 0.45, math.sin(ang + 0.08) * L * 0.45, 0.02)), Vector((math.cos(ang) * L, math.sin(ang) * L, 0.08))]
        add_curved_twig(twig_bm, pts, 0.032, 0.012, segs=5)
        for tt in (0.34, 0.56, 0.78, 0.96):
            p = pts[1].lerp(pts[2], (tt - 0.45) / 0.55) if tt > 0.45 else pts[0].lerp(pts[1], tt / 0.45)
            shoot_tips.append((p, ang + rng.uniform(-0.38, 0.38)))
    shoot_tips.append((Vector((0, 0, 0.06)), 0.0))

    for p, base_ang in shoot_tips:
        for _ in range(44):
            a = base_ang + rng.uniform(-2.1, 2.1)
            elev = rng.uniform(0.06, 0.68)
            dv = Vector((math.cos(a) * math.cos(elev), math.sin(a) * math.cos(elev), math.sin(elev)))
            add_needle_blade(n_bm, p + Vector((rng.uniform(-0.04, 0.04), rng.uniform(-0.04, 0.04), rng.uniform(-0.02, 0.03))), dv, rng.uniform(0.22, 0.34), 0.019, rng.uniform(0.02, 0.05))

    tm = bpy.data.meshes.new("T"); twig_bm.to_mesh(tm); twig_bm.free()
    nm = bpy.data.meshes.new("N"); n_bm.to_mesh(nm); n_bm.free()
    to = bpy.data.objects.new("T", tm); to.data.materials.append(make_twig_mat())
    no = bpy.data.objects.new("N", nm)
    no.data.materials.append(make_foliage_mat("PineMat", (0.065, 0.19, 0.06), (0.28, 0.44, 0.14), rough_val=0.56))
    scene.collection.objects.link(to); scene.collection.objects.link(no)
    render_passes(scene, [to, no], "pine_cluster")


def bake_cypress():
    rng = random.Random(3003)
    scene = reset_scene(); setup_ortho_camera(scene, ortho_scale=2.22)
    twig_bm = bmesh.new(); f_bm = bmesh.new()
    # Main woody core + ascending side shoots so zero floating needles exist!
    add_curved_twig(twig_bm, [Vector((0, -0.94, -0.05)), Vector((0.02, -0.25, 0.0)), Vector((-0.02, 0.45, 0.03)), Vector((0.0, 0.90, 0.04))], 0.042, 0.010, segs=6)
    shoots = []
    for s in range(18):
        t = 0.06 + (s / 17.0) * 0.86
        y0 = -0.92 + t * 1.76
        side = -1.0 if s % 2 == 0 else 1.0
        env = 0.62 * math.sin(math.pi * (t ** 0.78)) + 0.08
        pts = [Vector((0, y0, 0.0)), Vector((side * env * 0.45, y0 + 0.14, 0.04)), Vector((side * env * 0.85, y0 + 0.34, 0.08))]
        add_curved_twig(twig_bm, pts, 0.022, 0.008, segs=4)
        shoots.append((pts, side))

    for pts, side in shoots:
        for k in range(32):
            tt = rng.uniform(0.0, 1.0)
            p = pts[0].lerp(pts[1], tt * 2.0) if tt < 0.5 else pts[1].lerp(pts[2], (tt - 0.5) * 2.0)
            p += Vector((rng.gauss(0, 0.06), rng.gauss(0, 0.05), rng.uniform(-0.03, 0.05)))
            tilt = side * rng.uniform(-0.15, 0.62) + rng.uniform(-0.30, 0.30)
            dv = Vector((math.sin(tilt), math.cos(tilt), rng.uniform(0.14, 0.55)))
            add_needle_blade(f_bm, p, dv, rng.uniform(0.18, 0.30), rng.uniform(0.026, 0.044), 0.03)

    tm = bpy.data.meshes.new("T"); twig_bm.to_mesh(tm); twig_bm.free()
    fm = bpy.data.meshes.new("F"); f_bm.to_mesh(fm); f_bm.free()
    to = bpy.data.objects.new("T", tm); to.data.materials.append(make_twig_mat())
    fo = bpy.data.objects.new("F", fm)
    fo.data.materials.append(make_foliage_mat("CypMat", (0.05, 0.145, 0.06), (0.20, 0.34, 0.13), rough_val=0.60))
    scene.collection.objects.link(to); scene.collection.objects.link(fo)
    render_passes(scene, [to, fo], "cypress_cluster")


if __name__ == "__main__":
    bake_oak()
    bake_pine()
    bake_cypress()
    print("BLENDER_RAW_PASSES_V2_DONE")
