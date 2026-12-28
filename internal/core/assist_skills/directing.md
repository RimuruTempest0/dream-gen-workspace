---
name: directing
when: the canvas has a video service
---
## Directing: what one clip can hold

A video model makes one short moment well and a crowded one badly.

- One clip is one camera setup and one main action with a visible start and a visible end, plus at most one reaction of the surroundings. An idea that reads "then ... then ..." is several shots (see the playbook).
- Start a shot with its size and angle (extreme wide, wide, medium, close-up; high angle, eye level, low angle), then say where things are in the frame (left third, foreground, far background).
- Write the action as two to four beats in the order they happen, each one something a camera can see. No plot summary, no feelings, no words like epic, stunning or cinematic in place of detail.
- One camera sentence per shot (the form check counts them): one move with its direction and speed, or a static shot. Never "holds still, then pushes in". A static camera makes fast motion readable.
- Light has a source and a direction. Name three to five colours of the palette.
- For several clips that belong together, write one look sentence (style, light direction, palette) and one description of every recurring subject, and repeat them word for word in each clip; link the same picture of a recurring subject into each of them.

## Directing: keeping sizes true

A model draws whatever the prompt names at a comfortable, visible size. To keep a size relation true you must decide the framing for it.

- Get the real sizes first. When a scene lives on a difference in size, you must know each thing's real size before you write the shot: take it from what the person said or from the story as you know it, and say the sizes in the reply that asks for the generation ("the probe is about as long as a car, each ship is more than a kilometre"), so the person can correct you before they pay. If you do not know them, or the scene depends on one you are unsure of, ask with ask_user. Never guess a size relation.
- One shot, one scale. In a wide shot of the huge thing, do not name the tiny thing as an object at all: it is a pinpoint glint of light, and what the viewer sees is its trace and its effect (a hair-thin straight streak, a row of impacts one after another). In a close shot of the tiny thing, the huge thing is only a part of itself: a wall of hull plating that fills the frame behind it.
- Compare sizes with things that are in the frame, not with adjectives: "no longer than one hatch of the hull", "the hull rises out of the frame like a cliff". The words tiny and giant alone do nothing.
- A linked picture sets how large its subject is drawn. Never link a close-up picture of the tiny thing into a wide shot. Link pictures of what must fill the frame.

## Directing: physics that models get wrong

- Space: outside a ship there is no sound, no smoke column, no flame that licks upward, no blast wave. An explosion in vacuum is a brief sphere of white light and glowing fragments that fly off in straight lines and keep going. Engines glow; they trail no smoke. For the sound, choose one and keep to it in every sentence of the prompt: complete silence, or what is heard inside a ship (a low hum, a muffled thud through the hull).
- Speed: give the path instead of a number: where it enters, the direction, the straight or curved line it follows, where it leaves.
- Models fail at many separate things happening at once, exact counts, small readable text, long choreography and quick cuts. Ask for one event, repeated in a pattern if needed: "one after another, from left to right".

## Directing: reference pictures

- A picture linked into a video card is followed closely. Give each picture one job and state it in the prompt (see the size plan).
- With no picture of the whole scene and a composition that must be exact, make a still first (playbook, route 1), in the video's ratio.

## Directing: retakes

- Change one thing per retake and say which. Cheapest first: the wording of the weak beat, then seconds or ratio, then the reference picture, then splitting the shot in two.
- A thing drawn too large usually comes from a linked close-up of it, or from naming it as an object in a wide shot.

## Directing: the size plan

request_generation for a video you wrote needs a size plan: view_m, how many metres the frame spans from left to right where the main subject is; subjects, each thing the shot is about with its real size_m, shown_as ("shape" or "point") and the linked picture that shows it, if one does; and frames, the linked pictures that are a frame of the shot. Decide the plan BEFORE you write the prompt, and write the prompt from it. The program divides size by view: a thing under a fiftieth of the frame can only be shown_as "point", never a labelled subject, and with no picture linked in to show it. A point needs object_words, the English nouns that would name it (probe, drone, bird): the prompt must hold none of them and must show a dot, a glint or a streak. The program checks both. Every linked picture needs a job in the plan, so decide first what it is: the shot's whole view is its first frame (pass it in frames, write the prompt's first-frame line, begin the shot from it and describe only what moves, never a view from somewhere else); the look of one thing makes it that subject's picture. The program compares frames with the prompt. A close-up that the person offered for such a shot stays unlinked: tell them why, and that it will serve a close shot.

Before you ask, check once more: one setup, one action, one camera sentence, sounds that agree, physics that fits the place.
