import {
  generateTeamEliteContent,
  generateTeamUefaContent,
  generateTeamConmebolContent,
  generateTeamWorldCupClubsContent,
  generateTeamNationalContent,
} from "./generators/team.js";

import {
  generateGridClubsContent,
  generateGridLeaguesContent,
  generateGridMixedContent,
} from "./generators/grid.js";

import { generateMoreOrLessContent } from "./generators/moreOrLess.js";

import { generateBingoContent } from "./generators/bingo.js";

export async function generateGameContent({
  gameType,
  context,
  scopeId,
  entityId,
}) {
  if (gameType?.startsWith("more-or-less-")) {
    return generateMoreOrLessContent({
      context,
      scopeId,
      entityId,
      statKey: gameType.replace("more-or-less-", ""),
      gameType,
    });
  }

  const generators = {
    "team-elite": generateTeamEliteContent,
    "team-uefa": generateTeamUefaContent,
    "team-conmebol": generateTeamConmebolContent,
    "team-worldcup-clubs": generateTeamWorldCupClubsContent,
    "team-national": generateTeamNationalContent,
    "grid-clubs": generateGridClubsContent,
    "grid-leagues": generateGridLeaguesContent,
    "grid-mixed": generateGridMixedContent,
    bingo: generateBingoContent,
  };

  const generate = generators[gameType];

  if (!generate) {
    console.warn("[GameContent] Tipo de juego sin generador:", gameType);
    return null;
  }

  /* entityId REAL de MongoDB (p.ej. el club del scope) se
     transmite a TODOS los generadores: bingo en contexto club
     lo necesita (generators/bingo.js: resolveScopeClubId) y el
     resto solo lo ignora: sus firmas destruyen exclusivamente
     { context, scopeId }, y el scopeId sigue siendo el ID de
     config del scope (NO sustituido por entityId). */
  return generate({ context, scopeId, entityId });
}
