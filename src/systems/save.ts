import * as Phaser from 'phaser';
import { flow, onFlowEffect } from './content';
import { playerState, setState, type PlayerState } from './state';

// One saved game, in the browser's local storage. It keeps playerState (the story and missions are in there) and the
// scene you were in; scenes call autosave() when they start. Storage can be off or full: then the game just isn't saved.

const KEY = 'berghain2.save';
const VERSION = 1; // raise when playerState changes in a way old saves can't follow
const EVERY_MS = 5000;

export interface SavedGame {
  version: number;
  scene: string;
  data: object; // what the scene is started with
  state: PlayerState;
}

/** Saves now, whenever a graph changes something, every few seconds, and when the page goes away. */
export function autosave(scene: Phaser.Scene, data: object) {
  const save = () => {
    const game: SavedGame = { version: VERSION, scene: scene.scene.key, data, state: playerState };
    try {
      localStorage.setItem(KEY, JSON.stringify(game));
    } catch {
      // see above
    }
  };
  save();
  // After the effects that belong together have all been applied, and with whatever the scene remembers about them
  let queued = false;
  let open = true;
  onFlowEffect(scene, () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (open) save();
    });
  });
  scene.time.addEvent({ delay: EVERY_MS, loop: true, callback: save });
  window.addEventListener('pagehide', save);
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
    open = false;
    window.removeEventListener('pagehide', save);
  });
}

/** The saved game, unless there is none or the story has changed too much since. */
export function loadGame(): SavedGame | null {
  try {
    const game = JSON.parse(localStorage.getItem(KEY) ?? 'null') as SavedGame | null;
    return game?.version === VERSION && game.state && flow.fits(game.state.missions) ? game : null;
  } catch {
    return null;
  }
}

export function clearSave() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing was saved either
  }
}

export function resumeGame(from: Phaser.Scene, game: SavedGame) {
  setState(game.state);
  if (playerState.health <= 0 || !playerState.isAlive) setState({ ...game.state, health: 100, isAlive: true });
  from.scene.start(game.scene, game.data);
}
