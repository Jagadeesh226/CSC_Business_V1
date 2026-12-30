# Review: snow that hung in the air (Round 38, 30 December 2026)

Branches: `owner/round-38-snow-holds`, `feat/frontend-snow-holds`.

The owner saw that the snow on New Job, and on other buttons and tables, hangs in the air when the page is scrolled.

## Causes

| Where | Why | Measured before |
|---|---|---|
| New Job | Its snow was drawn on a canvas fixed to the window, at a place looked up about six times a second. The row of tabs moves up by the height of the top bar at the start of scrolling. | More than 2 px off in 45 of 193 frames, at most 58 px. It lay over the words "New Job" and then above the button below it |
| The picture beside the form of a document | The picture stays where it is while the page scrolls. Its snow was fastened to the page and left with it. | Off in 31 of 190 frames, at most 60 px |
| Cards and tables | One large canvas for all of them, moved along every 130 px of scrolling. No fault was measured on this computer, but nothing guaranteed that the canvas and its new place are shown in the same picture. | At most 2 px |

## Changed

Every block has a small canvas of its own for its snow. It is fastened to the page beside the block, or to a holder (`SnowHold`) in the
block that stays put: the row of tabs and the column of the picture. The browser moves the two as one. Scrolling moves or redraws no
lying snow at all, so there is nothing left that can come late.

The rules stay: no falling snow in front of text or boxes, snow leaves with its card, snowmen and melting as before.

## Measured after

Frames as Chromium shows them, while scrolling with the wheel, and recordings of WebKit (the engine of Safari).

| | Frames with snow off its box | Most |
|---|---|---|
| New Job, normal speed and slowed 6 times | 0 of 105, 0 of 105 | 0 px |
| Services, Home, Customers in Chromium | 0 of 597 | 1 px |
| Services, Home, Customers in WebKit | 0 of 350 | 2 px |
| Document with its picture | 0 of 189 | 1 px |

Work of the browser per frame while scrolling, slowed 4 times: Services 12.1 ms before and 5.0 ms after, Home 14.6 ms and 7.3 ms.

Looked at in light and dark, at computer, tablet and phone width. A snowman was built on Home and stayed on its bank while scrolling. No
page became wider than the screen at 360, 390, 820 and 1024 px.

## Tests

`engine.test.ts`: the snow is fastened exactly at its block, is not touched while the page scrolls, follows a card that is moved, is
fastened to the tab row for New Job and to the column for a picture, and is there before a card scrolls in. Two older tests read the large
canvas, which no longer exists. They check the same rules on the new ones: the snow of a card that left is gone before the next picture of
the page, and a card that moved has its snow within 50 ms. `Snow.test.tsx` and `Documents.test.tsx` check that the holders are in place.

Each of the old faults was put back once (snow fastened to the page, snow that outlives its card, snow that does not follow). The tests
found each of them.

## Not checked

Real phones and Safari on a real Mac or iPhone. WebKit was the one that comes with the test tools.
