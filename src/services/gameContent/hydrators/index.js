import { hydrateShirt } from "./shirt/hydrateShirt.js";
import { hydrateShirtMundial } from "./shirt/hydrateShirtMundial.js";
import { hydrateWordleClub } from "./wordle/hydrateWordleClub.js";
import { hydrateWordleNational } from "./wordle/hydrateWordleNational.js";
import { hydrateWordlePlayer } from "./wordle/hydrateWordlePlayer.js";

const HYDRATORS = {
  shirt: hydrateShirt,
  "shirt-mundial": hydrateShirtMundial,

  "wordle-player": hydrateWordlePlayer,
  "wordle-national": hydrateWordleNational,
  "wordle-club": hydrateWordleClub,
};

export async function hydrateGameContent({
  gameType,
  content,
  context,
  scopeId,
  hydrationContext,
}) {
  const hydrator = HYDRATORS[gameType];

  if (!hydrator) {
    return content;
  }

  return hydrator({
    content,
    context,
    scopeId,
    hydrationContext,
  });
}
