// Spec loader. Every engine dimension the build uses comes through here from
// spec/ls3-spec.json. Lengths stay in millimetres; the scene root scales mm to metres.

export async function loadSpecJson() {
  if (typeof window !== 'undefined') {
    const res = await fetch(new URL('../spec/ls3-spec.json', import.meta.url));
    return res.json();
  }
  const fs = await import('node:fs');
  const url = new URL('../spec/ls3-spec.json', import.meta.url);
  return JSON.parse(fs.readFileSync(url, 'utf8'));
}

// Flattens the JSON into the numbers geometry and kinematics need.
export function deriveDims(json) {
  const v = (k) => {
    const e = json.values[k];
    if (!e) throw new Error(`spec value missing: ${k}`);
    return e.value;
  };
  const crank = json.values.crank_layout;
  const D = {
    bore: v('bore'),
    stroke: v('stroke'),
    crankRadius: v('stroke') / 2,
    boreSpacing: v('bore_spacing'),
    bankAngle: v('bank_angle'),
    deck: v('deck_height'),
    rodLength: v('rod_length'),
    mainJournal: v('main_journal_dia'),
    rodJournal: v('rod_journal_dia'),
    wristPin: v('wrist_pin_dia'),
    camToCrank: v('cam_to_crank_center'),
    camBore: v('cam_bearing_bore'),
    lifterDia: v('lifter_body_dia'),
    pushrodLength: v('pushrod_length'),
    valveAngle: v('valve_angle'),
    intakeValveDia: v('intake_valve_dia'),
    exhaustValveDia: v('exhaust_valve_dia'),
    intakeLift: v('intake_valve_lift'),
    exhaustLift: v('exhaust_valve_lift'),
    intakeDur050: v('intake_duration_050'),
    exhaustDur050: v('exhaust_duration_050'),
    lsa: v('lobe_separation'),
    icl: v('intake_centerline'),
    rockerRatio: v('rocker_ratio'),
    throttleDia: v('throttle_body_dia'),
    mainCapBolts: v('main_cap_bolts'),
    firingOrder: v('firing_order'),
    leftBank: v('cylinders_driver_bank'),
    rightBank: v('cylinders_passenger_bank'),
    redline: v('redline'),
    idle: v('idle_rpm'),
    mainBearings: v('main_bearings'),
    pinAngles: crank.pin_angles_deg,
    bankStagger: v('bank_stagger'),
    compressionHeight: v('piston_compression_height'),
    compressionRatio: v('compression_ratio'),
  };
  // 0.050 in tappet lift is the checking height the published durations use.
  D.check050 = 0.050 * 25.4;
  return D;
}

export async function loadDims() {
  const json = await loadSpecJson();
  return { json, D: deriveDims(json) };
}
