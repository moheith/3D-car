import os
import bpy
from mathutils import Vector

ROOT = r"c:\Users\adith\OneDrive\Desktop\mayur\3D works\Car"
OUT_DIR = r"C:\Users\adith\.gemini\antigravity\brain\aafb9e44-5e31-4279-9d39-285ada2cd97e"


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def setup_studio(samples=20, res_x=960, res_y=720):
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

    world = bpy.data.worlds.new("Studio")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    bg = nt.nodes.new('ShaderNodeBackground')
    bg.inputs['Color'].default_value = (0.20, 0.22, 0.26, 1.0)
    bg.inputs['Strength'].default_value = 1.5
    out = nt.nodes.new('ShaderNodeOutputWorld')
    nt.links.new(bg.outputs['Background'], out.inputs['Surface'])

    def area(nm, loc, tgt, energy, size, col=(1, 1, 1)):
        ld = bpy.data.lights.new(nm, type='AREA')
        ld.energy = energy
        ld.size = size
        ld.color = col
        lo = bpy.data.objects.new(nm, ld)
        bpy.context.scene.collection.objects.link(lo)
        lo.location = Vector(loc)
        lo.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()

    area("Key", (2.8, 3.2, 3.4), (0, 0, 1.0), 420, 2.5, (1.0, 0.97, 0.94))
    area("Fill", (-3.0, 2.5, 2.2), (0, 0, 1.0), 220, 3.0, (0.85, 0.92, 1.0))
    area("BackRim", (0.2, -3.5, 2.8), (0, 0, 1.2), 480, 2.0, (1.0, 0.98, 0.95))

    bpy.ops.mesh.primitive_plane_add(size=16, location=(0, 0, 0))
    gnd = bpy.context.active_object
    gm = bpy.data.materials.new("Gnd")
    gm.use_nodes = True
    gm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.09, 0.10, 0.12, 1.0)
    gm.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.70
    gnd.data.materials.append(gm)

    cam_d = bpy.data.cameras.new("Cam")
    cam = bpy.data.objects.new("Cam", cam_d)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    return cam


def aim(cam, loc, tgt, lens=45):
    cam.data.lens = lens
    cam.location = Vector(loc)
    cam.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()


def verify_character():
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, "assets", "models", "Character_Human.glb"))
    bpy.context.view_layer.update()

    print("=== CHARACTER_HUMAN SUMMARY ===")
    total_tris = 0
    for o in sorted(bpy.data.objects, key=lambda x: x.name):
        if o.type == 'MESH':
            tris = sum(max(0, len(p.vertices) - 2) for p in o.data.polygons)
            total_tris += tris
            vgs = len(o.vertex_groups)
            print(f"  {o.name:24s} | tris={tris:6d} | vgs={vgs:2d} | mats={[m.name for m in o.data.materials if m]}")
        elif o.type == 'ARMATURE':
            print(f"  [ARMATURE] {o.name} | bones={len(o.data.bones)}")
    print(f"CHARACTER TOTAL TRIS: {total_tris}")
    print("Actions:", [(a.name, round(a.frame_range[0], 1), round(a.frame_range[1], 1)) for a in bpy.data.actions])

    fw = bpy.data.objects.get('Wolf3D_Outfit_Footwear')
    if fw:
        ev = fw.evaluated_get(bpy.context.evaluated_depsgraph_get())
        zs = [(ev.matrix_world @ v.co).z for v in ev.data.vertices]
        print(f"Footwear Z bounds (Idle): min={min(zs):.5f} max={max(zs):.5f}")

    el = bpy.data.objects.get('EyeLeft')
    if el:
        ev = el.evaluated_get(bpy.context.evaluated_depsgraph_get())
        pts = [ev.matrix_world @ v.co for v in ev.data.vertices]
        c = sum(pts, Vector((0, 0, 0))) / len(pts)
        print(f"EyeLeft BL={[round(v,4) for v in c]} -> Three.js={[round(c.x,4), round(c.z,4), round(-c.y,4)]}")

    cam = setup_studio(samples=20, res_x=860, res_y=960)
    # Front view (character faces +Y!)
    aim(cam, (0.35, 3.15, 1.05), (0.0, 0.0, 0.94), lens=48)
    bpy.context.scene.render.filepath = os.path.join(OUT_DIR, "verify_char_front.png")
    bpy.ops.render.render(write_still=True)

    # Back view (-Y!)
    aim(cam, (-0.30, -3.15, 1.08), (0.0, 0.0, 0.94), lens=48)
    bpy.context.scene.render.filepath = os.path.join(OUT_DIR, "verify_char_back.png")
    bpy.ops.render.render(write_still=True)

    # Head back closeup (verifying zero vertical skin seam!)
    aim(cam, (0.18, -0.68, 1.76), (0.0, 0.0, 1.72), lens=55)
    bpy.context.scene.render.filepath = os.path.join(OUT_DIR, "verify_char_head_back.png")
    bpy.ops.render.render(write_still=True)


def verify_driver_and_car():
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, "assets", "models", "apex_gt_master.glb"))
    bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, "assets", "models", "driver_seated.glb"))
    bpy.context.view_layer.update()

    print("=== DRIVER_SEATED IN APEX_GT_MASTER SUMMARY ===")
    drv_arm = None
    drv_tris = 0
    for o in sorted(bpy.data.objects, key=lambda x: x.name):
        if o.type == 'ARMATURE':
            drv_arm = o
            print(f"  [ARMATURE] {o.name} | bones={len(o.data.bones)}")
            for bn in ['Hips', 'Spine2', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightHand', 'LeftFoot', 'RightFoot']:
                pb = o.pose.bones.get(bn)
                if pb:
                    print(f"    {bn:14s} world_head={[round(v,4) for v in (o.matrix_world @ pb.head)]}")
        elif o.type == 'MESH' and (o.name.startswith('Wolf3D') or o.name.startswith('Eye')):
            tris = sum(max(0, len(p.vertices) - 2) for p in o.data.polygons)
            drv_tris += tris
            print(f"  {o.name:24s} | tris={tris:6d} | vgs={len(o.vertex_groups):2d} | mods={[m.type for m in o.modifiers]}")
    print(f"DRIVER SEATED TOTAL TRIS: {drv_tris}")

    cam = setup_studio(samples=20, res_x=960, res_y=640)
    # Hide windscreen glass briefly in cockpit closeups so glare never obscures driver
    glass = bpy.data.objects.get('glass')
    if glass:
        glass.hide_render = True

    # Driver seated side-3/4 view showing seat, torso, legs, hands on steering wheel
    aim(cam, (-1.45, -0.35, 1.38), (-0.30, 0.28, 0.65), lens=38)
    bpy.context.scene.render.filepath = os.path.join(OUT_DIR, "verify_driver_seated.png")
    bpy.ops.render.render(write_still=True)

    # True First-Person Cockpit View (head parts hidden just like runtime JS!) verifying hands & arms gripping 9 & 3 o'clock
    for o in bpy.data.objects:
        if o.type == 'MESH':
            ln = o.name.lower()
            if any(k in ln for k in ('head', 'hair', 'eye', 'teeth', 'sunglasses')):
                o.hide_render = True
    aim(cam, (-0.346, -0.02, 0.98), (-0.346, 0.48, 0.78), lens=26)
    bpy.context.scene.render.filepath = os.path.join(OUT_DIR, "verify_driver_cockpit_fpv.png")
    bpy.ops.render.render(write_still=True)
    for o in bpy.data.objects:
        if o.type == 'MESH' and o.name != 'glass':
            o.hide_render = False

    # Updated cockpit driver front-3/4 view through windshield (glass hidden) verifying face, hair, sunglasses, hands on 9 & 3 o'clock
    aim(cam, (-0.75, 1.35, 1.18), (-0.34, 0.05, 0.72), lens=38)
    bpy.context.scene.render.filepath = os.path.join(OUT_DIR, "verify_driver_front.png")
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    verify_character()
    verify_driver_and_car()
