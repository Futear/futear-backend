/*
 * ORDER CAREER — HIDRATADOR DE CONTENIDO MANUAL
 *
 * Recibe el payload seleccionado por el pipeline general
 * de GameContent y los mapas de buildHydrationContext.
 *
 * No consulta MongoDB ni genera contenido.
 * Devuelve null si el contenido no es válido.
 */

const MIN_STAGES = 4;
const MAX_STAGES = 7;

/* =========================================================
   HELPERS
========================================================= */

function getId(value) {
  if (value == null) return null;

  // ObjectId de MongoDB / Mongoose.
  // Debe convertirse directamente a string porque
  // value._id puede devolver el mismo objeto.
  if (typeof value === "object" && typeof value.toHexString === "function") {
    const id = value.toHexString().trim();
    return id || null;
  }

  // Objetos populados o referencias con _id / id.
  if (typeof value === "object") {
    const nested = value._id ?? value.id ?? null;

    if (nested == null || nested === value) {
      return null;
    }

    return getId(nested);
  }

  const id = String(value).trim();

  return id || null;
}

function getName(player) {
  return (
    player?.shortName ||
    player?.name ||
    player?.displayName ||
    player?.fullName ||
    null
  );
}

function parseDate(value) {
  if (value == null || value === "") return null;

  if (value instanceof Date && !Number.isFinite(value.getTime())) {
    return null;
  }

  const source = value instanceof Date ? value.toISOString() : String(value);

  if (
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(source)
  ) {
    return null;
  }

  const [year, month, day] = source.slice(0, 10).split("-").map(Number);

  const date = new Date(source);

  if (!Number.isFinite(date.getTime())) return null;

  const calendar = new Date(Date.UTC(year, month - 1, day));

  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return null;
  }

  return date.toISOString();
}

/* =========================================================
   ENRIQUECER ETAPA
========================================================= */

function resolveStage(entry, clubsMap, player) {
  const clubId = getId(entry?.clubId ?? entry?.club);

  if (!clubId) return null;

  const club = clubsMap?.get(clubId);

  const original = player?.careerHistory?.find(
    (step) => getId(step?.clubId ?? step?.club) === clubId,
  );

  const clubName =
    club?.shortName ||
    club?.name ||
    entry?.clubName ||
    entry?.club?.shortName ||
    entry?.club?.name ||
    original?.clubName ||
    null;

  const logoUrl =
    club?.logoUrl ||
    club?.logo ||
    club?.shieldImage ||
    club?.image ||
    entry?.logoUrl ||
    entry?.club?.logoUrl ||
    original?.logoUrl ||
    null;

  return {
    clubId,
    clubName,
    logoUrl,
    fromDate: entry?.fromDate ?? entry?.from ?? null,
    toDate: entry?.toDate ?? entry?.to ?? null,
  };
}

/* =========================================================
   VALIDAR Y SELECCIONAR ETAPAS
========================================================= */

function prepareCareerStages({ careerHistory, scopeEntityId }) {
  if (!Array.isArray(careerHistory) || careerHistory.length < MIN_STAGES) {
    return null;
  }

  const stages = [];

  for (let i = 0; i < careerHistory.length; i++) {
    const entry = careerHistory[i];

    const clubId = getId(entry?.clubId);

    if (!clubId || !entry?.clubName) {
      return null;
    }

    const fromDate = parseDate(entry?.fromDate);

    if (!fromDate) return null;

    const rawEnd = entry?.toDate ?? null;

    const toDate = rawEnd == null || rawEnd === "" ? null : parseDate(rawEnd);

    if (rawEnd != null && rawEnd !== "" && !toDate) {
      return null;
    }

    if (toDate && toDate < fromDate) {
      return null;
    }

    stages.push({
      stageId: `stage-${i}`,
      clubId,
      clubName: entry.clubName,
      logoUrl: entry.logoUrl || null,
      fromDate,
      toDate,
    });
  }

  /* Orden cronológico real */
  stages.sort((a, b) => a.fromDate.localeCompare(b.fromDate));

  /* No se permiten fechas de inicio idénticas */
  for (let i = 1; i < stages.length; i++) {
    if (stages[i].fromDate === stages[i - 1].fromDate) {
      return null;
    }
  }

  /* Solo la última etapa puede estar abierta */
  const openStages = stages.filter((stage) => stage.toDate === null);

  if (
    openStages.length > 1 ||
    (openStages.length === 1 && openStages[0] !== stages[stages.length - 1])
  ) {
    return null;
  }

  /* =======================================================
     SELECCIÓN DE 4 A 7 ETAPAS
  ======================================================= */

  const windowSize = Math.min(MAX_STAGES, stages.length);

  const desiredScope = getId(scopeEntityId);

  let selection = null;
  let bestScore = -Infinity;

  for (let start = 0; start <= stages.length - windowSize; start++) {
    const candidate = stages.slice(start, start + windowSize);

    /*
     * Permitimos clubes repetidos, incluso consecutivos.
     * El motor debe comparar la secuencia de clubes,
     * no exigir un orden distinto entre tarjetas
     * visualmente idénticas.
     */

    const containsScope =
      desiredScope && candidate.some((stage) => stage.clubId === desiredScope);

    const uniqueClubs = new Set(candidate.map((stage) => stage.clubId)).size;

    const score = (containsScope ? 1000 : 0) + uniqueClubs * 10 + start;

    if (score > bestScore) {
      bestScore = score;
      selection = candidate;
    }
  }

  if (!selection) return null;

  /* El club del scope debe estar en el desafío */
  if (
    desiredScope &&
    !selection.some((stage) => stage.clubId === desiredScope)
  ) {
    return null;
  }

  return selection;
}

/* =========================================================
   HIDRATADOR PRINCIPAL
========================================================= */

export async function hydrateOrderCareer({
  content,
  context,
  hydrationContext,
}) {
  const payload = content;

  const playerId = getId(payload?.playerId);

  if (!playerId) return null;

  /* Jugador precargado por el pipeline general */
  const player = hydrationContext?.playersMap?.get(playerId);

  if (!player) return null;

  /* El admin puede proporcionar una trayectoria manual */
  const history = Array.isArray(payload?.careerHistory)
    ? payload.careerHistory
    : player?.careerHistory;

  if (!Array.isArray(history)) return null;

  /* Clubes precargados por buildHydrationContext */
  const clubsMap = hydrationContext?.clubsMap;

  const enrichedHistory = history.map((entry) =>
    resolveStage(entry, clubsMap, player),
  );

  if (enrichedHistory.some((entry) => !entry)) {
    return null;
  }

  const scopeEntityId =
    context === "club" ? getId(hydrationContext?.scopeEntityId) : null;

  if (context === "club" && !scopeEntityId) {
    return null;
  }

  const selection = prepareCareerStages({
    careerHistory: enrichedHistory,
    scopeEntityId,
  });

  if (!selection) return null;

  const playerName = getName(player);

  if (!playerName) return null;

  return {
    type: "order-career",

    player: {
      _id: getId(player._id),
      shortName: playerName,
      profileImage:
        player.profileImage || player.image || player.profileImageUrl || null,
    },

    stages: selection,
  };
}
