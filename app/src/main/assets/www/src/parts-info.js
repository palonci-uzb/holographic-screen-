// What the info panel says about each pickable part, keyed by the teardown group name with the
// side or number taken off (head_L and head_R both read 'head', cyl_3_carrier reads
// 'cyl_carrier'). Edit the text here; nothing else needs to change.
//
// name:     shown as the panel title.
// material: one short line, or null when it is not known for sure (then the line is left out).
// does:     two or three short lines on what the part does.
// spec:     [label shown, key in spec/ls3-spec.json]: real published figures, never model sizes.
// one:      for a set of identical parts (eight pushrods on a bank), which child to measure and
//           draw, and how the panel names it. The whole set is still what gets picked and shown.
//
// Facts are plain GM LS3 6.2 L engineering. Anything not known for sure is left out rather than
// guessed (several materials are null for that reason).

export const PARTS_INFO = {
  block: {
    name: 'Engine block',
    material: 'Cast aluminium, iron cylinder liners',
    does: ['Holds the eight cylinders in two banks set 90 degrees apart.', 'Carries the crankshaft in its main bearings and the camshaft in the valley above it.', 'Oil and coolant passages are cast into it.'],
    spec: [['bore_mm', 'bore'], ['bore_spacing_mm', 'bore_spacing'], ['deck_height_mm', 'deck_height'], ['bank_angle_deg', 'bank_angle']],
  },
  head: {
    name: 'Cylinder head',
    material: 'Cast aluminium',
    does: ['Closes the top of four cylinders and forms the combustion chambers.', 'Holds two valves per cylinder, their springs and the spark plugs.', 'Rectangular intake ports feed the intake valves.'],
    spec: [['intake_valve_mm', 'intake_valve_dia'], ['exhaust_valve_mm', 'exhaust_valve_dia'], ['valve_angle_deg', 'valve_angle']],
  },
  intake_manifold: {
    name: 'Intake manifold',
    material: 'Composite (plastic)',
    does: ['Carries air from the throttle body to all eight intake ports.', 'One long runner per cylinder.', 'The injectors sit in its runners, fed by the fuel rails.'],
    spec: [],
  },
  throttle_body: {
    name: 'Throttle body',
    material: 'Cast aluminium',
    does: ['Meters the air going into the engine.', 'Electronic: a motor turns the blade, there is no throttle cable.'],
    spec: [['bore_mm', 'throttle_body_dia']],
  },
  fuel_rails: {
    name: 'Fuel rails and injectors',
    material: null,
    does: ['Carry fuel to eight injectors, one per cylinder.', 'Each injector sprays into its intake port, timed by the engine computer.', 'A Schrader valve on the rail is for checking fuel pressure.'],
    spec: [],
  },
  coils: {
    name: 'Ignition coils',
    material: null,
    does: ['One coil per cylinder, four on each bank.', 'Mounted on a bracket on the valve cover.', 'Each fires its spark plug through a short plug wire.'],
    spec: [],
    one: { match: /^coil_\d+$/, label: 'one coil' },
  },
  valve_cover: {
    name: 'Valve cover',
    material: null,
    does: ['Seals the top of the head over the rocker arms.', 'Keeps the oil in and dirt out.', 'Carries the coil bracket.'],
    spec: [],
  },
  rockers: {
    name: 'Rocker arms',
    material: 'Steel',
    does: ['Each pivots on a roller trunnion and pushes its valve open.', 'Ratio 1.7: the valve moves 1.7 times as far as the pushrod.'],
    spec: [['ratio', 'rocker_ratio']],
    one: { match: /^rocker_\d+_/, label: 'one rocker arm' },
  },
  pushrods: {
    name: 'Pushrods',
    material: 'Hollow steel tube',
    does: ['Carry the lifter motion up to the rocker arm.', 'Oil flows up through them to the rocker arms.'],
    spec: [['length_mm', 'pushrod_length']],
    one: { match: /^pushrod_/, label: 'one pushrod' },
  },
  lifters: {
    name: 'Hydraulic roller lifters',
    material: 'Steel',
    does: ['A roller follows the cam lobe.', 'Oil pressure inside takes up valve lash, so they need no adjusting.'],
    spec: [['body_mm', 'lifter_body_dia']],
    one: { match: /^lifter_/, label: 'one lifter' },
  },
  header: {
    name: 'Exhaust header',
    material: null,
    does: ['Collects the exhaust of the four cylinders on one bank.', 'Merges it into one outlet to the exhaust system.', 'The oxygen sensor in it reads the exhaust for fuel control.'],
    spec: [],
  },
  serpentine_belt: {
    name: 'Serpentine belt',
    material: 'Rubber, multi-rib',
    does: ['One belt drives every accessory from the crank pulley.', 'Turns the water pump, alternator and power steering pump.', 'The tensioner keeps it tight.'],
    spec: [],
  },
  water_pump: {
    name: 'Water pump',
    material: 'Cast aluminium',
    does: ['Belt driven centrifugal pump.', 'Pushes coolant through the block, the heads and the radiator.', 'The thermostat housing sits on it.'],
    spec: [],
  },
  alternator: {
    name: 'Alternator',
    material: null,
    does: ['Belt driven generator.', 'Charges the battery and powers the electrics while the engine runs.'],
    spec: [],
  },
  tensioner: {
    name: 'Belt tensioner',
    material: null,
    does: ['A spring loaded arm with a pulley.', 'Holds the belt at the right tension as it stretches and wears.'],
    spec: [],
  },
  idler_pulley: {
    name: 'Idler pulley',
    material: null,
    does: ['Guides the belt between the accessories.', 'Wraps the belt further around the pulleys next to it, so it does not slip.'],
    spec: [],
  },
  ps_pump: {
    name: 'Power steering pump',
    material: null,
    does: ['Belt driven hydraulic pump.', 'Supplies the pressure for the steering.', 'Its fluid reservoir sits on the pump.'],
    spec: [],
  },
  balancer: {
    name: 'Harmonic balancer',
    material: null,
    does: ['Pressed onto the front of the crankshaft.', 'A rubber ring between hub and outer ring damps crankshaft twist.', 'Its pulley grooves drive the belt.'],
    spec: [],
  },
  flexplate: {
    name: 'Flexplate',
    material: 'Steel',
    does: ['Bolts to the back of the crankshaft.', 'Connects the crank to the automatic transmission torque converter.', 'The starter engages its ring gear.'],
    spec: [],
  },
  rear_cover: {
    name: 'Rear cover',
    material: null,
    does: ['Bolts to the back of the block.', 'Holds the rear main seal around the crankshaft.'],
    spec: [],
  },
  front_cover: {
    name: 'Front cover',
    material: 'Cast aluminium',
    does: ['Covers the timing chain.', 'Holds the front crankshaft seal.', 'The camshaft position sensor mounts on it.'],
    spec: [],
  },
  timing_set: {
    name: 'Timing chain set',
    material: 'Steel',
    does: ['The crank sprocket drives the cam sprocket through a roller chain.', 'The camshaft turns once for every two crank turns.', 'A tensioner shoe keeps the chain tight.'],
    spec: [],
  },
  oil_pan: {
    name: 'Oil pan',
    material: 'Cast aluminium',
    does: ['Holds the engine oil.', 'The oil pump pickup draws from it.', 'The oil filter mounts on it.'],
    spec: [],
  },
  oil_filter: {
    name: 'Oil filter',
    material: null,
    does: ['Spin-on, full flow filter.', 'Cleans the oil on its way from the pump to the bearings.'],
    spec: [],
  },
  cyl_carrier: {
    name: 'Piston and connecting rod',
    material: 'Aluminium piston, powder metal rod',
    does: ['The piston takes the combustion pressure.', 'The rod turns its up and down motion into crank rotation.', 'Rings seal the piston against the cylinder wall.'],
    spec: [['bore_mm', 'bore'], ['rod_length_mm', 'rod_length'], ['wrist_pin_mm', 'wrist_pin_dia'], ['compression', 'compression_ratio']],
  },
  main_cap: {
    name: 'Main bearing cap',
    material: null,
    does: ['Holds the crankshaft in the block.', 'Six bolts each: four vertical, two cross bolts through the block sides.'],
    spec: [['bolts', 'main_cap_bolts'], ['journal_mm', 'main_journal_dia']],
  },
  crankshaft: {
    name: 'Crankshaft',
    material: 'Cast nodular iron',
    does: ['Turns the up and down motion of the pistons into rotation.', 'Cross-plane: the crank pins sit 90 degrees apart.', 'Its 58 tooth ring tells the engine computer where the crank is.'],
    spec: [['stroke_mm', 'stroke'], ['main_journal_mm', 'main_journal_dia'], ['rod_journal_mm', 'rod_journal_dia']],
  },
  // Parts that are their own objects. They are not in the pick list of
  // pick.js yet; these entries are ready for when they are added there.
  head_gasket: {
    name: 'Head gasket',
    material: 'Multi-layer steel',
    does: ['Seals the cylinder head to the block.', 'Keeps combustion pressure, coolant and oil apart.'],
    spec: [['bore_mm', 'bore']],
  },
  valves: {
    name: 'Valves',
    material: null,
    does: ['Two per cylinder.', 'The larger intake valve lets the air and fuel in, the smaller exhaust valve lets the burnt gas out.'],
    spec: [['intake_valve_mm', 'intake_valve_dia'], ['exhaust_valve_mm', 'exhaust_valve_dia'], ['valve_angle_deg', 'valve_angle']],
    one: { match: /^valve_\d+_(intake|exhaust)$/, label: 'one valve' },
  },
  valve_springs: {
    name: 'Valve springs',
    material: 'Steel',
    does: ['Close each valve and keep it following the cam.', 'Beehive shape: narrower at the top, so the retainer is small and light.'],
    spec: [],
    one: { match: /^valve_spring_/, label: 'one spring' },
  },
  spark_plugs: {
    name: 'Spark plugs',
    material: null,
    does: ['One per cylinder, threaded into the head.', 'The spark across its gap ignites the mixture.'],
    spec: [],
  },
  oil_pump: {
    name: 'Oil pump',
    material: null,
    does: ['Gerotor pump on the crankshaft nose, turned directly by the crank.', 'Draws oil from the pan through the pickup tube.', 'Sends it through the filter to the bearings and lifters.'],
    spec: [],
  },
  camshaft: {
    name: 'Camshaft',
    material: null,
    does: ['Opens all 16 valves through the lifters, pushrods and rockers.', 'Sits in the block above the crank and turns at half crank speed.', 'Driven by the timing chain.'],
    spec: [['intake_valve_lift_mm', 'intake_valve_lift'], ['exhaust_valve_lift_mm', 'exhaust_valve_lift'], ['lobe_separation_deg', 'lobe_separation']],
  },
};
