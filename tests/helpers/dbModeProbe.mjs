/* Probe (tests): importa config/db.js con el entorno que
   define el padre (NODE_ENV / MONGOOSE_AUTO_INDEX), captura
   lo que veria mongoose.connect y reporta el modo de
   autoIndex/autoCreate. NUNCA conecta: mongoose.connect se
   reemplaza antes de invocar a connectDB.

   Imprime por stdout, en la ultima linea, un JSON:
     moduleAutoIndex / moduleAutoCreate  -> mongoose.set aplicado
     connectOptions                       -> opciones de mongoose.connect
     disabled                             -> resolucion de la politica
*/
import mongoose from "mongoose";

const { default: connectDB, isAutoSchemaCreationDisabled } = await import(
  "../../src/config/db.js"
);

let capturedOptions = null;

mongoose.connect = async (uri, options) => {
  capturedOptions = options ?? null;
  return mongoose;
};

await connectDB();

console.log(
  JSON.stringify({
    moduleAutoIndex: mongoose.options.autoIndex,
    moduleAutoCreate: mongoose.options.autoCreate,
    connectOptions: capturedOptions,
    disabled: isAutoSchemaCreationDisabled(process.env),
  }),
);
