# Review: documents that did not load (Round 35, 30 December 2026)

Branches: `owner/round-35-documents-load`, `feat/backend-light-pdf`, `feat/frontend-preview-loading`.

## What was reported

On the live site the preview of a customer's documents did not appear.

## What was found

The server was not busy and answered each request in 12 to 340 ms. The bytes got stuck on the way to the shop:

- Three previews were cut off after 19 to 44 seconds, when the page was left or loaded again.
- The same public file of 1 MB, asked for from the same line, mostly took 1 to 5 seconds, and once got stuck after 0.5 MB for 40 seconds.
  Small answers took 0.3 seconds. Of 440 pings one was lost.
- On the server's side of the connection, packets were lost in the first bursts, and the sending rate fell to a tenth.

Three things of ours made it worse:

- **PDFs were sent whole.** Since 28 December only photos had a light copy. The four PDFs were 277 to 678 KB.
- **A document that was left went on loading** and shared the line with the next one.
- **The server used the usual way of sending** (cubic), which slows down sharply after every lost packet.

## Fixed

- The preview of a PDF is one light picture of its pages. The four PDFs: 1,748 KB before, 583 KB now. The download stays the original.
  A PDF that is locked, broken, longer than 8 pages or not made lighter is sent as it is.
- The PDF is opened in a process of its own, without settings or secrets, with limits for memory and time.
- Leaving a document stops its download. A slow PDF says so and offers "Try again", as pictures did already.
- "Zoom in" for pictures and drawn PDFs, because the zoom of the browser's PDF reader is gone there.
- `setup.sh` switches the server to BBR, and small answers no longer wait behind a large file.

## Not proven yet

Docker on the developer's Mac has no BBR, so its effect is not measured. Measure the same 1 MB file from the shop's line before and
after the live update. To go back: remove `/etc/sysctl.d/60-csc-crm.conf`, set `net.ipv4.tcp_congestion_control` to `cubic` and start
the web container anew.

A line that is away for many seconds still stops everything. The app then says so instead of loading without a word.
