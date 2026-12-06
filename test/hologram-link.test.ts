import { afterEach, describe, expect, it, vi } from 'vitest';
import { GLOBE_R, type Vec3 } from '../src/renderer/hologram/gl.js';
import {
  GLOBE_PROGRAMS, GRID_STEP_DEG, Globe, LINK_SEGMENTS, LightWriter, MOON_GRID_STEP_DEG, MOON_SPECS, globeOcclusion, gridGeometry, moonExtent, pushLink,
  type Projection
} from '../src/renderer/hologram/globe.js';
import { CONTENT_W, PAPER_H } from '../src/renderer/hologram/content.js';
import { SOLO_VIEW, parseLinkView, peerLine, type LinkFlow, type LinkPeerState, type LinkView } from '../packages/shared/link.js';
import {
  LINK_DASH, LINK_DUTY, LINK_GHOST, LINK_GLOBE, LINK_MARCH_MS, LINK_MOON, LINK_PULSE_GAIN, LINK_PULSE_MS, LINK_STUB, centreGrid, centreKeepOut, dashCount,
  dashSpan, isBroken, linkRibbon, linkSpan, newLinkRibbon, peerGain, peerLabel, peerSpec, placeLabel, ribbonLight, selfLabel, type LabelRoom
} from '../packages/shared/link-globe.js';
import { cameraPose, createPose } from '../packages/shared/workbench-camera.js';

/**
 * The link on the globe (2026-12-05, docs/15-LINK.md; docs/11 § The link on the globe). The PC is the
 * globe and the laptop its largest moon; on the laptop the moon is at the centre and the PC is the
 * globe beside it; a ribbon of light joins the two, and says by how it looks whether the link is
 * there. Every decision is pure (packages/shared/link-globe.ts) and is held here; the globe's own
 * draws are held against a WebGL that only writes down what it is asked (a test has no GPU), which is
 * enough to hold the first rule: A SOLO MACHINE IS DRAWN EXACTLY AS IT WAS.
 */

const STATES: readonly LinkPeerState[] = ['linked', 'old', 'linking', 'offline', 'refused', 'unpaired'];

function view(role: 'primary' | 'satellite', state: LinkPeerState, flow: LinkFlow = 'idle', cpu: number | null = null): LinkView {
  return {
    role,
    self: { name: role === 'primary' ? 'WF_PC' : 'WF_LaptopMain', cpu: 0.2, busy: 0 },
    peer: { name: role === 'primary' ? 'WF_LaptopMain' : 'WF_PC', cpu, busy: 0, state, runner: 'none' },
    flow
  };
}

describe('which body the other machine is', () => {
  it('a solo machine has none, whatever the payload looked like', () => {
    expect(peerSpec(SOLO_VIEW)).toBeNull();
    expect(centreGrid(SOLO_VIEW)).toBe('globe');
    // A payload that does not read is a solo machine (link.ts `parseLinkView`), so it draws nothing either.
    for (const raw of [null, 42, 'primary', {}, { role: 'primary' }, { role: 'satellite', peer: 'x' }, { role: 'nonsense', peer: { name: 'A', state: 'linked' } }]) {
      const v = parseLinkView(raw);
      expect(v.peer, JSON.stringify(raw)).toBeNull();
      expect(peerSpec(v)).toBeNull();
      expect(centreGrid(v)).toBe('globe');
      expect(peerGain(v)).toBe(0);
      expect(linkRibbon(v, 1234, false).reach).toBe(0);
      expect(peerLabel(v)).toBe('');
      expect(selfLabel(v)).toBe('');
    }
    // A role with no peer is not half a link.
    expect(peerSpec({ role: 'primary', peer: null })).toBeNull();
    expect(centreGrid({ role: 'satellite', peer: null })).toBe('globe');
  });

  it('on the PC the laptop is the largest moon, and the centre stays the globe', () => {
    const v = parseLinkView(view('primary', 'linked'));
    expect(peerSpec(v)).toBe(LINK_MOON);
    expect(centreGrid(v)).toBe('globe');
    expect(LINK_MOON.grid).toBe('moon');
    expect(LINK_MOON.radius).toBeCloseTo(0.2, 6);
    for (const m of MOON_SPECS) expect(LINK_MOON.radius).toBeGreaterThan(m.radius * 1.5);
  });

  it('on the laptop the centre is the moon, and the PC is the globe: bigger, dense, and still clear of the centre', () => {
    const v = parseLinkView(view('satellite', 'linked'));
    expect(peerSpec(v)).toBe(LINK_GLOBE);
    expect(centreGrid(v)).toBe('moon');
    expect(LINK_GLOBE.grid).toBe('globe');
    expect(LINK_GLOBE.radius).toBeCloseTo(0.26, 6);
    expect(LINK_GLOBE.radius).toBeGreaterThan(LINK_MOON.radius);
  });

  it('both fit the square window from any side and leave sky between the two surfaces', () => {
    for (const body of [LINK_MOON, LINK_GLOBE]) {
      expect(moonExtent(body)).toBeLessThan(1 / GLOBE_R);
      expect(body.distance - body.radius - 1).toBeGreaterThan(0.05);
      // A lap takes well over a minute.
      expect((2 * Math.PI) / Math.abs(body.speed)).toBeGreaterThan(90_000);
    }
    // And neither could be pushed out by the width of its own track without leaving the window: they are as far out as they go.
    expect(moonExtent({ distance: LINK_MOON.distance + 0.03, radius: LINK_MOON.radius })).toBeGreaterThan(1 / GLOBE_R);
    expect(moonExtent({ distance: LINK_GLOBE.distance + 0.03, radius: LINK_GLOBE.radius })).toBeGreaterThan(1 / GLOBE_R);
  });
});

describe('a link that is not there is never drawn as one', () => {
  it('knows which states are broken', () => {
    expect(STATES.filter(isBroken)).toEqual(['offline', 'refused', 'unpaired']);
  });

  it('a broken link\'s body is a ghost; a healthy one is whole, and a little brighter with a CPU that was read', () => {
    for (const role of ['primary', 'satellite'] as const) {
      for (const s of STATES) {
        const g = peerGain(view(role, s));
        if (isBroken(s)) expect(g).toBe(LINK_GHOST);
        else expect(g).toBeGreaterThan(LINK_GHOST * 2);
      }
    }
    expect(peerGain(view('primary', 'linked'))).toBe(1);
    expect(peerGain(view('primary', 'linked', 'idle', 0.5))).toBeGreaterThan(1);
    expect(peerGain(view('primary', 'linked', 'idle', 1))).toBeLessThanOrEqual(1.2 + 1e-9);
    // Dialling and too-old are dimmer than linked, and a broken link's CPU (stale) lifts nothing.
    expect(peerGain(view('primary', 'linking'))).toBeLessThan(peerGain(view('primary', 'old')));
    expect(peerGain(view('primary', 'old'))).toBeLessThan(1);
    expect(peerGain(view('primary', 'offline', 'idle', 1))).toBe(LINK_GHOST);
  });

  it('the ribbon reaches the other body only when the link is up or being dialled', () => {
    for (const reduced of [false, true]) {
      for (const s of STATES) {
        const r = linkRibbon(view('primary', s, 'both'), 5000, reduced);
        if (s === 'unpaired') expect(r.reach).toBe(0);
        else if (isBroken(s)) expect(r.reach).toBe(LINK_STUB);
        else expect(r.reach).toBe(1);
        // Nothing travels along a link that is not linked.
        if (s !== 'linked') expect(r.pulseCount).toBe(0);
        // Only a dialling link is dashed.
        expect(r.dash > 0).toBe(s === 'linking');
      }
    }
    expect(LINK_STUB).toBeLessThan(0.5);
  });

  it('a stub trails off to nothing and is dark past its end; a whole ribbon is lit to the other body', () => {
    const stub = linkRibbon(view('primary', 'offline'), 0, false);
    expect(ribbonLight(stub, 0)).toBeCloseTo(stub.light, 6);
    expect(ribbonLight(stub, LINK_STUB)).toBe(0);
    expect(ribbonLight(stub, LINK_STUB * 0.9)).toBeLessThan(stub.light);
    expect(ribbonLight(stub, LINK_STUB + 0.01)).toBe(0);
    expect(ribbonLight(stub, 1)).toBe(0);
    const whole = linkRibbon(view('primary', 'old'), 0, false);
    expect(ribbonLight(whole, 1)).toBeCloseTo(whole.light, 6);
    expect(ribbonLight(whole, 0.5)).toBeCloseTo(whole.light, 6);
    expect(ribbonLight(whole, -0.01)).toBe(0);
    // A broken link is dimmer than a healthy one even where it is lit.
    expect(stub.light).toBeLessThan(whole.light);
  });
});

describe('the ribbon says which way work is moving', () => {
  const at = (flow: LinkFlow, now: number, reduced = false) => linkRibbon(view('primary', 'linked', flow), now, reduced);

  it('out: one pulse leaves this machine and arrives at the other', () => {
    const a = at('out', 100), b = at('out', 500), c = at('out', LINK_PULSE_MS + 100);
    expect(a.pulseCount).toBe(1);
    expect(b.pulses[0]!).toBeGreaterThan(a.pulses[0]!);
    expect(a.pulses[0]!).toBeCloseTo(100 / LINK_PULSE_MS, 5);
    // One crossing later it is where it was: the pulses are a function of the clock, nothing is kept.
    expect(c.pulses[0]!).toBeCloseTo(a.pulses[0]!, 5);
  });

  it('in: the pulse comes the other way', () => {
    const a = at('in', 100), b = at('in', 500);
    expect(a.pulseCount).toBe(1);
    expect(b.pulses[0]!).toBeLessThan(a.pulses[0]!);
    expect(a.pulses[0]!).toBeCloseTo(1 - 100 / LINK_PULSE_MS, 5);
  });

  it('both: one each way, never starting together', () => {
    const a = at('both', 100), b = at('both', 300);
    expect(a.pulseCount).toBe(2);
    expect(b.pulses[0]!).toBeGreaterThan(a.pulses[0]!);
    expect(b.pulses[1]!).toBeLessThan(a.pulses[1]!);
    const start = at('both', 0);
    expect(start.pulses[0]!).toBe(0);
    expect(start.pulses[1]!).toBeCloseTo(0.5, 6);
  });

  it('idle: no pulses, a slow breathing only', () => {
    const lights = [0, 900, 1800, 2700].map((t) => at('idle', t));
    for (const r of lights) { expect(r.pulseCount).toBe(0); expect(r.reach).toBe(1); expect(r.dash).toBe(0); }
    expect(new Set(lights.map((r) => r.light.toFixed(3))).size).toBeGreaterThan(1);
    for (const r of lights) { expect(r.light).toBeGreaterThan(0.4); expect(r.light).toBeLessThan(0.8); }
  });

  it('a pulse is a bump of light where it is, and nowhere else', () => {
    const r = at('out', LINK_PULSE_MS * 0.5);
    expect(r.pulses[0]!).toBeCloseTo(0.5, 6);
    expect(ribbonLight(r, 0.5)).toBeCloseTo(r.light + LINK_PULSE_GAIN, 5);
    expect(ribbonLight(r, 0.02)).toBeCloseTo(r.light, 3);
    expect(ribbonLight(r, 0.98)).toBeCloseTo(r.light, 3);
  });

  it('a link older than the link never pulses, whatever the flow says', () => {
    for (const flow of ['idle', 'out', 'in', 'both'] as const) {
      const a = linkRibbon(view('satellite', 'old', flow), 100, false);
      const b = linkRibbon(view('satellite', 'old', flow), 1900, false);
      expect(a.pulseCount).toBe(0);
      expect(a.light).toBe(b.light);
    }
  });

  it('writes into the ribbon it is handed and allocates none', () => {
    const r = newLinkRibbon();
    const pulses = r.pulses;
    expect(linkRibbon(view('primary', 'linked', 'both'), 700, false, r)).toBe(r);
    expect(r.pulseCount).toBe(2);
    expect(linkRibbon(view('primary', 'offline'), 700, false, r)).toBe(r);
    expect(r.pulses).toBe(pulses);
    expect(r.pulseCount).toBe(0);
    expect(r.reach).toBe(LINK_STUB);
  });
});

describe('dialling: dashes marching outward from the centre', () => {
  const span = new Float64Array(2);
  const dashes = (now: number, reduced = false): [number, number][] => {
    const r = linkRibbon(view('satellite', 'linking'), now, reduced);
    const out: [number, number][] = [];
    for (let k = 0; k < dashCount(r); k++) if (dashSpan(r, k, span)) out.push([span[0]!, span[1]!]);
    return out;
  };

  it('is gaps and dashes all the way across, each dash inside the ribbon', () => {
    const d = dashes(0);
    expect(d.length).toBe(Math.round(1 / LINK_DASH));
    for (const [a, b] of d) {
      expect(a).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThanOrEqual(1);
      expect(b - a).toBeCloseTo(LINK_DASH * LINK_DUTY, 6);
    }
    for (let i = 1; i < d.length; i++) expect(d[i]![0]).toBeGreaterThan(d[i - 1]![1]);
  });

  it('marches away from the centre, and one period later is where it started', () => {
    const a = dashes(0), b = dashes(LINK_MARCH_MS * 0.25), c = dashes(LINK_MARCH_MS);
    // The same dash, a quarter of a period on, is further out.
    expect(b.find(([s]) => s > 0.01)![0]).toBeGreaterThan(a[0]![0]);
    expect(b[b.length - 1]![0]).toBeGreaterThan(a[a.length - 1]![0]);
    expect(c).toEqual(a);
    // A dash enters at the root and leaves at the tip cut short, never past either end.
    for (const t of [0.1, 0.4, 0.6, 0.75, 0.9]) {
      for (const [s, e] of dashes(LINK_MARCH_MS * t)) { expect(s).toBeGreaterThanOrEqual(0); expect(e).toBeLessThanOrEqual(1); expect(e).toBeGreaterThan(s); }
    }
    expect(dashes(LINK_MARCH_MS * 0.75)[0]![0]).toBe(0);
  });

  it('a solid ribbon has no dashes', () => {
    const r = linkRibbon(view('primary', 'linked'), 0, false);
    expect(dashCount(r)).toBe(0);
    expect(dashSpan(r, 0, span)).toBe(false);
  });
});

describe('reduced motion: nothing travels, and the state still reads', () => {
  it('linked is steady with no pulses, at any moment and for any flow', () => {
    for (const flow of ['idle', 'out', 'in', 'both'] as const) {
      const a = linkRibbon(view('primary', 'linked', flow), 0, true);
      const b = linkRibbon(view('primary', 'linked', flow), 1234, true);
      expect(a.pulseCount).toBe(0);
      expect(a.light).toBe(b.light);
      expect(a.reach).toBe(1);
      expect(a.dash).toBe(0);
    }
  });

  it('linking is dashed and does not march; broken is a stub or nothing', () => {
    const a = linkRibbon(view('primary', 'linking'), 0, true);
    const b = linkRibbon(view('primary', 'linking'), LINK_MARCH_MS * 0.4, true);
    expect(a.dash).toBe(LINK_DASH);
    expect(a.march).toBe(0);
    expect(b.march).toBe(0);
    expect(linkRibbon(view('primary', 'offline'), 0, true).reach).toBe(LINK_STUB);
    expect(linkRibbon(view('primary', 'refused'), 0, true).reach).toBe(LINK_STUB);
    expect(linkRibbon(view('primary', 'unpaired'), 0, true).reach).toBe(0);
  });
});

describe('where the ribbon starts and ends', () => {
  const ends = new Float64Array(6);

  it('from the point of the centre\'s surface that faces the other body, straight to that body\'s near surface', () => {
    const c: Vec3 = [0.9, -0.5, 0.8];
    const d = Math.hypot(...c);
    expect(linkSpan(c[0], c[1], c[2], 0.2, 1, ends)).toBe(true);
    // The root is on the unit sphere, the tip a body's radius short of its centre, and all three are on one line.
    expect(Math.hypot(ends[0]!, ends[1]!, ends[2]!)).toBeCloseTo(1, 9);
    expect(Math.hypot(ends[3]!, ends[4]!, ends[5]!)).toBeCloseTo(d - 0.2, 9);
    expect(Math.hypot(c[0] - ends[3]!, c[1] - ends[4]!, c[2] - ends[5]!)).toBeCloseTo(0.2, 9);
    for (let i = 0; i < 3; i++) {
      expect(ends[i]! * d).toBeCloseTo(c[i]!, 9);
      expect(ends[3 + i]! / (d - 0.2)).toBeCloseTo(c[i]! / d, 9);
    }
  });

  it('is nothing when the two surfaces touch or overlap', () => {
    expect(linkSpan(1.1, 0, 0, 0.2, 1, ends)).toBe(false);
    expect(linkSpan(1.2, 0, 0, 0.2, 1, ends)).toBe(false);
    expect(linkSpan(0, 0, 0, 0.2, 1, ends)).toBe(false);
    // Both specs leave room at every point of their orbits (the distance is constant).
    expect(linkSpan(LINK_MOON.distance, 0, 0, LINK_MOON.radius, 1, ends)).toBe(true);
    expect(linkSpan(0, 0, -LINK_GLOBE.distance, LINK_GLOBE.radius, 1, ends)).toBe(true);
  });
});

describe('the ribbon as light (globe.ts pushLink)', () => {
  const proj: Projection = { scale: GLOBE_R, aspect: 1, width: 480, height: 480 };
  const side: Vec3 = [LINK_MOON.distance, 0, 0];
  const write = (r: ReturnType<typeof newLinkRibbon>, centre: Readonly<Vec3> = side, fade = 1, p: Projection = proj): LightWriter => {
    const out = new LightWriter(8);
    pushLink(out, p, centre, LINK_MOON.radius, r, fade);
    return out;
  };
  /** The vertices as rows: clip x, y, intensity, position across. */
  const rows = (w: LightWriter): number[][] => {
    const v = w.view();
    const out: number[][] = [];
    for (let i = 0; i < v.length; i += 4) out.push([v[i]!, v[i + 1]!, v[i + 2]!, v[i + 3]!]);
    return out;
  };

  it('a whole ribbon is whole triangles from one surface to the other, inside the canvas, with no ink', () => {
    const w = write(linkRibbon(view('primary', 'linked'), 0, true));
    expect(w.vertices).toBe(LINK_SEGMENTS * 6);
    const v = rows(w);
    const xs = v.map((r) => r[0]!);
    // From the centre's limb (the globe's radius on screen) to the other body's near edge.
    expect(Math.min(...xs)).toBeCloseTo(GLOBE_R, 4);
    expect(Math.max(...xs)).toBeCloseTo((LINK_MOON.distance - LINK_MOON.radius) * GLOBE_R, 4);
    for (const r of v) {
      expect(Math.abs(r[0]!)).toBeLessThan(1);
      expect(Math.abs(r[1]!)).toBeLessThan(1);
      // -1..1 across and nothing added: the light program reads no ink, so it writes grey (red never over green or blue).
      expect(Math.abs(r[3]!)).toBe(1);
      expect(r[2]!).toBeGreaterThan(0);
    }
    // About five device pixels wide at 480.
    const ys = v.map((r) => r[1]!);
    expect((Math.max(...ys) - Math.min(...ys)) * 240).toBeCloseTo(4.8, 3);
    expect(GLOBE_PROGRAMS.light.fragment).toContain('o = vec4(i, i, i, i);');
  });

  it('a pulse is brighter than the ribbon it runs along', () => {
    const steady = Math.max(...rows(write(linkRibbon(view('primary', 'linked'), 0, true))).map((r) => r[2]!));
    const pulsing = Math.max(...rows(write(linkRibbon(view('primary', 'linked', 'out'), LINK_PULSE_MS * 0.5, false))).map((r) => r[2]!));
    expect(pulsing).toBeGreaterThan(steady * 1.3);
  });

  it('a dialling link is separate dashes; a broken one stops well short; an unpaired one writes nothing', () => {
    const dashed = write(linkRibbon(view('primary', 'linking'), 0, true));
    expect(dashed.vertices).toBe(Math.round(1 / LINK_DASH) * 6);
    const stub = rows(write(linkRibbon(view('primary', 'offline'), 0, true)));
    expect(stub.length).toBeGreaterThan(0);
    expect(stub.length % 3).toBe(0);
    const reach = GLOBE_R * (1 + LINK_STUB * (LINK_MOON.distance - LINK_MOON.radius - 1));
    expect(Math.max(...stub.map((r) => r[0]!))).toBeLessThanOrEqual(reach + 1e-6);
    expect(Math.max(...stub.map((r) => r[0]!))).toBeLessThan((LINK_MOON.distance - LINK_MOON.radius) * GLOBE_R - 0.02);
    expect(write(linkRibbon(view('primary', 'unpaired'), 0, true)).vertices).toBe(0);
    expect(write(newLinkRibbon()).vertices).toBe(0);
  });

  it('fades with the orbit, hides behind the globe, and is nothing seen end on', () => {
    const r = linkRibbon(view('primary', 'linked'), 0, true);
    const full = Math.max(...rows(write(r)).map((x) => x[2]!));
    const half = Math.max(...rows(write(r, side, 0.5)).map((x) => x[2]!));
    expect(half).toBeCloseTo(full * 0.5, 5);
    expect(write(r, side, 0).vertices).toBe(0);
    // Behind the globe, a little off the axis: what is written is a ghost through the glass.
    const behind: Vec3 = [0.25, 0.1, -Math.sqrt(LINK_MOON.distance ** 2 - 0.25 ** 2 - 0.1 ** 2)];
    expect(globeOcclusion(behind[0], behind[1], behind[2])).toBeLessThan(0.2);
    const ghost = Math.max(...rows(write(r, behind)).map((x) => x[2]!));
    expect(ghost).toBeLessThan(full * 0.25);
    // Dead ahead: the ribbon points at the eye and has no length on screen.
    expect(write(r, [0, 0, LINK_MOON.distance]).vertices).toBe(0);
  });

  it('goes through the Workbench\'s camera when there is one, and writes nothing that is behind the eye', () => {
    const r = linkRibbon(view('primary', 'linked'), 0, true);
    const outside = cameraPose(0, 1, 1, createPose());
    const w = write(r, side, 1, { ...proj, cam: outside });
    expect(w.vertices).toBe(LINK_SEGMENTS * 6);
    for (const row of rows(w)) { expect(Number.isFinite(row[0]!)).toBe(true); expect(Number.isFinite(row[1]!)).toBe(true); }
    // The same ribbon through the camera at rest outside lands where the fixed eye puts it, to a pixel or so.
    const fixed = rows(write(r));
    const cam = rows(w);
    expect(Math.abs(cam[0]![0]! - fixed[0]![0]!) * 240).toBeLessThan(2);
    const inside = cameraPose(1, 1, 1, createPose());
    const far: Vec3 = [0, 0, LINK_MOON.distance * 4];
    expect(write(r, far, 1, { ...proj, cam: inside }).vertices % 3).toBe(0);
  });
});

describe('the words', () => {
  it('beside the other body: the same line the LINK panel uses', () => {
    for (const role of ['primary', 'satellite'] as const) {
      for (const s of STATES) {
        const v = view(role, s, 'idle', 0.12);
        expect(peerLabel(v)).toBe(peerLine(v));
      }
    }
    expect(peerLabel(view('primary', 'linked', 'idle', 0.12))).toBe('WF_LAPTOPMAIN · LINKED · CPU 12%');
    expect(peerLabel(view('satellite', 'offline'))).toBe('WF_PC · OFFLINE');
  });

  it('stream mode names no machine', () => {
    expect(peerLabel(view('primary', 'linked', 'idle', 0.12), true)).toBe('LAPTOP · LINKED · CPU 12%');
    expect(peerLabel(view('satellite', 'refused'), true)).toBe(peerLine({ ...view('satellite', 'refused'), peer: { ...view('satellite', 'refused').peer!, name: '' } }));
    expect(peerLabel(view('satellite', 'refused'), true).startsWith('PC · REFUSED')).toBe(true);
    expect(selfLabel(view('satellite', 'linked'), true)).toBe('THIS MACHINE · THE MOON');
  });

  it('only the laptop is told it is the moon', () => {
    expect(selfLabel(view('satellite', 'linked'))).toBe('WF_LAPTOPMAIN · THE MOON');
    expect(selfLabel(view('satellite', 'offline'))).toBe('WF_LAPTOPMAIN · THE MOON');
    expect(selfLabel({ ...view('satellite', 'linked'), self: { name: '', cpu: null, busy: 0 } })).toBe('THIS MACHINE · THE MOON');
    expect(selfLabel(view('primary', 'linked'))).toBe('');
    expect(selfLabel(SOLO_VIEW)).toBe('');
  });
});

describe('where the words go', () => {
  // A 470 x 330 stage with the canvas's 330 px square centred in it: the default window, near enough.
  const R = (GLOBE_R * 330) / 2;
  const room = (over: Partial<LabelRoom> = {}): LabelRoom => ({ stageW: 470, stageH: 330, w: 190, h: 13, top: 34, foot: 26, cx: 235, cy: 165, halfW: R * 0.75, halfH: R, panel: true, gap: 3, ...over });
  const at = new Int32Array(2);
  const overlaps = (r: LabelRoom): boolean => r.panel && at[0]! < r.cx + r.halfW && at[0]! + r.w > r.cx - r.halfW && at[1]! < r.cy + r.halfH && at[1]! + r.h > r.cy - r.halfH;

  it('under a body in the lower half and over one in the upper, centred on it, in whole pixels', () => {
    const r = room({ w: 100 });
    expect(placeLabel(400.4, 250.6, 20, r, at)).toBe(true);
    expect([at[0], at[1]]).toEqual([Math.round(400.4 - 50), Math.round(250.6 + 20 + 3)]);
    expect(placeLabel(60.2, 90.3, 20, r, at)).toBe(true);
    expect([at[0], at[1]]).toEqual([Math.round(60.2 - 50), Math.round(90.3 - 20 - 3 - 13)]);
  });

  it('never on the centre panel, the corner readouts or the caption\'s foot, wherever the body is', () => {
    const r = room();
    let placed = 0;
    // Every place a body can be drawn, the middle of the globe included (it passes in front of it and behind it).
    for (let bx = -40; bx <= 510; bx += 11) {
      for (let by = -40; by <= 370; by += 7) {
        if (!placeLabel(bx, by, 28, r, at)) continue;
        placed++;
        expect(Number.isInteger(at[0]) && Number.isInteger(at[1])).toBe(true);
        expect(overlaps(r), `${bx},${by}`).toBe(false);
        expect(at[0]!).toBeGreaterThanOrEqual(0);
        expect(at[0]! + r.w).toBeLessThanOrEqual(r.stageW);
        expect(at[1]!).toBeGreaterThanOrEqual(r.top);
        expect(at[1]! + r.h).toBeLessThanOrEqual(r.stageH - r.foot);
      }
    }
    expect(placed).toBeGreaterThan(1000);
  });

  it('a body in front of the globe: the words go out past the panel\'s edge on the body\'s side', () => {
    const r = room();
    expect(placeLabel(235, 200, 28, r, at)).toBe(true);
    expect(at[1]!).toBe(Math.round(165 + R + 3));
    expect(placeLabel(235, 150, 28, r, at)).toBe(true);
    expect(at[1]! + r.h).toBe(Math.round(165 - R - 3));
  });

  it('with no clear place it is not shown, rather than shown over the panel', () => {
    // A stage so short the panel fills it between the readouts and the caption.
    const r = room({ stageH: 200, cy: 100, halfH: 90 });
    expect(placeLabel(235, 150, 28, r, at)).toBe(false);
    // Out at the side there is still room for a line that fits beside the panel, and none for one that does not.
    expect(placeLabel(40, 150, 28, r, at)).toBe(false);
    const narrow = room({ stageH: 200, cy: 100, halfH: 90, w: 100 });
    expect(placeLabel(40, 150, 28, narrow, at)).toBe(true);
    expect(overlaps(narrow)).toBe(false);
    // With nothing at the centre there is no panel to keep off: the words sit by the body, over the globe if that is where it is.
    const free = room({ stageH: 200, cy: 100, halfH: 90, panel: false });
    expect(placeLabel(235, 120, 28, free, at)).toBe(true);
    expect([at[0], at[1]]).toEqual([235 - 95, 120 + 28 + 3]);
    // Nothing measured yet: nothing placed.
    expect(placeLabel(40, 150, 28, room({ w: 0 }), at)).toBe(false);
  });

  it('the panel\'s box is the largest the scene draws: whole multiples of the content texture, never under one', () => {
    const keep = new Float64Array(2);
    // A 330 px canvas: the globe is 96 px, the panel one texture (192 x 256), wider than the globe's own 0.75.
    centreKeepOut(R, 1, keep, CONTENT_W, PAPER_H);
    expect(keep[0]).toBe(CONTENT_W / 2);
    expect(keep[1]).toBe(PAPER_H / 2);
    // The defaults are content.ts's own numbers.
    const byDefault = new Float64Array(2);
    centreKeepOut(R, 1, byDefault);
    expect([...byDefault]).toEqual([...keep]);
    // A 1080 px canvas: the globe is 313 px, 1.3 radii hold two textures.
    centreKeepOut(313, 1, keep);
    expect(keep[0]).toBe(Math.max(313 * 0.75, CONTENT_W));
    expect(keep[1]).toBe(Math.max(313, PAPER_H));
    // At two device pixels a CSS pixel the texture is half the size in CSS pixels.
    centreKeepOut(96, 2, keep);
    expect(keep[0]).toBe(Math.max(96 * 0.75, CONTENT_W / 2 / 2));
    expect(keep[1]).toBe(Math.max(96, PAPER_H / 2 / 2));
  });
});

/* ────────────────────────── the globe's own draws, against a WebGL that only writes down what it is asked ────────────────────────── */

interface Recorder { gl: WebGL2RenderingContext; calls: string[]; made: { buffers: number; programs: number } }

function recorder(): Recorder {
  const calls: string[] = [];
  const made = { buffers: 0, programs: 0 };
  const show = (a: unknown): string => {
    if (typeof a === 'number') return Number.isInteger(a) ? String(a) : a.toFixed(5);
    if (a instanceof Float32Array || a instanceof Float64Array) return `[${Array.from(a.length > 16 ? a.subarray(0, 16) : a, (x) => x.toFixed(5)).join(' ')}${a.length > 16 ? ` …${a.length}` : ''}]`;
    if (a && typeof a === 'object' && 'tag' in a) return String((a as { tag: string }).tag);
    return String(a);
  };
  const fixed: Record<string, unknown> = { drawingBufferWidth: 480, drawingBufferHeight: 480 };
  const gl = new Proxy(fixed, {
    get(target, prop) {
      if (typeof prop !== 'string') return undefined;
      if (prop in target) return target[prop];
      // A constant is its own name, so the log reads LINES, POINTS, TRIANGLES.
      if (/^[A-Z][A-Z0-9_]*$/.test(prop)) return prop;
      return (...args: unknown[]): unknown => {
        calls.push(`${prop}(${args.map(show).join(', ')})`);
        switch (prop) {
          case 'createShader': return { tag: 'shader' };
          case 'createProgram': made.programs++; return { tag: `program${made.programs}` };
          case 'createBuffer': made.buffers++; return { tag: `buffer${made.buffers}` };
          case 'getShaderParameter': case 'getProgramParameter': return true;
          case 'getAttribLocation': return 0;
          case 'getUniformLocation': return { tag: String(args[1]) };
          default: return undefined;
        }
      };
    }
  });
  return { gl: gl as unknown as WebGL2RenderingContext, calls, made };
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

/** One frame as renderer.ts makes it, as far as the globe goes: `use`, the grid (and the moons), the pins (and the light). */
function drawFrame(g: Globe): void {
  g.use({ rot: IDENTITY, scale: GLOBE_R, aspect: 1, bands: [0, 0, 0, 0, 0, 0, 0, 0], rms: 0, gridAlpha: 1, pointSize: 2.2, reaction: null });
  g.drawGrid();
  g.drawPins(1.2, 4.8);
}

const draws = (calls: readonly string[]): string[] => calls.filter((c) => c.startsWith('drawArrays('));
const DENSE = gridGeometry(GRID_STEP_DEG);
const SPARSE = gridGeometry(MOON_GRID_STEP_DEG);
const dense = { lines: `drawArrays(LINES, 0, ${DENSE.lines.length / 4})`, points: `drawArrays(POINTS, 0, ${DENSE.points.length / 4})` };
const sparse = { lines: `drawArrays(LINES, 0, ${SPARSE.lines.length / 4})`, points: `drawArrays(POINTS, 0, ${SPARSE.points.length / 4})` };
const DISC = 'drawArrays(TRIANGLES, 0, 6)';

describe('the globe draws it (a WebGL that only records)', () => {
  let clock = 1000;
  const tick = (ms = 16): void => { clock += ms; };
  const make = (): { g: Globe; rec: Recorder } => {
    const rec = recorder();
    return { g: new Globe(rec.gl), rec };
  };
  const start = (): void => {
    clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
  };
  afterEach(() => { vi.restoreAllMocks(); });

  it('A SOLO MACHINE IS DRAWN EXACTLY AS IT WAS: call for call, value for value, and after a link has come and gone', () => {
    start();
    const never = make();
    const told = make();
    const was = make();
    told.g.setLink(SOLO_VIEW);
    told.g.setLink(parseLinkView({ role: 'primary', peer: null }));
    // `was` is linked for a while, as a primary and as a satellite, then is solo again.
    was.g.setLink(parseLinkView(view('primary', 'linked', 'both', 0.4)));
    for (let f = 0; f < 4; f++) { tick(); for (const x of [never, told, was]) drawFrame(x.g); }
    was.g.setLink(parseLinkView(view('satellite', 'offline')));
    for (let f = 0; f < 4; f++) { tick(); for (const x of [never, told, was]) drawFrame(x.g); }
    // While it was linked it did draw more.
    expect(was.rec.calls.length).toBeGreaterThan(never.rec.calls.length);
    was.g.setLink(SOLO_VIEW);
    for (const x of [never, told, was]) x.rec.calls.length = 0;
    tick();
    for (const x of [never, told, was]) drawFrame(x.g);
    expect(never.rec.calls.length).toBeGreaterThan(40);
    expect(told.rec.calls).toEqual(never.rec.calls);
    expect(was.rec.calls).toEqual(never.rec.calls);
    // The four moons and nothing else: a disc each, a sparse grid each, the centre's dense grid once.
    const d = draws(never.rec.calls);
    expect(d.filter((c) => c === DISC).length).toBe(MOON_SPECS.length);
    expect(d.filter((c) => c === dense.lines).length).toBe(1);
    expect(d.filter((c) => c === sparse.lines).length).toBe(MOON_SPECS.length);
    expect(never.g.peerAnchor(new Float32Array(3))).toBe(false);
    expect(was.g.peerAnchor(new Float32Array(3))).toBe(false);
  });

  it('a role that changes while the window is open makes no buffer and no program', () => {
    start();
    const { g, rec } = make();
    const atStart = { ...rec.made };
    expect(atStart.buffers).toBeGreaterThan(0);
    const turns: LinkView[] = [view('primary', 'linking'), view('primary', 'linked', 'out', 0.9), view('satellite', 'linked', 'in'), view('satellite', 'refused'), SOLO_VIEW, view('satellite', 'old'), view('primary', 'unpaired'), SOLO_VIEW];
    for (const v of turns) {
      g.setLink(parseLinkView(v));
      for (let f = 0; f < 3; f++) { tick(); drawFrame(g); }
    }
    expect(rec.made).toEqual(atStart);
    expect(rec.calls.some((c) => c.startsWith('deleteBuffer(') || c.startsWith('deleteProgram('))).toBe(false);
  });

  it('on the PC: one more body after the four moons, with the moons\' grid, and the centre is still the globe', () => {
    start();
    const { g, rec } = make();
    g.setLink(parseLinkView(view('primary', 'linked', 'out', 0.3)));
    // The body's light eases in: a second of frames.
    for (let f = 0; f < 60; f++) { tick(); drawFrame(g); }
    rec.calls.length = 0;
    tick();
    drawFrame(g);
    const d = draws(rec.calls);
    expect(d[0]).toBe(dense.lines);
    expect(d[1]).toBe(dense.points);
    expect(d.filter((c) => c === DISC).length).toBe(MOON_SPECS.length + 1);
    expect(d.filter((c) => c === sparse.lines).length).toBe(MOON_SPECS.length + 1);
    expect(d.filter((c) => c === dense.lines).length).toBe(1);
    // The largest of them: the last body bound is a fifth of the globe.
    const spreads = rec.calls.filter((c) => c.startsWith('uniform1f(uSpread, ')).map((c) => Number(c.slice('uniform1f(uSpread, '.length, -1)));
    expect(Math.max(...spreads.filter((s) => s < 1))).toBeCloseTo(LINK_MOON.radius, 4);
    // The words have a body to sit beside, inside the canvas.
    const a = new Float32Array(3);
    expect(g.peerAnchor(a)).toBe(true);
    expect(Math.hypot(a[0]!, a[1]!) + a[2]!).toBeLessThan(1);
    expect(a[2]!).toBeGreaterThan(LINK_MOON.radius * GLOBE_R * 0.7);
  });

  it('on the laptop: the centre wears the moons\' grid, and the other body the globe\'s', () => {
    start();
    const { g, rec } = make();
    g.setLink(parseLinkView(view('satellite', 'linked')));
    for (let f = 0; f < 60; f++) { tick(); drawFrame(g); }
    rec.calls.length = 0;
    tick();
    drawFrame(g);
    const d = draws(rec.calls);
    // The centre first, sparse, and only once: at rest outside there is no second grid under it.
    expect(d[0]).toBe(sparse.lines);
    expect(d[1]).toBe(sparse.points);
    expect(d.filter((c) => c === sparse.lines).length).toBe(1 + MOON_SPECS.length);
    // The PC: one more disc, and the dense grid drawn once, small, after the moons.
    expect(d.filter((c) => c === DISC).length).toBe(MOON_SPECS.length + 1);
    expect(d.filter((c) => c === dense.lines).length).toBe(1);
    expect(d.lastIndexOf(dense.lines)).toBeGreaterThan(d.lastIndexOf(sparse.lines));
    const spreads = rec.calls.filter((c) => c.startsWith('uniform1f(uSpread, ')).map((c) => Number(c.slice('uniform1f(uSpread, '.length, -1)));
    expect(Math.max(...spreads.filter((s) => s < 1))).toBeCloseTo(LINK_GLOBE.radius, 4);
  });

  it('inside the Workbench the laptop\'s centre is the dense wall again, and the other body, its ribbon and its label are gone with the orbit', () => {
    start();
    const { g, rec } = make();
    g.setLink(parseLinkView(view('satellite', 'linked', 'both')));
    for (let f = 0; f < 60; f++) { tick(); drawFrame(g); }
    const lightAt = (): number => {
      // The light the frame uploads: the last bufferSubData before the light's TRIANGLES draw (absent when nothing was written).
      const i = rec.calls.findIndex((c) => /^drawArrays\(TRIANGLES, 0, (?!6\))/.test(c));
      return i < 0 ? 0 : Number(/drawArrays\(TRIANGLES, 0, (\d+)\)/.exec(rec.calls[i]!)![1]);
    };
    rec.calls.length = 0;
    tick();
    drawFrame(g);
    const outsideLight = lightAt();
    expect(outsideLight).toBeGreaterThan(0);

    // Half way in: both grids on the centre, sharing its light.
    const mid = cameraPose(0.2, 1, 1, createPose());
    expect(mid.orbitFade).toBeGreaterThan(0.05);
    expect(mid.orbitFade).toBeLessThan(0.95);
    g.setCamera(mid);
    rec.calls.length = 0;
    tick();
    drawFrame(g);
    let d = draws(rec.calls);
    expect(d.slice(0, 4)).toEqual([sparse.lines, sparse.points, dense.lines, dense.points]);
    const globals = rec.calls.filter((c) => c.startsWith('uniform1f(uGlobal, ')).map((c) => Number(c.slice('uniform1f(uGlobal, '.length, -1)));
    // upload sets the grid's alpha, then the sparse grid's share and the dense grid's share add up to it.
    expect(globals[1]! + globals[2]!).toBeCloseTo(globals[0]!, 4);

    // All the way in: the globe's own grid, whole, once; no moon, no other body, no light of the link's, no label.
    const inside = cameraPose(1, 1, 1, createPose());
    expect(inside.orbitFade).toBe(0);
    g.setCamera(inside);
    rec.calls.length = 0;
    tick();
    drawFrame(g);
    d = draws(rec.calls);
    expect(d[0]).toBe(dense.lines);
    expect(d[1]).toBe(dense.points);
    expect(d.filter((c) => c === sparse.lines).length).toBe(0);
    expect(d.filter((c) => c === DISC).length).toBe(0);
    expect(d.filter((c) => c === dense.lines).length).toBe(1);
    expect(lightAt()).toBe(0);
    expect(g.peerAnchor(new Float32Array(3))).toBe(false);

    // And a solo machine inside is what it was: the same draws as a globe that was never linked.
    const solo = make();
    solo.g.setCamera(inside);
    tick();
    drawFrame(solo.g);
    g.setLink(SOLO_VIEW);
    rec.calls.length = 0;
    drawFrame(g);
    expect(draws(rec.calls)).toEqual(draws(solo.rec.calls));
  });

  it('a broken link: the body is a ghost and the light is less than a healthy link\'s', () => {
    start();
    const light = (v: LinkView): { global: number; vertices: number } => {
      const { g, rec } = make();
      g.setLink(parseLinkView(v));
      for (let f = 0; f < 120; f++) { tick(); drawFrame(g); }
      rec.calls.length = 0;
      tick();
      drawFrame(g);
      // The other body's grid is bound last of the bodies: the uGlobal just before its LINES draw.
      const at = rec.calls.lastIndexOf(sparse.lines);
      const before = rec.calls.slice(0, at).reverse().find((c) => c.startsWith('uniform1f(uGlobal, '))!;
      const tri = rec.calls.find((c) => /^drawArrays\(TRIANGLES, 0, (?!6\))/.test(c));
      return { global: Number(before.slice('uniform1f(uGlobal, '.length, -1)), vertices: tri ? Number(/(\d+)\)$/.exec(tri)![1]) : 0 };
    };
    clock = 1000;
    const healthy = light(view('primary', 'linked'));
    clock = 1000;
    const offline = light(view('primary', 'offline'));
    clock = 1000;
    const unpaired = light(view('primary', 'unpaired'));
    // The same moment on the same orbit, so the only difference is the state.
    expect(offline.global).toBeLessThan(healthy.global * 0.4);
    expect(offline.global).toBeGreaterThan(0);
    expect(unpaired.global).toBeCloseTo(offline.global, 4);
    // The stub is fewer triangles than the whole ribbon, and an unpaired link has no ribbon at all.
    expect(offline.vertices).toBeLessThan(healthy.vertices);
    expect(unpaired.vertices).toBeLessThan(offline.vertices);
  });
});
