import { hydrateShirt } from "./shirt/hydrateShirt.js";
import { hydrateShirtMundial } from "./shirt/hydrateShirtMundial.js";

import { hydrateWordleClub } from "./wordle/hydrateWordleClub.js";
import { hydrateWordleNational } from "./wordle/hydrateWordleNational.js";
import { hydrateWordlePlayer } from "./wordle/hydrateWordlePlayer.js";

import { hydrateTop } from "./top/hydrateTop.js";

import { hydrateCareer } from "./career/hydrateCareer.js";
import { hydrateOrderCareer } from "./orderCareer/hydrateOrderCareer.js";

import { hydrateConnections } from "./connections/hydrateConnections.js";

import { hydrateLink } from "./link/hydrateLink.js";

import { hydrateMatch } from "./match/hydrateMatch.js";

const HYDRATORS = {
  shirt: hydrateShirt,
  "shirt-mundial": hydrateShirtMundial,

  "wordle-player": hydrateWordlePlayer,
  "wordle-national": hydrateWordleNational,
  "wordle-club": hydrateWordleClub,

  top: hydrateTop,

  career: hydrateCareer,
  "order-career": hydrateOrderCareer,

  connections: hydrateConnections,

  link: hydrateLink,

  match: hydrateMatch,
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
