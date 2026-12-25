// "Orange Cap" / "Purple Cap" becomes "Orange Turban" / "Purple Turban"
// when the winner's name has "Singh" in it. Everyone else stays "Cap".
// Pure text/drawing helpers, reads nothing from Firebase.

export const isSingh = (name?: string): boolean => /\bsingh\b/i.test(name || '');

export const capLabel = (colour: 'ORANGE' | 'PURPLE', name?: string): string =>
  `${colour} ${isSingh(name) ? 'TURBAN' : 'CAP'}`;

// Baaz emblem: loaded once, then drawn as a round badge.
import { BAAZ_EMBLEM } from './baazEmblem';

let baazImg: HTMLImageElement | null = null;
let baazLoading: Promise<void> | null = null;

export const preloadBaaz = (): Promise<void> => {
  if (!baazLoading) {
    baazLoading = new Promise<void>((resolve) => {
      const im = new Image();
      im.onload = () => {
        baazImg = im;
        resolve();
      };
      im.onerror = () => resolve();
      im.src = BAAZ_EMBLEM;
    });
  }
  return baazLoading;
};

// (cx, cy) is the centre, d the diameter in px. Draws nothing if the image is not ready.
export const drawBaaz = (x: CanvasRenderingContext2D, cx: number, cy: number, d: number) => {
  if (!baazImg) return;
  x.save();
  x.shadowColor = 'rgba(0,0,0,.45)';
  x.shadowBlur = d * 0.12;
  x.drawImage(baazImg, cx - d / 2, cy - d / 2, d, d);
  x.restore();
};
