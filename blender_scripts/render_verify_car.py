import bpy
import math
import os
from mathutils import Vector

OUT_DIR = r"C:\Users\adith\.gemini\antigravity\brain\aafb9e44-5e31-4279-9d39-285ada2cd97e\scratch"
ROOT = r"c:\Users\adith\OneDrive\Desktop\mayur\3D works\Car"


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def setup_studio_render(samples=16, res_x=960, res_y=600):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'AgX - Medium High Contrast'

    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    bg = nt.nodes.new('ShaderNodeBackground')
    bg.inputs['Color'].default_value = (0.18, 0.20, 0.24, 1.0)
    bg.inputs['Strength'].default_value = 1.4
    out = nt.nodes.new('ShaderNodeOutputWorld')
    nt.links.new(bg.outputs['Background'], out.inputs['Surface'])

    def add_area(name, loc, target, energy, size, color=(1, 1, 1)):
        ld = bpy.data.lights.new(name=name, type='AREA')
        ld.energy = energy
        ld.size = size
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        bpy.context.scene.collection.objects.link(lo)
        lo.location = loc
        direction = Vector(target) - Vector(loc)
        lo.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
        return lo

    add_area("Key", (4.5, 4.0, 5.5), (0, 0, 0.6), 900, 4.0, (1.0, 0.97, 0.92))
    add_area("Fill", (-4.5, 2.5, 3.0), (0, 0, 0.6), 450, 5.0, (0.85, 0.92, 1.0))
    add_area("Rim", (0.0, -5.0, 4.0), (0, -0.5, 0.8), 650, 3.5, (1.0, 0.98, 0.95))
    add_area("BayTop", (0.0, -1.2, 3.2), (0, -1.2, 0.6), 220, 1.5, (1.0, 1.0, 1.0))


def aim_camera(cam_obj, loc, target, lens=42):
    cam_obj.data.lens = lens
    cam_obj.location = Vector(loc)
    direction = Vector(target) - Vector(loc)
    cam_obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()


def inspect_master():
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, "assets", "models", "apex_gt_master.glb"))
    total_tris = 0
    print("=== APEX_GT_MASTER SUMMARY ===")
    for obj in sorted(bpy.data.objects, key=lambda o: o.name):
        if obj.type == 'MESH':
            tris = sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)
            total_tris += tris
            par = obj.parent.name if obj.parent else "None"
            mats = [m.name for m in obj.data.materials if m]
            print(f"  {obj.name:24s} | parent={par:16s} | tris={tris:7d} | mats={mats}")
        else:
            par = obj.parent.name if obj.parent else "None"
            print(f"  [{obj.type:5s}] {obj.name:16s} | parent={par:16s} | loc={[round(x,4) for x in obj.location]}")
    print(f"MASTER TOTAL TRIS: {total_tris}")

    # Add ground shadow catcher
    bpy.ops.mesh.primitive_plane_add(size=24, location=(0, 0, 0.0))
    gnd = bpy.context.active_object
    gnd_mat = bpy.data.materials.new("GroundMat")
    gnd_mat.use_nodes = True
    bsdf = gnd_mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (0.08, 0.09, 0.11, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.65
    gnd.data.materials.append(gnd_mat)

    # Pivot decklid & fronthood open using exact runtime pivot coordinates (Blender Z-up)
    # Three.js engineHoodPivot (0, 0.95, 0.46) => Blender (0, -0.46, 0.95), rot.x = -0.68
    # Three.js frontHoodPivot (0, 0.81, -0.86) => Blender (0, 0.86, 0.81), rot.x = +0.58
    main_obj = bpy.data.objects.get("main")
    eng_pivot = bpy.data.objects.new("test_eng_pivot", None)
    bpy.context.scene.collection.objects.link(eng_pivot)
    eng_pivot.location = (0.0, -0.46, 0.95)
    for nm in ['decklid_body', 'decklid_grills', 'decklid_dark', 'decklid_chrome', 'decklid_liner']:
        o = bpy.data.objects.get(nm)
        if o:
            mw = o.matrix_world.copy()
            o.parent = eng_pivot
            o.matrix_world = mw

    frk_pivot = bpy.data.objects.new("test_frk_pivot", None)
    bpy.context.scene.collection.objects.link(frk_pivot)
    frk_pivot.location = (0.0, 0.86, 0.81)
    for nm in ['fronthood_body', 'fronthood_dark', 'fronthood_liner']:
        o = bpy.data.objects.get(nm)
        if o:
            mw = o.matrix_world.copy()
            o.parent = frk_pivot
            o.matrix_world = mw

    eng_pivot.rotation_euler = (-0.68, 0.0, 0.0)
    frk_pivot.rotation_euler = (0.58, 0.0, 0.0)

    setup_studio_render(samples=16, res_x=960, res_y=600)
    cam_data = bpy.data.cameras.new("Cam")
    cam = bpy.data.objects.new("Cam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam

    # 1. Open bays 3/4 rear-side view showing BOTH open decklid & open frunk cleanly inside frame
    aim_camera(cam, (4.35, -2.35, 2.35), (0.0, 0.05, 0.88), lens=28)
    bpy.context.scene.render.filepath = os.path.join(OUT_DIR, "verify_car_open_bays.png")
    bpy.ops.render.render(write_still=True)

    # 2. Bay closeup looking into rear engine bay
    aim_camera(cam, (0.95, -2.15, 1.90), (0.0, -1.10, 0.60), lens=34)
    bpy.context.scene.render.filepath = os.path.join(OUT_DIR, "verify_car_bay_closeup.png")
    bpy.ops.render.render(write_still=True)

    # 3. Wheel FL caliper & rotor closeup
    aim_camera(cam, (-2.15, 0.55, 0.52), (-0.80, 1.155, 0.358), lens=55)
    bpy.context.scene.render.filepath = os.path.join(OUT_DIR, "verify_car_caliper.png")
    bpy.ops.render.render(write_still=True)

    # 4. Cockpit colors & steering wheel closeup
    eng_pivot.rotation_euler = (0.0, 0.0, 0.0)
    frk_pivot.rotation_euler = (0.0, 0.0, 0.0)
    glass = bpy.data.objects.get("glass")
    if glass:
        glass.hide_render = True
    aim_camera(cam, (-1.25, -0.35, 1.45), (-0.20, 0.25, 0.62), lens=35)
    bpy.context.scene.render.filepath = os.path.join(OUT_DIR, "verify_car_cockpit.png")
    bpy.ops.render.render(write_still=True)


def inspect_ai():
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, "assets", "models", "ferrari_ai_base.glb"))
    total_tris = 0
    print("=== FERRARI_AI_BASE SUMMARY ===")
    for obj in sorted(bpy.data.objects, key=lambda o: o.name):
        if obj.type == 'MESH':
            tris = sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)
            total_tris += tris
            par = obj.parent.name if obj.parent else "None"
            print(f"  {obj.name:24s} | parent={par:16s} | tris={tris:7d}")
    print(f"AI BASE TOTAL TRIS: {total_tris}")

    setup_studio_render(samples=16, res_x=860, res_y=540)
    cam_data = bpy.data.cameras.new("Cam")
    cam = bpy.data.objects.new("Cam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    aim_camera(cam, (-3.4, 3.5, 1.75), (0.0, 0.0, 0.65), lens=42)
    bpy.context.scene.render.filepath = os.path.join(OUT_DIR, "verify_car_ai.png")
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    inspect_master()
    inspect_ai()
