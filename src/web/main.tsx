/** @jsxImportSource @solidjs/web */
import { render } from "@solidjs/web";
import { App } from "./App";
import "./styles.css";

const mount = document.getElementById("app");
if (mount === null) {
  throw new Error("Git of Theseus requires an element with id app.");
}
render(() => <App />, mount);
