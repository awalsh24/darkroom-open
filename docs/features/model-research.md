# Video model research (2026-11-19, for features 3–5)

Research only; no paid calls. "(mem)" = from memory, not a fetched page. "(3p)" = third-party source only.
Darkroom today (`server/config.ts`): fast = Seedance v1 Pro Fast (no end frame); endframe = Kling 2.5 Turbo (`tail_image_url`);
hero = Kling 3 Pro (start+end); acting = `kling/v4/image-to-video` (start+end). Each model entry has only `startParam` and
`endParam`: no way to send middle keyframes, a path, camera values or a motion reference.

| Model | Endpoint | Multi-keyframe | Trajectory | Camera control | Motion/pose ref | Price | Caveats |
|---|---|---|---|---|---|---|---|
| Kling 4 I2V (already used) | [fal kling/v4/image-to-video](https://fal.ai/models/kling/v4/image-to-video/llms.txt) | Yes: start, up to 8 `middle_image_urls`, end | No | Prompt only | No | $0.157/s 720p, $0.235/s 1080p | Darkroom doesn't send middle frames yet. [Kling 4.0 guide](https://kling.ai/document-api/api/usage-guide/kling-4-0.md) says up to 10 images. Flash has no keyframes |
| Kling 4 Reference-to-Video | [fal](https://fal.ai/models/kling/v4/reference-to-video/api) | Yes: start, 8 middle, end | No | Copies camera from a reference video | Yes: `video_urls`, up to 5 clips, 30 s total; drives action, camera, pacing ([fal Kling 4](https://fal.ai/kling-4)) | With video ref $0.094/s 720p, billed on input+output seconds ([Kling pricing](https://kling.ai/document-api/pricing/base/video.md)) | fal API page lists no price; another fal page said "API coming soon" |
| Kling 3 Motion Control | [fal](https://fal.ai/models/fal-ai/kling-video/v3/standard/motion-control/llms.txt) | No | No | From reference video | Yes: image + driving video, 10 s or 30 s | Std $0.126/s; Pro $0.168/s (3p) | Character must be clearly visible |
| Kling 3 Pro I2V (hero) | [fal](https://fal.ai/models/fal-ai/kling-video/v3/pro/image-to-video/api) | First+last only | No | Prompt only | No (`elements` video only keeps identity) | $0.112/s | |
| Kling 1.x motion brush | [v1 std](https://fal.ai/docs/model-api-reference/video-generation-api/kling-video-v1-standard.md), [v1.6 pro](https://fal.ai/models/fal-ai/kling-video/v1.6/pro/image-to-video) | First+last (v1) | Yes: `dynamic_masks` with x/y `trajectories`, `static_mask_url` | T2V only (`camera_control`) | No | v1.6 Pro $0.098/s | v1.6 deprecated; old quality; masks can't combine with tail image (3p) |
| MiniMax H3 Max Camera Controls | [fal](https://fal.ai/models/minimax/h3-max/camera-controls/api) | Camera keyframes over time | Camera path: azimuth/elevation/distance keyframes or per-frame 4×4 matrices | Yes, best explicit option: truck, pedestal, dolly, pan, tilt, roll presets | No | $0.05/s 480p, $0.08/s 768p, $0.16/s 1080p ([guide](https://fal.ai/learn/tools/what-is-h3-max-camera-controls)) | Scene frozen, only camera moves; guide says use another model if the subject acts |
| MiniMax H3 Max I2V | [fal](https://fal.ai/models/minimax/h3-max/image-to-video/api) | First and/or last | No | Prompt | No | not shown | |
| Hailuo Video-01 Director | [fal](https://fal.ai/models/fal-ai/minimax/video-01-director/llms.txt) | No | No | Bracket commands, up to 3: [Pan left], [Push in], [Truck], [Tilt], [Zoom], [Tracking shot] | No | $0.50/clip | T2V on that page; I2V Director exists (mem) |
| Wan 2.2 Animate Move | [fal](https://fal.ai/models/fal-ai/wan/v2.2-14b/animate/move/llms.txt) | No | No | No | Yes: reference video + character image | $0.04/s 480p, $0.08/s 720p | 720p max |
| Wan Motion | [fal](https://fal.ai/models/fal-ai/wan-motion/llms.txt) | No | No | No | Yes: retargets pose skeleton to the character | $0.06/s 720p, +$0.08 identity boost | |
| Wan-ATI / Wan-Move | fal-ai/wan-ati, fal-ai/wan-move | No | Yes (point tracks; [paper](https://arxiv.org/html/2512.08765v1)) | via tracks | No | unknown | fal pages 404 now; Wan 2.1, 480p |
| Seedance 2.0 / 2.5 Reference-to-Video | [2.5](https://fal.ai/models/bytedance/seedance-2.5/us/reference-to-video), [2.0 fast](https://fal.ai/models/bytedance/seedance-2.0/fast/reference-to-video) | 2.0 I2V first+last (snippet) | No | Prompt | Yes by prompt ("use @Video1 as motion reference"); 2.5 up to 10 videos, 2.0 fast up to 3 | 2.0 fast $0.24/s 720p (~$0.145/s with video ref); 2.5 $0.47/s | Unclear whether ref video controls camera |
| Veo 3.1 | [fal first-last](https://fal.ai/models/fal-ai/veo3.1/first-last-frame-to-video) | First+last | No | Prompt | No | $0.20/s no audio, $0.40/s audio | Last frame a guide, not hard target (3p) |
| Luma Ray3.2 | [Luma](https://lumalabs.ai/news/introducing-ray-3-2) | Up to 16 keyframes (June 2026) | No | Paths from keyframes; older API had `concepts` like dolly_zoom ([docs](https://docs.lumalabs.ai/docs/video-generation)) | "Performance tracking" body/face | not found | Luma's own API, not on fal; unclear API exposes all controls |
| Runway Aleph 2 / Act-Two / Gen-4.5 | [Runway](https://docs.dev.runwayml.com/guides/models/) | Aleph 2 keyframe-guided V2V | No | Gen-3 Turbo camera sliders (mem); 4.5 unconfirmed | Act-Two: performance onto character | Act-Two $0.05/s, Aleph 2 $0.28/s, Gen-4.5 $0.12/s | |
| Pika 2.2 Pikaframes | fal-ai/pika/v2.2/pikaframes | 2–5 keyframes, per-transition prompt (snippet) | No | No | No | unknown | fal page 404 now |

## Conclusions
- **Multi-keyframe:** Kling 4 on fal (start, up to 8 middle, end) — already in Darkroom; wiring `middle_image_urls` is a model-list change. Alternative: Luma Ray3.2 (16 keyframes), own API.
- **Motion/pose reference:** Kling 4 Reference-to-Video (camera + action; same family as acting tier). Cheap character motion: Wan Motion ($0.06/s) or Kling 3 Motion Control ($0.126/s).
- **Camera control:** MiniMax H3 Max Camera Controls is the only real camera-path API found, but only for still scenes. Elsewhere: prompt text, Hailuo bracket commands, or copy camera from a reference video (Kling 4).
- **Trajectory:** no current good option. Kling motion brush only on deprecated v1.x; Wan-ATI/Wan-Move pages gone.

## Not verified
fal price of Kling 4 Reference-to-Video; Kling 3 Motion Control Pro on fal; whether Seedance reference video controls camera; whether Luma's API exposes every Ray3.2 control; Runway Gen-4.5 camera control; Hailuo I2V Director; whether Pikaframes/Wan-ATI/Wan-Move were removed or moved; whether Kling's own API still offers camera control/motion brush on v3/v4.
