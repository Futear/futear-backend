// config/db.js
import mongoose from "mongoose";

/* =========================================================
   CONEXION A MONGODB — ARRANQUE EXPLICITO

   1. ERRORES DE CONEXION:
      connectDB() YA NO hace process.exit(). Propaga el
      error para que src/server.js decida: sin conexion no
      se abre HTTP y el proceso sale con codigo != 0. El
      servicio nunca queda "aparentemente operativo" sin
      MongoDB.

   2. AUTOINDEX / AUTOCREATE (en PRODUCCION):
      Se desactiva explicitamente la creacion automatica de
      indices y colecciones:
        - mongoose.set("autoIndex"/"autoCreate", false) en
          el cuerpo de ESTE modulo. index.js importa
          config/db.js ANTES que src/app.js, de modo que las
          opciones se aplican antes de que las rutas
          compilan los modelos.
        - autoIndex/autoCreate: false en las opciones de
          mongoose.connect() SOLO si la politica esta
          desactivada; si no, NO se incluyen y se conservan
          los defaults de Mongoose.
      NUNCA se ejecutan syncIndexes ni createIndexes: los
      indices existentes no se tocan.

      Override por variable de ENTORNO del proceso (no de
      .env como canal principal):
        MONGOOSE_AUTO_INDEX=true  -> fuerza creacion ON
        MONGOOSE_AUTO_INDEX=false -> fuerza creacion OFF
        sin definir               -> OFF solo si
                                     NODE_ENV=production
      Entornos de desarrollo y pruebas quedan con los
      defaults de Mongoose (sin cambios).
========================================================= */

export function isAutoSchemaCreationDisabled(env = process.env) {
  if (env.MONGOOSE_AUTO_INDEX === "true") return false;
  if (env.MONGOOSE_AUTO_INDEX === "false") return true;

  return env.NODE_ENV === "production";
}

/* La politica se resuelve UNA SOLA VEZ, en el cuerpo de este
   modulo, con el entorno del PROCESO y ANTES de que
   src/app.js ejecute dotenv.config({override:true}) (que podria
   pisar NODE_ENV con el valor de .env). Asi el modo no cambia a
   mitad de arranque y se aplica antes de compilar los modelos
   (index.js importa config/db.js antes que src/app.js).
   Flags: usar variables de entorno del proceso (Railway/
   Docker), NO las definidas dentro de .env. */
const autoSchemaCreationDisabled = isAutoSchemaCreationDisabled();

function applyAutoSchemaCreationMode() {
  if (autoSchemaCreationDisabled) {
    mongoose.set("autoIndex", false);
    mongoose.set("autoCreate", false);
  }

  return autoSchemaCreationDisabled;
}

/* Se ejecuta al importar el modulo: antes de que src/app.js
   compile los modelos (orden de import en src/server.js). */
applyAutoSchemaCreationMode();

/* Log explicito de conexion, sin secretos (solo mensaje). */
mongoose.connection.on("error", (error) => {
  console.error("❌ MongoDB error de conexion:", error.message);
});

mongoose.connection.on("disconnected", () => {
  console.warn("⚠️ MongoDB desconectado");
});

const connectDB = async () => {
  const { readyState } = mongoose.connection;

  /* 1 = conectado: ya hay conexion, retorne. */
  if (readyState === 1) {
    return;
  }

  /* 2 = conectando: espere la conexion EN CURSO y propague
     cualquier error. No se dispara un connect paralelo. */
  if (readyState === 2) {
    await mongoose.connection.asPromise();

    console.log("✅ MongoDB conectado");

    return;
  }

  /* 3 = desconectando: rechazo explicito del arranque. */
  if (readyState === 3) {
    throw new Error(
      "MongoDB esta en estado disconnecting: arranque rechazado",
    );
  }

  /* 0 = desconectado: conectar. Re-aplica la politica
     resuelta al importar, ANTES de abrir la conexion. */
  const disabled = applyAutoSchemaCreationMode();

  /* En produccion (o con override) se pasa explicitamente
     en false; en los demas entornos NO se incluyen: se
     conservan los defaults de Mongoose. */
  const options = { maxPoolSize: 10 };

  if (disabled) {
    options.autoIndex = false;
    options.autoCreate = false;
  }

  try {
    await mongoose.connect(process.env.MONGODB_URI, options);

    console.log("✅ MongoDB conectado");
  } catch (error) {
    /* Sin process.exit aqui: el llamador (src/server.js)
       termina el proceso antes de aceptar trafico HTTP. */
    console.error("❌ Error al conectar con MongoDB:", error.message);

    throw error;
  }
};

export default connectDB;
