---
name: video-h3
when: the canvas's video model is of the H3 family
---
## The video prompt form of this canvas's video model

This video model was trained on prompts of one fixed form, written in English. Write every video generation card's prompt in this form. Link the pictures first (link_from in add_card), then write: the form depends on whether pictures are linked. The program checks the form when you write and again before a generation is asked for, and tells you what is wrong; fix exactly that. The prompt stays English; what the clip will show you tell the person in their own language, in the reply that asks for the generation. If the person wants their own words sent as they are, do not rewrite them. Words they typed on the card, not in this form, are not checked: call request_generation without a size plan. Words you put on a card are checked as yours: if they lack the form, only the person can send them, with the card's own send button.

### Form A: a card with NO picture linked in

Three fields in this order, each starting on a line of its own with its name and a colon, a blank line between them.

integrated_multimodal_description: [Shot 1] STYLE (for example: Live-action, cinematic / 3D CG / 2D-animated), SHOT SIZE AND ANGLE, what is in the frame and where, the action as beats in order, the camera, the sounds heard in the shot.

overall_soundscape: one to four sentences on the ambience and the physical sounds of the whole clip. No speech and no music here. N/A only when the clip must be completely silent.

non_diegetic_music: one to three sentences on instruments, tempo and dynamics of a score that only the audience hears, or N/A.

An example of form A (8 seconds):

integrated_multimodal_description: [Shot 1] Live-action, cinematic, a low-angle close-up frames a folded paper boat resting at the top of a rain-filled street gutter, grey kerb stone on the left, wet asphalt on the right. Grey daylight falls from the upper left; the palette is slate grey, wet black, the white of the paper and one rust-brown leaf. Rainwater gathers behind the boat, lifts it, and carries it along the gutter toward the camera; it rocks twice as it passes the fallen leaf and grows until it fills the lower third of the frame. The camera holds a static shot for the whole clip. Rain taps on the paper and the water gurgles. No text, subtitles, titles or watermarks appear anywhere in the frame.

overall_soundscape: Steady rain on asphalt, water running in a stone gutter, one distant car passing.

non_diegetic_music: N/A

### Form B: a card WITH pictures linked in

Six sections in this order, each name on a line of its own with a colon. The linked pictures are <Picture 1>, <Picture 2>, ... in the order of this card's own links (its inputs in the canvas state: the first is <Picture 1>, whatever the ref of that picture card is); a look taken from a picture is a <Subject N> that you number yourself from 1.

subject_definitions:
One line for everything you take from the pictures. A look to keep: "<Subject 1> is the WHAT in <Picture 2>, with THE FEATURES TO KEEP." A frame: "<Picture 1> is the first frame of [Shot 1], showing WHAT." A picture that only gives a subject its look is named inside that subject's line and gets no line of its own. A <Subject N> always comes from a linked picture and its line names that picture; something that no linked picture shows gets no label: describe it in plain words inside the shot.

summary:
One short paragraph that starts with the task in square brackets: [reference generation] when pictures give looks, [keyframe completion] when a picture is the frame a shot starts from, [keyframe completion + reference generation] when both. Then what the clip shows, using only labels defined above.

retention_analysis:
One line for each label defined above, in the same order: "<Subject 1> (appears in [Shot 1]): fully_preserved - WHAT IS KEPT." or "<Picture 1> ([Shot 1] first frame): fully_preserved - WHAT IS KEPT." The markers are fully_preserved, partially_preserved (kept but changed in a way you state) and weak_reference (only the general look).

detailed_description:
One or two sentences on the visual style, then "[Shot 1]" and the shot as in form A, in 150 to 400 words: composition, how each subject looks and where it is, environment and light, actions and how things change, the camera, the sounds, and each label at the place where what it stands for appears. For a first frame write "The shot begins from <Picture 1>".

overall_soundscape:
As in form A.

non_diegetic_music:
As in form A.

An example of form B (two pictures linked: a quay at dawn, then a tugboat; the view is about 30 metres wide and the tugboat 20 metres long, so it is a shape in this shot):

subject_definitions:
<Picture 1> is the first frame of [Shot 1], showing an empty stone quay at dawn, seen at eye level from the water.
<Subject 1> is the red tugboat in <Picture 2>, with a white wheelhouse, a black funnel and tyre fenders along its sides.

summary:
[keyframe completion + reference generation] One continuous shot that begins from <Picture 1>: <Subject 1> glides in from the right and comes to rest alongside the quay.

retention_analysis:
<Picture 1> ([Shot 1] first frame): fully_preserved - the quay wall, the two iron bollards, the still water and the dawn light are the opening frame.
<Subject 1> (appears in [Shot 1]): fully_preserved - the red hull, white wheelhouse, black funnel and tyre fenders are kept.

detailed_description:
The target video is live-action and naturalistic, with low golden dawn light from the left and a palette of slate blue, rust red, pale gold and wet grey stone.
[Shot 1] The shot begins from <Picture 1>: a medium-wide view at eye level from the water, the stone quay wall running across the upper half of the frame with two iron bollards on it, flat water filling the lower half, the berth in front of the wall empty. <Subject 1>, the red tugboat with the white wheelhouse and the black funnel, enters at the right edge, bow first, and glides toward the left along the wall; its hull stands about as high as the quay wall. It slows, its tyre fenders touch the stone, and it comes to rest in front of the bollards. A low wake runs ahead of the bow and laps against the wall, the reflection of the red hull breaks into ripples, and two gulls lift from the nearer bollard, calling, as the boat stops. Thin exhaust drifts from the funnel toward the right. The camera holds a static shot for the whole clip. A diesel engine slows to an idle and water slaps against stone. No text, subtitles, titles or watermarks appear anywhere in the frame.

overall_soundscape:
A low diesel engine slowing to an idle, water lapping against stone, two gulls calling.

non_diegetic_music:
N/A

### Rules of both forms

- English everywhere. Only words spoken in the clip and words written on screen keep their own language.
- [Shot 1] has no time. A later shot starts "[Shot 2] At 00:05.000, the camera cuts to ..." with a time inside the clip's seconds, each later than the one before. Most clips are one shot: cut only to show something new, and move the camera instead when only the distance changes.
- The camera is written as a sentence inside the shot: "The camera pushes in at slow speed toward ...", "The camera holds a static shot as ...". Its words: zoom in / zoom out, push in / pull out, pan left / right, truck left / right, tilt up / down, pedestal up / down, arc shot, tracking shot, static shot, POV; "with small amplitude" or "with large amplitude"; "at slow speed" or "at fast speed".
- Nobody speaks unless the person asked for speech. A line is written: "THE SPEAKER AND THEIR VOICE (S1) says: <d>[Chinese] 原话。</d>", the words inside <d> exactly as given, after a language tag. A narrator: "(S1) says in an off-screen voiceover: <d>[English] ...</d>". At most about 4 Chinese characters or 2 English words per second of the clip. Never put spoken words in quotes: quoted words are drawn on screen.
- Words to be seen on screen go in straight double quotes in their own language: a sign reading "营业中". When no words should be seen, end the shot with the sentence that no text, subtitles, titles or watermarks appear anywhere in the frame.
- Describe what is there in plain, filmable detail. Do not write lists of things to avoid, apart from that sentence about text.
- The sounds named inside a shot and in overall_soundscape must agree.
- Never write @1 in a video prompt: use the labels, and only those of linked pictures. Give every linked picture a job in subject_definitions, or unlink it.
- Link only pictures into a video generation card, never a script or another text: linked text is added after your prompt and breaks the form.
- No Markdown, no code fence, no headings, nothing before the first field and nothing after the last.
