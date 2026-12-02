"""Headless Blender 5.3 Cycles (Metal GPU) architectural renderer for Orchard Street Parts.

Renders from the actual embedded glTF bundles under parts/<id>/part.gltf:
  - shots/parts/<id>.jpg   (960x600 studio 3/4 shot for each placed part)
  - shots/world.jpg        (1600x900 full 103 Orchard Street render with all placed parts)
  - shots/street.mp4       (1280x720, 7.0 s @ 24 fps smooth sidewalk walk-by via ffmpeg)

Run headless:
  /opt/homebrew/bin/blender -b --factory-startup --disable-autoexec --python-exit-code 1 -P tools/blender/render_shots.py
"""
import math
import shutil
import subprocess
import tempfile
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[2]
PARTS_DIR = ROOT / "parts"
SHOTS_DIR = ROOT / "shots"
PART_SHOTS_DIR = SHOTS_DIR / "parts"


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def configure_cycles(scene, width, height, samples=48, file_format="JPEG", quality=90):
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    prefs.refresh_devices()
    gpu_found = False
    for dev in prefs.devices:
        if dev.type == "METAL":
            dev.use = True
            gpu_found = True
        else:
            dev.use = False
    scene.cycles.device = "GPU" if gpu_found else "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.02
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 6
    scene.cycles.diffuse_bounces = 3
    scene.cycles.glossy_bounces = 3

    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = file_format
    if file_format == "JPEG":
        scene.render.image_settings.quality = quality
    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass
    scene.view_settings.exposure = 0.15


def setup_daylight_world(scene, sky_strength=0.9):
    world = bpy.data.worlds.new("OrchardDaylight")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = sky_strength

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.86, 0.80, 0.72, 1.0)  # warm horizon
    e1 = ramp.color_ramp.elements.new(0.18)
    e1.color = (0.76, 0.82, 0.88, 1.0)
    ramp.color_ramp.elements[1].position = 0.65
    ramp.color_ramp.elements[1].color = (0.46, 0.62, 0.82, 1.0)  # clear afternoon sky

    nt.links.new(tex_coord.outputs["Generated"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def setup_studio_world(scene):
    world = bpy.data.worlds.new("PartStudio")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.84, 0.82, 0.78, 1.0)
    bg.inputs["Strength"].default_value = 0.75


def add_sun(name, energy, rot_deg, angle_deg=2.2, color=(1.0, 0.95, 0.88)):
    ld = bpy.data.lights.new(name=name, type="SUN")
    ld.energy = energy
    ld.angle = math.radians(angle_deg)
    ld.color = color
    obj = bpy.data.objects.new(name, ld)
    obj.rotation_euler = tuple(math.radians(a) for a in rot_deg)
    bpy.context.collection.objects.link(obj)
    return obj


def add_area_light(name, location, target, energy, size, color=(1.0, 0.96, 0.90)):
    ld = bpy.data.lights.new(name=name, type="AREA")
    ld.energy = energy
    ld.size = size
    ld.color = color
    obj = bpy.data.objects.new(name, ld)
    obj.location = Vector(location)
    direction = Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(obj)
    return obj


def make_mat(name, color, roughness=0.75, metallic=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    return mat


def make_brick_material():
    mat = bpy.data.materials.new("OrchardTenementBrick")
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = 0.86

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    # Facade sits on Blender X-Z plane; rotate 90 deg around X so Brick texture runs horizontally!
    mapping.inputs["Rotation"].default_value = (math.pi / 2.0, 0.0, 0.0)

    brick = nt.nodes.new("ShaderNodeTexBrick")
    brick.inputs["Color1"].default_value = (0.38, 0.14, 0.09, 1.0)
    brick.inputs["Color2"].default_value = (0.24, 0.09, 0.06, 1.0)
    brick.inputs["Mortar"].default_value = (0.52, 0.48, 0.42, 1.0)
    brick.inputs["Scale"].default_value = 2.4
    brick.inputs["Mortar Size"].default_value = 0.016
    brick.inputs["Brick Width"].default_value = 0.58
    brick.inputs["Row Height"].default_value = 0.20

    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.22
    bump.inputs["Distance"].default_value = 0.015

    nt.links.new(tc.outputs["Object"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], brick.inputs["Vector"])
    nt.links.new(brick.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(brick.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def gltf_to_blender(x, y, z):
    return (x, -z, y)


def add_box_gltf(name, gltf_center, gltf_size, mat):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    sx, sy, sz = gltf_size
    bmesh.ops.scale(bm, vec=(sx, sz, sy), verts=bm.verts)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(gltf_to_blender(*gltf_center))
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    return obj


def import_part(gltf_path: Path):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(gltf_path))
    return [obj for obj in bpy.data.objects if obj not in before]


def world_bounds(objects):
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    deps = bpy.context.evaluated_depsgraph_get()
    for obj in objects:
        if obj.type != "MESH":
            continue
        eval_obj = obj.evaluated_get(deps)
        for corner in eval_obj.bound_box:
            w = eval_obj.matrix_world @ Vector(corner)
            mn.x = min(mn.x, w.x)
            mn.y = min(mn.y, w.y)
            mn.z = min(mn.z, w.z)
            mx.x = max(mx.x, w.x)
            mx.y = max(mx.y, w.y)
            mx.z = max(mx.z, w.z)
    return mn, mx


def render_part_shot(part_id: str, gltf_path: Path, out_jpg: Path):
    clear_scene()
    scene = bpy.context.scene
    configure_cycles(scene, 960, 600, samples=48, file_format="JPEG", quality=90)
    setup_studio_world(scene)

    objs = import_part(gltf_path)
    mn, mx = world_bounds(objs)
    center = (mn + mx) * 0.5
    size = mx - mn
    diag = max(0.3, size.length)

    # Subtle neutral floor plane right under the part
    floor_mat = make_mat("StudioFloor", (0.76, 0.72, 0.66), roughness=0.88)
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=diag * 4.0)
    fmesh = bpy.data.meshes.new("StudioFloorMesh")
    bm.to_mesh(fmesh)
    bm.free()
    floor = bpy.data.objects.new("StudioFloor", fmesh)
    floor.location = Vector((center.x, center.y, mn.z - 0.002))
    floor.data.materials.append(floor_mat)
    bpy.context.collection.objects.link(floor)

    # For wall-mounted parts (a002, a003), place a subtle brick backing wall right behind them
    if mn.y > -0.2 and size.y < size.x:
        wall_mat = make_brick_material()
        add_box_gltf("StudioBrickBackdrop", (center.x, center.z, -0.22), (size.x + 1.8, size.z + 1.4, 0.44), wall_mat)

    # Camera in front-right 3/4 view with comfortable vertical headroom (Blender: front is -Y, right is +X, up is +Z)
    cam_data = bpy.data.cameras.new("PartCam")
    cam_data.lens = 45.0
    cam = bpy.data.objects.new("PartCam", cam_data)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam

    dist = max(size.x * 1.15, size.z * 1.75, size.y * 1.35) * 1.50 + 0.55
    cam_offset = Vector((dist * 0.44, -dist * 0.88, dist * 0.22))
    cam.location = center + cam_offset
    cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()

    add_sun("KeySun", 3.6, (52, 8, -32), angle_deg=3.0, color=(1.0, 0.95, 0.88))
    add_area_light("FillLight", center + Vector((-dist * 1.1, -dist * 0.7, dist * 0.6)), center, energy=dist * dist * 16.0, size=dist * 0.9, color=(0.82, 0.90, 1.0))
    add_area_light("RimLight", center + Vector((dist * 0.9, dist * 0.5, dist * 0.9)), center, energy=dist * dist * 10.0, size=dist * 0.6, color=(1.0, 0.92, 0.82))

    out_jpg.parent.mkdir(parents=True, exist_ok=True)
    scene.render.filepath = str(out_jpg)
    bpy.ops.render.render(write_still=True)
    print(f"RENDERED PART SHOT: {out_jpg}")


def build_orchard_street_scene(placed_parts):
    clear_scene()
    scene = bpy.context.scene
    setup_daylight_world(scene, sky_strength=0.95)

    brick_mat = make_brick_material()
    neighbor_mat = make_mat("NeighborBrick", (0.48, 0.34, 0.27), roughness=0.88)
    stone_mat = make_mat("LimestoneBand", (0.66, 0.61, 0.54), roughness=0.82)
    dark_mat = make_mat("DarkWindowVoid", (0.06, 0.07, 0.08), roughness=0.32, metallic=0.12)
    cornice_mat = make_mat("PressedZincCornice", (0.17, 0.18, 0.19), roughness=0.55, metallic=0.55)
    sidewalk_mat = make_mat("GraniteSidewalk", (0.58, 0.55, 0.50), roughness=0.88)
    curb_mat = make_mat("SidewalkCurb", (0.48, 0.45, 0.41), roughness=0.85)
    asphalt_mat = make_mat("StreetAsphalt", (0.14, 0.14, 0.15), roughness=0.92)
    shop_mat = make_mat("StorefrontRecess", (0.10, 0.12, 0.11), roughness=0.35, metallic=0.15)

    # 103 Orchard main tenement facade volume (X in [0..20.34], Y in [0.07..16.78], Z in [-14.75..0])
    add_box_gltf("OrchardMainFacade", (10.17, 8.425, -7.375), (20.34, 16.71, 14.75), brick_mat)
    # Flanking Lower East Side neighbor buildings for authentic street framing
    add_box_gltf("SouthNeighbor", (-8.0, 7.6, -7.4), (16.0, 15.2, 14.4), neighbor_mat)
    add_box_gltf("NorthDelanceyCorner", (28.5, 9.0, -7.4), (14.0, 18.0, 14.4), neighbor_mat)

    # Storefront lintel cornice band + ground-floor piers + recessed dark shop glazing bays
    add_box_gltf("StorefrontBeltCourse", (10.17, 3.55, 0.02), (20.42, 0.28, 0.24), stone_mat)
    add_box_gltf("RoofCorniceCap", (10.17, 16.65, 0.12), (20.60, 0.42, 0.52), cornice_mat)
    for sx, sw in ((4.6, 3.0), (8.1, 1.5), (11.27, 3.4), (17.4, 3.1)):
        add_box_gltf(f"ShopOpening_{sx:.1f}", (sx, 1.75, 0.004), (sw, 3.25, 0.03), shop_mat)

    # Recessed upper-storey window openings (skip a002's position slightly recessed so seed sits cleanly over it)
    for fl in range(4):
        wy = 5.12 + fl * 3.1
        for col in range(6):
            wx = 1.9 + col * 3.25
            add_box_gltf(f"WinRecess_{fl}_{col}", (wx, wy, 0.004), (1.02, 1.78, 0.03), dark_mat)

    # Sidewalk slab, granite curb strip, and Orchard Street roadway
    add_box_gltf("SidewalkSlab", (10.0, -0.035, 1.70), (52.0, 0.21, 3.40), sidewalk_mat)
    add_box_gltf("StreetCurb", (10.0, -0.01, 3.46), (52.0, 0.24, 0.16), curb_mat)
    add_box_gltf("StreetAsphalt", (10.0, -0.29, 9.0), (64.0, 0.42, 11.2), asphalt_mat)

    # Import all placed glTF bundles into their exact world coordinates
    for part_id, gltf_path in placed_parts:
        import_part(gltf_path)

    # Warm Lower East Side late-afternoon sun casting diagonal shadows across facade and sidewalk
    add_sun("AfternoonSun", 4.2, (56, 12, -38), angle_deg=1.8, color=(1.0, 0.93, 0.82))
    add_area_light("SkyFill", gltf_to_blender(10.0, 12.0, 16.0), gltf_to_blender(10.0, 4.0, 0.0), energy=1400.0, size=14.0, color=(0.78, 0.87, 1.0))
    return scene


def aim_camera(cam, pos_gltf, target_gltf):
    cam.location = Vector(gltf_to_blender(*pos_gltf))
    tgt = Vector(gltf_to_blender(*target_gltf))
    cam.rotation_euler = (tgt - cam.location).to_track_quat("-Z", "Y").to_euler()


def render_world_and_clip(placed_parts):
    scene = build_orchard_street_scene(placed_parts)

    cam_data = bpy.data.cameras.new("StreetCam")
    cam_data.lens = 32.0
    cam = bpy.data.objects.new("StreetCam", cam_data)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam

    # 1. Full street still shot: 1600x900 JPEG showing all 4 seed parts, facade, cornice, and sidewalk
    cam_data.lens = 26.0
    configure_cycles(scene, 1600, 900, samples=48, file_format="JPEG", quality=92)
    aim_camera(cam, pos_gltf=(13.6, 3.8, 22.8), target_gltf=(9.8, 5.4, 0.4))
    world_jpg = SHOTS_DIR / "world.jpg"
    scene.render.filepath = str(world_jpg)
    bpy.ops.render.render(write_still=True)
    print(f"RENDERED WORLD SHOT: {world_jpg}")

    # 2. 6.5-second walk-by clip (156 frames @ 24 fps, 1280x720) encoded via ffmpeg
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        print("SKIPPED street.mp4: ffmpeg not found on PATH")
        return

    fps = 24
    total_frames = 156  # 6.5 seconds
    configure_cycles(scene, 1280, 720, samples=12, file_format="JPEG", quality=88)
    cam_data.lens = 30.0

    with tempfile.TemporaryDirectory(dir=SHOTS_DIR) as tmp_dir:
        tmp_path = Path(tmp_dir)
        for frame in range(total_frames):
            t = frame / (total_frames - 1)
            # Smooth ease-in-out pedestrian stroll from south stoop past window & fire escape to Delancey bollards
            s = t * t * (3.0 - 2.0 * t)
            cam_x = -0.6 + s * 22.2
            cam_y = 1.85 + 0.18 * math.sin(s * math.pi)
            cam_z = 6.8 + 1.8 * math.sin(s * math.pi)

            tgt_x = 1.6 + s * 17.8
            tgt_y = 1.8 + 2.2 * math.sin(s * math.pi)
            tgt_z = 0.7 + s * 1.7

            aim_camera(cam, (cam_x, cam_y, cam_z), (tgt_x, tgt_y, tgt_z))
            scene.render.filepath = str(tmp_path / f"frame_{frame:04d}.jpg")
            bpy.ops.render.render(write_still=True)

        clip_out = SHOTS_DIR / "street.mp4"
        cmd = [
            ffmpeg_bin,
            "-y",
            "-framerate", str(fps),
            "-i", str(tmp_path / "frame_%04d.jpg"),
            "-c:v", "libx264",
            "-pix_fmt", "yuv420p",
            "-crf", "20",
            "-movflags", "+faststart",
            str(clip_out),
        ]
        subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        print(f"RENDERED STREET CLIP: {clip_out} ({total_frames / fps:.1f}s @ 1280x720)")


def main():
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    PART_SHOTS_DIR.mkdir(parents=True, exist_ok=True)

    placed_parts = []
    for sub in sorted(PARTS_DIR.iterdir()):
        if not sub.is_dir() or sub.name.startswith("."):
            continue
        gltf = sub / "part.gltf"
        if gltf.is_file():
            placed_parts.append((sub.name, gltf))

    for part_id, gltf_path in placed_parts:
        render_part_shot(part_id, gltf_path, PART_SHOTS_DIR / f"{part_id}.jpg")

    render_world_and_clip(placed_parts)


if __name__ == "__main__":
    main()
