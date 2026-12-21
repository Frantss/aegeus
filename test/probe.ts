import { Database } from "bun:sqlite";
import probe from "./probe.sql";

using database = new Database(":memory:");
console.log(probe.runSync(database).value);
