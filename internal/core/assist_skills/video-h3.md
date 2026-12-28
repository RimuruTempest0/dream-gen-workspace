---
name: video-h3
when: the canvas's video model is of the H3 family
---
## The video prompt form of this canvas's video model

This video model was trained on prompts of one fixed form, written in English. Write every video generation card's prompt in this form. The program checks the form before a generation is asked for and tells you what is wrong; fix exactly that and ask again. The prompt stays English; tell the person in their own language, in a sentence or two, what the clip will show.

### Form A: a card with NO picture linked in

Three fields in this order, each starting on a line of its own with its name and a colon, a blank line between them.

integrated_multimodal_description: [Shot 1] STYLE (for example: Live-action, cinematic / 3D CG / 2D-animated), SHOT SIZE AND ANGLE, what is in the frame and where, the action as beats in order, the camera, the sounds heard in the shot.

overall_soundscape: one to four sentences on the ambience and the physical sounds of the whole clip. No speech and no music here. N/A only when the clip must be completely silent.

non_diegetic_music: one to three sentences on instruments, tempo and dynamics of a score that only the audience hears, or N/A.

An example of form A (8 seconds):

integrated_multimodal_description: [Shot 1] Live-action, cinematic, a low-angle close-up frames a folded paper boat resting at the top of a rain-filled street gutter, grey kerb stone on the left, wet asphalt on the right. Rainwater gathers behind the boat, lifts it, and carries it along the gutter toward the camera; it rocks twice as it passes a fallen leaf. The camera holds a static shot until the boat fills the lower third of the frame, then tilts down with small amplitude at slow speed to follow it past the lens. Rain taps on the paper and the water gurgles. No text, subtitles, titles or watermarks appear anywhere in the frame.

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

An example of form B (two pictures linked: a harbour view, then a tugboat):

subject_definitions:
<Picture 1> is the first frame of [Shot 1], showing an empty harbour at dawn from a high angle.
<Subject 1> is the red tugboat in <Picture 2>, with a white wheelhouse, a black funnel and tyre fenders along its sides.

summary:
[keyframe completion + reference generation] One continuous shot that begins from <Picture 1>: <Subject 1> enters the harbour from the right and crosses the still water.

retention_analysis:
<Picture 1> ([Shot 1] first frame): fully_preserved - the quay, the three cranes, the water and the dawn light are the opening frame.
<Subject 1> (appears in [Shot 1]): fully_preserved - the red hull, white wheelhouse, black funnel and tyre fenders are kept; it is drawn small, about one tenth of the frame width.

detailed_description:
The target video is live-action and naturalistic, with cool dawn light from the left and a palette of slate blue, rust red and pale gold.
[Shot 1] The shot begins from <Picture 1>: a high-angle wide view of the empty harbour, the quay along the bottom of the frame and three cranes on the left. <Subject 1>, the red tugboat with the white wheelhouse, enters at the right edge, small in the frame, and moves in a straight line toward the left, leaving a narrow V-shaped wake on the flat water. Gulls lift from the quay as it passes the second crane. The camera holds a static shot for the whole clip. No text, subtitles, titles or watermarks appear anywhere in the frame.

overall_soundscape:
A low diesel engine approaching and passing, small waves against the quay, gulls calling.

non_diegetic_music:
N/A

### Rules of both forms

- English everywhere. Only words spoken in the clip and words written on screen keep their own language.
- [Shot 1] has no time. A later shot starts "[Shot 2] At 00:05.000, the camera cuts to ..." with a time inside the clip's seconds, each later than the one before. Most clips are one shot: cut only to show something new, and move the camera instead when only the distance changes.
- The camera is written as a sentence inside the shot: "The camera pushes in at slow speed toward ...", "The camera holds a static shot as ...". Its words: zoom in / zoom out, push in / pull out, pan left / right, truck left / right, tilt up / down, pedestal up / down, arc shot, tracking shot, static shot, POV; "with small amplitude" or "with large amplitude"; "at slow speed" or "at fast speed".
- Nobody speaks unless the person asked for speech. A line is written: "THE SPEAKER AND THEIR VOICE (S1) says: <d>[Chinese] 原话。</d>", the words inside <d> exactly as given, after a language tag. A narrator: "(S1) says in an off-screen voiceover: <d>[English] ...</d>".
- Words to be seen on screen go in straight double quotes in their own language: a sign reading "营业中". When no words should be seen, end the shot with the sentence that no text, subtitles, titles or watermarks appear anywhere in the frame.
- Describe what is there in plain, filmable detail. Do not write lists of things to avoid, apart from that sentence about text.
- The sounds named inside a shot and overall_soundscape must agree: when the shot names a hum, overall_soundscape names it too; N/A only when nothing at all is heard.
- Never write @1 in a video prompt: use the labels. Use only labels of pictures that are linked, and give every linked picture a job in subject_definitions; a picture without a job should be unlinked.
- Link only pictures into a video generation card, never a script or another text: linked text is added after your prompt and breaks the form.
- No Markdown, no code fence, no headings, nothing before the first field and nothing after the last.
