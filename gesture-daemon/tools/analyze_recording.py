"""
What a HandFrame recording says about the lift, as numbers. No image is read and nothing is written.

    <gesture home>/venv/Scripts/python.exe tools/analyze_recording.py <recording.jsonl> [more.jsonl ...]
        [--bins 5]     seconds per row of the size-over-time table
        [--json]       the same figures as one JSON object per recording
        [--recheck]    after the report of what was RECORDED, the same report for what the daemon
                       would send NOW for those joints (see below)

A recording is one HandFrame v1 message per line, as `tools/gesture-live.py --record` writes them
under %APPDATA%/SkynetOS/gesture/sessions/. It holds only what the daemon SENT: joints, confidences,
sizes. So this tool can say what was wrong with the output and cannot re-run the lift; for that see
`tools/relift.py`, which reads a lift-INPUT recording and prints this same report.

--recheck goes as far as an output-only recording allows. The recorded joints, and which of them
were measured, are taken as they stand; everything the daemon decides ABOUT them is done again
with today's code, in order, with the state it would have built up: the running bone reference,
the bone check, `joint_conf`, the hand's size, and the refusal of what is not a hand. The hand's
confidence is the model's score, recovered by undoing the old halving. What it CANNOT show is
anything upstream of the joints: a changed bone reference also changes which depth readings the
lift accepts, so `depth_valid` and the joints themselves would differ in a live run.

The report, in the order the symptoms were met on 2026-11-30:

    hand.conf            its distribution, and how often it is under the control machine's floor
    joint_conf           per joint; how often each of lift.py's confidence constants appears
    depth_valid          the share of frames each joint's depth was measured
    size_m               over time; frozen runs; how far outside a human hand it goes
    bones                the 20 bone lengths recomputed from the recorded joints, and their spread
                         about their own median, so a tolerance can be judged against real hands
    pinch                how often the two fingertips are believable while they are together
    sanitiser            which field would make packages/shared/hand-frame-parse.ts refuse a frame
                         or drop a hand from it (until 2026-11-30 a dropped hand voided its frame)

`Report` is the accumulator both tools share: feed it decoded frames, ask it for text.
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

from gesture_daemon import wire_bounds  # noqa: E402
from gesture_daemon.perception import lift  # noqa: E402
from gesture_daemon.perception.pipeline import SIZE_SETTLING_FACTOR  # noqa: E402

#: The control machine's floors (packages/shared/gesture-os.ts DEFAULT_OS_CONFIG): a hand under
#: `minHandConf` is ignored, and a pinch is not believed when either tip is under `minTipConf`.
MIN_HAND_CONF = 0.5
MIN_TIP_CONF = 0.3
#: The pinch thresholds there, as thumb-tip-to-index-tip distance over hand size.
PINCH_ON = 0.15
PINCH_OFF = 0.25
THUMB_TIP, INDEX_TIP = 4, 8
#: What lift.py can put in `joint_conf`, by name, for the table of how often each appears.
CONF_NAMES = {
    'CONF_MEASURED': lift.CONF_MEASURED, 'CONF_MODEL_DEPTH': lift.CONF_MODEL_DEPTH,
    'CONF_FLAT_DEPTH': lift.CONF_FLAT_DEPTH, 'CONF_NO_ANCHOR': lift.CONF_NO_ANCHOR,
    'CONF_BONE_FAIL': lift.CONF_BONE_FAIL,
}
#: ...and each of those times the factor a hand carries while its size has not settled (perception/pipeline.py).
SETTLING_NAMES = {f'{name} x {SIZE_SETTLING_FACTOR} (size settling)': value * SIZE_SETTLING_FACTOR
                  for name, value in (('measured', lift.CONF_MEASURED), ('model depth', lift.CONF_MODEL_DEPTH))}
#: The frame-wide cap the lift used until 2026-11-30. Kept by value so an old recording still names it.
LEGACY_CONF_FRAME_FAIL = 0.5
#: ...the factor the hand's confidence was multiplied by on such a frame, and the value every joint
#: of a hand with no palm anchor carried. --recheck undoes the first and recognises the second.
LEGACY_LOW_CONFIDENCE_FACTOR = 0.5
LEGACY_CONF_NO_ANCHOR = 0.3
#: Reasons from wire_bounds.hand_refusals that mean "not 21 numbers": such a hand cannot be measured at all.
MALFORMED = {'hand:not-an-object', 'joints', 'joints:not-finite', 'joint_conf', 'joint_conf:range', 'depth_valid', 'conf', 'size_m'}
#: A human hand, wrist to middle fingertip along the bones, metres: for the "plausible" share only.
HUMAN_SIZE_M = (0.15, 0.23)
JOINT_NAMES = ('wrist', 'th-cmc', 'th-mcp', 'th-ip', 'TH-TIP', 'ix-mcp', 'ix-pip', 'ix-dip', 'IX-TIP', 'mi-mcp', 'mi-pip',
               'mi-dip', 'MI-TIP', 'ri-mcp', 'ri-pip', 'ri-dip', 'RI-TIP', 'li-mcp', 'li-pip', 'li-dip', 'LI-TIP')
_PARENT = np.array([b[0] for b in lift.BONES])
_CHILD = np.array([b[1] for b in lift.BONES])
_SIZE_BONES = np.array([lift.BONES.index((a, b)) for a, b in zip(lift.SIZE_CHAIN[:-1], lift.SIZE_CHAIN[1:])])


def _pct(values, qs=(0, 5, 25, 50, 75, 95, 100)) -> list[float]:
    arr = np.asarray(values, dtype=np.float64)
    return [float(v) for v in np.percentile(arr, qs)] if arr.size else [float('nan')] * len(qs)


def _fmt(values, scale=1.0, digits=2) -> str:
    return '  '.join(f'{v * scale:.{digits}f}' for v in values)


def _share(mask) -> float:
    arr = np.asarray(mask)
    return float(arr.mean()) * 100 if arr.size else float('nan')


def _longest_run(values: np.ndarray) -> tuple[int, float]:
    """(length, value) of the longest run of one identical value."""
    if values.size == 0:
        return 0, float('nan')
    change = np.flatnonzero(np.diff(values) != 0)
    starts = np.concatenate([[0], change + 1])
    ends = np.concatenate([change + 1, [values.size]])
    i = int(np.argmax(ends - starts))
    return int(ends[i] - starts[i]), float(values[starts[i]])


def open_frontal(joints: np.ndarray, normal: np.ndarray, depth_valid: np.ndarray) -> np.ndarray:
    """
    Which hand-frames show an open hand facing the lens with most of its depth measured: the frames
    a bone reference could honestly be learned from. The rule is lift.py's own (`reference_pose_ok`).
    """
    return np.array([lift.reference_pose_ok(j, n, v) for j, n, v in zip(joints, normal, depth_valid)], dtype=bool)


class Report:
    """Everything the report needs from a run of frames. `add(frame_dict)` then `text()` or `figures()`."""

    def __init__(self, label: str, bin_seconds: float = 5.0) -> None:
        self.label = label
        self.bin_seconds = bin_seconds
        self.frames = 0
        self.frames_with_hand = 0
        self.frames_with_two = 0
        self.presence_no_hand = 0
        self.seq: list[int] = []
        self.t_ns: list[int] = []
        self.sides: Counter = Counter()
        self.ids: set = set()
        self.refused_frames = 0              # frames the sanitiser would not take as sent: refused, or a hand dropped
        self.frames_refused_whole = 0        # ...of which the frame itself is malformed
        self.hands_dropped = 0               # hands the sanitiser would drop
        self.refusal_fields: Counter = Counter()
        self.refusal_values: dict[str, list[float]] = {}
        # one row per hand-frame
        self.h_t: list[int] = []
        self.h_conf: list[float] = []
        self.h_size: list[float] = []
        self.h_joints: list = []
        self.h_jconf: list = []
        self.h_valid: list = []
        self.h_normal: list = []
        self.h_bad: list[bool] = []          # this hand alone would be refused by the sanitiser

    # ------------------------------------------------------------------ feeding
    def add(self, frame: dict) -> None:
        if not isinstance(frame, dict) or frame.get('type') != 'frame':
            return
        self.frames += 1
        hands = frame.get('hands') or []
        self.frames_with_hand += len(hands) >= 1
        self.frames_with_two += len(hands) >= 2
        self.presence_no_hand += bool(frame.get('presence')) and not hands
        if isinstance(frame.get('seq'), int):
            self.seq.append(frame['seq'])
        t = frame.get('t_capture_ns') if isinstance(frame.get('t_capture_ns'), int) else 0
        self.t_ns.append(t)

        whole, dropped = wire_bounds.frame_refusals(frame), wire_bounds.frame_drops(frame)
        if whole or dropped:
            self.refused_frames += 1
            self.frames_refused_whole += bool(whole)
            self.hands_dropped += len({w.split('.', 1)[0] for w in dropped})
            for reason in sorted({w.split('.', 1)[-1] for w in whole + dropped}):
                self.refusal_fields[reason] += 1
        for hand in hands:
            hand_why = wire_bounds.hand_refusals(hand)
            for reason in hand_why:
                if reason.startswith('size_m') and isinstance(hand.get('size_m'), (int, float)):
                    self.refusal_values.setdefault(reason, []).append(float(hand['size_m']))
            if MALFORMED & set(hand_why):
                continue                                          # not 21 numbers: nothing to measure
            self.sides[hand.get('side')] += 1
            self.ids.add(hand.get('id'))
            self.h_t.append(t)
            self.h_conf.append(float(hand['conf']))
            self.h_size.append(float(hand['size_m']))
            self.h_joints.append(hand['joints'])
            self.h_jconf.append(hand['joint_conf'])
            self.h_valid.append(hand['depth_valid'])
            self.h_normal.append(hand.get('palm_normal') or [0.0, 0.0, -1.0])
            self.h_bad.append(bool(hand_why))

    # ------------------------------------------------------------------ figures
    def figures(self) -> dict:
        out: dict = {'label': self.label, 'frames': self.frames, 'hand_frames': len(self.h_conf)}
        t = np.asarray(self.t_ns, dtype=np.float64)
        out['span_s'] = float((t.max() - t.min()) / 1e9) if t.size > 1 else 0.0
        seq = np.asarray(self.seq, dtype=np.int64)
        out['seq_gaps'] = int((np.diff(seq) - 1).clip(min=0).sum()) if seq.size > 1 else 0
        out['frames_with_hand'] = int(self.frames_with_hand)
        out['frames_with_two'] = int(self.frames_with_two)
        out['presence_without_hand'] = int(self.presence_no_hand)
        out['sides'] = dict(self.sides)
        out['hand_ids'] = len(self.ids)
        out['refused_frames'] = int(self.refused_frames)
        out['frames_refused_whole'] = int(self.frames_refused_whole)
        out['hands_dropped'] = int(self.hands_dropped)
        out['refusal_fields'] = dict(self.refusal_fields)
        out['refusal_values'] = {k: _pct(v, (0, 50, 100)) for k, v in self.refusal_values.items()}
        if not self.h_conf:
            return out

        conf = np.asarray(self.h_conf)
        size = np.asarray(self.h_size)
        joints = np.asarray(self.h_joints, dtype=np.float64)
        jconf = np.asarray(self.h_jconf, dtype=np.float64)
        valid = np.asarray(self.h_valid, dtype=bool)
        normal = np.asarray(self.h_normal, dtype=np.float64)
        ht = (np.asarray(self.h_t, dtype=np.float64) - (t.min() if t.size else 0.0)) / 1e9

        out['hand_conf'] = {'pct': _pct(conf), 'under_floor_pct': _share(conf < MIN_HAND_CONF),
                            'at_or_over_floor_pct': _share(conf >= MIN_HAND_CONF)}
        first_low = np.flatnonzero(conf < MIN_HAND_CONF)
        out['hand_conf']['first_under_floor_at_hand_frame'] = int(first_low[0]) if first_low.size else None

        out['joint_conf'] = {
            'median': np.median(jconf, axis=0).tolist(),
            'under_tip_floor_pct': ((jconf < MIN_TIP_CONF).mean(axis=0) * 100).tolist(),
            'all_pct': _pct(jconf.reshape(-1)),
        }
        flat = np.round(jconf.reshape(-1), 4)
        named = {name: _share(flat == round(value, 4)) for name, value in (CONF_NAMES | SETTLING_NAMES).items()}
        named['0.5 (the frame-wide cap, until 2026-11-30)'] = _share(flat == LEGACY_CONF_FRAME_FAIL)
        named['0.3 (no anchor, until 2026-11-30)'] = _share(flat == LEGACY_CONF_NO_ANCHOR)
        named['anything else'] = max(0.0, 100.0 - sum(named.values()))
        out['conf_constants_pct'] = named
        tips = np.minimum(jconf[:, THUMB_TIP], jconf[:, INDEX_TIP])
        out['tips'] = {'pct': _pct(tips), 'under_floor_pct': _share(tips < MIN_TIP_CONF)}

        out['depth_valid'] = {'per_joint_pct': (valid.mean(axis=0) * 100).tolist(), 'count_pct': _pct(valid.sum(axis=1)),
                              'eight_or_fewer_pct': _share(valid.sum(axis=1) <= 8)}

        bones = np.linalg.norm(joints[:, _CHILD] - joints[:, _PARENT], axis=2)        # (H, 20) metres
        raw_size = bones[:, _SIZE_BONES].sum(axis=1)
        run, run_value = _longest_run(np.round(size, 5))
        top_value, top_count = Counter(np.round(size, 5).tolist()).most_common(1)[0]
        out['size'] = {
            'emitted_pct': _pct(size), 'recomputed_pct': _pct(raw_size),
            'distinct_values': int(np.unique(np.round(size, 5)).size),
            'longest_identical_run': {'frames': run, 'value_m': run_value},
            'most_common': {'value_m': float(top_value), 'pct': 100.0 * top_count / size.size},
            'outside_sanitiser_pct': _share((size < wire_bounds.MIN_HAND_SIZE_M) | (size > wire_bounds.MAX_HAND_SIZE_M)),
            'outside_human_pct': _share((size < HUMAN_SIZE_M[0]) | (size > HUMAN_SIZE_M[1])),
            'recomputed_outside_human_pct': _share((raw_size < HUMAN_SIZE_M[0]) | (raw_size > HUMAN_SIZE_M[1])),
        }
        rows = []
        for b in range(int(ht.max() // self.bin_seconds) + 1 if ht.size else 0):
            m = (ht >= b * self.bin_seconds) & (ht < (b + 1) * self.bin_seconds)
            if m.any():
                rows.append({'t0': b * self.bin_seconds, 'n': int(m.sum()), 'emitted': _pct(size[m], (0, 50, 100)),
                             'recomputed': _pct(raw_size[m], (0, 50, 100)), 'conf_p50': float(np.median(conf[m])),
                             'tips_p50': float(np.median(tips[m])), 'valid_p50': float(np.median(valid[m].sum(axis=1)))})
        out['size_over_time'] = rows

        med = np.median(bones, axis=0)
        ratio = bones / np.maximum(med, 1e-9)
        good = open_frontal(joints, normal, valid)
        out['bones'] = {
            'median_mm': (med * 1e3).tolist(),
            'ratio_p5': np.percentile(ratio, 5, axis=0).tolist(), 'ratio_p95': np.percentile(ratio, 95, axis=0).tolist(),
            'outside_20_pct': ((np.abs(ratio - 1) > 0.20).mean(axis=0) * 100).tolist(),
            'outside_35_pct': ((np.abs(ratio - 1) > 0.35).mean(axis=0) * 100).tolist(),
            'short_35_pct': ((ratio < 0.65).mean(axis=0) * 100).tolist(),
            'long_35_pct': ((ratio > 1.35).mean(axis=0) * 100).tolist(),
            'any_outside_20_pct': _share((np.abs(ratio - 1) > 0.20).any(axis=1)),
            'any_outside_35_pct': _share((np.abs(ratio - 1) > 0.35).any(axis=1)),
            'any_long_35_pct': _share((ratio > 1.35).any(axis=1)),
            'reference_frames': int(good.sum()),
        }
        if good.sum() >= 30:
            ref = np.median(bones[good], axis=0)
            rr = bones[good] / np.maximum(ref, 1e-9)
            out['bones']['reference'] = {
                'median_mm': (ref * 1e3).tolist(), 'size_mm': float(ref[_SIZE_BONES].sum() * 1e3),
                'ratio_p1': np.percentile(rr, 1, axis=0).tolist(), 'ratio_p99': np.percentile(rr, 99, axis=0).tolist(),
                'any_outside_20_pct': _share((np.abs(rr - 1) > 0.20).any(axis=1)),
                'any_outside_35_pct': _share((np.abs(rr - 1) > 0.35).any(axis=1)),
            }

        aperture = np.linalg.norm(joints[:, THUMB_TIP] - joints[:, INDEX_TIP], axis=1) / np.maximum(size, 1e-6)
        own = np.linalg.norm(joints[:, THUMB_TIP] - joints[:, INDEX_TIP], axis=1) / np.maximum(raw_size, 1e-6)
        closed = own < PINCH_ON                                   # the tips together, whatever size_m said
        out['pinch'] = {
            'aperture_pct': _pct(aperture), 'aperture_own_size_pct': _pct(own),
            'together_frames': int(closed.sum()),
            'together_tips_believed_pct': _share(tips[closed] >= MIN_TIP_CONF),
            'together_hand_believed_pct': _share(conf[closed] >= MIN_HAND_CONF),
            'together_both_believed_pct': _share((tips[closed] >= MIN_TIP_CONF) & (conf[closed] >= MIN_HAND_CONF)),
            'together_valid_count_pct': _pct(valid[closed].sum(axis=1), (0, 5, 50, 95, 100)),
            'together_tip_measured_pct': [_share(valid[closed, THUMB_TIP]), _share(valid[closed, INDEX_TIP])],
            'together_tip_conf_p50': [float(np.median(jconf[closed, THUMB_TIP])) if closed.any() else float('nan'),
                                      float(np.median(jconf[closed, INDEX_TIP])) if closed.any() else float('nan')],
        }
        out['hand_alone_refused_pct'] = _share(np.asarray(self.h_bad))
        return out

    # ------------------------------------------------------------------ text
    def text(self) -> str:
        f = self.figures()
        lines = [f'== {f["label"]} ==']
        lines.append(f'frames {f["frames"]} over {f["span_s"]:.1f} s; seq gaps (frames dropped before the socket) {f["seq_gaps"]}; '
                     f'a hand in {f["frames_with_hand"]} ({100 * f["frames_with_hand"] / max(1, f["frames"]):.1f} %), two in '
                     f'{f["frames_with_two"]}; presence with no hand {f["presence_without_hand"]}')
        lines.append(f'hand-frames {f["hand_frames"]}; sides {f["sides"]}; ids handed out {f["hand_ids"]}')
        lines.append('')
        lines.append(f'-- sanitiser (packages/shared/hand-frame-parse.ts): frames it would NOT take as sent: {f["refused_frames"]} '
                     f'({100 * f["refused_frames"] / max(1, f["frames"]):.2f} %)')
        if f['refused_frames']:
            lines.append(f'     the frame itself malformed in {f["frames_refused_whole"]}; hands it would drop: {f["hands_dropped"]}. '
                         f'Until 2026-11-30 a dropped hand voided its whole frame, so each of these frames was REFUSED then, '
                         f'and read as a silent daemon.')
        for reason, n in sorted(f['refusal_fields'].items(), key=lambda kv: -kv[1]):
            extra = ''
            if reason in f['refusal_values']:
                lo, mid, hi = f['refusal_values'][reason]
                extra = f'   values: min {lo:.3f}  median {mid:.3f}  max {hi:.3f} m'
            lines.append(f'     {reason:<22} {n:6d} frames{extra}')
        if f['hand_frames'] == 0:
            lines.append('no hand in this recording: nothing else to report')
            return '\n'.join(lines)

        pcts = 'min   p5    p25   p50   p75   p95   max'
        hc = f['hand_conf']
        lines += ['', f'-- hand.conf (the machine ignores a hand under {MIN_HAND_CONF})',
                  f'     {pcts}', f'     {_fmt(hc["pct"])}',
                  f'     under the floor in {hc["under_floor_pct"]:.1f} % of hand-frames; at or over it in {hc["at_or_over_floor_pct"]:.1f} %; '
                  f'first under it at hand-frame {hc["first_under_floor_at_hand_frame"]}']

        jc = f['joint_conf']
        dv = f['depth_valid']
        lines += ['', f'-- joint_conf and depth_valid per joint (a pinch is not believed with a tip under {MIN_TIP_CONF})',
                  '     joint       conf-median  under-floor  depth-measured']
        for j, name in enumerate(JOINT_NAMES):
            lines.append(f'     {j:2d} {name:<8} {jc["median"][j]:8.2f} {jc["under_tip_floor_pct"][j]:10.1f} % {dv["per_joint_pct"][j]:12.1f} %')
        lines.append(f'     thumb/index tip, the lower of the two: {pcts}')
        lines.append(f'                                             {_fmt(f["tips"]["pct"])}   under the floor {f["tips"]["under_floor_pct"]:.1f} %')
        lines.append('     how often each value appears in joint_conf (all joints, all hand-frames):')
        for name, share in f['conf_constants_pct'].items():
            value = CONF_NAMES.get(name)
            lines.append(f'       {name + (f" = {value}" if value is not None else ""):<34} {share:6.2f} %')
        lines.append(f'     joints with measured depth per hand-frame: {pcts}')
        lines.append(f'                                                {_fmt(dv["count_pct"], digits=0)}   8 or fewer in {dv["eight_or_fewer_pct"]:.1f} %')

        s = f['size']
        lines += ['', f'-- size_m, millimetres (a hand is {HUMAN_SIZE_M[0] * 1e3:.0f} to {HUMAN_SIZE_M[1] * 1e3:.0f}; the sanitiser takes '
                      f'{wire_bounds.MIN_HAND_SIZE_M * 1e3:.0f} to {wire_bounds.MAX_HAND_SIZE_M * 1e3:.0f})',
                  f'     as emitted:             {pcts}', f'                             {_fmt(s["emitted_pct"], 1e3, 0)}',
                  f'     recomputed from joints: {_fmt(s["recomputed_pct"], 1e3, 0)}',
                  f'     distinct emitted values {s["distinct_values"]}; longest run of ONE identical value {s["longest_identical_run"]["frames"]} '
                  f'hand-frames at {s["longest_identical_run"]["value_m"] * 1e3:.2f} mm; most common value '
                  f'{s["most_common"]["value_m"] * 1e3:.2f} mm in {s["most_common"]["pct"]:.1f} % of hand-frames',
                  f'     emitted outside a human hand {s["outside_human_pct"]:.1f} %, outside the sanitiser {s["outside_sanitiser_pct"]:.2f} %; '
                  f'recomputed outside a human hand {s["recomputed_outside_human_pct"]:.1f} %',
                  f'     every {self.bin_seconds:.0f} s:   t0   hand-fr   emitted min/med/max    recomputed min/med/max   conf   tips   depth/21']
        for r in f['size_over_time']:
            lines.append(f'               {r["t0"]:6.0f} {r["n"]:7d}     {_fmt(r["emitted"], 1e3, 0):<18}    {_fmt(r["recomputed"], 1e3, 0):<18}'
                         f'     {r["conf_p50"]:.2f}   {r["tips_p50"]:.2f}   {r["valid_p50"]:4.0f}')

        b = f['bones']
        lines += ['', '-- the 20 bones, recomputed from the recorded joints; ratio is to each bone\'s own median over the recording',
                  '     bone      median-mm   p5     p95    outside 20 %   outside 35 %   shorter 35 %   longer 35 %']
        for i, (a, c) in enumerate(lift.BONES):
            lines.append(f'     {a:2d}-{c:<2d} {b["median_mm"][i]:10.1f} {b["ratio_p5"][i]:8.2f} {b["ratio_p95"][i]:6.2f} {b["outside_20_pct"][i]:10.1f} % '
                         f'{b["outside_35_pct"][i]:11.1f} % {b["short_35_pct"][i]:12.1f} % {b["long_35_pct"][i]:11.1f} %')
        lines.append(f'     hand-frames with ANY bone outside 20 %: {b["any_outside_20_pct"]:.1f} %; outside 35 %: {b["any_outside_35_pct"]:.1f} %; '
                     f'any bone more than 35 % LONG: {b["any_long_35_pct"]:.1f} %')
        lines.append(f'     reference frames (open hand, near frontal, depth measured): {b["reference_frames"]}')
        if 'reference' in b:
            r = b['reference']
            lines.append(f'       their median hand size {r["size_mm"]:.1f} mm; among themselves any bone outside 20 %: {r["any_outside_20_pct"]:.1f} %, '
                         f'outside 35 %: {r["any_outside_35_pct"]:.1f} %')
            lines.append('       per-bone p1..p99 of ratio to the reference median: '
                         + ' '.join(f'{lo:.2f}..{hi:.2f}' for lo, hi in zip(r['ratio_p1'], r['ratio_p99'])))

        p = f['pinch']
        lines += ['', f'-- pinch (thumb tip to index tip over hand size; on below {PINCH_ON}, off above {PINCH_OFF})',
                  f'     aperture over emitted size_m:        {pcts}', f'                                          {_fmt(p["aperture_pct"])}',
                  f'     aperture over the frame\'s own size:  {_fmt(p["aperture_own_size_pct"])}',
                  f'     hand-frames with the tips together (own-size aperture under {PINCH_ON}): {p["together_frames"]}']
        if p['together_frames']:
            lines += [f'       both tips believed (joint_conf >= {MIN_TIP_CONF}): {p["together_tips_believed_pct"]:.1f} %; hand believed '
                      f'(conf >= {MIN_HAND_CONF}): {p["together_hand_believed_pct"]:.1f} %; both: {p["together_both_believed_pct"]:.1f} %',
                      f'       tip confidence median: thumb {p["together_tip_conf_p50"][0]:.2f}, index {p["together_tip_conf_p50"][1]:.2f}; '
                      f'tip depth measured: thumb {p["together_tip_measured_pct"][0]:.1f} %, index {p["together_tip_measured_pct"][1]:.1f} %',
                      f'       joints with measured depth then (min p5 p50 p95 max): {_fmt(p["together_valid_count_pct"], digits=0)}']
        return '\n'.join(lines)


def recheck(frames, notes: dict | None = None):
    """
    Each recorded frame as the daemon would send it NOW, as far as a HandFrame recording allows:
    see --recheck in the module docstring. Yields frame dicts in the wire's shape. `notes`, when
    given, is filled with what was left out and what was learned on the way.
    """
    from gesture_daemon.perception.pipeline import HandLifter

    lifter = HandLifter()
    left_out: Counter = Counter()
    for frame in frames:
        if frame.get('frame') != 'camera':
            raise SystemExit('--recheck needs joints in the camera frame (a recording made before a calibration was pushed): '
                             'the bone check reasons about rays through the lens')
        hands = []
        for hand in frame.get('hands') or []:
            if MALFORMED & set(wire_bounds.hand_refusals(hand)):
                left_out['malformed'] += 1
                continue
            jc = np.asarray(hand['joint_conf'], dtype=np.float64)
            valid = np.asarray(hand['depth_valid'], dtype=bool)
            # The old code halved the hand's confidence on any frame it also capped at 0.5: undo exactly that.
            halved = float(jc.max()) <= LEGACY_CONF_FRAME_FAIL + 1e-6
            score = min(1.0, float(hand['conf']) / LEGACY_LOW_CONFIDENCE_FACTOR) if halved else float(hand['conf'])
            no_anchor = not valid.any() and bool(np.allclose(jc, LEGACY_CONF_NO_ANCHOR, atol=1e-4))
            flat = bool(np.isclose(jc, lift.CONF_FLAT_DEPTH, atol=1e-4).any())
            obs, _ = lifter.rejudge(hand['joints'], valid, hand['palm'], hand['image'], hand.get('side', 'unknown'), score,
                                    anchor_ok=not no_anchor, has_model_depth=not flat)
            if obs is None:
                continue
            why = wire_bounds.hand_fits(obs.conf, obs.joints, obs.joint_conf, obs.image, obs.palm, obs.palm_normal, obs.size_m)
            if why is not None:
                left_out[why] += 1
                continue
            hands.append({
                'id': hand['id'], 'side': hand.get('side', 'unknown'), 'watch': bool(hand.get('watch', False)),
                'conf': round(float(obs.conf), 4), 'joints': hand['joints'],
                'joint_conf': np.round(obs.joint_conf.astype(np.float64), 4).tolist(), 'depth_valid': hand['depth_valid'],
                'image': hand['image'], 'palm': hand['palm'],
                'palm_normal': np.round(np.asarray(obs.palm_normal, dtype=np.float64), 5).tolist(),
                'size_m': round(float(obs.size_m), 5),
            })
        yield dict(frame, hands=hands)
    if notes is not None:
        notes['left_out'] = dict(left_out) | {f'perception:{k}': v for k, v in lifter.omitted_why.items()}
        notes['learned'] = lifter.learned()


def notes_text(notes: dict) -> str:
    lines = [f'-- left out of `hands` on the way (the frame still goes): {notes.get("left_out") or "nothing"}']
    for side, n in (notes.get('learned') or {}).items():
        bones = 'none' if n['bones_mm'] is None else ' '.join('--' if v is None else f'{v:.0f}' for v in n['bones_mm'])
        lines.append(f'-- learned, {side}: size {n["size_mm"]:.1f} mm ({"settled" if n["size_settled"] else "NOT settled"}); '
                     f'bone reference armed for {n["bones_armed"]} of 20 bones from {n["reference_frames"]} reference-pose frames; mm: {bones}')
    return '\n'.join(lines)


def read_frames(path: Path):
    """Decoded frame objects from a JSON-lines recording. Lines that are not JSON are counted on `.skipped`."""
    skipped = 0
    with path.open('r', encoding='utf-8') as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                skipped += 1
                continue
            if isinstance(obj, dict) and obj.get('type') == 'frame':
                yield obj
    read_frames.skipped = skipped


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='What a HandFrame recording says about the lift, as numbers.')
    parser.add_argument('recordings', nargs='+')
    parser.add_argument('--bins', type=float, default=5.0, help='seconds per row of the size-over-time table')
    parser.add_argument('--json', action='store_true')
    parser.add_argument('--recheck', action='store_true',
                        help="also report what the daemon would send NOW for the recorded joints (confidence, size, omissions)")
    args = parser.parse_args(argv)
    for name in args.recordings:
        path = Path(name)
        if not path.is_file():
            print(f'not a file: {path}', file=sys.stderr)
            return 2
        report = Report(f'{path}  AS RECORDED', args.bins)
        for frame in read_frames(path):
            report.add(frame)
        print(json.dumps(report.figures()) if args.json else report.text())
        print()
        if args.recheck:
            again = Report(f'{path}  RECHECKED: the recorded joints, judged by the daemon as it is now', args.bins)
            notes: dict = {}
            for frame in recheck(read_frames(path), notes):
                again.add(frame)
            if args.json:
                print(json.dumps(dict(again.figures(), notes=notes)))
            else:
                print(again.text())
                print(notes_text(notes))
            print()
    return 0


if __name__ == '__main__':
    sys.exit(main())
