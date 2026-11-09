import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

/* =========================================================
   GAMECONTENTDAY — SNAPSHOT DEFINITIVO DE CONTENIDO DIARIO
   =========================================================

   Coleccion dedicada EXCLUSIVAMENTE al contenido GENERADO
   por juego y dia. El contenido administrado sigue viviendo
   en GameContent (no se mezclan documentos).

   Garantia buscada: para una identidad dada existe EXACTAMENTE
   un documento definitivo con el snapshot que se entrega a
   TODOS los usuarios. Ver services/gameContent/daily/.

   IMPORTANTE (indice unico):
     La identidad es unica por indice compuesto, no por _id.
     El indice DEBE existir ANTES de habilitar escritura en
     produccion (ver procedimiento abajo).

   MongoDB con Mongoose (autoIndex):
     - connectDB() no desactiva autoIndex (mongoose.set("autoIndex")).
     - Por defecto Mongoose intenta crear schema.index() al
       registrar el modelo en la primera operacion.
     - Control explicito (opcion elegible):
         mongoose.set("autoIndex", false) en config/db.js
         + crear indice manualmente con:
           await GameContentDay.syncIndexes();
       Todo ello requiere un paso de deploy CONTRASTADO.
     - Verificacion previa OBLIGATORIA (mongosh, sin borrar
       datos):
         db.gamecontentdays.getIndexes()
       Debe listar "daily_content_identity_unique" con
       unique: true sobre:
         context + day + gameType + scopeId + entityId +
         variantKey
     - Si el indice no existe, NO habilitar el flujo: sin el
       indice, un race de upsert podria insertar mas de un
       documento con la misma identidad.
========================================================= */

const GameContentDaySchema = new Schema(
  {
    /* =========================================================
       IDENTIDAD (UNICA, INDEXADA)
    ========================================================= */

    day: {
      type: String,
      required: true,
    },

    context: {
      type: String,
      required: true,
      enum: ["global", "club", "competition"],
    },

    gameType: {
      type: String,
      required: true,
      lowercase: true,
    },

    /* String canonico del ObjectId del scope (o null en
       global). Es scopeId del controlador, NO la entidad. */
    scopeId: {
      type: String,
      default: null,
    },

    /* String canonico del ObjectId real de Club/Competition.
       Solo relevante para generadores con entityId
       (more-or-less). null en global. */
    entityId: {
      type: String,
      default: null,
    },

    /* Reserva para futuras variantes de generacion que
       realmente afecten al resultado. Hoy: siempre null
       (el statKey de more-or-less ya vive en gameType). */
    variantKey: {
      type: String,
      default: null,
    },

    /* =========================================================
       ESTADO DE GENERACION
    ========================================================= */

    /* pending : reserva activa (alguien esta generando)
       ready   : snapshot definitivo disponible
       failed  : el generador fallo (puede reintentarse:
                 el proximo request libera este estado) */
    status: {
      type: String,
      required: true,
      enum: ["pending", "ready", "failed"],
      default: "pending",
    },

    /* =========================================================
       SNAPSHOT DEFINITIVO
    ========================================================= */

    /* El objeto EXACTO que se devuelve al cliente:
       { type, gameType, context, scopeId, generatedAt,
         seed, payload }
       Se persiste POST-hidratacion; en lectura se devuelve
       TAL CUAL (nunca se rehidrata ni re-aleatoriza). */
    content: {
      type: Schema.Types.Mixed,
      default: null,
    },

    /* =========================================================
       RESERVA DE GENERACION (LEASE)
    ========================================================= */

    /* Token del propietario actual de la reserva
       (proceso + generacion). null cuando no hay reserva
       activa (documento ready/failed). */
    claimOwner: {
      type: String,
      default: null,
    },

    /* Vencimiento de la reserva. Si el proceso generador
       muere sin publicar, otro request puede robar la
       reserva SOLO cuando expiro. */
    claimExpiresAt: {
      type: Date,
      default: null,
    },

    /* Cantidad de generation attempts registrados
       (insert inicial + robos de reserva vencida). */
    attempts: {
      type: Number,
      default: 0,
    },

    /* Error del ultimo intento fallido (observabilidad). */
    lastError: {
      type: String,
      default: null,
    },

    /* Momento en que el snapshot quedo definitivo (o en
       que fallo el ultimo intento, si status failed). */
    completedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true, // createdAt + updatedAt automaticos
  },
);

/* =========================================================
   INDICE UNICO DE IDENTIDAD DIARIA
   ========================================================= */

GameContentDaySchema.index(
  {
    context: 1,
    day: 1,
    gameType: 1,
    scopeId: 1,
    entityId: 1,
    variantKey: 1,
  },
  {
    unique: true,
    name: "daily_content_identity_unique",
  },
);

export default models.GameContentDay ||
  model("GameContentDay", GameContentDaySchema);
