import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
} from "@tanstack/solid-router";
import stylesheet from "../site.css?inline";
export const Route = createRootRoute({
  head: () => ({
    meta: [
      { title: "Aegeus · The Ship of Theseus" },
      {
        name: "description",
        content:
          "Aegeus reads your Git history and charts how long the lines you write stay in your codebase.",
      },
    ],
    links: [{ rel: "icon", href: "/favicon.svg", type: "image/svg+xml" }],
  }),
  component: () => (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <style>{stylesheet}</style>
        <HeadContent />
      </head>
      <body>
        <Outlet />
        <Scripts />
      </body>
    </html>
  ),
});
