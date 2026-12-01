"""
Cut short excerpts out of a HandFrame recording and RETARGET them onto a generic hand, so that a
regression case found on a real hand can be kept in the repository without the hand.

    <gesture home>/venv/Scripts/python.exe tools/retarget_excerpt.py <recording.jsonl> <out.json>
        --segment NAME:FROM_S:TO_S:"what it shows"  [--segment ...]
        [--raw <path>]    also write the same excerpts UNCHANGED, for local use only (see below)

WHY. The repository is public and nothing about the owner's hands is committed (docs/13 § Where
data lives). The 21 metric joints of a real hand are that hand's geometry: its bone lengths, its
proportions, its size. But what a regression test needs from a real session is not the hand. It is
what the hand DID (the pose in every frame, and when) and what the lift made of it (which depths
were measured, how far each lifted bone was from its true length, what confidences and size were
sent). Those can be kept, and the hand replaced.

WHAT IS KEPT, per hand and frame:
    the direction of each of the 20 bones (the joint angles), and the frame's time;
    each bone's STRETCH: its lifted length over that bone's own reference length in the recording.
      A ratio, so the reference cancels out of it: 1.00 where the lift got the bone right, 1.6
      where the model's depth stretched it. This is the lift's error, and it is what the tests are about;
    where the wrist was in front of the lens, to the nearest 0.1 mm;
    which joints had measured depth, and the confidences that were sent.

WHAT IS REPLACED:
    every bone length, by the generic hand's (GENERIC_BONES_MM, the synthetic hand the perception
      tests are built on), times that frame's stretch. The joints are rebuilt outward from the wrist;
    the size that was sent, rescaled by generic size over the recording's own reference size;
    the palm centre, recomputed from the rebuilt joints.

WHAT IS DROPPED, and was never in a HandFrame recording's joints to begin with: any image, any
depth reading, the camera's intrinsics. The image landmarks the recording did hold are dropped too:
a test that needs 21 points in a picture re-projects the rebuilt joints through a made-up camera.

--raw writes the excerpts as they were recorded, real joints and all. That file is the owner's
hand: it may only go under gesture-daemon/tests/fixtures/real/ (ignored by git) or outside the
repository, and this tool refuses any other place. Tests that read it skip when it is not there.

It reads one file and writes the one or two it is told to. No image is read or written.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from gesture_daemon.perception import lift  # noqa: E402

#: The generic hand: the 20 bone lengths, millimetres, of the synthetic hand the perception tests
#: are built on (tests/perception/perception_synth.py CANON_MM), in lift.BONES order. Nobody's hand.
#: tests/test_real_hand.py checks these against that file.
GENERIC_BONES_MM = (34.77, 36.73, 30.59, 26.83, 95.60, 40.25, 25.10, 21.05, 96.08, 45.04, 28.02, 22.02,
                    91.24, 40.16, 26.10, 21.05, 84.31, 31.64, 19.26, 17.15)
#: The only place inside the repository a RAW excerpt may be written. It is in .gitignore.
RAW_HOME = ROOT / 'tests' / 'fixtures' / 'real'
#: A frame's own size must be inside this to count as "the hand" when the recording's reference is worked out.
HAND_SIZED_M = (0.14, 0.24)

_PARENT = np.array([b[0] for b in lift.BONES])
_CHILD = np.array([b[1] for b in lift.BONES])
_SIZE_BONES = [lift.BONES.index((a, b)) for a, b in zip(lift.SIZE_CHAIN[:-1], lift.SIZE_CHAIN[1:])]
_ANCHORS = [0, 5, 9, 13, 17]


def read(path: Path) -> list[dict]:
    frames = []
    with path.open('r', encoding='utf-8') as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if isinstance(obj, dict) and obj.get('type') == 'frame':
                frames.append(obj)
    if not frames:
        raise SystemExit(f'no HandFrame lines in {path}')
    if any(f.get('frame') != 'camera' for f in frames):
        raise SystemExit('this recording is not in the camera frame: bone directions are kept as they are, so it must be')
    return frames


def recording_reference(frames: list[dict]) -> np.ndarray:
    """
    The recording's own reference length for each bone, metres: the median over frames in which the
    hand is open, facing the lens and measured, taking a bone only when both its ends were measured;
    for a bone that never was, the median over those frames anyway. It is used ONLY as the divisor
    that turns a lifted bone into a stretch ratio, and is not written anywhere.
    """
    bones, both = [], []
    for f in frames:
        for h in f['hands']:
            j = np.asarray(h['joints'], dtype=np.float64)
            v = np.asarray(h['depth_valid'], dtype=bool)
            lengths = np.linalg.norm(j[_CHILD] - j[_PARENT], axis=1)
            if not HAND_SIZED_M[0] <= float(lengths[_SIZE_BONES].sum()) <= HAND_SIZED_M[1]:
                continue
            if lift.reference_pose_ok(j, np.asarray(h['palm_normal'], dtype=np.float64), v):
                bones.append(lengths)
                both.append(v[_PARENT] & v[_CHILD])
    if len(bones) < 30:
        raise SystemExit(f'only {len(bones)} frames of an open, frontal, measured hand in this recording: too few to take a reference from')
    bones, both = np.asarray(bones), np.asarray(both)
    ref = np.median(bones, axis=0)
    for b in range(len(lift.BONES)):
        if both[:, b].sum() >= 20:
            ref[b] = np.median(bones[both[:, b], b])
    return ref


def retarget(joints: np.ndarray, reference_m: np.ndarray) -> np.ndarray:
    """The same pose, the same stretch, the generic hand's bones: (21, 3) metres, rebuilt outward from the wrist."""
    j = np.asarray(joints, dtype=np.float64)
    generic = np.asarray(GENERIC_BONES_MM, dtype=np.float64) * 1e-3
    out = np.zeros_like(j)
    out[0] = j[0]
    for b, (parent, child) in enumerate(lift.BONES):                 # ordered so a parent is always placed before its child
        step = j[child] - j[parent]
        length = float(np.linalg.norm(step))
        direction = step / length if length > 1e-9 else np.zeros(3)
        out[child] = out[parent] + direction * generic[b] * (length / reference_m[b])
    return out


def _encode(h: dict, joints: np.ndarray, palm: np.ndarray, size_m: float) -> dict:
    return {
        'id': h['id'], 'side': h['side'], 'conf': round(h['conf'] * 10000),
        'j': [round(v * 10000) for joint in joints.tolist() for v in joint],
        'c': [round(v * 100) for v in h['joint_conf']],
        'v': ''.join('1' if b else '0' for b in h['depth_valid']),
        'palm': [round(v * 10000) for v in palm.tolist()], 'size': round(size_m * 10000),
    }


def excerpts(frames: list[dict], segments: list[tuple], reference_m: np.ndarray | None) -> dict:
    """`reference_m` given: retargeted onto the generic hand. None: as recorded (the raw file)."""
    t0 = frames[0]['t_capture_ns']
    generic_size = float(np.asarray(GENERIC_BONES_MM)[_SIZE_BONES].sum()) * 1e-3
    out = {name: [] for name, *_ in segments}
    for f in frames:
        t = (f['t_capture_ns'] - t0) / 1e9
        for name, start, end, _what in segments:
            if not start <= t < end:
                continue
            hands = []
            for h in f['hands']:
                joints = np.asarray(h['joints'], dtype=np.float64)
                palm = np.asarray(h['palm'], dtype=np.float64)
                size = float(h['size_m'])
                if reference_m is not None:
                    joints = retarget(joints, reference_m)
                    palm = joints[_ANCHORS].mean(axis=0)
                    size = size * generic_size / float(reference_m[_SIZE_BONES].sum())
                hands.append(_encode(h, joints, palm, size))
            out[name].append({'t_ms': round(t * 1000), 'presence': bool(f['presence']), 'hands': hands})
    return out


UNITS = {
    'j': "63 integers: 21 joints x [x, y, z] in units of 0.1 mm, camera frame (+x right, +y down, +z out of the lens), MediaPipe's landmark order",
    'c': 'joint_conf x 100, as the daemon sent it then (0.5 was a frame-wide cap and 0.2 a failed bone; both rules have since changed)',
    'v': 'depth_valid as 21 characters, 1 = the depth was measured',
    'palm': '[x, y, z] in 0.1 mm', 'size': 'size_m in 0.1 mm', 'conf': 'hand confidence x 10000, as the daemon sent it then',
    't_ms': 'milliseconds from the start of the session',
}


def write(path: Path, header: dict, segments: list[tuple], data: dict) -> None:
    header = dict(header, units=UNITS, segments=[
        {'name': name, 'from_s': start, 'to_s': end, 'is': what, 'frames': len(data[name]),
         'hand_frames': sum(len(fr['hands']) for fr in data[name])} for name, start, end, what in segments])
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('w', encoding='utf-8', newline='\n') as fh:
        fh.write('{\n')
        for key, value in header.items():
            fh.write(f' {json.dumps(key)}: {json.dumps(value)},\n')
        fh.write(' "frames": {\n')
        for i, (name, *_rest) in enumerate(segments):
            fh.write(f'  {json.dumps(name)}: [\n')
            fh.write(',\n'.join('   ' + json.dumps(fr, separators=(',', ':')) for fr in data[name]))
            fh.write('\n  ]' + (',' if i < len(segments) - 1 else '') + '\n')
        fh.write(' }\n}\n')


def raw_path_allowed(path: Path) -> bool:
    """A raw excerpt is the owner's hand: only under tests/fixtures/real/ (ignored by git), or outside the repository."""
    resolved = path.resolve()
    if resolved.parent == RAW_HOME.resolve():
        return True
    return REPO.resolve() not in resolved.parents


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='Excerpts of a HandFrame recording, retargeted onto a generic hand.')
    parser.add_argument('recording')
    parser.add_argument('out', help='where the RETARGETED excerpts go (safe to commit: no real hand in it)')
    parser.add_argument('--segment', action='append', required=True, metavar='NAME:FROM_S:TO_S:WHAT')
    parser.add_argument('--raw', help='also write the excerpts as recorded; only under tests/fixtures/real/ or outside the repository')
    args = parser.parse_args(argv)
    segments = []
    for spec in args.segment:
        name, start, end, what = spec.split(':', 3)
        segments.append((name, float(start), float(end), what))
    if args.raw and not raw_path_allowed(Path(args.raw)):
        print(f'--raw {args.raw}: a raw excerpt is a real hand. Inside the repository it may only be written under {RAW_HOME}', file=sys.stderr)
        return 2
    if Path(args.out).resolve().parent == RAW_HOME.resolve():
        print(f'{args.out}: that folder is for raw excerpts; the retargeted file belongs somewhere tracked', file=sys.stderr)
        return 2
    frames = read(Path(args.recording))
    reference = recording_reference(frames)

    generic = excerpts(frames, segments, reference)
    write(Path(args.out), {
        'what': 'Short excerpts of one recorded session, RETARGETED onto a generic hand by gesture-daemon/tools/retarget_excerpt.py. '
                'Test data for tests/test_real_hand.py.',
        'holds': 'What a hand DID and what the lift made of it, on a hand that is nobody\'s. Kept from the recording: each bone\'s '
                 'direction in every frame (the pose), the timing, where the wrist was, each bone\'s stretch (lifted length over its own '
                 'reference: the lift\'s error, a ratio), which joints had measured depth, and the confidences sent. REPLACED: every bone '
                 'length, by the generic hand\'s below times that stretch; the size sent, rescaled to the generic hand. '
                 'NO real hand geometry, no image, no depth reading, no camera intrinsics, no image-plane landmark, no device serial, '
                 'no wall-clock time.',
        'generic_hand_bones_mm': list(GENERIC_BONES_MM),
    }, segments, generic)
    print(f'retargeted: {Path(args.out)}  ' + ', '.join(f'{name} {len(generic[name])} frames' for name, *_ in segments))

    if args.raw:
        raw = excerpts(frames, segments, None)
        write(Path(args.raw), {
            'what': 'Short excerpts of one recorded session of a REAL HAND, exactly as the gesture daemon sent it. NOT FOR THE REPOSITORY: '
                    'this folder is in .gitignore. Tests that read it skip when it is absent.',
            'holds': 'A real hand\'s landmark numbers: per hand and frame, 21 joint positions, the per-joint confidences and '
                     'measured-or-not flags the daemon sent, the palm centre, the size and the confidence it sent. '
                     'No image, no depth reading, no camera intrinsics.',
        }, segments, raw)
        print(f'raw (a real hand; ignored by git): {Path(args.raw)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
