/* =========================================================
   ARRANQUE DEL SERVIDOR EN DOS FASES

   FASE 1 — Conexion a MongoDB: connectDB() debe RESOLVERSE
   antes de abrir el puerto. Si falla, startServer() rechaza
   y index.js termina el proceso con codigo != 0: el servicio
   nunca queda "operativo" sin base de datos.

   FASE 2 — Solo con la conexion establecida se llama
   app.listen(). El scheduler pre-warm se inicia dentro del
   callback de listen (su loopback HTTP ya esta disponible)
   y sigue requiriendo PREWARM_ENABLED=true (sin cambios).

   Orden de importaciones DELIBERADO:
   1) config/db.js -> aplica autoIndex/autoCreate en el
      cuerpo del modulo ANTES de compilar los modelos.
   2) src/app.js   -> dotenv.config + rutas (modelos).
========================================================= */
import connectDB from "./config/db.js";
import app from "./app.js";
import { startPrewarmScheduler } from "./scheduler/prewarmScheduler.js";

const PORT = process.env.PORT || 5000;

export async function startServer({
  port = PORT,
  connect = connectDB,
  log = console.log,
} = {}) {
  /* FASE 1: si falla, la promesa rechaza y NO se llega a
     app.listen (ningun HTTP sin MongoDB). */
  await connect();

  /* FASE 2 */
  return await new Promise((resolve, reject) => {
    const server = app.listen(port, () => {
      server.removeListener("error", onStartupError);

      log(`✅ Servidor corriendo en puerto ${port}`);

      /* Pre-generacion diaria (pre-warm). DESACTIVADA por
         defecto: solo corre con PREWARM_ENABLED === "true".
         Se inicia dentro del callback de listen para que el
         loopback HTTP usado por el scheduler ya este
         disponible. */
      startPrewarmScheduler({ port });

      resolve(server);
    });

    function onStartupError(error) {
      reject(error);
    }

    server.once("error", onStartupError);
  });
}
