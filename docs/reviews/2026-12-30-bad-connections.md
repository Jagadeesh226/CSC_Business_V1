# Review: connections that freeze (Round 36, 30 December 2026)

Branches: `owner/round-36-leave-bad-connections`, `feat/frontend-leave-bad-connections`. Follows `2026-12-30-documents-load.md`.

## What was found after Round 35

BBR was measured from the shop's line, in turns with the usual way of sending (cubic), with a public file of 1 MB:

- On good connections both took about 2 seconds, or 1.2 and 1.3 in a second run.
- In the second run 3 of 17 downloads with cubic froze for 15 seconds or longer, and none of 18 with BBR. That looked like proof.
- It was not. The same three connections (the same port numbers) were tried again with both ways. All three froze with both, and three
  others worked with both. **What decides is the connection, not the way of sending.**

On the frozen connections the server had to send about a third of the data again, and waited up to 45 seconds between two tries. Small
requests on other connections took 0.3 seconds at the same time. Test packets from the server reached the seventh stop without a loss,
for good and bad connections alike; stops 5 to 7 belong to Airtel. What comes after does not answer, so the bad place is there or later.
How many connections are bad changes: 3 of 35 in one run, 1 of 80 in another. 40 to another site (Cloudflare) had none.

## Why the app could not help itself

With HTTP/2 a browser uses one connection for a whole site. Giving up on a request does not close it, so each new try went over the
same bad connection. The trouble with HTTP/3 on 28 December may have had the same cause.

## Fixed

- The site offers HTTP/1.1 only. A browser then uses several connections, and giving up on a request closes its connection.
- Previews of photos are fetched like those of PDFs, so a freeze is noticed. After 5 seconds without a byte the preview is asked for again.

## How it was checked

A small program between the browser and the trial site let a connection freeze for ever after 60 KB:

| | Before | Now |
|---|---|---|
| Chromium | 20.7 s | 5.6 s |
| WebKit (Safari) | 25.3 s | 5.6 s |

Five pages on a line with a delay of 0.1 s took 0.57 to 0.85 s before and 0.47 to 0.84 s now.

## Tests

Tests that looked for the address of a preview in the `<img>` now look at what was asked from the server. The tests of a slow picture and a
slow PDF are one set that runs for both, and new ones let an answer freeze before the first byte and half way.

## Left

- Pictures of customers and services are still loaded by the browser itself. They are small, so a bad connection slows them but seldom stops them.
- A first visit whose page files land on a bad connection still has to be loaded again by hand.
