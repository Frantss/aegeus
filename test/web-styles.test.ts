import { describe, expect, test } from "vite-plus/test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const WEB = join(import.meta.dirname, "..", "src", "web");
const SHARED = "styles.css";
const CONTROL_BOX =
  /^(?:height|min-height|padding(?:-\w+)?|border(?:-\w+)*|background(?:-color)?|font(?:-\w+)?|appearance)$/;

function rules(css: string): { selector: string; properties: string[] }[] {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1]!.replace(/@media[^{]*$/, "").trim(),
    properties: match[2]!
      .split(";")
      .map((declaration) => declaration.split(":")[0]!.trim())
      .filter(Boolean),
  }));
}

describe("web stylesheets", () => {
  const featureSheets = readdirSync(WEB).filter(
    (name) => name.endsWith(".css") && name !== SHARED,
  );

  test.each(featureSheets)(
    "%s leaves select and segmented controls to the shared styles",
    (name) => {
      const offending = rules(readFileSync(join(WEB, name), "utf8"))
        .filter((rule) => /\bselect\b|\.seg-button\b/.test(rule.selector))
        .flatMap((rule) =>
          rule.properties
            .filter((property) => CONTROL_BOX.test(property))
            .map((property) => `${rule.selector} { ${property} }`),
        );
      expect(offending).toEqual([]);
    },
  );
});
