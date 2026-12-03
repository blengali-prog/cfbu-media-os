# CFB University: noon draft batch

The runbook the daily scheduled task follows. Goal: **5 finished drafts waiting for Sami by noon ET**,
each one rendered from the approved templates, with sources and Imagn photo credits, ready to approve.
Nothing is published without Sami's explicit approval in chat.

## 0. Set up (2 min)

```bash
git clone https://github.com/blengali-prog/cfbu-media-os.git && cd cfbu-media-os && npm ci
DAY=$(TZ=America/New_York date +%F); mkdir -p drafts/$DAY photos/$DAY
```

## 1. Pick 5 stories (15 min)

Search the last 24 hours of college football news: ESPN, CBS Sports, The Athletic, Yahoo, On3, 247Sports,
FOX Sports, official school and conference releases, the CFP and AP releases. Open the articles; don't work
from headlines. Check the page itself first: open https://www.instagram.com/collegefootball/ in the
built-in browser and skip anything posted in the last 48 hours.

Rank by what this page's audience comments on: coaching changes and hot seats, CFP and ranking
controversy, big upsets, star players and Heisman races, portal moves, rivalry drama, program money.

The mix for 5 drafts (the page's real mix is about 2 tweet cards : 1 carousel : 1 ranking graphic):
- **2 tweet cards**: breaking news and quick takes.
- **2 story carousels**: stories with enough substance for 2-4 beats and a real debate.
- **1 ranking graphic** when there is a release that day (AP poll Sunday/Monday, CFP rankings Tuesday
  night, our Top 25 Monday, Heisman Watch midweek); otherwise a third tweet card.

## 2. Facts

- Every figure, score, record and quote must match a named source. Two sources for anything surprising.
- Reported news says so: "reportedly", "according to". Never state an allegation as fact.
- No rumors from anonymous accounts. If only one outlet has it, say "per <outlet>" in the caption.
- Check team records, rankings and scores against the official site or ESPN, not memory.

## 3. Photos (Imagn first, then Sami's own photos)

Sources, in order: **Imagn** (Sami's subscription), then photos **Sami supplies** (sent in chat or put in
a folder he connects), each at least **1080x1080** (the renderer blocks anything smaller).
Never photos from Google or other web searches, other outlets' graphics, or AI images.

Sami is signed in to Imagn in the desktop app's built-in browser. For each draft that needs a photo:
1. Search imagn.com for the player, coach or game. Prefer recent editorial action shots, faces visible,
   at least 1080x1080 (bigger is sharper).
2. Download at full size within Sami's subscription. Record the **image ID** and the **credit line**
   exactly as Imagn shows it (e.g. "Kirby Lee-Imagn Images").
3. The file lands in ~/Downloads on Sami's Mac. Stage it into the workspace with device_stage_files
   and move it to photos/$DAY/.
4. If Imagn has nothing suitable or is unreachable, use a photo Sami has supplied (provider "team-supplied"
   or "owned", with his credit line). If there is none, finish the copy, render what needs no photo
   (Top 25), and list which drafts are waiting on a photo and what kind of shot would work.

## 4. Write the spec and render

One JSON file per draft in drafts/$DAY/, shaped by src/pipeline/spec.ts (examples/tweet-card.json is a
working example). Copy rules live in src/brands/cfb-university/formats.ts and are enforced:
- **Story carousel:** cover hook of 2-6 words; 2-4 story slides, each a 2-6 word headline plus a 10-40 word
  detail (or one paragraph); exactly one `[[lime phrase]]` per story slide; closer is a debate question.
  Copy in CAPS.
- **Tweet card:** sentence case, 1-2 CAPS emphasis words at most, the page's voice (fan-energy,
  confident, short). Plain form by default; branded form for bigger "College Football says" takes.
- **Rankings:** team slugs from src/brands/cfb-university/teams.ts.
- **Caption:** hook line (question or CAPS statement) / 2-4 short fact paragraphs / closing question.
  0-3 emoji, no hashtag walls.

```bash
npx tsx scripts/make-post.ts drafts/$DAY/<id>.json --out out/$DAY
```
Fix every BLOCKED message and re-run. Then open each slide PNG and look at it: crop, faces, text over
busy areas, typos. Re-render until it is clean.

## 5. Deliver to Sami

Send every slide PNG with SendUserFile (status proactive), grouped by draft, then one message:
numbered list of the 5 drafts with format, one-line story, the "Check before approving" items from
review.md, and the full caption. Ask which to approve, edit or drop. Commit the specs:
`git add drafts && git commit -m "Drafts $DAY"` (push only if the session has push access).

## 6. After approval: publish through Post Bridge

Only for drafts Sami approves in chat, by number:
1. In the built-in browser open Post Bridge, switch the workspace from **Main** to **Sami**.
2. New post, select the @collegefootball Instagram account, upload the slides in order, paste the caption.
3. Schedule for the time Sami asked for (default: next open slot he names), then **stop and confirm
   with Sami** (account, slide count, caption first line, time) before clicking Schedule/Post.
4. Report back with the scheduled time.
