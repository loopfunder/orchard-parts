"""Seed a001 (Starter tier): Corner Cast-Iron Kerb Bollards.

Real Blender modelling techniques demonstrated:
  - Screw modifier (lathe turning) from a 24-point architectural profile for each bollard body
  - Circular Array modifier for radial cast-iron flutes and hex base anchor bolts
  - Bevel modifier on the dressed granite curb plinth and octagonal collars
  - Smooth + weighted architectural shading with 3 calibrated PBR materials

Run headless:
  /opt/homebrew/bin/blender -b --factory-startup --python-exit-code 1 -P tools/blender/seeds/seed_a001_bollards.py
"""
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from export_part import clear_scene, export_bundle, gltf_to_blender, make_pbr_material


def set_smooth(obj):
    for poly in obj.data.polygons:
        poly.use_smooth = True


def add_lathe_profile(name, gltf_origin, profile_rz, steps, mat):
    """Build a revolved architectural mesh around local Z (glTF Y) using Blender's Screw modifier."""
    bm = bmesh.new()
    verts = [bm.verts.new((r, 0.0, h)) for (r, h) in profile_rz]
    for i in range(len(verts) - 1):
        bm.edges.new((verts[i], verts[i + 1]))
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(gltf_to_blender(*gltf_origin))
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)

    screw = obj.modifiers.new(name="Lathe", type="SCREW")
    screw.axis = "Z"
    screw.steps = steps
    screw.render_steps = steps
    screw.use_merge_vertices = True
    screw.merge_threshold = 1e-4
    screw.use_smooth_shade = True
    return obj


def add_bevelled_box(name, gltf_center, gltf_size, mat, bevel_width=0.012, segments=3):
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

    bev = obj.modifiers.new(name="Bevel", type="BEVEL")
    bev.width = bevel_width
    bev.segments = segments
    bev.limit_method = "ANGLE"
    set_smooth(obj)
    return obj


def add_circular_flutes(prefix, gltf_center, radius, height, count, mat):
    """Create radial half-round cast-iron shaft ribs using an Array modifier with an empty pivot."""
    pivot = bpy.data.objects.new(f"{prefix}_Pivot", None)
    pivot.location = Vector(gltf_to_blender(*gltf_center))
    pivot.rotation_euler = (0.0, 0.0, 2.0 * math.pi / count)
    bpy.context.collection.objects.link(pivot)

    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=8,
        radius1=0.012,
        radius2=0.0095,
        depth=height,
    )
    bmesh.ops.translate(bm, vec=(radius, 0.0, 0.0), verts=bm.verts)
    mesh = bpy.data.meshes.new(f"{prefix}_Flute")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(f"{prefix}_Flutes", mesh)
    obj.location = Vector(gltf_to_blender(*gltf_center))
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    set_smooth(obj)

    arr = obj.modifiers.new(name="RadialArray", type="ARRAY")
    arr.count = count
    arr.use_relative_offset = False
    arr.use_object_offset = True
    arr.offset_object = pivot
    return obj


def add_bolt_ring(prefix, gltf_center, ring_radius, count, mat):
    """Place hexagonal base anchor bolts around a bollard foot plate via circular Array."""
    pivot = bpy.data.objects.new(f"{prefix}_BoltPivot", None)
    pivot.location = Vector(gltf_to_blender(*gltf_center))
    pivot.rotation_euler = (0.0, 0.0, 2.0 * math.pi / count)
    bpy.context.collection.objects.link(pivot)

    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=6, radius1=0.011, radius2=0.010, depth=0.016)
    bmesh.ops.translate(bm, vec=(ring_radius, 0.0, 0.0), verts=bm.verts)
    mesh = bpy.data.meshes.new(f"{prefix}_Bolt")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(f"{prefix}_Bolts", mesh)
    obj.location = Vector(gltf_to_blender(*gltf_center))
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)

    arr = obj.modifiers.new(name="BoltArray", type="ARRAY")
    arr.count = count
    arr.use_relative_offset = False
    arr.use_object_offset = True
    arr.offset_object = pivot
    return obj


def build():
    clear_scene()
    iron = make_pbr_material("CastIronGraphite", (0.12, 0.13, 0.14), metallic=0.78, roughness=0.42)
    bronze = make_pbr_material("WeatheredBronzeCollar", (0.45, 0.35, 0.21), metallic=0.82, roughness=0.36)
    granite = make_pbr_material("DressedGranitePlinth", (0.49, 0.46, 0.43), metallic=0.02, roughness=0.84)

    y0 = 0.070
    z0 = 2.95

    # Bevelled granite curb tie plinth resting exactly on sidewalk plane Y = 0.070 m
    add_bevelled_box("GraniteCurbPlinth", (19.10, y0 + 0.025, z0), (1.46, 0.050, 0.32), granite, bevel_width=0.010, segments=3)

    # Turned cast-iron bollard profile (radius, height above plinth top)
    y_top = y0 + 0.050
    iron_profile = [
        (0.001, 0.000),
        (0.138, 0.000),
        (0.138, 0.026),
        (0.126, 0.036),
        (0.124, 0.105),
        (0.112, 0.125),
        (0.102, 0.145),
        (0.094, 0.195),
        (0.088, 0.215),
        (0.085, 0.450),
        (0.079, 0.675),
        (0.076, 0.720),
        (0.082, 0.755),
        (0.075, 0.785),
        (0.086, 0.810),
        (0.088, 0.845),
        (0.081, 0.880),
        (0.066, 0.910),
        (0.044, 0.930),
        (0.024, 0.942),
        (0.028, 0.958),
        (0.022, 0.974),
        (0.008, 0.984),
        (0.001, 0.986),
    ]

    # Separate turned bronze collars (lower torus ring + upper neck band)
    lower_collar_profile = [
        (0.092, 0.148),
        (0.110, 0.156),
        (0.114, 0.172),
        (0.108, 0.188),
        (0.092, 0.196),
    ]
    upper_collar_profile = [
        (0.075, 0.718),
        (0.096, 0.726),
        (0.100, 0.742),
        (0.094, 0.758),
        (0.076, 0.766),
    ]

    for idx, bx in enumerate((18.55, 19.65)):
        add_lathe_profile(f"BollardBody_{idx}", (bx, y_top, z0), iron_profile, steps=24, mat=iron)
        add_lathe_profile(f"BollardLowerCollar_{idx}", (bx, y_top, z0), lower_collar_profile, steps=24, mat=bronze)
        add_lathe_profile(f"BollardUpperCollar_{idx}", (bx, y_top, z0), upper_collar_profile, steps=24, mat=bronze)
        add_circular_flutes(f"BollardShaft_{idx}", (bx, y_top + 0.455, z0), radius=0.082, height=0.48, count=10, mat=iron)
        add_bolt_ring(f"BollardBase_{idx}", (bx, y_top + 0.028, z0), ring_radius=0.128, count=6, mat=bronze)

    export_bundle(
        slot_id="a001",
        title="Corner Cast-Iron Kerb Bollards",
        note="Lathe-turned fluted cast-iron bollards with bronze collars, hex bolts, and bevelled granite plinth.",
        licence="CC-BY-4.0",
    )


if __name__ == "__main__":
    build()
