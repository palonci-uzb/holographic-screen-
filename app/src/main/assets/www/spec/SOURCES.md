# LS3 spec sources

Every value in `ls3-spec.json` names one of these IDs, or carries `"estimated": true` with its reasoning in the JSON.

| ID | Source | Values taken |
|----|--------|--------------|
| S1 | Summit Racing, "Chevy LS3 Engine Specs": https://help.summitracing.com/knowledgebase/article/HE-04874/en-us | displacement, bore 4.065 in, stroke 3.622 in, deck 9.240 in, bore spacing 4.400 in, rod 6.098 in, main journal 2.559 in, rod journal 2.100 in, wrist pin 0.9431 in, cam-to-crank 4.914 in, cam bore 2.346 in, lifter 0.842 in, pushrod 7.385 in, valve angle 15 deg, valves 2.165 / 1.590 in, lift 0.551 / 0.525 in, duration 204 / 211 at 0.050, LSA 117, rocker 1.7, CR 10.7, throttle 90 mm, 6-bolt mains, thrust on #3 |
| S2 | psiconversion LS3 guide (cross-check of S1, same numbers): https://psiconversion.com/tech/ls_guide/ls3.html | cross-check only |
| S3 | GM Authority, LS3 engine page: https://gmauthority.com/blog/gm/gm-engines/ls3/ | firing order 1-8-7-2-6-5-4-3, bore x stroke 103.25 x 92 mm, CR 10.7, 430 hp at 5900 rpm, weight 183 kg |
| S4 | Corvette Action Center, 2008 GM Powertrain LS3 description: https://corvetteactioncenter.com/specs/c6/2008/2008gmpls3.html | bore 103.25 mm, stroke 92.0 mm, intake valve 55.0 mm, exhaust 40.4 mm, intake lift 14.0 mm, "6600 rpm capability" |
| S5 | Wikipedia, General Motors LS-based small-block engine: https://en.wikipedia.org/wiki/General_Motors_LS-based_small-block_engine | 90 deg V8, 4.4 in bore spacing, six-bolt mains, firing order |
| S6 | Summit Racing, GM LS application details: https://help.summitracing.com/knowledgebase/article/HE-04970/en-us | numbering front to back, 1-3-5-7 driver side, 2-4-6-8 passenger side, firing order |

Not found in any source read (all flagged `estimated` in the JSON): main bearing count (5, inferred), crank pin angles (derived from firing order), rotation direction, idle rpm, bank stagger, piston compression height (derived), intake centerline, seat-to-seat duration, overall length / width / height.

Notes
- S2 lists the combustion chamber as 70 cc where S1 says 68 cc. Not used by the build.
- One Corvette spec page gives a 6500 rpm limit; S4 (GM Powertrain text) says 6600. 6600 used.
- Everything that is not an engine-internal dimension (stand, pulleys, alternator, covers, headers) is styled by eye from the references and is not claimed as measured.
