"""
Re-run the lift on a lift-INPUT recording, offline: no camera, no person, no image.

    <gesture home>/venv/Scripts/python.exe tools/relift.py <recording.lift.jsonl>
        [--set NAME=VALUE ...]   override a threshold for this run, e.g. --set MODEL_AGREE_MM=45
                                 (a constant of perception/lift.py or perception/pipeline.py, by name)
        [--bins 5] [--json]

A lift-input recording is what `python -m gesture_daemon run --record-lift` (or
`tools/gesture-live.py --record-lift`) writes under %APPDATA%/SkynetOS/gesture/sessions/: per frame
and per hand, the landmark model's 21 image points, relative depths and score, the intrinsics, and
the 5 x 5 depth readings the lift sampled at each landmark (gesture_daemon/liftrec.py says exactly
what, and why no image can be made from it).

Every recorded detection goes through the SAME code the daemon runs between the model and the wire
(`HandLifter`: lift.py, the running bone reference, the hand's size, the refusal of what is not a
hand), in order, building up the same state. What comes out is printed as the same report
`tools/analyze_recording.py` prints for a HandFrame recording, so a threshold can be changed and
its effect on confidence, measured depth, size and omissions read off without recording again.

Three things only a lift-input recording can say are printed after it:

    replay check     how exactly this run reproduces the lift that was recorded live (with no --set
                     it should be exact; with one, it is the count of what the change moved)
    depth, by joint  for each joint, how often its depth was measured and, when not, WHICH rule
                     refused the reading: too few samples near the palm, more than MODEL_AGREE_MM
                     from the model, or a broken bone
    model depth      the landmark model's relative depth against the camera's, at joints the camera
                     could read, in frames where the hand is OPEN in the picture (a folded finger
                     hides its own joints, and the camera then reads the knuckle in front of them):
                     the slope says whether the model's depth is metric (1.0), and it is the number
                     the fallback for unmeasured joints stands on
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from analyze_recording import JOINT_NAMES, Report, notes_text  # noqa: E402
from gesture_daemon import liftrec, wire_bounds  # noqa: E402
from gesture_daemon.perception import lift  # noqa: E402
from gesture_daemon.perception import pipeline as perception  # noqa: E402
from gesture_daemon.pipeline import HandIds  # noqa: E402
from gesture_daemon.types import PALM_ANCHORS  # noqa: E402

_ANCHORS = list(PALM_ANCHORS)
_OTHERS = [j for j in range(21) if j not in _ANCHORS]
#: Short words for lift.WHY_*, for a table column.
WHY_SHORT = ('measured', 'no anchor', 'few samples', 'model disagrees', 'breaks bone')
#: A finger is "open in the picture" when knuckle to tip is this share of its three bones' length, in pixels.
OPEN_IN_PICTURE = 0.93
_FINGERS = ((5, 6, 7, 8), (9, 10, 11, 12), (13, 14, 15, 16), (17, 18, 19, 20))


def open_in_picture(image: np.ndarray, width: int, height: int) -> bool:
    """All four fingers straight in the IMAGE: no joint is hidden behind another. Depth is not consulted."""
    px = np.asarray(image, dtype=np.float64) * (width, height)
    for chain in _FINGERS:
        pts = px[list(chain)]
        total = float(np.linalg.norm(np.diff(pts, axis=0), axis=1).sum())
        if total <= 1e-6 or float(np.linalg.norm(pts[-1] - pts[0])) / total < OPEN_IN_PICTURE:
            return False
    return True


def apply_overrides(pairs: list[str]) -> list[str]:
    """`NAME=VALUE` onto lift.py or perception/pipeline.py, cast to the type the constant already has. Returns what was set."""
    done = []
    for pair in pairs:
        name, sep, text = pair.partition('=')
        name = name.strip()
        module = lift if hasattr(lift, name) else perception if hasattr(perception, name) else None
        if not sep or module is None or not name.isupper():
            raise SystemExit(f'--set {pair}: not NAME=VALUE for a constant of perception/lift.py or perception/pipeline.py')
        old = getattr(module, name)
        if isinstance(old, bool):
            value = text.strip().lower() in ('1', 'true', 'yes', 'on')
        elif isinstance(old, int):
            value = int(text)
        elif isinstance(old, float):
            value = float(text)
        else:
            raise SystemExit(f'--set {name}: only numbers and booleans can be overridden')
        setattr(module, name, value)
        done.append(f'{module.__name__.rsplit(".", 1)[-1]}.{name}: {old} -> {value}')
    return done


class Diagnostics:
    """What only the lift's inputs can say: the replay check, why each depth was refused, and the model's depth scale."""

    def __init__(self) -> None:
        self.hands = 0
        self.why = np.zeros((21, len(lift.WHY_NAMES)), dtype=np.int64)
        self.measured_same = 0
        self.joints_compared = 0
        self.dz_mm: list[float] = []
        self.kept_changed = 0
        self.model_x: list[float] = []
        self.camera_y: list[float] = []
        self.open_hands = 0
        self.disagree_mm: list[float] = []
        self.windows_filled: list[float] = []

    def add(self, recorded: dict, lifted: lift.LiftResult, kept: bool, is_open: bool = True) -> None:
        self.hands += 1
        for j in range(21):
            self.why[j, int(lifted.why[j])] += 1
        out = recorded.get('out') or {}
        if len(out.get('measured', [])) == 21 and len(out.get('z_mm', [])) == 21:
            was = np.asarray(out['measured'], dtype=bool)
            self.measured_same += int((was == lifted.depth_valid).sum())
            self.joints_compared += 21
            self.dz_mm.extend(np.abs(np.asarray(out['z_mm'], dtype=np.float64) - lifted.joints[:, 2].astype(np.float64) * 1e3).tolist())
            self.kept_changed += bool(recorded.get('kept', True)) != kept
        if lifted.windows_mm is not None:
            self.windows_filled.append(float(lift.windows_valid(lifted.windows_mm.astype(np.float32)).mean()))
        if lifted.anchor_ok and lifted.has_model_depth:
            seen = np.isfinite(lifted.window_z_m)
            self.open_hands += is_open
            if is_open and seen[_ANCHORS].sum() >= 3:
                x0 = float(np.mean(lifted.model_z_m[_ANCHORS][seen[_ANCHORS]]))
                y0 = float(np.mean(lifted.window_z_m[_ANCHORS][seen[_ANCHORS]]))
                for j in _OTHERS:
                    if seen[j]:
                        self.model_x.append(float(lifted.model_z_m[j]) - x0)
                        self.camera_y.append(float(lifted.window_z_m[j]) - y0)
            refused = lifted.why == lift.WHY_MODEL_DISAGREES
            self.disagree_mm.extend((np.abs(lifted.window_z_m[refused] - lifted.model_z_m[refused]) * 1e3).tolist())

    def figures(self) -> dict:
        out: dict = {'hands': self.hands}
        if self.joints_compared:
            dz = np.asarray(self.dz_mm)
            out['replay'] = {
                'joints': self.joints_compared, 'measured_flag_same_pct': 100.0 * self.measured_same / self.joints_compared,
                'depth_within_0_02_mm_pct': float((dz <= 0.02).mean() * 100), 'depth_diff_max_mm': float(dz.max()),
                'kept_changed': int(self.kept_changed),
            }
        total = np.maximum(self.why.sum(axis=1, keepdims=True), 1)
        out['why_pct'] = (self.why / total * 100).tolist()
        if self.windows_filled:
            out['window_readings_valid_pct'] = float(np.mean(self.windows_filled) * 100)
        x, y = np.asarray(self.model_x), np.asarray(self.camera_y)
        out['open_hands'] = int(self.open_hands)
        # A slope needs a spread of depths to stand on: a hand flat to the lens says nothing about depth scale.
        if x.size >= 50 and float(np.std(x)) >= 0.004:
            slope, intercept = np.polyfit(x, y, 1)                # with an intercept: skin over a finger is not skin over a palm
            residual = np.abs(y - x)
            out['model_depth'] = {
                'pairs': int(x.size), 'slope': float(slope), 'intercept_mm': float(intercept * 1e3),
                'model_spread_mm': float(np.std(x) * 1e3),
                'residual_mm_p50': float(np.median(residual) * 1e3), 'residual_mm_p95': float(np.percentile(residual, 95) * 1e3),
                'beyond_agree_pct': float((residual * 1e3 > lift.MODEL_AGREE_MM).mean() * 100),
            }
        if self.disagree_mm:
            d = np.asarray(self.disagree_mm)
            out['model_disagreement_mm'] = {'n': int(d.size), 'p50': float(np.median(d)), 'p95': float(np.percentile(d, 95))}
        return out

    def text(self) -> str:
        f = self.figures()
        lines = [f'-- what only the lift\'s inputs can say ({f["hands"]} recorded detections)']
        if 'replay' in f:
            r = f['replay']
            lines.append(f'   replay check: of {r["joints"]} joints, measured-or-not is the same as when recorded live in '
                         f'{r["measured_flag_same_pct"]:.2f} %; depth within 0.02 mm in {r["depth_within_0_02_mm_pct"]:.2f} % '
                         f'(largest difference {r["depth_diff_max_mm"]:.2f} mm); kept-or-omitted changed for {r["kept_changed"]} detections')
        if 'window_readings_valid_pct' in f:
            lines.append(f'   depth readings in the windows that were real readings: {f["window_readings_valid_pct"]:.1f} %')
        lines.append('   depth, by joint (per cent of detections): measured, or the rule that refused the reading')
        lines.append('     joint        ' + ''.join(f'{name:>17}' for name in WHY_SHORT))
        for j, name in enumerate(JOINT_NAMES):
            lines.append(f'     {j:2d} {name:<8} ' + ''.join(f'{v:17.1f}' for v in f['why_pct'][j]))
        lines.append('     (no anchor: no depth image, or no palm depth to gate against. few samples: under '
                     f'{lift.MIN_WINDOW_SAMPLES} of 25 readings within {lift.FINGER_GATE_M * 100:.0f} cm of the palm. model disagrees: over '
                     f'{lift.MODEL_AGREE_MM:g} mm from where the anchored model puts the joint. breaks bone: over {lift.BONE_TOLERANCE * 100:.0f} % off its bone.)')
        if 'model_depth' in f:
            m = f['model_depth']
            lines.append(f'   model depth against the camera\'s, in the {f["open_hands"]} detections with the hand open in the picture: '
                         f'{m["pairs"]} joints the camera could read, both taken relative to the palm:')
            lines.append(f'     camera = {m["slope"]:.2f} x model {m["intercept_mm"]:+.1f} mm (least squares; the model\'s depths spread '
                         f'{m["model_spread_mm"]:.0f} mm). A slope of 1.00 is a metric model depth. UNDER 1 the model exaggerates depth, '
                         f'and every joint that falls back to it is hung too far from the palm.')
            lines.append(f'     |camera - model| at those joints: median {m["residual_mm_p50"]:.1f} mm, 95th percentile {m["residual_mm_p95"]:.1f} mm; '
                         f'over MODEL_AGREE_MM ({lift.MODEL_AGREE_MM:g} mm, so refused as a reading) in {m["beyond_agree_pct"]:.1f} %')
        else:
            lines.append(f'   model depth against the camera\'s: not enough to say ({f["open_hands"]} detections with the hand open in the '
                         f'picture, {len(self.model_x)} readable joints; it needs an open hand tilted toward or away from the lens)')
        if 'model_disagreement_mm' in f:
            d = f['model_disagreement_mm']
            lines.append(f'   readings refused for disagreeing with the model: {d["n"]}, by a median {d["p50"]:.1f} mm (95th percentile {d["p95"]:.1f})')
        return '\n'.join(lines)


def relift(path: Path, bins: float = 5.0) -> tuple[Report, dict, Diagnostics, dict]:
    """A whole recording through the daemon's own lifter. Returns (report, notes, diagnostics, header)."""
    lifter = perception.HandLifter()
    ids = HandIds()
    report = Report(f'{path}  RE-LIFTED offline from the recorded inputs', bins)
    diagnostics = Diagnostics()
    left_out: Counter = Counter()
    header: dict = {}
    intrinsics = None
    for kind, item in liftrec.read_recording(path):
        if kind == 'header':
            header = item
            continue
        if kind == 'intrinsics':
            intrinsics = item
            continue
        if intrinsics is None:
            raise SystemExit(f'{path}: a frame before any intrinsics line')
        kept = []
        for recorded in item.get('hands', []):
            obs, lifted = lifter.lift(recorded['image'], recorded['rel'], recorded['side'], recorded['score'], None, intrinsics,
                                      intrinsics.width, intrinsics.height, windows_mm=recorded['win'])
            ok = obs is not None
            if ok:
                why = wire_bounds.hand_fits(obs.conf, obs.joints, obs.joint_conf, obs.image, obs.palm, obs.palm_normal, obs.size_m)
                if why is not None:
                    left_out[why] += 1
                    ok = False
            diagnostics.add(recorded, lifted, ok, open_in_picture(recorded['image'], intrinsics.width, intrinsics.height))
            if ok:
                kept.append(obs)
        seg = item.get('seg') or {}
        hand_ids = ids.assign([np.asarray(o.palm, dtype=np.float64) for o in kept], int(item['t_capture_ns']))
        report.add({
            'type': 'frame', 'v': 1, 'seq': int(item['seq']), 'device': 'relift', 't_capture_ns': int(item['t_capture_ns']),
            't_emit_ns': int(item['t_capture_ns']), 'fps': 0.0, 'frame': 'camera',
            'presence': bool(seg.get('presence', bool(kept))), 'watch': None,
            'hands': [{
                'id': hid, 'side': o.side, 'watch': False, 'conf': round(float(o.conf), 4),
                'joints': np.round(o.joints.astype(np.float64), 5).tolist(),
                'joint_conf': np.round(o.joint_conf.astype(np.float64), 4).tolist(),
                'depth_valid': [bool(b) for b in o.depth_valid], 'image': np.round(o.image.astype(np.float64), 5).tolist(),
                'palm': np.round(o.palm.astype(np.float64), 5).tolist(),
                'palm_normal': np.round(np.asarray(o.palm_normal, dtype=np.float64), 5).tolist(),
                'size_m': round(float(o.size_m), 5),
            } for o, hid in zip(kept, hand_ids)],
        })
    notes = {'left_out': dict(left_out) | {f'perception:{k}': v for k, v in lifter.omitted_why.items()},
             'learned': lifter.learned()}
    return report, notes, diagnostics, header


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='Re-run the lift on a lift-input recording, offline, and report what it gives.')
    parser.add_argument('recording')
    parser.add_argument('--set', action='append', default=[], metavar='NAME=VALUE',
                        help='override a constant of perception/lift.py or perception/pipeline.py for this run (repeatable)')
    parser.add_argument('--bins', type=float, default=5.0, help='seconds per row of the size-over-time table')
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args(argv)
    path = Path(args.recording)
    if not path.is_file():
        print(f'not a file: {path}', file=sys.stderr)
        return 2
    changed = apply_overrides(args.set)
    try:
        report, notes, diagnostics, header = relift(path, args.bins)
    except liftrec.RecorderError as e:
        print(str(e), file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(dict(report.figures(), notes=notes, inputs=diagnostics.figures(), overrides=changed)))
        return 0
    print(f'recording: {header.get("format")} v{header.get("v")}, made by daemon {header.get("daemon")} ({header.get("label")}). '
          f'Numbers only: {str(header.get("not_an_image", ""))[:60]}...')
    print('thresholds as in the code' if not changed else 'thresholds OVERRIDDEN for this run: ' + '; '.join(changed))
    print()
    print(report.text())
    print(notes_text(notes))
    print()
    print(diagnostics.text())
    return 0


if __name__ == '__main__':
    sys.exit(main())
