import { hydrate } from "@solidjs/web";
import { QuickStart } from "./QuickStart";
import { ChartSections } from "./ChartSections";

for (const id of ["intro", "outro"]) {
  hydrate(() => <QuickStart id={id} />, document.getElementById(id)!, {
    renderId: id,
  });
}
hydrate(() => <ChartSections />, document.getElementById("charts")!, {
  renderId: "charts",
});
