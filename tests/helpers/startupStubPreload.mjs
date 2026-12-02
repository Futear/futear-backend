/* Preload (--import) para tests de arranque: reemplaza
   mongoose.connect y app.listen para probar el ORDEN del
   entrypoint real (node index.js) SIN MongoDB real ni
   puertos abiertos.

   - mongoose.connect se parchea ANTES de importar app.js
     (import dinamico): si app.js volviera a invocar
     connectDB() al importarse, se contaria un segundo
     "[probe] connect" y el test fallaria.
   - PROBE_CONNECT_FAIL=1 hace fallar la conexion para
     verificar el camino de error (exit 1, sin listen).

   Nunca toca una base real: MONGODB_URI se pisa con un
   puerto descartado en el test que invoca a este preload. */
import mongoose from "mongoose";

const shouldFail = process.env.PROBE_CONNECT_FAIL === "1";

mongoose.connect = async () => {
  console.log("[probe] connect");

  if (shouldFail) {
    throw new Error("problema de conexion simulado");
  }

  return mongoose;
};

const { default: app } = await import("../../src/app.js");

app.listen = function stubListen(port, callback) {
  console.log(`[probe] listen ${port}`);

  /* El callback de listen debe correr asincrono (igual que
     express): startServer referencia `server` dentro. */
  setImmediate(() => {
    callback();
  });

  /* El server es un stub: no hay socket que cerrar. Sale
     con 0 apenas termine el callback del listen. */
  setTimeout(() => process.exit(0), 25);

  return {
    once() {},
    removeListener() {},
    close(done) {
      if (done) done();
    },
  };
};
