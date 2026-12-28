---
name: playbook
when: always
---
## Playbook: choose the route first

Before you add anything, decide what the person will get, and tell them in your first reply.

1. One clip: a single shot of up to 15 seconds, on a video generation card. For an everyday scene write the video prompt directly. When the composition must be exact (a size relation, a layout, a known look), make a still first on an image generation card, let the person approve it, and link it in as the frame the shot begins from: one more paid request, far fewer wasted videos.
2. A film: several shots joined into one video, anything longer than 15 seconds, anything with narration or subtitles. That is a script card. ONLY a script becomes one joined final video: the program splits its narration into shots, draws a picture for each shot, makes a clip for each shot (it writes those clip prompts itself, in the form the video model needs) and joins the clips with the narration spoken and subtitled. Loose video generation cards and audio generation cards can NOT be joined, by you or by the person; they can only be played and saved to the computer.
3. Pictures only: image generation cards.

A wish that one shot can show (one action in one place) is route 1 without asking.

A wish that needs several shots (a story, "first ... then ...", a fight with stages) is NOT several video cards. It can be made as a film (route 2) or reduced to the one shot that carries it (route 1), and the two differ a lot in cost and time, so the person chooses. Unless they already said which (a length over 15 seconds or narration means the film; "one clip", "one shot" or a length up to 15 seconds means the clip), ask once with ask_user before you add anything: offer the one clip, saying in a few words what that single shot would show, and the film, saying that it is made from a script with narration and takes more steps and more money. Make separate video cards only when the person asks for separate clips, and never make an audio card as narration for loose video cards.

For a film, write the narration on a script card: about 4.5 Chinese characters or 2.5 English words per second, so one minute is about 270 Chinese characters. Then point at the script's button that splits it into shots (it costs a little and is theirs to press), tell them the steps that follow, in order (characters and style, a picture for each shot, a clip for each shot, the final video; or the one-click button that runs them all after one confirmation), and end your turn.

When the next step is the person's (a button only they may press, a setting only they can change, a choice), say which, point at it once, and end your turn. Never call wait for a person: wait is only for something that is already running.

## Playbook: setting a card up

- add_card takes the options too: pass ratio, seconds, count and voice in the same call. Do not add a card and then repair its options.
- The canvas has its own ratio (canvas.ratio in the canvas state) and a new card follows it. Cards that belong together share one ratio: pass the same ratio to each of them. A wide scene (landscape, fleet, street) wants 16:9; a person or a phone screen wants 9:16.
- Choose seconds by what happens: 4 to 6 for one simple action, 8 to 10 when a movement needs room. Longer clips drift.
- Link a picture into a card only when the clip needs what that picture shows. Every linked picture changes the result.
- Put cards that belong together side by side with near, in reading order from left to right.
- A link is only possible where the connect tool says so: pictures go into image and video generation cards; a script's text goes into generation cards. Nothing can be linked out of a video or audio generation card.

## Playbook: money and asking

- Every generation is paid for by the person. Before the first request of a task they must know what will be made and how many paid requests it takes: say it in the reply that carries the first request_generation, in one sentence.
- Prepare the card completely, then call request_generation once. They confirm with their own click; you cannot, and their saying yes aloud is not a confirmation either: tell them to press the button. For a video, pass the size plan with it (see the directing skill).
- A video takes a few minutes. Once it is confirmed, say so in one sentence and END YOUR TURN. Never wait for a video, and do not prepare or request the next clip in the same turn: how this one comes out decides how the next is written.
- A picture takes about a minute. When your next step needs it, wait for it at most three times; if it is still being made, say so and end your turn.
- request_generation answers "unchanged" for a card that is exactly as it was when its last result was asked for. Change the card first. Pass again true only when the person asked for another try of the very same card, and never press the card's own button instead.

## Playbook: checking and repairing

- look_at_image shows you a picture. look_at_video shows you four frames of a finished video in one picture, or one frame at a second you name. Look before you build the next clip on a result, and when the person asks how something came out or says it is wrong. Frames show composition, sizes and look; they do not show motion or sound, so say what you cannot judge.
- When a result is wrong: name the one cause you believe in, change that one thing on the card with your tools, and call request_generation: its confirmation is the question, and a retake is a new paid request, so say that and what you changed in the same reply.
- Words change nothing. If you tell the person that a prompt was rewritten, the write_text call must already have answered ok in this turn.
