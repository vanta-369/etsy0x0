 I want to add a 
VIDEO MOCKUP feature. IMPORTANT: everything must run 100% locally in the browser — 
NO external APIs, no servers, no accounts, no internet calls, no paid services. 
Use only built-in browser features.

CONTEXT:
- Users upload mockups (product templates).
- Users upload designs (PNGs) placed onto the mockups.
- There's a grid of designs and an export function.

NEW FEATURE — Video mockups:
1. When a user clicks on an uploaded mockup, show an "Enable Video" toggle for that mockup.
2. Once enabled, let the user select multiple designs (e.g. ~20) to include.
3. The selected designs CYCLE one after another on that mockup — design 1, then 2, then 3, looping.
4. Add a SPEED control (slider) to set how long each design shows (e.g. 0.2s to 3s). Live preview updates as speed changes.
5. EXPORT: render the cycling sequence as a downloadable VIDEO file (webm or mp4), same dimensions/quality as the static export. Each design shows for the duration set by the speed control.

   Use only the browser's built-in <canvas> + MediaRecorder (both are native browser 
   features, not external APIs). Draw each design onto the canvas in sequence and record 
   the canvas stream. The whole thing works offline.

ALSO — Remove designs:
6. Add a delete/X button on each design so the user can remove any design from a mockup.

REQUIREMENTS:
- Keep the existing static-image export working — video is an extra mode, not a replacement.
- Match my existing UI style (same buttons, colors, layout).
- No build tools or libraries that need downloading at runtime. Pure vanilla browser code.

Review my code first, tell me which files you'll change and your approach, then implement. 
I'll share the files now.