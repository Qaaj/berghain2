// The night is counted in minutes from 22:00. Shared by the game, the simulator and the editor.
const START = 22 * 60;
export const NIGHT_MIN = 480; // 06:00: the sun is up

/** "23:40", as on a digital clock. It stops at 06:00, when the night does. */
export function clockText(time: number): string {
  const m = (START + Math.floor(Math.min(time, NIGHT_MIN))) % 1440;
  return [Math.floor(m / 60), m % 60].map((n) => String(n).padStart(2, '0')).join(':');
}
