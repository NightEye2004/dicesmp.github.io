/* DiceSMP wardrobe API configuration (static file, safe to commit).
 *
 * GitHub Pages cannot run a backend, so equipping and skin uploads talk to
 * an externally hosted API (see docs/wardrobe-integration.md).
 *
 * Leave DICE_API_BASE empty while no external API is deployed: the
 * Cosmetics page probes for it, finds nothing, and shows an honest
 * "not connected yet" state while browsing keeps working.
 *
 * When the wardrobe API is deployed, set it to the API's origin, e.g.:
 *   window.DICE_API_BASE = 'https://api.dicesmp.online';
 * Never put secrets, tokens, or credentials in this file.
 */
window.DICE_API_BASE = 'https://dice-wardrobe-api.johneverkirby2004.workers.dev';
