/**
 * The sanitiser, against the daemon's own fixtures and against hostile input.
 *
 * Two halves, and both matter. The fixtures in gesture-daemon/tests/fixtures/ are written by the
 * Python side and read by its tests too (docs/13-GESTURE.md § Contract A): if frames.py and
 * hand-frame.ts drift, one of the two suites fails. They are read from disk here, never copied in,
 * because a copy is exactly how two sides drift without anybody noticing.
 *
 * The hostile half is the reason the sanitiser exists. Every case below is a message that looks
 * enough like a frame to tempt a lazy parser, and none of it may reach the machine, which holds a
 * real mouse button down. Since 2026-11-30 "may not reach the machine" has two sizes: a spoiled
 * FRAME comes back null, and a spoiled HAND is dropped from a frame that otherwise stands
 * (`handIsDropped` below holds both halves of that: the hand is gone, and nothing else is).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HAND_FRAME_VERSION, type HandFrame } from '@shared/hand-frame.js';
import {
  JOINT_COUNT,
  MAX_CHECK_TEXT,
  MAX_HANDS,
  MAX_TEXT_CHARS,
  checkRefusal,
  inspectDaemonMessage,
  inspectHandFrame,
  parseCheck,
  parseDaemonMessage,
  parseFrameHand,
  parseHandFrame,
  parseHello,
  parsePong,
  parseStatus
} from '@shared/hand-frame-parse.js';

const FIXTURES = join(process.cwd(), 'gesture-daemon', 'tests', 'fixtures');
const fixtureText = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');
const fixture = (name: string): Record<string, unknown> => JSON.parse(fixtureText(name)) as Record<string, unknown>;

/** A deep copy with one thing changed, so every hostile case starts from a frame that parses. Read from disk once. */
const TWO_HANDS_TEXT = fixtureText('frame-two-hands.json');
const twoHands = (): { hands: Record<string, unknown>[] } & Record<string, unknown> =>
  JSON.parse(TWO_HANDS_TEXT) as { hands: Record<string, unknown>[] } & Record<string, unknown>;
const withHand = (change: (hand: Record<string, unknown>) => void): unknown => {
  const frame = twoHands();
  change(frame.hands[0]!);
  return frame;
};

/**
 * The first hand of the two-hand fixture, spoiled by `change`, is REFUSED: `parseFrameHand` gives
 * null for it and it is not in the frame. And nothing else is: the frame parses, the other hand is
 * there untouched, `presence` is what was sent, and the drop is counted.
 */
const handIsDropped = (change: (hand: Record<string, unknown>) => void): void => {
  const clean = parseHandFrame(twoHands())!;
  const raw = withHand(change) as { hands: unknown[]; presence: boolean };
  expect(parseFrameHand(raw.hands[0])).toBeNull();
  const inspected = inspectHandFrame(raw);
  expect(inspected.frame).not.toBeNull();
  expect(inspected.droppedHands).toBe(1);
  expect(inspected.frame!.hands).toEqual([clean.hands[1]]);
  expect(inspected.frame!.presence).toBe(raw.presence);
  expect(parseHandFrame(raw)).toEqual(inspected.frame);
};

describe("the daemon's fixtures parse", () => {
  it('hello.json', () => {
    const message = parseDaemonMessage(fixtureText('hello.json'));
    expect(message?.type).toBe('hello');
    const hello = parseHello(fixture('hello.json'))!;
    expect(hello.v).toBe(HAND_FRAME_VERSION);
    expect(hello.device?.usb).toBe('usb3');
    expect(hello.model?.runtime).toBe('gpu');
    expect(hello).toEqual(fixture('hello.json'));
  });

  it('frame-two-hands.json: two hands, every per-joint array exactly 21 long', () => {
    const message = parseDaemonMessage(fixtureText('frame-two-hands.json'));
    expect(message?.type).toBe('frame');
    const frame = message as HandFrame;
    expect(frame.hands).toHaveLength(2);
    for (const hand of frame.hands) {
      expect(hand.joints).toHaveLength(JOINT_COUNT);
      expect(hand.joint_conf).toHaveLength(JOINT_COUNT);
      expect(hand.depth_valid).toHaveLength(JOINT_COUNT);
      expect(hand.image).toHaveLength(JOINT_COUNT);
      expect(Math.hypot(...hand.palm_normal)).toBeCloseTo(1, 9);
    }
    expect(frame.hands.filter((hand) => hand.watch)).toHaveLength(1);
  });

  it('frame-two-hands.json survives the round trip with every number intact', () => {
    // palm_normal is rescaled to unit length, so it is compared to tolerance and the rest exactly.
    const raw = twoHands();
    const frame = parseHandFrame(raw)!;
    const strip = (value: { hands: Record<string, unknown>[] }): unknown => ({
      ...value,
      hands: value.hands.map((hand) => ({ ...hand, palm_normal: null }))
    });
    expect(strip(frame as unknown as { hands: Record<string, unknown>[] })).toEqual(strip(raw));
    frame.hands.forEach((hand, i) => {
      const sent = raw.hands[i]!.palm_normal as number[];
      hand.palm_normal.forEach((component, k) => expect(component).toBeCloseTo(sent[k]!, 3));
    });
  });

  it('frame-empty-presence.json: presence with no hands is a valid frame, not a malformed one', () => {
    const frame = parseHandFrame(fixture('frame-empty-presence.json'))!;
    expect(frame.presence).toBe(true);
    expect(frame.hands).toEqual([]);
    expect(frame.watch).toBeNull();
    expect(frame).toEqual(fixture('frame-empty-presence.json'));
  });

  it('status.json', () => {
    const status = parseStatus(fixture('status.json'))!;
    expect(parseDaemonMessage(fixtureText('status.json'))?.type).toBe('status');
    expect(status.fps_depth).toBeGreaterThan(0);
    expect(status.watch?.battery).toBe(81);
  });

  it('status: `hands_omitted_total` (optional, added 2026-11-30) is kept when it is a count, and is never invented', () => {
    const sent = fixture('status.json');
    const without = { ...sent };
    delete without['hands_omitted_total'];
    // An older daemon does not send it: the status parses as before, and the field is ABSENT, not 0 and not undefined.
    const older = parseStatus(without)!;
    expect(older).not.toBeNull();
    expect('hands_omitted_total' in older).toBe(false);
    // Sent, it is kept exactly: zero is a count too.
    for (const total of [0, 1, 83, 4_000_000]) {
      const status = parseStatus({ ...without, hands_omitted_total: total })!;
      expect(status.hands_omitted_total).toBe(total);
      expect(status).toEqual({ ...older, hands_omitted_total: total });
      expect(parseDaemonMessage(JSON.stringify({ ...without, hands_omitted_total: total }))).toEqual(status);
    }
    // Not a count: the FIELD is left out and the status stands (it is shown, never acted on, and the rest is sound).
    for (const bad of [-1, 1.5, '3', null, true, [3], { n: 3 }, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      const status = parseStatus({ ...without, hands_omitted_total: bad });
      expect(status, String(bad)).toEqual(older);
      expect('hands_omitted_total' in status!, String(bad)).toBe(false);
    }
    // A field inherited from a polluted prototype is not a field the daemon sent.
    const inherited = Object.create({ hands_omitted_total: 9 }) as Record<string, unknown>;
    Object.assign(inherited, without);
    expect('hands_omitted_total' in parseStatus(inherited)!).toBe(false);
    // And a sound count does not rescue a status that is otherwise malformed.
    expect(parseStatus({ ...without, hands_omitted_total: 3, fps_color: 'sixty' })).toBeNull();
  });

  it('check.json: every line keeps its measured value, and `say` only where it was sent', () => {
    const check = parseCheck(fixture('check.json'))!;
    expect(parseDaemonMessage(fixtureText('check.json'))?.type).toBe('check');
    expect(check).toEqual(fixture('check.json'));
    for (const line of check.lines) expect(line.value.length).toBeGreaterThan(0);
    expect(check.lines.some((line) => 'say' in line)).toBe(true);
    expect(check.lines.some((line) => !('say' in line))).toBe(true);
  });

  it('a pong', () => {
    expect(parsePong({ type: 'pong', id: 7, t_client_ms: 1795973000123, t_mono_ns: 5 })).toEqual({ type: 'pong', id: 7, t_client_ms: 1795973000123, t_mono_ns: 5 });
    expect(parseDaemonMessage('{"type":"pong","id":7,"t_client_ms":1,"t_mono_ns":5}')?.type).toBe('pong');
  });
});

describe('what the contract does not name does not survive', () => {
  it('drops unknown fields at every depth', () => {
    const raw = twoHands();
    raw.injected = { op: 'button', button: 'left', down: true };
    raw.hands[0]!.move = [100, 100];
    const frame = parseHandFrame(raw)!;
    expect('injected' in frame).toBe(false);
    expect('move' in frame.hands[0]!).toBe(false);
    expect(Object.keys(frame).sort()).toEqual(['device', 'fps', 'frame', 'hands', 'presence', 'seq', 't_capture_ns', 't_emit_ns', 'type', 'v', 'watch']);
  });

  it('returns fresh arrays: mutating the input afterwards cannot change what was parsed', () => {
    const raw = twoHands();
    const frame = parseHandFrame(raw)!;
    (raw.hands[0]!.joints as number[][])[8]![0] = Number.NaN;
    (raw.hands[0]!.palm as number[])[0] = 99;
    expect(Number.isFinite(frame.hands[0]!.joints[8]![0])).toBe(true);
    expect(frame.hands[0]!.palm[0]).not.toBe(99);
  });

  it('ignores a field that is only inherited, as from a polluted prototype', () => {
    const proto = fixture('frame-empty-presence.json');
    const inherited = Object.create(proto) as Record<string, unknown>;
    expect(parseDaemonMessage(inherited)).toBeNull();
  });

  it('clamps a confidence that floating point pushed a hair past 1, and refuses one that is plainly wrong', () => {
    expect(parseHandFrame(withHand((hand) => { hand.conf = 1.0000001; }))!.hands[0]!.conf).toBe(1);
    handIsDropped((hand) => { hand.conf = 1.5; });
    handIsDropped((hand) => { hand.conf = -0.5; });
  });
});

describe('a number off a socket is not a number until checked', () => {
  const bad: [string, unknown][] = [
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['a numeric string', '0.12'],
    ['null', null],
    ['a boolean', true],
    ['an object', {}],
    ['an array', [0.1]],
    ['a finite absurdity', 1e300]
  ];
  for (const [name, value] of bad) {
    it(`refuses ${name} as a joint coordinate, a palm coordinate and a hand size`, () => {
      handIsDropped((hand) => { (hand.joints as unknown[][])[8]![2] = value; });
      handIsDropped((hand) => { (hand.palm as unknown[])[0] = value; });
      handIsDropped((hand) => { hand.size_m = value; });
    });
  }

  it('refuses 1e999, which JSON parses to Infinity: the hand that carries it is dropped', () => {
    const text = fixtureText('frame-two-hands.json').replace('"size_m": 0.1901', '"size_m": 1e999');
    expect(text).toContain('1e999');
    const inspected = inspectDaemonMessage(text);
    expect(inspected.droppedHands).toBe(1);
    const frame = inspected.message as HandFrame;
    expect(frame.type).toBe('frame');
    expect(frame.hands).toHaveLength(1);
    expect(frame.hands.every((hand) => Number.isFinite(hand.size_m))).toBe(true);
  });

  it('refuses a hand size of zero, negative, or not a hand: it is the divisor under every threshold', () => {
    for (const size of [0, -0.19, 1e-9, 0.01, 3]) handIsDropped((hand) => { hand.size_m = size; });
  });

  it('refuses a palm normal that is not a direction', () => {
    handIsDropped((hand) => { hand.palm_normal = [0, 0, 0]; });
    handIsDropped((hand) => { hand.palm_normal = [0, 0, -5]; });
    handIsDropped((hand) => { hand.palm_normal = [0, Number.NaN, -1]; });
    handIsDropped((hand) => { hand.palm_normal = [0, -1]; });
  });

  it('refuses stamps and counts that are not non-negative safe integers', () => {
    for (const value of [-1, 1.5, 2 ** 53, Number.NaN, '12', null]) {
      expect(parseHandFrame({ ...fixture('frame-empty-presence.json'), seq: value })).toBeNull();
      expect(parseHandFrame({ ...fixture('frame-empty-presence.json'), t_capture_ns: value })).toBeNull();
      handIsDropped((hand) => { hand.id = value; });
    }
  });
});

describe('arrays are exactly 21 long', () => {
  for (const field of ['joints', 'joint_conf', 'depth_valid', 'image']) {
    it(`refuses ${field} with 20, 22 or no elements, and one that is not an array`, () => {
      handIsDropped((hand) => { (hand[field] as unknown[]).pop(); });
      handIsDropped((hand) => { (hand[field] as unknown[]).push((hand[field] as unknown[])[0]); });
      handIsDropped((hand) => { hand[field] = []; });
      handIsDropped((hand) => { hand[field] = { length: 21 }; });
    });
  }

  it('refuses a joint that is not three numbers, and an image point that is not two', () => {
    handIsDropped((hand) => { (hand.joints as unknown[])[4] = [0.1, 0.2]; });
    handIsDropped((hand) => { (hand.joints as unknown[])[4] = [0.1, 0.2, 0.3, 0.4]; });
    handIsDropped((hand) => { (hand.image as unknown[])[4] = [0.1, 0.2, 0.3]; });
    handIsDropped((hand) => { (hand.depth_valid as unknown[])[4] = 1; });
  });

  it('refuses a sparse array, whose holes read as undefined', () => {
    handIsDropped((hand) => { hand.joint_conf = Object.assign(new Array(21), { 0: 0.9 }); });
  });

  it(`refuses a frame with more than ${MAX_HANDS} hands, whole: that is not a desk`, () => {
    const crowd = twoHands();
    crowd.hands = Array.from({ length: MAX_HANDS + 1 }, (_, i) => ({ ...crowd.hands[0]!, id: i }));
    expect(parseHandFrame(crowd)).toBeNull();
    expect(inspectHandFrame(crowd)).toEqual({ frame: null, droppedHands: 0, clamped: 0, watchDropped: false });
  });

  it('two hands sharing an id are BOTH dropped: neither can be said to be the one that was pointing', () => {
    const twins = twoHands();
    twins.hands[1]!.id = twins.hands[0]!.id;
    const inspected = inspectHandFrame(twins);
    expect(inspected.frame).not.toBeNull();
    expect(inspected.frame!.hands).toEqual([]);
    expect(inspected.droppedHands).toBe(2);
    // With a third, honest hand beside them, that one stands.
    const three = twoHands();
    three.hands.push({ ...three.hands[1]!, id: 99 });
    three.hands[1]!.id = three.hands[0]!.id;
    const kept = inspectHandFrame(three);
    expect(kept.frame!.hands.map((hand) => hand.id)).toEqual([99]);
    expect(kept.droppedHands).toBe(2);
  });

  it('one bad hand is dropped, and the frame, its presence and its other hand stand', () => {
    const clean = parseHandFrame(twoHands())!;
    const frame = twoHands();
    frame.hands[1]!.side = 'both';
    const inspected = inspectHandFrame(frame);
    expect(inspected.droppedHands).toBe(1);
    expect(inspected.frame!.hands).toEqual([clean.hands[0]]);
    expect(inspected.frame!.presence).toBe(clean.presence);
    expect(inspected.frame!.seq).toBe(clean.seq);
    expect(inspected.frame!.t_capture_ns).toBe(clean.t_capture_ns);
  });

  it('a frame with no usable hand is still a frame, with presence kept', () => {
    // What recording A did for 111 frames: a hand with an impossible size. It used to void the frame, a
    // run of voided frames read as a silent daemon, and silence paused the machine for the rest of the session.
    const frame = twoHands();
    frame.presence = true;
    for (const hand of frame.hands) hand.size_m = 0.04611;
    const inspected = inspectHandFrame(frame);
    expect(inspected.frame).not.toBeNull();
    expect(inspected.frame!.hands).toEqual([]);
    expect(inspected.frame!.presence).toBe(true);
    expect(inspected.droppedHands).toBe(2);
    expect(inspectDaemonMessage(JSON.stringify(frame)).message).toEqual(inspected.frame);
  });
});

describe('what is merely out of range is clamped where that is harmless, and counted', () => {
  it('an image point far outside the picture is pulled to the edge of what is accepted: still outside the frame', () => {
    const raw = twoHands();
    (raw.hands[0]!.image as number[][])[8] = [7.5, -3];
    const inspected = inspectHandFrame(raw);
    expect(inspected.droppedHands).toBe(0);
    expect(inspected.clamped).toBe(2);
    const point = inspected.frame!.hands[0]!.image[8]!;
    expect(point).toEqual([2, -1]);
    // Outside 0..1, so hand-vocab.ts will not call this picture clear: nothing is decided from it.
    expect(point[0] > 1 && point[1] < 0).toBe(true);
    // An image point that is not a number at all is not "out of range", it is not a number.
    handIsDropped((hand) => { (hand.image as unknown[][])[8]![0] = Number.NaN; });
    handIsDropped((hand) => { (hand.image as unknown[][])[8]![0] = '0.5'; });
  });

  it('a frame rate outside 0..1000 is clamped: it is shown, never acted on. One that is not a number still voids the frame', () => {
    const fast = inspectHandFrame({ ...fixture('frame-empty-presence.json'), fps: 5000 });
    expect(fast.frame!.fps).toBe(1000);
    expect(fast.clamped).toBe(1);
    expect(inspectHandFrame({ ...fixture('frame-empty-presence.json'), fps: -3 }).frame!.fps).toBe(0);
    for (const fps of [Number.NaN, Number.POSITIVE_INFINITY, '60', null, undefined]) {
      expect(parseHandFrame({ ...fixture('frame-empty-presence.json'), fps })).toBeNull();
    }
  });

  it('a malformed watch block is "no watch", not a voided frame: the watch never blocks anything (S11)', () => {
    const raw = twoHands();
    raw.watch = { t_ns: 1, gyro: [0, 0, Number.NaN], quat: [0, 0, 0, 1], energy: 0.2, pinch_p: null, delay_ms: 20, rate_hz: 100, battery: 80 };
    const inspected = inspectHandFrame(raw);
    expect(inspected.frame).not.toBeNull();
    expect(inspected.frame!.watch).toBeNull();
    expect(inspected.watchDropped).toBe(true);
    expect(inspected.frame!.hands).toHaveLength(2);
    // A frame that honestly says "no watch" is not counted as having dropped one.
    expect(inspectHandFrame(fixture('frame-empty-presence.json')).watchDropped).toBe(false);
  });

  it('a clean frame is reported clean, and a message that is not a frame carries no counts', () => {
    expect(inspectHandFrame(twoHands())).toMatchObject({ droppedHands: 0, clamped: 0, watchDropped: false });
    expect(inspectDaemonMessage(fixtureText('status.json'))).toMatchObject({ droppedHands: 0, clamped: 0, watchDropped: false });
    expect(inspectDaemonMessage(fixtureText('status.json')).message?.type).toBe('status');
    expect(inspectDaemonMessage('{"type":"frame"').message).toBeNull();
  });

  it('never clamps a length or a hand size: those drop the hand', () => {
    handIsDropped((hand) => { (hand.joints as number[][])[8]![2] = 10.5; });
    handIsDropped((hand) => { (hand.palm as number[])[1] = -11; });
    handIsDropped((hand) => { hand.size_m = 0.049; });
    handIsDropped((hand) => { hand.size_m = 0.41; });
  });
});

describe('enums come from the closed sets, and the version must match', () => {
  it('refuses a frame space, a side, a source, a usb answer, a runtime or a check state that is not listed', () => {
    expect(parseHandFrame({ ...fixture('frame-empty-presence.json'), frame: 'screen' })).toBeNull();
    expect(parseHandFrame({ ...fixture('frame-empty-presence.json'), frame: 'Desk' })).toBeNull();
    handIsDropped((hand) => { hand.side = 'Right'; });
    expect(parseHello({ ...fixture('hello.json'), source: 'webcam' })).toBeNull();
    expect(parseHello({ ...fixture('hello.json'), device: { ...(fixture('hello.json').device as object), usb: 'usb4' } })).toBeNull();
    expect(parseHello({ ...fixture('hello.json'), model: { name: 'm', runtime: 'npu', warm_ms: 1 } })).toBeNull();
    const check = fixture('check.json') as { lines: Record<string, unknown>[] };
    check.lines[0]!.state = 'ok';
    expect(parseCheck(check)).toBeNull();
    const unknownLine = fixture('check.json') as { lines: Record<string, unknown>[] };
    unknownLine.lines[0]!.id = 'vibes';
    expect(parseCheck(unknownLine)).toBeNull();
  });

  it('refuses any version but this one, on a frame and on a hello', () => {
    for (const v of [0, 2, '1', 1.5, null, undefined]) {
      expect(parseHandFrame({ ...fixture('frame-empty-presence.json'), v })).toBeNull();
      expect(parseHello({ ...fixture('hello.json'), v })).toBeNull();
    }
  });

  it('refuses a truthy value where a boolean belongs: presence decides whether a drag coasts', () => {
    for (const presence of [1, 'true', null, undefined, {}]) {
      expect(parseHandFrame({ ...fixture('frame-empty-presence.json'), presence })).toBeNull();
    }
    handIsDropped((hand) => { hand.watch = 'yes'; });
  });

  it('refuses an unknown message type, and has no type that is input', () => {
    for (const type of ['move', 'button', 'click', 'release', 'frame2', '', 7, null]) {
      expect(parseDaemonMessage({ ...fixture('frame-empty-presence.json'), type })).toBeNull();
    }
  });
});

describe('the systems check carries the real camera\'s long lines (2026-12-04)', () => {
  /**
   * Line 3 as the daemon writes it for William's Gemini 335 on firmware 1.4.60, rebuilt with the
   * daemon's own functions (check.py `line_camera_streams`) from the camera's known facts; the
   * exposure figures are stand-ins. 525 characters. Until this day the sanitiser took 512 for any
   * string, refused the whole answer for this one line, and main waited out its 8 seconds and said
   * the daemon "did not answer the systems check in time" while it streamed at 60 fps.
   */
  const LINE_3 =
    '59.9 fps depth, 59.9 fps colour of 60 over 1.00 s; 0 dropped; color 640x480 @ 60 RGB, depth 848x480 @ 60 Y16 ' +
    '(hardware-aligned to colour), ir 848x480 @ 60 Y8 (left, not aligned); camera clock agrees with arrival: 16.67 ms ' +
    'steps, jitter 0.21 ms, drift +12 ppm over 15.0 s; firmware 1.4.60 is older than the recommended 1.8.10: update ' +
    'with OrbbecViewer; dot-free infrared (laser interleave) is offered by this device; not enabled; colour exposure ' +
    'fixed at 156 (auto chose 312, one frame allows 166); depth exposure left on auto';
  const withLine3 = (change: (line: Record<string, unknown>) => void): Record<string, unknown> => {
    const check = fixture('check.json') as { lines: Record<string, unknown>[] };
    change(check.lines[2]!);
    return check;
  };

  it('takes a line as long as the real camera writes, as sent', () => {
    expect(LINE_3.length).toBe(525);
    const raw = withLine3((line) => { line.value = LINE_3; });
    expect(parseCheck(raw)?.lines[2]?.value).toBe(LINE_3);
    expect(parseDaemonMessage(JSON.stringify(raw))?.type).toBe('check');
    expect(checkRefusal(raw)).toBeNull();
  });

  it('takes a value and a say up to MAX_CHECK_TEXT, and refuses one past it', () => {
    expect(MAX_CHECK_TEXT).toBe(2048);
    const at = 'x'.repeat(MAX_CHECK_TEXT);
    expect(parseCheck(withLine3((line) => { line.value = at; line.say = at; }))).not.toBeNull();
    expect(parseCheck(withLine3((line) => { line.value = `${at}x`; }))).toBeNull();
    expect(parseCheck(withLine3((line) => { line.say = `${at}x`; }))).toBeNull();
  });

  it('says which line was refused and why, so main can say it instead of waiting out a silence', () => {
    const over = 'x'.repeat(MAX_CHECK_TEXT + 1);
    expect(checkRefusal(withLine3((line) => { line.value = over; })))
      .toBe('line 3 (camera-streams): its value is 2049 characters, over the 2048 allowed');
    expect(checkRefusal(JSON.stringify(withLine3((line) => { line.say = over; }))))
      .toBe('line 3 (camera-streams): its say is 2049 characters, over the 2048 allowed');
    expect(checkRefusal(withLine3((line) => { line.state = 'ok'; })))
      .toBe('line 3 (camera-streams) is not a check line SkynetOS reads (its number, name, state or words)');
    expect(checkRefusal(withLine3((line) => { line.id = 'vibes'; })))
      .toBe('line 3 is not a check line SkynetOS reads (its number, name, state or words)');
    expect(checkRefusal({ ...fixture('check.json'), took_ms: 'soon' })).toBe('its took_ms is not a number of milliseconds');
    expect(checkRefusal({ ...fixture('check.json'), lines: 'all good' })).toBe('it has no list of lines');
  });

  it('says nothing of what is not a check, or of a check that parses', () => {
    expect(checkRefusal(fixture('check.json'))).toBeNull();
    expect(checkRefusal(fixture('status.json'))).toBeNull();
    for (const junk of [undefined, null, 42, '', 'not json', '[]', { type: 'frame' }]) expect(checkRefusal(junk)).toBeNull();
  });
});

describe('it never throws', () => {
  const junk: [string, unknown][] = [
    ['undefined', undefined],
    ['null', null],
    ['a number', 42],
    ['an empty string', ''],
    ['text that is not JSON', '{"type": "frame", '],
    ['JSON that is not an object', '[1, 2, 3]'],
    ['the JSON null', 'null'],
    ['an array', [{ type: 'frame' }]],
    ['a function', () => ({ type: 'frame' })],
    ['a symbol', Symbol('frame')],
    ['a Date', new Date(0)],
    ['an empty object', {}]
  ];
  for (const [name, value] of junk) {
    it(`returns null for ${name}`, () => {
      expect(() => parseDaemonMessage(value)).not.toThrow();
      expect(parseDaemonMessage(value)).toBeNull();
      expect(parseHandFrame(value)).toBeNull();
      expect(parseFrameHand(value)).toBeNull();
      expect(parseHello(value)).toBeNull();
      expect(parseStatus(value)).toBeNull();
      expect(parseCheck(value)).toBeNull();
      expect(parsePong(value)).toBeNull();
    });
  }

  it('returns null when reading a field throws', () => {
    const trap = new Proxy({}, {
      get() { throw new Error('boom'); },
      getOwnPropertyDescriptor() { throw new Error('boom'); },
      has() { throw new Error('boom'); }
    });
    expect(() => parseDaemonMessage(trap)).not.toThrow();
    expect(parseDaemonMessage(trap)).toBeNull();
    const getter = { ...fixture('frame-empty-presence.json') };
    Object.defineProperty(getter, 'hands', { enumerable: true, get() { throw new Error('boom'); } });
    expect(() => parseHandFrame(getter)).not.toThrow();
    expect(parseHandFrame(getter)).toBeNull();
  });

  it('refuses a flood without parsing it', () => {
    const flood = `{"type":"frame","pad":"${'x'.repeat(MAX_TEXT_CHARS)}"}`;
    expect(parseDaemonMessage(flood)).toBeNull();
  });

  it('survives ten thousand random mutations of a real frame, and whatever parses is well formed', () => {
    // A seeded generator: the same ten thousand every run.
    let seed = 20261129;
    const rng = (): number => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const poison: unknown[] = [Number.NaN, Number.POSITIVE_INFINITY, -1, 1e300, null, undefined, 'x', true, {}, [], [[]], 0, 2 ** 53];
    const paths: unknown[][] = [];
    const walk = (node: unknown, path: unknown[]): void => {
      paths.push(path);
      if (Array.isArray(node)) node.forEach((child, i) => walk(child, [...path, i]));
      else if (node && typeof node === 'object') for (const [key, child] of Object.entries(node)) walk(child, [...path, key]);
    };
    walk(twoHands(), []);
    let parsed = 0;
    for (let round = 0; round < 10_000; round++) {
      const frame = twoHands() as unknown;
      const path = paths[1 + Math.floor(rng() * (paths.length - 1))]!;
      let node = frame as Record<string | number, unknown>;
      for (let k = 0; k < path.length - 1; k++) node = node[path[k] as string | number] as Record<string | number, unknown>;
      const leaf = path[path.length - 1] as string | number;
      if (rng() < 0.2) delete node[leaf];
      else node[leaf] = poison[Math.floor(rng() * poison.length)];
      let result: ReturnType<typeof parseDaemonMessage> = null;
      expect(() => { result = parseDaemonMessage(frame); }).not.toThrow();
      const message = result as ReturnType<typeof parseDaemonMessage>;
      if (!message) continue;
      parsed += 1;
      expect(message.type).toBe('frame');
      for (const hand of (message as HandFrame).hands) {
        expect(hand.joints).toHaveLength(JOINT_COUNT);
        for (const joint of hand.joints) for (const c of joint) expect(Number.isFinite(c)).toBe(true);
        for (const c of [...hand.palm, ...hand.palm_normal, hand.size_m, hand.conf, ...hand.joint_conf]) expect(Number.isFinite(c)).toBe(true);
        expect(hand.size_m).toBeGreaterThan(0);
      }
    }
    // Some mutations are harmless (a confidence set to 0, a count set to 0): those still parse.
    expect(parsed).toBeGreaterThan(0);
    expect(parsed).toBeLessThan(10_000);
  });
});
