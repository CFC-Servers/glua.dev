import assert from "node:assert/strict";
import { test } from "node:test";
import { placeDocsCard } from "../src/lib/lsp/placement.ts";

const lineHeight = 20;
const listHeight = 258;

function place(width: number, height: number, lineTop: number, listLeft: number) {
  const listWidth = Math.min(352, width - 38);
  const left = Math.min(listLeft, width - listWidth);
  const line = { left, right: left, top: lineTop, bottom: lineTop + lineHeight };

  const fitsBelow = line.bottom + listHeight <= height;
  const listTop = fitsBelow ? line.bottom : line.top - listHeight;
  const list = { left, right: left + listWidth, top: listTop, bottom: listTop + listHeight };

  const style = placeDocsCard({ list, line, space: { left: 0, top: 0, right: width, bottom: height } });
  const read = (property: string) => Number(new RegExp(`(?:^|; )${property}: (-?[\\d.]+)px`).exec(style)?.[1]);

  const cardLeft = list.left + read("left");
  const cardHeight = read("max-height");
  const top = Number.isNaN(read("top")) ? list.bottom - read("bottom") - cardHeight : list.top + read("top");
  const card = { left: cardLeft, right: cardLeft + read("width"), top, bottom: top + cardHeight };

  return { style, card, list, line };
}

test("the docs card stays on screen and clear of the list and the typed line", () => {
  for (const [width, height] of [[1600, 900], [800, 450], [390, 844], [320, 568]]) {
    for (let lineTop = 0; lineTop <= height - lineHeight; lineTop += lineHeight) {
      const { style, card, list, line } = place(width, height, lineTop, width / 2);
      if (style === "display: none") continue;

      const at = `${width}x${height}, line at ${lineTop}`;
      const besideList = card.right <= list.left || card.left >= list.right;
      const awayFromList = card.bottom <= list.top || card.top >= list.bottom;

      assert.ok(card.left >= 0 && card.right <= width && card.top >= 0 && card.bottom <= height, `off screen: ${at}`);
      assert.ok(card.bottom <= line.top || card.top >= line.bottom, `covers the typed line: ${at}`);
      assert.ok(besideList || awayFromList, `covers the list: ${at}`);
    }
  }
});

test("the docs card sits beside the list when there is room", () => {
  const { card, list } = place(1600, 900, 100, 400);

  assert.equal(card.top, list.top);
  assert.ok(card.left > list.right);
});
