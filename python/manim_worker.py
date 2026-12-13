import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from manim import (
    BLUE_C,
    DOWN,
    GOLD,
    GREEN_C,
    UP,
    WHITE,
    Axes,
    Circle,
    Create,
    FadeIn,
    FadeOut,
    GrowFromCenter,
    GrowFromEdge,
    Indicate,
    Line,
    LEFT,
    RIGHT,
    Rectangle,
    RoundedRectangle,
    VMobject,
    Scene,
    Text,
    VGroup,
    Write,
    config as manim_config,
)


def resolve_ffmpeg_binary() -> str:
    env_bin = os.environ.get("FFMPEG_PATH")
    if env_bin and Path(env_bin).exists():
        return env_bin
    sys_ffmpeg = shutil.which("ffmpeg")
    if sys_ffmpeg:
        return sys_ffmpeg
    raise RuntimeError("ffmpeg binary not found in FFMPEG_PATH or PATH.")


class StudioManimScene(Scene):
    """Data-driven Manim scene supporting bar_chart, line_graph, and equation_reveal."""

    def __init__(self, spec: dict, **kwargs):
        self.spec = spec
        super().__init__(**kwargs)


    def _timeline_reveal(self, vd: dict, duration: float) -> None:
        """Vox-style paper timeline: cream table, torn colour sheets, red timeline strip,
        dark label badges, a stamp that slams on the second date and a closing question."""
        import numpy as np

        CREAM, INK, RED, TEAL, OCHRE = "#ECDFC2", "#221C17", "#B32A1C", "#2F7F7A", "#C65F3A"
        self.camera.background_color = CREAM
        clock = {"t": 0.0}

        def play(*anims, run_time=0.5, **kw):
            self.play(*anims, run_time=run_time, **kw)
            clock["t"] += run_time

        def hold_until(t_target):
            if t_target > clock["t"]:
                self.wait(t_target - clock["t"])
                clock["t"] = t_target

        def sheet(cx, cy, w, h, color, rot):
            fringe = Rectangle(width=w + 0.16, height=h + 0.16, fill_color="#FBF6E8", fill_opacity=1, stroke_width=0)
            body = Rectangle(width=w, height=h, fill_color=color, fill_opacity=1, stroke_width=0)
            g = VGroup(fringe, body).rotate(rot).move_to([cx, cy, 0])
            return g

        def badge(text, size=44, fill="#2A2A2A", color=WHITE):
            label = Text(text, font="Impact", font_size=size, color=color)
            box = RoundedRectangle(corner_radius=0.18, width=label.width + 0.9, height=label.height + 0.5,
                                   fill_color=fill, fill_opacity=1, stroke_color="#555555", stroke_width=2)
            label.move_to(box.get_center())
            return VGroup(box, label)

        def slip(text, size=30, width_max=5.6):
            t = Text(text, font="Courier New", font_size=size, color=INK, weight="BOLD")
            if t.width > width_max:
                t.scale_to_fit_width(width_max)
            card = Rectangle(width=t.width + 0.5, height=t.height + 0.4, fill_color="#F6EEDB", fill_opacity=1,
                             stroke_color="#CDBF9D", stroke_width=2)
            t.move_to(card.get_center())
            return VGroup(card, t)

        left_sheet = sheet(-3.55, 0.85, 6.3, 4.1, TEAL, -0.03)
        right_sheet = sheet(3.55, 0.85, 6.3, 4.1, OCHRE, 0.03)
        y_line = -2.0
        strip = Line([-6.7, y_line, 0], [6.7, y_line, 0], color=RED, stroke_width=18)
        t43 = Text(str(vd.get("leftYear") or "1943"), font="Courier New", font_size=34, color=INK, weight="BOLD").move_to([-3.55, y_line - 0.55, 0])
        t44 = Text(str(vd.get("rightYear") or "1944"), font="Courier New", font_size=34, color=INK, weight="BOLD").move_to([3.55, y_line - 0.55, 0])
        dot43 = Circle(radius=0.2, fill_color=CREAM, fill_opacity=1, stroke_color=INK, stroke_width=6).move_to([-3.55, y_line, 0])
        dot44 = Circle(radius=0.2, fill_color=RED, fill_opacity=1, stroke_color=INK, stroke_width=6).move_to([3.55, y_line, 0])

        play(FadeIn(left_sheet, shift=RIGHT * 0.6), FadeIn(right_sheet, shift=LEFT * 0.6), run_time=0.45)
        play(Create(strip), run_time=0.7)
        play(FadeIn(dot43), FadeIn(t43), run_time=0.3)

        # 1943: it worked
        left_title = badge(str(vd.get("leftTitle") or "IT WORKED"), 62)
        left_title.move_to([-3.55, 1.65, 0])
        check_ring = Circle(radius=0.55, fill_color="#2E9E5B", fill_opacity=1, stroke_color=WHITE, stroke_width=6)
        check = VMobject(color=WHITE, stroke_width=14)
        check.set_points_as_corners([[-0.25, 0.02, 0], [-0.07, -0.2, 0], [0.28, 0.24, 0]])
        check_icon = VGroup(check_ring, check).move_to([-3.55, 0.3, 0])
        desc_l = slip(str(vd.get("leftDesc") or "The birds passed every test the Navy ran."), 24, 5.4).move_to([-3.55, -0.75, 0])
        play(GrowFromCenter(left_title), run_time=0.35)
        play(FadeIn(check_icon, scale=0.4), FadeIn(desc_l, shift=UP * 0.2), run_time=0.4)

        # 1944: shut down (slams on the word "shut")
        hold_until(1.55)
        play(FadeIn(dot44), FadeIn(t44), run_time=0.2)
        stamp_txt = Text(str(vd.get("rightTitle") or "SHUT DOWN"), font="Impact", font_size=92, color=RED)
        stamp_box = Rectangle(width=stamp_txt.width + 0.7, height=stamp_txt.height + 0.55, stroke_color=RED, stroke_width=12, fill_color=CREAM, fill_opacity=0.55)
        stamp = VGroup(stamp_box, stamp_txt).rotate(-0.14).move_to([3.55, 1.25, 0]).scale(2.4)
        stamp.set_opacity(0)
        self.add(stamp)
        stamp.set_opacity(1)
        play(stamp.animate.scale(1 / 2.4), run_time=0.16, rate_func=lambda x: x * x)
        play(stamp.animate.scale(1.06), run_time=0.07)
        play(stamp.animate.scale(1 / 1.06), run_time=0.07)
        desc_r = slip(str(vd.get("rightDesc") or "Not because it failed. So why?"), 24, 5.4).move_to([3.55, -0.75, 0])
        play(FadeIn(desc_r, shift=UP * 0.2), run_time=0.4)

        # "Not because it failed."
        hold_until(2.8)
        stmt = Text("NOT BECAUSE IT FAILED.", font="Courier New", font_size=46, color=INK, weight="BOLD").move_to([-1.4, -3.45, 0])
        play(Write(stmt), run_time=1.0)
        hold_until(6.3)
        why = Text("WHY?", font="Impact", font_size=84, color=RED).move_to([5.3, -3.2, 0]).scale(2.2)
        why.set_opacity(1)
        self.add(why)
        play(why.animate.scale(1 / 2.2), run_time=0.22, rate_func=lambda x: x * x)
        remaining = max(0.0, duration - clock["t"])
        if remaining > 0.6:
            play(Indicate(why, scale_factor=1.12, color=RED), run_time=min(0.8, remaining - 0.1))

    def construct(self) -> None:
        self.camera.background_color = "#070a10"
        if str(self.spec.get("visual_type") or "").lower() == "timeline_reveal":
            self._timeline_reveal(self.spec.get("visual_data") or {}, float(self.spec.get("duration_seconds") or 4.0))
            return
        visual_type = str(self.spec.get("visual_type") or "bar_chart").lower()
        vd = self.spec.get("visual_data") or {}
        title_str = str(vd.get("heading") or self.spec.get("on_screen_text") or "DATA ANALYSIS")
        duration = float(self.spec.get("duration_seconds") or 4.0)

        header = Text(title_str[:56], font_size=40, color=WHITE, weight="BOLD").to_edge(UP, buff=0.55)
        if header.width > 12.2:
            header.scale_to_fit_width(12.2)
        self.play(FadeIn(header, shift=DOWN * 0.25), run_time=0.55)

        if visual_type == "line_graph":
            points = vd.get("values") or [12, 28, 45, 74, 100]
            points = [float(x) for x in points]
            max_y = max(max(points), 1.0) * 1.2
            axes = Axes(
                x_range=[0, max(len(points) - 1, 1), 1],
                y_range=[0, max_y, max(round(max_y / 4), 1)],
                x_length=9.5,
                y_length=4.4,
                axis_config={"color": "#64748b", "include_numbers": False},
            ).shift(DOWN * 0.3)

            xs = list(range(len(points)))
            graph = axes.plot_line_graph(
                x_values=xs,
                y_values=points,
                line_color="#38bdf8",
                vertex_dot_radius=0.08,
                vertex_dot_style={"color": GOLD},
            )
            value_labels = VGroup(*[
                Text(f"{int(v) if v.is_integer() else round(v, 1)}", font_size=20, color=GOLD)
                .next_to(axes.c2p(x, v), UP, buff=0.18)
                for x, v in zip(xs, points)
            ])
            self.play(Create(axes), run_time=0.7)
            self.play(Create(graph), FadeIn(value_labels), run_time=max(1.0, min(2.2, duration - 1.8)))
            content_group = VGroup(axes, graph, value_labels)
        elif visual_type == "equation_reveal":
            expr = str(vd.get("equation") or "Impact = Demand x Speed")
            sub = str(vd.get("subtitle") or "")
            eq_text = Text(expr[:56], font_size=42, color=GOLD, weight="BOLD")
            if eq_text.width > 10.6:
                eq_text.scale_to_fit_width(10.6)
            box_w = min(12.4, max(10.5, eq_text.width + 1.4))
            card = RoundedRectangle(corner_radius=0.2, width=box_w, height=3.0, color="#38bdf8", stroke_width=3)
            card.set_fill("#0f172a", opacity=0.92)
            eq_text.move_to(card.get_center())
            group = VGroup(card, eq_text).shift(DOWN * 0.2)
            if sub:
                sub_text = Text(sub[:64], font_size=24, color="#cbd5e1").next_to(card, DOWN, buff=0.45)
                if sub_text.width > 12.0:
                    sub_text.scale_to_fit_width(12.0)
                group.add(sub_text)
            self.play(FadeIn(card), Write(eq_text), run_time=min(1.6, max(0.8, duration * 0.45)))
            if sub:
                self.play(FadeIn(group[-1]), run_time=0.5)
            content_group = group
        else:
            # Default: bar_chart built with Axes + Rectangles + Text (100% LaTeX-free)
            raw_vals = vd.get("values") or [18, 42, 68, 100]
            values = [float(v) for v in raw_vals]
            raw_labels = vd.get("labels") or [f"P{i+1}" for i in range(len(values))]
            bar_names = [str(lbl)[:14] for lbl in raw_labels[: len(values)]]
            max_val = max(max(values), 1.0) * 1.2
            step = max(round(max_val / 4), 1)
            axes = Axes(
                x_range=[0, len(values) + 1, 1],
                y_range=[0, max_val, step],
                x_length=9.6,
                y_length=4.2,
                axis_config={"color": "#64748b", "include_numbers": False},
                tips=False,
            ).shift(DOWN * 0.35)

            palette = [BLUE_C, "#38bdf8", GOLD, GREEN_C]
            bars = VGroup()
            x_labels = VGroup()
            val_labels = VGroup()
            origin_y = axes.c2p(0, 0)[1]

            for idx, (val, lbl) in enumerate(zip(values, bar_names)):
                col = palette[idx % len(palette)]
                x_pos = axes.c2p(idx + 1, 0)[0]
                top_y = axes.c2p(idx + 1, val)[1]
                bar_h = max(0.08, top_y - origin_y)
                bar = RoundedRectangle(
                    corner_radius=0.08,
                    width=1.25,
                    height=bar_h,
                    color=col,
                    stroke_width=2,
                )
                bar.set_fill(col, opacity=0.88)
                bar.move_to([x_pos, origin_y + bar_h / 2.0, 0])
                bars.add(bar)

                xl = Text(lbl, font_size=22, color="#cbd5e1").next_to([x_pos, origin_y, 0], DOWN, buff=0.25)
                x_labels.add(xl)

                vl = Text(
                    f"{int(val) if val.is_integer() else round(val, 1)}",
                    font_size=24,
                    color=WHITE,
                    weight="BOLD",
                ).next_to(bar, UP, buff=0.16)
                val_labels.add(vl)

            self.play(Create(axes), FadeIn(x_labels), run_time=0.6)
            self.play(GrowFromEdge(bars, DOWN), FadeIn(val_labels), run_time=max(0.9, min(1.8, duration - 1.6)))
            content_group = VGroup(axes, bars, x_labels, val_labels)

        elapsed = self.renderer.time
        remaining = max(0.3, duration - elapsed - 0.45)

        # Keep Manim alive during the narration hold with beat callouts + element highlights
        beats = self.spec.get("beats") or []
        highlight_target = content_group
        if remaining > 1.8 and len(beats) > 1:
            step_wait = remaining / max(1, len(beats) - 1)
            for idx, beat in enumerate(beats[1:], start=1):
                callout = str(beat.get("callout") or "").strip()[:36]
                pill = None
                if callout:
                    pill = Text(callout, font_size=22, color=GOLD, weight="BOLD").to_edge(DOWN, buff=0.45)
                    if pill.width > 10.5:
                        pill.scale_to_fit_width(10.5)
                    self.play(FadeIn(pill, shift=UP * 0.15), Indicate(highlight_target, scale_factor=1.03, color=GOLD), run_time=0.45)
                    hold_t = max(0.2, step_wait - 0.65)
                    self.wait(hold_t)
                    self.play(FadeOut(pill), run_time=0.2)
                else:
                    self.wait(step_wait)
        else:
            self.wait(remaining)

        self.play(FadeOut(header), FadeOut(content_group), run_time=0.4)


def render_manim_clip(spec: dict, output_path: Path) -> Path:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    duration = float(spec.get("duration_seconds") or 4.0)
    ffmpeg_bin = resolve_ffmpeg_binary()

    with tempfile.TemporaryDirectory(prefix="manim_render_") as tmp_dir:
        tmp_path = Path(tmp_dir)
        raw_mp4 = tmp_path / "raw_manim.mp4"

        manim_config.media_dir = str(tmp_path / "media")
        manim_config.pixel_width = 1920
        manim_config.pixel_height = 1080
        manim_config.frame_rate = 30
        manim_config.output_file = str(raw_mp4)
        manim_config.verbosity = "WARNING"

        scene = StudioManimScene(spec)
        scene.render()

        if not raw_mp4.exists():
            # Fallback search if Manim wrote into nested directory
            candidates = list(tmp_path.rglob("*.mp4"))
            if not candidates:
                raise RuntimeError("Manim did not produce an MP4 output.")
            raw_mp4 = candidates[0]

        # Normalize to exact 1920x1080 @ 30fps and exact scene duration
        vf = f"scale=1920:1080,fps=30,tpad=stop_mode=clone:stop_duration={duration},trim=duration={duration},setpts=PTS-STARTPTS"
        proc = subprocess.run(
            [
                ffmpeg_bin,
                "-y",
                "-i",
                str(raw_mp4),
                "-an",
                "-vf",
                vf,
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
                str(output_path),
            ],
            capture_output=True,
            text=True,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg normalization failed for Manim clip: {proc.stderr.strip()}")

    return output_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Video Studio Manim 1080p Scene Worker")
    parser.add_argument("--spec", required=True, help="Path to scene spec JSON")
    parser.add_argument("--output", required=True, help="Output MP4 path")
    args = parser.parse_args()

    try:
        spec = json.loads(Path(args.spec).resolve().read_text(encoding="utf-8"))
        out = render_manim_clip(spec, Path(args.output).resolve())
        print(f"Manim clip ready: {out}")
        return 0
    except Exception as exc:
        print(f"Manim worker failed: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
