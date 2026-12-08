# vidIQ, mapped from the live app

Field notes from the real `app.vidiq.com` on **8 Dec 2026**, captured with a headless
Chrome attached over CDP to a **Free** account with **no channel connected**. Every
claim below comes from the rendered DOM, the extracted page text, or the network
traffic of that session — not from marketing pages.

> The point of the exercise: know exactly what vidIQ does, which parts need your
> channel connected, and which parts videoQ can match or beat without ever
> touching Google OAuth.

---

## 1. Route map

| Route | Page title | Works with no channel? | What it actually is |
| --- | --- | --- | --- |
| `/ai-coach` | Chat \| vidIQ | ✅ | The default landing page. Chat-first, not a dashboard. |
| `/research/explore` | Research \| vidIQ | ✅ | **The only feature-rich surface open without a channel.** |
| `/optimize` | vidIQ | ❌ | Dead end: "Connect your YouTube channel". |
| `/feed` | Home \| vidIQ | ❌ | Dead end: "Connect your YouTube channel to use this feature". |
| `/projects` | — | — | Redirects to `/ai-coach`. Projects are chat workspaces, not a feature. |
| `/upgrade` | — | ✅ | Billing. `50% off forever £9.50/mo` against `£19`. |

**`/ai-coach` is the product.** vidIQ has reorganised from a dashboard into a chat
interface with tools attached. The left rail is:

```
New Chat · Feed · Optimize · Research · Upgrade · Install Extension
Use vidIQ in AI apps · More tools · Projects · Recents
Getting started (7 left) · credit balance · plan badge
```

The composer offers chips: *Audit my channel, Find niche, New thumbnail, Video ideas,
Make clips, Scheduled jobs, AI Shorts, Find B-roll, AI voiceover, Clone my voice,
Compose video*. A "Getting started" checklist gates onboarding: **Verify your email,
Connect YouTube, Use in AI Apps, Install extension**.

Two structural facts that matter:

- **Everything is credit-metered.** Free account: `170 of 170 credits remaining`.
- **Channel connection is the paywall's front door.** Chat works, Research works, and
  everything that would tell you about *your own* channel is behind a connect button.

---

## 2. What `/research/explore` exposes (channel-free)

Search box: *"Find a breakout channel..."* — then six tabs:
**For You · Keywords · Videos · Shorts · Channels · Thumbnails**.

Four populated sections on the free tier:

| Section | Columns shown | Notes |
| --- | --- | --- |
| **Rising keywords** | Keyword, Search volume, Volume change % | e.g. `sansad tv live — 1,314,533 — +79,000%` |
| **Outlier videos** | × multiple, title, views • age | multiples like `5.1x`, `>100x` next to 6.1K-view videos |
| **Outlier shorts** | × multiple, title, views • age | separate feed, same treatment |
| **Breakout channels** | name, subscriber count, **Track** button | e.g. 6,550 subs next to 459K-sub channels |

Every section has a `Show all` link. The footer nudge: *"Personalize your keywords,
outliers, and more. **Connect Channel**"*.

### Honest read on those numbers

- **Search volume + volume change %** come from vidIQ's own index. There is no public
  endpoint for this. Any clone that prints a volume is inventing it.
- **Outlier multiples** are views ÷ that channel's typical performance. Reproducible
  from public data *if* you fetch a per-channel baseline.
- **Breakout channels** are small channels pulling disproportionate views — also
  reproducible from public numbers (views per subscriber + recency + cadence).

---

## 3. Network surface

Hosts and endpoints observed (495 requests on the `/ai-coach` load alone):

```
api.vidiq.com/auth/user
api.vidiq.com/user/channels                     ← the channel roster
api.vidiq.com/subscriptions/active
api.vidiq.com/subscriptions/plans/available/authed-smart
api.vidiq.com/subscriptions/stripe/next-subscription
api.vidiq.com/experimentation/batch-by-keys     ← feature flags
api.vidiq.com/experimentation/amplitude
bridge.vidiq.com/g/collect                      ← analytics
bridge.vidiq.com/data
cfriuxb2f3.execute-api.us-east-1.amazonaws.com/v1/ExtensionAnalytics
sentry.io, profitwell
```

The web app is a client that **cannot function without `api.vidiq.com`**. The feature
flag list is itself a roadmap: `optimize-studio-*`, `standalone-thumbnails-*`,
`ai-coach-*`, `clipping-zero-state-redesign`, `meta/tiktok/bluesky/threads/
linkedin/pinterest-social-publishing`, `chinese-ui` … `hebrew-ui` localisation.

Auth is cookie-based (`.vidiq.com` cookies plus `__vdpl` on `app.vidiq.com`), and the
app **429s non-browser user agents** at the WAF before any auth check.

---

## 4. Where videoQ stands

videoQ's design is the inverse of vidIQ's:

| | vidIQ (Free, no channel) | videoQ |
| --- | --- | --- |
| Your channel's numbers | **blocked** until you connect | works from the public page — no connect |
| Multiple channels | one `user/channels` roster, gated | roster of owned channels, all public-data |
| Keyword research | ✅ volume + change % (proprietary) | ✅ demand/difficulty/opportunity, autocomplete proxy |
| Outlier discovery | ✅ videos + shorts feeds | ✅ **Discover** view, per-channel baselines |
| Breakout channels | ✅ | ✅ **Discover** view |
| Rising topics | ✅ % volume change | ✅ fresh-vs-old view velocity (measurable, labelled) |
| Shorts discovery | ✅ | ✅ Shorts tab of any channel + short detection |
| Watch time / CTR / revenue | ✅ (paid, OAuth) | ❌ out of scope by design |
| Thumbnail generation | ✅ (credits) | ❌ (text suggestions only) |
| Cost | £9.50–£19/mo + credits | £0, local |

### The gap videoQ now closes

Before this pass, videoQ had outlier *math* but no way to **discover** outliers, no
breakout-channel ranking, and no rising-topic view — the three things `/research/explore`
is actually made of. All three are now in `Discover`, computed from public data.

### The gap videoQ deliberately does not close

- **Search volume.** vidIQ's index is proprietary. videoQ's demand score is an
  autocomplete proxy and says so. Printing a fake "1,314,533" would be the one thing
  that makes every other number untrustworthy.
- **Private analytics** (watch time, retention, impressions CTR, traffic sources,
  revenue). These require the YouTube Analytics API plus OAuth. videoQ is keyless.

---

## 5. Reproducing this map

The capture harness is throwaway, not part of videoQ:

```bash
# 1. copy your Chrome "Default" profile (Chrome 136+ refuses a debug port on the
#    profile it is already running)
# 2. launch headless against the copy
chrome --headless=new --remote-debugging-port=9222 \
  --user-data-dir=<copy> --profile-directory=Default \
  --user-agent="Mozilla/5.0 ... Chrome/158.0.0.0 Safari/537.36" about:blank
# 3. drive it over CDP; a plain "HeadlessChrome" UA gets 429'd by their WAF
```

Screenshots and DOM dumps from the session: `page.png`, `page.html`, `network.txt`,
`t_optimize.txt`, `t_research_explore.txt`, `t_feed.txt`.

The copied profile contains live auth cookies. Delete it when you are done.
