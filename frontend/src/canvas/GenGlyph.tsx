// The sign of each kind of card that generates (0.9.18): the same on the card,
// its simple face, the toolbar and the add menu.
import {
  AudioLines,
  Clapperboard,
  ImagePlus,
  type LucideIcon,
} from "lucide-react";
import type { GenKind } from "./genDriver";

export const GEN_ICONS: Record<GenKind, LucideIcon> = {
  imagegen: ImagePlus,
  videogen: Clapperboard,
  audiogen: AudioLines,
};

export function GenGlyph({ kind, size }: { kind: GenKind; size?: number }) {
  const Icon = GEN_ICONS[kind];
  // "1em": the sign is as big as the words beside it.
  return <Icon size={size ?? "1em"} aria-hidden="true" />;
}
