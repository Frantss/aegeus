const sea = "#092f46",
  ink = "#f9f2db",
  dim = "#8faeba",
  teal = "#85e7cd",
  wash = "#155458",
  navy = "#103a50";
export const clamp = (x: number) => Math.max(0, Math.min(1, x));
function ease(x: number) {
  x = clamp(x);
  return x * x * x * (10 + x * (6 * x - 15));
}
type Point = [number, number];
const points = (count: number, fn: (fraction: number) => Point) =>
  Array.from({ length: count + 1 }, (_, i) => fn(i / count));
export function drawShip(ctx: CanvasRenderingContext2D, t: number) {
  const canvas = ctx.canvas;
  function line(pts: Point[], color = ink, weight = 1, fill = "") {
    ctx.beginPath();
    ctx.moveTo(...pts[0]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(...pts[i]);
    if (fill) {
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (color) {
      ctx.strokeStyle = color;
      ctx.lineWidth = weight;
      ctx.stroke();
    }
  }

  ctx.setTransform(canvas.width / 850, 0, 0, canvas.height / 730, 0, 0);
  ctx.clearRect(0, 0, 850, 730);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const mobile = canvas.clientWidth < 550;
  const edge = mobile ? 2.8 : 1.95;
  const fine = mobile ? 1.55 : 1.08;
  const move = (start: number, end: number) =>
    ease((t - start) / (end - start));
  const separate = (
    start: number,
    end: number,
    returnAt = 5 - end,
    finish = 5 - start,
  ) => move(start, end) - move(returnAt, finish);
  const rig = separate(0, 0.86, 4.12, 5);
  const cloth = separate(0.48, 1.19, 3.84, 4.46);
  const beam = separate(0.66, 1.34, 3.67, 4.3);
  const deck = separate(0.76, 1.43, 3.5, 4.08);
  const deckEnds = separate(1.12, 1.8, 3.24, 3.78);
  const rudder = separate(1.26, 1.85, 3.15, 3.68);
  const keel = separate(1.39, 2.04, 2.97, 3.55);
  const ends = separate(1.64, 2.23, 2.8, 3.34);
  const sparEnds = separate(0.91, 1.44);
  const sailRows = separate(1.18, 1.75);
  const portLift = 54 * separate(1.86, 2.35);
  const keelSpread = 35 * separate(2.06, 2.45);
  const refit = move(3.76, 4.44);
  const rigY = 458 - 157 * rig;
  const deckY = 458 - 119 * deck;
  const aft = 42 * ends;

  function group(x: number, y: number, paint: () => void, opacity = 1) {
    if (opacity <= 0) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha *= opacity;
    paint();
    ctx.restore();
  }
  function path(d: string, color = ink, width = edge, fill?: string) {
    const shape = new Path2D(d);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill(shape);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke(shape);
  }
  function pin(x: number, y: number, r = 3.5, color = ink) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = sea;
    ctx.fill();
    ctx.lineWidth = fine;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  function guide(x: number, y: number, u: number, v: number, alpha: number) {
    if (alpha < 0.02 || Math.hypot(u - x, v - y) < 13) return;
    group(
      0,
      0,
      () => {
        ctx.setLineDash([5, 6]);
        path(`M${x} ${y}L${u} ${v}`, teal, fine);
        ctx.setLineDash([]);
        pin(x, y, 2.6, teal);
        pin(u, v, 2.6, teal);
      },
      alpha * 0.8,
    );
  }
  function draftingPlane() {
    group(
      0,
      0,
      () => {
        for (let x = 41; x <= 809; x += 48) path(`M${x} 77V653`, dim, 0.75);
        for (let y = 77; y <= 653; y += 48) path(`M41 ${y}H809`, dim, 0.75);
      },
      0.19,
    );
    group(
      0,
      0,
      () => {
        for (const x of [41, 809])
          for (const y of [77, 653]) {
            path(`M${x - 10} ${y}h20M${x} ${y - 10}v20`, dim, fine);
          }
        ctx.setLineDash([18, 5, 2, 5]);
        path("M425 46V677 M24 543H826", dim, fine);
      },
      0.55,
    );
    group(
      0,
      0,
      () => {
        path(
          "M88 430V652 M762 404V652 M88 636H762 M81 643L95 629 M755 643L769 629",
          dim,
          fine,
        );
        for (let x = 1; x < 16; x++)
          path(`M${88 + (674 * x) / 16} 636v${x % 4 ? 4 : 9}`, dim, fine);
      },
      0.74 * (1 - keel),
    );
  }
  function hull() {
    const shift = 42 * ends;
    const drop = 76 * keel;
    guide(236, 543, 236 - shift, 543, ends);
    guide(611, 543, 611 + shift, 543, ends);
    for (const x of [293, 555]) guide(x, 586, x, 575 + drop, keel);
    guide(709 + aft, 478, 709 + 86 * rudder, 478 + 118 * rudder, rudder);
    group(0, drop, () => {
      for (const [joint, direction] of [
        [296, -1],
        [510, 1],
      ]) {
        guide(joint, 590, joint + direction * keelSpread, 590, keelSpread / 35);
      }
      group(-keelSpread, 0, () => {
        path("M181 581H301L291 604H237Q212 604 181 581Z", ink, edge, navy);
        path("M204 590H297 M242 598H294", dim, fine);
      });
      path("M301 581H505L515 604H291Z", ink, edge, navy);
      path("M297 590H509 M294 598H512", dim, fine);
      group(keelSpread, 0, () => {
        path("M505 581H678L631 600Q620 604 596 604H515Z", ink, edge, navy);
        path("M509 590H653 M512 598H599", dim, fine);
      });
      group(
        0,
        0,
        () => path("M321 582H472L455 598H305Z", teal, fine, wash),
        move(3.32, 3.94),
      );
    });
    group(-shift, 0, () => {
      path(
        "M84 420Q109 498 166 502H235V535H247V581H181L137 591H48L62 580L128 565Q90 528 84 420Z",
        ink,
        edge,
        navy,
      );
      path(
        "M93 457Q121 516 171 516H235 M107 505Q144 548 193 548H247 M129 565L180 581 M79 584H159",
        dim,
        fine,
      );
      path("M128 520Q152 508 175 531Q153 537 128 520Z", ink, fine, sea);
      pin(152, 524, 5.4);
      pin(219, 527);
      pin(229, 565);
    });
    group(aft, 0, () => {
      path(
        "M612 502Q750 503 739 437Q736 419 715 405Q778 415 764 459Q753 537 678 581H600V535H612Z",
        ink,
        edge,
        navy,
      );
      path(
        "M612 516Q756 515 750 438 M600 548Q723 548 756 455 M727 412Q753 420 757 439",
        dim,
        fine,
      );
      path("M714 405Q739 396 763 421L742 418Z", ink, fine, sea);
      pin(628, 527);
      pin(619, 565);
      pin(709, 478, 5);
      group(
        0,
        0,
        () =>
          path(
            "M644 563Q680 556 713 535L700 552Q677 566 635 575Z",
            teal,
            fine,
            wash,
          ),
        move(4.27, 4.85),
      );
    });
    for (const x of [320, 530]) guide(x, 544, x, 544 - portLift, portLift / 54);
    group(0, -portLift, () => {
      path("M235 502H612V535H600V544H247V535H235Z", ink, edge, navy);
      path("M235 516H612", dim, fine);
      for (let x = 264; x < 610; x += 32) pin(x, 532, 4.7);
    });
    path("M247 544H600V581H247Z", ink, edge, navy);
    path("M247 548H600 M247 564H600", dim, fine);
    for (const [x, y, w, time] of [
      [247, 548, 118, 1.8],
      [467, 564, 133, 2.62],
      [365, 548, 92, 3.88],
      [457, 548, 143, 4.91],
    ]) {
      group(
        x,
        y,
        () => {
          path(`M0 0H${w}V16H0Z`, teal, fine, wash);
          for (let i = 4; i < w - 11; i += 9)
            path(`M${i} 14l10 -12`, teal, fine);
        },
        move(time - 0.46, time),
      );
    }
    group(709 + 86 * rudder, 478 + 118 * rudder, () => {
      ctx.rotate(1.04 * rudder);
      path("M-10 -18L0 -22L44 69L65 124L48 133L21 72Z", ink, edge, navy);
      path("M0 0L55 123 M22 73L43 68", dim, fine);
      pin(0, 0, 4);
    });
  }
  function platforms() {
    for (const x of [267, 581]) guide(x, deckY + 49, x, 497 - portLift, deck);
    for (const x of [330, 520])
      guide(
        x,
        deckY + 21,
        x + Math.sign(x - 425) * 48 * deckEnds,
        deckY + 21,
        deckEnds,
      );
    for (const side of [-1, 0, 1]) {
      group(425 + side * (190 + 48 * deckEnds), deckY, () => {
        const profile =
          side === -1
            ? "M-95 -9L95 0V44H-70Z"
            : side === 1
              ? "M-95 0L95 -9L70 44H-95Z"
              : "M-95 0H95V44H-95Z";
        const shape = new Path2D(profile);
        const changed = move(
          2.02 + (side + 1) * 0.22,
          2.46 + (side + 1) * 0.22,
        );
        path(profile, ink, edge, navy);
        group(0, 0, () => path(profile, teal, edge, wash), changed);
        ctx.save();
        ctx.clip(shape);
        const color = changed > 0.5 ? teal : ink;
        path("M-96 9H96 M-96 35H96", color, fine);
        for (let i = -2; i <= 2; i++) {
          const x = i * 31;
          path(`M${x - 9} 31V13h18v18Z`, dim, fine, sea);
          group(x, 22, () => pin(0, 0, 5, teal), changed);
        }
        ctx.restore();
        const start = 1.53 + (side + 1) * 0.18;
        const lift = (side ? 30 : 16) * separate(start, start + 0.43);
        for (const x of [-60, 60]) guide(x, 0, x, -lift, lift / 16);
        group(0, -lift, () => {
          path("M-72 -9H72V0H-72Z M-24 -9V0 M24 -9V0", ink, fine, navy);
        });
      });
    }
  }
  function rigging(x: number, y: number, size: number, main: boolean) {
    const spread = main ? cloth : 0;
    const sparLift = main ? beam : 0;
    const outline = main ? ink : teal;
    group(x, y, () => {
      ctx.scale(size, size);
      group(
        0,
        0,
        () => {
          path(
            "M-233 0L0 -242L233 0 M-199 -207L-216 0 M199 -207L216 0",
            dim,
            fine,
          );
          path("M-194 -211L0 -240L194 -211", outline, fine);
        },
        1 - spread,
      );
      const mastTop = -211 + 38 * sparLift;
      path(`M-5 0L-3 ${mastTop}H3L5 0Z`, outline, edge, navy);
      path(`M-15 0H15 M-7 -17H7 M-6 ${mastTop + 9}H6`, outline, edge);
      const sparY = -211 - 22 * sparLift;
      guide(0, sparY + 7, 0, mastTop - 5, sparLift);
      group(0, sparY, () => {
        path("M-3 -3V-46H3V-3Z", outline, edge, navy);
        if (main)
          path(
            "M3 -46Q27 -57 51 -44T104 -42Q77 -24 49 -32T3 -28Z",
            teal,
            fine,
            wash,
          );
        path("M-72 -3H72V3H-72Z", outline, edge, navy);
        for (const side of [-1, 1]) {
          const shift = main ? side * 72 * sparEnds : 0;
          guide(72 * side, 0, 72 * side + shift, 0, sparEnds);
          group(shift, 0, () => {
            ctx.scale(side, 1);
            path("M72 -3H210V3H72Z", outline, edge, navy);
            pin(198, 0, 4, outline);
          });
        }
      });
      for (const side of [-1, 1]) {
        const offset = side * 81 * spread;
        const drop = 12 * spread;
        guide(9 * side, -133, offset - 30 + side * 4, -133, spread);
        const gap = main ? 34 * sailRows : 0;
        guide(165 * side, sparY + 6, 165 * side, -213 + drop - gap / 2, spread);
        group(offset, drop, () => {
          const point = (u: number, v: number): Point => {
            const bow = Math.sin(Math.PI * v);
            const across = side * u;
            return [
              across * (178 + 11 * v) - 32 * bow - 7 * v,
              -207 + v * (148 + 20 * u * u) - 6 * across,
            ];
          };
          const patch = (
            a: number,
            b: number,
            c: number,
            d: number,
            fill: string,
            color: string,
            weight: number,
          ) => {
            const border = [
              ...points(10, (v) => point(a, c + (d - c) * v)),
              ...points(12, (u) => point(a + (b - a) * u, d)),
              ...points(10, (v) => point(b, d - (d - c) * v)),
              ...points(12, (u) => point(b - (b - a) * u, c)),
            ];
            line(border, color, weight, fill);
          };
          const [cx, cy] = point(0.5, 0.5);
          guide(cx, cy - gap / 2, cx, cy + gap / 2, sailRows);
          for (const row of [0, 1])
            group(0, (row - 0.5) * gap, () => {
              const top = row * 0.5;
              patch(0, 1, top, top + 0.5, main ? navy : wash, outline, edge);
              if (main) {
                const changes =
                  side < 0
                    ? [
                        [0.5, 1, 0, 0.5, 0.95],
                        [0.25, 0.5, 0.5, 1, 2.83],
                      ]
                    : [
                        [0, 0.25, 0.5, 1, 1.88],
                        [0.5, 0.75, 0, 0.5, 3.73],
                        [0.75, 1, 0.5, 1, 4.9],
                      ];
                for (const [a, b, c, d, time] of changes)
                  if (c === top)
                    group(
                      0,
                      0,
                      () => patch(a, b, c, d, "#196463", teal, fine),
                      move(time - 0.46, time),
                    );
              }
              for (const u of [0.25, 0.5, 0.75])
                line(
                  points(11, (v) => point(u, top + v * 0.5)),
                  main ? dim : teal,
                  fine,
                );
              if (row === 1)
                line(
                  points(18, (u) => point(u, 0.945)),
                  outline,
                  fine,
                );
              else
                for (const u of [0.08, 0.5, 0.92])
                  pin(...point(u, 0.035), 2.7, outline);
            });
        });
      }
    });
  }
  draftingPlane();
  hull();
  platforms();
  const mastX = 425 + 77 * refit;
  const scale = 1 - 0.235 * refit;
  for (const x of [369, 481]) guide(x, rigY + 5, x, deckY - 14, rig);
  rigging(mastX, rigY, scale, true);
  group(0, 0, () => rigging(240, rigY - 5, 0.38, false), move(4.28, 4.86));
}
