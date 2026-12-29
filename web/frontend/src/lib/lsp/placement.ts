import type { Rect } from "@codemirror/view";

interface Surroundings {
  list: Rect;
  line: Rect;
  space: Rect;
}

const cardWidth = 400;
const cardMaxHeight = 384;
const minReadableHeight = 96;
const gap = 4;

export function placeDocsCard({ list, line, space }: Surroundings): string {
  const fitsRight = space.right - list.right >= cardWidth + gap;
  const fitsLeft = list.left - space.left >= cardWidth + gap;
  const isBeside = fitsRight || fitsLeft;
  const isListAbove = list.bottom <= line.top + 1;

  const above = isListAbove ? (isBeside ? list.bottom : list.top - gap) : line.top - gap;
  const below = isListAbove ? line.bottom + gap : isBeside ? list.top : list.bottom + gap;
  const roomAbove = above - space.top - gap;
  const roomBelow = space.bottom - below - gap;

  const preferredRoom = isListAbove ? roomAbove : roomBelow;
  const fitsPreferred = preferredRoom >= Math.min(cardMaxHeight, Math.max(roomAbove, roomBelow));
  const opensUpward = fitsPreferred === isListAbove;

  const height = Math.min(cardMaxHeight, opensUpward ? roomAbove : roomBelow);
  if (height < minReadableHeight) return "display: none";

  const width = Math.min(cardWidth, space.right - space.left - 2 * gap);
  const beside = fitsRight ? list.right - list.left + gap : -(width + gap);
  const left = isBeside ? beside : Math.max(space.left + gap, Math.min(list.left, space.right - width - gap)) - list.left;
  const vertical = opensUpward ? `bottom: ${list.bottom - above}px` : `top: ${below - list.top}px`;

  return `${vertical}; left: ${left}px; width: ${width}px; max-height: ${height}px`;
}
