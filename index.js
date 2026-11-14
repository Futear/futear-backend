import app from "./src/app.js";
import { startPrewarmScheduler } from "./src/scheduler/prewarmScheduler.js";

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`✅ Servidor corriendo en puerto ${PORT}`);

  /* Pre-generacion diaria (pre-warm). DESACTIVADA por
     defecto: solo corre con PREWARM_ENABLED === "true".
     Se inicia dentro del callback de listen para que el
     loopback HTTP usado por el scheduler ya este
     disponible. */
  startPrewarmScheduler({ port: PORT });
});
