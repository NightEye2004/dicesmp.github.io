/* fit-config.js - per-slot anchor/fit table for the display-transform path.
 *
 * Every length is in character skin pixels (1 px = 1/16 block), the same space
 * as the character boxes in cosmetics-3d.js:
 *   torso x 12..20, y 12..24, z 14..18 (front is +z)
 *   head  x 12..20, y 24..32, z 12..20
 *
 * The hand and head slots use the authored Minecraft `display` transform from
 * the source model (BMR applies it to the loaded group), so their config only
 * says where the display origin is attached. The back and balloon slots have
 * no standard display context: they are loaded with the identity transform and
 * fitted by bounding box against the body boxes below.
 */
export const TORSO_BOX = { min: [12, 12, 14], max: [20, 24, 18] };
export const HEAD_BOX = { min: [12, 24, 12], max: [20, 32, 20] };

export const FIT_CONFIG = {
  // Held items: the `thirdperson_righthand` / `thirdperson_lefthand` display
  // transform defines the grip, so the group origin is attached at the hand
  // point and the bbox is NOT re-centred. Position is arm-local:
  // the arm group pivots at the shoulder, the hand is at y = -12.
  hand: {
    position: [0, -12, 2],
    rotation: [0, 0, 0],        // extra tilt on top of the display transform
    offhand: { position: [0, -12, 2], rotation: [0, 0, 0] },
    // Preview scale on top of the authored display scale (1 = in-game size).
    scale: 1,
    // Safety net for models without a usable thirdperson display entry.
    fallbackTarget: 22,
    fallbackRange: [6, 48],     // rescale only outside this max-dim range
  },

  // Head items: the `head` display transform is attached at the neck pivot
  // (head group origin, y = 24) and its authored rotation is kept. The five
  // audited hats show the pack's head display is NOT authored for head-worn
  // rendering (14..48 px wide, engulfing the head), so the scale/placement is
  // normalized against the head box: width/height/depth are clamped into
  // fitBox, the bbox is centred on the head, and it is bottom-aligned to the
  // head top (or centred when the model is taller than the head).
  head: {
    pivot: [0, 0, 0],
    mode: 'normalize',         // 'normalize' | 'display'
    target: 12,                // largest bbox dimension after normalization
    maxHeight: 10,             // height clamp so tall models stay hat-sized
    bottomY: 31.5,             // bbox bottom (head top is y = 32)
    snapDown: true,
    maxGap: 0.5,
    restGap: 0.0,
  },

  // Back items: identity display, bbox-fitted. `maxZ` is the front-most
  // allowed geometry (torso back plane is z = 14). Wings spread behind the
  // shoulders; backpacks sit flat on the back.
  back: {
    wing:     { target: 40, centerX: 16, anchorY: 21,   maxZ: 13.75 },
    backpack: { target: 15, centerX: 16, anchorY: 18.5, maxZ: 13.75 },
  },

  // Balloon: identity display, bbox-fitted beside the head. minX keeps the
  // whole bbox clear of the head/torso (x <= 20); the rest centres it.
  balloon: {
    target: 20,
    minX: 21.5,
    centerY: 28,
    centerZ: 16,
  },
};

export function fitConfigFor(kind) {
  return kind ? FIT_CONFIG[kind] : FIT_CONFIG;
}
