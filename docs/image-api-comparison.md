# Image generation API comparison (Nov 29, 2026)

Research only, asked for this round — nothing in the integration changed. Darkroom's image model is set in
`server/config.ts` (`GEMINI_IMAGE_MODEL`, today `gemini-nano-banana-2.1`) and called from `server/providers/gemini.ts`;
switching models is a config change plus whatever prompt-shape differences the new model needs, not a rewrite.

## What Darkroom actually needs from this call

Every image request Darkroom sends (`server/prompts/compose.ts refPlan`) is a **multi-reference composite**, not a
single edit: a shot's prompt usually arrives with several pictures at once — the base/previous frame, one or more
character sheets, a prop sheet, a continuity or state reference, the location still, and the film's style reference
— each with its own role sentence saying what to take from it (5.2's "no gaps" rule depends on the model actually
reading all of them). The model needs to:
1. Take 3–6 reference images in one call and follow a per-image instruction for each, not just "blend these".
2. Keep a character, a location and a prop each visually consistent across dozens of shots, without redrawing them
   from scratch each time (that's the whole point of sheets and stills).
3. Take a small, worded fix ("Update image" / Copy fix) and change only what's asked, not relight the whole frame.
4. Draw illustrated/drawn styles convincingly, not just photoreal — the current look bible is never photographic.
5. Cost little enough per image that a film with hundreds of frames (sheets, locations, every shot's frame, last
   frames, middle frames, retries) stays affordable, and respond fast enough that Generate doesn't feel broken.

That ranking (multi-reference fidelity, then consistency, then cost, then speed) is what the comparison below
weighs hardest. A model that's a better single-image editor but worse at taking 5 references at once is a worse fit
here even if it wins a generic benchmark.

## The field

Nano Banana's direct competitors as of this research fall into four real options; two other obvious names are
excluded for a stated reason.

| | **Nano Banana 2.1** (current) | **FLUX.1 Kontext** (fal.ai) | **GPT Image 1** (OpenAI) | **Ideogram 3.0 + Character** |
|---|---|---|---|---|
| Vendor relationship | Already integrated (Gemini API) | **Already integrated** — fal.ai is Darkroom's existing video vendor (`server/providers/fal.ts`); this would be a new model call on a key Darkroom already has, not a new vendor | New vendor, new key, new billing | New vendor, new key, new billing |
| Multi-reference input | Yes — up to 14 images in one call; vendor claims identity consistency for up to ~4–5 characters and ~6–10 objects at once | Mixed signal — docs frame it as a one-image, in-context editor; no source found confirming it takes several distinct reference identities in one call the way Darkroom's refPlan sends them | Takes multiple input images, but no documented per-reference identity feature; quality depends on prompt alone | Character Reference is tuned for **one** character's identity; Style Reference takes up to 3 images but for look, not a second subject's identity |
| Character/place consistency | Reviewed as the strongest or tied-strongest on identity preservation across the sources checked; Google's own evaluation claims it leads the field here | Reviewed as close behind Nano Banana on a single reference; one head-to-head found it kept a hairstyle detail Nano Banana drifted on, so it isn't strictly worse everywhere | Not documented either way in anything found | Purpose-built for this, but as a single-character feature, and priced as a surcharge for it (below) |
| Illustrated/drawn styles | Confirmed in production use here already | Generally reviewed as more photoreal-leaning in its defaults; stylization depends on the prompt | General-purpose; fine at illustration, not specialized for it | Good — Ideogram is commonly used for stylized and graphic-design work |
| Cost per image (1K, standard) | **$0.034** (current `IMAGE_RATE`) | ~$0.025–0.08 depending on tier (base Kontext vs. Pro vs. Max — sources disagree, see caveats) | ~$0.01–0.19 depending on quality, **plus a separate per-reference-image fidelity charge** (~$0.035–0.07 each) when fidelity is turned up enough to actually preserve a character — exactly the mode Darkroom would need on every shot | $0.03–0.09 base, **$0.10–0.20 with Character Reference on** — 1.7×–3.3× the base rate, on every shot that carries a character |
| Rate limits | Project-tier based (Google AI Studio), not clearly published per-model; a $10/10-min spend cap on the lowest tier | fal.ai is usage-billed, generally more permissive for burst batch work than a chat-API quota | Standard OpenAI per-tier RPM/TPM; adequate for one user, one film at a time | Not found in anything checked; assume comparable to the others until tested |
| Status | Current, actively developed (this is a dot-release) | Current | Current, but at least one source flags the original `gpt-image-1` as scheduled for retirement in 2026 — would need to track OpenAI's replacement | Current |

**Excluded:**
- **Imagen 4 / Imagen 4 Ultra** — multiple sources say Google shut down the Imagen 4 model IDs on the Gemini API
  (Aug 17, 2026) and deprecated Imagen 3/4 on Vertex AI in March 2026. Not a live option to switch to.
- **Midjourney** — no official API Darkroom could call reliably, and it's weak at following the kind of precise,
  multi-constraint instructions the "no gaps" rule depends on (it's built for aesthetic exploration, not exact
  compliance with a role sentence per reference image). Wrong tool for this engine's actual prompts.

## Caveats on the numbers above

Pricing and rate-limit figures for every model except Nano Banana came mostly from third-party pricing trackers and
blogs, not each vendor's own current pricing page, because the live pages either didn't load cleanly in search or
disagreed with each other across sources. Treat every number in the table as "about this, as of two to six weeks
ago" and re-check the vendor's own page (`fal.ai/pricing`, `developers.openai.com`, `ideogram.ai/api-pricing`) before
any real decision to switch. Nano Banana's own figure is Darkroom's live `IMAGE_RATE`, so that one's solid.

## Recommendation

**Keep Nano Banana 2.1.** It's the only option with solid evidence of handling what Darkroom's prompts actually do —
several distinct reference identities (character, prop, location, continuity, style) in one call, each followed on
its own instruction — at a price that's already competitive with everything checked except the cheapest FLUX tier.
Switching to GPT Image 1 or Ideogram's Character mode would likely cost more per shot (GPT Image 1's per-reference
fidelity charge, Ideogram's character surcharge) for a consistency feature that isn't clearly better, on this
research alone.

**The one option worth an actual paid test, not a switch:** FLUX.1 Kontext Pro or Max on fal.ai. It's the only
competitor on a vendor Darkroom already has a key and billing relationship with, so trying it costs nothing beyond
the test itself — no new integration to build. Before trusting it with a real film, run one real shot through both
models with the identical reference set and prompt (a character sheet + a location still + a style reference, the
way a normal shot sends them) and compare the results side by side; the research here found real disagreement about
whether Kontext handles several distinct reference identities at once as well as Nano Banana does, and that's not
something a comparison of blog posts can settle. If it holds up on a multi-reference shot, it's a credible second
model to route some tier to (the way `server/config.ts` already carries multiple video models); if it doesn't, the
question is answered cheaply and the current integration stays as is.
