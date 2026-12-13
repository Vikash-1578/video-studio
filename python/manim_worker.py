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
    Create,
    FadeIn,
    FadeOut,
    GrowFromEdge,
    Indicate,
    RoundedRectangle,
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

    def construct(self) -> None:
        self.camera.background_color = "#070a10"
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
