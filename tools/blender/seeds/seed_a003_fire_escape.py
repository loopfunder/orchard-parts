"""Seed a003 (Showcase tier): Lower Fire-Escape Balcony Bay.

Real Blender modelling techniques demonstrated:
  - Bevelled C-channel perimeter frame with Array-duplicated dome-head rivets
  - Arrayed bevelled open grate slats and longitudinal underside stiffeners
  - Swept Bezier iron scroll volutes under four bolted diagonal knee braces
  - Screw-turned cast-iron newel posts with collars and spherical finials
  - Arrayed circular iron frieze rings and collared cylindrical pickets

Run headless:
  /opt/homebrew/bin/blender -b --factory-startup --python-exit-code 1 -P tools/blender/seeds/seed_a003_fire_escape.py
"""
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from export_part import clear_scene, export_bundle, gltf_to_blender, make_pbr_material


def set_smooth(obj):
    for poly in obj.data.polygons:
        poly.use_smooth = True


def add_bevelled_box(name, gltf_center, gltf_size, mat, bevel_width=0.008, segments=2):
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


def add_tube_between(name, p1_gltf, p2_gltf, radius, segments, mat):
    a = Vector(gltf_to_blender(*p1_gltf))
    b = Vector(gltf_to_blender(*p2_gltf))
    delta = b - a
    length = delta.length
    mid = (a + b) * 0.5

    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segments, radius1=radius, radius2=radius, depth=length)
    quat = delta.normalized().to_track_quat("Z", "X")
    bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=quat.to_matrix(), verts=bm.verts)
    bmesh.ops.translate(bm, vec=mid, verts=bm.verts)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    set_smooth(obj)
    return obj


def add_turned_newel(name, gltf_base, height, mat, cap_mat):
    """Lathe-turned cast-iron newel post with stepped base, shaft rings, and urn finial."""
    profile = [
        (0.001, 0.000),
        (0.036, 0.000),
        (0.036, 0.025),
        (0.028, 0.045),
        (0.024, 0.095),
        (0.030, 0.115),
        (0.022, 0.135),
        (0.021, height * 0.48),
        (0.029, height * 0.50),
        (0.021, height * 0.52),
        (0.020, height - 0.06),
        (0.030, height - 0.035),
        (0.024, height - 0.015),
        (0.001, height),
    ]
    bm = bmesh.new()
    verts = [bm.verts.new((r, 0.0, h)) for (r, h) in profile]
    for i in range(len(verts) - 1):
        bm.edges.new((verts[i], verts[i + 1]))
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(gltf_to_blender(*gltf_base))
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)

    screw = obj.modifiers.new(name="NewelLathe", type="SCREW")
    screw.axis = "Z"
    screw.steps = 16
    screw.render_steps = 16
    screw.use_merge_vertices = True
    screw.use_smooth_shade = True

    # Spherical finial cap on top
    bm2 = bmesh.new()
    bmesh.ops.create_uvsphere(bm2, u_segments=16, v_segments=10, radius=0.036)
    mesh2 = bpy.data.meshes.new(f"{name}_Finial")
    bm2.to_mesh(mesh2)
    bm2.free()
    fin = bpy.data.objects.new(f"{name}_Finial", mesh2)
    fin.location = Vector(gltf_to_blender(gltf_base[0], gltf_base[1] + height + 0.032, gltf_base[2]))
    fin.data.materials.append(cap_mat)
    bpy.context.collection.objects.link(fin)
    set_smooth(fin)
    return obj


def add_brace_scroll(name, bx, y_deck, z_wall, proj, mat):
    """Add a curved decorative wrought-iron scroll volute inside each triangular knee brace."""
    curve = bpy.data.curves.new(name=f"{name}_Curve", type="CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = 0.013
    curve.bevel_resolution = 4
    curve.use_fill_caps = True
    curve.resolution_u = 10

    spline = curve.splines.new("BEZIER")
    # S-scroll tucked neatly between wall anchor, deck underside, and diagonal strut
    pts = [
        gltf_to_blender(bx, y_deck - 0.05, z_wall + 0.14),
        gltf_to_blender(bx, y_deck - 0.14, z_wall + 0.28),
        gltf_to_blender(bx, y_deck - 0.25, z_wall + 0.24),
        gltf_to_blender(bx, y_deck - 0.21, z_wall + 0.14),
        gltf_to_blender(bx, y_deck - 0.34, z_wall + 0.10),
        gltf_to_blender(bx, y_deck - 0.42, z_wall + 0.22),
    ]
    spline.bezier_points.add(len(pts) - 1)
    for i, co in enumerate(pts):
        bp = spline.bezier_points[i]
        bp.co = co
        bp.handle_left_type = "AUTO"
        bp.handle_right_type = "AUTO"

    obj = bpy.data.objects.new(name, curve)
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    return obj


def add_linear_array_mesh(name, bm_template, gltf_start, step_gltf, count, mat):
    """Place `count` copies of a bmesh along a linear step using Blender's Array modifier."""
    mesh = bpy.data.meshes.new(name)
    bm_template.to_mesh(mesh)
    bm_template.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(gltf_to_blender(*gltf_start))
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    set_smooth(obj)

    arr = obj.modifiers.new(name="LinearArray", type="ARRAY")
    arr.count = count
    arr.use_relative_offset = False
    arr.use_constant_offset = True
    arr.constant_offset_displace = gltf_to_blender(*step_gltf)
    return obj


def make_torus_bmesh(major_r, minor_r, major_seg=16, minor_seg=8, axis="Z"):
    """Build a closed decorative iron ring bmesh."""
    bm = bmesh.new()
    rings = []
    for i in range(major_seg):
        theta = (i / major_seg) * 2.0 * math.pi
        ct, st = math.cos(theta), math.sin(theta)
        ring = []
        for j in range(minor_seg):
            phi = (j / minor_seg) * 2.0 * math.pi
            cp, sp = math.cos(phi), math.sin(phi)
            r = major_r + minor_r * cp
            x = r * ct
            y = minor_r * sp
            z = r * st
            ring.append(bm.verts.new((x, y, z)))
        rings.append(ring)
    for i in range(major_seg):
        r0 = rings[i]
        r1 = rings[(i + 1) % major_seg]
        for j in range(minor_seg):
            j1 = (j + 1) % minor_seg
            bm.faces.new((r0[j], r1[j], r1[j1], r0[j1]))
    if axis == "X":
        bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi / 2, 3, "Z"), verts=bm.verts)
    return bm


def build():
    clear_scene()
    iron = make_pbr_material("BlackenedWroughtIron", (0.10, 0.11, 0.12), metallic=0.82, roughness=0.42)
    zinc = make_pbr_material("WeatheredZincHardware", (0.36, 0.38, 0.39), metallic=0.72, roughness=0.48)
    rivet_steel = make_pbr_material("CastIronRivetSteel", (0.22, 0.23, 0.24), metallic=0.86, roughness=0.36)

    cx = 15.56
    y_deck = 4.04
    z_wall = 0.023
    width = 3.68
    proj = 0.94
    rail_h = 0.96

    # Bevelled deck perimeter channels resting cleanly against facade plane Z = 0.0225 m
    add_bevelled_box("RearWallTieChannel", (cx, y_deck, z_wall + 0.026), (width, 0.10, 0.052), zinc, bevel_width=0.008, segments=2)
    add_bevelled_box("FrontDeckChannel", (cx, y_deck, z_wall + proj), (width, 0.10, 0.058), iron, bevel_width=0.008, segments=2)
    add_bevelled_box("LeftDeckChannel", (cx - width * 0.5, y_deck, z_wall + proj * 0.5), (0.058, 0.10, proj), iron, bevel_width=0.008, segments=2)
    add_bevelled_box("RightDeckChannel", (cx + width * 0.5, y_deck, z_wall + proj * 0.5), (0.058, 0.10, proj), iron, bevel_width=0.008, segments=2)

    # Array of 22 dome-head structural rivets along front deck fascia
    bm_rivet = bmesh.new()
    bmesh.ops.create_uvsphere(bm_rivet, u_segments=10, v_segments=6, radius=0.012)
    add_linear_array_mesh(
        "FrontFasciaRivets",
        bm_rivet,
        (cx - width * 0.5 + 0.12, y_deck, z_wall + proj + 0.028),
        ((width - 0.24) / 21.0, 0.0, 0.0),
        22,
        rivet_steel,
    )

    # Array of 26 chamfered open grate deck slats
    bm_slat = bmesh.new()
    bmesh.ops.create_cube(bm_slat, size=1.0)
    bmesh.ops.scale(bm_slat, vec=(0.022, proj - 0.06, 0.040), verts=bm_slat.verts)
    bmesh.ops.bevel(bm_slat, geom=list(bm_slat.edges), offset=0.004, segments=2, affect="EDGES", clamp_overlap=True)
    slat_step = (width - 0.18) / 25.0
    add_linear_array_mesh(
        "DeckGrateSlats",
        bm_slat,
        (cx - width * 0.5 + 0.09, y_deck + 0.012, z_wall + proj * 0.5),
        (slat_step, 0.0, 0.0),
        26,
        iron,
    )

    # Three cylindrical underside deck tie rods
    for fz in (0.26, 0.50, 0.74):
        add_tube_between(
            f"DeckTieRod_{fz:.2f}",
            (cx - width * 0.5 + 0.03, y_deck - 0.034, z_wall + proj * fz),
            (cx + width * 0.5 - 0.03, y_deck - 0.034, z_wall + proj * fz),
            0.014,
            10,
            zinc,
        )

    # 4 diagonal tubular wall braces with curved iron scroll volutes and bolted anchor plates
    for bi, bx in enumerate((cx - 1.56, cx - 0.54, cx + 0.54, cx + 1.56)):
        add_bevelled_box(f"WallAnchorPlate_{bi}", (bx, y_deck - 0.55, z_wall + 0.020), (0.14, 0.20, 0.040), zinc, bevel_width=0.006, segments=2)
        add_tube_between(
            f"DiagonalBrace_{bi}",
            (bx, y_deck - 0.55, z_wall + 0.040),
            (bx, y_deck - 0.02, z_wall + proj - 0.06),
            0.024,
            12,
            iron,
        )
        add_brace_scroll(f"BraceScroll_{bi}", bx, y_deck, z_wall, proj, rivet_steel)

    # 6 lathe-turned cast-iron newel posts with finials
    newel_positions = [
        (cx - width * 0.5, z_wall + proj),
        (cx - width * 0.18, z_wall + proj),
        (cx + width * 0.18, z_wall + proj),
        (cx + width * 0.5, z_wall + proj),
        (cx - width * 0.5, z_wall + 0.04),
        (cx + width * 0.5, z_wall + 0.04),
    ]
    for ni, (nx, nz) in enumerate(newel_positions):
        add_turned_newel(f"NewelPost_{ni}", (nx, y_deck + 0.02, nz), rail_h + 0.04, iron, zinc)

    # Rounded tubular top/sub-top/bottom rails on front and both side returns
    for ry_off, r_rad, tag in ((0.14, 0.016, "BottomRail"), (rail_h - 0.15, 0.015, "SubTopRail"), (rail_h, 0.022, "TopRail")):
        ry = y_deck + ry_off
        add_tube_between(f"Front{tag}", (cx - width * 0.5, ry, z_wall + proj), (cx + width * 0.5, ry, z_wall + proj), r_rad, 12, iron)
        add_tube_between(f"Left{tag}", (cx - width * 0.5, ry, z_wall + 0.04), (cx - width * 0.5, ry, z_wall + proj), r_rad, 12, iron)
        add_tube_between(f"Right{tag}", (cx + width * 0.5, ry, z_wall + 0.04), (cx + width * 0.5, ry, z_wall + proj), r_rad, 12, iron)

    # Array of 22 decorative circular iron frieze rings between top rail and sub-top rail (front)
    ring_y = y_deck + rail_h - 0.075
    bm_ring_front = make_torus_bmesh(major_r=0.056, minor_r=0.010, major_seg=14, minor_seg=8, axis="Z")
    add_linear_array_mesh(
        "FrontFriezeRings",
        bm_ring_front,
        (cx - width * 0.5 + 0.14, ring_y, z_wall + proj),
        ((width - 0.28) / 21.0, 0.0, 0.0),
        22,
        rivet_steel,
    )

    # Side return frieze rings (5 per side)
    for side_tag, sx in (("Left", cx - width * 0.5), ("Right", cx + width * 0.5)):
        bm_ring_side = make_torus_bmesh(major_r=0.056, minor_r=0.010, major_seg=14, minor_seg=8, axis="X")
        add_linear_array_mesh(
            f"{side_tag}FriezeRings",
            bm_ring_side,
            (sx, ring_y, z_wall + 0.16),
            (0.0, 0.0, (proj - 0.28) / 4.0),
            5,
            rivet_steel,
        )

    # Array of 24 cylindrical collared front pickets (vertical spindle + cast centre collar sphere)
    picket_h = rail_h - 0.29
    picket_mid_y = y_deck + 0.14 + picket_h * 0.5
    bm_picket = bmesh.new()
    bmesh.ops.create_cone(bm_picket, cap_ends=True, cap_tris=False, segments=10, radius1=0.010, radius2=0.010, depth=picket_h)
    bmesh.ops.create_uvsphere(bm_picket, u_segments=10, v_segments=6, radius=0.018)
    add_linear_array_mesh(
        "FrontCollaredPickets",
        bm_picket,
        (cx - width * 0.5 + 0.12, picket_mid_y, z_wall + proj),
        ((width - 0.24) / 23.0, 0.0, 0.0),
        24,
        iron,
    )

    # Side return collared pickets (5 per side)
    for side_tag, sx in (("Left", cx - width * 0.5), ("Right", cx + width * 0.5)):
        bm_sp = bmesh.new()
        bmesh.ops.create_cone(bm_sp, cap_ends=True, cap_tris=False, segments=10, radius1=0.010, radius2=0.010, depth=picket_h)
        bmesh.ops.create_uvsphere(bm_sp, u_segments=10, v_segments=6, radius=0.018)
        add_linear_array_mesh(
            f"{side_tag}CollaredPickets",
            bm_sp,
            (sx, picket_mid_y, z_wall + 0.16),
            (0.0, 0.0, (proj - 0.28) / 4.0),
            5,
            iron,
        )

    export_bundle(
        slot_id="a003",
        title="Lower Fire-Escape Balcony Bay",
        note="Riveted fire-escape landing with bevelled grate bars, Bezier brace scrolls, turned newels, frieze rings, and collared pickets.",
        licence="CC-BY-4.0",
    )


if __name__ == "__main__":
    build()
