import { startServer } from "./src/server.js";

/* Arranque en dos fases (ver src/server.js):
   1) conectar a MongoDB;
   2) recien entonces app.listen().
   Cualquier fallo de conexion o de puerto => error explicito
   y proceso con codigo != 0: el backend nunca queda
   "aparentemente operativo" sin MongoDB. */
startServer().catch((error) => {
  console.error("❌ No se pudo iniciar el servidor:", error.message);
  process.exit(1);
});
