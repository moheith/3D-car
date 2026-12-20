import os
import math
import bpy
import bmesh
from mathutils import Vector, Matrix

ROOT_DIR = r"c:\Users\adith\OneDrive\Desktop\mayur\3D works\Car"
SRC_GLB = os.path.join(ROOT_DIR, "blender_scripts", "sources", "ferrari.glb")
OUT_MASTER = os.path.join(ROOT_DIR, "assets", "models", "apex_gt_master.glb")
OUT_AI = os.path.join(ROOT_DIR, "assets", "models", "ferrari_ai_base.glb")


def make_pbr_mat(name, base_color, roughness=0.5, metallic=0.0, alpha=1.0,
                 emission=None, emission_strength=0.0, coat_weight=0.0, coat_roughness=0.05,
                 double_sided=True):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = not double_sided
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base_color[:3], 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Alpha"].default_value = alpha
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat_weight
        bsdf.inputs["Coat Roughness"].default_value = coat_roughness
    if "Transmission Weight" in bsdf.inputs:
        bsdf.inputs["Transmission Weight"].default_value = 0.0
    if emission is not None and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (*emission[:3], 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if alpha < 0.999:
        mat.blend_method = 'BLEND'
    return mat


def get_islands(obj):
    mw = obj.matrix_world
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    visited = set()
    islands = []
    for f in bm.faces:
        if f.index in visited:
            continue
        stack = [f]
        visited.add(f.index)
        comp_faces = []
        verts = set()
        while stack:
            cur = stack.pop()
            comp_faces.append(cur.index)
            for v in cur.verts:
                verts.add(v)
                for lf in v.link_faces:
                    if lf.index not in visited:
                        visited.add(lf.index)
                        stack.append(lf)
        pts = [mw @ v.co for v in verts]
        mn = [min(p[i] for p in pts) for i in range(3)]
        mx = [max(p[i] for p in pts) for i in range(3)]
        ct = [(mn[i] + mx[i]) * 0.5 for i in range(3)]
        islands.append((comp_faces, mn, mx, ct))
    bm.free()
    return islands


def separate_by_island_pred(obj_name, new_name, pred):
    obj = bpy.data.objects.get(obj_name)
    if not obj:
        return None
    islands = get_islands(obj)
    sel_faces = set()
    for f_idxs, mn, mx, ct in islands:
        if pred(len(f_idxs), mn, mx, ct):
            sel_faces.update(f_idxs)
    if not sel_faces:
        print(f"WARNING: {new_name} selected 0 faces from {obj_name}")
        return None
    print(f"Separating {len(sel_faces)} faces from '{obj_name}' -> '{new_name}'")
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode='EDIT')
    bm = bmesh.from_edit_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    for f in bm.faces:
        f.select = (f.index in sel_faces)
    bmesh.update_edit_mesh(obj.data)
    bpy.ops.mesh.separate(type='SELECTED')
    bpy.ops.object.mode_set(mode='OBJECT')
    for o in bpy.context.selected_objects:
        if o != obj:
            o.name = new_name
            o.data.name = new_name + "_Mesh"
            return o
    return None


def create_curved_panel_liner(name, parent_obj, mat, x_bounds, y_bounds, z_fn, thickness=0.014):
    """Creates a clean carbon-fiber structural liner or bay frame mesh under parent_obj."""
    me = bpy.data.meshes.new(name + "_Mesh")
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    mw_parent_inv = parent_obj.matrix_world.inverted()

    bm = bmesh.new()
    nx, ny = 8, 10
    x0, x1 = x_bounds
    y0, y1 = y_bounds
    grid = []
    for iy in range(ny + 1):
        ty = iy / ny
        y = y0 + (y1 - y0) * ty
        row = []
        for ix in range(nx + 1):
            tx = ix / nx
            x = x0 + (x1 - x0) * tx
            z = z_fn(x, y, tx, ty)
            local_p = mw_parent_inv @ Vector((x, y, z))
            row.append(bm.verts.new(local_p))
        grid.append(row)

    for iy in range(ny):
        for ix in range(nx):
            # Cut out center window / recess on rear decklid liner so V8 or cooling ribs show cleanly
            cx = (ix + 0.5) / nx
            cy = (iy + 0.5) / ny
            if name == "decklid_liner" and (0.24 < cx < 0.76 and 0.18 < cy < 0.78):
                continue
            bm.faces.new((grid[iy][ix], grid[iy][ix + 1], grid[iy + 1][ix + 1], grid[iy + 1][ix]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()

    obj.parent = parent_obj
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    mod = obj.modifiers.new("Solidify", 'SOLIDIFY')
    mod.thickness = thickness
    mod.offset = -1.0
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier="Solidify")
    for p in obj.data.polygons:
        p.use_smooth = True
    return obj


def create_engine_bay_frame(parent_obj, mat_carbon):
    """Creates a clean carbon-fiber mid-engine bay perimeter rim & firewall lip."""
    me = bpy.data.meshes.new("engine_bay_frame_Mesh")
    obj = bpy.data.objects.new("engine_bay_frame", me)
    bpy.context.scene.collection.objects.link(obj)
    mw_inv = parent_obj.matrix_world.inverted()

    bm = bmesh.new()

    def add_bar(p_min, p_max):
        corners = [
            Vector((p_min[0], p_min[1], p_min[2])),
            Vector((p_max[0], p_min[1], p_min[2])),
            Vector((p_max[0], p_max[1], p_min[2])),
            Vector((p_min[0], p_max[1], p_min[2])),
            Vector((p_min[0], p_min[1], p_max[2])),
            Vector((p_max[0], p_min[1], p_max[2])),
            Vector((p_max[0], p_max[1], p_max[2])),
            Vector((p_min[0], p_max[1], p_max[2])),
        ]
        vs = [bm.verts.new(mw_inv @ c) for c in corners]
        faces = [
            (0, 3, 2, 1), (4, 5, 6, 7),
            (0, 1, 5, 4), (1, 2, 6, 5),
            (2, 3, 7, 6), (3, 0, 4, 7),
        ]
        for f in faces:
            bm.faces.new([vs[i] for i in f])

    # Left and right carbon perimeter rails along engine bay edge
    add_bar((-0.63, -1.84, 0.85), (-0.54, -0.58, 0.93))
    add_bar((0.54, -1.84, 0.85), (0.63, -0.58, 0.93))
    # Rear crossbeam behind V8 turbos
    add_bar((-0.63, -1.90, 0.82), (0.63, -1.82, 0.91))
    # Forward cabin bulkhead top carbon lip (right behind seats)
    add_bar((-0.63, -0.60, 0.88), (0.63, -0.52, 0.96))
    # Lower bay tray floor & tucked inner carbon wheelhouse walls (clearing rear tires completely!)
    add_bar((-0.49, -1.86, 0.30), (0.49, -0.56, 0.34))
    add_bar((-0.51, -1.86, 0.34), (-0.47, -0.56, 0.85))
    add_bar((0.47, -1.86, 0.34), (0.51, -0.56, 0.85))
    # Upper step bridges sealing inner walls to outer bay rails (X = ±0.47..±0.63 at Z=0.83..0.88)
    add_bar((-0.61, -1.84, 0.82), (-0.47, -0.56, 0.86))
    add_bar((0.47, -1.84, 0.82), (0.61, -0.56, 0.86))
    # Front bulkhead wall sealing behind cabin seats (Z=0.34..0.90) & rear crosswall sealing bumper cavity
    add_bar((-0.56, -0.57, 0.34), (0.56, -0.53, 0.90))
    add_bar((-0.51, -1.86, 0.34), (0.51, -1.80, 0.85))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()

    obj.parent = parent_obj
    obj.data.materials.append(mat_carbon)
    bev = obj.modifiers.new("Bevel", 'BEVEL')
    bev.width = 0.008
    bev.segments = 2
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier="Bevel")
    for p in obj.data.polygons:
        p.use_smooth = True
    return obj


def create_frunk_bay_tub(parent_obj, mat_carbon):
    """Creates a clean molded carbon-fiber front luggage compartment liner tub."""
    me = bpy.data.meshes.new("frunk_bay_tub_Mesh")
    obj = bpy.data.objects.new("frunk_bay_tub", me)
    bpy.context.scene.collection.objects.link(obj)
    mw_inv = parent_obj.matrix_world.inverted()

    bm = bmesh.new()

    def add_box(p_min, p_max):
        corners = [
            Vector((p_min[0], p_min[1], p_min[2])),
            Vector((p_max[0], p_min[1], p_min[2])),
            Vector((p_max[0], p_max[1], p_min[2])),
            Vector((p_min[0], p_max[1], p_min[2])),
            Vector((p_min[0], p_min[1], p_max[2])),
            Vector((p_max[0], p_min[1], p_max[2])),
            Vector((p_max[0], p_max[1], p_max[2])),
            Vector((p_min[0], p_max[1], p_max[2])),
        ]
        vs = [bm.verts.new(mw_inv @ c) for c in corners]
        for f in [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]:
            bm.faces.new([vs[i] for i in f])

    # Frunk floor + sloped front nose tub + side carbon trim lips
    add_box((-0.48, 1.05, 0.30), (0.48, 1.88, 0.34))
    add_box((-0.51, 1.05, 0.34), (-0.47, 1.88, 0.62))
    add_box((0.47, 1.05, 0.34), (0.51, 1.88, 0.62))
    add_box((-0.50, 1.02, 0.34), (0.50, 1.06, 0.72))
    add_box((-0.50, 1.86, 0.34), (0.50, 1.91, 0.56))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    obj.parent = parent_obj
    obj.data.materials.append(mat_carbon)
    bev = obj.modifiers.new("Bevel", 'BEVEL')
    bev.width = 0.008
    bev.segments = 2
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier="Bevel")
    for p in obj.data.polygons:
        p.use_smooth = True
    return obj


def create_brembo_caliper(name, wheel_empty, rotor_obj, is_front, is_left, mat_caliper):
    """Sculpts an authentic 6-piston Brembo monobloc brake caliper fitted cleanly around rotor_obj."""
    mw_wheel = wheel_empty.matrix_world
    mw_inv = mw_wheel.inverted()

    # Measure rotor bounds in wheel_empty local space
    rotor_pts = [mw_inv @ (rotor_obj.matrix_world @ v.co) for v in rotor_obj.data.vertices]
    x_min = min(p.x for p in rotor_pts)
    x_max = max(p.x for p in rotor_pts)
    x_ctr = (x_min + x_max) * 0.5
    r_max = max(math.hypot(p.y, p.z) for p in rotor_pts)

    # Outward direction: left wheel outboard is -X, right wheel outboard is +X
    out_sign = -1.0 if is_left else 1.0
    # Keep outboard face safely inside spokes (wheel spokes start ~30mm outboard of rotor center)
    x_in = x_ctr - out_sign * 0.026
    x_out = x_ctr + out_sign * 0.028

    r_in = r_max * 0.63
    r_out = r_max * 1.065

    # Front calipers mounted behind axle (-Y -> theta around pi); rear calipers ahead of axle (+Y -> theta around 0)
    center_angle = math.pi if is_front else 0.0
    half_span = math.radians(31.0 if is_front else 27.0)
    segs = 10

    bm = bmesh.new()
    rings = []
    for i in range(segs + 1):
        t = i / segs
        ang = center_angle - half_span + 2.0 * half_span * t
        # Taper caliper ends slightly for authentic Brembo monobloc silhouette
        taper = 1.0 - 0.14 * ((2.0 * t - 1.0) ** 4)
        ro = r_in + (r_out - r_in) * taper
        ri = r_in
        cy, cz = math.cos(ang), math.sin(ang)

        # Create 4 corners of radial cross section at angle ang (slight outboard bulge in middle)
        bulge = 0.005 * (1.0 - (2.0 * t - 1.0) ** 2)
        xo = x_out + out_sign * bulge
        xi = x_in - out_sign * (0.003 * (1.0 - (2.0 * t - 1.0) ** 2))

        v_in_bot = bm.verts.new((xi, ri * cy, ri * cz))
        v_out_bot = bm.verts.new((xo, ri * cy, ri * cz))
        v_out_top = bm.verts.new((xo, ro * cy, ro * cz))
        v_in_top = bm.verts.new((xi, ro * cy, ro * cz))
        rings.append((v_in_bot, v_out_bot, v_out_top, v_in_top))

    for i in range(segs):
        a = rings[i]
        b = rings[i + 1]
        for k in range(4):
            kn = (k + 1) % 4
            bm.faces.new((a[k], a[kn], b[kn], b[k]))

    # End caps
    bm.faces.new((rings[0][3], rings[0][2], rings[0][1], rings[0][0]))
    bm.faces.new((rings[-1][0], rings[-1][1], rings[-1][2], rings[-1][3]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name + "_Mesh")
    bm.to_mesh(me)
    bm.free()

    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    obj.parent = wheel_empty
    obj.data.materials.append(mat_caliper)

    bev = obj.modifiers.new("Bevel", 'BEVEL')
    bev.width = 0.005
    bev.segments = 2
    bev.limit_method = 'ANGLE'
    bev.angle_limit = math.radians(30)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier="Bevel")
    for p in obj.data.polygons:
        p.use_smooth = True
    return obj


def build_master():
    print("\n=== BUILDING APEX_GT_MASTER.GLB FROM PRISTINE FERRARI.GLB ===")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=SRC_GLB)
    bpy.context.view_layer.update()

    main_empty = bpy.data.objects["main"]

    # 1. Define AAA calibrated PBR materials
    mat_paint = make_pbr_mat("Mat_Car_Rosso_Corsa", (0.58, 0.015, 0.018), roughness=0.14, metallic=0.22, coat_weight=1.0, coat_roughness=0.03)
    mat_carbon = make_pbr_mat("Mat_Carbon_Fiber", (0.045, 0.048, 0.055), roughness=0.26, metallic=0.15, coat_weight=0.6, coat_roughness=0.08)
    mat_alcantara = make_pbr_mat("Mat_Alcantara_Charcoal", (0.035, 0.037, 0.045), roughness=0.88, metallic=0.02)
    mat_int_satin = make_pbr_mat("Mat_Interior_Satin_Dark", (0.065, 0.070, 0.082), roughness=0.68, metallic=0.08)
    mat_leather = make_pbr_mat("Mat_Leather_Saddle_Tan", (0.28, 0.11, 0.045), roughness=0.52, metallic=0.02)
    mat_trim = make_pbr_mat("Mat_Leather_Rosso_Stitch", (0.42, 0.03, 0.03), roughness=0.45, metallic=0.05)
    mat_carpet = make_pbr_mat("Mat_Carpet_Obsidian", (0.025, 0.027, 0.032), roughness=0.92, metallic=0.0)
    mat_glass = make_pbr_mat("Mat_Glass_Tinted", (0.05, 0.07, 0.09), roughness=0.05, metallic=0.15, alpha=0.32)
    mat_chrome = make_pbr_mat("Mat_Chrome", (0.85, 0.88, 0.92), roughness=0.08, metallic=0.96)
    mat_rim = make_pbr_mat("Mat_Rim_Alloy", (0.76, 0.78, 0.82), roughness=0.18, metallic=0.90)
    mat_rotor = make_pbr_mat("Mat_Brake_Rotor", (0.52, 0.54, 0.58), roughness=0.28, metallic=0.92)
    mat_caliper = make_pbr_mat("Mat_Caliper_Red", (0.68, 0.02, 0.02), roughness=0.20, metallic=0.45, coat_weight=0.9, coat_roughness=0.04, double_sided=False)
    mat_tire = make_pbr_mat("Mat_Tire_Rubber", (0.03, 0.032, 0.036), roughness=0.78, metallic=0.02)
    mat_yellow = make_pbr_mat("Mat_Ferrari_Yellow", (0.94, 0.72, 0.01), roughness=0.24, metallic=0.28)
    mat_taillight = make_pbr_mat("Mat_Taillight_Glass", (0.42, 0.006, 0.008), roughness=0.06, metallic=0.10, emission=(0.85, 0.012, 0.010), emission_strength=0.18, coat_weight=1.0, coat_roughness=0.03)
    mat_headlight = make_pbr_mat("Mat_Headlight_LED", (1.0, 0.96, 0.88), roughness=0.10, metallic=0.10, emission=(1.0, 0.96, 0.85), emission_strength=1.2)
    mat_steer_led = make_pbr_mat("Mat_Emissive_Red_LED", (0.95, 0.03, 0.02), roughness=0.15, emission=(1.0, 0.06, 0.03), emission_strength=2.5)
    mat_grill = make_pbr_mat("Mat_Grill_Mesh", (0.025, 0.028, 0.034), roughness=0.55, metallic=0.45)
    mat_plastic = make_pbr_mat("Mat_Plastic_Matte", (0.06, 0.065, 0.075), roughness=0.62, metallic=0.08)
    mat_blue = make_pbr_mat("Mat_Blue_Switch", (0.05, 0.35, 0.85), roughness=0.28, metallic=0.25)

    # 2. Separate Rear Engine Decklid islands cleanly (NO windblocker glass, NO bumper shards, NO taillights!)
    def is_decklid_body(fc, mn, mx, ct):
        if mn[1] >= -2.035 and mx[1] <= -0.565 and mn[0] >= -0.745 and mx[0] <= 0.745 and mn[2] >= 0.875:
            if mn[1] < -2.03 or (mn[1] < -1.80 and (mn[0] < -0.58 or mx[0] > 0.58)):
                return False
            if mx[1] > -0.57 and (mn[0] < -0.74 or mx[0] > 0.74):
                return False
            return True
        return False

    def is_decklid_grills(fc, mn, mx, ct):
        return mn[1] > -1.85 and mx[1] < -1.35 and mn[0] > -0.74 and mx[0] < 0.74 and mn[2] > 0.87

    def is_decklid_dark(fc, mn, mx, ct):
        if mn[1] >= -2.04 and mx[1] <= -0.58 and mn[0] >= -0.745 and mx[0] <= 0.745 and mn[2] >= 0.865:
            if mn[1] < -1.80 and (mn[0] < -0.58 or mx[0] > 0.58):
                return False
            if mn[1] > -0.63 and mx[1] < -0.56 and mn[0] > -0.50 and mx[0] < 0.50:
                return False
            return True
        return False

    def is_decklid_chrome(fc, mn, mx, ct):
        return mn[1] > -1.95 and mx[1] < -1.90 and mn[0] > -0.12 and mx[0] < 0.12 and mn[2] > 0.94

    # 3. Separate Front Frunk Hood islands cleanly (NO cowl panel, NO fender shards, NO suspension struts!)
    def is_fronthood_body(fc, mn, mx, ct):
        if mn[1] >= 0.87 and mx[1] <= 2.16 and mn[0] >= -0.82 and mx[0] <= 0.82 and mn[2] >= 0.54:
            if mx[1] < 1.27 and mn[2] > 0.81:
                return False
            if fc < 20 and mx[1] < 1.30:
                return False
            return True
        return False

    def is_fronthood_dark(fc, mn, mx, ct):
        return mn[1] >= 1.20 and mx[1] <= 2.16 and mn[0] >= -0.62 and mx[0] <= 0.62 and mn[2] >= 0.54

    d_body = separate_by_island_pred('body', 'decklid_body', is_decklid_body)
    d_grills = separate_by_island_pred('grills', 'decklid_grills', is_decklid_grills)
    d_dark = separate_by_island_pred('interior_dark', 'decklid_dark', is_decklid_dark)
    d_chrome = separate_by_island_pred('chrome', 'decklid_chrome', is_decklid_chrome)

    f_body = separate_by_island_pred('body', 'fronthood_body', is_fronthood_body)
    f_dark = separate_by_island_pred('interior_dark', 'fronthood_dark', is_fronthood_dark)

    # Create underside carbon liners for both lids
    d_liner = create_curved_panel_liner(
        "decklid_liner", main_empty, mat_carbon,
        (-0.52, 0.52), (-1.92, -0.72),
        lambda x, y, tx, ty: 0.91 + 0.08 * ty - 0.03 * (x / 0.52) ** 2,
        thickness=0.012
    )
    f_liner = create_curved_panel_liner(
        "fronthood_liner", main_empty, mat_carbon,
        (-0.56, 0.56), (1.12, 1.98),
        lambda x, y, tx, ty: 0.78 - 0.17 * ty - 0.02 * (x / 0.56) ** 2,
        thickness=0.010
    )

    # 4. Remove solid interior rear-deck box polygons blocking the rear engine bay
    # Keep cabin firewall wall at Y >= -0.56 intact; remove blocking engine-deck box in -1.82 < Y < -0.56, |X| < 0.62, Z > 0.35
    for obj_name in ['interior_dark', 'interior_light', 'chrome', 'plastic_gray']:
        obj = bpy.data.objects.get(obj_name)
        if not obj:
            continue
        mw = obj.matrix_world
        bpy.ops.object.select_all(action='DESELECT')
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.mode_set(mode='EDIT')
        bm = bmesh.from_edit_mesh(obj.data)
        to_del = []
        for f in bm.faces:
            c = mw @ f.calc_center_median()
            if obj_name in ('interior_dark', 'interior_light'):
                # Remove blocking decklid box & floor polygons inside engine bay while keeping cabin firewall (Y >= -0.56)
                if -1.82 < c.y < -0.56 and abs(c.x) < 0.62 and c.z > 0.35:
                    to_del.append(f)
                # Also remove horizontal protruding lip in -1.45 < Y < -0.45 inside |X| < 0.58 if Z in [0.35, 0.94] and normal points mostly up/down
                elif -1.45 < c.y <= -0.56 and abs(c.x) < 0.62 and c.z > 0.35:
                    to_del.append(f)
            elif obj_name == 'chrome':
                # Remove low-poly hidden chrome engine box bars inside bay (-1.82 < Y < -0.58, |X| < 0.59, Z < 0.96)
                # while keeping exhaust tips (Y < -2.18) and taillight/emblem chrome
                if -1.82 < c.y < -0.58 and abs(c.x) < 0.59 and 0.45 < c.z < 0.96:
                    to_del.append(f)
            elif obj_name == 'plastic_gray':
                # Remove decklid latch U-bracket protruding inside rear engine bay
                if -1.88 < c.y < -0.58 and abs(c.x) < 0.45 and 0.38 < c.z < 0.92:
                    to_del.append(f)
        print(f"Deleted {len(to_del)} bay-blocking faces from '{obj_name}'")
        if to_del:
            bmesh.ops.delete(bm, geom=to_del, context='FACES')
        bmesh.update_edit_mesh(obj.data)
        bpy.ops.object.mode_set(mode='OBJECT')

    # Add clean carbon-framed mid-engine bay & front frunk tub
    create_engine_bay_frame(main_empty, mat_carbon)
    create_frunk_bay_tub(main_empty, mat_carbon)

    # 5. Rename rear brake lights mesh ('brakes' -> 'lights_brake') so JS never mistakes it for calipers!
    if 'brakes' in bpy.data.objects:
        bpy.data.objects['brakes'].name = 'lights_brake'
        bpy.data.objects['lights_brake'].data.name = 'lights_brake_Mesh'

    # 6. Wheel Corner Cleanup: rename rotors (`rotor_*`), wheels (`rim_spokes_*`), tires (`tire_*`), centre (`centre_yellow_trim_*`), nuts (`nuts_*`),
    #    and sculpt 4 corner Brembo brake calipers (`caliper_*`) parented directly to `wheel_*`!
    wheel_map = [
        ('wheel_fl', 'brake.002', 'wheel.002', 'rim_fl', 'tire.002', 'centre.002', 'nuts.002', 'fl', True, True),
        ('wheel_fr', 'brake.003', 'wheel.003', 'rim_fr', 'tire.003', 'centre.003', 'nuts.003', 'fr', True, False),
        ('wheel_rl', 'brake.001', 'wheel.001', 'rim_rl', 'tire.001', 'centre.001', 'nuts.001', 'rl', False, True),
        ('wheel_rr', 'brake',     'wheel',     'rim_rr', 'tire',     'centre',     'nuts',     'rr', False, False),
    ]
    for w_empty_name, brk_name, whl_name, rim_name, tir_name, ctr_name, nut_name, suffix, is_front, is_left in wheel_map:
        w_empty = bpy.data.objects[w_empty_name]
        rotor_obj = bpy.data.objects[brk_name]
        rotor_obj.name = f"rotor_{suffix}"
        rotor_obj.data.name = f"rotor_{suffix}_Mesh"
        rotor_obj.data.materials.clear()
        rotor_obj.data.materials.append(mat_rotor)

        whl_obj = bpy.data.objects[whl_name]
        whl_obj.name = f"rim_spokes_{suffix}"
        whl_obj.data.name = f"rim_spokes_{suffix}_Mesh"
        whl_obj.data.materials.clear()
        whl_obj.data.materials.append(mat_rim)

        rim_obj = bpy.data.objects[rim_name]
        rim_obj.data.materials.clear()
        rim_obj.data.materials.append(mat_rim)

        tir_obj = bpy.data.objects[tir_name]
        tir_obj.name = f"tire_{suffix}"
        tir_obj.data.name = f"tire_{suffix}_Mesh"
        tir_obj.data.materials.clear()
        tir_obj.data.materials.append(mat_tire)

        ctr_obj = bpy.data.objects[ctr_name]
        ctr_obj.name = f"centre_yellow_trim_{suffix}"
        ctr_obj.data.name = f"centre_yellow_trim_{suffix}_Mesh"
        ctr_obj.data.materials.clear()
        ctr_obj.data.materials.append(mat_yellow)

        nut_obj = bpy.data.objects[nut_name]
        nut_obj.name = f"nuts_{suffix}"
        nut_obj.data.name = f"nuts_{suffix}_Mesh"
        nut_obj.data.materials.clear()
        nut_obj.data.materials.append(mat_chrome)

        create_brembo_caliper(f"caliper_{suffix}", w_empty, rotor_obj, is_front, is_left, mat_caliper)

    # 7. Detach steering_column and blue from steering_wheel so only wheel rim/centre/leds/metal/carbon/trim rotate!
    sw_empty = bpy.data.objects["steering_wheel"]
    for detach_name in ["steering_column", "blue"]:
        obj = bpy.data.objects.get(detach_name)
        if obj and obj.parent != main_empty:
            mw = obj.matrix_world.copy()
            obj.parent = main_empty
            obj.matrix_world = mw
            print(f"Detached '{detach_name}' from '{sw_empty.name}' -> '{main_empty.name}'")

    # 8. Assign clean PBR materials to all remaining named objects
    mat_assignments = {
        'body': mat_paint,
        'decklid_body': mat_paint,
        'fronthood_body': mat_paint,
        'decklid_dark': mat_alcantara,
        'fronthood_dark': mat_alcantara,
        'decklid_grills': mat_grill,
        'decklid_chrome': mat_chrome,
        'glass': mat_glass,
        'carbon fibre': mat_carbon,
        'carbon_fibre_trim': mat_carbon,
        'carpet': mat_carpet,
        'interior_dark': mat_alcantara,
        'interior_light': mat_int_satin,
        'leather': mat_leather,
        'trim': mat_trim,
        'yellow_trim': mat_yellow,
        'chrome': mat_chrome,
        'metal': mat_chrome,
        'grills': mat_grill,
        'plastic_gray': mat_plastic,
        'lights': mat_headlight,
        'leds': mat_headlight,
        'lights_red': mat_taillight,
        'lights_brake': mat_taillight,
        'wipers': mat_tire,
        'blue': mat_blue,
        'steering_carbon': mat_carbon,
        'steering_leather': mat_alcantara,
        'steering_metal': mat_chrome,
        'steering_red_lights': mat_steer_led,
        'steering_trim': mat_trim,
        'steering_centre': mat_yellow,
        'steering_column': mat_alcantara,
    }
    for obj in bpy.data.objects:
        if obj.type != 'MESH':
            continue
        if obj.name in mat_assignments:
            obj.data.materials.clear()
            obj.data.materials.append(mat_assignments[obj.name])
        for poly in obj.data.polygons:
            poly.use_smooth = True
        obj.data.update()

    # Purge unused orphan data blocks
    bpy.ops.outliner.orphans_purge(do_recursive=True)

    # Export apex_gt_master.glb
    bpy.ops.export_scene.gltf(
        filepath=OUT_MASTER,
        export_format='GLB',
        export_yup=True,
        export_apply=False,
        export_materials='EXPORT',
        export_draco_mesh_compression_enable=False
    )
    print(f"Exported {OUT_MASTER} cleanly!")

    # Print summary of master triangle count & hierarchy
    total_tris = sum(sum(max(0, len(p.vertices) - 2) for p in o.data.polygons)
                     for o in bpy.data.objects if o.type == 'MESH')
    print(f"MASTER TOTAL TRIS: {total_tris}")
    print("steering_wheel children:", [c.name for c in sw_empty.children])
    print("wheel_fl children:", [c.name for c in bpy.data.objects['wheel_fl'].children])


def build_ai_lightweight():
    """Creates lightweight <30k tris ferrari_ai_base.glb from apex_gt_master.glb."""
    print("\n=== BUILDING LIGHTWEIGHT FERRARI_AI_BASE.GLB (< 30k TRIS) ===")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=OUT_MASTER)
    bpy.context.view_layer.update()

    # 1. Remove heavy interior/bay/liner objects not needed on AI rival cars
    remove_names = {
        'carpet', 'leather', 'trim', 'blue',
        'carbon fibre', 'carbon_fibre_trim',
        'steering_carbon', 'steering_leather', 'steering_metal',
        'steering_red_lights', 'steering_trim', 'steering_centre', 'steering_column',
        'steering_wheel',
        'decklid_liner', 'fronthood_liner', 'engine_bay_frame', 'frunk_bay_tub',
        'decklid_dark', 'fronthood_dark',
    }
    for name in list(remove_names):
        o = bpy.data.objects.get(name)
        if o:
            bpy.data.objects.remove(o, do_unlink=True)

    # Re-merge decklid_body & fronthood_body into body (AI cars don't open hoods), and simplify materials
    main_empty = bpy.data.objects['main']
    body_obj = bpy.data.objects['body']
    for extra_body in ['decklid_body', 'fronthood_body']:
        eo = bpy.data.objects.get(extra_body)
        if eo:
            bpy.ops.object.select_all(action='DESELECT')
            eo.select_set(True)
            body_obj.select_set(True)
            bpy.context.view_layer.objects.active = body_obj
            bpy.ops.object.join()

    # Merge decklid_grills into grills, decklid_chrome into chrome, lights_brake into lights_red
    for src_n, dst_n in [('decklid_grills', 'grills'), ('decklid_chrome', 'chrome'), ('lights_brake', 'lights_red')]:
        so = bpy.data.objects.get(src_n)
        do = bpy.data.objects.get(dst_n)
        if so and do:
            bpy.ops.object.select_all(action='DESELECT')
            so.select_set(True)
            do.select_set(True)
            bpy.context.view_layer.objects.active = do
            bpy.ops.object.join()

    # Remove interior_dark & interior_light small cockpit parts and simplify to darkened cabin tub?
    # Better: keep a severely decimated interior_dark (seat headrests visible through darkened glass) and remove interior_light
    if 'interior_light' in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects['interior_light'], do_unlink=True)

    # Make glass darker tinted opaque-ish for AI rivals so empty cockpit isn't obvious
    glass_obj = bpy.data.objects.get('glass')
    if glass_obj and glass_obj.data.materials:
        m = glass_obj.data.materials[0]
        bsdf = m.node_tree.nodes.get("Principled BSDF")
        bsdf.inputs["Base Color"].default_value = (0.02, 0.025, 0.035, 1.0)
        bsdf.inputs["Alpha"].default_value = 0.85
        bsdf.inputs["Roughness"].default_value = 0.05
        bsdf.inputs["Metallic"].default_value = 0.35

    # Remove tiny nuts & centre caps on AI cars (baked cleanly visually into rim/hub) or decimate heavily
    for o in list(bpy.data.objects):
        if o.type == 'MESH' and (o.name.startswith('nuts_') or o.name.startswith('centre_yellow_trim_') or o.name in ('wipers', 'plastic_gray', 'yellow_trim', 'metal')):
            bpy.data.objects.remove(o, do_unlink=True)

    # Deduplicate coincident opposite-winding double-sided faces on remaining meshes first!
    # Keep outward-facing face of each coincident pair (Wait: for safety, use remove_doubles + recalc_face_normals?
    # No, remove_doubles with dist=0.0002 welds duplicate vertices, then delete exact duplicate face vertex-sets!)
    for obj in list(bpy.data.objects):
        if obj.type != 'MESH':
            continue
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0003)
        # Remove exact duplicate/opposite faces sharing the exact same vertex set
        seen_fsets = set()
        dup_faces = []
        for f in bm.faces:
            key = frozenset(v.index for v in f.verts)
            if key in seen_fsets:
                dup_faces.append(f)
            else:
                seen_fsets.add(key)
        if dup_faces:
            bmesh.ops.delete(bm, geom=dup_faces, context='FACES')
        bm.to_mesh(obj.data)
        bm.free()

    # Decimate aggressively by category so total triangles < 26,000!
    ratios = {
        'body': 0.24,
        'interior_dark': 0.12,
        'chrome': 0.14,
        'lights_red': 0.15,
        'glass': 0.35,
        'grills': 0.40,
        'leds': 0.30,
        'lights': 0.40,
    }
    for obj in bpy.data.objects:
        if obj.type != 'MESH':
            continue
        tris = sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)
        if obj.name.startswith('rim_spokes_'):
            ratio = 0.22
        elif obj.name.startswith('rim_'):
            ratio = 0.20
        elif obj.name.startswith('rotor_'):
            ratio = 0.16
        elif obj.name.startswith('tire_'):
            ratio = 0.65
        elif obj.name.startswith('caliper_'):
            ratio = 0.50
        else:
            ratio = ratios.get(obj.name, 0.30)

        if tris > 120 and ratio < 0.99:
            mod = obj.modifiers.new("Decimate", 'DECIMATE')
            mod.ratio = ratio
            mod.use_collapse_triangulate = True
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.modifier_apply(modifier="Decimate")
        # Clean degenerate/loose geometry so Blender & glTF exporter validate cleanly
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        deg = [f for f in bm.faces if f.calc_area() < 1e-8 or len(set(v.index for v in f.verts)) < 3]
        if deg:
            bmesh.ops.delete(bm, geom=deg, context='FACES')
        loose_v = [v for v in bm.verts if not v.link_faces]
        if loose_v:
            bmesh.ops.delete(bm, geom=loose_v, context='VERTS')
        bm.to_mesh(obj.data)
        bm.free()
        obj.data.validate(clean_customdata=False)
        for p in obj.data.polygons:
            p.use_smooth = True

    bpy.ops.outliner.orphans_purge(do_recursive=True)
    ai_tris = sum(sum(max(0, len(p.vertices) - 2) for p in o.data.polygons)
                  for o in bpy.data.objects if o.type == 'MESH')
    print(f"AI LIGHTWEIGHT TOTAL TRIS: {ai_tris}")

    bpy.ops.export_scene.gltf(
        filepath=OUT_AI,
        export_format='GLB',
        export_yup=True,
        export_apply=False,
        export_materials='EXPORT',
        export_draco_mesh_compression_enable=False
    )
    print(f"Exported {OUT_AI} cleanly!")


if __name__ == "__main__":
    build_master()
    build_ai_lightweight()
