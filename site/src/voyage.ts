import { clamp, drawShip } from "./ship";
export function mountVoyage(root: HTMLElement) {
  const canvas = root.querySelector("canvas")!;
  const context = canvas.getContext("2d");
  if (!context) return;
  const ctx = context;
  const controller = new AbortController();
  const { signal } = controller;
  const sections = [...root.querySelectorAll("section")];
  const compact = matchMedia(
    "(max-height:340px),(max-width:550px) and (orientation:landscape)",
  );
  const next = root.querySelector<HTMLAnchorElement>("#next")!;
  const output = root.querySelector("output")!;
  const fill = root.querySelector<HTMLElement>("#fill")!;
  const reduced = matchMedia("(prefers-reduced-motion:reduce)");
  let centers: number[] = [],
    position = 0,
    goal = 0,
    active = -1,
    pending = 0,
    previousTime = 0;
  function paint(now: number) {
    pending = 0;
    const elapsed = previousTime ? Math.min(now - previousTime, 48) : 16;
    previousTime = now;
    const distance = goal - position;
    position =
      reduced.matches || Math.abs(distance) < 0.001
        ? goal
        : goal - distance * Math.exp(-elapsed / 72);
    drawShip(ctx, reduced.matches ? Math.round(position) : position);
    if (position !== goal) pending = requestAnimationFrame(paint);
    else previousTime = 0;
  }
  function update() {
    const center = scrollY + innerHeight / 2;
    let lower = 0;
    while (lower < sections.length - 2 && center > centers[lower + 1]) lower++;
    goal =
      lower +
      clamp((center - centers[lower]) / (centers[lower + 1] - centers[lower]));
    const index = Math.round(goal);
    fill.style.transform = `scaleX(${goal / (sections.length - 1)})`;
    if (index !== active) {
      active = index;
      sections.forEach((section, i) => {
        section.inert = root.hasAttribute("data-pinned") && i !== index;
      });
      next.href = "#" + sections[(index + 1) % sections.length].id;
      next.querySelector("span")!.textContent = sections[index].dataset.label!;
      next.querySelector("svg")!.style.transform =
        index === sections.length - 1 ? "rotate(180deg)" : "";
      output.textContent = `0${index + 1} / 06`;
    }
    if (!pending) pending = requestAnimationFrame(paint);
  }
  function measure() {
    root.toggleAttribute("data-pinned", !compact.matches);
    active = -1;
    const scale = Math.min(
      2.5,
      2 * Math.min(canvas.clientWidth / 850, canvas.clientHeight / 730),
    );
    canvas.width = Math.round(850 * scale);
    canvas.height = Math.round(730 * scale);
    centers = sections.map((s) => s.offsetTop + s.offsetHeight / 2);
    update();
  }
  let travel = 0;
  function stopTravel() {
    cancelAnimationFrame(travel);
    travel = 0;
  }
  for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    addEventListener(event, stopTravel, { passive: true, signal });
  }
  next.addEventListener(
    "click",
    (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      event.preventDefault();
      stopTravel();
      const target = (active + 1) % sections.length;
      const start = scrollY;
      const end = centers[target] - innerHeight / 2;
      if (reduced.matches || target === 0) {
        scrollTo(0, end);
        if (!target) position = 0;
        return;
      }
      const began = performance.now();
      function advance(now: number) {
        const fraction = clamp((now - began) / 1950);
        const destination = centers[target] - innerHeight / 2;
        scrollTo(
          0,
          start +
            (destination - start) * fraction * fraction * (3 - 2 * fraction),
        );
        travel = fraction < 1 ? requestAnimationFrame(advance) : 0;
      }
      travel = requestAnimationFrame(advance);
    },
    { signal },
  );
  addEventListener("scroll", update, { passive: true, signal });
  addEventListener("resize", measure, { signal });
  reduced.addEventListener("change", measure, { signal });
  measure();
  position = goal;
  return () => {
    controller.abort();
    stopTravel();
    cancelAnimationFrame(pending);
  };
}
