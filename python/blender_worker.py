import argparse
import json
import math
import os
import random
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import bpy

FPS = 30


def parse_args() -> argparse.Namespace:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser(description="Video Studio Blender 3D Hero & Workflow Worker")
    parser.add_argument("--spec", required=True, help="Path to scene spec JSON")
    parser.add_argument("--output", required=True, help="Output MP4 path")
    return parser.parse_args(argv)


def resolve_ffmpeg_binary() -> str:
    env_bin = os.environ.get("FFMPEG_PATH")
    if env_bin and Path(env_bin).exists():
        return env_bin
    sys_ffmpeg = shutil.which("ffmpeg")
    if sys_ffmpeg:
        return sys_ffmpeg
    raise RuntimeError("ffmpeg binary not found in FFMPEG_PATH or PATH.")


def make_material(name, base_color, metallic=0.2, roughness=0.3, emission_color=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
        if emission_color and "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (*emission_color, 1.0)
            bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def configure_agx_look(scene, exposure=0.0):
    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
        scene.view_settings.exposure = exposure
    except Exception:
        pass


def setup_studio_scene(frame_end: int, frames_dir: Path, bg_rgb=(0.012, 0.018, 0.032), bg_strength=0.65):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 1920
    scene.render.resolution_y = 1080
    scene.render.resolution_percentage = 100
    scene.render.fps = FPS
    scene.frame_start = 1
    scene.frame_end = frame_end
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = str(frames_dir / "frame_")
    configure_agx_look(scene)

    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (*bg_rgb, 1.0)
        bg.inputs[1].default_value = bg_strength

    if hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
        scene.eevee.taa_render_samples = 16

    bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 0, -1.6))
    floor = bpy.context.active_object
    floor.name = "StudioFloor"
    floor.data.materials.append(make_material("FloorMat", (0.018, 0.024, 0.04), metallic=0.84, roughness=0.18))

    target_empty = bpy.data.objects.new("CenterTarget", None)
    bpy.context.collection.objects.link(target_empty)
    target_empty.location = (0, 0, 0.2)

    def add_area_light(name, loc, energy, color, size=4.0):
        ldata = bpy.data.lights.new(name=name, type="AREA")
        ldata.energy = energy
        ldata.color = color
        ldata.size = size
        lobj = bpy.data.objects.new(name, ldata)
        bpy.context.collection.objects.link(lobj)
        lobj.location = loc
        c = lobj.constraints.new("TRACK_TO")
        c.target = target_empty
        c.track_axis = "TRACK_NEGATIVE_Z"
        c.up_axis = "UP_Y"
        return lobj

    add_area_light("KeyLight", (4.8, -4.8, 4.6), 440, (0.45, 0.82, 1.0), 3.5)
    add_area_light("RimLight", (-5.0, 4.0, 3.2), 540, (1.0, 0.62, 0.22), 3.0)
    add_area_light("FillLight", (0.0, 5.5, 2.0), 190, (0.25, 0.9, 0.65), 5.0)
    return scene, target_empty


def add_handheld_camera_keyframes(cam_obj, start_loc, end_loc, frame_end: int, amp=0.08):
    steps = max(4, min(14, frame_end // 18))
    for i in range(steps + 1):
        t = i / steps
        f = max(1, min(frame_end, round(1 + t * (frame_end - 1))))
        jx = math.sin(t * math.pi * 3.1) * amp
        jy = math.cos(t * math.pi * 2.3) * (amp * 0.6)
        jz = math.sin(t * math.pi * 4.2 + 0.7) * (amp * 0.7)
        cam_obj.location = (
            start_loc[0] + (end_loc[0] - start_loc[0]) * t + jx,
            start_loc[1] + (end_loc[1] - start_loc[1]) * t + jy,
            start_loc[2] + (end_loc[2] - start_loc[2]) * t + jz,
        )
        cam_obj.keyframe_insert("location", frame=f)


def build_core_orbit(frame_end: int):
    bpy.ops.mesh.primitive_cube_add(size=1.35, location=(0, 0, 0.2))
    core_shell = bpy.context.active_object
    bevel = core_shell.modifiers.new("Bevel", "BEVEL")
    bevel.width = 0.08
    bevel.segments = 3
    wire = core_shell.modifiers.new("Wireframe", "WIREFRAME")
    wire.thickness = 0.05
    core_shell.data.materials.append(make_material("ShellMat", (0.08, 0.12, 0.2), metallic=0.95, roughness=0.15, emission_color=(0.15, 0.65, 1.0), emission_strength=1.8))

    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=0.58, location=(0, 0, 0.2))
    inner_core = bpy.context.active_object
    inner_core.data.materials.append(make_material("CoreGlow", (0.2, 0.8, 1.0), metallic=0.0, roughness=0.1, emission_color=(0.22, 0.78, 1.0), emission_strength=8.5))

    ring_specs = [
        ("RingCyan", 1.55, (0.2, 0.8, 1.0), 4.5, (0.45, 0.2, 0.0), (0.0, 0.0, 2 * math.pi)),
        ("RingAmber", 1.95, (1.0, 0.62, 0.1), 4.0, (-0.5, 0.4, 0.3), (2 * math.pi, 0.0, -math.pi)),
        ("RingEmerald", 2.35, (0.1, 0.9, 0.55), 3.5, (0.2, -0.55, 0.8), (-math.pi, 2 * math.pi, 0.0)),
    ]
    for rname, radius, col, emit, rot_start, rot_delta in ring_specs:
        bpy.ops.mesh.primitive_torus_add(major_radius=radius, minor_radius=0.026, major_segments=96, minor_segments=16, location=(0, 0, 0.2))
        ring = bpy.context.active_object
        ring.name = rname
        ring.data.materials.append(make_material(f"{rname}Mat", col, metallic=0.9, roughness=0.18, emission_color=col, emission_strength=emit))
        ring.rotation_euler = rot_start
        ring.keyframe_insert("rotation_euler", frame=1)
        ring.rotation_euler = tuple(s + d for s, d in zip(rot_start, rot_delta))
        ring.keyframe_insert("rotation_euler", frame=frame_end)

    mid = max(2, frame_end // 2)
    for obj, spin_z in [(core_shell, math.pi), (inner_core, -math.pi)]:
        obj.location = (0, 0, 0.15)
        obj.rotation_euler = (0.3, 0.2, 0.0)
        obj.keyframe_insert("location", frame=1)
        obj.keyframe_insert("rotation_euler", frame=1)
        obj.location = (0, 0, 0.42)
        obj.rotation_euler = (0.3, 0.2, spin_z * 0.5)
        obj.keyframe_insert("location", frame=mid)
        obj.location = (0, 0, 0.15)
        obj.rotation_euler = (0.3, 0.2, spin_z)
        obj.keyframe_insert("location", frame=frame_end)
        obj.keyframe_insert("rotation_euler", frame=frame_end)

    return inner_core


def build_data_pillars(frame_end: int, vd: dict):
    values = [float(v) for v in (vd.get("values") or [25, 45, 70, 95, 130])]
    max_val = max(max(values), 1.0)
    palette = [(0.15, 0.72, 1.0), (0.35, 0.85, 0.95), (1.0, 0.65, 0.15), (0.15, 0.9, 0.58)]
    spacing = 1.15
    start_x = -((len(values) - 1) * spacing) / 2.0
    focus_obj = None

    for idx, val in enumerate(values):
        col = palette[idx % len(palette)]
        px = start_x + idx * spacing
        norm_h = 0.6 + (val / max_val) * 2.4
        bpy.ops.mesh.primitive_cube_add(size=0.55, location=(px, 0.0, -1.6))
        bar = bpy.context.active_object
        bar.name = f"Pillar_{idx}"
        bar.data.materials.append(make_material(f"BarMat_{idx}", col, metallic=0.65, roughness=0.22, emission_color=col, emission_strength=2.2))
        if idx == len(values) // 2:
            focus_obj = bar

        bar.scale = (1.0, 1.0, 0.15)
        bar.keyframe_insert("scale", frame=1)
        bar.keyframe_insert("location", frame=1)

        rise_frame = min(frame_end, max(12, int(frame_end * (0.35 + idx * 0.08))))
        bar.scale = (1.0, 1.0, norm_h * 2.0)
        bar.location = (px, 0.0, -1.6 + norm_h * 0.55)
        bar.keyframe_insert("scale", frame=rise_frame)
        bar.keyframe_insert("location", frame=rise_frame)
        bar.keyframe_insert("scale", frame=frame_end)
        bar.keyframe_insert("location", frame=frame_end)

    return focus_obj


def build_text_reveal(frame_end: int, label: str):
    bpy.ops.object.text_add(location=(0, 0, 0.25))
    txt = bpy.context.active_object
    txt.data.body = label[:28]
    txt.data.align_x = "CENTER"
    txt.data.align_y = "CENTER"
    txt.data.extrude = 0.14
    txt.data.bevel_depth = 0.02
    txt.rotation_euler = (math.radians(90), 0, 0)
    txt.data.materials.append(make_material("Text3DMat", (0.95, 0.98, 1.0), metallic=0.85, roughness=0.16, emission_color=(0.25, 0.8, 1.0), emission_strength=1.5))

    bpy.context.view_layer.update()
    max_width = 4.6
    base_scale = min(1.0, max_width / max(txt.dimensions.x, 0.1))

    txt.scale = (base_scale * 0.78, base_scale * 0.78, base_scale * 0.78)
    txt.keyframe_insert("scale", frame=1)
    txt.scale = (base_scale, base_scale, base_scale)
    txt.keyframe_insert("scale", frame=min(frame_end, 28))
    txt.keyframe_insert("scale", frame=frame_end)
    return txt


def build_film_city(frame_end: int, target_empty):
    """
    Night FPV city corridor inspired by claude-blender-skills/blender-film:
    wet reflective street + neon lane guides + skyscrapers with warm/cool lit bands + streetlamp pools.
    """
    rng = random.Random(42)
    bldg_mat_dark = make_material("BldgDark", (0.055, 0.075, 0.115), metallic=0.65, roughness=0.30)
    win_warm = make_material("WinWarm", (1.0, 0.72, 0.35), metallic=0.0, roughness=0.1, emission_color=(1.0, 0.72, 0.35), emission_strength=4.5)
    win_cyan = make_material("WinCyan", (0.25, 0.85, 1.0), metallic=0.0, roughness=0.1, emission_color=(0.25, 0.85, 1.0), emission_strength=5.2)
    road_neon = make_material("RoadNeon", (0.15, 0.82, 1.0), metallic=0.0, roughness=0.1, emission_color=(0.15, 0.82, 1.0), emission_strength=3.6)

    # Curb neon guide strips so the wet asphalt avenue reads clearly at night
    for side in (-1, 1):
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=(side * 2.25, 12.0, -1.56))
        rail = bpy.context.active_object
        rail.scale = (0.07, 42.0, 0.05)
        rail.data.materials.append(road_neon)

    focus = None
    for row in range(10):
        y_pos = -4.0 + row * 3.4
        # Practical overhead street light pool every 2 blocks
        if row % 2 == 0:
            ldata = bpy.data.lights.new(name=f"StreetPool_{row}", type="POINT")
            ldata.energy = 260
            ldata.color = (0.45, 0.82, 1.0) if row % 4 == 0 else (1.0, 0.68, 0.32)
            lobj = bpy.data.objects.new(f"StreetPool_{row}", ldata)
            bpy.context.collection.objects.link(lobj)
            lobj.location = (0.0, y_pos, 3.8)

        for side in (-1, 1):
            w = rng.uniform(1.6, 2.5)
            h = rng.uniform(5.0, 12.0)
            x_pos = side * rng.uniform(3.2, 4.6)
            bpy.ops.mesh.primitive_cube_add(size=1.0, location=(x_pos, y_pos, h * 0.5 - 1.6))
            tower = bpy.context.active_object
            tower.scale = (w, rng.uniform(1.8, 2.7), h)
            tower.data.materials.append(bldg_mat_dark)
            if row == 5 and side == 1:
                focus = tower

            # Practical lit window strips along building face
            for strip_idx in range(3):
                z_strip = rng.uniform(0.2, h - 1.5) - 1.6
                bpy.ops.mesh.primitive_cube_add(
                    size=1.0,
                    location=(x_pos - side * (w * 0.51), y_pos, z_strip),
                )
                strip = bpy.context.active_object
                strip.scale = (0.06, w * 0.7, 0.22)
                strip.data.materials.append(win_cyan if (row + strip_idx) % 2 == 0 else win_warm)

    # Center target moves down the street avenue
    target_empty.location = (0, 2.0, 1.8)
    target_empty.keyframe_insert("location", frame=1)
    target_empty.location = (0, 22.0, 2.8)
    target_empty.keyframe_insert("location", frame=frame_end)
    return focus


def build_clay_reveal(frame_end: int):
    """
    White clay drop-in architectural build-up inspired by claude-blender-skills/blender-film/scripts/14_clay_build.py.
    """
    rng = random.Random(7)
    clay_mat = make_material("StudioClayMat", (0.84, 0.85, 0.88), metallic=0.05, roughness=0.55)
    accent_mat = make_material("ClayAccentMat", (0.2, 0.78, 1.0), metallic=0.7, roughness=0.22, emission_color=(0.2, 0.78, 1.0), emission_strength=3.5)

    pieces = []
    # Base plinth + central core + 12 orbiting clay monoliths
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=2.3, depth=0.35, location=(0, 0, -1.42))
    pieces.append((bpy.context.active_object, 1))
    bpy.context.active_object.data.materials.append(clay_mat)

    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=0.65, location=(0, 0, 0.45))
    core = bpy.context.active_object
    core.data.materials.append(accent_mat)
    pieces.append((core, max(6, int(frame_end * 0.55))))

    for idx in range(12):
        angle = (idx / 12.0) * math.pi * 2
        radius = 1.65 if idx % 2 == 0 else 2.65
        h = rng.uniform(1.1, 2.6)
        bpy.ops.mesh.primitive_cube_add(
            size=1.0,
            location=(math.cos(angle) * radius, math.sin(angle) * radius, -1.25 + h * 0.5),
        )
        col_obj = bpy.context.active_object
        col_obj.scale = (0.42, 0.42, h)
        col_obj.rotation_euler = (0, 0, angle)
        col_obj.data.materials.append(clay_mat)
        start_f = max(2, int(frame_end * (0.06 + idx * 0.055)))
        pieces.append((col_obj, start_f))

    drop_len = max(8, min(16, frame_end // 6))
    for obj, start_f in pieces[1:]:
        final_loc = obj.location.copy()
        obj.hide_render = True
        obj.keyframe_insert("hide_render", frame=1)
        obj.hide_render = False
        obj.keyframe_insert("hide_render", frame=start_f)

        obj.location = (final_loc.x, final_loc.y, final_loc.z + 5.5)
        obj.keyframe_insert("location", frame=start_f)
        land_f = min(frame_end, start_f + drop_len)
        obj.location = (final_loc.x, final_loc.y, final_loc.z - 0.08)
        obj.keyframe_insert("location", frame=land_f)
        obj.location = final_loc
        obj.keyframe_insert("location", frame=min(frame_end, land_f + 4))

    return core


def build_particle_field(frame_end: int):
    """
    Snow/debris particle cosmos + glowing neural hub inspired by blender-car-film 08_fx.py.
    """
    rng = random.Random(19)
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=0.72, location=(0, 0, 0.2))
    hub = bpy.context.active_object
    hub.data.materials.append(make_material("HubMat", (0.2, 0.85, 1.0), metallic=0.2, roughness=0.15, emission_color=(0.2, 0.85, 1.0), emission_strength=7.0))

    p_cyan = make_material("ParticleCyan", (0.3, 0.9, 1.0), emission_color=(0.3, 0.9, 1.0), emission_strength=4.8)
    p_amber = make_material("ParticleAmber", (1.0, 0.65, 0.15), emission_color=(1.0, 0.65, 0.15), emission_strength=4.8)

    for idx in range(56):
        rad = rng.uniform(1.3, 4.4)
        ang = rng.uniform(0, math.pi * 2)
        z0 = rng.uniform(-1.0, 2.2)
        sz = rng.uniform(0.04, 0.11)
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=sz, location=(math.cos(ang) * rad, math.sin(ang) * rad, z0))
        pt = bpy.context.active_object
        pt.data.materials.append(p_cyan if idx % 3 != 0 else p_amber)
        pt.keyframe_insert("location", frame=1)
        ang_end = ang + rng.uniform(0.8, 1.9)
        pt.location = (math.cos(ang_end) * rad, math.sin(ang_end) * rad, z0 + rng.uniform(-0.4, 0.6))
        pt.keyframe_insert("location", frame=frame_end)

    return hub



def _image_material(name, image_path, roughness=0.88, with_alpha=False, emission=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(str(image_path))
    tex.interpolation = "Cubic"
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = roughness
    if emission > 0 and "Emission Color" in bsdf.inputs:
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = emission
    if with_alpha:
        nt.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
        for attr, val in (("surface_render_method", "BLENDED"), ("blend_method", "BLEND")):
            try:
                setattr(mat, attr, val)
            except Exception:
                pass
    return mat


def build_paper_document(frame_end: int, vd: dict, target_empty):
    """Archival paper document on a dark desk: taped contract sheet, slam-down rubber stamp,
    slow camera push-in with depth of field. Textures come from the HTML engine (build_assets.mjs)."""
    scene = bpy.context.scene
    contract_img = vd.get("contractImage")
    stamp_img = vd.get("stampImage")
    if not contract_img or not Path(contract_img).exists():
        raise RuntimeError("paper_document needs visual_data.contractImage (PNG).")

    # swap the default metallic studio for a dark desk + warm practical light
    for obj in list(bpy.data.objects):
        if obj.name in ("KeyLight", "RimLight", "FillLight"):
            bpy.data.objects.remove(obj, do_unlink=True)
    desk = bpy.data.objects["StudioFloor"]
    desk.location.z = -0.03
    desk.data.materials.clear()
    desk.data.materials.append(make_material("DeskMat", (0.035, 0.026, 0.02), metallic=0.0, roughness=0.55))

    def add_light(name, kind, loc, energy, color, size=3.0, spot_deg=None):
        ldata = bpy.data.lights.new(name=name, type=kind)
        ldata.energy = energy
        ldata.color = color
        if kind == "AREA":
            ldata.size = size
        if kind == "SPOT":
            ldata.spot_size = math.radians(spot_deg or 55)
            ldata.spot_blend = 0.9
        lobj = bpy.data.objects.new(name, ldata)
        bpy.context.collection.objects.link(lobj)
        lobj.location = loc
        c = lobj.constraints.new("TRACK_TO")
        c.target = target_empty
        c.track_axis = "TRACK_NEGATIVE_Z"
        c.up_axis = "UP_Y"
        return lobj

    add_light("DeskLamp", "SPOT", (-2.6, -2.4, 3.6), 1500, (1.0, 0.78, 0.52), spot_deg=60)
    add_light("CoolFill", "AREA", (3.5, 2.5, 2.5), 90, (0.55, 0.7, 1.0), size=4.0)

    w, h = 3.0, 3.88
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=36, y_subdivisions=46, size=1.0, location=(0, 0, 0.0))
    paper = bpy.context.active_object
    paper.name = "ContractPaper"
    paper.scale = (w, h, 1.0)
    bpy.ops.object.transform_apply(scale=True)
    for v in paper.data.vertices:
        nx, ny = v.co.x / w, v.co.y / h
        curl = max(0.0, (nx + ny) - 0.55) ** 2 * 0.55
        v.co.z = 0.012 * math.sin(nx * 7.0 + ny * 3.0) + curl
    paper.rotation_euler = (0, 0, math.radians(-3.5))
    paper.data.materials.append(_image_material("ContractMat", contract_img))
    bpy.ops.object.shade_smooth()

    # a second sheet peeking out from underneath, for depth
    bpy.ops.mesh.primitive_plane_add(size=1.0, location=(0.35, -0.2, -0.012))
    under = bpy.context.active_object
    under.scale = (w * 0.98, h * 0.98, 1.0)
    under.rotation_euler = (0, 0, math.radians(5.5))
    under.data.materials.append(make_material("UnderMat", (0.62, 0.56, 0.44), roughness=0.9))

    # tape strips on the top corners
    tape_mat = make_material("TapeMat", (0.86, 0.78, 0.55), roughness=0.4)
    for sx in (-1, 1):
        bpy.ops.mesh.primitive_plane_add(size=1.0, location=(sx * (w / 2 - 0.12), h / 2 - 0.1, 0.02))
        tape = bpy.context.active_object
        tape.scale = (0.62, 0.2, 1.0)
        tape.rotation_euler = (0, 0, math.radians(38 * sx))
        tape.data.materials.append(tape_mat)

    # target drifts down the page as the camera pushes in
    target_empty.location = (0.0, 0.55, 0.0)
    target_empty.keyframe_insert("location", frame=1)
    target_empty.location = (0.1, -0.9, 0.0)
    target_empty.keyframe_insert("location", frame=frame_end)

    # rubber stamp that slams down on a word cue
    if stamp_img and Path(stamp_img).exists():
        fps_stamp = float(vd.get("stampAt") or 8.1)
        f0 = max(2, min(frame_end - 6, round(fps_stamp * FPS)))
        bpy.ops.mesh.primitive_plane_add(size=1.0, location=(0.15, -1.05, 0.5))
        stamp = bpy.context.active_object
        stamp.name = "PigeonStamp"
        stamp.scale = (2.5, 1.083, 1.0)
        stamp.rotation_euler = (0, 0, math.radians(-9))
        stamp.data.materials.append(_image_material("StampMat", stamp_img, roughness=0.6, with_alpha=True))
        stamp.hide_render = True
        stamp.keyframe_insert("hide_render", frame=1)
        key = [
            (f0 - 1, 0.55, 1.55, True),
            (f0, 0.04, 1.0, False),
            (f0 + 2, 0.022, 1.06, False),
            (f0 + 5, 0.013, 1.0, False),
        ]
        for frame, z, sc, hidden in key:
            stamp.location.z = z
            stamp.scale = (2.5 * sc, 1.083 * sc, 1.0)
            stamp.hide_render = hidden
            stamp.keyframe_insert("location", index=2, frame=frame)
            stamp.keyframe_insert("scale", frame=frame)
            stamp.keyframe_insert("hide_render", frame=frame)
        # thump: tiny camera-target jolt on impact (on top of the drift keys set above)
        def drift(f):
            t = (f - 1) / max(1, frame_end - 1)
            return (0.0 + 0.1 * t, 0.55 + (-0.9 - 0.55) * t, 0.0)
        for frame, dx, dy in ((f0 - 1, 0.0, 0.0), (f0, 0.035, -0.06), (f0 + 5, 0.0, 0.0)):
            bx, by, bz = drift(frame)
            target_empty.location = (bx + dx, by + dy, bz)
            target_empty.keyframe_insert("location", frame=frame)

    return paper


def build_glb_showcase(glb_path: str):
    path_obj = Path(glb_path)
    if not path_obj.exists():
        raise FileNotFoundError(f"GLB asset not found at {path_obj}")
    bpy.ops.import_scene.gltf(filepath=str(path_obj))
    imported = [obj for obj in bpy.context.selected_objects]
    return imported[0] if imported else None


def main() -> int:
    args = parse_args()
    spec = json.loads(Path(args.spec).resolve().read_text(encoding="utf-8"))
    out_mp4 = Path(args.output).resolve()
    out_mp4.parent.mkdir(parents=True, exist_ok=True)

    duration = float(spec.get("duration_seconds") or 4.0)
    frame_end = max(24, math.ceil(duration * FPS))
    visual_type = str(spec.get("visual_type") or "core_orbit").lower()
    vd = spec.get("visual_data") or {}
    label = str(spec.get("on_screen_text") or "VIDEO STUDIO")
    ffmpeg_bin = resolve_ffmpeg_binary()

    with tempfile.TemporaryDirectory(prefix="blender_render_") as tmp_dir:
        frames_dir = Path(tmp_dir) / "frames"
        frames_dir.mkdir(parents=True, exist_ok=True)
        bg_rgb = (0.004, 0.008, 0.018) if visual_type in ("film_city", "paper_document") else (0.012, 0.018, 0.032)
        bg_str = 0.25 if visual_type in ("film_city", "paper_document") else 0.75
        scene, target_empty = setup_studio_scene(frame_end, frames_dir, bg_rgb=bg_rgb, bg_strength=bg_str)

        focus_obj = None
        if visual_type == "data_pillars":
            focus_obj = build_data_pillars(frame_end, vd)
        elif visual_type == "text_reveal":
            focus_obj = build_text_reveal(frame_end, label)
        elif visual_type == "film_city":
            focus_obj = build_film_city(frame_end, target_empty)
        elif visual_type == "clay_reveal":
            focus_obj = build_clay_reveal(frame_end)
        elif visual_type == "particle_field":
            focus_obj = build_particle_field(frame_end)
        elif visual_type == "paper_document":
            focus_obj = build_paper_document(frame_end, vd, target_empty)
        elif visual_type == "glb_showcase" and vd.get("glbPath"):
            focus_obj = build_glb_showcase(str(vd["glbPath"]))
        else:
            focus_obj = build_core_orbit(frame_end)

        cam_data = bpy.data.cameras.new("HeroCam")
        cam_data.lens = 34 if visual_type == "film_city" else (50 if visual_type == "paper_document" else 42)
        if focus_obj is not None:
            cam_data.dof.use_dof = True
            cam_data.dof.focus_object = focus_obj
            cam_data.dof.aperture_fstop = 2.8
        cam_obj = bpy.data.objects.new("HeroCam", cam_data)
        bpy.context.collection.objects.link(cam_obj)
        scene.camera = cam_obj

        track = cam_obj.constraints.new("TRACK_TO")
        track.target = target_empty
        track.track_axis = "TRACK_NEGATIVE_Z"
        track.up_axis = "UP_Y"

        if visual_type == "text_reveal":
            add_handheld_camera_keyframes(cam_obj, (1.6, -7.2, 1.35), (0.35, -5.8, 0.85), frame_end, amp=0.05)
        elif visual_type == "film_city":
            add_handheld_camera_keyframes(cam_obj, (0.6, -6.5, 3.6), (-0.4, 14.5, 1.4), frame_end, amp=0.22)
        elif visual_type == "clay_reveal":
            add_handheld_camera_keyframes(cam_obj, (6.2, -6.4, 3.2), (2.4, -5.4, 1.8), frame_end, amp=0.08)
        elif visual_type == "paper_document":
            add_handheld_camera_keyframes(cam_obj, (1.3, -4.6, 4.4), (0.15, -2.9, 3.3), frame_end, amp=0.025)
        else:
            add_handheld_camera_keyframes(cam_obj, (5.6, -6.0, 2.2), (1.8, -4.6, 1.35), frame_end, amp=0.09)

        bpy.ops.render.render(animation=True)

        proc = subprocess.run(
            [
                ffmpeg_bin,
                "-y",
                "-framerate",
                str(FPS),
                "-i",
                str(frames_dir / "frame_%04d.png"),
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "18",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                str(out_mp4),
            ],
            capture_output=True,
            text=True,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg encode failed for Blender output: {proc.stderr.strip()}")

    print(f"Blender 3D clip ready: {out_mp4}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
