import { defineConfig } from "vite";

// Pages can serve cached HTML after the assets it references have been
// replaced. Ship the small landing page in one response, including its font.
export default defineConfig({
  base: "./",
  build: { modulePreload: false },
  plugins: [{
    name: "standalone-landing-page",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, { bundle }) {
        if (!bundle) throw new Error("Missing Pages build output");
        for (const [path, file] of Object.entries(bundle)) {
          if (file.type === "chunk" && file.isEntry) {
            html = html.replace(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g,
              (tag, src) => src === "./" + path ? `<script type="module">${file.code}</script>` : tag);
          } else if (file.type === "asset" && path.endsWith(".css")) {
            html = html.replace(/<link\b[^>]*\bhref="([^"]+)"[^>]*>/g,
              (tag, href) => href === "./" + path ? `<style>${file.source}</style>` : tag);
          }
        }
        if (!html.includes("<style>") || !html.includes('<script type="module">') ||
            !html.includes("data:font/woff2;base64,") || html.includes("./assets/")) {
          throw new Error("The Pages entry must load without external assets");
        }
        return html;
      },
    },
  }],
});
