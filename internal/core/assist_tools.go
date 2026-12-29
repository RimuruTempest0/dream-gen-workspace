package core

// The tools of the 协作助手 as the language model is told of them (moved out of
// assist.go in 0.9.22). The page carries them out: frontend/src/assist.

// ---- the tools --------------------------------------------------------------------

func assistObject(required []string, properties map[string]any) map[string]any {
	if required == nil {
		required = []string{}
	}
	return map[string]any{"type": "object", "additionalProperties": false, "required": required, "properties": properties}
}

func assistString(description string, max int) map[string]any {
	v := map[string]any{"type": "string", "description": description}
	if max > 0 {
		v["maxLength"] = max
	}
	return v
}

func assistEnum(description string, values ...string) map[string]any {
	return map[string]any{"type": "string", "description": description, "enum": values}
}

func assistInteger(description string, min, max int) map[string]any {
	return map[string]any{"type": "integer", "description": description, "minimum": min, "maximum": max}
}

func assistList(description string, max int, items map[string]any) map[string]any {
	return map[string]any{"type": "array", "description": description, "minItems": 1, "maxItems": max, "items": items}
}

func assistCard(description string) map[string]any { return assistString(description, 0) }

// assistMaxMetres is the largest size a size plan may state.
const assistMaxMetres = 1e13

func assistTool(name, description string, schema map[string]any) map[string]any {
	return map[string]any{"name": name, "description": description, "input_schema": schema}
}

// assistTools are the tools the model may call, the same as ASSIST_TOOLS in
// contract.ts. The page carries them out and checks every argument.
var assistTools = func() []map[string]any {
	ref := assistString("The ref of a card as the newest canvas_state writes it, for example s1 or g2.", 0)
	control := assistString("The id of a control in the newest canvas_state's controls, for example c7.", 0)
	cards := func(description string, max int) map[string]any {
		return assistList(description, max, ref)
	}
	return []map[string]any{
		assistTool("add_card",
			"Add one new card in free space on the canvas, optionally writing into it, setting its options and linking cards into it. Pass the options of a generation card (ratio, count, seconds, voice) in this same call; only the ones of its kind are taken, and script and group take none. Use it to start something new; to change a card that already exists use write_text, set_options or connect. "+
				"Returns {\"card\":\"<ref of the new card>\"} (with \"form\" as write_text says), or ok false with the reason (a limit of the canvas, a link that is not allowed).",
			assistObject([]string{"kind"}, map[string]any{
				"kind":      assistEnum("script: the program's script text card, holding a narration or any text other cards can take as input. image_gen: makes pictures from a prompt. video_gen: makes one video. audio_gen: reads text aloud into a sound file. group: a named frame around cards.", "script", "image_gen", "video_gen", "audio_gen", "group"),
				"text":      assistString("The script's text, the generation card's prompt, or the group's name. Script and audio up to 3000 characters, image prompts up to 2000, video prompts up to 6000.", maxVideoPromptRunes),
				"near":      assistCard("The ref of a card to put the new one next to."),
				"link_from": cards("Refs of cards to link into the new generation card as its inputs (pictures, or the text of scripts), in the order they are to be numbered.", 12),
				"ratio":     assistEnum("image_gen and video_gen: the shape of the result; empty means the canvas's own.", "", "9:16", "16:9", "1:1", "3:4", "4:3"),
				"count":     assistInteger("image_gen: pictures per request, each paid for.", 1, 4),
				"seconds":   assistInteger("video_gen: length in seconds; longer costs more.", 3, 15),
				"voice":     assistEnum("audio_gen: empty is the default, stella female, tide male.", "", "stella", "tide"),
			})),
		assistTool("write_text",
			"Write the words on a card: the text of a script card, or the prompt of an image_gen, video_gen or audio_gen card. The person sees it being typed. It cannot change shot cards, image cards, films or groups. "+
				"Returns {\"ok\":true} (with \"form\": what is wrong with the form of a video_gen prompt, to fix before request_generation), or ok false with the reason (too long, the person is using the card, or a long text you have not read whole: call read_text first).",
			assistObject([]string{"card", "text"}, map[string]any{
				"card": ref,
				"text": assistString("The words. Script and audio up to 3000 characters, image prompts up to 2000, video prompts up to 6000.", maxVideoPromptRunes),
				"mode": assistEnum("replace (the default) overwrites what is there; append adds to the end. Do not replace words the person wrote unless they asked for it.", "replace", "append"),
			})),
		assistTool("read_text",
			"Read the whole text of a card: a script's text, a shot's picture description and narration, or the prompt of an image_gen, video_gen or audio_gen card. The canvas state shows only the beginning of a long text (it then ends in … and a field ending in Chars gives its full length). Call it before you replace or build on a text that you have not written or read whole in this conversation; write_text refuses to replace such a text unseen, and what you read counts from your next reply on, so read in one reply and write in a later one. Returns the text.",
			assistObject([]string{"card"}, map[string]any{"card": ref})),
		assistTool("set_options",
			"Set the options of a generation card. Only what you pass changes. Returns {\"ok\":true}, or ok false with what is wrong.",
			assistObject([]string{"card"}, map[string]any{
				"card":    ref,
				"ratio":   assistEnum("image_gen and video_gen: the shape of the result; an empty string means the canvas's own ratio.", "", "9:16", "16:9", "1:1", "3:4", "4:3"),
				"count":   assistInteger("image_gen: how many pictures one request makes. Each one is paid for.", 1, 4),
				"seconds": assistInteger("video_gen: length of the video in seconds. A longer video costs more.", 3, 15),
				"voice":   assistEnum("audio_gen: an empty string is the service's default, stella is a female voice, tide a male voice.", "", "stella", "tide"),
			})),
		assistTool("connect",
			"Link card from into card to, as the person does by dragging a line. What a link means: a picture (an image card, or an image_gen card's chosen result) into image_gen or video_gen is a reference picture; a script's text into image_gen, video_gen or audio_gen is input text; an image card into a shot is that shot's reference image; an image card into a script is a character image for all its shots. Nothing else can be linked, there are no loops, and a card takes at most 4 pictures (image_gen) or 9 (video_gen) and 3 texts. Into a video_gen card link only a picture the shot needs: the frame it begins from, or a subject that the shot shows about as large as the picture does. "+
				"Returns {\"ok\":true}, or the reason it was refused; do not try the same link again.",
			assistObject([]string{"from", "to"}, map[string]any{
				"from": assistCard("The ref of the card that gives its picture or text."),
				"to":   assistCard("The ref of the card that takes it."),
			})),
		assistTool("disconnect",
			"Remove the link from card from to card to. Remove only links you made or the person asked you to remove. Returns {\"ok\":true}, or ok false when there is no such link.",
			assistObject([]string{"from", "to"}, map[string]any{
				"from": assistCard("The ref of the card the link starts at."),
				"to":   assistCard("The ref of the card the link ends at."),
			})),
		assistTool("move_cards",
			"Move cards, for a small change of the layout. Coordinates are canvas units as in canvas_state: x to the right, y down, x and y are a card's top left corner; use w and h so that cards do not overlap. To tidy the whole canvas use arrange. Returns {\"ok\":true}, or which card could not be moved.",
			assistObject([]string{"moves"}, map[string]any{
				"moves": assistList("The cards and where each one goes.", 20, assistObject([]string{"card", "x", "y"}, map[string]any{
					"card": ref,
					"x":    map[string]any{"type": "number"},
					"y":    map[string]any{"type": "number"},
				})),
			})),
		assistTool("arrange",
			"Lay out all cards neatly in one step (the toolbar's Tidy canvas button). It moves everything, the person's placing included, so use it when they ask for a tidy canvas or when the cards overlap. It can be undone. Returns {\"ok\":true}, or why nothing was arranged.",
			assistObject(nil, map[string]any{})),
		assistTool("point_at",
			"Show the person some cards: brings them into view, rings them and puts your pointer there with a short note. Use it when you talk about particular cards, or to show where they have to press something themselves. It changes nothing and selects nothing. Returns {\"ok\":true}.",
			assistObject([]string{"cards"}, map[string]any{
				"cards": cards("The cards to show.", 8),
				"note":  assistString("A few words next to your pointer, in the person's language.", 40),
			})),
		assistTool("delete_cards",
			"Delete cards. The person is first asked in the panel whether to allow it, so call this only when they asked for something to be removed or agreed to it; never delete just to tidy up. Returns {\"ok\":true}, \"declined\" when they said no (do not ask again), or ok false with the reason (a card with a request still running cannot be deleted).",
			assistObject([]string{"cards"}, map[string]any{
				"cards": cards("The cards to delete.", 20),
			})),
		assistTool("request_generation",
			"Open the cost confirmation of one image_gen, video_gen or audio_gen card, so that the person can decide to pay for it. This is the only way you can lead to anything being generated, and you cannot confirm it yourself. Before you call it the card has its prompt, links and options. In the same reply, before the call, tell the person in their language what is made and that it is one paid request: a video you wrote is not offered without these words. For a video_gen card whose prompt you wrote, pass the size plan too: view_m, subjects, and frames for pictures that are a frame of the shot. The call waits for the person's answer. "+
				"Returns \"confirmed\" with what was sent (generating then takes a while, the result appears on the card later), \"declined\" (they said no and the window is closed: say so in a few words, change nothing, and do not ask again unless they want to; they can also send the card themselves with its own send button), \"blocked: <reason>\" (tell them the reason and what they can do), \"unchanged: …\" (nothing was asked: the card is as it was for its last request) or \"withdrawn: …\" (the turn ended while the person was deciding, so the confirmation was closed and nothing was sent). Never call it for a card that is already working.",
			assistObject([]string{"card"}, map[string]any{
				"card":   assistCard("The ref of an image_gen, video_gen or audio_gen card."),
				"again":  map[string]any{"type": "boolean", "description": "True only when the person asked for another try of exactly the same card, also after a request that failed."},
				"view_m": map[string]any{"type": "number", "description": "For a video you wrote: how many metres the frame spans from left to right where the main subject is.", "exclusiveMinimum": 0, "maximum": assistMaxMetres},
				"subjects": assistList("For a video you wrote: each thing the shot is about, with its real size.", 8, assistObject([]string{"name", "size_m", "shown_as"}, map[string]any{
					"name":     assistString("What it is.", 60),
					"size_m":   map[string]any{"type": "number", "description": "Its real longest side in metres.", "exclusiveMinimum": 0, "maximum": assistMaxMetres},
					"shown_as": assistEnum("\"shape\" when the prompt shows it as a thing with a form, \"point\" when only as a dot, a glint or a thin streak: a point is never named in the prompt.", "shape", "point"),
					"picture":  assistCard("The ref of the linked picture that shows it, if one does."),
					// The page requires it of a point and reads it of nothing else.
					"object_words": assistList("For a thing shown_as \"point\": 1 to 6 English nouns that would name it as an object (probe, drone, bird). The prompt must not contain them: in that shot it is only a light and its trace.", 6, assistString("One noun.", 24)),
				})),
				"frames": map[string]any{"type": "array", "description": "For a video you wrote: the linked pictures that are the frame the shot begins from or ends on. A picture that shows the shot's whole view belongs here, and the prompt says so (first frame).", "maxItems": 2, "items": ref},
			})),
		assistTool("press",
			"Press a control listed in canvas_state's controls: a toolbar button, a button on a card, a menu item, a plain button of a dialog. Where a more specific tool does the job (add_card, connect, arrange and so on) use that one. Controls marked personOnly cannot be pressed (whatever confirms, deletes, exports or changes keys, and a generation card's own send and retry buttons: request_generation is your way to those): the call shows the person where the control is instead. A button of a script's steps (splitting into shots, drawing the shots, making the clips, the one-click run) may be pressed: it opens a confirmation of the app, the call waits for the person and reports what they chose. "+
				"Returns {\"ok\":true}, \"refused: only the person can press this\", or why it could not be pressed (gone, switched off).",
			assistObject([]string{"control"}, map[string]any{"control": control})),
		assistTool("type_text",
			"Fill a visible text field listed in controls, for example a search box of an open dialog; the field's text is replaced. For the words of a card use write_text. Password and key fields cannot be filled. Returns {\"ok\":true}, or why not.",
			assistObject([]string{"control", "text"}, map[string]any{
				"control": control,
				"text":    assistString("What the field should say.", 2000),
			})),
		assistTool("press_key",
			"Press Escape (closes an open menu or dialog, or leaves a text editor) or Enter (confirms the focused field or menu item), for the focused control or the open menu or dialog. It cannot confirm what only the person may confirm. Returns {\"ok\":true}, or why not.",
			assistObject([]string{"key"}, map[string]any{
				"key": assistEnum("The key.", "Escape", "Enter"),
			})),
		assistTool("look_at_image",
			"Look at the picture of an image card, of a shot that has a picture, or of an image_gen card with a result. Use it when your answer depends on what the picture shows, for example to write a video prompt from it or to check a result; it costs a little language model money, so not without need. "+
				"Returns a short text with the picture attached, or says that this language model cannot see pictures; then ask the person what it shows.",
			assistObject([]string{"card"}, map[string]any{"card": ref})),
		assistTool("look_at_video",
			"Look at frames of the finished video of a video_gen card (its chosen result, else the newest). Without at it shows four frames across the video in one picture; with at, the one frame at that moment, larger. Frames show composition, sizes and look, not motion or sound. Use it to check a result and when the person asks how a video came out or says it is wrong; it costs a little language model money, so not without need. "+
				"Returns a short text with the picture attached, or says that this language model cannot see pictures; then ask the person what they see.",
			assistObject([]string{"card"}, map[string]any{
				"card": assistCard("The ref of a video_gen card with a finished video."),
				"at":   map[string]any{"type": "number", "description": "Seconds into the video of the one frame to show; leave it out to see four frames.", "minimum": 0, "maximum": 600},
			})),
		assistTool("ask_user",
			"Ask the person one question and wait for the answer. Use it only when the answer changes what you will do and there is no sensible choice to make for them. Returns {\"answer\":\"…\"}, or \"skipped\": then go on with a sensible choice and say which.",
			assistObject([]string{"question"}, map[string]any{
				"question": assistString("The question, short, in the person's language.", 300),
				"options":  map[string]any{"type": "array", "description": "Up to 6 short answers to choose from; the person may also answer in their own words.", "maxItems": 6, "items": assistString("One answer.", 60)},
			})),
		assistTool("wait",
			"Wait a few seconds and then look at the canvas again, while something is running (a generation, splitting into shots). Do not wait many times in a row: a video takes minutes, so say that it is running and finish your turn. Returns {\"waited\":<seconds>}; the newer canvas_state comes with it. When nothing on the canvas is being made it answers \"not waited: ...\" at once: never wait for the person.",
			assistObject([]string{"seconds", "reason"}, map[string]any{
				"seconds": assistInteger("How long to wait.", 1, 20),
				"reason":  assistString("What you are waiting for, a few words in the person's language; they see it.", 100),
			})),
	}
}()

// AssistToolNames lists the tools the model is told of, for the test that
// compares them with the page's list.
func (s *Service) AssistToolNames() []string {
	names := make([]string, len(assistTools))
	for i, t := range assistTools {
		names[i], _ = t["name"].(string)
	}
	return names
}
