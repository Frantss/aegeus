import { mountVoyage } from "./voyage";

function start() {
  const root = document.getElementById("voyage");
  if (!root) return;
  mountVoyage(root);
  requestAnimationFrame(() => import("./controls"));
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}
