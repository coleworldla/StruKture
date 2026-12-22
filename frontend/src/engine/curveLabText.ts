/**
 * What each CURVE LAB behaviour and BLEND LAYER mode does, in words [0.64.0]: the panel's hover help and the MCP's
 * get_curve_lab say the same. A leaf: text only.
 */

/** Each BEHAVIOR: the curve engine/curves.ts processed() makes from it. */
export const BEH_HELP: Record<string, string> = {
  'Envelope Follow': 'Follows the lane\'s analysis curve frame by frame, through the easing. On KICK, SNARE or HAT each hit plays the EVENT SHAPE at its strength, for as long as the hit lasts.',
  'Beat Pulse': 'Fires the EVENT SHAPE on every beat of the grid, lasting 90% of a beat at the tempo there. Each pulse is as tall as the lane\'s level on that beat (0.9 on a lane with no curve).',
  'Transient Pulse': 'Fires the EVENT SHAPE on every detected hit, as tall as the hit is strong, for the hit\'s length (at least 0.25 s). KICK, SNARE and HAT use their own hits; other lanes use all of them.',
  'Section Ramp': 'Ramps from 0 to 1 across each section, through the easing, and drops back to 0 where the next section starts.',
  'Marker Ramp': 'Ramps from 0 to 1 across every bar — downbeat to downbeat — through the easing, dropping back to 0 on each downbeat.',
  'Step Sequence': 'Holds one level per half-beat: the lane\'s average over that half-beat (onset strength on a lane with no curve), through the easing. GENERATOR › BEHAVIOR writes it as stepped keys.',
  'Manual Envelope': 'Ignores the audio: the envelope drawn in the shape editor is stretched across the whole song. The editor switches to MANUAL ENVELOPE so you can draw it.',
};

/** Each BLEND LAYER mode (engine/curves.ts processed()). */
export const MODE_HELP: Record<'ADD' | 'MULT' | 'MAX', string> = {
  ADD: 'Adds the BLEND LAYER lane, scaled by the amount, onto this lane\'s output — capped at 1.',
  MULT: 'Multiplies the output by the BLEND LAYER lane — at 100% it comes through only where both are up; a lower amount lets more of the output through.',
  MAX: 'Takes the higher of the output and the BLEND LAYER lane, scaled by the amount, at every moment.',
};
